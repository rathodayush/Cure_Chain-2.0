const { promisePool } = require('../config/database');

function wantsJson(req) {
    return req.originalUrl.startsWith('/api/') ||
        req.xhr ||
        (req.headers.accept && req.headers.accept.includes('application/json'));
}

function sendErrorResponse(req, res, statusCode, message) {
    if (wantsJson(req)) {
        return res.status(statusCode).json({ ok: false, error: message });
    }
    return res.redirect('/ngodassboard?error=' + encodeURIComponent(message));
}

exports.getDashboard = async (req, res) => {
    try {
        const ngo_id = req.session.user.ngo_id;

        // Fetch fresh NGO profile & status from DB
        const [ngoRows] = await promisePool.query(
            'SELECT ngo_id, ngo_name, registration_number, email, contact_person, phone, address, description, document, status, rejection_reason, created_at FROM ngos WHERE ngo_id = ? LIMIT 1',
            [ngo_id]
        );
        const ngoProfile = ngoRows[0] || req.session.user;

        // Available verified, non-expired medicines with remaining unallocated quantity
        const [availableMedicines] = await promisePool.query(
            `SELECT m.*,
                    d.name AS donor_name,
                    COALESCE(alloc.allocated_qty, 0) AS allocated_qty,
                    GREATEST(m.quantity - COALESCE(alloc.allocated_qty, 0), 0) AS available_qty,
                    my_req.id AS my_request_id,
                    my_req.status AS my_request_status,
                    my_req.quantity AS my_requested_qty
             FROM medicines m
             LEFT JOIN donors d ON m.donor_id = d.donor_id
             LEFT JOIN (
                 SELECT medicine_id, COALESCE(SUM(quantity), 0) AS allocated_qty
                 FROM requests
                 WHERE status IN ('approved', 'completed')
                 GROUP BY medicine_id
             ) alloc ON m.id = alloc.medicine_id
             LEFT JOIN requests my_req ON m.id = my_req.medicine_id AND my_req.ngo_id = ?
             WHERE m.status = 'approved'
               AND m.expiry_date > CURDATE()
               AND m.packaging_condition IN ('sealed', 'unopened_blister')
               AND (m.quantity - COALESCE(alloc.allocated_qty, 0)) > 0
             ORDER BY m.expiry_date ASC, m.id DESC`,
            [ngo_id]
        );

        // All requests submitted by this NGO
        const [myRequests] = await promisePool.query(
            `SELECT r.*,
                    m.medicine_name,
                    m.generic_name,
                    m.strength,
                    m.medicine_type,
                    m.manufacturer,
                    m.batch_number,
                    m.expiry_date,
                    m.packaging_condition,
                    m.verification_status,
                    m.verification_level,
                    m.medicine_image_front,
                    m.medicine_image_back,
                    m.image,
                    m.quantity AS total_med_quantity,
                    d.name AS donor_name,
                    d.phone AS donor_phone,
                    d.address AS donor_address,
                    COALESCE(dist.distributed_total, 0) AS distributed_quantity
             FROM requests r
             JOIN medicines m ON r.medicine_id = m.id
             LEFT JOIN donors d ON m.donor_id = d.donor_id
             LEFT JOIN (
                 SELECT request_id, COALESCE(SUM(distributed_quantity), 0) AS distributed_total
                 FROM ngo_distributions
                 GROUP BY request_id
             ) dist ON r.id = dist.request_id
             WHERE r.ngo_id = ?
             ORDER BY r.id DESC`,
            [ngo_id]
        );

        // Distribution records for this NGO
        const [distributions] = await promisePool.query(
            `SELECT nd.*,
                    m.medicine_name,
                    m.generic_name,
                    m.strength,
                    m.batch_number
             FROM ngo_distributions nd
             JOIN medicines m ON nd.medicine_id = m.id
             WHERE nd.ngo_id = ?
             ORDER BY nd.distribution_date DESC, nd.id DESC`,
            [ngo_id]
        );

        const pendingRequests = myRequests.filter(r => r.status === 'pending');
        const approvedRequests = myRequests.filter(r => r.status === 'approved');
        const rejectedRequests = myRequests.filter(r => r.status === 'rejected');
        const completedRequests = myRequests.filter(r => r.status === 'completed' || r.fulfillment_status === 'received');
        const eligibleForRequest = availableMedicines.filter(m => !m.my_request_id);

        const receivedMedicines = myRequests
            .filter(r => r.status === 'completed' || r.fulfillment_status === 'received')
            .map(r => {
                const receivedQty = Number(r.received_quantity != null ? r.received_quantity : r.quantity) || 0;
                const distributedQty = Number(r.distributed_quantity) || 0;
                return {
                    ...r,
                    received_qty: receivedQty,
                    distributed_qty: distributedQty,
                    remaining_qty: Math.max(receivedQty - distributedQty, 0)
                };
            });

        const totalReceivedQty = receivedMedicines.reduce((sum, r) => sum + r.received_qty, 0);
        const totalDistributedQty = receivedMedicines.reduce((sum, r) => sum + r.distributed_qty, 0);

        res.render('ngodassboard', {
            user: ngoProfile,
            counts: {
                available: availableMedicines.length,
                eligible: eligibleForRequest.length,
                totalRequests: myRequests.length,
                pending: pendingRequests.length,
                approved: approvedRequests.length,
                rejected: rejectedRequests.length,
                completed: completedRequests.length,
                receivedQty: totalReceivedQty,
                distributedQty: totalDistributedQty,
                remainingQty: Math.max(totalReceivedQty - totalDistributedQty, 0),
                // Backward-compatible keys
                new: eligibleForRequest.length,
                stock: totalReceivedQty
            },
            availableMedicines,
            requests: availableMedicines,
            myRequests,
            approved: approvedRequests,
            completed: completedRequests,
            receivedMedicines,
            distributions,
            stock: approvedRequests,
            query: req.query || {}
        });
    } catch (err) {
        console.error('NGO dashboard error:', err.message);
        res.status(500).send('Database Error');
    }
};

exports.sendRequest = async (req, res) => {
    const medicine_id = req.params.id;
    const ngo_id = req.session.user.ngo_id;
    let conn;

    try {
        // Verify NGO account is approved in DB
        const [ngoRows] = await promisePool.query(
            'SELECT status FROM ngos WHERE ngo_id = ? LIMIT 1',
            [ngo_id]
        );
        if (ngoRows.length === 0 || ngoRows[0].status !== 'approved') {
            return sendErrorResponse(req, res, 403, 'Your NGO account must be verified and approved by an administrator before requesting medicines.');
        }

        const reason = String((req.body && req.body.reason) || '').trim().slice(0, 1000);

        conn = await promisePool.getConnection();
        await conn.beginTransaction();

        // Check duplicate request
        const [existing] = await conn.query(
            'SELECT id FROM requests WHERE medicine_id = ? AND ngo_id = ? LIMIT 1',
            [medicine_id, ngo_id]
        );
        if (existing.length > 0) {
            await conn.rollback();
            return sendErrorResponse(req, res, 409, 'You have already requested this medicine.');
        }

        // Lock medicine row and verify eligibility + available quantity
        const [medRows] = await conn.query(
            `SELECT id, medicine_name, quantity, status, expiry_date, packaging_condition
             FROM medicines
             WHERE id = ?
             FOR UPDATE`,
            [medicine_id]
        );

        if (medRows.length === 0) {
            await conn.rollback();
            return sendErrorResponse(req, res, 404, 'Medicine not found.');
        }

        const med = medRows[0];
        if (med.status !== 'approved') {
            await conn.rollback();
            return sendErrorResponse(req, res, 400, 'Medicine is not approved for distribution.');
        }
        if (new Date(med.expiry_date) <= new Date()) {
            await conn.rollback();
            return sendErrorResponse(req, res, 400, 'Cannot request an expired medicine.');
        }
        if (med.packaging_condition !== 'sealed' && med.packaging_condition !== 'unopened_blister') {
            await conn.rollback();
            return sendErrorResponse(req, res, 400, 'Medicine packaging is not eligible for distribution.');
        }

        const [[allocRow]] = await conn.query(
            `SELECT COALESCE(SUM(quantity), 0) AS allocated_qty
             FROM requests
             WHERE medicine_id = ?
               AND status IN ('approved', 'completed')`,
            [medicine_id]
        );

        const availableQty = Math.max(Number(med.quantity) - Number(allocRow.allocated_qty || 0), 0);
        if (availableQty <= 0) {
            await conn.rollback();
            return sendErrorResponse(req, res, 400, 'No remaining inventory is available for this medicine.');
        }

        const rawQty = req.body && req.body.quantity;
        const requestedQty = rawQty !== undefined && rawQty !== '' ? parseInt(rawQty, 10) : availableQty;
        if (Number.isNaN(requestedQty) || requestedQty <= 0) {
            await conn.rollback();
            return sendErrorResponse(req, res, 400, 'Please enter a valid positive quantity.');
        }
        if (requestedQty > availableQty) {
            await conn.rollback();
            return sendErrorResponse(req, res, 400, `Requested quantity (${requestedQty}) exceeds available quantity (${availableQty}).`);
        }

        await conn.query(
            `INSERT INTO requests (medicine_id, ngo_id, quantity, reason, status, request_status, fulfillment_status)
             VALUES (?, ?, ?, ?, 'pending', 'pending', 'pending')`,
            [medicine_id, ngo_id, requestedQty, reason || null]
        );

        await conn.commit();

        if (wantsJson(req)) {
            return res.status(201).json({ ok: true, message: 'Medicine request submitted successfully.' });
        }
        return res.redirect('/ngodassboard?success=' + encodeURIComponent(`Request for ${requestedQty} unit(s) of ${med.medicine_name} submitted successfully.`));
    } catch (err) {
        if (conn) {
            try { await conn.rollback(); } catch (e) { /* ignore */ }
        }
        console.error('Send request error:', err.message);
        return sendErrorResponse(req, res, 500, 'Error sending request.');
    } finally {
        if (conn) conn.release();
    }
};

exports.confirmReceipt = async (req, res) => {
    const requestId = req.params.id;
    const ngo_id = req.session.user.ngo_id;

    try {
        const [ngoRows] = await promisePool.query('SELECT status FROM ngos WHERE ngo_id = ? LIMIT 1', [ngo_id]);
        if (ngoRows.length === 0 || ngoRows[0].status !== 'approved') {
            return sendErrorResponse(req, res, 403, 'NGO account is not active.');
        }

        const [rows] = await promisePool.query(
            'SELECT * FROM requests WHERE id = ? AND ngo_id = ? LIMIT 1',
            [requestId, ngo_id]
        );
        if (rows.length === 0) {
            return sendErrorResponse(req, res, 404, 'Request not found.');
        }

        const r = rows[0];
        if (r.status !== 'approved' && r.status !== 'completed') {
            return sendErrorResponse(req, res, 400, 'Only approved requests can be marked as received.');
        }

        const maxQty = Number(r.quantity) || 0;
        const rawRec = req.body && req.body.received_quantity;
        const receivedQty = rawRec !== undefined && rawRec !== '' ? parseInt(rawRec, 10) : maxQty;
        if (Number.isNaN(receivedQty) || receivedQty <= 0 || receivedQty > maxQty) {
            return sendErrorResponse(req, res, 400, `Received quantity must be between 1 and ${maxQty}.`);
        }

        await promisePool.query(
            `UPDATE requests
             SET status = 'completed',
                 request_status = 'completed',
                 fulfillment_status = 'received',
                 received_quantity = ?,
                 received_at = NOW(),
                 fulfilled_at = COALESCE(fulfilled_at, NOW())
             WHERE id = ? AND ngo_id = ?`,
            [receivedQty, requestId, ngo_id]
        );

        if (wantsJson(req)) {
            return res.json({ ok: true, message: 'Medicine receipt confirmed.' });
        }
        return res.redirect('/ngodassboard?success=' + encodeURIComponent('Medicine receipt confirmed and added to your distribution stock.'));
    } catch (err) {
        console.error('Confirm receipt error:', err.message);
        return sendErrorResponse(req, res, 500, 'Failed to confirm medicine receipt.');
    }
};

exports.addDistribution = async (req, res) => {
    const ngo_id = req.session.user.ngo_id;
    let conn;

    try {
        const [ngoRows] = await promisePool.query('SELECT status FROM ngos WHERE ngo_id = ? LIMIT 1', [ngo_id]);
        if (ngoRows.length === 0 || ngoRows[0].status !== 'approved') {
            return sendErrorResponse(req, res, 403, 'NGO account is not active.');
        }

        const requestId = parseInt(req.body.request_id, 10);
        const distributedQty = parseInt(req.body.distributed_quantity, 10);
        const distributionDate = String(req.body.distribution_date || '').trim();
        const beneficiaryInfo = String(req.body.beneficiary_info || '').trim().slice(0, 255);
        const notes = String(req.body.notes || '').trim().slice(0, 500);

        if (Number.isNaN(requestId) || requestId <= 0) {
            return sendErrorResponse(req, res, 400, 'Invalid received medicine record selected.');
        }
        if (Number.isNaN(distributedQty) || distributedQty <= 0) {
            return sendErrorResponse(req, res, 400, 'Distributed quantity must be a positive number.');
        }
        if (!distributionDate || Number.isNaN(new Date(`${distributionDate}T00:00:00Z`).getTime())) {
            return sendErrorResponse(req, res, 400, 'Valid distribution date is required.');
        }

        conn = await promisePool.getConnection();
        await conn.beginTransaction();

        const [reqRows] = await conn.query(
            `SELECT id, medicine_id, quantity, received_quantity, status, fulfillment_status
             FROM requests
             WHERE id = ? AND ngo_id = ?
             FOR UPDATE`,
            [requestId, ngo_id]
        );

        if (reqRows.length === 0) {
            await conn.rollback();
            return sendErrorResponse(req, res, 404, 'Received medicine record not found.');
        }

        const r = reqRows[0];
        if (r.status !== 'completed' && r.fulfillment_status !== 'received') {
            await conn.rollback();
            return sendErrorResponse(req, res, 400, 'Please confirm medicine receipt before recording beneficiary distribution.');
        }

        const totalReceived = Number(r.received_quantity != null ? r.received_quantity : r.quantity) || 0;
        const [[distSum]] = await conn.query(
            'SELECT COALESCE(SUM(distributed_quantity), 0) AS already_distributed FROM ngo_distributions WHERE request_id = ?',
            [requestId]
        );
        const alreadyDistributed = Number(distSum.already_distributed) || 0;
        const remaining = totalReceived - alreadyDistributed;

        if (distributedQty > remaining) {
            await conn.rollback();
            return sendErrorResponse(req, res, 400, `Cannot distribute ${distributedQty} units. Only ${remaining} unit(s) remaining.`);
        }

        await conn.query(
            `INSERT INTO ngo_distributions (request_id, medicine_id, ngo_id, distributed_quantity, distribution_date, beneficiary_info, notes)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [requestId, r.medicine_id, ngo_id, distributedQty, distributionDate, beneficiaryInfo || null, notes || null]
        );

        await conn.commit();

        if (wantsJson(req)) {
            return res.status(201).json({ ok: true, message: 'Distribution record saved.' });
        }
        return res.redirect('/ngodassboard?success=' + encodeURIComponent(`Distribution of ${distributedQty} unit(s) recorded successfully.`));
    } catch (err) {
        if (conn) {
            try { await conn.rollback(); } catch (e) { /* ignore */ }
        }
        console.error('Add distribution error:', err.message);
        return sendErrorResponse(req, res, 500, 'Failed to record distribution.');
    } finally {
        if (conn) conn.release();
    }
};

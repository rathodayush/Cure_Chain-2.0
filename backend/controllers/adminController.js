const { promisePool } = require('../config/database');
const {
    upsertMedicineRecord,
    upsertBrandAlias,
    runFullSync,
    getDatabaseStats
} = require('../services/medicineSyncService');

exports.getDashboard = async (req, res) => {
    try {
        const medSearch = String(req.query.medQ || '').trim();
        const medSql = medSearch
            ? `SELECT * FROM curechain_medicines
               WHERE generic_name LIKE ? OR brand_name LIKE ? OR medicine_id LIKE ? OR synonyms LIKE ?
               ORDER BY id DESC LIMIT 60`
            : 'SELECT * FROM curechain_medicines ORDER BY id DESC LIMIT 40';
        const medParams = medSearch
            ? [`%${medSearch}%`, `%${medSearch}%`, `%${medSearch}%`, `%${medSearch}%`]
            : [];

        const [
            [ngos],
            [donors],
            [medicines],
            [requests],
            medStats,
            [syncLogs],
            [unknownRequests],
            [knowledgeMedicines],
            [duplicateGroups]
        ] = await Promise.all([
            promisePool.query(
                `SELECT n.*,
                        COALESCE(req_stats.total_requests, 0) AS total_requests,
                        COALESCE(req_stats.approved_requests, 0) AS approved_requests,
                        COALESCE(req_stats.completed_requests, 0) AS completed_requests
                 FROM ngos n
                 LEFT JOIN (
                     SELECT ngo_id,
                            COUNT(*) AS total_requests,
                            SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS approved_requests,
                            SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed_requests
                     FROM requests
                     GROUP BY ngo_id
                 ) req_stats ON n.ngo_id = req_stats.ngo_id
                 ORDER BY n.id DESC`
            ),
            promisePool.query('SELECT * FROM donors ORDER BY id DESC'),
            promisePool.query(
                `SELECT medicines.*,
                        donors.name,
                        donors.email AS donor_email,
                        donors.phone AS donor_phone,
                        COALESCE(alloc.allocated_qty, 0) AS allocated_qty,
                        GREATEST(medicines.quantity - COALESCE(alloc.allocated_qty, 0), 0) AS available_qty
                 FROM medicines
                 LEFT JOIN donors ON medicines.donor_id = donors.donor_id
                 LEFT JOIN (
                     SELECT medicine_id, COALESCE(SUM(quantity), 0) AS allocated_qty
                     FROM requests
                     WHERE status IN ('approved', 'completed')
                     GROUP BY medicine_id
                 ) alloc ON medicines.id = alloc.medicine_id
                 ORDER BY medicines.id DESC`
            ),
            promisePool.query(
                `SELECT requests.*,
                        medicines.medicine_name,
                        medicines.generic_name,
                        medicines.strength,
                        medicines.batch_number,
                        medicines.expiry_date,
                        medicines.status AS medicine_status,
                        medicines.quantity AS total_med_quantity,
                        GREATEST(medicines.quantity - COALESCE(alloc.allocated_qty, 0), 0) AS available_qty,
                        donors.name AS donor_name,
                        donors.phone AS donor_phone,
                        ngos.ngo_name,
                        ngos.email AS ngo_email,
                        ngos.phone AS ngo_phone,
                        ngos.status AS ngo_status
                 FROM requests
                 JOIN medicines ON requests.medicine_id = medicines.id
                 LEFT JOIN donors ON medicines.donor_id = donors.donor_id
                 JOIN ngos ON requests.ngo_id = ngos.ngo_id
                 LEFT JOIN (
                     SELECT medicine_id, COALESCE(SUM(quantity), 0) AS allocated_qty
                     FROM requests
                     WHERE status IN ('approved', 'completed')
                     GROUP BY medicine_id
                 ) alloc ON medicines.id = alloc.medicine_id
                 ORDER BY requests.id DESC`
            ),
            getDatabaseStats(),
            promisePool.query('SELECT * FROM medicine_sync_logs ORDER BY id DESC LIMIT 20'),
            promisePool.query('SELECT * FROM unknown_medicine_requests ORDER BY id DESC LIMIT 50'),
            promisePool.query(medSql, medParams),
            promisePool.query(
                `SELECT generic_name, COALESCE(brand_name, '') AS brand_name, COALESCE(strength, '') AS strength, COUNT(*) AS variants
                 FROM curechain_medicines
                 WHERE is_active = 1
                 GROUP BY generic_name, COALESCE(brand_name, ''), COALESCE(strength, '')
                 HAVING COUNT(*) > 1
                 LIMIT 20`
            )
        ]);

        const parsedMedicines = medicines.map((m) => {
            let parsedOcr = null;
            if (m.ocr_extracted_data) {
                try {
                    parsedOcr = JSON.parse(m.ocr_extracted_data);
                } catch (e) {
                    parsedOcr = null;
                }
            }
            return { ...m, parsedOcr };
        });

        const nowDate = new Date();
        const overview = {
            totalDonors: donors.length,
            pendingDonors: donors.filter(d => d.status === 'pending').length,
            approvedDonors: donors.filter(d => d.status === 'approved').length,
            totalNgos: ngos.length,
            pendingNgos: ngos.filter(n => n.status === 'pending').length,
            approvedNgos: ngos.filter(n => n.status === 'approved').length,
            suspendedNgos: ngos.filter(n => n.status === 'suspended').length,
            totalDonations: parsedMedicines.length,
            pendingMedicines: parsedMedicines.filter(m => m.status === 'pending').length,
            approvedMedicines: parsedMedicines.filter(m => m.status === 'approved').length,
            rejectedMedicines: parsedMedicines.filter(m => m.status === 'rejected').length,
            flaggedMedicines: parsedMedicines.filter(m => m.is_flagged && m.status === 'pending').length,
            availableInventoryQty: parsedMedicines
                .filter(m => m.status === 'approved' && new Date(m.expiry_date) > nowDate)
                .reduce((sum, m) => sum + (Number(m.available_qty) || 0), 0),
            pendingRequests: requests.filter(r => r.status === 'pending').length,
            approvedRequests: requests.filter(r => r.status === 'approved').length,
            completedTransfers: requests.filter(r => r.status === 'completed' || r.fulfillment_status === 'received').length
        };

        res.render('mainadmin', {
            admin: req.session.admin,
            ngos,
            donors,
            medicines: parsedMedicines,
            requests,
            overview,
            medStats,
            syncLogs,
            unknownRequests,
            knowledgeMedicines,
            duplicateGroups,
            query: req.query || {}
        });
    } catch (err) {
        console.error('Admin dashboard error:', err.message);
        res.status(500).send('Database Error');
    }
};

exports.approveDonor = async (req, res) => {
    try {
        await promisePool.query("UPDATE donors SET status = 'approved' WHERE donor_id = ?", [req.params.id]);
    } catch (err) {
        console.error('Approve donor error:', err.message);
    }
    res.redirect('/admindass');
};

exports.rejectDonor = async (req, res) => {
    try {
        await promisePool.query("UPDATE donors SET status = 'rejected' WHERE donor_id = ?", [req.params.id]);
    } catch (err) {
        console.error('Reject donor error:', err.message);
    }
    res.redirect('/admindass');
};

exports.approveNgo = async (req, res) => {
    try {
        await promisePool.query(
            "UPDATE ngos SET status = 'approved', rejection_reason = NULL WHERE ngo_id = ?",
            [req.params.id]
        );
    } catch (err) {
        console.error('Approve NGO error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to approve NGO.'));
    }
    res.redirect('/admindass?success=' + encodeURIComponent('NGO verified and approved.'));
};

exports.rejectNgo = async (req, res) => {
    const reason = String((req.body && req.body.reason) || 'Verification documents rejected by admin.').trim().slice(0, 500);
    try {
        await promisePool.query(
            "UPDATE ngos SET status = 'rejected', rejection_reason = ? WHERE ngo_id = ?",
            [reason, req.params.id]
        );
    } catch (err) {
        console.error('Reject NGO error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to reject NGO.'));
    }
    res.redirect('/admindass?success=' + encodeURIComponent('NGO verification rejected.'));
};

exports.suspendNgo = async (req, res) => {
    const reason = String((req.body && req.body.reason) || 'Account suspended by administrator.').trim().slice(0, 500);
    try {
        await promisePool.query(
            "UPDATE ngos SET status = 'suspended', rejection_reason = ? WHERE ngo_id = ?",
            [reason, req.params.id]
        );
    } catch (err) {
        console.error('Suspend NGO error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to suspend NGO.'));
    }
    res.redirect('/admindass?success=' + encodeURIComponent('NGO account suspended.'));
};

exports.approveMedicine = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    const remarks = String((req.body && req.body.remarks) || '').trim().slice(0, 500) || null;
    try {
        const [rows] = await promisePool.query('SELECT * FROM medicines WHERE id = ?', [req.params.id]);
        if (rows.length === 0) {
            return res.redirect('/admindass?error=' + encodeURIComponent('Medicine not found.'));
        }
        const med = rows[0];
        if (med.packaging_condition === 'opened' || med.packaging_condition === 'damaged') {
            return res.redirect('/admindass?error=' + encodeURIComponent('Cannot approve opened or damaged medicine.'));
        }
        if (new Date(med.expiry_date) <= new Date()) {
            return res.redirect('/admindass?error=' + encodeURIComponent('Cannot approve expired medicine.'));
        }
        if (med.is_flagged && !remarks && req.body.confirm_flagged !== '1') {
            return res.redirect('/admindass?error=' + encodeURIComponent('This medicine is flagged for pharmacist/regulatory review. Please add verification remarks before approving.'));
        }

        await promisePool.query(
            `UPDATE medicines
             SET status = 'approved',
                 admin_review_status = 'approved',
                 verification_status = 'APPROVED BY ADMIN',
                 verification_remarks = ?,
                 rejection_reason = NULL,
                 is_flagged = 0,
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [remarks, adminId, req.params.id]
        );
    } catch (err) {
        console.error('Approve medicine error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to approve medicine.'));
    }
    res.redirect('/admindass?success=' + encodeURIComponent('Medicine donation approved and added to available inventory.'));
};

exports.rejectMedicine = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    const reason = String((req.body && req.body.reason) || 'Failed safety or verification check.').trim().slice(0, 500);
    try {
        await promisePool.query(
            `UPDATE medicines
             SET status = 'rejected',
                 admin_review_status = 'rejected',
                 verification_status = 'REJECTED BY ADMIN',
                 rejection_reason = ?,
                 verification_remarks = ?,
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [reason, reason, adminId, req.params.id]
        );
    } catch (err) {
        console.error('Reject medicine error:', err.message);
    }
    res.redirect('/admindass?success=' + encodeURIComponent('Medicine donation rejected.'));
};

exports.flagMedicine = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    const reason = String((req.body && req.body.flag_reason) || 'Held for pharmacist/regulatory review.').trim().slice(0, 500);
    try {
        await promisePool.query(
            `UPDATE medicines
             SET is_flagged = 1,
                 flag_reason = ?,
                 admin_review_status = 'flagged',
                 verification_status = 'HELD FOR REVIEW',
                 verification_remarks = ?,
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [reason, reason, adminId, req.params.id]
        );
    } catch (err) {
        console.error('Flag medicine error:', err.message);
    }
    res.redirect('/admindass?success=' + encodeURIComponent('Medicine held for pharmacist/regulatory review.'));
};

exports.approveRequest = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    const remarks = String((req.body && req.body.remarks) || '').trim().slice(0, 500) || null;
    let conn;

    try {
        conn = await promisePool.getConnection();
        await conn.beginTransaction();

        const [reqRows] = await conn.query(
            'SELECT * FROM requests WHERE id = ? FOR UPDATE',
            [req.params.id]
        );
        if (reqRows.length === 0) {
            await conn.rollback();
            return res.redirect('/admindass?error=' + encodeURIComponent('Request not found.'));
        }
        const requestRow = reqRows[0];
        if (requestRow.status !== 'pending') {
            await conn.rollback();
            return res.redirect('/admindass?error=' + encodeURIComponent(`Request is already ${requestRow.status}.`));
        }

        const [ngoRows] = await conn.query('SELECT status FROM ngos WHERE ngo_id = ? LIMIT 1', [requestRow.ngo_id]);
        if (ngoRows.length === 0 || ngoRows[0].status !== 'approved') {
            await conn.rollback();
            return res.redirect('/admindass?error=' + encodeURIComponent('Cannot approve request: NGO is not verified/active.'));
        }

        const [medRows] = await conn.query(
            'SELECT id, quantity, status, expiry_date FROM medicines WHERE id = ? FOR UPDATE',
            [requestRow.medicine_id]
        );
        if (medRows.length === 0 || medRows[0].status !== 'approved') {
            await conn.rollback();
            return res.redirect('/admindass?error=' + encodeURIComponent('Medicine is not approved for distribution.'));
        }
        if (new Date(medRows[0].expiry_date) <= new Date()) {
            await conn.rollback();
            return res.redirect('/admindass?error=' + encodeURIComponent('Cannot approve request for expired medicine.'));
        }

        const [[allocRow]] = await conn.query(
            `SELECT COALESCE(SUM(quantity), 0) AS allocated_qty
             FROM requests
             WHERE medicine_id = ?
               AND status IN ('approved', 'completed')`,
            [requestRow.medicine_id]
        );
        const availableQty = Math.max(Number(medRows[0].quantity) - Number(allocRow.allocated_qty || 0), 0);
        const requestedQty = Number(requestRow.quantity || medRows[0].quantity);

        if (requestedQty <= 0 || requestedQty > availableQty) {
            await conn.rollback();
            return res.redirect('/admindass?error=' + encodeURIComponent(`Insufficient inventory: requested ${requestedQty}, available ${availableQty}.`));
        }

        await conn.query(
            `UPDATE requests
             SET status = 'approved',
                 request_status = 'approved',
                 fulfillment_status = 'approved',
                 admin_remarks = ?,
                 rejection_reason = NULL,
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [remarks, adminId, req.params.id]
        );

        await conn.commit();
        return res.redirect('/admindass?success=' + encodeURIComponent('NGO medicine request approved and inventory reserved.'));
    } catch (err) {
        if (conn) {
            try { await conn.rollback(); } catch (e) { /* ignore */ }
        }
        console.error('Approve request error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to approve request.'));
    } finally {
        if (conn) conn.release();
    }
};

exports.rejectRequest = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    const reason = String((req.body && req.body.reason) || 'Request declined by administrator.').trim().slice(0, 500);
    try {
        await promisePool.query(
            `UPDATE requests
             SET status = 'rejected',
                 request_status = 'rejected',
                 fulfillment_status = 'rejected',
                 rejection_reason = ?,
                 admin_remarks = ?,
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [reason, reason, adminId, req.params.id]
        );
    } catch (err) {
        console.error('Reject request error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to reject request.'));
    }
    res.redirect('/admindass?success=' + encodeURIComponent('NGO medicine request rejected.'));
};

exports.completeRequest = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    const remarks = String((req.body && req.body.remarks) || '').trim().slice(0, 500) || null;
    try {
        const [rows] = await promisePool.query('SELECT * FROM requests WHERE id = ?', [req.params.id]);
        if (rows.length === 0 || rows[0].status !== 'approved') {
            return res.redirect('/admindass?error=' + encodeURIComponent('Only approved requests can be marked as fulfilled.'));
        }
        await promisePool.query(
            `UPDATE requests
             SET status = 'completed',
                 request_status = 'completed',
                 fulfillment_status = 'completed',
                 fulfilled_at = NOW(),
                 received_quantity = COALESCE(received_quantity, quantity),
                 admin_remarks = COALESCE(?, admin_remarks),
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [remarks, adminId, req.params.id]
        );
    } catch (err) {
        console.error('Complete request error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to mark request as fulfilled.'));
    }
    res.redirect('/admindass?success=' + encodeURIComponent('Medicine handover marked as completed.'));
};

// --- Global Medicine Knowledge Database Admin Controls ---

exports.addKnowledgeMedicine = async (req, res) => {
    try {
        const {
            generic_name,
            brand_name,
            alternative_names,
            synonyms,
            active_ingredients,
            salt_composition,
            strength,
            dosage_form,
            manufacturer,
            country,
            regulatory_authority,
            is_prescription
        } = req.body;

        if (!generic_name || !String(generic_name).trim()) {
            return res.redirect('/admindass?error=' + encodeURIComponent('Generic name is required.'));
        }

        const medPayload = {
            generic_name: String(generic_name).trim(),
            brand_name: brand_name ? String(brand_name).trim() : null,
            alternative_names: alternative_names ? String(alternative_names).trim() : null,
            synonyms: synonyms ? String(synonyms).trim() : null,
            active_ingredients: active_ingredients ? String(active_ingredients).trim() : String(generic_name).trim(),
            salt_composition: salt_composition ? String(salt_composition).trim() : null,
            strength: strength ? String(strength).trim() : null,
            dosage_form: dosage_form ? String(dosage_form).trim() : 'Tablet',
            manufacturer: manufacturer ? String(manufacturer).trim() : null,
            country: country ? String(country).trim() : 'IN',
            regulatory_authority: regulatory_authority ? String(regulatory_authority).trim() : 'CDSCO',
            approval_status: 'approved',
            is_prescription: is_prescription === 'on' || is_prescription === '1' ? 1 : 0,
            source_name: 'Admin Verified',
            verification_level: 'Manual Admin Verification'
        };
        const up = await upsertMedicineRecord(medPayload);
        await upsertBrandAlias(medPayload);

        return res.redirect('/admindass?success=' + encodeURIComponent(`Medicine ${up.medicineId} saved to knowledge database.`));
    } catch (err) {
        console.error('Add knowledge medicine error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to add medicine record.'));
    }
};

exports.editKnowledgeMedicine = async (req, res) => {
    try {
        const {
            generic_name,
            brand_name,
            alternative_names,
            synonyms,
            strength,
            dosage_form,
            manufacturer
        } = req.body;
        await promisePool.query(
            `UPDATE curechain_medicines
             SET generic_name = ?,
                 brand_name = ?,
                 alternative_names = ?,
                 synonyms = ?,
                 strength = ?,
                 dosage_form = ?,
                 manufacturer = ?
             WHERE medicine_id = ?`,
            [
                generic_name,
                brand_name || null,
                alternative_names || null,
                synonyms || null,
                strength || null,
                dosage_form || null,
                manufacturer || null,
                req.params.medicineId
            ]
        );
        return res.redirect('/admindass?success=' + encodeURIComponent('Medicine record updated.'));
    } catch (err) {
        console.error('Edit knowledge medicine error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to update medicine record.'));
    }
};

exports.toggleKnowledgeMedicine = async (req, res) => {
    try {
        await promisePool.query(
            'UPDATE curechain_medicines SET is_active = 1 - is_active WHERE medicine_id = ?',
            [req.params.medicineId]
        );
        return res.redirect('/admindass?success=' + encodeURIComponent('Medicine activation status toggled.'));
    } catch (err) {
        console.error('Toggle knowledge medicine error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to toggle medicine status.'));
    }
};

exports.triggerMedicineSync = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    try {
        await runFullSync({ triggeredBy: adminId || 'admin', openFdaPages: 2 });
        return res.redirect('/admindass?success=' + encodeURIComponent('Medicine database synchronization completed. Check sync logs for details.'));
    } catch (err) {
        console.error('Trigger sync error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Synchronization encountered an error.'));
    }
};

exports.verifyUnknownMedicine = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    try {
        const [rows] = await promisePool.query(
            'SELECT * FROM unknown_medicine_requests WHERE id = ?',
            [req.params.id]
        );
        if (rows.length === 0) {
            return res.redirect('/admindass?error=' + encodeURIComponent('Unknown medicine request not found.'));
        }
        const r = rows[0];
        const genericName = String(req.body.generic_name || r.generic_name || r.requested_name).trim();
        const brandName = String(req.body.brand_name || r.requested_name).trim();

        const verifiedPayload = {
            generic_name: genericName,
            brand_name: brandName,
            strength: req.body.strength || r.strength || null,
            dosage_form: req.body.dosage_form || r.dosage_form || 'Tablet',
            manufacturer: req.body.manufacturer || r.manufacturer || null,
            country: r.country || 'IN',
            regulatory_authority: r.country === 'US' ? 'US FDA' : 'CDSCO',
            approval_status: 'approved',
            source_name: 'Admin Verified Request',
            verification_level: 'Manual Admin Verification'
        };
        const up = await upsertMedicineRecord(verifiedPayload);
        await upsertBrandAlias(verifiedPayload);

        await promisePool.query(
            `UPDATE unknown_medicine_requests
             SET status = 'verified_added',
                 added_medicine_id = ?,
                 admin_notes = ?,
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [up.medicineId, req.body.admin_notes || 'Verified and added to CureChain database.', adminId, req.params.id]
        );

        return res.redirect('/admindass?success=' + encodeURIComponent(`Added ${brandName} (${up.medicineId}) to CureChain database.`));
    } catch (err) {
        console.error('Verify unknown medicine error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to verify unknown medicine request.'));
    }
};

exports.rejectUnknownMedicine = async (req, res) => {
    const adminId = req.session.admin && req.session.admin.admin_id;
    try {
        await promisePool.query(
            `UPDATE unknown_medicine_requests
             SET status = 'rejected',
                 admin_notes = ?,
                 reviewed_by = ?,
                 reviewed_at = NOW()
             WHERE id = ?`,
            [req.body.admin_notes || 'Could not be verified.', adminId, req.params.id]
        );
        return res.redirect('/admindass?success=' + encodeURIComponent('Unknown medicine request rejected.'));
    } catch (err) {
        console.error('Reject unknown medicine error:', err.message);
        return res.redirect('/admindass?error=' + encodeURIComponent('Failed to reject unknown medicine request.'));
    }
};

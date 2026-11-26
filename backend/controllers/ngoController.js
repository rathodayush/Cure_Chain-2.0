const { promisePool } = require('../config/database');

exports.getDashboard = async (req, res) => {
    try {
        const ngo_id = req.session.user.ngo_id;

        // Available medicines (approved, not yet requested by this NGO)
        const [requests] = await promisePool.query(
            `SELECT medicines.*,
                    donors.name,
                    requests.status AS request_status
             FROM medicines
             LEFT JOIN donors ON medicines.donor_id = donors.donor_id
             LEFT JOIN requests ON medicines.id = requests.medicine_id AND requests.ngo_id = ?
             WHERE medicines.status = 'approved'
               AND (requests.status IS NULL)`,
            [ngo_id]
        );

        // Approved requests for this NGO
        const [approved] = await promisePool.query(
            `SELECT requests.*,
                    medicines.medicine_name,
                    medicines.quantity,
                    donors.name AS donor_name,
                    donors.phone,
                    donors.address
             FROM requests
             JOIN medicines ON requests.medicine_id = medicines.id
             JOIN donors ON medicines.donor_id = donors.donor_id
             WHERE requests.ngo_id = ?
               AND requests.status = 'approved'`,
            [ngo_id]
        );

        // Completed requests for this NGO
        const [completed] = await promisePool.query(
            `SELECT requests.*,
                    medicines.medicine_name,
                    medicines.quantity,
                    donors.name AS donor_name
             FROM requests
             JOIN medicines ON requests.medicine_id = medicines.id
             JOIN donors ON medicines.donor_id = donors.donor_id
             WHERE requests.ngo_id = ?
               AND requests.status = 'completed'`,
            [ngo_id]
        );

        // Pending requests for this NGO (stock in pipeline)
        const [pending] = await promisePool.query(
            `SELECT requests.*,
                    medicines.medicine_name,
                    medicines.quantity
             FROM requests
             JOIN medicines ON requests.medicine_id = medicines.id
             WHERE requests.ngo_id = ?
               AND requests.status = 'pending'`,
            [ngo_id]
        );

        // Stock: total approved medicine quantities available to this NGO
        const [[stockRow]] = await promisePool.query(
            `SELECT COALESCE(SUM(medicines.quantity), 0) AS total_stock
             FROM requests
             JOIN medicines ON requests.medicine_id = medicines.id
             WHERE requests.ngo_id = ?
               AND requests.status = 'approved'`,
            [ngo_id]
        );

        res.render('ngodassboard', {
            user: req.session.user,
            counts: {
                new: requests.length,
                approved: approved.length,
                completed: completed.length,
                stock: stockRow.total_stock
            },
            requests,
            approved,
            completed,
            stock: approved // Show approved medicines as stock items
        });
    } catch (err) {
        console.error('NGO dashboard error:', err.message);
        res.status(500).send('Database Error');
    }
};

exports.sendRequest = async (req, res) => {
    try {
        const medicine_id = req.params.id;
        const ngo_id = req.session.user.ngo_id;

        // Check if request already exists (prevent duplicates)
        const [existing] = await promisePool.query(
            'SELECT id FROM requests WHERE medicine_id = ? AND ngo_id = ?',
            [medicine_id, ngo_id]
        );

        if (existing.length > 0) {
            return res.redirect('/ngodassboard?error=' + encodeURIComponent('You have already requested this medicine.'));
        }

        // Verify medicine exists and is approved
        const [med] = await promisePool.query(
            'SELECT id, quantity FROM medicines WHERE id = ? AND status = ?',
            [medicine_id, 'approved']
        );

        if (med.length === 0) {
            return res.redirect('/ngodassboard?error=' + encodeURIComponent('Medicine not available.'));
        }

        await promisePool.query(
            'INSERT INTO requests (medicine_id, ngo_id, quantity, status) VALUES (?, ?, ?, ?)',
            [medicine_id, ngo_id, med[0].quantity, 'pending']
        );

        res.redirect('/ngodassboard');
    } catch (err) {
        console.error('Send request error:', err.message);
        res.redirect('/ngodassboard?error=' + encodeURIComponent('Error sending request.'));
    }
};

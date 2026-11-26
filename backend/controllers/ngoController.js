const { promisePool } = require('../config/database');

exports.getDashboard = async (req, res) => {
    try {
        const ngo_id = req.session.user.ngo_id;

        const [requests] = await promisePool.query(
            `SELECT medicines.*,
                    donors.name,
                    requests.status
             FROM medicines
             LEFT JOIN donors ON medicines.donor_id = donors.donor_id
             LEFT JOIN requests ON medicines.id = requests.medicine_id AND requests.ngo_id = ?
             WHERE medicines.status = 'approved'
               AND (requests.status IS NULL OR requests.status = 'pending')`,
            [ngo_id]
        );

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

        res.render('ngodassboard', {
            user: req.session.user,
            counts: {
                new: requests.length,
                approved: approved.length,
                completed: 0,
                stock: 0
            },
            requests,
            approved,
            completed: [],
            stock: []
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

        await promisePool.query(
            'INSERT INTO requests (medicine_id, ngo_id, status) VALUES (?, ?, ?)',
            [medicine_id, ngo_id, 'pending']
        );

        res.redirect('/ngodassboard');
    } catch (err) {
        console.error('Send request error:', err.message);
        res.redirect('/ngodassboard');
    }
};

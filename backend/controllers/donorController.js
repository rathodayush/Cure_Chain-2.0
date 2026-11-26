const { promisePool } = require('../config/database');

exports.getDashboard = async (req, res) => {
    try {
        const donor_id = req.session.user.donor_id;

        const [medicines] = await promisePool.query(
            'SELECT * FROM medicines WHERE donor_id = ?',
            [donor_id]
        );

        const [requestedMedicines] = await promisePool.query(
            `SELECT requests.status,
                    medicines.medicine_name,
                    medicines.quantity,
                    ngos.ngo_name
             FROM requests
             JOIN medicines ON requests.medicine_id = medicines.id
             JOIN ngos ON requests.ngo_id = ngos.ngo_id
             WHERE medicines.donor_id = ?`,
            [donor_id]
        );

        res.render('donordassboard', {
            user: req.session.user,
            medicines,
            requestedMedicines
        });
    } catch (err) {
        console.error('Donor dashboard error:', err.message);
        res.status(500).send('Database Error');
    }
};

exports.postDonate = async (req, res) => {
    try {
        const { med, type, qty, exp, desc } = req.body;
        const donor_id = req.session.user.donor_id;

        if (!req.file) {
            return res.send("<script>alert('Please upload a medicine image'); window.location.href='/donordass';</script>");
        }

        const expiry = new Date(exp);
        if (Number.isNaN(expiry.getTime())) {
            return res.send("<script>alert('Invalid expiry date'); window.location.href='/donordass';</script>");
        }

        const minExpiry = new Date();
        minExpiry.setMonth(minExpiry.getMonth() + 5);

        if (expiry <= minExpiry) {
            return res.send("<script>alert('Medicine expiry must be at least 5 months ahead'); window.location.href='/donordass';</script>");
        }

        const quantity = parseInt(qty, 10);
        if (Number.isNaN(quantity) || quantity <= 0) {
            return res.send("<script>alert('Invalid quantity'); window.location.href='/donordass';</script>");
        }

        await promisePool.query(
            `INSERT INTO medicines
             (medicine_name, medicine_type, quantity, expiry_date, description, image, donor_id, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`,
            [med, type, quantity, exp, desc, req.file.filename, donor_id]
        );

        res.redirect('/donordass');
    } catch (err) {
        console.error('Donate error:', err.message);
        res.status(500).send('Medicine insert error');
    }
};

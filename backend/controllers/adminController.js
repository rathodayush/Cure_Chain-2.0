const { promisePool } = require('../config/database');

exports.getDashboard = async (req, res) => {
    try {
        const [[ngos], [donors], [medicines], [requests]] = await Promise.all([
            promisePool.query('SELECT * FROM ngos'),
            promisePool.query('SELECT * FROM donors'),
            promisePool.query(
                `SELECT medicines.*, donors.name
                 FROM medicines
                 LEFT JOIN donors ON medicines.donor_id = donors.donor_id
                 ORDER BY medicines.id DESC`
            ),
            promisePool.query(
                `SELECT requests.*,
                        medicines.medicine_name,
                        medicines.quantity,
                        donors.name AS donor_name,
                        ngos.ngo_name
                 FROM requests
                 JOIN medicines ON requests.medicine_id = medicines.id
                 JOIN donors ON medicines.donor_id = donors.donor_id
                 JOIN ngos ON requests.ngo_id = ngos.ngo_id`
            )
        ]);

        res.render('mainadmin', {
            admin: req.session.admin,
            ngos,
            donors,
            medicines,
            requests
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
        await promisePool.query("UPDATE ngos SET status = 'approved' WHERE ngo_id = ?", [req.params.id]);
    } catch (err) {
        console.error('Approve NGO error:', err.message);
    }
    res.redirect('/admindass');
};

exports.rejectNgo = async (req, res) => {
    try {
        await promisePool.query("UPDATE ngos SET status = 'rejected' WHERE ngo_id = ?", [req.params.id]);
    } catch (err) {
        console.error('Reject NGO error:', err.message);
    }
    res.redirect('/admindass');
};

exports.approveMedicine = async (req, res) => {
    try {
        await promisePool.query("UPDATE medicines SET status = 'approved' WHERE id = ?", [req.params.id]);
    } catch (err) {
        console.error('Approve medicine error:', err.message);
    }
    res.redirect('/admindass');
};

exports.rejectMedicine = async (req, res) => {
    try {
        await promisePool.query("UPDATE medicines SET status = 'rejected' WHERE id = ?", [req.params.id]);
    } catch (err) {
        console.error('Reject medicine error:', err.message);
    }
    res.redirect('/admindass');
};

exports.approveRequest = async (req, res) => {
    try {
        await promisePool.query("UPDATE requests SET status = 'approved' WHERE id = ?", [req.params.id]);
    } catch (err) {
        console.error('Approve request error:', err.message);
    }
    res.redirect('/admindass');
};

exports.rejectRequest = async (req, res) => {
    try {
        await promisePool.query("UPDATE requests SET status = 'rejected' WHERE id = ?", [req.params.id]);
    } catch (err) {
        console.error('Reject request error:', err.message);
    }
    res.redirect('/admindass');
};

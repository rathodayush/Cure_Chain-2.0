const { promisePool } = require('../config/database');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

exports.getHome = (req, res) => {
    if (req.session.user) {
        if (req.session.type === 'donor') {
            return res.redirect('/donordass');
        }
        if (req.session.type === 'ngo') {
            return res.redirect('/ngodassboard');
        }
    }
    if (req.session.admin) {
        return res.redirect('/admindass');
    }
    res.render('index', { user: null, userType: null });
};

exports.postFeedback = async (req, res) => {
    try {
        const { name, email, message } = req.body;
        await promisePool.query(
            'INSERT INTO feedbacks (name, email, message) VALUES (?, ?, ?)',
            [name, email, message]
        );
        res.redirect('/');
    } catch (err) {
        console.error('Feedback error:', err.message);
        res.status(500).send('Error saving feedback');
    }
};

exports.getUsersLogin = (req, res) => {
    if (req.session.user) {
        if (req.session.type === 'donor') {
            return res.redirect('/donordass');
        }
        if (req.session.type === 'ngo') {
            return res.redirect('/ngodassboard');
        }
    }
    res.render('mainlogin');
};

exports.postRegister = async (req, res) => {
    const { type } = req.body;
    const document = req.file ? req.file.filename : null;

    try {
        if (type === 'donor') {
            const { name, email, password, phone, address, age } = req.body;
            if (!email || !EMAIL_REGEX.test(email)) {
                return res.redirect('/usersLogin?error=' + encodeURIComponent('Please enter a valid email address.'));
            }

            const [lastRows] = await promisePool.query(
                'SELECT donor_id FROM donors ORDER BY id DESC LIMIT 1'
            );
            let newId = 'D001';
            if (lastRows.length > 0 && lastRows[0].donor_id) {
                const num = parseInt(lastRows[0].donor_id.substring(1), 10) + 1;
                newId = 'D' + String(num).padStart(3, '0');
            }

            await promisePool.query(
                `INSERT INTO donors
                 (donor_id, name, email, password, phone, address, age, document, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
                [newId, name, email, password, phone, address, age, document]
            );

            return res.redirect('/usersLogin?registeredEmail=' + encodeURIComponent(email));
        }

        if (type === 'ngo') {
            const { ngo_name, registration_number, email, password, contact_person, phone, address, description } = req.body;
            if (!email || !EMAIL_REGEX.test(email)) {
                return res.redirect('/usersLogin?error=' + encodeURIComponent('Please enter a valid email address.'));
            }

            const [lastRows] = await promisePool.query(
                'SELECT ngo_id FROM ngos ORDER BY id DESC LIMIT 1'
            );
            let newId = 'N001';
            if (lastRows.length > 0 && lastRows[0].ngo_id) {
                const num = parseInt(lastRows[0].ngo_id.substring(1), 10) + 1;
                newId = 'N' + String(num).padStart(3, '0');
            }

            await promisePool.query(
                `INSERT INTO ngos
                 (ngo_id, ngo_name, registration_number, email, password, contact_person, phone, address, description, document, status)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
                [newId, ngo_name, registration_number, email, password, contact_person, phone, address, description, document]
            );

            return res.redirect('/usersLogin?registeredEmail=' + encodeURIComponent(email));
        }

        return res.redirect('/usersLogin?error=' + encodeURIComponent('Invalid registration type.'));
    } catch (err) {
        console.error('Registration error:', err.message);
        const msg = type === 'ngo'
            ? 'Error registering NGO. Email or registration number might already be in use.'
            : 'Error registering donor. Email might already be in use.';
        return res.redirect('/usersLogin?error=' + encodeURIComponent(msg));
    }
};

exports.postLogin = async (req, res) => {
    const { email, password } = req.body;

    try {
        const [donorResult] = await promisePool.query(
            'SELECT * FROM donors WHERE email = ? AND password = ?',
            [email, password]
        );

        if (donorResult.length > 0) {
            if (donorResult[0].status !== 'approved') {
                return res.redirect('/usersLogin?error=' + encodeURIComponent('Admin approval pending. Please wait until your account is verified.'));
            }
            req.session.user = donorResult[0];
            req.session.type = 'donor';
            return res.redirect('/donordass');
        }

        const [ngoResult] = await promisePool.query(
            'SELECT * FROM ngos WHERE email = ? AND password = ?',
            [email, password]
        );

        if (ngoResult.length > 0) {
            if (ngoResult[0].status !== 'approved') {
                return res.redirect('/usersLogin?error=' + encodeURIComponent('Admin approval pending. Please wait until your account is verified.'));
            }
            req.session.user = ngoResult[0];
            req.session.type = 'ngo';
            return res.redirect('/ngodassboard');
        }

        return res.redirect('/usersLogin?error=' + encodeURIComponent('Invalid Email or Password'));
    } catch (err) {
        console.error('Login error:', err.message);
        return res.redirect('/usersLogin?error=' + encodeURIComponent('Database Error'));
    }
};

exports.getUpdatePassword = (req, res) => {
    res.render('updatepassword');
};

exports.postUpdatePassword = async (req, res) => {
    const { old_pass, reset_email, npassword, cpassword } = req.body;

    if (!npassword || npassword !== cpassword) {
        return res.send('Passwords do not match');
    }

    try {
        const [donorResult] = await promisePool.query(
            'SELECT * FROM donors WHERE email = ?',
            [reset_email]
        );

        if (donorResult.length > 0) {
            if (donorResult[0].status !== 'approved') {
                return res.send('Admin approval pending');
            }
            if (donorResult[0].password !== old_pass) {
                return res.send('Old password incorrect');
            }
            await promisePool.query(
                'UPDATE donors SET password = ? WHERE email = ?',
                [npassword, reset_email]
            );
            return res.send('Password updated successfully');
        }

        const [ngoResult] = await promisePool.query(
            'SELECT * FROM ngos WHERE email = ?',
            [reset_email]
        );

        if (ngoResult.length > 0) {
            if (ngoResult[0].status !== 'approved') {
                return res.send('Admin approval pending');
            }
            if (ngoResult[0].password !== old_pass) {
                return res.send('Old password incorrect');
            }
            await promisePool.query(
                'UPDATE ngos SET password = ? WHERE email = ?',
                [npassword, reset_email]
            );
            return res.send('Password updated successfully');
        }

        return res.send('Email not found');
    } catch (err) {
        console.error('Update password error:', err.message);
        return res.status(500).send('Database Error');
    }
};

exports.postLogout = (req, res) => {
    if (req.session.admin) {
        req.session.destroy(() => {
            res.redirect('/adminlogin');
        });
    } else {
        req.session.destroy(() => {
            res.redirect('/usersLogin');
        });
    }
};

exports.getAdminLogin = (req, res) => {
    if (req.session.admin) {
        return res.redirect('/admindass');
    }
    res.render('adminlogin');
};

exports.postAdminLogin = async (req, res) => {
    const { email, password } = req.body;

    try {
        const [result] = await promisePool.query(
            'SELECT * FROM admins WHERE email = ? AND password = ?',
            [email, password]
        );

        if (result.length > 0) {
            req.session.admin = result[0];
            return res.redirect('/admindass');
        }

        return res.redirect('/adminlogin?error=' + encodeURIComponent('Invalid Email or Password'));
    } catch (err) {
        console.error('Admin login error:', err.message);
        return res.redirect('/adminlogin?error=' + encodeURIComponent('Database Error'));
    }
};

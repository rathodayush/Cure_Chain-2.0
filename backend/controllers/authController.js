const config = require('../config/env');
const { promisePool } = require('../config/database');
const {
    hashPassword,
    verifyAndMigratePassword,
    sanitizeAccount
} = require('../utils/password');

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function regenerateSession(req, setupFn) {
    return new Promise((resolve, reject) => {
        const csrfToken = req.session ? req.session.csrfToken : null;
        req.session.regenerate((err) => {
            if (err) return reject(err);
            if (csrfToken) req.session.csrfToken = csrfToken;
            setupFn();
            req.session.save((saveErr) => {
                if (saveErr) return reject(saveErr);
                resolve();
            });
        });
    });
}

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
            if (!password || password.length < 6) {
                return res.redirect('/usersLogin?error=' + encodeURIComponent('Password must be at least 6 characters long.'));
            }

            const hashedPassword = await hashPassword(password);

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
                [newId, name, email, hashedPassword, phone, address, age, document]
            );

            return res.redirect('/usersLogin?registeredEmail=' + encodeURIComponent(email));
        }

        if (type === 'ngo') {
            const { ngo_name, registration_number, email, password, contact_person, phone, address, description } = req.body;
            if (!email || !EMAIL_REGEX.test(email)) {
                return res.redirect('/usersLogin?error=' + encodeURIComponent('Please enter a valid email address.'));
            }
            if (!password || password.length < 6) {
                return res.redirect('/usersLogin?error=' + encodeURIComponent('Password must be at least 6 characters long.'));
            }

            const hashedPassword = await hashPassword(password);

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
                [newId, ngo_name, registration_number, email, hashedPassword, contact_person, phone, address, description, document]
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
            'SELECT * FROM donors WHERE email = ?',
            [email]
        );

        if (donorResult.length > 0) {
            const donor = donorResult[0];
            const valid = await verifyAndMigratePassword(password, donor.password, 'donors', 'id', donor.id);
            if (!valid) {
                return res.redirect('/usersLogin?error=' + encodeURIComponent('Invalid Email or Password'));
            }
            if (donor.status !== 'approved') {
                return res.redirect('/usersLogin?error=' + encodeURIComponent('Admin approval pending. Please wait until your account is verified.'));
            }
            await regenerateSession(req, () => {
                req.session.user = sanitizeAccount(donor);
                req.session.type = 'donor';
            });
            return res.redirect('/donordass');
        }

        const [ngoResult] = await promisePool.query(
            'SELECT * FROM ngos WHERE email = ?',
            [email]
        );

        if (ngoResult.length > 0) {
            const ngo = ngoResult[0];
            const valid = await verifyAndMigratePassword(password, ngo.password, 'ngos', 'id', ngo.id);
            if (!valid) {
                return res.redirect('/usersLogin?error=' + encodeURIComponent('Invalid Email or Password'));
            }
            if (ngo.status !== 'approved') {
                return res.redirect('/usersLogin?error=' + encodeURIComponent('Admin approval pending. Please wait until your account is verified.'));
            }
            await regenerateSession(req, () => {
                req.session.user = sanitizeAccount(ngo);
                req.session.type = 'ngo';
            });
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

    if (!npassword || npassword.length < 6) {
        return res.send('New password must be at least 6 characters long');
    }
    if (npassword !== cpassword) {
        return res.send('Passwords do not match');
    }

    try {
        const [donorResult] = await promisePool.query(
            'SELECT * FROM donors WHERE email = ?',
            [reset_email]
        );

        if (donorResult.length > 0) {
            const donor = donorResult[0];
            if (donor.status !== 'approved') {
                return res.send('Admin approval pending');
            }
            const valid = await verifyAndMigratePassword(old_pass, donor.password, 'donors', 'id', donor.id);
            if (!valid) {
                return res.send('Old password incorrect');
            }
            const hashed = await hashPassword(npassword);
            await promisePool.query(
                'UPDATE donors SET password = ? WHERE id = ?',
                [hashed, donor.id]
            );
            return res.send('Password updated successfully');
        }

        const [ngoResult] = await promisePool.query(
            'SELECT * FROM ngos WHERE email = ?',
            [reset_email]
        );

        if (ngoResult.length > 0) {
            const ngo = ngoResult[0];
            if (ngo.status !== 'approved') {
                return res.send('Admin approval pending');
            }
            const valid = await verifyAndMigratePassword(old_pass, ngo.password, 'ngos', 'id', ngo.id);
            if (!valid) {
                return res.send('Old password incorrect');
            }
            const hashed = await hashPassword(npassword);
            await promisePool.query(
                'UPDATE ngos SET password = ? WHERE id = ?',
                [hashed, ngo.id]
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
    const isAdmin = Boolean(req.session && req.session.admin);
    const redirectTarget = isAdmin ? '/adminlogin' : '/usersLogin';
    const cookieOptions = {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: config.nodeEnv === 'production'
    };

    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');

    if (!req.session) {
        res.clearCookie('connect.sid', cookieOptions);
        return res.redirect(redirectTarget);
    }

    req.session.admin = null;
    req.session.user = null;
    req.session.type = null;

    req.session.destroy((err) => {
        if (err) {
            console.error('Logout session destroy error:', err.message);
        }
        res.clearCookie('connect.sid', cookieOptions);
        res.redirect(redirectTarget);
    });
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
            'SELECT * FROM admins WHERE email = ?',
            [email]
        );

        if (result.length > 0) {
            const admin = result[0];
            const valid = await verifyAndMigratePassword(password, admin.password, 'admins', 'admin_id', admin.admin_id);
            if (valid) {
                await regenerateSession(req, () => {
                    req.session.admin = sanitizeAccount(admin);
                });
                return res.redirect('/admindass');
            }
        }

        return res.redirect('/adminlogin?error=' + encodeURIComponent('Invalid Email or Password'));
    } catch (err) {
        console.error('Admin login error:', err.message);
        return res.redirect('/adminlogin?error=' + encodeURIComponent('Database Error'));
    }
};

/**
 * Ensures any user (donor or NGO) is logged in.
 */
function requireAuth(req, res, next) {
    if (!req.session || !req.session.user) {
        return res.redirect('/usersLogin');
    }
    next();
}

/**
 * Ensures the logged-in user is a donor.
 */
function requireDonor(req, res, next) {
    if (!req.session || !req.session.user || req.session.type !== 'donor') {
        return res.redirect('/usersLogin');
    }
    next();
}

/**
 * Ensures the logged-in user is an NGO.
 */
function requireNGO(req, res, next) {
    if (!req.session || !req.session.user || req.session.type !== 'ngo') {
        return res.redirect('/usersLogin');
    }
    next();
}

/**
 * Ensures an admin is logged in.
 */
function requireAdmin(req, res, next) {
    if (!req.session || !req.session.admin) {
        return res.redirect('/adminlogin');
    }
    next();
}

module.exports = {
    requireAuth,
    requireDonor,
    requireNGO,
    requireAdmin
};

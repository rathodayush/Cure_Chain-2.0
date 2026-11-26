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
 * Returns 401 JSON for API/AJAX requests and redirects to /adminlogin for page requests.
 */
function requireAdmin(req, res, next) {
    if (!req.session || !req.session.admin || !req.session.admin.admin_id) {
        const isApiRequest =
            req.originalUrl.startsWith('/api/') ||
            req.xhr ||
            (req.headers.accept && req.headers.accept.includes('application/json'));

        if (isApiRequest) {
            return res.status(401).json({ authenticated: false, error: 'Unauthorized' });
        }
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

function isApiRequest(req) {
    return (
        req.originalUrl.startsWith('/api/') ||
        req.xhr ||
        (req.headers.accept && req.headers.accept.includes('application/json'))
    );
}

/**
 * Ensures any user (donor or NGO) is logged in.
 */
function requireAuth(req, res, next) {
    if (!req.session || !req.session.user) {
        if (isApiRequest(req)) {
            return res.status(401).json({ authenticated: false, error: 'Unauthorized' });
        }
        return res.redirect('/usersLogin');
    }
    next();
}

/**
 * Ensures the logged-in user is a donor.
 */
function requireDonor(req, res, next) {
    if (!req.session || !req.session.user || req.session.type !== 'donor') {
        if (isApiRequest(req)) {
            const status = req.session && req.session.user ? 403 : 401;
            return res.status(status).json({
                authenticated: false,
                error: status === 403 ? 'Forbidden: Donor access only' : 'Unauthorized'
            });
        }
        if (req.session && req.session.user && req.session.type === 'ngo') {
            return res.redirect('/ngodassboard');
        }
        if (req.session && req.session.admin) {
            return res.redirect('/admindass');
        }
        return res.redirect('/usersLogin?role=donor');
    }
    next();
}

/**
 * Ensures the logged-in user is an NGO.
 */
function requireNGO(req, res, next) {
    if (!req.session || !req.session.user || req.session.type !== 'ngo') {
        if (isApiRequest(req)) {
            const status = req.session && req.session.user ? 403 : 401;
            return res.status(status).json({
                authenticated: false,
                error: status === 403 ? 'Forbidden: NGO access only' : 'Unauthorized'
            });
        }
        if (req.session && req.session.user && req.session.type === 'donor') {
            return res.redirect('/donordass');
        }
        if (req.session && req.session.admin) {
            return res.redirect('/admindass');
        }
        return res.redirect('/usersLogin?role=ngo');
    }
    next();
}

/**
 * Ensures an admin is logged in.
 * Returns 401 JSON for API/AJAX requests and redirects to /adminlogin for page requests.
 */
function requireAdmin(req, res, next) {
    if (!req.session || !req.session.admin || !req.session.admin.admin_id) {
        if (isApiRequest(req)) {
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

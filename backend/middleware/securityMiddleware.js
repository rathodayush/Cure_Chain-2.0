const crypto = require('crypto');

/**
 * Sets baseline HTTP security headers on all responses.
 */
function securityHeaders(req, res, next) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-XSS-Protection', '0');
    next();
}

/**
 * Generates and exposes a per-session CSRF token in res.locals.csrfToken.
 */
function attachCsrfToken(req, res, next) {
    if (req.session) {
        if (!req.session.csrfToken) {
            req.session.csrfToken = crypto.randomBytes(32).toString('hex');
        }
        res.locals.csrfToken = req.session.csrfToken;
    } else {
        res.locals.csrfToken = '';
    }
    next();
}

/**
 * Verifies CSRF token from body._csrf or x-csrf-token header on mutating requests.
 */
function verifyCsrf(req, res, next) {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
        return next();
    }

    const sessionToken = req.session && req.session.csrfToken;
    const submittedToken = (req.body && req.body._csrf) || req.headers['x-csrf-token'];

    if (!sessionToken || !submittedToken || sessionToken !== submittedToken) {
        return res.status(403).send('Invalid or missing CSRF token. Please refresh the page and try again.');
    }
    next();
}

/**
 * Simple in-memory rate limiter for authentication endpoints.
 */
function createRateLimiter({ windowMs = 15 * 60 * 1000, max = 25 } = {}) {
    const hits = new Map();

    return function rateLimiter(req, res, next) {
        const key = req.ip || req.connection.remoteAddress || 'unknown';
        const now = Date.now();
        const entry = hits.get(key);

        if (!entry || now > entry.resetAt) {
            hits.set(key, { count: 1, resetAt: now + windowMs });
            return next();
        }

        entry.count += 1;
        if (entry.count > max) {
            return res.status(429).send('Too many attempts. Please wait a few minutes and try again.');
        }

        next();
    };
}

module.exports = {
    securityHeaders,
    attachCsrfToken,
    verifyCsrf,
    createRateLimiter
};

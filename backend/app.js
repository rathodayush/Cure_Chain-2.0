const express = require('express');
const path = require('path');
const methodOverride = require('method-override');
const session = require('express-session');

const config = require('./config/env');
const { uploadsDir } = require('./middleware/uploadMiddleware');
const { errorHandler } = require('./middleware/errorMiddleware');
const {
    securityHeaders,
    attachCsrfToken,
    verifyCsrf
} = require('./middleware/securityMiddleware');

const authRoutes = require('./routes/authRoutes');
const donorRoutes = require('./routes/donorRoutes');
const ngoRoutes = require('./routes/ngoRoutes');
const adminRoutes = require('./routes/adminRoutes');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(securityHeaders);

app.use(methodOverride('_method'));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Views and static assets live in ../frontend/
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '../frontend/views'));
app.use(express.static(path.join(__dirname, '../frontend/public')));
// Serve uploads behind authentication (donor, NGO, or admin must be logged in)
app.use('/uploads', (req, res, next) => {
    if (req.session && (req.session.user || req.session.admin)) {
        return next();
    }
    return res.status(401).send('Unauthorized');
}, express.static(uploadsDir));

// Session configuration
app.use(session({
    secret: config.session.secret,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: config.nodeEnv === 'production',
        maxAge: config.session.maxAgeMs
    }
}));

// Expose CSRF token to all EJS templates and verify on non-multipart mutations
// (multipart routes verify CSRF immediately after multer parses req.body)
app.use(attachCsrfToken);
app.use((req, res, next) => {
    if (req.is('multipart/form-data')) {
        return next();
    }
    return verifyCsrf(req, res, next);
});

// Prevent caching of authenticated pages
app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store, no-cache, must-revalidate, private');
    res.set('Pragma', 'no-cache');
    res.set('Expires', '0');
    next();
});

// Health check endpoint for Render
app.get('/healthz', (req, res) => {
    res.status(200).json({ ok: true });
});

// Routes
app.use('/', authRoutes);
app.use('/', donorRoutes);
app.use('/', ngoRoutes);
app.use('/', adminRoutes);

// Error handler
app.use(errorHandler);

module.exports = app;

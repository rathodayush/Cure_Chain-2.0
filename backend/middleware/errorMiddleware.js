/**
 * Global Express error-handling middleware.
 * Avoids exposing stack traces or internal DB details to users.
 */
function errorHandler(err, req, res, next) {
    console.error('Unhandled error:', err.message);

    if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(400).send('Uploaded file exceeds the 5 MB size limit.');
    }

    if (err.message && (err.message.includes('Only JPG') || err.message.includes('medicine photographs'))) {
        return res.status(400).send(err.message);
    }

    if (res.headersSent) {
        return next(err);
    }

    res.status(err.status || 500).send('An unexpected error occurred. Please try again.');
}

module.exports = {
    errorHandler
};

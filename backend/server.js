const config = require('./config/env');
const { ensureSchemaColumns } = require('./config/database');
const app = require('./app');

async function startServer() {
    await ensureSchemaColumns();

    app.listen(config.port, () => {
        console.log(`Cure_Chain server running on port ${config.port} (${config.nodeEnv})`);
    });
}

startServer().catch((err) => {
    console.error('Failed to start server:', err.message);
    process.exit(1);
});

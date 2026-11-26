const fs = require('fs');
const path = require('path');

/**
 * Loads environment variables from the project root .env file if present,
 * without overriding variables already set in the process environment.
 */
function loadEnv() {
    const envPath = path.resolve(__dirname, '../../.env');
    if (!fs.existsSync(envPath)) return;

    const lines = fs.readFileSync(envPath, 'utf8').split(/\r?\n/);
    for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        const eqIdx = line.indexOf('=');
        if (eqIdx === -1) continue;

        const key = line.slice(0, eqIdx).trim();
        let value = line.slice(eqIdx + 1).trim();
        if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
        ) {
            value = value.slice(1, -1);
        }
        if (!(key in process.env)) {
            process.env[key] = value;
        }
    }
}

loadEnv();

module.exports = {
    port: parseInt(process.env.PORT || '4040', 10),
    nodeEnv: process.env.NODE_ENV || 'development',
    db: {
        host: process.env.DB_HOST || 'localhost',
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'curechain',
        connectionLimit: parseInt(process.env.DB_CONNECTION_LIMIT || '10', 10)
    },
    session: {
        secret: process.env.SESSION_SECRET || 'curechain_fallback_dev_secret',
        maxAgeMs: parseInt(process.env.SESSION_MAX_AGE_MS || String(60 * 60 * 1000), 10)
    }
};

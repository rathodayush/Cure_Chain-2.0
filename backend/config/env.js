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
    uploadsDir: process.env.UPLOADS_DIR
        ? path.resolve(process.env.UPLOADS_DIR)
        : path.resolve(__dirname, '../uploads'),
    db: {
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT || '3306', 10),
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'curechain',
        ssl: String(process.env.DB_SSL || '').toLowerCase() === 'true',
        connectionLimit: parseInt(process.env.DB_CONNECTION_LIMIT || '10', 10)
    },
    session: {
        secret: process.env.SESSION_SECRET || 'curechain_fallback_dev_secret',
        maxAgeMs: parseInt(process.env.SESSION_MAX_AGE_MS || String(60 * 60 * 1000), 10)
    },
    medicineValidation: {
        minShelfLifeMonths: parseInt(process.env.MIN_SHELF_LIFE_MONTHS || '5', 10),
        nearExpiryFlagMonths: parseInt(process.env.NEAR_EXPIRY_FLAG_MONTHS || '6', 10),
        expiryMonthOnlyPolicy: process.env.EXPIRY_MONTH_ONLY_POLICY || 'end_of_month',
        ocrMinConfidence: parseInt(process.env.OCR_MIN_CONFIDENCE || '45', 10),
        catalogApiUrl: (process.env.MEDICINE_CATALOG_API_URL || '').trim(),
        catalogApiKey: (process.env.MEDICINE_CATALOG_API_KEY || '').trim(),
        abdm: {
            env: process.env.ABDM_ENV || 'sandbox',
            authUrl: process.env.ABDM_AUTH_URL || 'https://dev.abdm.gov.in/api/v0.5/sessions',
            baseUrl: (process.env.ABDM_DRUG_REGISTRY_URL || 'https://drugregistrysbx.abdm.gov.in/dr/v3').replace(/\/+$/, ''),
            clientId: (process.env.ABDM_CLIENT_ID || '').trim(),
            clientSecret: (process.env.ABDM_CLIENT_SECRET || '').trim()
        },
        rxnavBaseUrl: (process.env.RXNAV_BASE_URL || 'https://rxnav.nlm.nih.gov/REST').replace(/\/+$/, ''),
        openFdaBaseUrl: (process.env.OPENFDA_BASE_URL || 'https://api.fda.gov/drug').replace(/\/+$/, ''),
        openFdaApiKey: (process.env.OPENFDA_API_KEY || '').trim(),
        syncBatchSize: parseInt(process.env.MEDICINE_SYNC_BATCH_SIZE || '100', 10),
        cacheTtlHours: parseInt(process.env.MEDICINE_CACHE_TTL_HOURS || '24', 10)
    }
};

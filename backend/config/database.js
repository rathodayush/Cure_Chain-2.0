const mysql = require('mysql2');
const config = require('./env');

const pool = mysql.createPool({
    host: config.db.host,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    waitForConnections: true,
    connectionLimit: config.db.connectionLimit,
    queueLimit: 0
});

const promisePool = pool.promise();

/**
 * Ensures non-destructive startup column checks run safely.
 */
async function ensureSchemaColumns() {
    const safeAlter = async (sql) => {
        try {
            await promisePool.query(sql);
        } catch (err) {
            if (err.code !== 'ER_DUP_FIELDNAME') {
                console.error('DB setup notice:', err.message);
            }
        }
    };

    await safeAlter('ALTER TABLE donors ADD COLUMN document VARCHAR(255) DEFAULT NULL');
    await safeAlter('ALTER TABLE ngos ADD COLUMN document VARCHAR(255) DEFAULT NULL');
}

module.exports = {
    pool,
    promisePool,
    ensureSchemaColumns
};

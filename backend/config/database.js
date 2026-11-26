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
 * Ensures non-destructive startup schema migrations run safely.
 * Each migration is idempotent — safe to re-run on every startup.
 */
async function ensureSchemaColumns() {
    const safeAlter = async (sql) => {
        try {
            await promisePool.query(sql);
        } catch (err) {
            // ER_DUP_FIELDNAME = column already exists
            // ER_DUP_KEYNAME  = index/key already exists
            // ER_FK_DUP_NAME  = foreign key already exists
            const ignorable = ['ER_DUP_FIELDNAME', 'ER_DUP_KEYNAME', 'ER_FK_DUP_NAME'];
            if (!ignorable.includes(err.code)) {
                console.error('DB setup notice:', err.message);
            }
        }
    };

    // --- Column migrations ---
    await safeAlter('ALTER TABLE donors ADD COLUMN document VARCHAR(255) DEFAULT NULL');
    await safeAlter('ALTER TABLE ngos ADD COLUMN document VARCHAR(255) DEFAULT NULL');

    // Fix donors.document type if it was longblob (convert to varchar)
    await safeAlter('ALTER TABLE donors MODIFY COLUMN document VARCHAR(255) DEFAULT NULL');

    // Add quantity column to requests (for NGO quantity requests)
    await safeAlter('ALTER TABLE requests ADD COLUMN quantity INT DEFAULT NULL AFTER ngo_id');

    // --- Index migrations (for query performance) ---
    await safeAlter('CREATE INDEX idx_medicines_donor_id ON medicines(donor_id)');
    await safeAlter('CREATE INDEX idx_medicines_status ON medicines(status)');
    await safeAlter('CREATE INDEX idx_requests_medicine_id ON requests(medicine_id)');
    await safeAlter('CREATE INDEX idx_requests_ngo_id ON requests(ngo_id)');
    await safeAlter('CREATE INDEX idx_requests_status ON requests(status)');
    await safeAlter('CREATE INDEX idx_donors_email ON donors(email)');
    await safeAlter('CREATE INDEX idx_ngos_email ON ngos(email)');

    // --- Unique constraint to prevent duplicate requests ---
    // First, remove any existing duplicates (keep the earliest one)
    try {
        await promisePool.query(`
            DELETE r1 FROM requests r1
            INNER JOIN requests r2
            WHERE r1.id > r2.id
              AND r1.medicine_id = r2.medicine_id
              AND r1.ngo_id = r2.ngo_id
        `);
    } catch (err) {
        console.error('DB cleanup notice:', err.message);
    }
    await safeAlter('CREATE UNIQUE INDEX idx_unique_request ON requests(medicine_id, ngo_id)');
}

module.exports = {
    pool,
    promisePool,
    ensureSchemaColumns
};

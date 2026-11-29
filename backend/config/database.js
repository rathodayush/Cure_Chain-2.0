const mysql = require('mysql2');
const config = require('./env');

const poolConfig = {
    host: config.db.host,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    waitForConnections: true,
    connectionLimit: config.db.connectionLimit,
    queueLimit: 0
};

if (config.db.ssl) {
    poolConfig.ssl = { rejectUnauthorized: false };
}

const pool = mysql.createPool(poolConfig);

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

    // --- Smart Medicine Validation & OCR columns on medicines ---
    await safeAlter('ALTER TABLE medicines ADD COLUMN catalog_id INT DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN generic_name VARCHAR(255) DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN strength VARCHAR(80) DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN manufacturer VARCHAR(255) DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN batch_number VARCHAR(80) DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN manufacturing_date VARCHAR(40) DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN donor_entered_expiry DATE DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN ocr_detected_expiry VARCHAR(40) DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN medicine_image_front VARCHAR(255) DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN medicine_image_back VARCHAR(255) DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN ocr_extracted_data LONGTEXT DEFAULT NULL');
    await safeAlter("ALTER TABLE medicines ADD COLUMN verification_status VARCHAR(60) NOT NULL DEFAULT 'PENDING ADMIN VERIFICATION'");
    await safeAlter("ALTER TABLE medicines ADD COLUMN admin_review_status VARCHAR(40) NOT NULL DEFAULT 'pending'");
    await safeAlter("ALTER TABLE medicines ADD COLUMN packaging_condition VARCHAR(40) NOT NULL DEFAULT 'sealed'");
    await safeAlter('ALTER TABLE medicines ADD COLUMN is_prescription TINYINT(1) NOT NULL DEFAULT 0');
    await safeAlter('ALTER TABLE medicines ADD COLUMN is_flagged TINYINT(1) NOT NULL DEFAULT 0');
    await safeAlter('ALTER TABLE medicines ADD COLUMN flag_reason VARCHAR(500) DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN rejection_reason VARCHAR(500) DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN reviewed_by VARCHAR(20) DEFAULT NULL');
    await safeAlter('ALTER TABLE medicines ADD COLUMN reviewed_at DATETIME DEFAULT NULL');

    // --- Verified Medicine Catalog table ---
    await promisePool.query(`
        CREATE TABLE IF NOT EXISTS medicine_catalog (
            id INT AUTO_INCREMENT PRIMARY KEY,
            brand_name VARCHAR(180) NOT NULL,
            generic_name VARCHAR(255) NOT NULL,
            medicine_type VARCHAR(80) NOT NULL,
            manufacturer VARCHAR(180) DEFAULT NULL,
            available_strengths VARCHAR(255) NOT NULL,
            is_prescription TINYINT(1) NOT NULL DEFAULT 0,
            is_restricted TINYINT(1) NOT NULL DEFAULT 0,
            min_shelf_life_months INT NOT NULL DEFAULT 5,
            is_active TINYINT(1) NOT NULL DEFAULT 1,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY idx_catalog_brand_generic (brand_name, generic_name),
            INDEX idx_catalog_brand (brand_name),
            INDEX idx_catalog_generic (generic_name)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // Seed verified medicine catalog if empty
    const [[catalogCount]] = await promisePool.query('SELECT COUNT(*) AS cnt FROM medicine_catalog');
    if (catalogCount.cnt === 0) {
        const seedRows = [
            ['Dolo 650', 'Paracetamol', 'Tablet', 'Micro Labs Ltd', '500 mg, 650 mg', 0, 0, 5],
            ['Crocin', 'Paracetamol', 'Tablet', 'GSK Consumer Healthcare', '500 mg, 650 mg', 0, 0, 5],
            ['Calpol', 'Paracetamol', 'Tablet', 'GlaxoSmithKline', '500 mg, 650 mg', 0, 0, 5],
            ['Paracetamol', 'Paracetamol', 'Tablet', 'Generic', '500 mg, 650 mg', 0, 0, 5],
            ['Augmentin', 'Amoxicillin + Clavulanic Acid', 'Tablet', 'GlaxoSmithKline', '375 mg, 625 mg, 1000 mg', 1, 0, 6],
            ['Amoxil', 'Amoxicillin', 'Capsule', 'Generic', '250 mg, 500 mg', 1, 0, 6],
            ['Azithral', 'Azithromycin', 'Tablet', 'Alembic Pharmaceuticals', '250 mg, 500 mg', 1, 0, 6],
            ['Glycomet', 'Metformin', 'Tablet', 'USV Pvt Ltd', '500 mg, 850 mg, 1000 mg', 1, 0, 6],
            ['Atorva', 'Atorvastatin', 'Tablet', 'Zydus Lifesciences', '10 mg, 20 mg, 40 mg', 1, 0, 6],
            ['Pan 40', 'Pantoprazole', 'Tablet', 'Alkem Laboratories', '20 mg, 40 mg', 1, 0, 5],
            ['Omez', 'Omeprazole', 'Capsule', 'Dr. Reddy\'s Laboratories', '20 mg, 40 mg', 0, 0, 5],
            ['Brufen', 'Ibuprofen', 'Tablet', 'Abbott India', '200 mg, 400 mg, 600 mg', 0, 0, 5],
            ['Cetzine', 'Cetirizine', 'Tablet', 'Dr. Reddy\'s Laboratories', '10 mg', 0, 0, 5],
            ['Allegra', 'Fexofenadine', 'Tablet', 'Sanofi India', '120 mg, 180 mg', 0, 0, 5],
            ['Losar', 'Losartan', 'Tablet', 'Unichem Laboratories', '25 mg, 50 mg', 1, 0, 6],
            ['Amlong', 'Amlodipine', 'Tablet', 'Micro Labs Ltd', '2.5 mg, 5 mg, 10 mg', 1, 0, 6],
            ['Ecosprin', 'Aspirin', 'Tablet', 'USV Pvt Ltd', '75 mg, 150 mg, 325 mg', 0, 0, 5],
            ['Ciplox', 'Ciprofloxacin', 'Tablet', 'Cipla Ltd', '250 mg, 500 mg', 1, 0, 6],
            ['Montair', 'Montelukast', 'Tablet', 'Cipla Ltd', '5 mg, 10 mg', 1, 0, 5],
            ['Shelcal', 'Calcium + Vitamin D3', 'Tablet', 'Torrent Pharmaceuticals', '500 mg + 250 IU', 0, 0, 5],
            ['Uprise-D3', 'Cholecalciferol (Vitamin D3)', 'Capsule', 'Alkem Laboratories', '60000 IU', 0, 0, 5],
            ['Electral', 'Oral Rehydration Salts (ORS)', 'Powder', 'FDC Limited', '21.8 g', 0, 0, 6],
            ['Autrin', 'Iron + Folic Acid + Vitamin B12', 'Capsule', 'Pfizer', '300 mg', 0, 0, 5],
            ['Mixtard', 'Insulin Human', 'Injection', 'Novo Nordisk', '40 IU/ml, 100 IU/ml', 1, 1, 6]
        ];
        await promisePool.query(
            `INSERT INTO medicine_catalog
             (brand_name, generic_name, medicine_type, manufacturer, available_strengths, is_prescription, is_restricted, min_shelf_life_months)
             VALUES ?`,
            [seedRows]
        );
    }

    // --- Centralized Global Medicine Knowledge Database ---
    await promisePool.query(`
        CREATE TABLE IF NOT EXISTS curechain_medicines (
            id INT AUTO_INCREMENT PRIMARY KEY,
            medicine_id VARCHAR(64) NOT NULL,
            dedup_key VARCHAR(255) NOT NULL,
            generic_name VARCHAR(255) NOT NULL,
            brand_name VARCHAR(255) DEFAULT NULL,
            alternative_names TEXT DEFAULT NULL,
            synonyms TEXT DEFAULT NULL,
            active_ingredients TEXT DEFAULT NULL,
            salt_composition TEXT DEFAULT NULL,
            strength VARCHAR(120) DEFAULT NULL,
            dosage_form VARCHAR(120) DEFAULT NULL,
            manufacturer VARCHAR(255) DEFAULT NULL,
            country VARCHAR(10) NOT NULL DEFAULT 'IN',
            regulatory_authority VARCHAR(120) NOT NULL DEFAULT 'CDSCO',
            approval_status VARCHAR(60) NOT NULL DEFAULT 'approved',
            is_prescription TINYINT(1) NOT NULL DEFAULT 0,
            is_restricted TINYINT(1) NOT NULL DEFAULT 0,
            min_shelf_life_months INT NOT NULL DEFAULT 5,
            source_name VARCHAR(120) NOT NULL,
            source_identifier VARCHAR(120) DEFAULT NULL,
            source_url VARCHAR(500) DEFAULT NULL,
            verification_level VARCHAR(60) NOT NULL DEFAULT 'Database Match',
            is_active TINYINT(1) NOT NULL DEFAULT 1,
            last_updated DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY idx_cc_med_id (medicine_id),
            UNIQUE KEY idx_cc_med_dedup (dedup_key),
            INDEX idx_cc_med_generic (generic_name),
            INDEX idx_cc_med_brand (brand_name),
            INDEX idx_cc_med_country (country, approval_status),
            INDEX idx_cc_med_source (source_name, is_active)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // --- External API Search Cache (avoids repeated external calls) ---
    await promisePool.query(`
        CREATE TABLE IF NOT EXISTS external_search_cache (
            id INT AUTO_INCREMENT PRIMARY KEY,
            cache_key VARCHAR(255) NOT NULL,
            source_name VARCHAR(80) NOT NULL,
            results_json LONGTEXT NOT NULL,
            expires_at DATETIME NOT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY idx_ext_cache_key (cache_key),
            INDEX idx_ext_cache_exp (expires_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // --- Medicine Database Synchronization Logs ---
    await promisePool.query(`
        CREATE TABLE IF NOT EXISTS medicine_sync_logs (
            id INT AUTO_INCREMENT PRIMARY KEY,
            source_name VARCHAR(120) NOT NULL,
            triggered_by VARCHAR(60) NOT NULL DEFAULT 'system',
            status ENUM('running', 'completed', 'failed', 'skipped') NOT NULL DEFAULT 'running',
            records_fetched INT NOT NULL DEFAULT 0,
            records_inserted INT NOT NULL DEFAULT 0,
            records_updated INT NOT NULL DEFAULT 0,
            records_deactivated INT NOT NULL DEFAULT 0,
            error_message TEXT DEFAULT NULL,
            started_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            completed_at DATETIME DEFAULT NULL,
            INDEX idx_sync_source (source_name, started_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // --- Unknown Medicine Verification Requests ---
    await promisePool.query(`
        CREATE TABLE IF NOT EXISTS unknown_medicine_requests (
            id INT AUTO_INCREMENT PRIMARY KEY,
            requested_name VARCHAR(255) NOT NULL,
            generic_name VARCHAR(255) DEFAULT NULL,
            strength VARCHAR(120) DEFAULT NULL,
            dosage_form VARCHAR(120) DEFAULT NULL,
            manufacturer VARCHAR(255) DEFAULT NULL,
            country VARCHAR(10) NOT NULL DEFAULT 'IN',
            donor_id VARCHAR(20) NOT NULL,
            notes TEXT DEFAULT NULL,
            status ENUM('pending', 'verified_added', 'rejected') NOT NULL DEFAULT 'pending',
            added_medicine_id VARCHAR(64) DEFAULT NULL,
            admin_notes VARCHAR(500) DEFAULT NULL,
            reviewed_by VARCHAR(20) DEFAULT NULL,
            reviewed_at DATETIME DEFAULT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_unk_status (status, created_at),
            INDEX idx_unk_donor (donor_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // Also add verification_level column to donated medicines table
    await safeAlter("ALTER TABLE medicines ADD COLUMN verification_level VARCHAR(60) NOT NULL DEFAULT 'Pending Review'");
    await safeAlter('ALTER TABLE medicines ADD COLUMN knowledge_medicine_id VARCHAR(64) DEFAULT NULL');
    await safeAlter("ALTER TABLE medicines ADD COLUMN source_country VARCHAR(10) DEFAULT NULL");
    await safeAlter('ALTER TABLE medicines ADD COLUMN verification_remarks VARCHAR(500) DEFAULT NULL');

    // --- Request lifecycle & fulfillment columns ---
    await safeAlter('ALTER TABLE requests ADD COLUMN reason TEXT DEFAULT NULL');
    await safeAlter('ALTER TABLE requests ADD COLUMN admin_remarks VARCHAR(500) DEFAULT NULL');
    await safeAlter("ALTER TABLE requests ADD COLUMN fulfillment_status VARCHAR(40) NOT NULL DEFAULT 'pending'");
    await safeAlter('ALTER TABLE requests ADD COLUMN fulfilled_at DATETIME DEFAULT NULL');
    await safeAlter('ALTER TABLE requests ADD COLUMN received_at DATETIME DEFAULT NULL');
    await safeAlter('ALTER TABLE requests ADD COLUMN received_quantity INT DEFAULT NULL');

    // --- NGO Beneficiary Distribution Records ---
    await promisePool.query(`
        CREATE TABLE IF NOT EXISTS ngo_distributions (
            id INT AUTO_INCREMENT PRIMARY KEY,
            request_id INT NOT NULL,
            medicine_id INT NOT NULL,
            ngo_id VARCHAR(20) NOT NULL,
            distributed_quantity INT NOT NULL,
            distribution_date DATE NOT NULL,
            beneficiary_info VARCHAR(255) DEFAULT NULL,
            notes VARCHAR(500) DEFAULT NULL,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            INDEX idx_dist_request (request_id),
            INDEX idx_dist_ngo (ngo_id),
            INDEX idx_dist_med (medicine_id)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);

    // --- Brand-to-Generic Mapping / Alias Table ---
    await promisePool.query(`
        CREATE TABLE IF NOT EXISTS medicine_brand_aliases (
            id INT AUTO_INCREMENT PRIMARY KEY,
            brand_name VARCHAR(180) NOT NULL,
            generic_name VARCHAR(255) NOT NULL,
            strength VARCHAR(120) DEFAULT NULL,
            dosage_form VARCHAR(120) DEFAULT NULL,
            manufacturer VARCHAR(255) DEFAULT NULL,
            country VARCHAR(10) NOT NULL DEFAULT 'IN',
            regulatory_authority VARCHAR(120) NOT NULL DEFAULT 'CDSCO',
            is_prescription TINYINT(1) NOT NULL DEFAULT 0,
            synonyms VARCHAR(500) DEFAULT NULL,
            source_name VARCHAR(120) NOT NULL DEFAULT 'CDSCO India Reference',
            is_active TINYINT(1) NOT NULL DEFAULT 1,
            created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
            UNIQUE KEY idx_brand_alias_unique (brand_name, generic_name, strength, country),
            INDEX idx_brand_alias_brand (brand_name),
            INDEX idx_brand_alias_generic (generic_name)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4
    `);
}

module.exports = {
    pool,
    promisePool,
    ensureSchemaColumns
};

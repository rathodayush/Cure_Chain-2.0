const crypto = require('crypto');
const config = require('../config/env');
const { promisePool } = require('../config/database');
const { fetchOpenFdaBatch } = require('./sources/openFdaClient');
const { searchRxNav } = require('./sources/rxnavClient');
const { isAbdmConfigured, searchAbdmDrugRegistry } = require('./sources/abdmDrugRegistryClient');

function normPart(val) {
    return String(val || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function buildDedupKey(item) {
    const raw = [
        normPart(item.generic_name),
        normPart(item.brand_name),
        normPart(item.strength),
        normPart(item.dosage_form),
        normPart(item.country || 'IN')
    ].join('|');
    return crypto.createHash('sha256').update(raw).digest('hex');
}

function generateMedicineId(dedupKey) {
    return 'CC-' + dedupKey.slice(0, 12).toUpperCase();
}

async function upsertMedicineRecord(item) {
    const dedupKey = buildDedupKey(item);
    const medicineId = item.medicine_id || generateMedicineId(dedupKey);

    const [existing] = await promisePool.query(
        'SELECT id, medicine_id FROM curechain_medicines WHERE dedup_key = ? LIMIT 1',
        [dedupKey]
    );

    if (existing.length > 0) {
        await promisePool.query(
            `UPDATE curechain_medicines
             SET alternative_names = COALESCE(?, alternative_names),
                 synonyms = COALESCE(?, synonyms),
                 active_ingredients = COALESCE(?, active_ingredients),
                 salt_composition = COALESCE(?, salt_composition),
                 manufacturer = COALESCE(?, manufacturer),
                 approval_status = ?,
                 source_name = ?,
                 source_identifier = COALESCE(?, source_identifier),
                 source_url = COALESCE(?, source_url),
                 is_active = 1
             WHERE id = ?`,
            [
                item.alternative_names || null,
                item.synonyms || null,
                item.active_ingredients || null,
                item.salt_composition || null,
                item.manufacturer || null,
                item.approval_status || 'approved',
                item.source_name || 'CureChain Verified',
                item.source_identifier || null,
                item.source_url || null,
                existing[0].id
            ]
        );
        return { inserted: 0, updated: 1, medicineId: existing[0].medicine_id };
    }

    await promisePool.query(
        `INSERT INTO curechain_medicines
         (medicine_id, dedup_key, generic_name, brand_name, alternative_names, synonyms,
          active_ingredients, salt_composition, strength, dosage_form, manufacturer,
          country, regulatory_authority, approval_status, is_prescription, is_restricted,
          min_shelf_life_months, source_name, source_identifier, source_url, verification_level)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
            medicineId,
            dedupKey,
            String(item.generic_name || '').slice(0, 255),
            item.brand_name ? String(item.brand_name).slice(0, 255) : null,
            item.alternative_names || null,
            item.synonyms || null,
            item.active_ingredients || item.generic_name || null,
            item.salt_composition || null,
            item.strength ? String(item.strength).slice(0, 120) : null,
            item.dosage_form ? String(item.dosage_form).slice(0, 120) : null,
            item.manufacturer ? String(item.manufacturer).slice(0, 255) : null,
            item.country || 'IN',
            item.regulatory_authority || 'CDSCO',
            item.approval_status || 'approved',
            item.is_prescription ? 1 : 0,
            item.is_restricted ? 1 : 0,
            item.min_shelf_life_months || 5,
            item.source_name || 'CureChain Verified',
            item.source_identifier || null,
            item.source_url || null,
            item.verification_level || 'Database Match'
        ]
    );
    return { inserted: 1, updated: 0, medicineId };
}

const INDIA_REFERENCE_MEDICINES = [
    { generic_name: 'Levocetirizine', brand_name: 'Levocetirizine', strength: '5 mg', dosage_form: 'Tablet', manufacturer: 'Generic (India)', active_ingredients: 'Levocetirizine Dihydrochloride', salt_composition: 'Levocetirizine 5 mg', is_prescription: 1, synonyms: 'Levocet, Xyzal, Vozet, Teczine' },
    { generic_name: 'Levocetirizine', brand_name: 'Xyzal', strength: '5 mg', dosage_form: 'Tablet', manufacturer: 'UCB India', active_ingredients: 'Levocetirizine Dihydrochloride', salt_composition: 'Levocetirizine 5 mg', is_prescription: 1 },
    { generic_name: 'Levocetirizine + Montelukast', brand_name: 'Montair LC', strength: '5 mg + 10 mg', dosage_form: 'Tablet', manufacturer: 'Cipla Ltd', active_ingredients: 'Levocetirizine + Montelukast', salt_composition: 'Levocetirizine 5 mg + Montelukast 10 mg', is_prescription: 1 },
    { generic_name: 'Cetirizine', brand_name: 'Cetzine', strength: '10 mg', dosage_form: 'Tablet', manufacturer: 'Dr. Reddy\'s Laboratories', active_ingredients: 'Cetirizine Hydrochloride', salt_composition: 'Cetirizine 10 mg', is_prescription: 0, synonyms: 'Zyrtec, Okacet, Alerid' },
    { generic_name: 'Paracetamol', brand_name: 'Dolo 650', strength: '650 mg', dosage_form: 'Tablet', manufacturer: 'Micro Labs Ltd', active_ingredients: 'Paracetamol (Acetaminophen)', salt_composition: 'Paracetamol 650 mg', is_prescription: 0, synonyms: 'Acetaminophen, PCM' },
    { generic_name: 'Paracetamol', brand_name: 'Crocin', strength: '500 mg', dosage_form: 'Tablet', manufacturer: 'GSK Consumer Healthcare', active_ingredients: 'Paracetamol (Acetaminophen)', salt_composition: 'Paracetamol 500 mg', is_prescription: 0, synonyms: 'Acetaminophen, Crocin Advance' },
    { generic_name: 'Paracetamol', brand_name: 'Crocin 650', strength: '650 mg', dosage_form: 'Tablet', manufacturer: 'GSK Consumer Healthcare', active_ingredients: 'Paracetamol (Acetaminophen)', salt_composition: 'Paracetamol 650 mg', is_prescription: 0 },
    { generic_name: 'Paracetamol', brand_name: 'Calpol', strength: '500 mg', dosage_form: 'Tablet', manufacturer: 'GlaxoSmithKline', active_ingredients: 'Paracetamol', salt_composition: 'Paracetamol 500 mg', is_prescription: 0 },
    { generic_name: 'Ibuprofen', brand_name: 'Brufen', strength: '400 mg', dosage_form: 'Tablet', manufacturer: 'Abbott India', active_ingredients: 'Ibuprofen', salt_composition: 'Ibuprofen 400 mg', is_prescription: 0 },
    { generic_name: 'Ibuprofen + Paracetamol', brand_name: 'Combiflam', strength: '400 mg + 325 mg', dosage_form: 'Tablet', manufacturer: 'Sanofi India', active_ingredients: 'Ibuprofen + Paracetamol', salt_composition: 'Ibuprofen 400 mg + Paracetamol 325 mg', is_prescription: 0 },
    { generic_name: 'Amoxicillin', brand_name: 'Mox', strength: '500 mg', dosage_form: 'Capsule', manufacturer: 'Sun Pharma', active_ingredients: 'Amoxicillin Trihydrate', salt_composition: 'Amoxicillin 500 mg', is_prescription: 1 },
    { generic_name: 'Amoxicillin + Clavulanic Acid', brand_name: 'Augmentin 625 Duo', strength: '500 mg + 125 mg', dosage_form: 'Tablet', manufacturer: 'GlaxoSmithKline', active_ingredients: 'Amoxicillin + Clavulanic Acid', salt_composition: 'Amoxicillin 500 mg + Clavulanic Acid 125 mg', is_prescription: 1 },
    { generic_name: 'Azithromycin', brand_name: 'Azithral', strength: '500 mg', dosage_form: 'Tablet', manufacturer: 'Alembic Pharmaceuticals', active_ingredients: 'Azithromycin', salt_composition: 'Azithromycin 500 mg', is_prescription: 1 },
    { generic_name: 'Pantoprazole', brand_name: 'Pantocid', strength: '40 mg', dosage_form: 'Tablet', manufacturer: 'Sun Pharmaceutical Industries', active_ingredients: 'Pantoprazole Sodium', salt_composition: 'Pantoprazole 40 mg', is_prescription: 1, synonyms: 'Pantocid 40, Pantosec, Pan 40, Protonix' },
    { generic_name: 'Pantoprazole', brand_name: 'Pantocid 20', strength: '20 mg', dosage_form: 'Tablet', manufacturer: 'Sun Pharmaceutical Industries', active_ingredients: 'Pantoprazole Sodium', salt_composition: 'Pantoprazole 20 mg', is_prescription: 1, synonyms: 'Pantocid, Pantoprazole' },
    { generic_name: 'Pantoprazole + Domperidone', brand_name: 'Pantocid-D', strength: '40 mg + 30 mg', dosage_form: 'Capsule', manufacturer: 'Sun Pharmaceutical Industries', active_ingredients: 'Pantoprazole + Domperidone', salt_composition: 'Pantoprazole 40 mg + Domperidone 30 mg', is_prescription: 1, synonyms: 'Pantocid D, Pantocid DSR, Pan-D' },
    { generic_name: 'Pantoprazole', brand_name: 'Pantosec', strength: '40 mg', dosage_form: 'Tablet', manufacturer: 'Cipla Ltd', active_ingredients: 'Pantoprazole Sodium', salt_composition: 'Pantoprazole 40 mg', is_prescription: 1 },
    { generic_name: 'Pantoprazole', brand_name: 'Pan 40', strength: '40 mg', dosage_form: 'Tablet', manufacturer: 'Alkem Laboratories', active_ingredients: 'Pantoprazole Sodium', salt_composition: 'Pantoprazole 40 mg', is_prescription: 1 },
    { generic_name: 'Pantoprazole + Domperidone', brand_name: 'Pan-D', strength: '40 mg + 30 mg', dosage_form: 'Capsule', manufacturer: 'Alkem Laboratories', active_ingredients: 'Pantoprazole + Domperidone', salt_composition: 'Pantoprazole 40 mg + Domperidone 30 mg', is_prescription: 1 },
    { generic_name: 'Rabeprazole', brand_name: 'Rablet 20', strength: '20 mg', dosage_form: 'Tablet', manufacturer: 'Lupin Ltd', active_ingredients: 'Rabeprazole Sodium', salt_composition: 'Rabeprazole 20 mg', is_prescription: 1 },
    { generic_name: 'Esomeprazole', brand_name: 'Nexpro 40', strength: '40 mg', dosage_form: 'Tablet', manufacturer: 'Torrent Pharmaceuticals', active_ingredients: 'Esomeprazole Magnesium', salt_composition: 'Esomeprazole 40 mg', is_prescription: 1 },
    { generic_name: 'Ondansetron', brand_name: 'Ondem 4', strength: '4 mg', dosage_form: 'Tablet', manufacturer: 'Alkem Laboratories', active_ingredients: 'Ondansetron', salt_composition: 'Ondansetron 4 mg', is_prescription: 1, synonyms: 'Emeset, Zofran' },
    { generic_name: 'Telmisartan', brand_name: 'Telma 40', strength: '40 mg', dosage_form: 'Tablet', manufacturer: 'Glenmark Pharmaceuticals', active_ingredients: 'Telmisartan', salt_composition: 'Telmisartan 40 mg', is_prescription: 1 },
    { generic_name: 'Aceclofenac + Paracetamol', brand_name: 'Zerodol-P', strength: '100 mg + 325 mg', dosage_form: 'Tablet', manufacturer: 'Ipca Laboratories', active_ingredients: 'Aceclofenac + Paracetamol', salt_composition: 'Aceclofenac 100 mg + Paracetamol 325 mg', is_prescription: 1 },
    { generic_name: 'Levothyroxine', brand_name: 'Thyronorm 50', strength: '50 mcg', dosage_form: 'Tablet', manufacturer: 'Abbott India', active_ingredients: 'Levothyroxine Sodium', salt_composition: 'Levothyroxine 50 mcg', is_prescription: 1, synonyms: 'Eltroxin' },
    { generic_name: 'Metformin', brand_name: 'Glycomet', strength: '500 mg', dosage_form: 'Tablet', manufacturer: 'USV Pvt Ltd', active_ingredients: 'Metformin Hydrochloride', salt_composition: 'Metformin 500 mg', is_prescription: 1 },
    { generic_name: 'Fexofenadine', brand_name: 'Allegra', strength: '120 mg', dosage_form: 'Tablet', manufacturer: 'Sanofi India', active_ingredients: 'Fexofenadine Hydrochloride', salt_composition: 'Fexofenadine 120 mg', is_prescription: 0 },
    { generic_name: 'Fexofenadine', brand_name: 'Allegra 180', strength: '180 mg', dosage_form: 'Tablet', manufacturer: 'Sanofi India', active_ingredients: 'Fexofenadine Hydrochloride', salt_composition: 'Fexofenadine 180 mg', is_prescription: 0 },
    { generic_name: 'Ascorbic Acid (Vitamin C)', brand_name: 'Limcee', strength: '500 mg', dosage_form: 'Chewable Tablet', manufacturer: 'Abbott India', active_ingredients: 'Ascorbic Acid + Sodium Ascorbate', salt_composition: 'Vitamin C 500 mg', is_prescription: 0, synonyms: 'Vitamin C, Celin' },
    { generic_name: 'Omeprazole', brand_name: 'Omez', strength: '20 mg', dosage_form: 'Capsule', manufacturer: 'Dr. Reddy\'s Laboratories', active_ingredients: 'Omeprazole', salt_composition: 'Omeprazole 20 mg', is_prescription: 0 },
    { generic_name: 'Atorvastatin', brand_name: 'Atorva', strength: '10 mg', dosage_form: 'Tablet', manufacturer: 'Zydus Lifesciences', active_ingredients: 'Atorvastatin Calcium', salt_composition: 'Atorvastatin 10 mg', is_prescription: 1 },
    { generic_name: 'Losartan', brand_name: 'Losar', strength: '50 mg', dosage_form: 'Tablet', manufacturer: 'Unichem Laboratories', active_ingredients: 'Losartan Potassium', salt_composition: 'Losartan 50 mg', is_prescription: 1 },
    { generic_name: 'Amlodipine', brand_name: 'Amlong', strength: '5 mg', dosage_form: 'Tablet', manufacturer: 'Micro Labs Ltd', active_ingredients: 'Amlodipine Besylate', salt_composition: 'Amlodipine 5 mg', is_prescription: 1 },
    { generic_name: 'Aspirin', brand_name: 'Ecosprin 75', strength: '75 mg', dosage_form: 'Tablet', manufacturer: 'USV Pvt Ltd', active_ingredients: 'Acetylsalicylic Acid (Aspirin)', salt_composition: 'Aspirin 75 mg', is_prescription: 0 },
    { generic_name: 'Ciprofloxacin', brand_name: 'Ciplox 500', strength: '500 mg', dosage_form: 'Tablet', manufacturer: 'Cipla Ltd', active_ingredients: 'Ciprofloxacin Hydrochloride', salt_composition: 'Ciprofloxacin 500 mg', is_prescription: 1 },
    { generic_name: 'Calcium + Vitamin D3', brand_name: 'Shelcal 500', strength: '500 mg + 250 IU', dosage_form: 'Tablet', manufacturer: 'Torrent Pharmaceuticals', active_ingredients: 'Elemental Calcium + Cholecalciferol', salt_composition: 'Calcium 500 mg + Vitamin D3 250 IU', is_prescription: 0 },
    { generic_name: 'Oral Rehydration Salts (ORS)', brand_name: 'Electral', strength: '21.8 g', dosage_form: 'Powder', manufacturer: 'FDC Limited', active_ingredients: 'Sodium Chloride + Potassium Chloride + Sodium Citrate + Dextrose', salt_composition: 'WHO ORS Formula', is_prescription: 0 },
    { generic_name: 'Insulin Human', brand_name: 'Mixtard 30/70', strength: '40 IU/ml', dosage_form: 'Injection', manufacturer: 'Novo Nordisk', active_ingredients: 'Human Insulin', salt_composition: 'Biphasic Isophane Insulin', is_prescription: 1, is_restricted: 1 }
];

async function createSyncLog(sourceName, triggeredBy) {
    const [res] = await promisePool.query(
        'INSERT INTO medicine_sync_logs (source_name, triggered_by, status) VALUES (?, ?, ?)',
        [sourceName, triggeredBy, 'running']
    );
    return res.insertId;
}

async function finishSyncLog(logId, { status, fetched = 0, inserted = 0, updated = 0, deactivated = 0, error = null }) {
    await promisePool.query(
        `UPDATE medicine_sync_logs
         SET status = ?, records_fetched = ?, records_inserted = ?, records_updated = ?,
             records_deactivated = ?, error_message = ?, completed_at = NOW()
         WHERE id = ?`,
        [status, fetched, inserted, updated, deactivated, error, logId]
    );
}

async function upsertBrandAlias(item) {
    if (!item.brand_name || !item.generic_name) return;
    await promisePool.query(
        `INSERT INTO medicine_brand_aliases
         (brand_name, generic_name, strength, dosage_form, manufacturer, country, regulatory_authority, is_prescription, synonyms, source_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           dosage_form = COALESCE(VALUES(dosage_form), dosage_form),
           manufacturer = COALESCE(VALUES(manufacturer), manufacturer),
           synonyms = COALESCE(VALUES(synonyms), synonyms),
           is_active = 1`,
        [
            String(item.brand_name).slice(0, 180),
            String(item.generic_name).slice(0, 255),
            item.strength ? String(item.strength).slice(0, 120) : '',
            item.dosage_form ? String(item.dosage_form).slice(0, 120) : null,
            item.manufacturer ? String(item.manufacturer).slice(0, 255) : null,
            item.country || 'IN',
            item.regulatory_authority || 'CDSCO',
            item.is_prescription ? 1 : 0,
            item.synonyms ? String(item.synonyms).slice(0, 500) : null,
            item.source_name || 'CDSCO India Reference'
        ]
    );
}

async function syncIndiaReferenceDataset(triggeredBy = 'system') {
    const logId = await createSyncLog('CDSCO India Reference', triggeredBy);
    let inserted = 0;
    let updated = 0;

    try {
        for (const row of INDIA_REFERENCE_MEDICINES) {
            const payload = {
                ...row,
                country: 'IN',
                regulatory_authority: 'CDSCO',
                approval_status: 'approved',
                source_name: 'CDSCO India Reference',
                source_url: 'https://cdsco.gov.in',
                verification_level: 'Database Match'
            };
            const res = await upsertMedicineRecord(payload);
            await upsertBrandAlias(payload);
            inserted += res.inserted;
            updated += res.updated;
        }
        await finishSyncLog(logId, {
            status: 'completed',
            fetched: INDIA_REFERENCE_MEDICINES.length,
            inserted,
            updated
        });
        return { source: 'CDSCO India Reference', status: 'completed', fetched: INDIA_REFERENCE_MEDICINES.length, inserted, updated };
    } catch (err) {
        await finishSyncLog(logId, { status: 'failed', error: err.message });
        return { source: 'CDSCO India Reference', status: 'failed', error: err.message };
    }
}

async function syncOpenFdaDataset({ pages = 5, batchSize = 100, triggeredBy = 'admin' } = {}) {
    const logId = await createSyncLog('US FDA openFDA', triggeredBy);
    let fetched = 0;
    let inserted = 0;
    let updated = 0;

    try {
        const safeLimit = Math.min(Math.max(batchSize, 10), 100);
        for (let p = 0; p < pages; p += 1) {
            const batch = await fetchOpenFdaBatch({ limit: safeLimit, skip: p * safeLimit });
            if (!batch.items || batch.items.length === 0) break;
            fetched += batch.items.length;

            for (const item of batch.items) {
                const res = await upsertMedicineRecord({
                    ...item,
                    verification_level: 'Database Match'
                });
                inserted += res.inserted;
                updated += res.updated;
            }
        }
        await finishSyncLog(logId, { status: 'completed', fetched, inserted, updated });
        return { source: 'US FDA openFDA', status: 'completed', fetched, inserted, updated };
    } catch (err) {
        await finishSyncLog(logId, { status: 'failed', fetched, inserted, updated, error: err.message });
        return { source: 'US FDA openFDA', status: 'failed', fetched, inserted, updated, error: err.message };
    }
}

const DEFAULT_RXNAV_TERMS = [
    'levocetirizine',
    'cetirizine',
    'acetaminophen',
    'ibuprofen',
    'amoxicillin',
    'azithromycin',
    'pantoprazole',
    'metformin',
    'omeprazole',
    'atorvastatin',
    'fexofenadine',
    'ascorbic acid',
    'losartan',
    'amlodipine',
    'ciprofloxacin',
    'montelukast'
];

async function syncRxNavCatalog({ terms = DEFAULT_RXNAV_TERMS, triggeredBy = 'admin' } = {}) {
    const logId = await createSyncLog('RxNav / RxNorm (WHO INN)', triggeredBy);
    let fetched = 0;
    let inserted = 0;
    let updated = 0;

    try {
        for (const term of terms) {
            const res = await searchRxNav(term, 20);
            if (!res.available) continue;
            fetched += res.items.length;
            for (const item of res.items) {
                const up = await upsertMedicineRecord({
                    ...item,
                    verification_level: 'Database Match'
                });
                inserted += up.inserted;
                updated += up.updated;
            }
        }
        await finishSyncLog(logId, { status: 'completed', fetched, inserted, updated });
        return { source: 'RxNav / RxNorm (WHO INN)', status: 'completed', fetched, inserted, updated };
    } catch (err) {
        await finishSyncLog(logId, { status: 'failed', fetched, inserted, updated, error: err.message });
        return { source: 'RxNav / RxNorm (WHO INN)', status: 'failed', fetched, inserted, updated, error: err.message };
    }
}

async function syncAbdmRegistry({ triggeredBy = 'admin' } = {}) {
    const logId = await createSyncLog('ABDM Drug Registry', triggeredBy);
    if (!isAbdmConfigured()) {
        const msg = 'Skipped: ABDM_CLIENT_ID and ABDM_CLIENT_SECRET not configured.';
        await finishSyncLog(logId, { status: 'skipped', error: msg });
        return { source: 'ABDM Drug Registry', status: 'skipped', message: msg };
    }

    try {
        const res = await searchAbdmDrugRegistry('paracetamol');
        if (!res.available) {
            await finishSyncLog(logId, { status: 'failed', error: res.reason });
            return { source: 'ABDM Drug Registry', status: 'failed', error: res.reason };
        }
        let inserted = 0;
        let updated = 0;
        for (const item of res.items) {
            const up = await upsertMedicineRecord({ ...item, verification_level: 'Database Match' });
            inserted += up.inserted;
            updated += up.updated;
        }
        await finishSyncLog(logId, { status: 'completed', fetched: res.items.length, inserted, updated });
        return { source: 'ABDM Drug Registry', status: 'completed', fetched: res.items.length, inserted, updated };
    } catch (err) {
        await finishSyncLog(logId, { status: 'failed', error: err.message });
        return { source: 'ABDM Drug Registry', status: 'failed', error: err.message };
    }
}

async function runFullSync({ triggeredBy = 'admin', openFdaPages = 5 } = {}) {
    const india = await syncIndiaReferenceDataset(triggeredBy);
    const rxnav = await syncRxNavCatalog({ triggeredBy });
    const openfda = await syncOpenFdaDataset({ pages: openFdaPages, batchSize: config.medicineValidation.syncBatchSize, triggeredBy });
    const abdm = await syncAbdmRegistry({ triggeredBy });
    return { india, rxnav, openfda, abdm };
}

async function getDatabaseStats() {
    const [[totals]] = await promisePool.query(`
        SELECT
            COUNT(*) AS totalRecords,
            SUM(CASE WHEN is_active = 1 THEN 1 ELSE 0 END) AS activeRecords,
            COUNT(DISTINCT generic_name) AS genericCount,
            COUNT(DISTINCT CASE WHEN brand_name IS NOT NULL AND brand_name <> '' THEN brand_name END) AS brandCount,
            COUNT(DISTINCT country) AS countryCount
        FROM curechain_medicines
    `);
    const [byCountry] = await promisePool.query(`
        SELECT country, regulatory_authority, COUNT(*) AS count
        FROM curechain_medicines
        WHERE is_active = 1
        GROUP BY country, regulatory_authority
        ORDER BY count DESC
    `);
    const [bySource] = await promisePool.query(`
        SELECT source_name, COUNT(*) AS count
        FROM curechain_medicines
        WHERE is_active = 1
        GROUP BY source_name
        ORDER BY count DESC
    `);
    return {
        totalRecords: Number(totals.totalRecords || 0),
        activeRecords: Number(totals.activeRecords || 0),
        genericCount: Number(totals.genericCount || 0),
        brandCount: Number(totals.brandCount || 0),
        countryCount: Number(totals.countryCount || 0),
        byCountry,
        bySource
    };
}

module.exports = {
    buildDedupKey,
    upsertMedicineRecord,
    upsertBrandAlias,
    syncIndiaReferenceDataset,
    syncOpenFdaDataset,
    syncRxNavCatalog,
    syncAbdmRegistry,
    runFullSync,
    getDatabaseStats
};

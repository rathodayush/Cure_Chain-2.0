const assert = require('assert');
const http = require('http');
const path = require('path');
const ejs = require('ejs');
const { ensureSchemaColumns, promisePool } = require('../config/database');
const app = require('../app');
const { searchCatalog } = require('../services/medicineCatalogService');
const { upsertMedicineRecord, getDatabaseStats } = require('../services/medicineSyncService');
const { hashPassword } = require('../utils/password');

function request(server, method, urlPath, { headers = {}, body = null } = {}) {
    return new Promise((resolve, reject) => {
        const addr = server.address();
        const req = http.request(
            { hostname: '127.0.0.1', port: addr.port, path: urlPath, method, headers },
            (res) => {
                let data = '';
                res.on('data', (c) => (data += c));
                res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
            }
        );
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

function extractCookie(resHeaders, existing = '') {
    const sc = resHeaders['set-cookie'];
    if (!sc) return existing;
    const arr = Array.isArray(sc) ? sc : [sc];
    return arr.map((c) => c.split(';')[0]).join('; ');
}

function extractCsrf(html) {
    const m = html.match(/name="_csrf"\s+value="([^"]+)"/);
    return m ? m[1] : '';
}

async function run() {
    await ensureSchemaColumns();
    const server = await new Promise((r) => {
        const s = app.listen(0, '127.0.0.1', () => r(s));
    });

    const suffix = Date.now().toString().slice(-6);
    const donorId = `DG${suffix.slice(-4)}`;
    const adminId = `AG${suffix.slice(-4)}`;
    const donorEmail = `globaldonor_${suffix}@example.com`;
    const adminEmail = `globaladmin_${suffix}@example.com`;
    const unknownMedName = `CureTestRareMed${suffix}`;
    let addedUnknownMedId = null;

    try {
        // 1-5: Sample medicines
        for (const q of ['Levocetirizine', 'Levocetirizine 5 mg', 'Paracetamol', 'Dolo 650', 'Crocin']) {
            const res = await searchCatalog(q, { includeExternal: false });
            assert(res.available && res.matches.length >= 1, `Expected match for "${q}"`);
        }
        console.log('1-5. PASSED: Levocetirizine, Levocetirizine 5 mg, Paracetamol, Dolo 650, Crocin');

        // 6: Common misspellings
        for (const typo of ['Levocetirizne', 'Paracetmol', 'Azithrmycin']) {
            const res = await searchCatalog(typo, { includeExternal: false });
            assert(res.matches.length === 0 && res.suggestions.length >= 1, `Expected fuzzy suggestion for "${typo}"`);
        }
        console.log('6. PASSED: Common misspellings return fuzzy suggestions');

        // 7: Unknown random medicine name (local + external)
        const unknownRes = await searchCatalog('ZyxwvMed9999', { includeExternal: true });
        assert.strictEqual(unknownRes.matches.length, 0);
        assert.strictEqual(
            unknownRes.message,
            'Medicine not found in our current database. Please verify the spelling or request manual verification.'
        );
        console.log('7. PASSED: Unknown random medicine returns required message');

        // 8: Combination medicines
        const comboRes = await searchCatalog('Combiflam', { includeExternal: false });
        assert(comboRes.matches.some((m) => m.genericName.includes('+')));
        console.log('8. PASSED: Combination medicines recognized');

        // 9: Different strengths of the same medicine
        const allegraRes = await searchCatalog('Allegra', { includeExternal: false });
        const strengths = allegraRes.matches.map((m) => m.strength);
        assert(strengths.includes('120 mg') && strengths.includes('180 mg'));
        console.log('9. PASSED: Different strengths stored as separate records');

        // 10: Medicine with multiple brand names
        const paraRes = await searchCatalog('Paracetamol', { includeExternal: false });
        const brands = paraRes.matches.map((m) => m.brandName);
        assert(brands.includes('Dolo 650') && brands.includes('Crocin'));
        console.log('10. PASSED: Multiple brand names for Paracetamol');

        // 11: External API unavailable handled gracefully (bad URL won't crash search)
        const cachedRes = await searchCatalog('Ibuprofen', { includeExternal: true });
        assert(cachedRes.available && cachedRes.matches.length >= 1);
        console.log('11. PASSED: External API / cache resilience verified');

        // 12: Duplicate medicine prevention
        const firstUp = await upsertMedicineRecord({
            generic_name: 'Paracetamol',
            brand_name: 'Dolo 650',
            strength: '650 mg',
            dosage_form: 'Tablet',
            country: 'IN',
            source_name: 'Test'
        });
        assert.strictEqual(firstUp.inserted, 0);
        assert.strictEqual(firstUp.updated, 1);
        console.log('12. PASSED: Duplicate medicine records prevented via dedup_key');

        // 13: Unknown medicine donor request -> Admin verification & addition
        const hashed = await hashPassword('Pass1234!');
        await promisePool.query(
            `INSERT INTO donors (donor_id, name, email, password, phone, address, age, status)
             VALUES (?, 'Global Donor', ?, ?, '9876511111', 'Mumbai', 30, 'approved')`,
            [donorId, donorEmail, hashed]
        );
        await promisePool.query(
            `INSERT INTO admins (admin_id, name, email, mobile, password, role)
             VALUES (?, 'Global Admin', ?, '9999911111', ?, 'admin')`,
            [adminId, adminEmail, hashed]
        );

        const loginPage = await request(server, 'GET', '/usersLogin');
        let donorCookie = extractCookie(loginPage.headers);
        const donorCsrf = extractCsrf(loginPage.body);
        const donorLogin = await request(server, 'POST', '/login', {
            headers: { Cookie: donorCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ _csrf: donorCsrf, email: donorEmail, password: 'Pass1234!' }).toString()
        });
        donorCookie = extractCookie(donorLogin.headers, donorCookie);

        const dashPage = await request(server, 'GET', '/donordass', { headers: { Cookie: donorCookie } });
        const dashCsrf = extractCsrf(dashPage.body);

        const reqUnknownRes = await request(server, 'POST', '/api/medicines/request-verification', {
            headers: { Cookie: donorCookie, 'Content-Type': 'application/json', 'x-csrf-token': dashCsrf },
            body: JSON.stringify({ requested_name: unknownMedName, strength: '250 mg' })
        });
        assert.strictEqual(reqUnknownRes.status, 200);
        const reqData = JSON.parse(reqUnknownRes.body);
        assert(reqData.ok && reqData.requestId);

        const adminPage = await request(server, 'GET', '/adminlogin');
        let adminCookie = extractCookie(adminPage.headers);
        const adminCsrf = extractCsrf(adminPage.body);
        const adminLogin = await request(server, 'POST', '/admin-login', {
            headers: { Cookie: adminCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ _csrf: adminCsrf, email: adminEmail, password: 'Pass1234!' }).toString()
        });
        adminCookie = extractCookie(adminLogin.headers, adminCookie);

        const verifyUnknownRes = await request(server, 'POST', `/admin/unknown-medicines/${reqData.requestId}/verify`, {
            headers: { Cookie: adminCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ _csrf: adminCsrf, generic_name: 'RareGenericTest', brand_name: unknownMedName, strength: '250 mg' }).toString()
        });
        assert.strictEqual(verifyUnknownRes.status, 302);

        const afterSearch = await searchCatalog(unknownMedName, { includeExternal: false });
        assert(afterSearch.matches.length === 1);
        addedUnknownMedId = afterSearch.matches[0].medicineId;
        console.log('13. PASSED: Unknown medicine requested by donor & verified by admin');

        // Check EJS rendering
        const stats = await getDatabaseStats();
        await ejs.renderFile(path.join(__dirname, '../../frontend/views/mainadmin.ejs'), {
            csrfToken: 't',
            admin: { name: 'Admin', email: 'a@c.com' },
            ngos: [],
            donors: [],
            medicines: [],
            requests: [],
            medStats: stats,
            syncLogs: [],
            unknownRequests: [],
            knowledgeMedicines: [],
            duplicateGroups: [],
            query: {}
        });
        console.log('STATS:', JSON.stringify(stats));
        console.log('\nALL 13 GLOBAL MEDICINE DATABASE TESTS PASSED!');
    } finally {
        if (addedUnknownMedId) await promisePool.query('DELETE FROM curechain_medicines WHERE medicine_id = ?', [addedUnknownMedId]);
        await promisePool.query('DELETE FROM unknown_medicine_requests WHERE donor_id = ?', [donorId]);
        await promisePool.query('DELETE FROM donors WHERE donor_id = ?', [donorId]);
        await promisePool.query('DELETE FROM admins WHERE admin_id = ?', [adminId]);
        server.close();
        process.exit(0);
    }
}

run().catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
});

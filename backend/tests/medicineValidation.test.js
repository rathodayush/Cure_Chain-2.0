const assert = require('assert');
const http = require('http');
const path = require('path');
const ejs = require('ejs');
const { ensureSchemaColumns, promisePool } = require('../config/database');
const app = require('../app');
const { searchCatalog, getCatalogItemById } = require('../services/medicineCatalogService');
const { parseFlexibleDate, parseMedicineText, evaluateMedicineVerification } = require('../services/ocrService');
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
    const donorId = `DV${suffix.slice(-4)}`;
    const adminId = `AV${suffix.slice(-4)}`;
    const donorEmail = `smartdonor_${suffix}@example.com`;
    const adminEmail = `smartadmin_${suffix}@example.com`;
    let medId = null;

    try {
        console.log('1. Correct medicine name search...');
        const exact = await searchCatalog('Dolo 650');
        assert(exact.available && exact.matches.length >= 1);
        assert.strictEqual(exact.matches[0].genericName, 'Paracetamol');
        const paracetamol = exact.matches[0];

        console.log('2. Incorrect medicine spelling (fuzzy suggestion only)...');
        const typo = await searchCatalog('Paracetmol');
        assert.strictEqual(typo.matches.length, 0);
        assert(typo.suggestions.length >= 1 && typo.suggestions[0].isFuzzySuggestion === true);

        console.log('3. Completely unknown medicine name...');
        const unknown = await searchCatalog('XyzUnknownMed999');
        assert.strictEqual(unknown.matches.length, 0);
        assert.strictEqual(unknown.suggestions.length, 0);
        assert.strictEqual(unknown.message, 'This medicine could not be verified. Please check the medicine name.');

        console.log('4. Correct medicine image OCR evaluation...');
        const futureExp = new Date();
        futureExp.setMonth(futureExp.getMonth() + 10);
        const futureIso = futureExp.toISOString().split('T')[0];
        const futureMmYyyy = `${String(futureExp.getUTCMonth() + 1).padStart(2, '0')}/${futureExp.getUTCFullYear()}`;

        const goodEval = await evaluateMedicineVerification({
            selectedMedicine: paracetamol,
            selectedStrength: '650 mg',
            donorEnteredExpiry: futureIso,
            ocrText: `Dolo 650 Paracetamol Tablets IP 650 mg B.No. ML2409 MFG 01/2025 EXP ${futureMmYyyy}`,
            ocrConfidence: 88,
            imageQualityOk: true
        });
        assert.strictEqual(goodEval.checks.medicineName, 'Matched');
        assert.strictEqual(goodEval.checks.strength, 'Matched');
        assert.strictEqual(goodEval.checks.expiryDate, 'Valid');
        assert.strictEqual(goodEval.checks.batchNumber, 'Detected');
        assert.strictEqual(goodEval.checks.overallStatus, 'PENDING ADMIN VERIFICATION');

        console.log('5. Image of a different medicine (mismatch)...');
        const mismatchEval = await evaluateMedicineVerification({
            selectedMedicine: paracetamol,
            selectedStrength: '650 mg',
            donorEnteredExpiry: futureIso,
            ocrText: `Amoxil Amoxicillin 500 mg Capsules B.No. AX11 EXP ${futureMmYyyy}`,
            ocrConfidence: 85,
            imageQualityOk: true
        });
        assert.strictEqual(mismatchEval.checks.medicineName, 'Mismatch');
        assert.strictEqual(mismatchEval.checks.overallStatus, 'Rejected');

        console.log('6. Blurry / low-confidence image...');
        const blurryEval = await evaluateMedicineVerification({
            selectedMedicine: paracetamol,
            selectedStrength: '650 mg',
            donorEnteredExpiry: futureIso,
            ocrText: 'x y z',
            ocrConfidence: 22,
            imageQualityOk: false
        });
        assert.strictEqual(blurryEval.checks.medicineName, 'Unverified');
        assert.strictEqual(blurryEval.checks.imageQuality, 'Poor');
        assert.strictEqual(blurryEval.checks.overallStatus, 'Rejected');

        console.log('7. Expired medicine...');
        const expiredEval = await evaluateMedicineVerification({
            selectedMedicine: paracetamol,
            selectedStrength: '650 mg',
            donorEnteredExpiry: '2022-01-01',
            ocrText: 'Dolo 650 Paracetamol 650 mg EXP 01/2022',
            ocrConfidence: 85,
            imageQualityOk: true
        });
        assert.strictEqual(expiredEval.checks.expiryDate, 'Expired');
        assert.strictEqual(expiredEval.flags.isExpired, true);
        assert.strictEqual(expiredEval.messages.expiryMessage, 'This medicine has expired and cannot be donated.');

        console.log('8 & 9. Month/Year policy & missing expiry date...');
        const mmYyyyParsed = parseFlexibleDate('12/2028');
        assert.strictEqual(mmYyyyParsed.precision, 'month_year');
        assert.strictEqual(mmYyyyParsed.isoDate, '2028-12-31');

        const missingExpEval = await evaluateMedicineVerification({
            selectedMedicine: paracetamol,
            selectedStrength: '650 mg',
            donorEnteredExpiry: '',
            ocrText: 'Dolo 650 Paracetamol 650 mg',
            ocrConfidence: 80,
            imageQualityOk: true
        });
        assert.strictEqual(missingExpEval.checks.expiryDate, 'Unreadable');
        assert.strictEqual(missingExpEval.flags.unreadableExpiry, true);

        console.log('10. OCR and manually entered expiry mismatch...');
        const expMismatchEval = await evaluateMedicineVerification({
            selectedMedicine: paracetamol,
            selectedStrength: '650 mg',
            donorEnteredExpiry: '2029-05-01',
            ocrText: `Dolo 650 Paracetamol 650 mg EXP ${futureMmYyyy}`,
            ocrConfidence: 85,
            imageQualityOk: true
        });
        assert.strictEqual(expMismatchEval.checks.expiryDate, 'Mismatch');
        assert.strictEqual(expMismatchEval.flags.expiryMismatch, true);

        console.log('11 & 13. Missing photo check, unauthorized approval block, & admin workflow...');
        const hashed = await hashPassword('Pass1234!');
        await promisePool.query(
            `INSERT INTO donors (donor_id, name, email, password, phone, address, age, status)
             VALUES (?, 'Smart Donor', ?, ?, '9876500000', 'Pune', 28, 'approved')`,
            [donorId, donorEmail, hashed]
        );
        await promisePool.query(
            `INSERT INTO admins (admin_id, name, email, mobile, password, role)
             VALUES (?, 'Smart Admin', ?, '9999900000', ?, 'admin')`,
            [adminId, adminEmail, hashed]
        );

        const loginPage = await request(server, 'GET', '/usersLogin');
        let donorCookie = extractCookie(loginPage.headers);
        const donorCsrf = extractCsrf(loginPage.body);
        const donorLogin = await request(server, 'POST', '/login', {
            headers: { Cookie: donorCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ _csrf: donorCsrf, email: donorEmail, password: 'Pass1234!' }).toString()
        });
        assert.strictEqual(donorLogin.headers.location, '/donordass');
        donorCookie = extractCookie(donorLogin.headers, donorCookie);

        // Missing photographs on /donate -> redirects with error
        const dashPage = await request(server, 'GET', '/donordass', { headers: { Cookie: donorCookie } });
        const dashCsrf = extractCsrf(dashPage.body);
        const noPhotoDonate = await request(server, 'POST', '/donate', {
            headers: { Cookie: donorCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ _csrf: dashCsrf, med: 'Dolo 650', catalog_id: String(paracetamol.id), qty: '10', exp: futureIso }).toString()
        });
        assert(noPhotoDonate.headers.location.includes('error='));

        // Insert a pending medicine and verify unauthorized approval is blocked
        const [ins] = await promisePool.query(
            `INSERT INTO medicines (medicine_name, generic_name, strength, medicine_type, catalog_id, quantity, expiry_date, donor_entered_expiry, description, image, medicine_image_front, donor_id, status, verification_status, packaging_condition)
             VALUES ('Dolo 650', 'Paracetamol', '650 mg', 'Tablet', ?, 10, ?, ?, 'Test', 'test.png', 'test.png', ?, 'pending', 'PENDING ADMIN VERIFICATION', 'sealed')`,
            [paracetamol.id, futureIso, futureIso, donorId]
        );
        medId = ins.insertId;

        // Unauthorized attempt by donor to approve medicine
        const unauthApprove = await request(server, 'POST', `/approve-medicine/${medId}`, {
            headers: { Cookie: donorCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ _csrf: dashCsrf }).toString()
        });
        assert.strictEqual(unauthApprove.status, 302);
        assert.strictEqual(unauthApprove.headers.location, '/adminlogin');

        const [[stillPending]] = await promisePool.query('SELECT status FROM medicines WHERE id = ?', [medId]);
        assert.strictEqual(stillPending.status, 'pending');

        // Authorized admin approval
        const adminPage = await request(server, 'GET', '/adminlogin');
        let adminCookie = extractCookie(adminPage.headers);
        const adminCsrf = extractCsrf(adminPage.body);
        const adminLogin = await request(server, 'POST', '/admin-login', {
            headers: { Cookie: adminCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ _csrf: adminCsrf, email: adminEmail, password: 'Pass1234!' }).toString()
        });
        adminCookie = extractCookie(adminLogin.headers, adminCookie);

        const approveRes = await request(server, 'POST', `/approve-medicine/${medId}`, {
            headers: { Cookie: adminCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: new URLSearchParams({ _csrf: adminCsrf }).toString()
        });
        assert(approveRes.headers.location.includes('success='));
        const [[approvedRow]] = await promisePool.query('SELECT status, reviewed_by, reviewed_at FROM medicines WHERE id = ?', [medId]);
        assert.strictEqual(approvedRow.status, 'approved');
        assert.strictEqual(approvedRow.reviewed_by, adminId);
        assert(approvedRow.reviewed_at);

        console.log('12. EJS template rendering check...');
        const viewsDir = path.join(__dirname, '../../frontend/views');
        await ejs.renderFile(path.join(viewsDir, 'donordassboard.ejs'), {
            csrfToken: 't',
            user: { name: 'A', email: 'a@b.com', phone: '9876543210', address: 'X', age: 25 },
            medicines: [],
            requestedMedicines: [],
            completedDonations: [],
            minShelfLifeMonths: 5,
            query: {}
        });
        await ejs.renderFile(path.join(viewsDir, 'mainadmin.ejs'), {
            csrfToken: 't',
            admin: { name: 'Admin', email: 'a@c.com' },
            ngos: [],
            donors: [],
            medicines: [],
            requests: [],
            query: {}
        });

        console.log('\nALL 13 MEDICINE VALIDATION & OCR TESTS PASSED!');
    } finally {
        if (medId) await promisePool.query('DELETE FROM medicines WHERE id = ?', [medId]);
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

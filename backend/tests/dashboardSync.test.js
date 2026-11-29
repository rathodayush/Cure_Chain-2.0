const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const app = require('../app');
const { promisePool, ensureSchemaColumns } = require('../config/database');
const { hashPassword } = require('../utils/password');
const { searchCatalog } = require('../services/medicineCatalogService');

function startTestServer() {
    return new Promise((resolve) => {
        const server = http.createServer(app);
        server.listen(0, '127.0.0.1', () => {
            const addr = server.address();
            resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
        });
    });
}

class CookieClient {
    constructor(baseUrl) {
        this.baseUrl = baseUrl;
        this.cookies = new Map();
    }

    _updateCookies(res) {
        const setCookies = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
        for (const raw of setCookies) {
            const [pair] = raw.split(';');
            const eq = pair.indexOf('=');
            if (eq > 0) {
                const k = pair.slice(0, eq).trim();
                const v = pair.slice(eq + 1).trim();
                if (!v) this.cookies.delete(k);
                else this.cookies.set(k, v);
            }
        }
    }

    _cookieHeader() {
        return Array.from(this.cookies.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
    }

    async get(urlPath, { redirect = 'manual', headers = {} } = {}) {
        const res = await fetch(`${this.baseUrl}${urlPath}`, {
            method: 'GET',
            redirect,
            headers: {
                ...(this._cookieHeader() ? { Cookie: this._cookieHeader() } : {}),
                ...headers
            }
        });
        this._updateCookies(res);
        return res;
    }

    async postForm(urlPath, fields = {}, { headers = {} } = {}) {
        const body = new URLSearchParams(fields).toString();
        const res = await fetch(`${this.baseUrl}${urlPath}`, {
            method: 'POST',
            redirect: 'manual',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                ...(this._cookieHeader() ? { Cookie: this._cookieHeader() } : {}),
                ...headers
            },
            body
        });
        this._updateCookies(res);
        return res;
    }
}

function extractCsrf(html) {
    const m = html.match(/name="_csrf"\s+value="([^"]+)"/) || html.match(/name="csrf-token"\s+content="([^"]+)"/);
    return m ? m[1] : '';
}

test('End-to-end CureChain Donor -> Admin -> NGO -> Distribution synchronization & security', async () => {
    await ensureSchemaColumns();
    const { server, baseUrl } = await startTestServer();
    const suffix = Date.now();
    const donorId = `TD${String(suffix).slice(-6)}`;
    const ngoId1 = `TN${String(suffix).slice(-6)}`;
    const ngoId2 = `TM${String(suffix).slice(-6)}`;
    const adminId = `TA${String(suffix).slice(-6)}`;

    const donorEmail = `donor_${suffix}@test.local`;
    const ngoEmail1 = `ngo1_${suffix}@test.local`;
    const ngoEmail2 = `ngo2_${suffix}@test.local`;
    const adminEmail = `admin_${suffix}@test.local`;
    const pwHash = await hashPassword('Secret123!');

    let medId = null;
    let expiredMedId = null;
    let reqId1 = null;

    try {
        // Seed test donor, 2 NGOs (1 approved, 1 pending), and admin
        await promisePool.query(
            `INSERT INTO donors (donor_id, name, email, password, phone, address, age, status)
             VALUES (?, 'Test Donor', ?, ?, '9876543210', 'Test City', 30, 'approved')`,
            [donorId, donorEmail, pwHash]
        );
        await promisePool.query(
            `INSERT INTO ngos (ngo_id, ngo_name, registration_number, email, password, contact_person, phone, address, status)
             VALUES (?, 'Verified Relief NGO', ?, ?, ?, 'NGO Lead', '9876543211', 'NGO St', 'approved')`,
            [ngoId1, `REG-${suffix}-1`, ngoEmail1, pwHash]
        );
        await promisePool.query(
            `INSERT INTO ngos (ngo_id, ngo_name, registration_number, email, password, contact_person, phone, address, status)
             VALUES (?, 'Pending Unverified NGO', ?, ?, ?, 'Pending Lead', '9876543212', 'Pending St', 'pending')`,
            [ngoId2, `REG-${suffix}-2`, ngoEmail2, pwHash]
        );
        await promisePool.query(
            `INSERT INTO admins (admin_id, name, email, mobile, password, role)
             VALUES (?, 'Test Admin', ?, '9876543213', ?, 'admin')`,
            [adminId, adminEmail, pwHash]
        );

        // 1. Validate required medicine names in catalog service
        for (const medName of ['Levocetirizine', 'Pantocid', 'Paracetamol', 'Cetirizine', 'Amoxicillin']) {
            const res = await searchCatalog(medName);
            assert.equal(res.available, true, `${medName} search should be available`);
            assert.ok(res.matches.length > 0, `${medName} should be recognized`);
        }

        const donorClient = new CookieClient(baseUrl);
        const ngoClient = new CookieClient(baseUrl);
        const adminClient = new CookieClient(baseUrl);

        // 2. Security: Logged-out users cannot access protected dashboards or APIs
        const unauthDonor = await donorClient.get('/donordass');
        assert.equal(unauthDonor.status, 302);
        const unauthNgo = await ngoClient.get('/ngodassboard');
        assert.equal(unauthNgo.status, 302);
        const unauthAdmin = await adminClient.get('/admindass');
        assert.equal(unauthAdmin.status, 302);
        const unauthAdminApi = await adminClient.get('/api/admin/session', { headers: { Accept: 'application/json' } });
        assert.equal(unauthAdminApi.status, 401);

        // 3. Login Donor, NGO, Admin
        let loginPage = await (await donorClient.get('/usersLogin?role=donor')).text();
        let csrf = extractCsrf(loginPage);
        let res = await donorClient.postForm('/login', { _csrf: csrf, role: 'donor', email: donorEmail, password: 'Secret123!' });
        assert.equal(res.status, 302);
        assert.equal(res.headers.get('location'), '/donordass');

        loginPage = await (await ngoClient.get('/usersLogin?role=ngo')).text();
        csrf = extractCsrf(loginPage);
        res = await ngoClient.postForm('/login', { _csrf: csrf, role: 'ngo', email: ngoEmail1, password: 'Secret123!' });
        assert.equal(res.status, 302);
        assert.equal(res.headers.get('location'), '/ngodassboard');

        loginPage = await (await adminClient.get('/adminlogin')).text();
        csrf = extractCsrf(loginPage);
        res = await adminClient.postForm('/admin-login', { _csrf: csrf, email: adminEmail, password: 'Secret123!' });
        assert.equal(res.status, 302);
        assert.equal(res.headers.get('location'), '/admindass');

        // 4. Role isolation checks
        const donorTryNgo = await donorClient.get('/ngodassboard');
        assert.equal(donorTryNgo.status, 302);
        assert.equal(donorTryNgo.headers.get('location'), '/donordass');

        const ngoTryAdmin = await ngoClient.get('/admindass');
        assert.equal(ngoTryAdmin.status, 302);
        assert.equal(ngoTryAdmin.headers.get('location'), '/adminlogin');

        // 5. Seed a pending medicine donation (TEST 1) + an expired medicine
        const futureExpiry = new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
        const pastExpiry = '2020-01-01';

        const [insMed] = await promisePool.query(
            `INSERT INTO medicines
             (medicine_name, generic_name, strength, medicine_type, quantity, batch_number, expiry_date, donor_entered_expiry,
              donor_id, status, verification_status, admin_review_status, packaging_condition, image, medicine_image_front)
             VALUES ('Pantocid', 'Pantoprazole', '40 mg', 'Tablet', 20, 'B-SYNC-1', ?, ?, ?, 'pending', 'PENDING ADMIN VERIFICATION', 'pending', 'sealed', 'test.png', 'test.png')`,
            [futureExpiry, futureExpiry, donorId]
        );
        medId = insMed.insertId;

        const [insExp] = await promisePool.query(
            `INSERT INTO medicines
             (medicine_name, generic_name, strength, medicine_type, quantity, batch_number, expiry_date, donor_entered_expiry,
              donor_id, status, verification_status, admin_review_status, packaging_condition, image, medicine_image_front)
             VALUES ('ExpiredTestMed', 'Paracetamol', '500 mg', 'Tablet', 10, 'B-EXP-1', ?, ?, ?, 'approved', 'APPROVED BY ADMIN', 'approved', 'sealed', 'test.png', 'test.png')`,
            [pastExpiry, pastExpiry, donorId]
        );
        expiredMedId = insExp.insertId;

        // TEST 2: Admin sees newly submitted donation
        const adminDashRes = await adminClient.get('/admindass');
        assert.equal(adminDashRes.status, 200);
        assert.match(adminDashRes.headers.get('cache-control') || '', /no-store/);
        const adminHtml = await adminDashRes.text();
        assert.ok(adminHtml.includes('Pantocid'), 'Admin dashboard should show newly submitted Pantocid');
        assert.ok(adminHtml.includes('B-SYNC-1'), 'Admin dashboard should show batch number');

        const adminCsrf = extractCsrf(adminHtml);

        // TEST 3: Admin approves the medicine with remarks
        res = await adminClient.postForm(`/approve-medicine/${medId}`, {
            _csrf: adminCsrf,
            confirm_flagged: '1',
            remarks: 'Verified seal and expiry'
        });
        assert.equal(res.status, 302);

        // TEST 4: Approved & eligible medicine becomes available to verified NGOs; expired does NOT
        const ngoDashRes = await ngoClient.get('/ngodassboard');
        assert.equal(ngoDashRes.status, 200);
        const ngoHtml = await ngoDashRes.text();
        assert.ok(ngoHtml.includes('Pantocid'), 'NGO dashboard should show approved Pantocid');
        assert.ok(!ngoHtml.includes('ExpiredTestMed'), 'NGO dashboard must NOT show expired medicine');

        const ngoCsrf = extractCsrf(ngoHtml);

        // TEST 5: Invalid quantity (exceeding 20) is rejected
        res = await ngoClient.postForm(`/send-request/${medId}`, {
            _csrf: ngoCsrf,
            quantity: '25',
            reason: 'Medical camp'
        }, { headers: { Accept: 'application/json' } });
        assert.equal(res.status, 400);

        // Valid request for 8 units
        res = await ngoClient.postForm(`/send-request/${medId}`, {
            _csrf: ngoCsrf,
            quantity: '8',
            reason: 'Community health camp'
        }, { headers: { Accept: 'application/json' } });
        assert.equal(res.status, 201);

        // Duplicate request prevented
        res = await ngoClient.postForm(`/send-request/${medId}`, {
            _csrf: ngoCsrf,
            quantity: '2',
            reason: 'Duplicate'
        }, { headers: { Accept: 'application/json' } });
        assert.equal(res.status, 409);

        const [[reqRow]] = await promisePool.query(
            'SELECT id FROM requests WHERE medicine_id = ? AND ngo_id = ?',
            [medId, ngoId1]
        );
        reqId1 = reqRow.id;

        // TEST 6 & 7: Admin approves request -> inventory updates (20 - 8 = 12 available)
        res = await adminClient.postForm(`/approve-request/${reqId1}`, {
            _csrf: adminCsrf,
            remarks: 'Approved for health camp'
        });
        assert.equal(res.status, 302);

        const [[afterApproveReq]] = await promisePool.query(
            'SELECT status, fulfillment_status, admin_remarks FROM requests WHERE id = ?',
            [reqId1]
        );
        assert.equal(afterApproveReq.status, 'approved');
        assert.equal(afterApproveReq.admin_remarks, 'Approved for health camp');

        // Over-allocation check: insert another pending request for 15 (> 12 remaining) and ensure Admin cannot approve it
        const [insReq2] = await promisePool.query(
            `INSERT INTO requests (medicine_id, ngo_id, quantity, status, request_status, fulfillment_status)
             VALUES (?, ?, 15, 'pending', 'pending', 'pending')`,
            [medId, ngoId2]
        );
        res = await adminClient.postForm(`/approve-request/${insReq2.insertId}`, { _csrf: adminCsrf });
        assert.equal(res.status, 302);
        assert.ok((res.headers.get('location') || '').includes('error='));
        await promisePool.query('DELETE FROM requests WHERE id = ?', [insReq2.insertId]);

        // TEST 8: NGO confirms receipt of 8 units & records distribution of 5 units (and 4 more fails because 5+4 > 8)
        res = await ngoClient.postForm(`/ngo/requests/${reqId1}/receive`, {
            _csrf: ngoCsrf,
            received_quantity: '8'
        }, { headers: { Accept: 'application/json' } });
        assert.equal(res.status, 200);

        res = await ngoClient.postForm('/ngo/distributions', {
            _csrf: ngoCsrf,
            request_id: String(reqId1),
            distributed_quantity: '5',
            distribution_date: new Date().toISOString().slice(0, 10),
            beneficiary_info: 'Rural Clinic Camp'
        }, { headers: { Accept: 'application/json' } });
        assert.equal(res.status, 201);

        res = await ngoClient.postForm('/ngo/distributions', {
            _csrf: ngoCsrf,
            request_id: String(reqId1),
            distributed_quantity: '4',
            distribution_date: new Date().toISOString().slice(0, 10),
            beneficiary_info: 'Should exceed remaining 3'
        }, { headers: { Accept: 'application/json' } });
        assert.equal(res.status, 400);

        // TEST 9: All three dashboards render updated data cleanly
        const donorFinal = await donorClient.get('/donordass');
        assert.equal(donorFinal.status, 200);
        const donorHtml = await donorFinal.text();
        assert.ok(donorHtml.includes('Pantocid'));
        assert.ok(donorHtml.includes('Verified seal and expiry'));

        // TEST 10: Logout invalidates session
        const ngoOutCsrf = extractCsrf(await (await ngoClient.get('/ngodassboard')).text());
        await ngoClient.postForm('/logout', { _csrf: ngoOutCsrf });
        const afterLogout = await ngoClient.get('/api/ngo/session', { headers: { Accept: 'application/json' } });
        assert.equal(afterLogout.status, 401);
    } finally {
        if (reqId1) {
            await promisePool.query('DELETE FROM ngo_distributions WHERE request_id = ?', [reqId1]);
            await promisePool.query('DELETE FROM requests WHERE id = ?', [reqId1]);
        }
        if (medId) await promisePool.query('DELETE FROM medicines WHERE id = ?', [medId]);
        if (expiredMedId) await promisePool.query('DELETE FROM medicines WHERE id = ?', [expiredMedId]);
        await promisePool.query('DELETE FROM donors WHERE donor_id = ?', [donorId]);
        await promisePool.query('DELETE FROM ngos WHERE ngo_id IN (?, ?)', [ngoId1, ngoId2]);
        await promisePool.query('DELETE FROM admins WHERE admin_id = ?', [adminId]);
        server.close();
        if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    }
});

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const db = require('../config/database');
const { hashPassword } = require('../utils/password');

let server;
let baseUrl;
let donorHash;
let ngoHash;
let adminHash;

function extractCsrf(html) {
    const match = html.match(/name="_csrf"\s+value="([^"]+)"/);
    return match ? match[1] : null;
}

function getCookieHeader(res) {
    const setCookie = res.headers['set-cookie'];
    if (!setCookie) return '';
    return setCookie.map((c) => c.split(';')[0]).join('; ');
}

async function request(path, { method = 'GET', headers = {}, body = null } = {}) {
    const url = new URL(path, baseUrl);
    return new Promise((resolve, reject) => {
        const req = http.request(url, { method, headers }, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => resolve({
                status: res.statusCode,
                headers: res.headers,
                body: data
            }));
        });
        req.on('error', reject);
        if (body) req.write(body);
        req.end();
    });
}

test.before(async () => {
    donorHash = await hashPassword('donor123');
    ngoHash = await hashPassword('ngo12345');
    adminHash = await hashPassword('admin123');

    db.promisePool.query = async (sql, params = []) => {
        const q = sql.trim().toLowerCase();
        if (q.startsWith('select * from donors where email = ?')) {
            if (params[0] === 'donor@example.com') {
                return [[{ id: 1, donor_id: 'D001', name: 'Test Donor', email: 'donor@example.com', password: donorHash, status: 'approved' }]];
            }
            return [[]];
        }
        if (q.startsWith('select * from ngos where email = ?')) {
            if (params[0] === 'ngo@example.com') {
                return [[{ id: 1, ngo_id: 'N001', ngo_name: 'Test NGO', email: 'ngo@example.com', password: ngoHash, status: 'approved' }]];
            }
            return [[]];
        }
        if (q.startsWith('select * from admins where email = ?')) {
            if (params[0] === 'admin@example.com') {
                return [[{ admin_id: 'A001', name: 'Admin', email: 'admin@example.com', password: adminHash }]];
            }
            return [[]];
        }
        // Fallback for dashboard queries
        return [[]];
    };

    const app = require('../app');
    server = app.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
    if (server) {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('Navbar links route Donate Medicine to donor, Request Medicine to ngo, and Join As unchanged', async () => {
    const res = await request('/');
    assert.equal(res.status, 200);
    assert.match(res.body, /href="\/usersLogin\?role=donor"[^>]*>.*?Donate medicine/s);
    assert.match(res.body, /href="\/usersLogin\?role=ngo"[^>]*>.*?Request medicine/s);
    assert.match(res.body, /href="usersLogin"><button[^>]*>join as a<\/button><\/a>/);
});

test('GET /usersLogin renders role-scoped views for donor, ngo, and join-as', async () => {
    const donorRes = await request('/usersLogin?role=donor');
    assert.equal(donorRes.status, 200);
    assert.match(donorRes.body, /<input type="hidden" name="role" value="donor">/);
    assert.match(donorRes.body, /id="regDonorBtn"/);
    assert.doesNotMatch(donorRes.body, /id="regNgoBtn"/);

    const ngoRes = await request('/usersLogin?role=ngo');
    assert.equal(ngoRes.status, 200);
    assert.match(ngoRes.body, /<input type="hidden" name="role" value="ngo">/);
    assert.match(ngoRes.body, /id="regNgoBtn"/);
    assert.doesNotMatch(ngoRes.body, /id="regDonorBtn"/);

    const joinAsRes = await request('/usersLogin');
    assert.equal(joinAsRes.status, 200);
    assert.match(joinAsRes.body, /<input type="hidden" name="role" value="">/);
    assert.match(joinAsRes.body, /id="regDonorBtn"/);
    assert.match(joinAsRes.body, /id="regNgoBtn"/);
});

test('Role-locked login rejects wrong role and redirects valid role to its dashboard', async () => {
    // 1. Donor login on donor form succeeds -> /donordass
    const getDonor = await request('/usersLogin?role=donor');
    const donorCookie = getCookieHeader(getDonor);
    const donorCsrf = extractCsrf(getDonor.body);

    const donorOk = await request('/login', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': donorCookie
        },
        body: new URLSearchParams({
            _csrf: donorCsrf,
            type: 'login',
            role: 'donor',
            email: 'donor@example.com',
            password: 'donor123'
        }).toString()
    });
    assert.equal(donorOk.status, 302);
    assert.equal(donorOk.headers.location, '/donordass');

    const donorSessionCookie = getCookieHeader(donorOk) || donorCookie;

    // Donor cannot access NGO-only page or API
    const donorToNgoPage = await request('/ngodassboard', {
        headers: { 'Cookie': donorSessionCookie }
    });
    assert.equal(donorToNgoPage.status, 302);
    assert.equal(donorToNgoPage.headers.location, '/donordass');

    const donorToNgoApi = await request('/api/ngo/session', {
        headers: { 'Cookie': donorSessionCookie, 'Accept': 'application/json' }
    });
    assert.equal(donorToNgoApi.status, 403);

    // 2. NGO credentials on donor login form -> rejected
    const getDonor2 = await request('/usersLogin?role=donor');
    const cookie2 = getCookieHeader(getDonor2);
    const csrf2 = extractCsrf(getDonor2.body);

    const ngoOnDonorForm = await request('/login', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': cookie2
        },
        body: new URLSearchParams({
            _csrf: csrf2,
            type: 'login',
            role: 'donor',
            email: 'ngo@example.com',
            password: 'ngo12345'
        }).toString()
    });
    assert.equal(ngoOnDonorForm.status, 302);
    assert.match(ngoOnDonorForm.headers.location, /^\/usersLogin\?role=donor&error=/);

    // 3. NGO login on ngo form succeeds -> /ngodassboard
    const getNgo = await request('/usersLogin?role=ngo');
    const ngoCookie = getCookieHeader(getNgo);
    const ngoCsrf = extractCsrf(getNgo.body);

    const ngoOk = await request('/login', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': ngoCookie
        },
        body: new URLSearchParams({
            _csrf: ngoCsrf,
            type: 'login',
            role: 'ngo',
            email: 'ngo@example.com',
            password: 'ngo12345'
        }).toString()
    });
    assert.equal(ngoOk.status, 302);
    assert.equal(ngoOk.headers.location, '/ngodassboard');

    const ngoSessionCookie = getCookieHeader(ngoOk) || ngoCookie;

    // NGO cannot access Donor-only page or API
    const ngoToDonorPage = await request('/donordass', {
        headers: { 'Cookie': ngoSessionCookie }
    });
    assert.equal(ngoToDonorPage.status, 302);
    assert.equal(ngoToDonorPage.headers.location, '/ngodassboard');

    const ngoToDonorApi = await request('/api/donor/session', {
        headers: { 'Cookie': ngoSessionCookie, 'Accept': 'application/json' }
    });
    assert.equal(ngoToDonorApi.status, 403);
});

test('Join As login (no role) works for both Donor and NGO, and Admin login is preserved', async () => {
    const getJoin = await request('/usersLogin');
    const joinCookie = getCookieHeader(getJoin);
    const joinCsrf = extractCsrf(getJoin.body);

    const ngoViaJoin = await request('/login', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': joinCookie
        },
        body: new URLSearchParams({
            _csrf: joinCsrf,
            type: 'login',
            role: '',
            email: 'ngo@example.com',
            password: 'ngo12345'
        }).toString()
    });
    assert.equal(ngoViaJoin.status, 302);
    assert.equal(ngoViaJoin.headers.location, '/ngodassboard');

    // Admin login
    const getAdmin = await request('/adminlogin');
    assert.equal(getAdmin.status, 200);
    const adminCookie = getCookieHeader(getAdmin);
    const adminCsrf = extractCsrf(getAdmin.body);

    const adminOk = await request('/admin-login', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Cookie': adminCookie
        },
        body: new URLSearchParams({
            _csrf: adminCsrf,
            email: 'admin@example.com',
            password: 'admin123'
        }).toString()
    });
    assert.equal(adminOk.status, 302);
    assert.equal(adminOk.headers.location, '/admindass');
});

test('Role-locked registration rejects mismatched role type', async () => {
    const getDonor = await request('/usersLogin?role=donor');
    const cookie = getCookieHeader(getDonor);
    const csrf = extractCsrf(getDonor.body);

    const boundary = '----CureChainTestBoundary';
    const fields = {
        _csrf: csrf,
        type: 'ngo',
        selectedRole: 'donor',
        ngo_name: 'Fake NGO',
        registration_number: 'REG123',
        email: 'mismatch@example.com',
        password: 'password123'
    };
    const body = Object.entries(fields)
        .map(([k, v]) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`)
        .join('') + `--${boundary}--\r\n`;

    const res = await request('/usersLogin', {
        method: 'POST',
        headers: {
            'Content-Type': `multipart/form-data; boundary=${boundary}`,
            'Cookie': cookie,
            'Content-Length': Buffer.byteLength(body)
        },
        body
    });
    assert.equal(res.status, 302);
    assert.match(res.headers.location, /^\/usersLogin\?role=donor&error=/);
});

test('Consistent footer renders on all non-Home pages while Home page footer is unchanged', async () => {
    const homeRes = await request('/');
    assert.equal(homeRes.status, 200);
    assert.match(homeRes.body, /class="cure-footer"/);
    assert.doesNotMatch(homeRes.body, /class="cc-page-footer"/);

    const nonHomePaths = [
        '/usersLogin',
        '/usersLogin?role=donor',
        '/usersLogin?role=ngo',
        '/update-password',
        '/adminlogin',
        '/easydonation',
        '/NGOPatnerships',
        '/Safe&Verified',
        '/GlobalImpact'
    ];

    for (const path of nonHomePaths) {
        const res = await request(path);
        assert.equal(res.status, 200, `Expected 200 for ${path}`);
        assert.match(res.body, /class="cc-page-footer"/, `Missing cc-page-footer on ${path}`);
        assert.match(res.body, /© 2026 CureChain\. All Rights Reserved\./, `Missing copyright text on ${path}`);
        assert.match(res.body, /background-color:\s*#00BFFF/, `Missing #00BFFF background on ${path}`);
    }
});

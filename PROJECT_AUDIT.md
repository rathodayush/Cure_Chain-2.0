# Cure_Chain 2.0 — Complete Project Audit Report

**Audit Date:** 2026-11-26  
**Scope:** Read-only full-stack audit of `c:\Cure_Chain 2.0` (source code, templates, assets, Git state, and live MySQL `curechain` schema).  
**Status:** Pre-modification audit. No application code or database records have been altered.

---

## 1. Existing Architecture

Cure_Chain 2.0 is a **monolithic server-rendered Node.js + Express 5 + EJS + MySQL** web application for medicine donation and NGO distribution.

- **Runtime:** Node.js (CommonJS)
- **Web Framework:** Express `^5.2.1`
- **View Engine:** EJS `^5.0.1`
- **Database:** MySQL (`curechain`) via `mysql2` `^3.20.0` (single `mysql.createConnection(...)` instance)
- **Session Management:** `express-session` `^1.19.0` (default in-memory `MemoryStore`)
- **File Uploads:** `multer` `^2.1.1`
- **Installed but Unused Dependencies:** `bcrypt` `^6.0.0`, `axios` `^1.16.1`

All backend routing, database queries, business logic, and file upload configuration currently live in a single ~1,182-line file (`backend/main.js` and its root duplicate `main.js`).

---

## 2. File Structure

The repository currently contains **two parallel copies** of the application plus legacy static prototypes:

```text
c:\Cure_Chain 2.0\
├── main.js                          # Original Express server (tracked in Git, 1194 lines)
├── package.json / package-lock.json # Root dependencies & node_modules/
├── README.md                        # Contains unresolved Git merge conflict markers
├── .gitignore                       # Only ignores `node_modules/.env`
├── views/                           # Original EJS views (includes `partials.ejs/` directory)
├── public/                          # Original static assets + `public/uploads/` (26 files)
├── admin.html, dass.html,           # Legacy static HTML/CSS prototypes
│   demodonordass.html, donor.html,
│   donordass.html, mainadmin.html,
│   form.css
├── .vs/                             # Visual Studio workspace files
│
├── backend/                         # Newer split backend (untracked in Git)
│   ├── main.js                      # Updated entry point (1182 lines, points to ../frontend/)
│   ├── package.json / package-lock.json / node_modules/
│   └── uploads/                     # 26 uploaded files
│
└── frontend/                        # Newer split frontend (untracked in Git)
    ├── public/
    │   ├── login.js, script.js, style.css
    │   └── assest/                  # Images & PDFs
    └── views/
        ├── index.ejs, mainlogin.ejs, adminlogin.ejs, updatepassword.ejs
        ├── donordassboard.ejs, ngodassboard.ejs, mainadmin.ejs, admin.ejs
        ├── work1.ejs .. work4.ejs
        └── partials/ (header.ejs, footer.ejs)
```

### Git State
- Current branch: `main` (latest commit: `0e753d4`)
- Untracked (`??`): `backend/`, `frontend/`, `public/uploads/1780373873250.pdf`, `public/uploads/1780386357645.png`
- Modified (`M`): `views/donordassboard.ejs`, `views/ngodassboard.ejs`

---

## 3. Existing Features & Status

| Feature | Routes | Current Status |
|---|---|---|
| Landing & Feedback | `GET /`, `POST /` | Working; inserts feedback into `feedbacks` |
| Informational Pages | `GET /easydonation`, `/NGOPatnerships`, `/Safe&Verified`, `/GlobalImpact` | Working; renders `work1.ejs`–`work4.ejs` |
| Donor & NGO Registration | `GET /usersLogin`, `POST /usersLogin` | Partially working; plaintext password, `.com`-only email check, race-prone ID generation |
| Donor & NGO Login / Logout | `POST /login`, `POST /logout` | Partially working; plaintext password check, no `session.regenerate()` |
| Password Update | `GET/POST /update-password` | Partially working; unauthenticated, plaintext passwords, returns raw text |
| Donor Dashboard & Donation | `GET /donordass`, `POST /donate` | Partially working; no role check (`type === 'donor'`), crashes if no image uploaded |
| NGO Dashboard & Request | `GET /ngodassboard`, `GET /send-request/:id` | Partially working; `GET` used for state mutation, hardcoded `0` stats, SQL interpolation |
| Admin Login & Dashboard | `GET /adminlogin`, `POST /admin-login`, `GET /admindass` | Partially working; plaintext password |
| Admin Approvals / Rejections | `GET /approve-*`, `GET /reject-*` (8 routes) | **Insecure**; no `req.session.admin` check, `GET` state mutation |

---

## 4. Database Tables & Relationships (`curechain`)

Inspected via read-only `SHOW TABLES` and `SHOW CREATE TABLE`:

1. **`admins`**
   - `admin_id` `varchar(10)` PK
   - `name`, `email` (no `UNIQUE` constraint), `mobile`, `password` `varchar(100)`, `profile_pic`, `role`
2. **`donors`**
   - `id` `int` PK `AUTO_INCREMENT`
   - `donor_id` `varchar(10)` `UNIQUE`, `name`, `email` `UNIQUE`, `password` `varchar(255)`, `phone`, `address`, `age`, `document` `longblob`, `created_at`, `status` `varchar(20)` default `'pending'`
3. **`ngos`**
   - `id` `int` PK `AUTO_INCREMENT`
   - `ngo_id` `varchar(10)` `UNIQUE`, `ngo_name`, `registration_number` `UNIQUE`, `email` `UNIQUE`, `password` `varchar(255)`, `contact_person`, `phone`, `address`, `description`, `document` `varchar(255)`, `created_at`, `status` `varchar(20)` default `'pending'`
4. **`medicines`**
   - `id` `int` PK `AUTO_INCREMENT`
   - `medicine_name`, `quantity` `int`, `expiry_date` `date`, `donor_id` `varchar(10)`, `status` `varchar(20)` default `'pending'`, `created_at`, `medicine_type`, `description`, `image` `varchar(255)`
5. **`requests`**
   - `id` `int` PK `AUTO_INCREMENT`
   - `medicine_id` `int`, `ngo_id` `varchar(10)`, `status` `varchar(20)` default `'pending'`, `request_date`, `request_status` `varchar(20)` default `'pending'`
6. **`feedbacks`**
   - `id` `int` PK `AUTO_INCREMENT`
   - `name`, `email`, `message`, `created_at`

### Schema Gaps
- **No foreign key constraints** on `medicines.donor_id`, `requests.medicine_id`, or `requests.ngo_id`.
- `donors.document` is `longblob`, whereas the backend stores a filename string (unlike `ngos.document` which is `varchar(255)`).
- `requests` has duplicate status columns (`status` and `request_status`), no `quantity` column, and no unique constraint preventing duplicate requests.
- Missing tables for `audit_logs` and `notifications`.

---

## 5. Security Vulnerabilities

| Priority | Issue | Location |
|---|---|---|
| **CRITICAL** | Unprotected admin action routes (`/approve-donor/:id`, `/reject-donor/:id`, `/approve-ngo/:id`, `/reject-ngo/:id`, `/approve-medicine/:id`, `/reject-medicine/:id`, `/approve-request/:id`, `/reject-request/:id`) lack `req.session.admin` checks | `backend/main.js` L980–L1173 |
| **CRITICAL** | Plaintext password storage and comparison for donors, NGOs, and admins | `backend/main.js` L174, L303, L326, L757 |
| **CRITICAL** | Hardcoded MySQL password (`ayush123@`) and session secret (`curechain_secret`) | `backend/main.js` L30, L70–L74 |
| **CRITICAL** | Hardcoded admin email and password in client-side JavaScript (`loginAdmin()`) | `frontend/public/script.js` L84–L95 |
| **HIGH** | SQL string interpolation (`AND requests.ngo_id='${ngo_id}'`) | `backend/main.js` L600 |
| **HIGH** | Missing role-based authorization (`req.session.type` not checked on `/donordass`, `/donate`, `/ngodassboard`, `/send-request/:id`) | `backend/main.js` L468, L575, L886, L1092 |
| **HIGH** | Public unauthenticated access to `/uploads` (exposes donor/NGO verification documents) and MIME-only upload validation with no file size limit | `backend/main.js` L20, L96–L115 |
| **HIGH** | Session hardening gaps (`MemoryStore`, no `httpOnly`/`sameSite` cookie flags, no `session.regenerate()`), no CSRF protection, no rate limiting, no security headers | `backend/main.js` L29–L38 |

---

## 6. Functional Bugs

| Priority | Issue | Location |
|---|---|---|
| **HIGH** | Server crash (`TypeError: Cannot read properties of undefined`) if `/donate` is submitted without a file (`req.file.filename`) | `backend/main.js` L932 |
| **HIGH** | State-changing operations (`/send-request/:id`, `/approve-*`, `/reject-*`) use `GET` instead of `POST` | `backend/main.js`, `mainadmin.ejs`, `ngodassboard.ejs` |
| **HIGH** | No stock/quantity tracking or duplicate request prevention; NGO requests do not specify or reserve quantity | `backend/main.js` L1092–L1149, `requests` table |
| **MEDIUM** | Hardcoded `0` statistics for `completed` and `stock` in NGO dashboard; uncommitted edits in `views/donordassboard.ejs` replaced dynamic counts with `0` | `backend/main.js` L655–L665, `views/donordassboard.ejs` L175–L191 |
| **MEDIUM** | Overly restrictive `.com`-only email validation rejects `.org`, `.in`, `.gov`, etc. | `backend/main.js` L153, L191 |
| **MEDIUM** | Race condition in `D001`/`N001` ID generation (`SELECT ... ORDER BY id DESC LIMIT 1`) | `backend/main.js` L158–L166, L195–L203 |
| **LOW** | Duplicate `express.static` registration; swallowed DB errors that still redirect/render | `backend/main.js` L17–L19, L794–L857 |
| **LOW** | Unresolved Git merge conflict markers in `README.md` | `README.md` L1–L15 |

---

## 7. Missing Features & Technical Debt

- **Missing Features:** Medicine eligibility/safety rules (storage, packaging, prescription/controlled checks), full status lifecycle (`pending` -> `approved` -> `reserved` -> `dispatched` -> `completed` / `rejected` / `expired` / `cancelled`), donor profile editing, NGO medicine search/filter, admin audit logs, notifications, and automated tests.
- **Technical Debt:**
  - Single-connection MySQL (`createConnection` instead of `createPool`) with no reconnect handling or transaction support.
  - Duplicated codebase across root and `backend/` + `frontend/`.
  - `.gitignore` only ignores `node_modules/.env` instead of `node_modules/`, `.env`, `.vs/`, and runtime uploads.
  - Unused `axios` dependency and legacy `.html` prototype files.

---

## 8. Recommended Architecture & Phased Plan

1. **Phase 0 — Safety & Git Hygiene:** Create branch `feature/cure-chain-improvement`, create full file + `mysqldump` backup, fix `.gitignore`, resolve `README.md`.
2. **Phase 1 — Consolidation & Structure:** Consolidate onto `backend/` + `frontend/` as the single entry point; split `backend/main.js` into `app.js`, `server.js`, `config/`, `middleware/`, `routes/`, `controllers/`, `services/`, `utils/`; move secrets to `.env` / `.env.example`.
3. **Phase 2 — Security Hardening:** Implement `bcrypt` hashing with seamless plaintext-to-bcrypt login migration, `requireAuth`/`requireAdmin`/`requireDonor`/`requireNGO`, parameterized SQL everywhere, `POST` + CSRF for state changes, secure session cookies, rate limiting, and removal of client-side admin credentials.
4. **Phase 3 — Database & Upload Hardening:** Additive SQL migrations (indexes, FKs after orphan check, `audit_logs`, `notifications`, medicine & request workflow fields) and magic-byte/extension/size-limited uploads served behind auth.
5. **Phase 4 — Workflows & UI Polish:** Transactional NGO requests & inventory allocation, medicine eligibility & lifecycle states, real DB-backed dashboard stats, search/filters, and shared EJS partials.
6. **Phase 5 — Testing & Documentation:** Isolated test DB + Node test runner/Supertest suite + `ARCHITECTURE.md`, `DATABASE_SCHEMA.md`, `SECURITY.md`, `TESTING.md`, `README.md`.

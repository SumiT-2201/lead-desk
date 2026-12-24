# Lead Desk – Project Analysis

> Created for the Marketing Mojito Software Developer Intern assignment.  
> Last updated after all six bug fixes were applied and verified.

---

## 1. Project Overview

Lead Desk is an internal CRM tool. It collects enquiries submitted through embeddable contact forms on client websites, presents them to sales and accounts teams, and emails a daily lead-summary to the sales head every morning at 09:00 IST via a scheduled `POST /api/internal/digest` call.

The app is at version **1.4.0** (single commit on `main`). The working tree is clean; there are no uncommitted changes.

---

## 2. Technology Stack

| Layer | Technology |
|---|---|
| Frontend | React 19, Vite 7 |
| Backend | Node.js ≥ 22.13, Express 5 |
| Database | SQLite via the built-in `node:sqlite` module (no third-party ORM) |
| Testing | Node.js built-in `node:test` + `node:assert` |
| Email | Local stub (writes to `outbox` table); production calls a real email provider |

---

## 3. Folder Structure

```
lead-desk/
├── data/                        SQLite database file (created by seed/migrate)
│   └── .gitkeep
├── server/
│   ├── index.js                 Backend entry point
│   ├── app.js                   Express app + all API routes
│   ├── db.js                    openDb() + migrate()
│   ├── migrate.js               CLI migration runner
│   ├── seed.js                  Inserts 5 users and 400 sample leads
│   ├── migrations/
│   │   ├── 001_init.sql         Creates users, leads, outbox tables
│   │   ├── 002_notes.sql        Creates notes table
│   │   ├── 003_notes_content.sql Adds `content` column to notes (bug fix applied)
│   │   └── 004_leads_submission_id_unique.sql  Partial unique index on submission_id (new)
│   └── lib/
│       ├── access.js            Row-level access control logic (bug fix applied)
│       ├── digest.js            Daily summary window calculation + email body (bug fix applied)
│       └── mailer.js            Email sender (stub in dev)
├── web/
│   ├── index.html               Vite HTML shell
│   └── src/
│       ├── main.jsx             React entry point
│       ├── App.jsx              Root component, routing, user switcher
│       ├── Dashboard.jsx        Stats card + digest trigger
│       ├── LeadList.jsx         Paginated lead table
│       ├── LeadDetail.jsx       Single lead + notes thread
│       ├── EnquiryForm.jsx      Public contact form
│       ├── api.js               fetch wrapper, userId state, formatIST()
│       └── styles.css           Global styles
├── test/
│   ├── helpers.js               startTestServer() + addUser() utilities
│   ├── leads.test.js            Four original integration tests
│   └── bugs.test.js             15 regression tests for all six bugs (new)
├── INCIDENTS.md                 Bug incident report (new)
├── TRANSCRIPT.md                AI session transcript (new)
├── PROJECT_ANALYSIS.md          This file
├── vite.config.js               Vite config (root: web, proxy /api → :4000)
└── package.json                 Scripts, dependencies (test script fixed)
```

---

## 4. Frontend Architecture

- **Entry point:** `web/index.html` → `web/src/main.jsx`
- React renders a single `<App>` component that acts as a client-side router using a `page` state object (`dashboard` | `leads` | `lead` | `form`).
- There is no React Router; navigation is handled by button clicks that call `setPage(...)`.
- **User identity** is stored in `localStorage` under `lead-desk-user` and sent as the `x-user-id` header on every API request. There is no authentication; any user ID can be chosen from the header dropdown.
- The Vite dev server proxies all `/api/*` requests to `http://localhost:4000`, so the frontend and backend can run separately during development.

| Component | Responsibility |
|---|---|
| `App.jsx` | Shell layout, header, user switcher, page routing |
| `Dashboard.jsx` | Polls `GET /api/stats` every 10 s; can trigger digest via `POST /api/internal/digest` |
| `LeadList.jsx` | Fetches `GET /api/leads`, renders a table |
| `LeadDetail.jsx` | Fetches `GET /api/leads/:id`, renders lead info + notes; posts new notes |
| `EnquiryForm.jsx` | Posts `POST /api/leads` with a `submission_id` (UUID) for idempotency |
| `api.js` | Central fetch wrapper; exports `api()`, `setUser()`, `getUser()`, `formatIST()` |

---

## 5. Backend Architecture

- **Entry point:** `server/index.js` — opens the database, runs pending migrations, starts Express on port 4000.
- All routes are defined in `server/app.js` inside `createApp()`. The function accepts injectable `db`, `mailer`, and `clock` dependencies, which makes it testable.

### API Routes

| Method | Path | Auth | Description |
|---|---|---|---|
| `GET` | `/api/health` | None | Liveness check |
| `GET` | `/api/users` | None | Returns all users (id, name, role, team) |
| `POST` | `/api/leads` | None | Creates a lead; sends a thank-you email |
| `GET` | `/api/stats` | None | Returns `{ leadsToday }` counter |
| `GET` | `/api/leads` | `x-user-id` required | Lists leads visible to the signed-in user |
| `GET` | `/api/leads/:id` | `x-user-id` required | Returns a single lead with its notes |
| `POST` | `/api/leads/:id/notes` | `x-user-id` required | Adds a note to a lead |
| `POST` | `/api/internal/digest` | None | Runs and emails the daily lead summary |

### Access Control (`server/lib/access.js`)

| Role | Visible leads |
|---|---|
| `admin` | All leads across all teams |
| `manager` | All leads in their own team |
| `member` | Leads in their team that are unassigned **or** assigned to them |

---

## 6. Database Structure

### Tables (after all three migrations)

**`users`**
```
id INTEGER PK | name TEXT | email TEXT UNIQUE | role TEXT | team TEXT
```
Roles: `admin`, `manager`, `member`. Teams: `sales`, `accounts`.

**`leads`**
```
id INTEGER PK | name TEXT | email TEXT | phone TEXT | message TEXT
source TEXT DEFAULT 'website' | team TEXT DEFAULT 'sales'
owner_id INTEGER → users(id) | submission_id TEXT | created_at TEXT
```

**`notes`** (created in migration 002, `content` column added in 003)
```
id INTEGER PK | lead_id INTEGER → leads(id) | author_id INTEGER → users(id)
body TEXT | content TEXT | created_at TEXT
```
Migration 003 adds `content` and backfills it from `body` for all existing rows (bug in original code fixed: condition was inverted).

**`outbox`**
```
id INTEGER PK | to_addr TEXT | subject TEXT | body TEXT | created_at TEXT
```

**`schema_migrations`**
```
name TEXT PK | applied_at TEXT
```

---

## 7. Test Setup

- **Runner:** `node --test "test/*.test.js"` (Node.js built-in test runner, no external test framework).
- **Original tests:** `test/leads.test.js` — four integration tests.
- **Regression tests:** `test/bugs.test.js` — 15 regression tests covering all six bugs.
- **Helper:** `test/helpers.js` — `startTestServer()` spins up a fresh in-memory database and Express server on a random port; `addUser()` inserts a user directly into the test DB.

| Test | File | What it covers |
|---|---|---|
| `health check responds` | leads.test.js | `GET /api/health` returns 200 |
| `enquiry form creates a lead and sends a thank-you email` | leads.test.js | `POST /api/leads` creates 1 lead and 1 outbox row |
| `enquiry form rejects a missing email` | leads.test.js | `POST /api/leads` without email returns 400 |
| `admin can list leads` | leads.test.js | `GET /api/leads` with `x-user-id` returns the correct lead |
| Bug 1 regression (×2) | bugs.test.js | Duplicate `submission_id` dedup; NULL dedup safety |
| Bug 2 regression (×3) | bugs.test.js | `digestWindow` UTC values, two-days-ago and today exclusions |
| Bug 3 regression (×2) | bugs.test.js | Migration 003 backfill; note text API round-trip |
| Bug 4 regression (×3) | bugs.test.js | `leadScope` unit tests for all roles; API isolation test |
| Bug 5 regression (×2) | bugs.test.js | Day-rollover reset; cross-day increment |
| Bug 6 regression (×3) | bugs.test.js | No email on duplicate; functional ordering; spy-mailer ordering |

Run tests with:
```bash
npm test
```

---

## 8. Setup and Execution Commands

```bash
# Install dependencies
npm install

# Create the database and load sample data
npm run seed

# Start the backend API (port 4000, file-watch mode)
npm run server

# Start the frontend dev server (port 5173)
npm run web

# Run migrations only (no seed data)
npm run migrate

# Run the test suite (single pass, no watch)
npm test
```

> Run `npm run server` and `npm run web` **in separate terminals**. Do not use `&&`; they are long-running processes.

---

## 9. Important Files for Each of the Six Bugs

The assignment mentions six bugs. No root causes are claimed here — only the files most likely involved in each observable area of the application.

### Bug 1 — Duplicate lead submissions

**Symptom area:** Mobile users on slow connections can tap Send more than once, creating duplicate leads.  
The `submission_id` field exists on `leads` for idempotency, but there is no `UNIQUE` constraint on it in the database schema, and the backend does not check for an existing `submission_id` before inserting.

**Files to investigate:**
- `server/migrations/001_init.sql` — `submission_id` column definition (no UNIQUE constraint)
- `server/app.js` — `POST /api/leads` handler (no duplicate check before `INSERT`)
- `web/src/EnquiryForm.jsx` — where `submission_id` is generated and sent

---

### Bug 2 — Daily digest covers the wrong time window

**Symptom area:** `POST /api/internal/digest` is meant to summarise *yesterday's* leads in IST. The window calculation may be incorrect.

**Files to investigate:**
- `server/lib/digest.js` — `digestWindow()` function: how `start` and `end` are derived from `now`
- `server/app.js` — `POST /api/internal/digest` route (passes `clock()` to `runDigest`)
- `server/migrations/001_init.sql` — `created_at` column storage format

---

### Bug 3 — Note content not saved / displayed correctly

**Symptom area:** Notes are stored with both `body` and `content` columns. Migration 003 adds the `content` column but its backfill `UPDATE` has a logic error. The insert in `app.js` writes to both columns, but the `GET /api/leads/:id` query selects `notes.content AS text`, so a note with a `NULL` content will show nothing.

**Files to investigate:**
- `server/migrations/003_notes_content.sql` — the `UPDATE` backfill condition (`WHERE content IS NOT NULL` likely should be `WHERE content IS NULL`)
- `server/app.js` — `POST /api/leads/:id/notes` INSERT statement (writes both `body` and `content`)
- `server/app.js` — `GET /api/leads/:id` SELECT (reads `content AS text`)
- `web/src/LeadDetail.jsx` — renders `n.text`
- `server/seed.js` — inserts notes using only `body`, leaving `content` NULL

---

### Bug 4 — Access control not scoped to team for managers

**Symptom area:** `leadScope()` returns `1 = 1` for both `admin` and `manager`, giving managers visibility into leads from other teams.

**Files to investigate:**
- `server/lib/access.js` — `leadScope()` function (manager case returns unrestricted `1 = 1`)
- `server/app.js` — `GET /api/leads` (uses `leadScope`)

---

### Bug 5 — `leadsToday` counter not reset correctly / counts inaccurately

**Symptom area:** The in-memory `leadsToday` counter on the server resets when the day changes, but only checks the day *after* a new lead arrives — not at the boundary itself. Lambda cold starts also reset the counter, making it unreliable across multiple instances.

**Files to investigate:**
- `server/app.js` — `leadsToday`, `counterDay`, and the day-change logic inside `POST /api/leads`
- `web/src/Dashboard.jsx` — polls `GET /api/stats` and displays the value

---

### Bug 6 — Thank-you email sent before lead is saved (ordering issue)

**Symptom area:** In `POST /api/leads`, `mailer.send()` is called (`await`-ed) **before** the `INSERT INTO leads` statement. If the insert fails, the email has already been sent for a lead that was never persisted.

**Files to investigate:**
- `server/app.js` — `POST /api/leads` handler: order of `await mailer.send(...)` vs `db.prepare('INSERT INTO leads ...')`.run()`
- `server/lib/mailer.js` — `send()` implementation

---

## 10. Summary Table — Bug Status

| # | Observable symptom | Root cause | Status | Primary files fixed |
|---|---|---|---|---|
| 1 | Duplicate leads from double-submit | No UNIQUE constraint on `submission_id`; no server-side check | ✅ Fixed | `004_leads_submission_id_unique.sql`, `app.js` |
| 2 | Digest covers wrong date range | `digestWindow()` added IST offset instead of converting first; `start` had no timezone | ✅ Fixed | `digest.js` |
| 3 | Note text missing or blank | Migration 003 backfill condition inverted (`IS NOT NULL` → `IS NULL`) | ✅ Fixed | `003_notes_content.sql` |
| 4 | Managers see other teams' leads | `leadScope()` returned `1=1` for managers | ✅ Fixed | `access.js` |
| 5 | Leads-today counter wrong after midnight | Used local timezone; only reset on new lead arrival | ✅ Fixed | `app.js` |
| 6 | Email sent before lead persisted | `mailer.send()` called before `INSERT INTO leads` | ✅ Fixed | `app.js` |
| — | `npm test` broken | `node --test test/` fails for ESM projects on Node v22 | ✅ Fixed | `package.json` |

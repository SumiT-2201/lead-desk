# Lead Desk – Bug Incident Report

> Marketing Mojito Software Developer Intern Assignment  
> Repository: https://github.com/devmojito/lead-desk.git  
> Fixed version: 1.4.0 (patch)  
> All six bugs were identified, root-caused, fixed, and verified with regression tests.

---

## Bug 1 — Duplicate Lead Submissions

### Symptom
Mobile users on slow connections could tap the Send button more than once before the first response arrived. Each tap created a separate lead row, so the same enquiry appeared multiple times in the leads list.

### Root Cause
The `leads` table had no uniqueness constraint on the `submission_id` column. The `EnquiryForm` component correctly generated a UUID `submission_id` for each form render and sent it with every POST, but the server never checked for a prior row with that value before inserting. Any number of POST requests with the same `submission_id` would each succeed and create a new row.

### Files Changed

| File | Change |
|---|---|
| `server/migrations/004_leads_submission_id_unique.sql` | New migration — adds a partial unique index on `submission_id WHERE submission_id IS NOT NULL` |
| `server/app.js` | `POST /api/leads` now checks for an existing row with the same `submission_id` before inserting; returns the existing id immediately if found |

### Fix Detail

**Migration (database layer):**
```sql
CREATE UNIQUE INDEX IF NOT EXISTS leads_submission_id_unique
  ON leads (submission_id)
  WHERE submission_id IS NOT NULL;
```
A partial index is used because `submission_id` is nullable — SQLite treats each `NULL` as distinct so a plain unique index would reject multiple leads submitted without an id. The `WHERE submission_id IS NOT NULL` clause makes the index ignore NULLs entirely.

**Application layer (`server/app.js`):**
```js
if (submission_id) {
  const existing = db.prepare('SELECT id FROM leads WHERE submission_id = ?').get(submission_id);
  if (existing) return res.status(201).json({ id: Number(existing.id) });
}
```
The application-layer check provides fast idempotent responses; the database-layer index is a final safeguard against race conditions.

### Verification
- Duplicate POST with the same `submission_id` returns HTTP 201 with the original lead id.
- Database contains exactly one row after two identical submissions.
- Two POSTs without a `submission_id` each create a separate row (no false deduplication).
- Partial unique index confirmed in SQLite `sqlite_master`.

### Regression Tests
- `test/bugs.test.js`: "duplicate submission_id returns the existing lead id without creating a second row"
- `test/bugs.test.js`: "submissions without a submission_id are always inserted (no false dedup)"

---

## Bug 2 — Daily Digest Covers the Wrong Date Window

### Symptom
The `POST /api/internal/digest` endpoint (called at 09:00 IST every morning) was supposed to summarise the previous calendar day's leads in IST. Due to a timezone calculation error, it could cover a shifted window, missing leads from the edges of the day or including leads from the wrong day.

### Root Cause
Two errors in `digestWindow()` in `server/lib/digest.js`:

1. **Wrong `ymd` derivation.** The original code:
   ```js
   const ymd = new Date(now.getTime() - 24 * 60 * 60 * 1000 + IST_OFFSET_MS).toISOString().slice(0, 10);
   ```
   Adding `IST_OFFSET_MS` (19800000 ms) while subtracting a day shifts the cutoff forward by 5 hours 30 minutes, producing the wrong calendar date near midnight IST.

2. **`start` timestamp had no timezone suffix.** The original code:
   ```js
   const start = new Date(`${ymd}T00:00:00`);
   ```
   Without a timezone suffix, JavaScript parses this as *local time*. On the Lambda server (UTC), this produces midnight UTC, not midnight IST — a 5h30m error in the start boundary.

### Files Changed

| File | Change |
|---|---|
| `server/lib/digest.js` | `digestWindow()` rewritten to derive `ymd` correctly and attach `+05:30` to both `start` and `end` |

### Fix Detail
```js
export function digestWindow(now = new Date()) {
  const istNow = new Date(now.getTime() + IST_OFFSET_MS);
  const ymd = new Date(istNow.getTime() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const start = new Date(`${ymd}T00:00:00+05:30`);
  const end   = new Date(`${ymd}T23:59:59.999+05:30`);
  return { ymd, start, end };
}
```
Step 1: convert `now` to IST by adding the offset.  
Step 2: subtract exactly 24 hours to get yesterday's IST date string.  
Step 3: construct `start` and `end` with an explicit `+05:30` suffix so JavaScript always interprets them as IST regardless of the server's local timezone.

### Verification
- At 09:00 IST on 2024-06-15, `ymd` = `2024-06-14`, `start` = `2024-06-13T18:30:00.000Z`, `end` = `2024-06-14T18:29:59.999Z` ✅
- Window spans exactly 86 399 999 ms (24 h − 1 ms) ✅
- A lead at 00:00:00.000 IST on the summary date is inside the window ✅
- A lead at 23:59:59.999 IST on the summary date is inside the window ✅
- A lead at 00:00:00.000 IST today (the day the digest runs) is outside the window ✅

### Regression Tests
- `test/bugs.test.js`: "digestWindow: start and end are both in IST on the correct calendar day"
- `test/bugs.test.js`: "digestWindow: window does not include times from two days ago"
- `test/bugs.test.js`: "digestWindow: window does not include leads from today in IST"

---

## Bug 3 — Note Content Blank After Migration 003

### Symptom
Notes added before migration 003 appeared blank in the UI. The notes list showed empty text for pre-existing notes.

### Root Cause
Migration `003_notes_content.sql` added a `content` column to the `notes` table (to eventually replace `body`) and was supposed to backfill `content` from `body` for all existing rows. The backfill `UPDATE` had an inverted condition:

```sql
-- Original (wrong):
UPDATE notes SET content = body WHERE content IS NOT NULL;
```

This runs the update only on rows where `content` is already populated — which is zero rows immediately after the `ALTER TABLE`, since the new column defaults to `NULL`. Rows that actually needed backfilling (`content IS NULL`) were left with `NULL` content.

The `GET /api/leads/:id` route selects `notes.content AS text`, so any note with `NULL` content returned `null` as its display text.

### Files Changed

| File | Change |
|---|---|
| `server/migrations/003_notes_content.sql` | `WHERE content IS NOT NULL` → `WHERE content IS NULL` |

### Fix Detail
```sql
-- Fixed:
UPDATE notes SET content = body WHERE content IS NULL;
```

### Verification
- A note inserted with only `body` before migration 003 runs has `content` correctly set to the same value after migration 003 runs.
- `GET /api/leads/:id` returns `notes[].text` matching the submitted note text.
- New notes written via the API (`POST /api/leads/:id/notes`) have both `body` and `content` set to the same value.

### Regression Tests
- `test/bugs.test.js`: "migration 003 backfills content from body for existing notes"
- `test/bugs.test.js`: "POST /api/leads/:id/notes stores content and GET returns it as text"

---

## Bug 4 — Managers Could See Leads from Other Teams

### Symptom
A manager in the accounts team could see sales leads, and vice versa. The access control comment in the code correctly described the intended behaviour ("manager — every lead in their team") but the implementation did not match.

### Root Cause
In `server/lib/access.js`, `leadScope()` returned the unrestricted `1 = 1` clause for both `admin` and `manager` roles:

```js
// Original (wrong):
if (user.role === 'admin' || user.role === 'manager') return { where: '1 = 1', params: [] };
```

This gave managers the same visibility as admins — all leads across all teams.

### Files Changed

| File | Change |
|---|---|
| `server/lib/access.js` | Manager case split out with a team-scoped `WHERE leads.team = ?` clause |

### Fix Detail
```js
export function leadScope(user) {
  if (user.role === 'admin')   return { where: '1 = 1', params: [] };
  if (user.role === 'manager') return { where: 'leads.team = ?', params: [user.team] };
  return {
    where: 'leads.team = ? AND (leads.owner_id = ? OR leads.owner_id IS NULL)',
    params: [user.team, user.id],
  };
}
```

Admin: unrestricted.  
Manager: all leads in their own team.  
Member: leads in their team that are assigned to them or unassigned.

### Verification
- `leadScope({ role: 'manager', team: 'accounts' })` returns `{ where: 'leads.team = ?', params: ['accounts'] }`.
- An accounts manager cannot fetch sales leads via `GET /api/leads`.
- A sales manager cannot fetch accounts leads via `GET /api/leads`.
- Admin still receives all leads.
- Member scope unchanged.

### Regression Tests
- `test/bugs.test.js`: "leadScope: admin sees all leads (1=1)"
- `test/bugs.test.js`: "leadScope: manager sees only their team"
- `test/bugs.test.js`: "manager cannot see leads from other teams via API"

---

## Bug 5 — `leadsToday` Counter Not Reset at IST Day Boundary

### Symptom
The dashboard "Leads today" counter was not resetting to zero at midnight IST. It could carry over a non-zero count from the previous day, and the boundary was based on the server's local timezone (UTC on Lambda) rather than IST.

### Root Cause
Two problems in `server/app.js`:

1. **Wrong timezone.** The counter used `clock().toDateString()`, which formats using the server's *local* timezone. On the Lambda server in `ap-south-1`, the runtime timezone is UTC, not IST. The day rolled over at midnight UTC (5:30 AM IST), not midnight IST.

2. **Stale counter between requests.** The counter was checked and potentially reset only inside `POST /api/leads`. If no new lead arrived after midnight IST, `GET /api/stats` kept returning the prior day's count indefinitely.

### Files Changed

| File | Change |
|---|---|
| `server/app.js` | Added `IST_OFFSET_MS` constant and `todayIST()` helper; replaced all `clock().toDateString()` comparisons with `todayIST()`; added day-boundary reset logic to `GET /api/stats` |

### Fix Detail
```js
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function todayIST() {
  return new Date(clock().getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}
```

Both `POST /api/leads` and `GET /api/stats` now call `todayIST()` and reset the counter if the date has changed, so a poll with no new lead still triggers the reset.

### Verification
- Counter increments correctly within a single IST day.
- Polling `GET /api/stats` after midnight IST (with no new lead) returns `leadsToday: 0`.
- After the reset, submitting a new lead counts as 1 for the new day, not 2.
- IST/UTC boundary tested at the exact minute (23:59 IST vs. 00:01 IST).

### Regression Tests
- `test/bugs.test.js`: "leadsToday resets to zero when the IST date rolls over"
- `test/bugs.test.js`: "leadsToday increments within the same IST day after a reset"

---

## Bug 6 — Thank-You Email Sent Before Lead Was Persisted

### Symptom
If the `INSERT INTO leads` statement failed for any reason (constraint violation, database error), the thank-you email had already been sent to the enquirer for a lead that was never actually saved.

### Root Cause
In `server/app.js`, `POST /api/leads` called `await mailer.send(...)` *before* the `db.prepare(...).run(...)` INSERT:

```js
// Original (wrong order):
await mailer.send({ to: email, ... });   // email sent here

const result = db.prepare('INSERT INTO leads ...').run(...); // insert happens after
```

If the INSERT threw (e.g., a future constraint violation), the email was already dispatched.

### Files Changed

| File | Change |
|---|---|
| `server/app.js` | Moved `await mailer.send(...)` to after the `db...run(...)` INSERT call |

### Fix Detail
```js
// Fixed order:
const result = db
  .prepare('INSERT INTO leads ...').run(...); // insert first

await mailer.send({ to: email, ... });        // email only after successful insert
```

The duplicate-check (Bug 1 fix) also benefits: it now runs before both the INSERT and the email send, so a duplicate request receives neither a new DB row nor a new email.

### Verification
- A spy mailer that captures the lead count at the exact moment `send()` is called confirms the count is 1 (insert already committed).
- A duplicate submission skips both the INSERT and `mailer.send()` — outbox count stays at 1 after two identical POSTs.

### Regression Tests
- `test/bugs.test.js`: "no thank-you email is sent when the lead insertion is skipped (duplicate)"
- `test/bugs.test.js`: "lead row exists in DB before the thank-you email is queued"
- `test/bugs.test.js`: "lead is already in DB at the moment mailer.send() is called (ordering check)"

---

## Additional Fix — `npm test` Script

### Symptom
`npm test` (the README-documented test command) exited with `Cannot find module` on Node.js v22.17.0.

### Root Cause
`package.json` had `"test": "node --test test/"`. Passing a directory path to `node --test` triggers the CJS module loader on this Node.js version, which cannot resolve an ESM project directory.

### Fix
`package.json` test script changed to `node --test "test/*.test.js"`. The glob pattern uses the ESM loader and correctly discovers all `*.test.js` files. The `_verify_*.mjs` ad-hoc scripts created during verification are not matched and not run.

---

## Test Summary

| Test file | Tests | Result |
|---|---|---|
| `test/leads.test.js` (original) | 4 | ✅ Pass |
| `test/bugs.test.js` (new regressions) | 15 | ✅ Pass |
| **Total** | **19** | **✅ 19/19 Pass** |

Command: `npm test`

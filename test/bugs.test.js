/**
 * Regression tests for the six bugs fixed in Lead Desk 1.4.x.
 *
 * Bug 1 – Duplicate submissions (missing UNIQUE constraint on submission_id)
 * Bug 2 – Digest covers the wrong date window (digestWindow timezone)
 * Bug 3 – Note content blank (inverted WHERE in migration 003)
 * Bug 4 – Managers see other teams' leads (leadScope returned 1=1 for managers)
 * Bug 5 – leadsToday counter not reset on day rollover
 * Bug 6 – Thank-you email sent before lead is persisted
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestServer, addUser } from './helpers.js';
import { digestWindow } from '../server/lib/digest.js';
import { leadScope } from '../server/lib/access.js';
import { openDb } from '../server/db.js';

const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '../server/migrations');

// ---------------------------------------------------------------------------
// Bug 1 – Duplicate submissions
// ---------------------------------------------------------------------------

test('duplicate submission_id returns the existing lead id without creating a second row', async () => {
  const t = await startTestServer();
  const payload = { name: 'Alice', email: 'alice@mail.example', message: 'Hello', submission_id: 'uuid-aaa' };

  const r1 = await t.request('/api/leads', { method: 'POST', body: payload });
  assert.equal(r1.status, 201, 'first submission should succeed');

  const r2 = await t.request('/api/leads', { method: 'POST', body: payload });
  assert.equal(r2.status, 201, 'second submission with same id should return 201 (idempotent)');
  assert.equal(r2.body.id, r1.body.id, 'both responses should return the same lead id');

  const { n } = t.db.prepare('SELECT COUNT(*) AS n FROM leads').get();
  assert.equal(n, 1, 'only one lead row should exist in the database');

  await t.close();
});

test('submissions without a submission_id are always inserted (no false dedup)', async () => {
  const t = await startTestServer();
  const payload = { name: 'Bob', email: 'bob@mail.example', message: 'Hi' };

  const r1 = await t.request('/api/leads', { method: 'POST', body: payload });
  const r2 = await t.request('/api/leads', { method: 'POST', body: payload });
  assert.equal(r1.status, 201);
  assert.equal(r2.status, 201);

  const { n } = t.db.prepare('SELECT COUNT(*) AS n FROM leads').get();
  assert.equal(n, 2, 'leads without a submission_id should not be deduplicated');

  await t.close();
});

// ---------------------------------------------------------------------------
// Bug 2 – Digest date window
// ---------------------------------------------------------------------------

test('digestWindow: start and end are both in IST on the correct calendar day', () => {
  // Call at 09:00 IST on 2024-06-15 (03:30 UTC).
  const now = new Date('2024-06-15T03:30:00.000Z'); // 09:00 IST
  const { ymd, start, end } = digestWindow(now);

  assert.equal(ymd, '2024-06-14', 'summary should cover the previous calendar day in IST');

  // start must be 2024-06-14T00:00:00+05:30 = 2024-06-13T18:30:00Z
  assert.equal(start.toISOString(), '2024-06-13T18:30:00.000Z', 'start must be midnight IST on the summary date');
  // end must be 2024-06-14T23:59:59.999+05:30 = 2024-06-14T18:29:59.999Z
  assert.equal(end.toISOString(), '2024-06-14T18:29:59.999Z', 'end must be 23:59:59.999 IST on the summary date');
});

test('digestWindow: window does not include times from two days ago', () => {
  const now = new Date('2024-06-15T03:30:00.000Z');
  const { start } = digestWindow(now);
  const twoDaysAgo = new Date('2024-06-13T18:29:59.999Z'); // last ms of two days before
  assert.ok(twoDaysAgo < start, 'start boundary must exclude times from two days ago');
});

test('digestWindow: window does not include leads from today in IST', () => {
  const now = new Date('2024-06-15T03:30:00.000Z');
  const { end } = digestWindow(now);
  const todayIST = new Date('2024-06-14T18:30:00.000Z'); // 2024-06-15T00:00:00+05:30
  assert.ok(todayIST > end, 'end boundary must exclude the start of today in IST');
});

// ---------------------------------------------------------------------------
// Bug 3 – Note content blank after migration 003
// ---------------------------------------------------------------------------

test('migration 003 backfills content from body for existing notes', () => {
  // Build a fresh in-memory DB, manually run only migrations 001 and 002,
  // insert a note using only the body column, then run 003 and verify content.
  const db = openDb(':memory:');

  db.exec(readFileSync(join(migrationsDir, '001_init.sql'), 'utf8'));
  db.exec(readFileSync(join(migrationsDir, '002_notes.sql'), 'utf8'));

  // Insert a user and a lead so the note FKs are satisfied.
  db.prepare("INSERT INTO users (id, name, email, role, team) VALUES (1, 'U', 'u@t.example', 'admin', 'sales')").run();
  db.prepare("INSERT INTO leads (name, email, message) VALUES ('L', 'l@t.example', 'msg')").run();

  // Insert a note with only body (content column does not exist yet).
  db.prepare("INSERT INTO notes (lead_id, author_id, body) VALUES (1, 1, 'legacy note')").run();

  // Apply migration 003.
  db.exec(readFileSync(join(migrationsDir, '003_notes_content.sql'), 'utf8'));

  const note = db.prepare('SELECT body, content FROM notes WHERE id = 1').get();
  assert.equal(note.body, 'legacy note', 'body should be unchanged');
  assert.equal(note.content, 'legacy note', 'content should have been backfilled from body');
});

test('POST /api/leads/:id/notes stores content and GET returns it as text', async () => {
  const t = await startTestServer();
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });

  // Create a lead.
  const lr = await t.request('/api/leads', {
    method: 'POST',
    body: { name: 'C', email: 'c@mail.example', message: 'Test' },
  });
  assert.equal(lr.status, 201);
  const leadId = lr.body.id;

  // Add a note.
  const nr = await t.request(`/api/leads/${leadId}/notes`, {
    method: 'POST',
    body: { text: 'my note text' },
    userId: 1,
  });
  assert.equal(nr.status, 201);

  // Fetch the lead and verify note text is present.
  const dr = await t.request(`/api/leads/${leadId}`, { userId: 1 });
  assert.equal(dr.status, 200);
  assert.equal(dr.body.notes.length, 1, 'one note should be returned');
  assert.equal(dr.body.notes[0].text, 'my note text', 'note text must match what was submitted');

  await t.close();
});

// ---------------------------------------------------------------------------
// Bug 4 – Manager access scope
// ---------------------------------------------------------------------------

test('leadScope: admin sees all leads (1=1)', () => {
  const scope = leadScope({ role: 'admin', team: 'sales' });
  assert.equal(scope.where, '1 = 1');
  assert.deepEqual(scope.params, []);
});

test('leadScope: manager sees only their team', () => {
  const scope = leadScope({ role: 'manager', team: 'accounts' });
  assert.ok(scope.where.includes('leads.team = ?'), 'WHERE clause must filter by team');
  assert.deepEqual(scope.params, ['accounts'], 'team param must be accounts');
  // Must NOT be the unrestricted clause.
  assert.notEqual(scope.where, '1 = 1', 'manager must not get the admin unrestricted clause');
});

test('manager cannot see leads from other teams via API', async () => {
  const t = await startTestServer();
  // Add a sales manager and an accounts manager.
  addUser(t.db, { id: 10, role: 'manager', team: 'sales' });
  addUser(t.db, { id: 20, role: 'manager', team: 'accounts' });

  // Create one lead per team.
  await t.request('/api/leads', { method: 'POST', body: { name: 'S', email: 's@m.example', message: 'Hi', team: 'sales' } });
  await t.request('/api/leads', { method: 'POST', body: { name: 'A', email: 'a@m.example', message: 'Hi', team: 'accounts' } });

  // Sales manager should only see the sales lead.
  const sr = await t.request('/api/leads', { userId: 10 });
  assert.equal(sr.status, 200);
  assert.equal(sr.body.length, 1, 'sales manager should see 1 lead');
  assert.equal(sr.body[0].team, 'sales', 'sales manager lead should be from sales team');

  // Accounts manager should only see the accounts lead.
  const ar = await t.request('/api/leads', { userId: 20 });
  assert.equal(ar.status, 200);
  assert.equal(ar.body.length, 1, 'accounts manager should see 1 lead');
  assert.equal(ar.body[0].team, 'accounts', 'accounts manager lead should be from accounts team');

  await t.close();
});

// ---------------------------------------------------------------------------
// Bug 5 – leadsToday counter day rollover
// ---------------------------------------------------------------------------

test('leadsToday resets to zero when the IST date rolls over', async () => {
  // Start the server "yesterday" in IST.
  let fakeNow = new Date('2024-06-14T18:30:00.000Z'); // 2024-06-15T00:00:00+05:30 — midnight IST Jun 15
  const t = await startTestServer({ clock: () => fakeNow });

  // Submit a lead on day 1.
  await t.request('/api/leads', { method: 'POST', body: { name: 'D', email: 'd@m.example', message: 'Hi' } });

  let stats = await t.request('/api/stats');
  assert.equal(stats.body.leadsToday, 1, 'counter should be 1 on day 1');

  // Advance clock to next IST day.
  fakeNow = new Date('2024-06-15T18:30:00.000Z'); // 2024-06-16T00:00:00+05:30 — midnight IST Jun 16

  // Polling stats (without any new lead) should reset the counter.
  stats = await t.request('/api/stats');
  assert.equal(stats.body.leadsToday, 0, 'counter must reset to 0 on next IST day without a new lead');

  await t.close();
});

test('leadsToday increments within the same IST day after a reset', async () => {
  let fakeNow = new Date('2024-06-14T18:30:00.000Z'); // Jun 15 midnight IST
  const t = await startTestServer({ clock: () => fakeNow });

  // Day 1: submit one lead.
  await t.request('/api/leads', { method: 'POST', body: { name: 'E', email: 'e@m.example', message: 'Hi' } });

  // Advance to day 2.
  fakeNow = new Date('2024-06-15T18:30:00.000Z'); // Jun 16 midnight IST

  // Submit a lead on day 2.
  await t.request('/api/leads', { method: 'POST', body: { name: 'F', email: 'f@m.example', message: 'Hi' } });

  const stats = await t.request('/api/stats');
  assert.equal(stats.body.leadsToday, 1, 'counter should show 1 for day 2, not 2');

  await t.close();
});

// ---------------------------------------------------------------------------
// Bug 6 – Email sent before lead is persisted
// ---------------------------------------------------------------------------

test('no thank-you email is sent when the lead insertion is skipped (duplicate)', async () => {
  const t = await startTestServer();
  const payload = { name: 'G', email: 'g@m.example', message: 'Hi', submission_id: 'uuid-bbb' };

  // First submission — creates the lead and sends one email.
  await t.request('/api/leads', { method: 'POST', body: payload });
  const after1 = t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n;
  assert.equal(after1, 1, 'one email after first submission');

  // Second submission — duplicate; must NOT send another email.
  await t.request('/api/leads', { method: 'POST', body: payload });
  const after2 = t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n;
  assert.equal(after2, 1, 'no additional email should be sent for a duplicate submission');

  await t.close();
});

test('lead row exists in DB before the thank-you email is queued', async () => {
  // Functional check: after a successful POST both a lead row and an outbox
  // row must exist.
  const t = await startTestServer();

  const res = await t.request('/api/leads', {
    method: 'POST',
    body: { name: 'H', email: 'h@m.example', message: 'Hi' },
  });
  assert.equal(res.status, 201);

  const leadCount = t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n;
  const emailCount = t.db.prepare('SELECT COUNT(*) AS n FROM outbox').get().n;
  assert.equal(leadCount, 1, 'lead must be persisted');
  assert.equal(emailCount, 1, 'exactly one thank-you email must be in outbox');
  assert.equal(leadCount, emailCount, 'one email per successfully persisted lead');

  await t.close();
});

test('lead is already in DB at the moment mailer.send() is called (ordering check)', async () => {
  // Ordering check: use a spy mailer that captures the lead count at the
  // exact moment send() fires. The count must be 1, proving the INSERT ran
  // before the email was sent.
  const { openDb, migrate } = await import('../server/db.js');
  const { createApp } = await import('../server/app.js');

  const db = openDb(':memory:');
  migrate(db);

  let leadCountDuringSend = -1;
  const spyMailer = {
    async send() {
      leadCountDuringSend = db.prepare('SELECT COUNT(*) AS n FROM leads').get().n;
    },
  };

  const app = createApp({ db, mailer: spyMailer });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  await fetch(`${base}/api/leads`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: 'I', email: 'i@m.example', message: 'Hi' }),
  });

  assert.equal(leadCountDuringSend, 1, 'lead must exist in DB at the moment send() is invoked');

  await new Promise((r) => server.close(r));
});

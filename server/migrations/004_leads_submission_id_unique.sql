-- Prevent duplicate lead submissions from clients that send the form more than once.
-- submission_id is optional (NULL for leads submitted without an idempotency key),
-- so the unique index must ignore NULLs (SQLite treats each NULL as distinct,
-- which is correct — only non-NULL duplicate values are blocked).
CREATE UNIQUE INDEX IF NOT EXISTS leads_submission_id_unique
  ON leads (submission_id)
  WHERE submission_id IS NOT NULL;

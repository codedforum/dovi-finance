-- 030_batch_idempotency.sql: Idempotency support for batch payouts
ALTER TABLE batches ADD COLUMN idempotency_key TEXT;
CREATE INDEX IF NOT EXISTS idx_batches_idemp ON batches(user_id, idempotency_key);

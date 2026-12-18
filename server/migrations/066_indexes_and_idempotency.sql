-- 066: make batch idempotency actually enforceable, and add the three indexes the sweeps and
-- provider lookups were doing table scans without.

-- Batch intake relied on a NON-unique index for idempotency, so two concurrent requests carrying the
-- same key could both be accepted. A unique index is the only thing that actually enforces it.
-- Legacy rows are cleared down to one key per sender first, otherwise the unique index cannot be
-- built and this migration would roll back and stop the app from starting.
UPDATE batches
   SET idempotency_key = NULL
 WHERE idempotency_key IS NOT NULL
   AND rowid NOT IN (
     SELECT MIN(rowid) FROM batches WHERE idempotency_key IS NOT NULL GROUP BY user_id, idempotency_key
   );

DROP INDEX IF EXISTS idx_batches_idemp;
CREATE UNIQUE INDEX IF NOT EXISTS idx_batches_idemp_unique
  ON batches(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- The claim sweep scans by status across every sender, which the recipient and sender indexes do not
-- serve. Without this it walks the whole claims table every ten minutes.
CREATE INDEX IF NOT EXISTS idx_claims_status ON claims(status, expiry);

-- Provider references are looked up by value when a webhook or a reconcile pass wants one item.
CREATE INDEX IF NOT EXISTS idx_payout_items_ref ON payout_run_items(provider_ref);
CREATE INDEX IF NOT EXISTS idx_naira_orders_ref ON naira_orders(provider_ref);

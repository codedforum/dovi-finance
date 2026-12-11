-- 059_naira_hardening.sql: idempotency, NIBSS session uniqueness, and TSQ backoff tracking
ALTER TABLE naira_orders ADD COLUMN idempotency_key TEXT;
ALTER TABLE naira_orders ADD COLUMN nibss_session_id TEXT;
ALTER TABLE naira_orders ADD COLUMN poll_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE naira_orders ADD COLUMN next_poll_at INTEGER;

CREATE UNIQUE INDEX IF NOT EXISTS idx_naira_orders_idem
  ON naira_orders(user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_naira_orders_nibss
  ON naira_orders(nibss_session_id)
  WHERE nibss_session_id IS NOT NULL;

ALTER TABLE payout_run_items ADD COLUMN nibss_session_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_payout_items_nibss
  ON payout_run_items(nibss_session_id)
  WHERE nibss_session_id IS NOT NULL;

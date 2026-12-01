-- 044_consumed_transfers.sql: prevent one onchain transfer hash from confirming multiple records
CREATE TABLE IF NOT EXISTS consumed_transfers (
  tx_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  ref TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_consumed_transfers_kind_ref ON consumed_transfers(kind, ref);

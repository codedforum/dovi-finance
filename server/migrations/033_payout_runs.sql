-- 033_payout_runs.sql: bank batch payouts for payroll and supplier runs
CREATE TABLE IF NOT EXISTS payout_runs (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  rail TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  total_ngn_kobo TEXT NOT NULL,
  total_usdc_micro TEXT NOT NULL,
  rate_milli TEXT NOT NULL,
  fee_bps INTEGER NOT NULL,
  deposit_address TEXT NOT NULL,
  tx_hash TEXT,
  item_count INTEGER NOT NULL,
  idempotency_key TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payout_runs_idem ON payout_runs(user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payout_runs_user ON payout_runs(user_id, created_at);

CREATE TABLE IF NOT EXISTS payout_run_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL REFERENCES payout_runs(id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  bank_code TEXT NOT NULL,
  bank_name TEXT NOT NULL,
  account_number TEXT NOT NULL,
  account_name TEXT NOT NULL,
  amount_ngn_kobo TEXT NOT NULL,
  usdc_micro TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  provider_ref TEXT,
  detail TEXT,
  paid_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (run_id, position)
);

CREATE INDEX IF NOT EXISTS idx_payout_items_run ON payout_run_items(run_id, status);

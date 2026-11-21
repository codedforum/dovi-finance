CREATE TABLE IF NOT EXISTS treasury_sweeps (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL UNIQUE,
  source_currency TEXT NOT NULL DEFAULT 'NGN',
  threshold_amount_kobo INTEGER NOT NULL,
  destination_asset TEXT NOT NULL DEFAULT 'USDC',
  target_chain TEXT NOT NULL DEFAULT 'Base',
  destination_address TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  total_swept_kobo INTEGER NOT NULL DEFAULT 0,
  total_usdc_micro INTEGER NOT NULL DEFAULT 0,
  last_swept_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_treasury_sweeps_user ON treasury_sweeps(user_id);

CREATE TABLE IF NOT EXISTS treasury_sweep_history (
  id TEXT PRIMARY KEY,
  sweep_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  amount_kobo INTEGER NOT NULL,
  usdc_micro INTEGER NOT NULL,
  rate_milli INTEGER NOT NULL,
  tx_hash TEXT,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (sweep_id) REFERENCES treasury_sweeps(id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_treasury_history_user ON treasury_sweep_history(user_id, created_at);

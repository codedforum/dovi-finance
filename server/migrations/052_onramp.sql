CREATE TABLE IF NOT EXISTS onramp_orders (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  amount_kobo TEXT NOT NULL,
  rate TEXT NOT NULL,
  usdc_minor TEXT,
  bank_name TEXT NOT NULL DEFAULT '',
  bank_code TEXT NOT NULL DEFAULT '',
  account_number TEXT NOT NULL DEFAULT '',
  account_name TEXT NOT NULL DEFAULT '',
  expires_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('awaiting_deposit','processing','completed','failed','expired')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_onramp_user ON onramp_orders(user_id, created_at DESC);

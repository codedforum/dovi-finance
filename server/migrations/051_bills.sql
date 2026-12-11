CREATE TABLE IF NOT EXISTS bill_orders (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  service_id TEXT NOT NULL,
  variation_code TEXT NOT NULL DEFAULT '',
  billers_code TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  amount_ngn TEXT NOT NULL,
  usdc_micro TEXT NOT NULL,
  fee_micro TEXT NOT NULL,
  rate TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('draft','paid','paid_pending_delivery','delivered','cancelled')),
  tx_hash TEXT,
  response TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_bill_orders_user ON bill_orders(user_id, created_at DESC);

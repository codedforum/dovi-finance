-- Bills can be reversed after delivery (a wrong meter number, a dead line), so the status set has to
-- carry it. SQLite cannot widen a CHECK in place, so the table is rebuilt with the same columns plus
-- the coverage the callback and the refund need.
CREATE TABLE bill_orders_new (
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
  status TEXT NOT NULL CHECK (status IN ('draft','paid','paid_pending_delivery','delivered','cancelled','reversed')),
  tx_hash TEXT,
  response TEXT,
  webhook_at INTEGER,
  refund_state TEXT CHECK (refund_state IS NULL OR refund_state IN ('queued','sending','sent','failed')),
  refund_tx TEXT,
  refund_attempts INTEGER NOT NULL DEFAULT 0,
  refund_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);

INSERT INTO bill_orders_new
  (id, user_id, service_id, variation_code, billers_code, phone, amount_ngn, usdc_micro, fee_micro,
   rate, status, tx_hash, response, created_at, updated_at)
SELECT id, user_id, service_id, variation_code, billers_code, phone, amount_ngn, usdc_micro,
   fee_micro, rate, status, tx_hash, response, created_at, updated_at
FROM bill_orders;

DROP TABLE bill_orders;
ALTER TABLE bill_orders_new RENAME TO bill_orders;
CREATE INDEX IF NOT EXISTS idx_bill_orders_user ON bill_orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_bill_orders_refund ON bill_orders(refund_state);

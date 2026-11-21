-- 029_invoices.sql: Business invoices and dynamic payment links
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_number TEXT NOT NULL UNIQUE,
  code TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  customer_name TEXT NOT NULL,
  customer_email TEXT,
  title TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  amount_micro TEXT NOT NULL,
  amount_kobo TEXT,
  fx_rate_milli TEXT,
  line_items_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'issued',
  payment_method TEXT NOT NULL DEFAULT 'any',
  dynamic_account_id TEXT,
  paid_at INTEGER,
  payment_ref TEXT,
  due_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invoices_user ON invoices(user_id, status);
CREATE INDEX IF NOT EXISTS idx_invoices_code ON invoices(code);

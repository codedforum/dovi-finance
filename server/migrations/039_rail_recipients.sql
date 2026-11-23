-- 039_rail_recipients.sql: counterparty and payment detail ids, so a bank account is registered once
CREATE TABLE IF NOT EXISTS rail_recipients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rail TEXT NOT NULL,
  bank_code TEXT NOT NULL,
  account_number TEXT NOT NULL,
  account_holder_name TEXT NOT NULL,
  bank_name TEXT,
  counterparty_id TEXT NOT NULL,
  payment_detail_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE (rail, bank_code, account_number)
);

CREATE INDEX IF NOT EXISTS idx_rail_recipients_account ON rail_recipients(rail, account_number);

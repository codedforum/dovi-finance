CREATE TABLE IF NOT EXISTS stock_fills (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  symbol TEXT NOT NULL,
  token_address TEXT NOT NULL,
  qty TEXT NOT NULL,
  decimals INTEGER NOT NULL,
  price_usd TEXT,
  usd_micro TEXT,
  buy_tx TEXT NOT NULL UNIQUE,
  block TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_stock_fills_user ON stock_fills(user_id, symbol);

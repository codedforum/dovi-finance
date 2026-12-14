CREATE TABLE IF NOT EXISTS stock_price_samples (
  symbol TEXT NOT NULL,
  ts INTEGER NOT NULL,
  price_usd REAL NOT NULL,
  source TEXT NOT NULL DEFAULT 'pool',
  PRIMARY KEY (symbol, ts)
);
CREATE INDEX IF NOT EXISTS idx_stock_price_samples_sym_ts ON stock_price_samples(symbol, ts DESC);

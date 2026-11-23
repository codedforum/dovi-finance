-- 037_rate_quotes.sql: locked exchange rates a partner can act on for a short window
CREATE TABLE IF NOT EXISTS rate_quotes (
  id TEXT PRIMARY KEY,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  pair TEXT NOT NULL DEFAULT 'USD/NGN',
  side TEXT NOT NULL,
  rate_milli TEXT NOT NULL,
  fee_bps INTEGER NOT NULL,
  amount_kobo TEXT,
  amount_micro TEXT,
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  used_ref TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rate_quotes_user ON rate_quotes(user_id, expires_at);

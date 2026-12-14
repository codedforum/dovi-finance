-- Positions worth a health alert. A row is written when a borrow receipt is recorded, and
-- the watch job removes it once the position is closed. Additive only.

CREATE TABLE IF NOT EXISTS borrow_watch (
  user_id INTEGER NOT NULL REFERENCES users(id),
  market_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_health TEXT,
  last_alert_at INTEGER,
  PRIMARY KEY (user_id, market_id)
);

CREATE INDEX IF NOT EXISTS idx_borrow_watch_market ON borrow_watch(market_id);

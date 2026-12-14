-- In-flight direct sends. Preparing a send writes a row here BEFORE the daily cap is measured, so
-- two prepares that race in the same tick each see the other and cannot both pass the same cap.
-- Rows carry the same 30 minute life that claim drafts use, and settle deletes the row.
CREATE TABLE IF NOT EXISTS send_intents (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  to_address TEXT NOT NULL,
  amount_micro TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_send_intents_user ON send_intents(user_id, created_at);

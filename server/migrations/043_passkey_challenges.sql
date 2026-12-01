-- 043_passkey_challenges.sql: single-use WebAuthn challenges shared across processes
CREATE TABLE IF NOT EXISTS passkey_challenges (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  user_id INTEGER,
  challenge TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_passkey_challenges_expires ON passkey_challenges(expires_at);

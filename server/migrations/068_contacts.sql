-- 068: a contact book, so a person you pay often is a name instead of something to retype.

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL,
  -- the same (kind, provider_id) pair identities use: x:12345, email:you@example.com
  kind TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(user_id, kind, provider_id)
);

CREATE INDEX IF NOT EXISTS idx_contacts_user ON contacts(user_id, created_at DESC);

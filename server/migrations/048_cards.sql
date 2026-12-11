-- Cards: which card belongs to which user.
-- Nuvion issues cards against one treasury account, so ownership has to live here or any user
-- could reveal any card. The number and CVV are never stored, they are read from the rail when asked.
CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  type TEXT NOT NULL,
  status TEXT NOT NULL,
  currency TEXT NOT NULL DEFAULT 'USD',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS cards_user ON cards (user_id, created_at DESC);

-- NEAR Intents (1Click) quotes for multi-chain deposits and withdrawals.
CREATE TABLE intents_quotes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('deposit','withdraw')),
  chain TEXT NOT NULL,
  origin_asset TEXT NOT NULL,
  destination_asset TEXT NOT NULL,
  amount_in TEXT NOT NULL,
  expected_out TEXT,
  deposit_address TEXT NOT NULL,
  deposit_memo TEXT,
  refund_to TEXT NOT NULL,
  recipient TEXT,
  status TEXT NOT NULL CHECK (status IN ('quoted','pending','processing','success','incomplete','refunded','failed','expired')),
  status_at INTEGER NOT NULL,
  deadline TEXT,
  tx_hash TEXT,
  quote_json TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX intents_deposit_addr ON intents_quotes(deposit_address);
CREATE INDEX intents_user ON intents_quotes(user_id, created_at DESC);
CREATE INDEX intents_open ON intents_quotes(status, updated_at);

CREATE TABLE intents_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  quote_id TEXT NOT NULL,
  status TEXT NOT NULL,
  payload TEXT,
  at INTEGER NOT NULL
);
CREATE UNIQUE INDEX intents_event_once ON intents_events(quote_id, status);

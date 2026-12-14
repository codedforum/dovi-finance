-- Pot claims: a pot balance backed by a claim on DoviClaimV5.
-- Additive only. Existing pots keep working with claim_id NULL.

ALTER TABLE ledger_pots ADD COLUMN claim_id TEXT;
ALTER TABLE ledger_pots ADD COLUMN token TEXT NOT NULL DEFAULT 'USDC';

CREATE TABLE IF NOT EXISTS pot_events (
  id TEXT PRIMARY KEY,
  pot_id TEXT NOT NULL REFERENCES ledger_pots(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('fund','withdraw','refund')),
  claim_id TEXT,
  tx_hash TEXT,
  amount_micro TEXT NOT NULL,
  token TEXT NOT NULL DEFAULT 'USDC',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pot_events_pot ON pot_events(pot_id, created_at);
CREATE INDEX IF NOT EXISTS idx_pots_claim ON ledger_pots(claim_id);

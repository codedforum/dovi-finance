-- Link a claim to the pot it backs. Additive only.

ALTER TABLE claims ADD COLUMN pot_id TEXT;

CREATE INDEX IF NOT EXISTS idx_claims_pot ON claims(pot_id);

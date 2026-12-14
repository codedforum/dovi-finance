-- Morpho markets DOVI has seen, so a borrow still works when the public Morpho API is gone.
-- Additive only. Rows are written by the market read, never from a request body.

CREATE TABLE IF NOT EXISTS morpho_markets (
  id TEXT PRIMARY KEY,
  collateral TEXT NOT NULL,
  loan TEXT NOT NULL,
  oracle TEXT NOT NULL,
  irm TEXT NOT NULL,
  lltv TEXT NOT NULL,
  seen_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_morpho_markets_collateral ON morpho_markets(collateral);

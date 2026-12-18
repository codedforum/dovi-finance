-- 069: the dollar value of a stock gift at the time it is drafted.
--
-- The daily spending limit counts USD, not share units. Store the value the
-- gift was priced at so a funded gift counts against the same per-user daily
-- cap as a USD payment. Existing rows default to 0 and are unaffected.
ALTER TABLE token_claims ADD COLUMN gift_usd_micro INTEGER NOT NULL DEFAULT 0;

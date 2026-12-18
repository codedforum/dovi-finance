-- 067: mark a token claim as a gift, and index the two things the gift screens ask for.
--
-- A gift is the existing token escrow with a different intent: the stock moves to a handle, the
-- recipient claims it with one login, and the sender can take it back after the expiry. Nothing
-- about the on-chain rail changes, so this is a marker plus the indexes the queries need.

ALTER TABLE token_claims ADD COLUMN is_gift INTEGER NOT NULL DEFAULT 0;

-- The expired gifts view and the sweep both scan by status and expiry.
CREATE INDEX IF NOT EXISTS idx_token_claims_status_expiry ON token_claims(status, expiry);

-- "Gifts I sent" and "gifts sent to me" read by person, newest first.
CREATE INDEX IF NOT EXISTS idx_token_claims_gift_sender ON token_claims(sender_user_id, is_gift, created_at);

-- Whether the bank confirmed the account name, kept per row so an unverified name is visible on the
-- run instead of only in the log of the request that created it.
ALTER TABLE payout_run_items ADD COLUMN name_resolved INTEGER NOT NULL DEFAULT 0;

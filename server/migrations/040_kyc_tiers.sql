-- 040_kyc_tiers.sql: per-user KYC tier status for tiered fiat payout policies
ALTER TABLE users ADD COLUMN kyc_tier INTEGER NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN kyc_verified_at INTEGER;
ALTER TABLE users ADD COLUMN kyc_provider TEXT;
ALTER TABLE users ADD COLUMN kyc_ref TEXT;

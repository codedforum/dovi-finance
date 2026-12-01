-- 042_api_key_expiry.sql: when a developer key stops working. NULL means created_at plus 365 days.
ALTER TABLE api_keys ADD COLUMN expires_at INTEGER;

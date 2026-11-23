-- 036_treasury_auto.sql: automated sweeps, the devaluation shield and invoice settlement links
ALTER TABLE treasury_sweeps ADD COLUMN auto_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE treasury_sweeps ADD COLUMN shield_enabled INTEGER NOT NULL DEFAULT 1;
ALTER TABLE treasury_sweeps ADD COLUMN shield_pct INTEGER NOT NULL DEFAULT 3;
ALTER TABLE treasury_sweeps ADD COLUMN last_rate_milli INTEGER;

ALTER TABLE naira_orders ADD COLUMN invoice_code TEXT;

CREATE INDEX IF NOT EXISTS idx_naira_invoice ON naira_orders(invoice_code);

ALTER TABLE invoices ADD COLUMN naira_order_id TEXT;
ALTER TABLE invoices ADD COLUMN settled_via TEXT;

-- a movement is a buy or a sell, so holdings can be reduced by the same verified path they grow by
ALTER TABLE stock_fills ADD COLUMN direction TEXT NOT NULL DEFAULT 'buy';
CREATE INDEX IF NOT EXISTS idx_stock_fills_dir ON stock_fills(user_id, symbol, direction);

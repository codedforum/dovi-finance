ALTER TABLE chain_events ADD COLUMN scope TEXT;
CREATE INDEX IF NOT EXISTS idx_chain_events_scope_kind ON chain_events(scope, kind);

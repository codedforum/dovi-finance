-- 038_rail_events.sql: what the payout rail told us, kept for reconciliation
CREATE TABLE IF NOT EXISTS rail_events (
  event_id TEXT PRIMARY KEY,
  rail TEXT NOT NULL,
  event_type TEXT NOT NULL,
  reference TEXT,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'received',
  detail TEXT,
  received_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rail_events_ref ON rail_events(reference);
CREATE INDEX IF NOT EXISTS idx_rail_events_rail ON rail_events(rail, received_at);

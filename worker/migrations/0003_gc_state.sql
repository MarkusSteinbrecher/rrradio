-- Small keyed state the stats endpoints keep between requests. First
-- use: the index of GoatCounter path ids the Worker reads
-- (src/event-paths.ts), stored as one JSON value.
CREATE TABLE IF NOT EXISTS gc_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Small keyed state for the stats endpoints. Added for an index of
-- GoatCounter path ids that was reverted the same day (the path list
-- cannot be paged by id: GoatCounter orders it by name). The table is
-- applied in production and unused; the file stays so the migration
-- history matches.
CREATE TABLE IF NOT EXISTS gc_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

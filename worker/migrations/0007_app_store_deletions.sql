-- App deletions per day, from Apple's analytics report "App Store
-- Installations and Deletions" (src/appstore-deletions.ts). Counts only,
-- and only from devices whose owners share analytics with developers.
-- (0006 is the station contact table, on its own branch.)
CREATE TABLE IF NOT EXISTS app_store_deletions (
  day TEXT PRIMARY KEY,                 -- YYYY-MM-DD the app was deleted
  deletions INTEGER NOT NULL,
  processing_date TEXT NOT NULL         -- the report instance the count is from
);

-- Report instances already read, so a run fetches only new ones.
CREATE TABLE IF NOT EXISTS app_store_report_instances (
  id TEXT PRIMARY KEY,
  processing_date TEXT NOT NULL,
  fetched_at TEXT NOT NULL
);

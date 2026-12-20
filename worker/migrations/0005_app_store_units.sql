-- App Store units per day, country and kind (first download, redownload,
-- update), from the same daily Sales and Trends report as 0004. Counts
-- only: Apple's report has no per-person rows.
CREATE TABLE IF NOT EXISTS app_store_units (
  day TEXT NOT NULL,
  country TEXT NOT NULL,
  kind TEXT NOT NULL,
  units INTEGER NOT NULL,
  PRIMARY KEY (day, country, kind)
);

-- 1 once a day's rows are in app_store_units. Days stored before this
-- migration stay 0, so the scheduled run fetches them again.
ALTER TABLE app_store_downloads ADD COLUMN detail INTEGER NOT NULL DEFAULT 0;

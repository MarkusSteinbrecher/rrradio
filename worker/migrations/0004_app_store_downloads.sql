-- iOS app first downloads per day, read from Apple's daily Sales and
-- Trends report by the scheduled run (src/appstore.ts). The stats sheet
-- shows the sum. No per-person data: Apple's report is already a count.
CREATE TABLE IF NOT EXISTS app_store_downloads (
  day TEXT PRIMARY KEY,
  units INTEGER NOT NULL,
  fetched_at TEXT NOT NULL
);

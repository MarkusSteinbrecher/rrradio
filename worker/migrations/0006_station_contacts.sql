-- Messages from station staff ("Is this your station?" on a station page).
--
-- One row per message. Unlike a broken-station report the sender may
-- leave a contact address so the maintainer can answer; it is optional
-- and stays in this table (never sent to analytics, never put in a
-- GitHub issue). Rows are read by the maintainer through the admin
-- endpoint and deleted on the retention schedule in src/contact.ts.
CREATE TABLE station_contacts (
  id           TEXT PRIMARY KEY,                  -- crypto-random
  station_id   TEXT NOT NULL,
  station_name TEXT NOT NULL,
  message      TEXT NOT NULL DEFAULT '',
  contact      TEXT NOT NULL DEFAULT '',          -- optional reply address
  logo_url     TEXT NOT NULL DEFAULT '',
  titles_url   TEXT NOT NULL DEFAULT '',          -- now-playing source
  program_url  TEXT NOT NULL DEFAULT '',          -- schedule source
  status       TEXT NOT NULL DEFAULT 'new',       -- new | handled
  created_at   TEXT NOT NULL,                     -- ISO 8601 UTC
  handled_at   TEXT
);

CREATE INDEX idx_station_contacts_status ON station_contacts (status);
CREATE INDEX idx_station_contacts_station ON station_contacts (station_id);

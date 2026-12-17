PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  user_id          TEXT PRIMARY KEY,               -- NIM / NIP
  name             TEXT NOT NULL,
  password_hash    TEXT NOT NULL,                  -- scrypt$N$salt$hash
  role             TEXT NOT NULL CHECK (role IN ('STUDENT','LECTURER','STAFF','MANAGER','ADMIN')),
  status           TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','INACTIVE')),
  failed_attempts  INTEGER NOT NULL DEFAULT 0,
  locked_until     TEXT,                           -- ISO UTC or NULL
  created_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS facilities (
  facility_id  TEXT PRIMARY KEY,                   -- BSK, FTS, VLY, BDM
  name         TEXT NOT NULL UNIQUE,
  status       TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','MAINTENANCE')),
  sort_order   INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS operating_schedule (
  id          INTEGER PRIMARY KEY CHECK (id = 1),  -- singleton row
  open_hour   INTEGER NOT NULL DEFAULT 6  CHECK (open_hour  BETWEEN 0 AND 23),
  close_hour  INTEGER NOT NULL DEFAULT 19 CHECK (close_hour BETWEEN 1 AND 24),
  CHECK (close_hour > open_hour)
);
INSERT OR IGNORE INTO operating_schedule (id, open_hour, close_hour) VALUES (1, 6, 19);

CREATE TABLE IF NOT EXISTS schedule_blocks (
  block_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  facility_id  TEXT REFERENCES facilities(facility_id),  -- NULL = all facilities
  block_date   TEXT NOT NULL,                             -- YYYY-MM-DD
  start_hour   INTEGER,                                   -- NULL = whole day
  reason       TEXT NOT NULL,
  created_by   TEXT NOT NULL REFERENCES users(user_id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS ix_blocks_date ON schedule_blocks (block_date);

CREATE TABLE IF NOT EXISTS bookings (
  booking_id    TEXT PRIMARY KEY,                  -- BK-YYMMDD-XXXX
  user_id       TEXT NOT NULL REFERENCES users(user_id),
  facility_id   TEXT NOT NULL REFERENCES facilities(facility_id),
  booking_date  TEXT NOT NULL,                     -- YYYY-MM-DD (WIB)
  start_hour    INTEGER NOT NULL CHECK (start_hour BETWEEN 0 AND 23),
  status        TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('CONFIRMED','CANCELLED')),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by    TEXT NOT NULL REFERENCES users(user_id),
  cancelled_at  TEXT,
  cancelled_by  TEXT REFERENCES users(user_id),
  cancel_reason TEXT
);

-- Rule 3: one CONFIRMED booking per facility/date/slot
CREATE UNIQUE INDEX IF NOT EXISTS ux_facility_slot
  ON bookings (facility_id, booking_date, start_hour) WHERE status = 'CONFIRMED';

-- Rule 5: one CONFIRMED booking per user/date/slot
CREATE UNIQUE INDEX IF NOT EXISTS ux_user_slot
  ON bookings (user_id, booking_date, start_hour) WHERE status = 'CONFIRMED';

CREATE INDEX IF NOT EXISTS ix_bookings_date ON bookings (booking_date);
CREATE INDEX IF NOT EXISTS ix_bookings_user ON bookings (user_id, booking_date);

CREATE TABLE IF NOT EXISTS report_log (
  report_id     TEXT PRIMARY KEY,                  -- RP-YYMMDDHHMMSS-XXX
  report_type   TEXT NOT NULL CHECK (report_type IN ('DAILY','MONTHLY')),
  period        TEXT NOT NULL,                     -- YYYY-MM-DD or YYYY-MM
  generated_by  TEXT NOT NULL REFERENCES users(user_id),
  generated_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,                    -- 32 random bytes, hex
  user_id     TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
  csrf        TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  flash       TEXT                                 -- one-shot message (JSON)
);

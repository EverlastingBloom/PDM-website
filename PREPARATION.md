# BINUS @Malang Sports Facility Booking System: Pre-Execution Preparation

> **Update (2026-12-17): stack changed.** The system now runs as a static site on GitHub Pages with Supabase
> (Postgres) as the database; every rule below is enforced in `docs/supabase/schema.sql` instead of an Express
> server. Sections 3, 4, 10, 12 and 15 describe the original Express plan and are kept for reference. The rules,
> data model, time handling, reports and UI specification still apply. See README.md for what changed.

Source of truth: `BINUS_Sports_Facility_Booking_System_part_4.docx` (IPO chart, pseudocode, FR-01..FR-17, NFR-01..NFR-13, use case / class / activity diagrams) + the 9 business rules.
Target repo: `https://github.com/EverlastingBloom/PDM-website.git` (currently empty, branch `main` to be created).

---

## 1. Scope

| In scope | Out of scope |
|---|---|
| Login (3-attempt limit), role-based access | Self-registration (accounts are created by admin, rule 4) |
| Availability grid per date (4 courts × 13 slots) | Payments |
| Book / cancel / booking history | Email / push notifications |
| Admin: facilities, operating schedule + blocked slots, booking records, users | SSO with BINUS accounts |
| Daily + monthly reports (HTML, print, CSV) | Mobile native app (responsive web only, NFR-12) |

---

## 2. Environment and Toolchain

Checked on the dev machine (2026-12-17):

| Tool | Installed | Required | Note |
|---|---|---|---|
| Node.js | 18.16.0 | ≥ 18.x | Node 18 is EOL. Recommended: upgrade to Node 20 LTS or 22 LTS before execution. Stack below still runs on 18. |
| npm | 9.5.1 | ≥ 9 | ok |
| git | 2.55.0 | any | ok |
| gh CLI | not installed | optional | Push over HTTPS with git credentials instead |
| Python | 3.14.3 | not used | only used to extract the docx |

---

## 3. Stack Decision

| Layer | Choice | Reason |
|---|---|---|
| Runtime | Node.js | Already installed |
| HTTP | Express 4.22.x (4.21 has open security advisories) | Minimal, mature, server-side rule enforcement (NFR-01) |
| Views | EJS 3.x, server-rendered | No build step, no SPA framework, works without JS |
| DB | SQLite via `better-sqlite3` 11.x | Single file, synchronous transactions, partial unique indexes enforce rules 3 and 5 at DB level (NFR-03). v11 has Node 18 prebuilds. |
| Password hash | Node `crypto.scrypt` (built-in) | No native dep, salted, NFR-02 |
| Sessions | Own `sessions` table + `HttpOnly; SameSite=Lax` cookie | No extra dependency, survives restart |
| CSRF | Per-session token, hidden `_csrf` field on every POST form | Forms mutate state |
| CSS | One hand-written stylesheet, no framework | Minimal UI requirement (section 10) |
| Client JS | Vanilla, < 150 lines, progressive enhancement only | Availability auto-refresh + confirm dialogs |
| Tests | `node:test` + `node:assert` (built-in) | No test framework dependency |

Runtime dependencies (total 3): `express`, `ejs`, `better-sqlite3`.
Dev dependencies: none required. (`--watch` flag of Node used for dev reload.)

Rejected:
- Next.js / Nuxt: Next 14+ needs Node ≥ 18.17, adds a build pipeline the project does not need.
- Static site on GitHub Pages: cannot enforce rules server-side, cannot hold shared state. Disqualified by NFR-01, NFR-03.
- Tailwind / Bootstrap / component kits: produce generic look, conflicts with the UI requirement.

---

## 4. Directory Layout

```
PDM-website/
├─ package.json
├─ .gitignore                 # node_modules/, data/*.db*, .env
├─ .env.example               # PORT, SESSION_SECRET, TZ_OFFSET, NODE_ENV
├─ README.md                  # setup, run, test, seed accounts
├─ PREPARATION.md             # this file
├─ docs/
│  ├─ usecase.png  class.png  activity.png   # copied from docx
├─ data/                      # SQLite file lives here (gitignored)
├─ src/
│  ├─ server.js               # app bootstrap, middleware order
│  ├─ config.js               # constants (section 6)
│  ├─ db/
│  │  ├─ schema.sql
│  │  ├─ index.js             # open DB, PRAGMAs, run schema
│  │  └─ seed.js              # facilities, schedule, test users, sample bookings
│  ├─ lib/
│  │  ├─ time.js              # WIB clock, slot math (NFR-13)
│  │  ├─ password.js          # scrypt hash/verify
│  │  ├─ session.js           # create/read/destroy session, CSRF
│  │  └─ ids.js               # booking ID generator
│  ├─ services/               # all business rules live here, never in routes/views
│  │  ├─ auth.service.js      # UserLogin module
│  │  ├─ availability.service.js  # IsSlotAvailable, CheckAvailability
│  │  ├─ booking.service.js   # BookFacility, CancelBooking
│  │  ├─ facility.service.js
│  │  ├─ schedule.service.js
│  │  └─ report.service.js    # GenerateDailyReport, monthly
│  ├─ middleware/
│  │  ├─ requireAuth.js
│  │  ├─ requireRole.js
│  │  └─ csrf.js
│  ├─ routes/
│  │  ├─ auth.routes.js
│  │  ├─ user.routes.js
│  │  ├─ admin.routes.js
│  │  └─ api.routes.js        # JSON availability for auto-refresh
│  └─ views/
│     ├─ layout.ejs  partials/
│     ├─ login.ejs
│     ├─ availability.ejs  book.ejs  bookings.ejs  booking-detail.ejs
│     └─ admin/ facilities.ejs  schedule.ejs  bookings.ejs  users.ejs
│        reports-daily.ejs  reports-monthly.ejs
├─ public/
│  ├─ css/app.css
│  └─ js/app.js
└─ test/
   ├─ time.test.js
   ├─ booking.test.js
   ├─ cancel.test.js
   ├─ auth.test.js
   ├─ report.test.js
   └─ concurrency.test.js     # NFR-03
```

---

## 5. Roles and Access Matrix

Docx inconsistency: pseudocode data store lists `STUDENT / LECTURER / STAFF / ADMIN`; class + use case diagrams also have **Facility Manager** (Log In + Generate Reports). Decision: add role `MANAGER`.

| Function (use case) | STUDENT / LECTURER / STAFF | MANAGER | ADMIN |
|---|---|---|---|
| Log In | ✔ | ✔ | ✔ |
| View Facility Schedule / Check Availability | ✔ | ✔ | ✔ |
| Book Sports Facility | ✔ | ✘ | ✔ (on behalf of a user) |
| View Booking History (own) | ✔ | ✘ | ✔ (all) |
| Cancel Booking | own only | ✘ | any |
| Manage Sports Facilities | ✘ | ✘ | ✔ |
| Manage Operating Schedule | ✘ | ✘ | ✔ |
| Manage Booking Records | ✘ | ✘ | ✔ |
| Manage Users | ✘ | ✘ | ✔ |
| Generate Reports | ✘ | ✔ | ✔ |

Enforced by `requireRole([...])` on every route **and** re-checked inside services (NFR-01: "enforced by the system, not only hidden in the screens"). Hidden UI links are cosmetic only.

---

## 6. Constants (`src/config.js`)

From pseudocode section "CONSTANTS". Hours are DB-configurable (FR-14); these are defaults.

| Name | Value | Source |
|---|---|---|
| `DEFAULT_OPEN_HOUR` | 6 | Rule 1 |
| `DEFAULT_CLOSE_HOUR` | 19 | Rule 1 |
| `SLOT_MINUTES` | 60 | Rule 2 |
| `LAST_SLOT_HOUR` | `close - 1` = 18 | pseudocode |
| `TOTAL_SLOTS` | `close - open` = 13 | pseudocode (derived, not hardcoded) |
| `MAX_LOGIN_ATTEMPTS` | 3 | pseudocode |
| `LOCKOUT_MINUTES` | 15 | web adaptation of "access denied" |
| `TZ_OFFSET_MINUTES` | +420 (WIB, UTC+7) | Malang local time, NFR-13 |
| `BOOKING_HORIZON_DAYS` | 30 | assumption: max days ahead a user can book |
| `SESSION_TTL_HOURS` | 8 | assumption |

---

## 7. Data Model

### 7.1 Mapping docx → tables

| Docx class / store | Table | Notes |
|---|---|---|
| User, RegisteredUser, Student, Lecturer, Staff, SportsFacilityAdministrator, FacilityManager | `users` | Single table, `role` column (single-table inheritance) |
| SportsFacility / FACILITIES | `facilities` | |
| Booking / BOOKINGS | `bookings` | `startTime/endTime` stored as `start_hour` int; end = start+1 |
| OperatingSchedule | `operating_schedule` (1 row) + `schedule_blocks` | blocks = closures / blocked slots (FR-14) |
| Report | `report_log` | Reports computed on demand; log row records who/when (reportID, generatedAt) |
| (session) | `sessions` | |

### 7.2 Schema (`src/db/schema.sql`)

```sql
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  user_id          TEXT PRIMARY KEY,               -- NIM / NIP, e.g. 2702xxxxxx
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

CREATE TABLE IF NOT EXISTS schedule_blocks (
  block_id     INTEGER PRIMARY KEY AUTOINCREMENT,
  facility_id  TEXT REFERENCES facilities(facility_id),  -- NULL = all facilities
  block_date   TEXT NOT NULL,                             -- YYYY-MM-DD
  start_hour   INTEGER,                                   -- NULL = whole day
  reason       TEXT NOT NULL,
  created_by   TEXT NOT NULL REFERENCES users(user_id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS bookings (
  booking_id    TEXT PRIMARY KEY,                  -- BK-YYMMDD-XXXX
  user_id       TEXT NOT NULL REFERENCES users(user_id),
  facility_id   TEXT NOT NULL REFERENCES facilities(facility_id),
  booking_date  TEXT NOT NULL,                     -- YYYY-MM-DD (WIB)
  start_hour    INTEGER NOT NULL CHECK (start_hour BETWEEN 0 AND 23),
  status        TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('CONFIRMED','CANCELLED')),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  created_by    TEXT NOT NULL REFERENCES users(user_id),   -- self or admin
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
  user_id     TEXT NOT NULL REFERENCES users(user_id),
  csrf        TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  flash       TEXT                                 -- one-shot message (JSON)
);
```

Key point: rules 3 and 5 are guaranteed by the two **partial unique indexes**, not just by application checks. Cancelled rows are excluded from the index, so a cancelled slot is bookable again (rule 7) while the record stays for reports (soft delete, as in pseudocode §4).

### 7.3 Seed data (`npm run seed`)

| Table | Rows |
|---|---|
| facilities | `BSK` Basketball Court, `FTS` Futsal Court, `VLY` Volleyball Court, `BDM` Badminton Court |
| operating_schedule | `(1, 6, 19)` |
| users | 1 ADMIN, 1 MANAGER, 2 STUDENT, 1 LECTURER, 1 STAFF, 1 INACTIVE student (test). Test passwords defined in `seed.js` only, listed in README as dev-only. |
| bookings | ~40 sample rows over the current month (mixed CONFIRMED/CANCELLED) so reports are non-empty |

---

## 8. Time Handling (NFR-13)

All rules depend on "now" in WIB, regardless of server timezone.

```
nowWIB()              = new Date(Date.now() + TZ_OFFSET_MINUTES*60000)  -- read with getUTC*()
todayWIB()            = 'YYYY-MM-DD' of nowWIB
slotStartsAt(d, h)    = Date.UTC(y, m-1, day, h) - TZ_OFFSET_MINUTES*60000   -- absolute instant
isSlotPassed(d, h)    = Date.now() >= slotStartsAt(d, h)
isCancellable(b)      = b.status = CONFIRMED AND Date.now() < slotStartsAt(b.date, b.hour)
```

- Pseudocode says `startTime <= CURRENT_TIME` → passed. Implemented as `now >= slotStart` (same meaning: a slot that has started cannot be booked or cancelled).
- `time.js` exports a `setClock(fn)` hook so tests can freeze time at 05:59, 06:00, 18:59, 19:00.

Boundary table (expected results):

| Now (WIB) | Book 06:00 today | Book 18:00 today | Cancel own 18:00 today |
|---|---|---|---|
| 05:59 | allowed | allowed | allowed |
| 06:00 | rejected: passed | allowed | allowed |
| 17:59 | rejected | allowed | allowed |
| 18:00 | rejected | rejected: passed | rejected: started |
| 18:59 | rejected | rejected | rejected |
| 19:00 | rejected | rejected | rejected |
| any | request 19:00 slot → rejected: outside hours | | |

---

## 9. Business Logic Specification

Every rejection returns a code + message (NFR-11). Codes are used by tests; messages are shown to users. Messages taken from the pseudocode where available.

### 9.1 Login (`auth.service.login(userId, password)`) — FR-01, pseudocode §1

Order of checks:

| # | Check | Result / message |
|---|---|---|
| 1 | empty fields | `EMPTY` "User ID and Password cannot be empty" |
| 2 | user not found | `INVALID` "Invalid User ID or Password" (same msg as #4, no user enumeration) |
| 3 | `locked_until > now` | `LOCKED` "Too many failed attempts. Try again in N minutes" |
| 4 | hash mismatch | `failed_attempts += 1`; if ≥ 3 set `locked_until = now + 15m`, reset counter. `INVALID` "Invalid User ID or Password. Attempts left: X" |
| 5 | `status = INACTIVE` | `INACTIVE` "Your account is inactive. Please contact the administrator" |
| 6 | ok | reset `failed_attempts`, create session, redirect: ADMIN → `/admin`, MANAGER → `/admin/reports/daily`, others → `/availability` |

Password verify uses `crypto.timingSafeEqual`.

### 9.2 Availability (`availability.service.grid(date)`) — FR-03, FR-04, FR-05, pseudocode §3

For a date, returns matrix `facilities × hours[open..close-1]`, each cell one of:

| State | Condition (first match wins) |
|---|---|
| `MAINTENANCE` | facility.status = MAINTENANCE |
| `CLOSED` | matching `schedule_blocks` row (facility or all, whole day or that hour) |
| `PASSED` | date = today AND now ≥ slot start |
| `BOOKED` | CONFIRMED booking exists (shows "yours" flag if user owns it) |
| `AVAILABLE` | otherwise |

Single SQL query for bookings of that date + one for blocks; matrix built in memory (13×4 = 52 cells). No stored "availability" column exists: availability is always derived from `bookings`, so FR-05 / rule 7 is automatic and cannot drift.

Date validation: valid `YYYY-MM-DD`, `today ≤ date ≤ today + BOOKING_HORIZON_DAYS` (users). Admin may view past dates.

Auto-refresh: `GET /api/availability?date=` returns the same matrix as JSON; `app.js` polls every 30 s while the tab is visible and re-renders cells (NFR-08 "visible to all users straight away").

### 9.3 Book (`booking.service.create(actor, {userId, facilityId, date, hour})`) — FR-06..FR-09, pseudocode §2

Run inside `db.transaction()` (better-sqlite3 → `BEGIN IMMEDIATE`, serialised writes).

| # | Check | Code / message |
|---|---|---|
| 1 | actor role allowed (registered user for self, ADMIN for anyone) | `FORBIDDEN` |
| 2 | target user exists, ACTIVE, role ∈ STUDENT/LECTURER/STAFF | `USER_INVALID` "Only registered students, lecturers and staff can hold a booking" (rule 4) |
| 3 | facility exists and ACTIVE | `FACILITY_UNAVAILABLE` "Facility not found or currently under maintenance" |
| 4 | date valid, not past, within horizon | `DATE_INVALID` "Booking date cannot be in the past" / "Bookings can be made up to 30 days ahead" |
| 5 | `open ≤ hour ≤ close-1`, integer | `OUTSIDE_HOURS` "Start time must be between 06:00 and 18:00" |
| 6 | slot not passed | `SLOT_PASSED` "This time slot has already passed" |
| 7 | slot not blocked | `SLOT_CLOSED` "This slot is closed: {reason}" |
| 8 | facility slot free (rule 3) | `SLOT_TAKEN` "Sorry, this facility is already booked at that time" |
| 9 | user has no other CONFIRMED booking at date+hour (rule 5) | `USER_CONFLICT` "You already have another booking at this time ({facility})" |
| 10 | INSERT | on `SQLITE_CONSTRAINT_UNIQUE` (race lost) map index name → `SLOT_TAKEN` / `USER_CONFLICT` |

Output (FR-09): redirect to `/bookings/:id` showing Booking ID, facility, date, `HH:00–HH+1:00`, status.

Booking ID: `BK-` + `YYMMDD` (booking date) + `-` + 4 chars Crockford base32 random; retry on PK collision.

### 9.4 Cancel (`booking.service.cancel(actor, bookingId, reason?)`) — FR-10..FR-12, pseudocode §4

Transaction:

| # | Check | Code / message |
|---|---|---|
| 1 | booking exists | `NOT_FOUND` "Booking ID not found" |
| 2 | owner or ADMIN | `FORBIDDEN` "You can only cancel your own bookings" |
| 3 | status ≠ CANCELLED | `ALREADY_CANCELLED` "This booking has already been cancelled" |
| 4 | now < slot start | `STARTED` "Cannot cancel: the scheduled playing time has already started" |
| 5 | UPDATE status=CANCELLED, cancelled_at, cancelled_by, cancel_reason | "Cancellation successful. The slot is now available to others" |

Confirmation (pseudocode `Y/N`) = a confirm page/`<dialog>` before the POST. Admin can cancel past-start bookings? **No**: rule 6 applies to everyone; admin edits of history are out of scope.

### 9.5 Admin: Facilities — FR-13

- List, add (`facility_id` 2–5 uppercase chars, unique name), rename, toggle `ACTIVE ↔ MAINTENANCE`.
- No hard delete (bookings reference facilities); MAINTENANCE is the "disable" path.
- Setting MAINTENANCE shows count of upcoming CONFIRMED bookings on that facility with a link to cancel them in bulk (reason required). Not auto-cancelled.

### 9.6 Admin: Operating Schedule — FR-14

- Edit `open_hour` / `close_hour` (default 06/19). Validation: `close > open`. Warn and list upcoming bookings that fall outside new hours; they are not auto-cancelled.
- Blocks: add/remove `schedule_blocks` (facility or all, date, whole day or hour, reason). Adding a block over existing CONFIRMED bookings → list them, require explicit "cancel these bookings" action.

### 9.7 Admin: Booking Records — FR-15

- Search: date range, facility, user ID/name, status, booking ID. Paginated 50/page, sorted date desc, hour asc.
- Add: same `booking.service.create` with `actor=ADMIN`, `userId` chosen → rules 3 and 5 still apply.
- Edit (move to other facility/date/slot): implemented as one transaction = cancel old + create new; fails atomically if new slot violates rules 3/5. Old record keeps `cancel_reason = 'Moved to BK-…'`.
- Cancel: `booking.service.cancel` with reason.

### 9.8 Admin: Users

Needed for rule 4 (only registered users). Add user (id, name, role, initial password), set ACTIVE/INACTIVE, reset password, unlock. No self-signup.

### 9.9 Reports — FR-16, FR-17, pseudocode §5

Access: ADMIN, MANAGER. Each generation inserts into `report_log`.

**Daily (`/admin/reports/daily?date=`)**

| Section | Content |
|---|---|
| Summary | total bookings, confirmed, cancelled (counts of rows with that `booking_date`) |
| Usage per facility | confirmed / TOTAL_SLOTS, % (TOTAL_SLOTS = open hours minus blocked hours for that facility) |
| Schedule grid | facility × hour with booked user / blank |
| Detail list | hour, booking ID, facility, user ID, name, role, status, cancelled_at, ordered by hour |
| Empty case | "No reservations found for {date}" |

**Monthly (`/admin/reports/monthly?month=YYYY-MM`)**

| Section | Content |
|---|---|
| Per facility | confirmed, cancelled, cancellation rate, usage % = confirmed / (slots/day × days − blocked) |
| Per day | date × facility confirmed counts + daily total (one row per day) |
| Per role | confirmed by STUDENT / LECTURER / STAFF |
| Peak hours | confirmed count per hour 06..18 across the month |

SQL core (monthly per facility):
```sql
SELECT f.facility_id, f.name,
       SUM(b.status='CONFIRMED') AS confirmed,
       SUM(b.status='CANCELLED') AS cancelled
FROM facilities f
LEFT JOIN bookings b
  ON b.facility_id = f.facility_id AND b.booking_date BETWEEN :first AND :last
GROUP BY f.facility_id ORDER BY f.sort_order;
```

Export: `?format=csv` (RFC 4180, UTF-8 BOM for Excel) and a print stylesheet (`@media print`) for PDF via the browser. No PDF library.

---

## 10. Routes

| Method | Path | Role | Handler |
|---|---|---|---|
| GET | `/` | any | redirect by role or to `/login` |
| GET/POST | `/login` | public | login form / `auth.login` |
| POST | `/logout` | auth | destroy session |
| GET | `/availability?date=` | auth | grid |
| GET | `/book?facility=&date=&hour=` | user, admin | confirm page |
| POST | `/book` | user, admin | `booking.create` |
| GET | `/bookings?tab=upcoming\|past\|cancelled` | user | own history (FR-10) |
| GET | `/bookings/:id` | owner, admin | detail / confirmation |
| POST | `/bookings/:id/cancel` | owner, admin | `booking.cancel` |
| GET | `/api/availability?date=` | auth | JSON grid |
| GET | `/admin` | admin | today overview: bookings today, upcoming next 3 h, facilities in maintenance |
| GET/POST | `/admin/facilities[/:id]` | admin | FR-13 |
| GET/POST | `/admin/schedule`, `/admin/schedule/blocks[/:id/delete]` | admin | FR-14 |
| GET/POST | `/admin/bookings[/new\|/:id/edit\|/:id/cancel]` | admin | FR-15 |
| GET/POST | `/admin/users[/new\|/:id]` | admin | rule 4 |
| GET | `/admin/reports/daily?date=&format=` | admin, manager | FR-16 |
| GET | `/admin/reports/monthly?month=&format=` | admin, manager | FR-17 |

Pattern for all POST forms: validate → service → on error re-render form with message + previous input (HTTP 422); on success redirect (PRG) with a one-shot flash message stored in the session row.

Middleware order in `server.js`: security headers → static → urlencoded body (limit 10 kb) → session loader → CSRF check (POST) → routes → 404 → error handler (500 page, no stack in production).

Security headers (manual, no helmet): `Content-Security-Policy: default-src 'self'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: DENY`. Cookie `Secure` when `NODE_ENV=production` (HTTPS terminated by host, NFR-02).

---

## 11. UI Specification (minimal, no generic "AI" look)

### 11.1 Explicit don'ts
- No gradients, glassmorphism, blurred blobs, glow, drop shadows on cards.
- No emoji or decorative icon sets; no hero section, no marketing copy, no stock illustrations.
- No purple/indigo SaaS palette, no rainbow status colours.
- No card-per-everything layout, no rounded-2xl pills everywhere, no animated counters.
- No dark-mode toggle, no carousel, no toast stack.

### 11.2 Tokens (`public/css/app.css`)

| Token | Value | Use |
|---|---|---|
| `--ink` | `#111` | text |
| `--muted` | `#6b6b6b` | secondary text, passed slots |
| `--line` | `#e2e2e2` | 1 px rules, table borders |
| `--bg` | `#fff` | page |
| `--fill` | `#f5f5f4` | booked cells, table header |
| `--accent` | `#1f4fd1` (single blue) | links, primary button, available-cell hover, "yours" marker |
| `--danger` | `#b42318` | errors, cancel button text |
| font | `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif` | everything |
| numerals | `font-variant-numeric: tabular-nums` | times, counts, IDs |
| IDs | `ui-monospace, Consolas, monospace` | booking IDs |
| scale | 13 / 15 / 18 / 24 px | small / body / h2 / h1 |
| radius | 2 px (inputs/buttons), 0 elsewhere | |
| spacing | 4 px base: 4, 8, 12, 16, 24, 40 | |
| max width | 1080 px content | |

### 11.3 Layout
- Top bar: text wordmark "BINUS Sports Hall" left; nav text links (Availability, My bookings / admin links) center-left; `name · role · Log out` right. 1 px bottom border. No logo image.
- Page header: h1 + one-line context (e.g. date and "06:00–19:00, 1-hour slots").
- Content: tables and forms, left aligned.

### 11.4 Availability screen (core screen, NFR-10 ≤ 4 steps)
- Date strip: ← prev | date input | next →, plus 7 day shortcuts (Mon 21, Tue 22…).
- Table: rows = hours `06:00 … 18:00`, columns = 4 courts. Cells:
  - AVAILABLE: white, text "Book", whole cell is a link to `/book?...`; hover = accent outline.
  - BOOKED: `--fill`, text "Booked" in muted.
  - YOURS: `--fill` + 3 px left accent bar, text "Yours · BK-…".
  - PASSED / CLOSED / MAINTENANCE: muted text, diagonal-free plain, cell not interactive, `title` explains.
- Mobile (< 640 px): facility selector tabs above a single column of hours.
- Steps to book: open availability → click cell → confirm page → "Confirm booking" = 3 clicks.

### 11.5 Other screens
- Booking confirm: definition list (Facility / Date / Time / Booked for) + primary button + "Back" link.
- My bookings: tabs Upcoming / Past / Cancelled as text links with underline on active; table with Cancel button per cancellable row (text-style danger button, confirm via native `<dialog>`).
- Errors: inline block above form, 1 px `--danger` left border, plain sentence. Flash success: same style with `--ink`.
- Reports: plain tables, numbers right-aligned, small bar = inline `<span>` width % in `--line` fill (no chart library). Print CSS hides nav.

### 11.6 Accessibility
Labels on all inputs, focus ring visible (`outline: 2px solid var(--accent)`), state never conveyed by colour alone (cell text says Booked/Available), table headers with `scope`.

---

## 12. Test Plan (`npm test`, `node --test`)

Each test file builds a fresh in-memory DB (`:memory:`) with the schema + minimal seed and a frozen clock.

| File | Cases | Covers |
|---|---|---|
| `time.test.js` | boundary table §8 at 05:59, 06:00, 17:59, 18:00, 18:59, 19:00; server TZ independence (run with `TZ=UTC` and `TZ=Asia/Jakarta`) | NFR-13, FR-04 |
| `auth.test.js` | empty fields; wrong pwd ×1, ×2, ×3 → locked; correct pwd while locked → LOCKED; after 15 min ok; INACTIVE; hash stored ≠ plaintext | FR-01, NFR-02 |
| `booking.test.js` | happy path; SLOT_TAKEN; USER_CONFLICT (different facility, same slot); OUTSIDE_HOURS (5, 19, 6.5); past date; maintenance; blocked slot; MANAGER/ADMIN as holder rejected; admin on behalf obeys 3 & 5 | FR-06..09, FR-15, rules 2–5 |
| `cancel.test.js` | own ok → slot available again; other user's → FORBIDDEN; admin ok; already cancelled; started → STARTED; cancel then rebook same slot by other user | FR-10..12, rules 6–7 |
| `report.test.js` | known fixture → exact daily counts & usage %; monthly per facility; empty day message; block reduces TOTAL_SLOTS | FR-16, FR-17 |
| `concurrency.test.js` | start server on random port, 100 parallel `POST /book` (100 different users, same facility/slot) → exactly 1 × 302 success, 99 × SLOT_TAKEN, DB has 1 CONFIRMED row; repeat with 1 user × 4 facilities same slot → 1 success | NFR-03, NFR-04 |
| access (in `booking.test.js`) | user hits every `/admin/*` route → 403; manager hits `/admin/facilities` → 403; no session → 302 `/login`; POST without CSRF → 403 | NFR-01 |

Manual checklist before push: Chrome, Edge, Firefox at 1280 px and 375 px; print preview of both reports; keyboard-only booking flow.

---

## 13. Docx Inconsistencies and Decisions Taken

| # | In docx | Decision |
|---|---|---|
| 1 | IPO "Check Facility Availability": *booked → available, cancelled → not available* (inverted) | Implement correct logic: CONFIRMED booking → Booked; cancelled → Available |
| 2 | IPO "Manage Booking": Removal *deletes* Booking ID; pseudocode uses soft delete | Soft delete (status CANCELLED), records kept for reports |
| 3 | Status values: pseudocode `CONFIRMED/CANCELLED`, FR-10 "Booked/Cancelled" | DB stores `CONFIRMED`; UI label "Booked" |
| 4 | Roles list omits Facility Manager; diagrams include it | Add `MANAGER` role (reports only) |
| 5 | Pseudocode login loops 3 attempts in one session | Web: per-account counter + 15 min lock |
| 6 | `TOTAL_SLOTS = 13` constant; FR-14 makes hours editable | Derive from schedule and blocks |
| 7 | Facility status in IPO is per slot; data store has ACTIVE/MAINTENANCE per facility | Facility-level status + `schedule_blocks` for per-slot/per-day closures |
| 8 | Use case "View Facility Schedule" and "Check Facility Availability" are separate | Same screen (grid); schedule = read-only view for MANAGER |

---

## 14. Execution Order

| Step | Work | Done when |
|---|---|---|
| 0 | (Recommended) install Node 20/22 LTS | `node -v` ≥ 20 |
| 1 | `git init`, `.gitignore`, `package.json`, `npm i express ejs better-sqlite3`, remote `origin` = repo URL, branch `main` | `npm ls` clean |
| 2 | `schema.sql`, `db/index.js`, `seed.js`, `lib/time.js`, `lib/password.js` + their tests | `npm run seed` works, time/auth tests pass |
| 3 | services: auth, availability, booking, cancel + tests | booking/cancel tests pass |
| 4 | server, session, CSRF, role middleware, auth + user routes + views + CSS | manual book/cancel in browser |
| 5 | admin: facilities, schedule/blocks, bookings, users | FR-13..15 manual check |
| 6 | reports daily/monthly + CSV + print CSS + report tests | FR-16/17 |
| 7 | concurrency test, access tests, browser checklist | all `npm test` green |
| 8 | README (setup, seed accounts, scripts, deployment), copy diagrams to `docs/` | |
| 9 | commit, `git push -u origin main` | repo shows code |

`package.json` scripts:
```json
{
  "scripts": {
    "start": "node src/server.js",
    "dev": "node --watch src/server.js",
    "seed": "node src/db/seed.js",
    "test": "node --test test/"
  },
  "engines": { "node": ">=18.16" }
}
```

Local run:
```
npm install
npm run seed
npm run dev        # http://localhost:3000
```

---

## 15. Deployment (open decision)

GitHub stores the code only; GitHub Pages cannot run this (needs Node + a writable DB). Options:

| Option | Fit | Note |
|---|---|---|
| Render / Railway / Fly.io (Node service + persistent disk) | best | HTTPS built in (NFR-02); mount disk at `data/` |
| Campus VM + nginx reverse proxy + pm2 | good | nginx terminates TLS; cron `sqlite3 data/app.db ".backup data/backup-$(date +%F).db"` daily (NFR-05) |
| Local demo only | acceptable for coursework | `npm run dev` |

Backup (NFR-05): daily `.backup` copy, keep 14 days; restore = stop app, replace `data/app.db`, start.

---

## 16. Open Questions

1. Deployment target (section 15), or local demo only?
2. Booking horizon: 30 days ahead acceptable?
3. Upgrade Node to 20/22 LTS now, or keep 18.16?
4. Language of UI: English (matches docx) or Bahasa Indonesia?

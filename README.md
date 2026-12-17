# BINUS @Malang Sports Facility Booking System

Web app for booking the four campus courts (basketball, futsal, volleyball, badminton) in 1-hour slots, 06:00–19:00 WIB.
Built from the IPO chart, pseudocode, FR-01..FR-17 and NFR-01..NFR-13 in `BINUS_Sports_Facility_Booking_System_part_4.docx`.
Design decisions and the full specification are in [PREPARATION.md](PREPARATION.md). The diagrams are in [docs/](docs/).

## Stack

Node.js (≥ 18.16) · Express 4 · EJS (server-rendered) · SQLite via `better-sqlite3`. Three runtime dependencies, no build step.

## Run locally

```sh
npm install
npm run seed      # creates data/app.db with sample data (wipes an existing one)
npm run dev       # http://localhost:3000, restarts on file changes
```

`npm start` runs without file watching. Settings come from environment variables (see `.env.example`):

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `data/app.db` | SQLite file |
| `NODE_ENV` | `development` | `production` hides stack traces and marks cookies `Secure` |
| `SESSION_SECRET` | dev value | Signs the pre-login CSRF token. Set a long random value in production |
| `TZ_OFFSET` | `420` | Minutes from UTC for "now" (WIB = 420). Server time zone is ignored |

## Seed accounts (development only)

| User ID | Role | Password |
|---|---|---|
| `A0001` | Administrator | `admin123` |
| `M0001` | Facility manager | `manager123` |
| `2702000001` | Student | `student123` |
| `2702000002` | Student | `student123` |
| `D6123` | Lecturer | `lecturer123` |
| `S1001` | Staff | `staff123` |
| `2702000099` | Student, inactive | `student123` |

These passwords are in `src/db/seed.js`. Change or remove them before any real deployment.

## Tests

```sh
npm test
```

Uses the built-in `node:test` runner with an in-memory database and a frozen clock. Covers the time boundaries in WIB (independent of server time zone), login lockout, every booking and cancellation rule, admin moves, report figures, role and CSRF checks on all routes, and a 100-request race for one slot (exactly one booking wins).

## Where the rules live

| Rule | Enforced in |
|---|---|
| 1–2. 06:00–19:00, whole-hour slots | `booking.service.validateSlot` (hours read from `operating_schedule`) |
| 3. One booking per facility slot | `booking.service.assertFacilityFree` **and** unique index `ux_facility_slot` |
| 4. Only registered students, lecturers, staff | `booking.service.validateUser`; no self-registration |
| 5. One booking per user per slot | `booking.service.assertUserFree` **and** unique index `ux_user_slot` |
| 6. No cancel after the slot starts | `booking.service.cancel` via `time.isCancellable` |
| 7. Cancelled slot becomes free | Availability is derived from confirmed bookings only |
| 8–9. Daily and monthly reports | `report.service` (HTML, print stylesheet, CSV) |

Every route also checks the role (`requireRole`), and services re-check it.

## Project layout

```
src/
  server.js           app bootstrap and middleware order
  config.js           constants
  db/                 schema.sql, connection, seed
  lib/                time (WIB), password (scrypt), session, ids, view helpers
  services/           all business rules
  middleware/         requireAuth, requireRole, csrf
  routes/             auth, user, admin, api
  views/              EJS templates
public/               app.css, app.js (progressive enhancement only)
test/                 node:test suites
docs/                 use case, class and activity diagrams
```

## Deployment

GitHub Pages cannot run this: it needs Node and a writable database. Options:

- **Render, Railway or Fly.io**: a Node service with a persistent disk mounted at `data/`. Set `NODE_ENV=production` and `SESSION_SECRET`. HTTPS is provided by the host.
- **Campus VM**: `npm ci --omit=dev`, run with pm2 or systemd behind nginx (nginx handles TLS).

Back up daily (NFR-05), keeping 14 days:

```sh
sqlite3 data/app.db ".backup data/backup-$(date +%F).db"
```

To restore: stop the app, replace `data/app.db` with a backup, start the app.

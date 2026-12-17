'use strict';
// Seed data (PREPARATION.md §7.3). `npm run seed` recreates data/app.db.
// The passwords below are DEVELOPMENT-ONLY test values.
const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');
const { openDb } = require('./index');
const { hashPassword } = require('../lib/password');
const time = require('../lib/time');
const ids = require('../lib/ids');

const FACILITIES = [
  ['BSK', 'Basketball Court', 1],
  ['FTS', 'Futsal Court', 2],
  ['VLY', 'Volleyball Court', 3],
  ['BDM', 'Badminton Court', 4],
];

const USERS = [
  ['A0001', 'Rina Wijaya', 'ADMIN', 'ACTIVE', 'admin123'],
  ['M0001', 'Hendra Gunawan', 'MANAGER', 'ACTIVE', 'manager123'],
  ['2702000001', 'Andi Pratama', 'STUDENT', 'ACTIVE', 'student123'],
  ['2702000002', 'Siti Rahmawati', 'STUDENT', 'ACTIVE', 'student123'],
  ['D6123', 'Budi Santoso', 'LECTURER', 'ACTIVE', 'lecturer123'],
  ['S1001', 'Dewi Lestari', 'STAFF', 'ACTIVE', 'staff123'],
  ['2702000099', 'Yoga Firmansyah', 'STUDENT', 'INACTIVE', 'student123'],
];

/** Facilities, schedule and users. Used by tests too. Each user gets their own salt;
 *  hashes are cached per user so repeated test setups stay fast. */
const hashes = new Map();
function seedBase(db) {
  for (const u of USERS) if (!hashes.has(u[0])) hashes.set(u[0], hashPassword(u[4]));
  const insF = db.prepare('INSERT OR IGNORE INTO facilities (facility_id, name, sort_order) VALUES (?, ?, ?)');
  const insU = db.prepare(`INSERT OR IGNORE INTO users (user_id, name, role, status, password_hash)
                           VALUES (?, ?, ?, ?, ?)`);
  db.transaction(() => {
    db.prepare('INSERT OR IGNORE INTO operating_schedule (id, open_hour, close_hour) VALUES (1, ?, ?)')
      .run(config.DEFAULT_OPEN_HOUR, config.DEFAULT_CLOSE_HOUR);
    for (const f of FACILITIES) insF.run(...f);
    for (const u of USERS) insU.run(u[0], u[1], u[2], u[3], hashes.get(u[0]));
  })();
}

/** Deterministic PRNG so the sample month looks the same on every seed. */
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedSamples(db) {
  const rnd = mulberry32(20261217);
  const pick = (arr) => arr[Math.floor(rnd() * arr.length)];
  const holders = USERS.filter((u) => config.HOLDER_ROLES.includes(u[2]) && u[3] === 'ACTIVE').map((u) => u[0]);
  const facs = FACILITIES.map((f) => f[0]);
  const today = time.todayWIB();
  const { first, days } = time.monthRange(time.currentMonthWIB());
  const nowIso = new Date(time.now()).toISOString();

  const ins = db.prepare(`INSERT INTO bookings
    (booking_id, user_id, facility_id, booking_date, start_hour, status, created_by, cancelled_at, cancelled_by, cancel_reason)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const facTaken = new Set();
  const userTaken = new Set();
  let n = 0;

  db.transaction(() => {
    let guard = 0;
    while (n < 42 && guard++ < 2000) {
      const date = time.addDays(first, Math.floor(rnd() * days));
      const hour = config.DEFAULT_OPEN_HOUR + Math.floor(rnd() * (config.DEFAULT_CLOSE_HOUR - config.DEFAULT_OPEN_HOUR));
      const fac = pick(facs);
      const user = pick(holders);
      const cancelled = rnd() < 0.2;
      const upcoming = time.slotStartsAt(date, hour) > time.now();
      if (date > time.addDays(today, config.BOOKING_HORIZON_DAYS)) continue;
      const fk = `${fac}|${date}|${hour}`, uk = `${user}|${date}|${hour}`;
      if (!cancelled && (facTaken.has(fk) || userTaken.has(uk))) continue;
      if (!cancelled) { facTaken.add(fk); userTaken.add(uk); }
      ins.run(ids.bookingId(date), user, fac, date, hour, cancelled ? 'CANCELLED' : 'CONFIRMED', user,
        cancelled ? nowIso : null, cancelled ? user : null, cancelled ? (upcoming ? 'Change of plans' : 'Class rescheduled') : null);
      n++;
    }
    // One example closure next week.
    db.prepare(`INSERT INTO schedule_blocks (facility_id, block_date, start_hour, reason, created_by)
                VALUES ('BDM', ?, 8, 'Floor cleaning', 'A0001')`).run(time.addDays(today, 7));
  })();
  return n;
}

if (require.main === module) {
  const file = path.resolve(config.DB_PATH);
  for (const suffix of ['', '-wal', '-shm']) fs.rmSync(file + suffix, { force: true });
  const db = openDb(file);
  seedBase(db);
  const n = seedSamples(db);
  db.close();
  console.log(`Seeded ${file}: ${FACILITIES.length} facilities, ${USERS.length} users, ${n} sample bookings.`);
}

module.exports = { seedBase, seedSamples, USERS, FACILITIES };

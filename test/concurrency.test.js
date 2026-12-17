'use strict';
// NFR-03 / NFR-04: simultaneous requests for one slot produce exactly one booking.
const test = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const time = require('../src/lib/time');
const { getDb } = require('../src/db');

const DAY = '2026-03-02';

test.beforeEach(() => { h.freshDb(); h.freeze('2026-03-02 05:00'); });
test.afterEach(() => time.resetClock());

test('100 users race for the same facility slot: exactly one wins', async () => {
  const sessions = [];
  getDb().transaction(() => {
    for (let i = 0; i < 100; i++) sessions.push(h.sessionFor(h.addUser(`R${String(i).padStart(4, '0')}`)));
  })();
  const srv = await h.startServer();
  try {
    const results = await Promise.all(sessions.map((s) =>
      h.post(srv.base, '/book', s, { facility: 'BSK', date: DAY, hour: 9 })
        .then(async (r) => ({ status: r.status, code: ((await r.text()).match(/data-code="([A-Z_]+)"/) || [])[1] }))));
    const won = results.filter((r) => r.status === 302);
    const lost = results.filter((r) => r.status === 409 && r.code === 'SLOT_TAKEN');
    assert.strictEqual(won.length, 1);
    assert.strictEqual(lost.length, 99);
    const n = getDb().prepare(`SELECT COUNT(*) n FROM bookings WHERE facility_id = 'BSK' AND booking_date = ?
      AND start_hour = 9 AND status = 'CONFIRMED'`).get(DAY).n;
    assert.strictEqual(n, 1);
  } finally {
    await srv.close();
  }
});

test('one user races for four facilities at the same time: one booking', async () => {
  const s = h.sessionFor(h.S1);
  const srv = await h.startServer();
  try {
    const results = await Promise.all(['BSK', 'FTS', 'VLY', 'BDM'].map((fac) =>
      h.post(srv.base, '/book', s, { facility: fac, date: DAY, hour: 10 })
        .then(async (r) => ({ status: r.status, code: ((await r.text()).match(/data-code="([A-Z_]+)"/) || [])[1] }))));
    assert.strictEqual(results.filter((r) => r.status === 302).length, 1);
    assert.strictEqual(results.filter((r) => r.code === 'USER_CONFLICT').length, 3);
    const n = getDb().prepare(`SELECT COUNT(*) n FROM bookings WHERE user_id = ? AND status = 'CONFIRMED'`).get(h.S1).n;
    assert.strictEqual(n, 1);
  } finally {
    await srv.close();
  }
});

test('52 users fill all 52 slots in parallel within 3 s (NFR-04)', async () => {
  const sessions = [];
  getDb().transaction(() => {
    for (let i = 0; i < 52; i++) sessions.push(h.sessionFor(h.addUser(`P${String(i).padStart(4, '0')}`)));
  })();
  const srv = await h.startServer();
  try {
    const facs = ['BSK', 'FTS', 'VLY', 'BDM'];
    const t0 = Date.now();
    const results = await Promise.all(sessions.map((s, i) =>
      h.post(srv.base, '/book', s, { facility: facs[i % 4], date: DAY, hour: 6 + Math.floor(i / 4) })));
    const ms = Date.now() - t0;
    assert.ok(results.every((r) => r.status === 302), 'all 52 distinct slots booked');
    assert.ok(ms < 3000, `took ${ms} ms`);
  } finally {
    await srv.close();
  }
});

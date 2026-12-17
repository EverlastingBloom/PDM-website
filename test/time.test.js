'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const h = require('./helpers');
const time = require('../src/lib/time');
const booking = require('../src/services/booking.service');

const DAY = '2026-03-02';

function tryBook(userId, facilityId, hour) {
  try { booking.preview(h.actor(userId), { facilityId, date: DAY, hour }); return 'allowed'; } catch (e) { return e.code; }
}

test.beforeEach(() => h.freshDb());
test.afterEach(() => time.resetClock());

test('slot math is in WIB (UTC+7)', () => {
  assert.strictEqual(time.slotStartsAt(DAY, 6), Date.parse('2026-03-01T23:00:00Z'));
  h.freeze('2026-03-02 00:30');
  assert.strictEqual(time.todayWIB(), '2026-03-02');
  h.freeze('2026-03-01 23:59');
  assert.strictEqual(time.todayWIB(), '2026-03-01');
});

// Boundary table, PREPARATION.md §8
const table = [
  ['05:59', 'allowed', 'allowed', 'allowed'],
  ['06:00', 'SLOT_PASSED', 'allowed', 'allowed'],
  ['17:59', 'SLOT_PASSED', 'allowed', 'allowed'],
  ['18:00', 'SLOT_PASSED', 'SLOT_PASSED', 'STARTED'],
  ['18:59', 'SLOT_PASSED', 'SLOT_PASSED', 'STARTED'],
  ['19:00', 'SLOT_PASSED', 'SLOT_PASSED', 'STARTED'],
];

for (const [at, book6, book18, cancel18] of table) {
  test(`boundary at ${at} WIB`, () => {
    h.freeze(`${DAY} 05:00`);
    const own = booking.create(h.actor(h.S2), { facilityId: 'VLY', date: DAY, hour: 18 });
    h.freeze(`${DAY} ${at}`);
    assert.strictEqual(tryBook(h.S1, 'BSK', 6), book6, 'book 06:00');
    assert.strictEqual(tryBook(h.S1, 'BSK', 18), book18, 'book 18:00');
    let res = 'allowed';
    try { booking.cancel(h.actor(h.S2), own.booking_id); } catch (e) { res = e.code; }
    assert.strictEqual(res, cancel18, 'cancel own 18:00');
  });
}

test('19:00 slot is outside hours at any time', () => {
  h.freeze(`${DAY} 05:00`);
  assert.strictEqual(tryBook(h.S1, 'BSK', 19), 'OUTSIDE_HOURS');
});

test('results do not depend on the server time zone', () => {
  const script = `
    const time = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'lib', 'time.js'))});
    time.setClock(() => Date.parse('2026-03-01T22:59:00Z'));
    console.log(JSON.stringify([time.todayWIB(), time.slotStartsAt('2026-03-02', 6), time.isSlotPassed('2026-03-02', 6),
      time.fmtStamp('2026-03-01T22:59:00Z')]));`;
  const run = (tz) => execFileSync(process.execPath, ['-e', script], { env: { ...process.env, TZ: tz } }).toString().trim();
  const utc = run('UTC');
  const jkt = run('Asia/Jakarta');
  const ny = run('America/New_York');
  assert.strictEqual(utc, jkt);
  assert.strictEqual(utc, ny);
  assert.deepStrictEqual(JSON.parse(utc), ['2026-03-02', Date.parse('2026-03-01T23:00:00Z'), false, '2026-03-02 05:59']);
});

test('date helpers', () => {
  assert.ok(time.isValidDate('2026-02-28'));
  assert.ok(!time.isValidDate('2026-02-30'));
  assert.ok(!time.isValidDate('2026-2-3'));
  assert.strictEqual(time.addDays('2026-12-31', 1), '2027-01-01');
  assert.deepStrictEqual(time.monthRange('2028-02'), { first: '2028-02-01', last: '2028-02-29', days: 29 });
});

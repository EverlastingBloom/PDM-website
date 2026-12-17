'use strict';
// Booking rules (FR-03..FR-09, FR-15, rules 1–5) and the WIB time boundaries (NFR-13).
const test = require('node:test');
const assert = require('node:assert');
const { freshDb, closeTemplate } = require('./db');

const DAY = '2026-03-02';
let t;
test.beforeEach(async () => { t = await freshDb(); await t.freeze(`${DAY} 05:00`); });
test.afterEach(async () => { await t.close(); });
test.after(closeTemplate);

const book = (who, fac, hour, extra = {}) => t.call(who, 'book_slot', { p_facility: fac, p_date: DAY, p_hour: hour, ...extra });
const bookCode = (who, fac, hour, extra = {}) => t.code(who, 'book_slot', { p_facility: fac, p_date: DAY, p_hour: hour, ...extra });
const cell = (g, fac, hour) => g.cells.find((c) => c.f === fac && c.h === hour);

test('happy path: booking ID, details, grid shows it (FR-09)', async () => {
  const b = await book('S1', 'BSK', 6);
  assert.match(b.booking_id, /^BK-260302-[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.strictEqual(b.status, 'CONFIRMED');
  assert.strictEqual(b.user_id, '2702000001');
  assert.strictEqual(b.facility_name, 'Basketball Court');
  assert.strictEqual(b.cancellable, true);
  const other = await t.call('S2', 'availability', { p_date: DAY });
  assert.strictEqual(cell(other, 'BSK', 6).state, 'BOOKED');
  assert.strictEqual(cell(other, 'BSK', 6).user_name, undefined, 'students do not see who booked');
  assert.strictEqual(cell(other, 'BSK', 6).booking_id, undefined);
  const mine = await t.call('S1', 'availability', { p_date: DAY });
  assert.strictEqual(cell(mine, 'BSK', 6).yours, true);
  const staff = await t.call('MANAGER', 'availability', { p_date: DAY });
  assert.strictEqual(cell(staff, 'BSK', 6).user_name, 'Andi Pratama');
  assert.strictEqual(other.cells.length, 52);
});

test('rule 3: facility slot already taken', async () => {
  await book('S1', 'BSK', 9);
  assert.strictEqual(await bookCode('S2', 'BSK', 9), 'SLOT_TAKEN');
});

test('rule 5: same user, different facility, same slot', async () => {
  await book('S1', 'BSK', 9);
  await assert.rejects(book('S1', 'FTS', 9), (e) => e.hint === 'USER_CONFLICT' && /You already have.*Basketball Court/.test(e.message));
  assert.strictEqual(await bookCode('S1', 'FTS', 10), 'OK');
});

test('rules 1–2: only whole hours from 06:00 to 18:00', async () => {
  for (const h of [5, 19, -1, null]) assert.strictEqual(await bookCode('S1', 'BSK', h), 'OUTSIDE_HOURS', `hour ${h}`);
  await assert.rejects(book('S1', 'BSK', 6.5), /integer/); // not a whole hour: refused by the column type
  assert.strictEqual(await bookCode('S1', 'BSK', 18), 'OK');
});

test('dates: past, beyond the 30-day horizon', async () => {
  assert.strictEqual(await t.code('S1', 'book_slot', { p_facility: 'BSK', p_date: '2026-03-01', p_hour: 9 }), 'DATE_INVALID');
  assert.strictEqual(await t.code('S1', 'book_slot', { p_facility: 'BSK', p_date: '2026-04-02', p_hour: 9 }), 'DATE_INVALID');
  assert.strictEqual(await t.code('S1', 'book_slot', { p_facility: 'BSK', p_date: '2026-04-01', p_hour: 9 }), 'OK');
  assert.strictEqual(await t.code('S1', 'availability', { p_date: '2026-04-02' }), 'DATE_INVALID');
  assert.strictEqual(await t.code('MANAGER', 'availability', { p_date: '2026-01-01' }), 'OK');
});

test('facility in maintenance or unknown', async () => {
  await t.call('ADMIN', 'set_facility_status', { p_id: 'VLY', p_status: 'MAINTENANCE' });
  assert.strictEqual(await bookCode('S1', 'VLY', 9), 'FACILITY_UNAVAILABLE');
  assert.strictEqual(await bookCode('S1', 'NOPE', 9), 'FACILITY_UNAVAILABLE');
  const g = await t.call('S1', 'availability', { p_date: DAY });
  assert.strictEqual(cell(g, 'VLY', 9).state, 'MAINTENANCE');
});

test('closures: one hour on one court, whole day on all courts', async () => {
  await t.call('ADMIN', 'add_block', { p_date: DAY, p_facility: 'BDM', p_hour: 8, p_reason: 'Floor cleaning' });
  await t.call('ADMIN', 'add_block', { p_date: '2026-03-03', p_facility: '', p_hour: null, p_reason: 'Campus event' });
  await assert.rejects(book('S1', 'BDM', 8), (e) => e.hint === 'SLOT_CLOSED' && /Floor cleaning/.test(e.message));
  assert.strictEqual(await bookCode('S1', 'BDM', 9), 'OK');
  assert.strictEqual(await t.code('S1', 'book_slot', { p_facility: 'FTS', p_date: '2026-03-03', p_hour: 12 }), 'SLOT_CLOSED');
  const g = await t.call('S1', 'availability', { p_date: DAY });
  assert.deepStrictEqual([cell(g, 'BDM', 8).state, cell(g, 'BDM', 8).reason], ['CLOSED', 'Floor cleaning']);
});

test('rule 4: manager, admin and inactive users cannot hold bookings', async () => {
  assert.strictEqual(await bookCode('MANAGER', 'BSK', 9), 'FORBIDDEN');
  assert.strictEqual(await bookCode('ADMIN', 'BSK', 9, { p_user: 'A0001' }), 'USER_INVALID');
  assert.strictEqual(await bookCode('ADMIN', 'BSK', 9, { p_user: 'M0001' }), 'USER_INVALID');
  assert.strictEqual(await bookCode('ADMIN', 'BSK', 9, { p_user: '2702000099' }), 'USER_INVALID');
  assert.strictEqual(await bookCode('ADMIN', 'BSK', 9, { p_user: 'ghost' }), 'USER_INVALID');
  assert.strictEqual(await bookCode('ADMIN', 'BSK', 9), 'USER_INVALID');
  assert.strictEqual(await bookCode('S1', 'BSK', 9, { p_user: '2702000002' }), 'FORBIDDEN');
  assert.strictEqual(await bookCode('INACTIVE', 'BSK', 9), 'INACTIVE');
});

test('admin books on behalf of a user; rules 3 and 5 still apply', async () => {
  const b = await book('ADMIN', 'BSK', 10, { p_user: 'D6123' });
  assert.strictEqual(b.user_id, 'D6123');
  assert.strictEqual(b.created_by_name, 'Facility Administrator');
  assert.strictEqual(await bookCode('ADMIN', 'BSK', 10, { p_user: 'S1001' }), 'SLOT_TAKEN');
  await assert.rejects(book('ADMIN', 'FTS', 10, { p_user: 'D6123' }),
    (e) => e.hint === 'USER_CONFLICT' && /Budi Santoso already has/.test(e.message));
});

test('confirm page check: same rules, nothing saved', async () => {
  const ok = await t.call('S1', 'check_slot', { p_facility: 'FTS', p_date: DAY, p_hour: 7 });
  assert.strictEqual(ok.facility_name, 'Futsal Court');
  await book('S2', 'FTS', 7);
  assert.strictEqual(await t.code('S1', 'check_slot', { p_facility: 'FTS', p_date: DAY, p_hour: 7 }), 'SLOT_TAKEN');
  assert.strictEqual(await t.code('ADMIN', 'check_slot', { p_facility: 'BSK', p_date: DAY, p_hour: 7 }), 'OK');
  assert.strictEqual(await t.code('MANAGER', 'check_slot', { p_facility: 'BSK', p_date: DAY, p_hour: 7 }), 'FORBIDDEN');
  const n = (await t.db.query(`select count(*)::int n from bookings`)).rows[0].n;
  assert.strictEqual(n, 1);
});

test('database indexes enforce rules 3 and 5 even if the checks were skipped', async () => {
  const ins = (id, who, fac) => t.db.query(`insert into bookings (booking_id, user_id, facility_id, booking_date, start_hour, created_by)
    values ($1, $2, $3, $4, 9, $2)`, [id, t.ids[who], fac, DAY]);
  await ins('BK-X-1', 'S1', 'BSK');
  await assert.rejects(ins('BK-X-2', 'S2', 'BSK'), /ux_facility_slot/);
  await assert.rejects(ins('BK-X-3', 'S1', 'FTS'), /ux_user_slot/);
  await t.db.query(`update bookings set status = 'CANCELLED' where booking_id = 'BK-X-1'`);
  await ins('BK-X-4', 'S2', 'BSK');
});

// Boundary table, PREPARATION.md §8
const table = [
  ['05:59', 'OK', 'OK', 'OK'],
  ['06:00', 'SLOT_PASSED', 'OK', 'OK'],
  ['17:59', 'SLOT_PASSED', 'OK', 'OK'],
  ['18:00', 'SLOT_PASSED', 'SLOT_PASSED', 'STARTED'],
  ['18:59', 'SLOT_PASSED', 'SLOT_PASSED', 'STARTED'],
  ['19:00', 'SLOT_PASSED', 'SLOT_PASSED', 'STARTED'],
];
for (const [at, book6, book18, cancel18] of table) {
  test(`time boundary at ${at} WIB`, async () => {
    const own = await book('S2', 'VLY', 18);
    await t.freeze(`${DAY} ${at}`);
    assert.strictEqual(await t.code('S1', 'check_slot', { p_facility: 'BSK', p_date: DAY, p_hour: 6 }), book6, 'book 06:00');
    assert.strictEqual(await t.code('S1', 'check_slot', { p_facility: 'BSK', p_date: DAY, p_hour: 18 }), book18, 'book 18:00');
    assert.strictEqual(await t.code('S2', 'cancel_booking', { p_id: own.booking_id }), cancel18, 'cancel own 18:00');
  });
}

test('"today" follows WIB, not the database time zone', async () => {
  await t.db.exec(`set timezone = 'America/New_York'`);
  await t.freeze('2026-03-02 00:30'); // 17:30 the day before in UTC
  assert.strictEqual((await t.call('S1', 'whoami')).today, '2026-03-02');
  await t.freeze('2026-03-01 23:59');
  assert.strictEqual((await t.call('S1', 'whoami')).today, '2026-03-01');
  const s = (await t.db.query(`select slot_start('2026-03-02', 6) = '2026-03-01 23:00:00+00'::timestamptz as ok`)).rows[0].ok;
  assert.strictEqual(s, true);
});

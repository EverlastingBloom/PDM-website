'use strict';
// Cancelling (FR-10..FR-12, rules 6–7) and the admin's move (FR-15).
const test = require('node:test');
const assert = require('node:assert');
const { freshDb, closeTemplate } = require('./db');

const DAY = '2026-03-02';
let t;
test.beforeEach(async () => { t = await freshDb(); await t.freeze(`${DAY} 05:00`); });
test.afterEach(async () => { await t.close(); });
test.after(closeTemplate);

const book = (who, fac, hour, extra = {}) => t.call(who, 'book_slot', { p_facility: fac, p_date: DAY, p_hour: hour, ...extra });
const state = async (fac, hour) => (await t.call('S1', 'availability', { p_date: DAY })).cells.find((c) => c.f === fac && c.h === hour).state;

test('owner cancels: record kept, slot available again (rule 7)', async () => {
  const b = await book('S1', 'BSK', 9);
  assert.strictEqual(await state('BSK', 9), 'BOOKED');
  const c = await t.call('S1', 'cancel_booking', { p_id: b.booking_id, p_reason: 'Sick' });
  assert.strictEqual(c.status, 'CANCELLED');
  assert.strictEqual(c.cancelled_by_name, 'Andi Pratama');
  assert.strictEqual(c.cancel_reason, 'Sick');
  assert.strictEqual(c.cancelled_at, '2026-03-02 05:00');
  assert.strictEqual(await state('BSK', 9), 'AVAILABLE');
});

test("nobody else can cancel or view a student's booking, except the admin", async () => {
  const b = await book('S1', 'BSK', 9);
  assert.strictEqual(await t.code('S2', 'cancel_booking', { p_id: b.booking_id }), 'FORBIDDEN');
  assert.strictEqual(await t.code('MANAGER', 'cancel_booking', { p_id: b.booking_id }), 'FORBIDDEN');
  assert.strictEqual(await t.code('S2', 'get_booking', { p_id: b.booking_id }), 'FORBIDDEN');
  assert.strictEqual(await t.code('ADMIN', 'get_booking', { p_id: b.booking_id }), 'OK');
  const c = await t.call('ADMIN', 'cancel_booking', { p_id: b.booking_id, p_reason: 'Event' });
  assert.strictEqual(c.cancelled_by_name, 'Facility Administrator');
});

test('unknown and already cancelled', async () => {
  assert.strictEqual(await t.code('S1', 'cancel_booking', { p_id: 'BK-000000-XXXX' }), 'NOT_FOUND');
  const b = await book('S1', 'BSK', 9);
  await t.call('S1', 'cancel_booking', { p_id: b.booking_id });
  assert.strictEqual(await t.code('S1', 'cancel_booking', { p_id: b.booking_id }), 'ALREADY_CANCELLED');
});

test('rule 6: no cancelling once the slot has started, not even by the admin', async () => {
  const a = await book('S1', 'BSK', 9);
  const b = await book('S2', 'FTS', 9);
  await t.freeze(`${DAY} 08:59`);
  assert.strictEqual(await t.code('S1', 'cancel_booking', { p_id: a.booking_id }), 'OK');
  await t.freeze(`${DAY} 09:00`);
  assert.strictEqual(await t.code('S2', 'cancel_booking', { p_id: b.booking_id }), 'STARTED');
  assert.strictEqual(await t.code('ADMIN', 'cancel_booking', { p_id: b.booking_id }), 'STARTED');
});

test('cancel, then another user books the same slot', async () => {
  const b = await book('S1', 'BSK', 9);
  assert.strictEqual(await t.code('S2', 'book_slot', { p_facility: 'BSK', p_date: DAY, p_hour: 9 }), 'SLOT_TAKEN');
  await t.call('S1', 'cancel_booking', { p_id: b.booking_id });
  assert.strictEqual((await book('S2', 'BSK', 9)).status, 'CONFIRMED');
  assert.strictEqual((await book('S1', 'FTS', 9)).status, 'CONFIRMED');
});

test('history tabs: upcoming, past, cancelled', async () => {
  const a = await book('S1', 'BSK', 6);
  const b = await book('S1', 'BSK', 12);
  const c = await book('S1', 'BSK', 14);
  await t.call('S1', 'cancel_booking', { p_id: c.booking_id });
  await t.freeze(`${DAY} 10:00`);
  const ids = async (tab) => (await t.call('S1', 'my_bookings', { p_tab: tab })).map((x) => x.booking_id);
  assert.deepStrictEqual(await ids('past'), [a.booking_id]);
  assert.deepStrictEqual(await ids('upcoming'), [b.booking_id]);
  assert.deepStrictEqual(await ids('cancelled'), [c.booking_id]);
  assert.deepStrictEqual(await t.call('S2', 'my_bookings', { p_tab: 'upcoming' }), []);
});

test('admin bulk cancel: reason required, started ones skipped, all or each', async () => {
  const a = await book('S1', 'BSK', 6);
  const b = await book('S2', 'BSK', 7);
  assert.strictEqual(await t.code('ADMIN', 'cancel_bookings', { p_ids: [a.booking_id], p_reason: ' ' }), 'INVALID');
  assert.strictEqual(await t.code('S1', 'cancel_bookings', { p_ids: [a.booking_id], p_reason: 'x' }), 'FORBIDDEN');
  await t.freeze(`${DAY} 06:30`);
  const r = await t.call('ADMIN', 'cancel_bookings', { p_ids: [a.booking_id, b.booking_id], p_reason: 'Maintenance' });
  assert.strictEqual(r.cancelled, 1);
  assert.strictEqual(r.skipped.length, 1);
  assert.match(r.skipped[0], /already started/);
  assert.strictEqual((await t.call('ADMIN', 'get_booking', { p_id: b.booking_id })).cancel_reason, 'Maintenance');
});

test('admin move is all or nothing', async () => {
  const a = await book('S1', 'BSK', 9);
  await book('S2', 'FTS', 9);
  const move = (args) => t.call('ADMIN', 'move_booking', { p_id: a.booking_id, p_user: null, p_facility: null, p_date: null, p_hour: null, ...args });
  await assert.rejects(move({ p_facility: 'FTS' }), (e) => e.hint === 'SLOT_TAKEN');
  assert.strictEqual((await t.call('ADMIN', 'get_booking', { p_id: a.booking_id })).status, 'CONFIRMED');
  await assert.rejects(move({}), (e) => e.hint === 'UNCHANGED');
  assert.strictEqual(await t.code('S1', 'move_booking', { p_id: a.booking_id, p_user: null, p_facility: 'VLY', p_date: null, p_hour: null }), 'FORBIDDEN');
  const moved = await move({ p_hour: 11 });
  const old = await t.call('ADMIN', 'get_booking', { p_id: a.booking_id });
  assert.strictEqual(old.status, 'CANCELLED');
  assert.strictEqual(old.cancel_reason, `Moved to ${moved.booking_id}`);
  assert.deepStrictEqual([moved.start_hour, moved.facility_id, moved.user_id], [11, 'BSK', '2702000001']);
  const toOther = await move({ p_id: moved.booking_id, p_user: 'D6123' });
  assert.strictEqual(toOther.user_id, 'D6123');
});

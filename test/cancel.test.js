'use strict';
const test = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const time = require('../src/lib/time');
const booking = require('../src/services/booking.service');
const availability = require('../src/services/availability.service');

const DAY = '2026-03-02';
const code = (fn) => { try { fn(); return 'OK'; } catch (e) { return e.code; } };
const book = (actorId, input) => booking.create(h.actor(actorId), { date: DAY, ...input });
const cellState = (fac, hour) => {
  const g = availability.grid(DAY);
  return g.rows.find((r) => r.hour === hour).cells.find((c) => c.facilityId === fac).state;
};

test.beforeEach(() => { h.freshDb(); h.freeze('2026-03-02 05:00'); });
test.afterEach(() => time.resetClock());

test('owner cancels: record kept, slot available again (rule 7)', () => {
  const b = book(h.S1, { facilityId: 'BSK', hour: 9 });
  assert.strictEqual(cellState('BSK', 9), 'BOOKED');
  const c = booking.cancel(h.actor(h.S1), b.booking_id, 'Sick');
  assert.strictEqual(c.status, 'CANCELLED');
  assert.strictEqual(c.cancelled_by, h.S1);
  assert.strictEqual(c.cancel_reason, 'Sick');
  assert.ok(c.cancelled_at);
  assert.strictEqual(cellState('BSK', 9), 'AVAILABLE');
});

test("cannot cancel another user's booking", () => {
  const b = book(h.S1, { facilityId: 'BSK', hour: 9 });
  assert.strictEqual(code(() => booking.cancel(h.actor(h.S2), b.booking_id)), 'FORBIDDEN');
  assert.strictEqual(code(() => booking.cancel(h.actor(h.MANAGER), b.booking_id)), 'FORBIDDEN');
});

test('admin can cancel any booking', () => {
  const b = book(h.S1, { facilityId: 'BSK', hour: 9 });
  assert.strictEqual(booking.cancel(h.actor(h.ADMIN), b.booking_id, 'Event').cancelled_by, h.ADMIN);
});

test('unknown and already cancelled', () => {
  assert.strictEqual(code(() => booking.cancel(h.actor(h.S1), 'BK-000000-XXXX')), 'NOT_FOUND');
  const b = book(h.S1, { facilityId: 'BSK', hour: 9 });
  booking.cancel(h.actor(h.S1), b.booking_id);
  assert.strictEqual(code(() => booking.cancel(h.actor(h.S1), b.booking_id)), 'ALREADY_CANCELLED');
});

test('rule 6: no cancellation once the slot has started, not even by admin', () => {
  const b = book(h.S1, { facilityId: 'BSK', hour: 9 });
  h.freeze('2026-03-02 08:59');
  assert.strictEqual(code(() => booking.cancel(h.actor(h.S1), b.booking_id)), 'OK');
  const b2 = book(h.S2, { facilityId: 'FTS', hour: 9 });
  h.freeze('2026-03-02 09:00');
  assert.strictEqual(code(() => booking.cancel(h.actor(h.S2), b2.booking_id)), 'STARTED');
  assert.strictEqual(code(() => booking.cancel(h.actor(h.ADMIN), b2.booking_id)), 'STARTED');
});

test('cancel then another user books the same slot', () => {
  const b = book(h.S1, { facilityId: 'BSK', hour: 9 });
  assert.strictEqual(code(() => book(h.S2, { facilityId: 'BSK', hour: 9 })), 'SLOT_TAKEN');
  booking.cancel(h.actor(h.S1), b.booking_id);
  const b2 = book(h.S2, { facilityId: 'BSK', hour: 9 });
  assert.strictEqual(b2.status, 'CONFIRMED');
  // and the original user is free again at that time on another court
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'FTS', hour: 9 })), 'OK');
});

test('history tabs split upcoming, past and cancelled', () => {
  const a = book(h.S1, { facilityId: 'BSK', hour: 6 });
  book(h.S1, { facilityId: 'BSK', hour: 12 });
  const c = book(h.S1, { facilityId: 'BSK', hour: 14 });
  booking.cancel(h.actor(h.S1), c.booking_id);
  h.freeze('2026-03-02 10:00');
  assert.deepStrictEqual(booking.listForUser(h.S1, 'past').map((b) => b.booking_id), [a.booking_id]);
  assert.strictEqual(booking.listForUser(h.S1, 'upcoming').length, 1);
  assert.deepStrictEqual(booking.listForUser(h.S1, 'cancelled').map((b) => b.booking_id), [c.booking_id]);
});

test('admin bulk cancel requires a reason and skips started bookings', () => {
  const a = book(h.S1, { facilityId: 'BSK', hour: 6 });
  const b = book(h.S2, { facilityId: 'BSK', hour: 7 });
  const admin = h.actor(h.ADMIN);
  assert.strictEqual(code(() => booking.cancelMany(admin, [a.booking_id], '')), 'INVALID');
  assert.strictEqual(code(() => booking.cancelMany(h.actor(h.S1), [a.booking_id], 'x')), 'FORBIDDEN');
  h.freeze('2026-03-02 06:30');
  const r = booking.cancelMany(admin, [a.booking_id, b.booking_id], 'Maintenance');
  assert.strictEqual(r.cancelled, 1);
  assert.strictEqual(r.skipped.length, 1);
  assert.strictEqual(booking.getBooking(b.booking_id).cancel_reason, 'Maintenance');
});

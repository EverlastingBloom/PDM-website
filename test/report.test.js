'use strict';
// Daily and monthly reports (FR-16, FR-17) on a known fixture.
const test = require('node:test');
const assert = require('node:assert');
const { freshDb, closeTemplate } = require('./db');

const D = '2026-03-10';
let t;

test.beforeEach(async () => {
  t = await freshDb();
  await t.freeze('2026-03-01 05:00');
  const b = (who, fac, hour, date = D) => t.call(who, 'book_slot', { p_facility: fac, p_date: date, p_hour: hour });
  await b('S1', 'BSK', 8);
  await b('S2', 'BSK', 9);
  await b('LECT', 'BSK', 10);
  const x = await b('STAFF', 'BSK', 11);
  await t.call('STAFF', 'cancel_booking', { p_id: x.booking_id, p_reason: 'Meeting' });
  await b('S1', 'FTS', 9);
  await b('S2', 'BDM', 6, '2026-03-20');
  const block = (fac, date, hour, reason) => t.call('ADMIN', 'add_block', { p_date: date, p_facility: fac, p_hour: hour, p_reason: reason });
  await block('VLY', D, 14, 'Net repair');
  await block('VLY', D, 15, 'Net repair');
  await block(null, '2026-03-25', null, 'Campus event');
});
test.afterEach(async () => { await t.close(); });
test.after(closeTemplate);

test('daily report: exact counts and usage', async () => {
  const r = await t.call('MANAGER', 'daily_report', { p_date: D });
  assert.match(r.report_id, /^RP-260301050000-[0-9A-Z]{3}$/);
  assert.strictEqual(r.generated_by, 'Hendra Gunawan');
  const by = Object.fromEntries(r.per_facility.map((f) => [f.facility_id, [f.confirmed, f.total_slots, Number(f.usage)]]));
  assert.deepStrictEqual(by, { BSK: [3, 13, 23.1], FTS: [1, 13, 7.7], VLY: [0, 11, 0], BDM: [0, 13, 0] });
  assert.deepStrictEqual(r.rows.map((x) => [x.start_hour, x.status]),
    [[8, 'CONFIRMED'], [9, 'CONFIRMED'], [9, 'CONFIRMED'], [10, 'CONFIRMED'], [11, 'CANCELLED']]);
  assert.strictEqual(r.rows[0].user_name, 'Andi Pratama');
  assert.strictEqual(r.blocks.length, 2);
});

test('empty day', async () => {
  const r = await t.call('ADMIN', 'daily_report', { p_date: '2026-03-11' });
  assert.deepStrictEqual(r.rows, []);
  assert.ok(r.per_facility.every((f) => f.confirmed === 0 && f.total_slots === 13));
});

test('monthly report: per facility, day, role and hour', async () => {
  const r = await t.call('ADMIN', 'monthly_report', { p_month: '2026-03' });
  const by = Object.fromEntries(r.per_facility.map((f) => [f.facility_id, f]));
  assert.deepStrictEqual([by.BSK.confirmed, by.BSK.cancelled, Number(by.BSK.cancel_rate), by.BSK.capacity, Number(by.BSK.usage)],
    [3, 1, 25, 390, 0.8]);
  assert.deepStrictEqual([by.VLY.confirmed, by.VLY.blocked, by.VLY.capacity], [0, 15, 388]);
  assert.deepStrictEqual([by.FTS.confirmed, by.BDM.confirmed], [1, 1]);
  assert.strictEqual(r.days, 31);
  assert.strictEqual(r.per_day.length, 31);
  const d10 = r.per_day.find((d) => d.date === D);
  assert.deepStrictEqual([d10.counts, d10.total], [[3, 1, 0, 0], 4]);
  assert.deepStrictEqual(r.per_role, [{ role: 'STUDENT', confirmed: 4 }, { role: 'LECTURER', confirmed: 1 }, { role: 'STAFF', confirmed: 0 }]);
  const peak = Object.fromEntries(r.peak.map((p) => [p.hour, p.confirmed]));
  assert.deepStrictEqual([peak[6], peak[8], peak[9], peak[10], peak[18]], [1, 1, 2, 1, 0]);
  assert.strictEqual(r.peak.length, 13);
  assert.strictEqual(await t.code('ADMIN', 'monthly_report', { p_month: '2026-13' }), 'INVALID');
});

test('each report generation is logged', async () => {
  await t.call('MANAGER', 'daily_report', { p_date: D });
  await t.call('ADMIN', 'monthly_report', { p_month: '2026-03' });
  const rows = (await t.db.query(`select report_type, period, (select user_id from profiles where id = generated_by) as who
    from report_log order by generated_at, report_type`)).rows;
  assert.deepStrictEqual(rows.map((x) => [x.report_type, x.period, x.who]), [['DAILY', D, 'M0001'], ['MONTHLY', '2026-03', 'A0001']]);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const time = require('../src/lib/time');
const { getDb } = require('../src/db');
const booking = require('../src/services/booking.service');
const schedule = require('../src/services/schedule.service');
const reports = require('../src/services/report.service');

const D = '2026-03-10';

function fixture() {
  h.freshDb();
  h.freeze('2026-03-01 05:00');
  const b = (who, fac, hour, date = D) => booking.create(h.actor(who), { facilityId: fac, date, hour });
  b(h.S1, 'BSK', 8);
  b(h.S2, 'BSK', 9);
  b(h.LECT, 'BSK', 10);
  const x = b(h.STAFF, 'BSK', 11);
  booking.cancel(h.actor(h.STAFF), x.booking_id, 'Meeting');
  b(h.S1, 'FTS', 9);
  b(h.S2, 'BDM', 6, '2026-03-20');
  const admin = h.actor(h.ADMIN);
  schedule.addBlock(admin, { facility_id: 'VLY', block_date: D, start_hour: 14, reason: 'Net repair' });
  schedule.addBlock(admin, { facility_id: 'VLY', block_date: D, start_hour: 15, reason: 'Net repair' });
  schedule.addBlock(admin, { facility_id: '', block_date: '2026-03-25', start_hour: '', reason: 'Campus event' });
}

test.beforeEach(fixture);
test.afterEach(() => time.resetClock());

test('daily report: exact counts and usage (FR-16)', () => {
  const r = reports.daily(D);
  assert.deepStrictEqual(r.summary, { total: 5, confirmed: 4, cancelled: 1 });
  const by = Object.fromEntries(r.perFacility.map((f) => [f.facility_id, [f.confirmed, f.totalSlots, f.usage]]));
  assert.deepStrictEqual(by, { BSK: [3, 13, 23.1], FTS: [1, 13, 7.7], VLY: [0, 11, 0], BDM: [0, 13, 0] });
  assert.deepStrictEqual(r.totals, { confirmed: 4, totalSlots: 50, usage: 8 });
  assert.deepStrictEqual(r.rows.map((x) => x.start_hour), [8, 9, 9, 10, 11]);
  const row8 = r.grid.find((g) => g.hour === 8);
  assert.strictEqual(row8.cells[0].text, 'Andi Pratama');
  assert.strictEqual(r.grid.find((g) => g.hour === 14).cells[2].closed, true);
  assert.strictEqual(r.empty, false);
});

test('a block reduces TOTAL_SLOTS for that facility only', () => {
  const before = reports.daily(D).perFacility.find((f) => f.facility_id === 'BSK').totalSlots;
  schedule.addBlock(h.actor(h.ADMIN), { facility_id: 'BSK', block_date: D, start_hour: 18, reason: 'Lights' });
  const r = reports.daily(D);
  assert.strictEqual(r.perFacility.find((f) => f.facility_id === 'BSK').totalSlots, before - 1);
  assert.strictEqual(r.perFacility.find((f) => f.facility_id === 'FTS').totalSlots, 13);
});

test('empty day', () => {
  const r = reports.daily('2026-03-11');
  assert.strictEqual(r.empty, true);
  assert.deepStrictEqual(r.summary, { total: 0, confirmed: 0, cancelled: 0 });
  assert.match(reports.dailyCsv(r, 'RP-1'), /No reservations found for 2026-03-11/);
});

test('monthly report per facility, day, role and hour (FR-17)', () => {
  const r = reports.monthly('2026-03');
  const by = Object.fromEntries(r.perFacility.map((f) => [f.facility_id, f]));
  assert.deepStrictEqual([by.BSK.confirmed, by.BSK.cancelled, by.BSK.cancelRate, by.BSK.capacity, by.BSK.usage], [3, 1, 25, 390, 0.8]);
  assert.deepStrictEqual([by.VLY.confirmed, by.VLY.capacity], [0, 388]);
  assert.deepStrictEqual([by.FTS.confirmed, by.BDM.confirmed], [1, 1]);
  assert.strictEqual(r.perDay.length, 31);
  const d10 = r.perDay.find((d) => d.date === D);
  assert.deepStrictEqual([d10.cells, d10.total], [[3, 1, 0, 0], 4]);
  assert.deepStrictEqual(r.perRole, [{ role: 'STUDENT', confirmed: 4 }, { role: 'LECTURER', confirmed: 1 }, { role: 'STAFF', confirmed: 0 }]);
  const peak = Object.fromEntries(r.peak.map((p) => [p.hour, p.confirmed]));
  assert.deepStrictEqual([peak[6], peak[8], peak[9], peak[10], peak[18]], [1, 1, 2, 1, 0]);
  assert.strictEqual(r.peak.length, 13);
  assert.deepStrictEqual(r.totals, { confirmed: 5, cancelled: 1, capacity: 1558, cancelRate: 16.7, usage: 0.3 });
});

test('CSV export is RFC 4180 with a BOM, and generation is logged', async () => {
  const csv = reports.monthlyCsv(reports.monthly('2026-03'), 'RP-X');
  assert.ok(csv.startsWith('﻿'));
  assert.ok(csv.includes('\r\n'));
  assert.match(csv, /Basketball Court,3,1,25,390,0\.8/);
  assert.strictEqual(reports.csvField('a,"b"'), '"a,""b"""');
  assert.strictEqual(reports.csvField('=SUM(A1)'), "'=SUM(A1)");

  const srv = await h.startServer();
  try {
    const m = h.sessionFor(h.MANAGER);
    const html = await (await h.get(srv.base, '/admin/reports/daily?date=2026-03-11', m)).text();
    assert.match(html, /No reservations found for Wed, 11 Mar 2026/);
    const res = await h.get(srv.base, `/admin/reports/daily?date=${D}&format=csv`, m);
    assert.match(res.headers.get('content-type'), /text\/csv/);
    assert.match(res.headers.get('content-disposition'), /daily-report-2026-03-10\.csv/);
    const body = await res.text();
    assert.match(body, /Andi Pratama/);
    const monthly = await (await h.get(srv.base, '/admin/reports/monthly?month=2026-03', m)).text();
    assert.match(monthly, /March 2026/);
    const logged = getDb().prepare('SELECT report_type, period, generated_by FROM report_log ORDER BY rowid').all();
    assert.deepStrictEqual(logged.map((l) => [l.report_type, l.period, l.generated_by]),
      [['DAILY', '2026-03-11', h.MANAGER], ['DAILY', D, h.MANAGER], ['MONTHLY', '2026-03', h.MANAGER]]);
  } finally {
    await srv.close();
  }
});

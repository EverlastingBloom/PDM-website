'use strict';
// GenerateDailyReport / monthly report (FR-16, FR-17, pseudocode §5).
const config = require('../config');
const { getDb } = require('../db');
const time = require('../lib/time');
const ids = require('../lib/ids');
const schedule = require('./schedule.service');
const facilityService = require('./facility.service');

const pct = (num, den) => (den > 0 ? Math.round((num / den) * 1000) / 10 : 0);

/** Number of operating hours closed by blocks for a facility on a date. */
function blockedHours(blocks, facilityId, date, hours) {
  const day = blocks.filter((b) => b.block_date === date);
  if (!day.length) return 0;
  return hours.filter((h) => schedule.findBlock(day, facilityId, h)).length;
}

function daily(date) {
  const db = getDb();
  const hours = schedule.hoursOf();
  const facilities = facilityService.list();
  const blocks = schedule.blocksOn(date);
  const rows = db.prepare(`
    SELECT b.*, u.name AS user_name, u.role AS user_role, f.name AS facility_name
    FROM bookings b JOIN users u ON u.user_id = b.user_id JOIN facilities f ON f.facility_id = b.facility_id
    WHERE b.booking_date = ? ORDER BY b.start_hour, f.sort_order, b.status DESC`).all(date);

  const confirmedRows = rows.filter((r) => r.status === 'CONFIRMED');
  const summary = { total: rows.length, confirmed: confirmedRows.length, cancelled: rows.length - confirmedRows.length };

  const perFacility = facilities.map((f) => {
    const totalSlots = hours.length - blockedHours(blocks, f.facility_id, date, hours);
    const confirmed = confirmedRows.filter((r) => r.facility_id === f.facility_id).length;
    return { facility_id: f.facility_id, name: f.name, status: f.status, confirmed, totalSlots, usage: pct(confirmed, totalSlots) };
  });
  const totalSlots = perFacility.reduce((a, f) => a + f.totalSlots, 0);

  const byKey = new Map(confirmedRows.map((r) => [`${r.facility_id}|${r.start_hour}`, r]));
  const grid = hours.map((h) => ({
    hour: h,
    label: time.slotLabel(h),
    cells: facilities.map((f) => {
      const b = byKey.get(`${f.facility_id}|${h}`);
      if (b) return { text: b.user_name, sub: b.user_id, bookingId: b.booking_id };
      const block = schedule.findBlock(blocks, f.facility_id, h);
      return block ? { closed: true, text: `Closed: ${block.reason}` } : null;
    }),
  }));

  return {
    date, hours, facilities, summary, perFacility, grid, rows,
    totals: { confirmed: summary.confirmed, totalSlots, usage: pct(summary.confirmed, totalSlots) },
    empty: rows.length === 0,
  };
}

function monthly(month) {
  const db = getDb();
  const { first, last, days } = time.monthRange(month);
  const hours = schedule.hoursOf();
  const facilities = facilityService.list();
  const blocks = schedule.blocksBetween(first, last);
  const dates = Array.from({ length: days }, (_, i) => time.addDays(first, i));

  const counts = db.prepare(`
    SELECT f.facility_id, f.name,
           COALESCE(SUM(b.status = 'CONFIRMED'), 0) AS confirmed,
           COALESCE(SUM(b.status = 'CANCELLED'), 0) AS cancelled
    FROM facilities f
    LEFT JOIN bookings b ON b.facility_id = f.facility_id AND b.booking_date BETWEEN ? AND ?
    GROUP BY f.facility_id ORDER BY f.sort_order, f.facility_id`).all(first, last);

  const perFacility = counts.map((c) => {
    const blocked = dates.reduce((a, d) => a + blockedHours(blocks, c.facility_id, d, hours), 0);
    const capacity = hours.length * days - blocked;
    return {
      ...c, blocked, capacity,
      cancelRate: pct(c.cancelled, c.confirmed + c.cancelled),
      usage: pct(c.confirmed, capacity),
    };
  });

  const dayRows = db.prepare(`SELECT booking_date, facility_id, COUNT(*) AS n FROM bookings
    WHERE status = 'CONFIRMED' AND booking_date BETWEEN ? AND ? GROUP BY booking_date, facility_id`).all(first, last);
  const dayMap = new Map(dayRows.map((r) => [`${r.booking_date}|${r.facility_id}`, r.n]));
  const perDay = dates.map((d) => {
    const cells = facilities.map((f) => dayMap.get(`${d}|${f.facility_id}`) || 0);
    return { date: d, weekday: time.weekday(d), cells, total: cells.reduce((a, n) => a + n, 0) };
  });

  const roleRows = db.prepare(`SELECT u.role, COUNT(*) AS n FROM bookings b JOIN users u ON u.user_id = b.user_id
    WHERE b.status = 'CONFIRMED' AND b.booking_date BETWEEN ? AND ? GROUP BY u.role`).all(first, last);
  const perRole = config.HOLDER_ROLES.map((role) => ({ role, confirmed: (roleRows.find((r) => r.role === role) || {}).n || 0 }));

  const hourRows = db.prepare(`SELECT start_hour, COUNT(*) AS n FROM bookings
    WHERE status = 'CONFIRMED' AND booking_date BETWEEN ? AND ? GROUP BY start_hour`).all(first, last);
  const hourSet = new Set([...hours, ...hourRows.map((r) => r.start_hour)]);
  const peak = [...hourSet].sort((a, b) => a - b).map((h) => ({
    hour: h, label: time.slotLabel(h), confirmed: (hourRows.find((r) => r.start_hour === h) || {}).n || 0,
  }));
  const peakMax = Math.max(0, ...peak.map((p) => p.confirmed));

  const confirmed = perFacility.reduce((a, f) => a + f.confirmed, 0);
  const cancelled = perFacility.reduce((a, f) => a + f.cancelled, 0);
  const capacity = perFacility.reduce((a, f) => a + f.capacity, 0);
  return {
    month, first, last, days, facilities, perFacility, perDay, perRole, peak, peakMax,
    totals: { confirmed, cancelled, capacity, cancelRate: pct(cancelled, confirmed + cancelled), usage: pct(confirmed, capacity) },
    empty: confirmed + cancelled === 0,
  };
}

/** Record that a report was generated (Report class: reportID, generatedAt). */
function log(type, period, actor) {
  const id = ids.reportId();
  getDb().prepare('INSERT INTO report_log (report_id, report_type, period, generated_by) VALUES (?, ?, ?, ?)')
    .run(id, type, period, actor.user_id);
  return id;
}

// ---- CSV (RFC 4180, UTF-8 BOM for Excel) ----
function csvField(v) {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@]/.test(s)) s = `'${s}`; // neutralise spreadsheet formulas
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function csv(lines) {
  return '﻿' + lines.map((l) => (l ? l.map(csvField).join(',') : '')).join('\r\n') + '\r\n';
}

function dailyCsv(r, reportId) {
  const lines = [
    ['Daily Facility Usage Report', r.date], ['Report ID', reportId], null,
    ['Total bookings', 'Confirmed', 'Cancelled'], [r.summary.total, r.summary.confirmed, r.summary.cancelled], null,
    ['Facility', 'Confirmed', 'Available slots', 'Usage %'],
    ...r.perFacility.map((f) => [f.name, f.confirmed, f.totalSlots, f.usage]), null,
    ['Time', 'Booking ID', 'Facility', 'User ID', 'Name', 'Role', 'Status', 'Cancelled at (WIB)'],
    ...r.rows.map((b) => [time.slotLabel(b.start_hour), b.booking_id, b.facility_name, b.user_id, b.user_name,
      b.user_role, b.status === 'CONFIRMED' ? 'Booked' : 'Cancelled', time.fmtStamp(b.cancelled_at)]),
  ];
  if (r.empty) lines.push([`No reservations found for ${r.date}`]);
  return csv(lines);
}

function monthlyCsv(r, reportId) {
  return csv([
    ['Monthly Facility Usage Report', r.month], ['Report ID', reportId], null,
    ['Facility', 'Confirmed', 'Cancelled', 'Cancellation rate %', 'Capacity (slots)', 'Usage %'],
    ...r.perFacility.map((f) => [f.name, f.confirmed, f.cancelled, f.cancelRate, f.capacity, f.usage]),
    ['Total', r.totals.confirmed, r.totals.cancelled, r.totals.cancelRate, r.totals.capacity, r.totals.usage], null,
    ['Date', ...r.facilities.map((f) => f.name), 'Total'],
    ...r.perDay.map((d) => [d.date, ...d.cells, d.total]), null,
    ['Role', 'Confirmed'], ...r.perRole.map((x) => [x.role, x.confirmed]), null,
    ['Hour', 'Confirmed'], ...r.peak.map((p) => [p.label, p.confirmed]),
  ]);
}

module.exports = { daily, monthly, log, dailyCsv, monthlyCsv, csvField };

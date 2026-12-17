'use strict';
// IsSlotAvailable / CheckAvailability (FR-03..FR-05, pseudocode §3).
// Availability is always derived from `bookings`; nothing is stored, so it cannot drift.
const { getDb } = require('../db');
const time = require('../lib/time');
const schedule = require('./schedule.service');
const facilityService = require('./facility.service');

const STAFF_VIEW = ['ADMIN', 'MANAGER'];

/**
 * Matrix facilities × hours for one date. Each cell:
 * { state: MAINTENANCE|CLOSED|PASSED|BOOKED|AVAILABLE, yours?, bookingId?, reason?, userName? }
 */
function grid(date, viewer) {
  const db = getDb();
  const sched = schedule.getSchedule();
  const hours = schedule.hoursOf(sched);
  const facilities = facilityService.list();
  const blocks = schedule.blocksOn(date);
  const bookings = db.prepare(`
    SELECT b.booking_id, b.facility_id, b.start_hour, b.user_id, u.name AS user_name
    FROM bookings b JOIN users u ON u.user_id = b.user_id
    WHERE b.booking_date = ? AND b.status = 'CONFIRMED'`).all(date);
  const byKey = new Map(bookings.map((b) => [`${b.facility_id}|${b.start_hour}`, b]));
  const showNames = viewer && STAFF_VIEW.includes(viewer.role);

  const rows = hours.map((hour) => ({
    hour,
    label: time.slotLabel(hour),
    cells: facilities.map((f) => {
      const cell = { facilityId: f.facility_id, hour };
      const block = schedule.findBlock(blocks, f.facility_id, hour);
      const booking = byKey.get(`${f.facility_id}|${hour}`);
      if (f.status === 'MAINTENANCE') cell.state = 'MAINTENANCE';
      else if (block) { cell.state = 'CLOSED'; cell.reason = block.reason; }
      else if (time.isSlotPassed(date, hour)) cell.state = 'PASSED';
      else if (booking) cell.state = 'BOOKED';
      else cell.state = 'AVAILABLE';
      // A passed or closed slot still shows whose booking it was to its owner / staff.
      if (booking && cell.state !== 'MAINTENANCE') {
        if (viewer && booking.user_id === viewer.user_id) { cell.yours = true; cell.bookingId = booking.booking_id; }
        if (showNames) { cell.bookingId = booking.booking_id; cell.userName = booking.user_name; }
        cell.booked = true;
      }
      return cell;
    }),
  }));

  return {
    date,
    openHour: sched.open_hour,
    closeHour: sched.close_hour,
    facilities: facilities.map((f) => ({ id: f.facility_id, name: f.name, status: f.status })),
    rows,
  };
}

/** Single-slot check used by the booking confirm page. */
function isSlotAvailable(facilityId, date, hour) {
  const g = grid(date);
  const row = g.rows.find((r) => r.hour === hour);
  const cell = row && row.cells.find((c) => c.facilityId === facilityId);
  return Boolean(cell && cell.state === 'AVAILABLE');
}

module.exports = { grid, isSlotAvailable };

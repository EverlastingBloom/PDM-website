'use strict';
// Operating schedule and closures (FR-14).
const { getDb, tx } = require('../db');
const time = require('../lib/time');
const { ServiceError } = require('./errors');

function getSchedule() {
  return getDb().prepare('SELECT open_hour, close_hour FROM operating_schedule WHERE id = 1').get();
}

function hoursOf(s = getSchedule()) {
  const out = [];
  for (let h = s.open_hour; h < s.close_hour; h++) out.push(h);
  return out;
}

function toHour(v, name) {
  const n = Number(v);
  if (v === '' || v === undefined || !Number.isInteger(n)) throw new ServiceError('INVALID', `${name} must be a whole hour`);
  return n;
}

/** Upcoming CONFIRMED bookings that fall outside [open, close). */
function bookingsOutside(open, close) {
  const today = time.todayWIB();
  return getDb().prepare(`
    SELECT b.*, u.name AS user_name, f.name AS facility_name FROM bookings b
    JOIN users u ON u.user_id = b.user_id JOIN facilities f ON f.facility_id = b.facility_id
    WHERE b.status = 'CONFIRMED' AND b.booking_date >= ? AND (b.start_hour < ? OR b.start_hour >= ?)
    ORDER BY b.booking_date, b.start_hour`).all(today, open, close)
    .filter((b) => time.isCancellable(b));
}

function updateHours(openHour, closeHour) {
  const open = toHour(openHour, 'Opening hour');
  const close = toHour(closeHour, 'Closing hour');
  if (open < 0 || open > 23 || close < 1 || close > 24) throw new ServiceError('INVALID', 'Hours must be between 00 and 24');
  if (close <= open) throw new ServiceError('INVALID', 'Closing hour must be later than opening hour');
  getDb().prepare('UPDATE operating_schedule SET open_hour = ?, close_hour = ? WHERE id = 1').run(open, close);
  return bookingsOutside(open, close);
}

function listBlocks({ from } = {}) {
  return getDb().prepare(`
    SELECT sb.*, f.name AS facility_name FROM schedule_blocks sb
    LEFT JOIN facilities f ON f.facility_id = sb.facility_id
    WHERE sb.block_date >= ? ORDER BY sb.block_date, sb.start_hour`).all(from || '0000-00-00');
}

function blocksOn(date) {
  return getDb().prepare('SELECT * FROM schedule_blocks WHERE block_date = ?').all(date);
}

function blocksBetween(first, last) {
  return getDb().prepare('SELECT * FROM schedule_blocks WHERE block_date BETWEEN ? AND ?').all(first, last);
}

/** First block that closes facility/date/hour, or undefined. */
function findBlock(blocks, facilityId, hour) {
  return blocks.find((b) => (b.facility_id === null || b.facility_id === facilityId) &&
    (b.start_hour === null || b.start_hour === hour));
}

/** Confirmed, not-yet-started bookings that a block would cover. */
function bookingsUnderBlock({ facility_id, block_date, start_hour }) {
  return getDb().prepare(`
    SELECT b.*, u.name AS user_name, f.name AS facility_name FROM bookings b
    JOIN users u ON u.user_id = b.user_id JOIN facilities f ON f.facility_id = b.facility_id
    WHERE b.status = 'CONFIRMED' AND b.booking_date = ?
      AND (? IS NULL OR b.facility_id = ?) AND (? IS NULL OR b.start_hour = ?)
    ORDER BY b.start_hour, f.sort_order`).all(block_date, facility_id, facility_id, start_hour, start_hour)
    .filter((b) => time.isCancellable(b));
}

function addBlock(actor, input) {
  const facility_id = input.facility_id ? String(input.facility_id) : null;
  const block_date = String(input.block_date || '');
  const start_hour = input.start_hour === '' || input.start_hour === undefined || input.start_hour === null
    ? null : Number(input.start_hour);
  const reason = String(input.reason || '').trim();

  if (!time.isValidDate(block_date)) throw new ServiceError('DATE_INVALID', 'Enter a valid date');
  if (block_date < time.todayWIB()) throw new ServiceError('DATE_INVALID', 'Closures cannot be added to past dates');
  if (!reason) throw new ServiceError('INVALID', 'A reason is required');
  if (reason.length > 200) throw new ServiceError('INVALID', 'Reason is too long (max 200 characters)');
  const s = getSchedule();
  if (start_hour !== null && (!Number.isInteger(start_hour) || start_hour < s.open_hour || start_hour >= s.close_hour)) {
    throw new ServiceError('OUTSIDE_HOURS', 'Choose an hour within operating hours');
  }
  if (facility_id && !getDb().prepare('SELECT 1 FROM facilities WHERE facility_id = ?').get(facility_id)) {
    throw new ServiceError('NOT_FOUND', 'Facility not found');
  }
  const block = { facility_id, block_date, start_hour, reason };
  tx(() => {
    const r = getDb().prepare(`INSERT INTO schedule_blocks (facility_id, block_date, start_hour, reason, created_by)
      VALUES (?, ?, ?, ?, ?)`).run(facility_id, block_date, start_hour, reason, actor.user_id);
    block.block_id = r.lastInsertRowid;
  });
  return { block, affected: bookingsUnderBlock(block) };
}

function removeBlock(blockId) {
  const r = getDb().prepare('DELETE FROM schedule_blocks WHERE block_id = ?').run(Number(blockId));
  if (!r.changes) throw new ServiceError('NOT_FOUND', 'Closure not found', 404);
}

module.exports = {
  getSchedule, hoursOf, updateHours, bookingsOutside, listBlocks, blocksOn, blocksBetween,
  findBlock, bookingsUnderBlock, addBlock, removeBlock,
};

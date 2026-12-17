'use strict';
// BookFacility / CancelBooking (FR-06..FR-12, FR-15, pseudocode §2 and §4).
const config = require('../config');
const { getDb, tx } = require('../db');
const time = require('../lib/time');
const ids = require('../lib/ids');
const schedule = require('./schedule.service');
const { ServiceError } = require('./errors');

const isHolderRole = (role) => config.HOLDER_ROLES.includes(role);

function getBooking(bookingId) {
  return getDb().prepare(`
    SELECT b.*, u.name AS user_name, u.role AS user_role, f.name AS facility_name,
           cb.name AS cancelled_by_name, mb.name AS created_by_name
    FROM bookings b
    JOIN users u ON u.user_id = b.user_id
    JOIN facilities f ON f.facility_id = b.facility_id
    LEFT JOIN users cb ON cb.user_id = b.cancelled_by
    LEFT JOIN users mb ON mb.user_id = b.created_by
    WHERE b.booking_id = ?`).get(String(bookingId || ''));
}

// ---- validation, in pseudocode order (PREPARATION.md §9.3) ----

/** 1. actor role. Returns the user ID the booking is for. */
function assertActor(actor, input) {
  if (!actor) throw new ServiceError('FORBIDDEN', 'Please log in', 401);
  if (actor.role !== 'ADMIN' && !isHolderRole(actor.role)) {
    throw new ServiceError('FORBIDDEN', 'Your role cannot make bookings', 403);
  }
  if (actor.role !== 'ADMIN' && input.userId && input.userId !== actor.user_id) {
    throw new ServiceError('FORBIDDEN', 'You can only book for yourself', 403);
  }
  return actor.role === 'ADMIN' ? String(input.userId || '').trim() : actor.user_id;
}

/** 2. target user (rule 4). */
function validateUser(userId) {
  const user = getDb().prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
  if (!user || user.status !== 'ACTIVE' || !isHolderRole(user.role)) {
    throw new ServiceError('USER_INVALID', 'Only registered students, lecturers and staff can hold a booking');
  }
  return user;
}

/** 3–7. facility, date, hour, passed, closed. */
function validateSlot(input) {
  const db = getDb();
  const facilityId = String(input.facilityId || '');
  const facility = db.prepare('SELECT * FROM facilities WHERE facility_id = ?').get(facilityId);
  if (!facility || facility.status !== 'ACTIVE') {
    throw new ServiceError('FACILITY_UNAVAILABLE', 'Facility not found or currently under maintenance');
  }

  const date = String(input.date || '');
  if (!time.isValidDate(date)) throw new ServiceError('DATE_INVALID', 'Enter a valid booking date');
  const today = time.todayWIB();
  if (date < today) throw new ServiceError('DATE_INVALID', 'Booking date cannot be in the past');
  if (date > time.addDays(today, config.BOOKING_HORIZON_DAYS)) {
    throw new ServiceError('DATE_INVALID', `Bookings can be made up to ${config.BOOKING_HORIZON_DAYS} days ahead`);
  }

  const s = schedule.getSchedule();
  const raw = input.hour;
  const hour = typeof raw === 'number' ? raw : (/^\d{1,2}$/.test(String(raw)) ? Number(raw) : NaN);
  if (!Number.isInteger(hour) || hour < s.open_hour || hour > s.close_hour - 1) {
    throw new ServiceError('OUTSIDE_HOURS',
      `Start time must be between ${time.hourLabel(s.open_hour)} and ${time.hourLabel(s.close_hour - 1)}`);
  }

  if (time.isSlotPassed(date, hour)) throw new ServiceError('SLOT_PASSED', 'This time slot has already passed');

  const block = schedule.findBlock(schedule.blocksOn(date), facilityId, hour);
  if (block) throw new ServiceError('SLOT_CLOSED', `This slot is closed: ${block.reason}`);

  return { facility, date, hour };
}

/** 8. rule 3: one confirmed booking per facility slot. */
function assertFacilityFree({ facility, date, hour }) {
  const taken = getDb().prepare(`SELECT 1 FROM bookings WHERE facility_id = ? AND booking_date = ? AND start_hour = ?
    AND status = 'CONFIRMED'`).get(facility.facility_id, date, hour);
  if (taken) throw new ServiceError('SLOT_TAKEN', 'Sorry, this facility is already booked at that time', 409);
}

/** 9. rule 5: one confirmed booking per user per slot. */
function assertUserFree(actor, user, { date, hour }) {
  const other = getDb().prepare(`SELECT f.name FROM bookings b JOIN facilities f ON f.facility_id = b.facility_id
    WHERE b.user_id = ? AND b.booking_date = ? AND b.start_hour = ? AND b.status = 'CONFIRMED'`)
    .get(user.user_id, date, hour);
  if (other) {
    const who = actor.user_id === user.user_id ? 'You already have' : `${user.name} already has`;
    throw new ServiceError('USER_CONFLICT', `${who} another booking at this time (${other.name})`, 409);
  }
}

/** Dry run for the confirm page: same checks, no insert. Admin's holder is checked on submit. */
function preview(actor, input) {
  const userId = assertActor(actor, input);
  const user = actor.role === 'ADMIN' && !userId ? null : validateUser(userId);
  const slot = validateSlot(input);
  assertFacilityFree(slot);
  if (user) assertUserFree(actor, user, slot);
  return { ...slot, user };
}

function insert(actor, v, bookingId) {
  const db = getDb();
  const stmt = db.prepare(`INSERT INTO bookings (booking_id, user_id, facility_id, booking_date, start_hour, created_by)
    VALUES (?, ?, ?, ?, ?, ?)`);
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = bookingId && attempt === 0 ? bookingId : ids.bookingId(v.date);
    try {
      stmt.run(id, v.user.user_id, v.facility.facility_id, v.date, v.hour, actor.user_id);
      return id;
    } catch (e) {
      if (e.code !== 'SQLITE_CONSTRAINT_UNIQUE' && e.code !== 'SQLITE_CONSTRAINT_PRIMARYKEY') throw e;
      // 10. race lost: map the violated index to the rule
      if (/bookings\.facility_id/.test(e.message)) {
        throw new ServiceError('SLOT_TAKEN', 'Sorry, this facility is already booked at that time', 409);
      }
      if (/bookings\.user_id/.test(e.message)) {
        throw new ServiceError('USER_CONFLICT', 'This user already has another booking at this time', 409);
      }
      // booking_id collision: retry with a new ID
    }
  }
  throw new Error('Could not allocate a booking ID');
}

function createInTx(actor, input, bookingId) {
  const user = validateUser(assertActor(actor, input));
  const slot = validateSlot(input);
  assertFacilityFree(slot);
  assertUserFree(actor, user, slot);
  return insert(actor, { ...slot, user }, bookingId);
}

/** Create a booking. Returns the new booking row. */
function create(actor, input) {
  const id = tx(() => createInTx(actor, input));
  return getBooking(id);
}

function cancelInTx(actor, bookingId, reason) {
  if (!actor) throw new ServiceError('FORBIDDEN', 'Please log in', 401);
  const b = getDb().prepare('SELECT * FROM bookings WHERE booking_id = ?').get(String(bookingId || ''));
  if (!b) throw new ServiceError('NOT_FOUND', 'Booking ID not found', 404);
  if (actor.role !== 'ADMIN' && (b.user_id !== actor.user_id || !isHolderRole(actor.role))) {
    throw new ServiceError('FORBIDDEN', 'You can only cancel your own bookings', 403);
  }
  if (b.status === 'CANCELLED') throw new ServiceError('ALREADY_CANCELLED', 'This booking has already been cancelled', 409);
  if (!time.isCancellable(b)) {
    throw new ServiceError('STARTED', 'Cannot cancel: the scheduled playing time has already started', 409);
  }
  reason = String(reason || '').trim().slice(0, 200) || null;
  getDb().prepare(`UPDATE bookings SET status = 'CANCELLED', cancelled_at = ?, cancelled_by = ?, cancel_reason = ?
    WHERE booking_id = ? AND status = 'CONFIRMED'`)
    .run(new Date(time.now()).toISOString(), actor.user_id, reason, b.booking_id);
  return b.booking_id;
}

/** Cancel a booking (soft delete). The slot becomes available immediately (rule 7). */
function cancel(actor, bookingId, reason) {
  const id = tx(() => cancelInTx(actor, bookingId, reason));
  return getBooking(id);
}

/** Admin bulk cancel (maintenance / closures). Requires a reason. Returns counts. */
function cancelMany(actor, bookingIds, reason) {
  if (!actor || actor.role !== 'ADMIN') throw new ServiceError('FORBIDDEN', 'Administrators only', 403);
  reason = String(reason || '').trim();
  if (!reason) throw new ServiceError('INVALID', 'A reason is required to cancel bookings');
  const list = [].concat(bookingIds || []).filter(Boolean);
  if (!list.length) throw new ServiceError('INVALID', 'No bookings selected');
  const result = { cancelled: 0, skipped: [] };
  tx(() => {
    for (const id of list) {
      try { cancelInTx(actor, id, reason); result.cancelled++; } catch (e) {
        if (!(e instanceof ServiceError)) throw e;
        result.skipped.push(`${id}: ${e.message}`);
      }
    }
  });
  return result;
}

/** Admin "edit" = cancel old + create new, atomically (FR-15). */
function move(actor, bookingId, input) {
  if (!actor || actor.role !== 'ADMIN') throw new ServiceError('FORBIDDEN', 'Administrators only', 403);
  const newId = tx(() => {
    const old = getDb().prepare('SELECT * FROM bookings WHERE booking_id = ?').get(String(bookingId || ''));
    if (!old) throw new ServiceError('NOT_FOUND', 'Booking ID not found', 404);
    const target = {
      userId: input.userId || old.user_id,
      facilityId: input.facilityId || old.facility_id,
      date: input.date || old.booking_date,
      hour: input.hour === undefined || input.hour === '' ? old.start_hour : input.hour,
    };
    if (target.userId === old.user_id && target.facilityId === old.facility_id &&
        target.date === old.booking_date && Number(target.hour) === old.start_hour) {
      throw new ServiceError('UNCHANGED', 'Nothing changed: choose a different facility, date or time');
    }
    const id = ids.bookingId(String(target.date));
    cancelInTx(actor, old.booking_id, `Moved to ${id}`);
    return createInTx(actor, target, id);
  });
  return getBooking(newId);
}

/** Own history, FR-10 tabs. */
function listForUser(userId, tab) {
  const rows = getDb().prepare(`
    SELECT b.*, f.name AS facility_name FROM bookings b JOIN facilities f ON f.facility_id = b.facility_id
    WHERE b.user_id = ? ORDER BY b.booking_date, b.start_hour`).all(userId);
  const now = time.now();
  const started = (b) => now >= time.slotStartsAt(b.booking_date, b.start_hour);
  if (tab === 'cancelled') return rows.filter((b) => b.status === 'CANCELLED').reverse();
  if (tab === 'past') return rows.filter((b) => b.status === 'CONFIRMED' && started(b)).reverse();
  return rows.filter((b) => b.status === 'CONFIRMED' && !started(b));
}

/** Admin search (FR-15). Paginated 50/page, date desc, hour asc. */
function search(filters = {}, page = 1, pageSize = 50) {
  const where = [];
  const args = [];
  if (filters.from && time.isValidDate(filters.from)) { where.push('b.booking_date >= ?'); args.push(filters.from); }
  if (filters.to && time.isValidDate(filters.to)) { where.push('b.booking_date <= ?'); args.push(filters.to); }
  if (filters.facility) { where.push('b.facility_id = ?'); args.push(filters.facility); }
  if (filters.status === 'CONFIRMED' || filters.status === 'CANCELLED') { where.push('b.status = ?'); args.push(filters.status); }
  if (filters.user) {
    where.push('(b.user_id LIKE ? OR u.name LIKE ?)');
    const like = `%${String(filters.user).replace(/[%_]/g, '')}%`;
    args.push(like, like);
  }
  if (filters.id) { where.push('b.booking_id LIKE ?'); args.push(`%${String(filters.id).trim().toUpperCase().replace(/[%_]/g, '')}%`); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const db = getDb();
  const base = `FROM bookings b JOIN users u ON u.user_id = b.user_id JOIN facilities f ON f.facility_id = b.facility_id ${whereSql}`;
  const total = db.prepare(`SELECT COUNT(*) AS n ${base}`).get(...args).n;
  const pages = Math.max(1, Math.ceil(total / pageSize));
  page = Math.min(Math.max(1, Number(page) || 1), pages);
  const rows = db.prepare(`SELECT b.*, u.name AS user_name, u.role AS user_role, f.name AS facility_name ${base}
    ORDER BY b.booking_date DESC, b.start_hour ASC, f.sort_order LIMIT ? OFFSET ?`)
    .all(...args, pageSize, (page - 1) * pageSize);
  return { rows, total, page, pages };
}

module.exports = { preview, create, cancel, cancelMany, move, getBooking, listForUser, search, isHolderRole };

'use strict';
// Manage Sports Facilities (FR-13). No hard delete: MAINTENANCE is the disable path.
const { getDb } = require('../db');
const time = require('../lib/time');
const { ServiceError } = require('./errors');

function list() {
  return getDb().prepare('SELECT * FROM facilities ORDER BY sort_order, facility_id').all();
}

function get(id) {
  return getDb().prepare('SELECT * FROM facilities WHERE facility_id = ?').get(String(id));
}

function cleanName(name) {
  name = String(name || '').trim().replace(/\s+/g, ' ');
  if (!name) throw new ServiceError('INVALID', 'Name is required');
  if (name.length > 60) throw new ServiceError('INVALID', 'Name is too long (max 60 characters)');
  return name;
}

function nameTaken(name, exceptId) {
  return getDb().prepare('SELECT 1 FROM facilities WHERE lower(name) = lower(?) AND facility_id <> ?')
    .get(name, exceptId || '');
}

function add({ facility_id, name }) {
  const id = String(facility_id || '').trim().toUpperCase();
  if (!/^[A-Z]{2,5}$/.test(id)) throw new ServiceError('INVALID', 'Facility code must be 2–5 letters');
  name = cleanName(name);
  if (get(id)) throw new ServiceError('DUPLICATE', `Facility code ${id} already exists`);
  if (nameTaken(name)) throw new ServiceError('DUPLICATE', `A facility named "${name}" already exists`);
  const order = getDb().prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM facilities').get().n;
  getDb().prepare('INSERT INTO facilities (facility_id, name, sort_order) VALUES (?, ?, ?)').run(id, name, order);
  return get(id);
}

function rename(id, name) {
  if (!get(id)) throw new ServiceError('NOT_FOUND', 'Facility not found', 404);
  name = cleanName(name);
  if (nameTaken(name, id)) throw new ServiceError('DUPLICATE', `A facility named "${name}" already exists`);
  getDb().prepare('UPDATE facilities SET name = ? WHERE facility_id = ?').run(name, id);
}

/** Set ACTIVE / MAINTENANCE. Returns upcoming confirmed bookings on that facility. */
function setStatus(id, status) {
  if (!['ACTIVE', 'MAINTENANCE'].includes(status)) throw new ServiceError('INVALID', 'Unknown status');
  if (!get(id)) throw new ServiceError('NOT_FOUND', 'Facility not found', 404);
  getDb().prepare('UPDATE facilities SET status = ? WHERE facility_id = ?').run(status, id);
  return status === 'MAINTENANCE' ? upcomingBookings(id) : [];
}

function upcomingBookings(id) {
  return getDb().prepare(`
    SELECT b.*, u.name AS user_name, f.name AS facility_name FROM bookings b
    JOIN users u ON u.user_id = b.user_id JOIN facilities f ON f.facility_id = b.facility_id
    WHERE b.facility_id = ? AND b.status = 'CONFIRMED' AND b.booking_date >= ?
    ORDER BY b.booking_date, b.start_hour`).all(id, time.todayWIB())
    .filter((b) => time.isCancellable(b));
}

module.exports = { list, get, add, rename, setStatus, upcomingBookings };

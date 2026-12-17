'use strict';
// Helpers shared by EJS views and the JSON API.
const config = require('../config');
const time = require('./time');

const ROLE_LABEL = { STUDENT: 'Student', LECTURER: 'Lecturer', STAFF: 'Staff', MANAGER: 'Facility manager', ADMIN: 'Administrator' };

function canBook(user) {
  return Boolean(user && (user.role === 'ADMIN' || config.HOLDER_ROLES.includes(user.role)));
}

/** Presentation of one availability cell: { cls, text, href?, title } */
function cellView(cell, date, user) {
  const q = `facility=${encodeURIComponent(cell.facilityId)}&date=${date}&hour=${cell.hour}`;
  const isAdmin = user && user.role === 'ADMIN';
  switch (cell.state) {
    case 'AVAILABLE':
      return canBook(user)
        ? { cls: 'c-free', text: 'Book', href: `/book?${q}`, title: `Available, ${time.slotLabel(cell.hour)}` }
        : { cls: 'c-free c-ro', text: 'Available', title: 'Available' };
    case 'BOOKED':
      if (cell.yours) return { cls: 'c-yours', text: `Yours · ${cell.bookingId}`, href: `/bookings/${cell.bookingId}`, title: 'Your booking' };
      if (cell.userName) {
        return { cls: 'c-booked', text: `Booked · ${cell.userName}`, title: `Booked by ${cell.userName}`,
          href: isAdmin ? `/bookings/${cell.bookingId}` : undefined };
      }
      return { cls: 'c-booked', text: 'Booked', title: 'Already booked' };
    case 'PASSED':
      return { cls: 'c-off' + (cell.yours ? ' c-yours-off' : ''), text: cell.yours ? 'Yours · passed' : (cell.booked ? 'Booked · passed' : 'Passed'),
        title: 'This time slot has already passed' };
    case 'CLOSED':
      return { cls: 'c-off', text: 'Closed', title: `Closed: ${cell.reason}` };
    case 'MAINTENANCE':
      return { cls: 'c-off', text: 'Maintenance', title: 'Facility under maintenance' };
    default:
      return { cls: 'c-off', text: '', title: '' };
  }
}

/** Build a query string from an object, skipping empty values. */
function qs(obj) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null && v !== '') p.set(k, v);
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** Only allow same-site relative return paths. */
function safeReturn(p, fallback) {
  return typeof p === 'string' && /^\/(?![/\\])/.test(p) ? p : fallback;
}

/** Integer percentage class for CSS bars (CSP forbids inline styles). */
function barClass(pct) {
  return `w${Math.max(0, Math.min(100, Math.round(Number(pct) || 0)))}`;
}

const statusLabel = (s) => (s === 'CONFIRMED' ? 'Booked' : 'Cancelled');

module.exports = { ROLE_LABEL, canBook, cellView, qs, safeReturn, barClass, statusLabel };

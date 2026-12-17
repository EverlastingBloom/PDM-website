'use strict';
const express = require('express');
const config = require('../config');
const requireAuth = require('../middleware/requireAuth');
const requireRole = require('../middleware/requireRole');
const availability = require('../services/availability.service');
const booking = require('../services/booking.service');
const users = require('../services/user.service');
const time = require('../lib/time');
const view = require('../lib/view');
const { ServiceError } = require('../services/errors');

const router = express.Router();
const BOOKERS = [...config.HOLDER_ROLES, 'ADMIN'];

// ---- Availability grid (FR-03..FR-05) ----
router.get('/availability', requireAuth, (req, res) => {
  const today = time.todayWIB();
  const horizon = time.addDays(today, config.BOOKING_HORIZON_DAYS);
  const staff = ['ADMIN', 'MANAGER'].includes(req.user.role);
  let date = req.query.date;
  let notice = null;
  if (date !== undefined && !time.isValidDate(date)) { notice = 'That date is not valid. Showing today.'; date = today; }
  date = date || today;
  if (!staff && date < today) { notice = 'Past dates cannot be viewed. Showing today.'; date = today; }
  if (!staff && date > horizon) { notice = `Bookings can be made up to ${config.BOOKING_HORIZON_DAYS} days ahead.`; date = horizon; }

  const g = availability.grid(date, req.user);
  const fac = g.facilities.some((f) => f.id === req.query.fac) ? req.query.fac : (g.facilities[0] || {}).id;
  const days = Array.from({ length: 7 }, (_, i) => time.addDays(today, i));
  res.page('availability', {
    title: 'Availability', grid: g, date, today, horizon, staff, notice, fac, days,
    prev: staff || date > today ? time.addDays(date, -1) : null,
    next: staff || date < horizon ? time.addDays(date, 1) : null,
  });
});

// ---- Book (FR-06..FR-09) ----
function bookForm(req, res, input, error, status = 200, code) {
  let slot = null;
  let blocking = error || null;
  try {
    slot = booking.preview(req.user, input);
  } catch (e) {
    if (!(e instanceof ServiceError)) throw e;
    blocking = blocking || e.message;
    code = code || e.code;
  }
  res.page('book', {
    title: 'Confirm booking', input, slot, error: blocking, code,
    holders: req.user.role === 'ADMIN' ? users.holders() : [],
    facilityName: slot ? slot.facility.name : input.facilityId,
  }, status);
}

router.get('/book', requireRole(BOOKERS), (req, res) => {
  bookForm(req, res, { facilityId: req.query.facility, date: req.query.date, hour: req.query.hour, userId: req.query.user || '' });
});

router.post('/book', requireRole(BOOKERS), (req, res, next) => {
  const input = { facilityId: req.body.facility, date: req.body.date, hour: req.body.hour,
    userId: req.user.role === 'ADMIN' ? req.body.user : undefined };
  try {
    const b = booking.create(req.user, input);
    res.flash(`Booking confirmed. Your Booking ID is ${b.booking_id}.`);
    return res.redirect(302, `/bookings/${b.booking_id}`);
  } catch (e) {
    if (!(e instanceof ServiceError)) return next(e);
    return bookForm(req, res, input, e.message, e.status, e.code);
  }
});

// ---- Booking history (FR-10) ----
router.get('/bookings', requireRole(config.HOLDER_ROLES.concat('ADMIN')), (req, res) => {
  if (req.user.role === 'ADMIN') return res.redirect(302, '/admin/bookings');
  const tab = ['upcoming', 'past', 'cancelled'].includes(req.query.tab) ? req.query.tab : 'upcoming';
  res.page('bookings', { title: 'My bookings', tab, rows: booking.listForUser(req.user.user_id, tab) });
});

router.get('/bookings/:id', requireRole(BOOKERS), (req, res) => {
  const b = booking.getBooking(req.params.id);
  if (!b) return res.page('error', { title: 'Not found', status: 404, message: 'Booking ID not found.' }, 404);
  if (req.user.role !== 'ADMIN' && b.user_id !== req.user.user_id) {
    return res.page('error', { title: 'Access denied', status: 403, message: 'You can only view your own bookings.' }, 403);
  }
  const movedTo = b.cancel_reason && /^Moved to (BK-[0-9A-Z-]+)$/.exec(b.cancel_reason);
  res.page('booking-detail', { title: `Booking ${b.booking_id}`, b, cancellable: time.isCancellable(b), movedTo: movedTo && movedTo[1] });
});

// ---- Cancel (FR-10..FR-12) ----
router.post('/bookings/:id/cancel', requireRole(BOOKERS), (req, res, next) => {
  const back = view.safeReturn(req.body.return, `/bookings/${encodeURIComponent(req.params.id)}`);
  try {
    booking.cancel(req.user, req.params.id, req.body.reason);
    res.flash('Cancellation successful. The slot is now available to others.');
  } catch (e) {
    if (!(e instanceof ServiceError)) return next(e);
    if (e.status === 403 || e.status === 404) {
      return res.page('error', { title: e.status === 404 ? 'Not found' : 'Access denied', status: e.status, message: e.message }, e.status);
    }
    res.flash(e.message, 'error');
  }
  return res.redirect(302, back);
});

module.exports = router;

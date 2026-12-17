'use strict';
const express = require('express');
const config = require('../config');
const requireRole = require('../middleware/requireRole');
const { getDb } = require('../db');
const booking = require('../services/booking.service');
const facilities = require('../services/facility.service');
const schedule = require('../services/schedule.service');
const users = require('../services/user.service');
const reports = require('../services/report.service');
const time = require('../lib/time');
const view = require('../lib/view');
const { ServiceError } = require('../services/errors');

const router = express.Router();
const admin = requireRole(['ADMIN']);
const reporters = requireRole(['ADMIN', 'MANAGER']);

/** Wrap a POST handler: ServiceError -> onError(e), anything else -> 500. */
const handle = (fn, onError) => (req, res, next) => {
  try { return fn(req, res); } catch (e) {
    if (!(e instanceof ServiceError)) return next(e);
    return onError(req, res, e);
  }
};

// ---- Overview ----
router.get('/', admin, (req, res) => {
  const db = getDb();
  const today = time.todayWIB();
  const nowWib = time.nowWIB();
  const hourNow = nowWib.getUTCHours();
  const todayRows = db.prepare(`
    SELECT b.*, u.name AS user_name, f.name AS facility_name FROM bookings b
    JOIN users u ON u.user_id = b.user_id JOIN facilities f ON f.facility_id = b.facility_id
    WHERE b.booking_date = ? AND b.status = 'CONFIRMED' ORDER BY b.start_hour, f.sort_order`).all(today);
  res.page('admin/index', {
    title: 'Overview', today,
    counts: {
      today: todayRows.length,
      cancelledToday: db.prepare(`SELECT COUNT(*) n FROM bookings WHERE booking_date = ? AND status = 'CANCELLED'`).get(today).n,
      upcoming: db.prepare(`SELECT COUNT(*) n FROM bookings WHERE booking_date > ? AND status = 'CONFIRMED'`).get(today).n,
    },
    nextHours: todayRows.filter((b) => b.start_hour >= hourNow && b.start_hour < hourNow + 3),
    maintenance: facilities.list().filter((f) => f.status === 'MAINTENANCE'),
    blocks: schedule.listBlocks({ from: today }).slice(0, 5),
  });
});

// ---- Facilities (FR-13) ----
router.get('/facilities', admin, (req, res) => {
  res.page('admin/facilities', { title: 'Facilities', list: facilities.list(), input: {} });
});

router.post('/facilities', admin, handle((req, res) => {
  const f = facilities.add(req.body);
  res.flash(`Facility ${f.name} (${f.facility_id}) added.`);
  res.redirect(302, '/admin/facilities');
}, (req, res, e) => res.page('admin/facilities', { title: 'Facilities', list: facilities.list(), input: req.body, error: e.message }, 422)));

function facilityPage(req, res, extra = {}, status = 200) {
  const f = facilities.get(req.params.id);
  if (!f) return res.page('error', { title: 'Not found', status: 404, message: 'Facility not found.' }, 404);
  res.page('admin/facility', { title: f.name, f, upcoming: facilities.upcomingBookings(f.facility_id), ...extra }, status);
}

router.get('/facilities/:id', admin, (req, res) => facilityPage(req, res));

router.post('/facilities/:id', admin, handle((req, res) => {
  const id = req.params.id;
  if (req.body.action === 'rename') {
    facilities.rename(id, req.body.name);
    res.flash('Facility renamed.');
  } else if (req.body.action === 'status') {
    const affected = facilities.setStatus(id, req.body.status);
    res.flash(req.body.status === 'MAINTENANCE'
      ? `Facility set to maintenance. ${affected.length} upcoming booking${affected.length === 1 ? '' : 's'} still confirmed.`
      : 'Facility is active and bookable again.');
  } else {
    throw new ServiceError('INVALID', 'Unknown action');
  }
  res.redirect(302, `/admin/facilities/${encodeURIComponent(id)}`);
}, (req, res, e) => (e.status === 404
  ? res.page('error', { title: 'Not found', status: 404, message: e.message }, 404)
  : facilityPage(req, res, { error: e.message }, 422))));

// ---- Operating schedule + closures (FR-14) ----
function schedulePage(res, extra = {}, status = 200) {
  const today = time.todayWIB();
  res.page('admin/schedule', {
    title: 'Operating schedule', sched: schedule.getSchedule(), blocks: schedule.listBlocks({ from: today }),
    facilities: facilities.list(), today, blockInput: {}, affected: null, affectedTitle: '', ...extra,
  }, status);
}

router.get('/schedule', admin, (req, res) => schedulePage(res));

router.post('/schedule', admin, handle((req, res) => {
  const outside = schedule.updateHours(req.body.open_hour, req.body.close_hour);
  const s = schedule.getSchedule();
  if (!outside.length) {
    res.flash(`Operating hours set to ${time.hourLabel(s.open_hour)}–${time.hourLabel(s.close_hour)}.`);
    return res.redirect(302, '/admin/schedule');
  }
  return schedulePage(res, {
    notice: `Operating hours set to ${time.hourLabel(s.open_hour)}–${time.hourLabel(s.close_hour)}. ` +
      `${outside.length} upcoming booking${outside.length === 1 ? ' falls' : 's fall'} outside the new hours. They were not cancelled.`,
    affected: outside, affectedTitle: 'Bookings outside the new hours',
  });
}, (req, res, e) => schedulePage(res, { error: e.message, hoursInput: req.body }, 422)));

router.post('/schedule/blocks', admin, handle((req, res) => {
  const { affected } = schedule.addBlock(req.user, req.body);
  if (!affected.length) {
    res.flash('Closure added.');
    return res.redirect(302, '/admin/schedule');
  }
  return schedulePage(res, {
    notice: `Closure added. ${affected.length} confirmed booking${affected.length === 1 ? ' is' : 's are'} inside it and still active.`,
    affected, affectedTitle: 'Bookings inside the new closure',
  });
}, (req, res, e) => schedulePage(res, { error: e.message, blockInput: req.body }, 422)));

router.post('/schedule/blocks/:id/delete', admin, handle((req, res) => {
  schedule.removeBlock(req.params.id);
  res.flash('Closure removed.');
  res.redirect(302, '/admin/schedule');
}, (req, res, e) => { res.flash(e.message, 'error'); res.redirect(302, '/admin/schedule'); }));

// ---- Booking records (FR-15) ----
router.get('/bookings', admin, (req, res) => {
  const filters = {
    from: req.query.from || '', to: req.query.to || '', facility: req.query.facility || '',
    status: req.query.status || '', user: req.query.user || '', id: req.query.id || '',
  };
  const result = booking.search(filters, req.query.page);
  res.page('admin/bookings', { title: 'Booking records', filters, result, facilities: facilities.list() });
});

function bookingForm(req, res, { mode, b, input, error, status = 200 }) {
  res.page('admin/booking-form', {
    title: mode === 'edit' ? `Move booking ${b.booking_id}` : 'New booking',
    mode, b, input, error, holders: users.holders(), facilities: facilities.list(),
    hours: schedule.hoursOf(), today: time.todayWIB(), horizon: time.addDays(time.todayWIB(), config.BOOKING_HORIZON_DAYS),
  }, status);
}

router.get('/bookings/new', admin, (req, res) => {
  bookingForm(req, res, { mode: 'new', input: {
    user: req.query.user || '', facility: req.query.facility || '', date: req.query.date || time.todayWIB(), hour: req.query.hour || '',
  } });
});

router.post('/bookings/new', admin, handle((req, res) => {
  const b = booking.create(req.user, { userId: req.body.user, facilityId: req.body.facility, date: req.body.date, hour: req.body.hour });
  res.flash(`Booking ${b.booking_id} created for ${b.user_name}.`);
  res.redirect(302, `/bookings/${b.booking_id}`);
}, (req, res, e) => bookingForm(req, res, { mode: 'new', input: req.body, error: e.message, status: e.status })));

router.post('/bookings/bulk-cancel', admin, (req, res, next) => {
  const back = view.safeReturn(req.body.return, '/admin/bookings');
  try {
    const r = booking.cancelMany(req.user, req.body.ids, req.body.reason);
    res.flash(`${r.cancelled} booking${r.cancelled === 1 ? '' : 's'} cancelled.` +
      (r.skipped.length ? ` Skipped: ${r.skipped.join('; ')}` : ''));
  } catch (e) {
    if (!(e instanceof ServiceError)) return next(e);
    res.flash(e.message, 'error');
  }
  res.redirect(302, back);
});

function loadBooking(req, res) {
  const b = booking.getBooking(req.params.id);
  if (!b) res.page('error', { title: 'Not found', status: 404, message: 'Booking ID not found.' }, 404);
  return b;
}

router.get('/bookings/:id/edit', admin, (req, res) => {
  const b = loadBooking(req, res);
  if (!b) return;
  const error = b.status !== 'CONFIRMED' ? 'Only confirmed bookings can be moved.'
    : !time.isCancellable(b) ? 'This booking has already started and can no longer be moved.' : null;
  bookingForm(req, res, { mode: 'edit', b, error,
    input: { user: b.user_id, facility: b.facility_id, date: b.booking_date, hour: String(b.start_hour) } });
});

router.post('/bookings/:id/edit', admin, (req, res, next) => {
  const b = loadBooking(req, res);
  if (!b) return;
  try {
    const nb = booking.move(req.user, b.booking_id, { userId: req.body.user, facilityId: req.body.facility, date: req.body.date, hour: req.body.hour });
    res.flash(`Booking moved. ${b.booking_id} was cancelled and replaced by ${nb.booking_id}.`);
    return res.redirect(302, `/bookings/${nb.booking_id}`);
  } catch (e) {
    if (!(e instanceof ServiceError)) return next(e);
    return bookingForm(req, res, { mode: 'edit', b, input: req.body, error: e.message, status: e.status });
  }
});

router.post('/bookings/:id/cancel', admin, (req, res, next) => {
  const back = view.safeReturn(req.body.return, `/bookings/${encodeURIComponent(req.params.id)}`);
  try {
    booking.cancel(req.user, req.params.id, req.body.reason);
    res.flash('Cancellation successful. The slot is now available to others.');
  } catch (e) {
    if (!(e instanceof ServiceError)) return next(e);
    res.flash(e.message, 'error');
  }
  res.redirect(302, back);
});

// ---- Users (rule 4) ----
router.get('/users', admin, (req, res) => {
  const filters = { q: req.query.q || '', role: req.query.role || '', status: req.query.status || '' };
  res.page('admin/users', { title: 'Users', list: users.list(filters), filters });
});

router.get('/users/new', admin, (req, res) => res.page('admin/user-new', { title: 'New user', input: { role: 'STUDENT' } }));

router.post('/users/new', admin, handle((req, res) => {
  const u = users.create(req.body);
  res.flash(`User ${u.user_id} (${u.name}) created.`);
  res.redirect(302, `/admin/users/${encodeURIComponent(u.user_id)}`);
}, (req, res, e) => res.page('admin/user-new', { title: 'New user', input: { ...req.body, password: '' }, error: e.message }, 422)));

function userPage(req, res, extra = {}, status = 200) {
  const u = users.get(req.params.id);
  if (!u) return res.page('error', { title: 'Not found', status: 404, message: 'User not found.' }, 404);
  const recent = getDb().prepare(`SELECT b.*, f.name AS facility_name FROM bookings b JOIN facilities f ON f.facility_id = b.facility_id
    WHERE b.user_id = ? ORDER BY b.booking_date DESC, b.start_hour DESC LIMIT 20`).all(u.user_id);
  const locked = Boolean(u.locked_until && Date.parse(u.locked_until) > time.now());
  res.page('admin/user', { title: u.name, u, locked, recent, ...extra }, status);
}

router.get('/users/:id', admin, (req, res) => userPage(req, res));

router.post('/users/:id', admin, handle((req, res) => {
  const id = req.params.id;
  if (req.body.action === 'status') {
    users.setStatus(req.user, id, req.body.status);
    res.flash(req.body.status === 'ACTIVE' ? 'Account activated.' : 'Account deactivated. Existing bookings were kept.');
  } else if (req.body.action === 'reset') {
    users.resetPassword(id, req.body.password);
    res.flash('Password reset. The user must log in again.');
  } else if (req.body.action === 'unlock') {
    users.unlock(id);
    res.flash('Account unlocked.');
  } else {
    throw new ServiceError('INVALID', 'Unknown action');
  }
  res.redirect(302, `/admin/users/${encodeURIComponent(id)}`);
}, (req, res, e) => (e.status === 404
  ? res.page('error', { title: 'Not found', status: 404, message: e.message }, 404)
  : userPage(req, res, { error: e.message }, 422))));

// ---- Reports (FR-16, FR-17) ----
function sendCsv(res, name, body) {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  res.send(body);
}

router.get('/reports/daily', reporters, (req, res) => {
  const date = time.isValidDate(req.query.date) ? req.query.date : time.todayWIB();
  const r = reports.daily(date);
  const reportId = reports.log('DAILY', date, req.user);
  if (req.query.format === 'csv') return sendCsv(res, `daily-report-${date}.csv`, reports.dailyCsv(r, reportId));
  res.page('admin/reports-daily', { title: 'Daily report', r, reportId, date,
    error: req.query.date && !time.isValidDate(req.query.date) ? 'That date is not valid. Showing today.' : null });
});

router.get('/reports/monthly', reporters, (req, res) => {
  const month = time.isValidMonth(req.query.month) ? req.query.month : time.currentMonthWIB();
  const r = reports.monthly(month);
  const reportId = reports.log('MONTHLY', month, req.user);
  if (req.query.format === 'csv') return sendCsv(res, `monthly-report-${month}.csv`, reports.monthlyCsv(r, reportId));
  const [y, m] = month.split('-').map(Number);
  const shift = (d) => { const t = new Date(Date.UTC(y, m - 1 + d, 1)); return `${t.getUTCFullYear()}-${time.pad(t.getUTCMonth() + 1)}`; };
  res.page('admin/reports-monthly', { title: 'Monthly report', r, reportId, month, prevMonth: shift(-1), nextMonth: shift(1),
    error: req.query.month && !time.isValidMonth(req.query.month) ? 'That month is not valid. Showing this month.' : null });
});

module.exports = router;

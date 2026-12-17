'use strict';
// WIB clock and slot math (NFR-13). Independent of the server's TZ:
// all "local" values are computed by shifting UTC by TZ_OFFSET_MINUTES.
const config = require('../config');

const OFFSET_MS = config.TZ_OFFSET_MINUTES * 60000;
let clock = () => Date.now();

function setClock(fn) { clock = fn; }
function resetClock() { clock = () => Date.now(); }
function now() { return clock(); }

const pad = (n) => String(n).padStart(2, '0');

/** Date whose getUTC*() fields read as WIB wall-clock time. */
function nowWIB(ms = now()) { return new Date(ms + OFFSET_MS); }

function fmtDate(d) {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

function todayWIB() { return fmtDate(nowWIB()); }

function isValidDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function isValidMonth(s) {
  return typeof s === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(s);
}

function addDays(dateStr, n) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return fmtDate(new Date(Date.UTC(y, m - 1, d + n)));
}

/** Absolute instant (ms) at which slot `hour` on WIB date `dateStr` starts. */
function slotStartsAt(dateStr, hour) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Date.UTC(y, m - 1, d, hour) - OFFSET_MS;
}

function isSlotPassed(dateStr, hour) { return now() >= slotStartsAt(dateStr, hour); }

function isCancellable(b) {
  return b.status === 'CONFIRMED' && now() < slotStartsAt(b.booking_date, b.start_hour);
}

function hourLabel(h) { return `${pad(h)}:00`; }
function slotLabel(h) { return `${pad(h)}:00–${pad(h + 1)}:00`; }

function monthRange(month) {
  const [y, m] = month.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { first: `${month}-01`, last: `${month}-${pad(days)}`, days };
}

function currentMonthWIB() { return todayWIB().slice(0, 7); }

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];

function weekday(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return DAY_NAMES[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}

/** "Thu, 17 Dec 2026" */
function longDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return `${weekday(dateStr)}, ${d} ${MONTH_NAMES[m - 1].slice(0, 3)} ${y}`;
}

function monthLabel(month) {
  const [y, m] = month.split('-').map(Number);
  return `${MONTH_NAMES[m - 1]} ${y}`;
}

/** ISO UTC timestamp -> "2026-12-17 14:05" in WIB. */
function fmtStamp(iso) {
  if (!iso) return '';
  const d = nowWIB(Date.parse(iso));
  return `${fmtDate(d)} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

module.exports = {
  setClock, resetClock, now, nowWIB, todayWIB, fmtDate, isValidDate, isValidMonth, addDays,
  slotStartsAt, isSlotPassed, isCancellable, hourLabel, slotLabel, monthRange,
  currentMonthWIB, weekday, longDate, monthLabel, fmtStamp, pad,
};

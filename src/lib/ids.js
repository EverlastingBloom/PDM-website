'use strict';
const crypto = require('node:crypto');
const time = require('./time');

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

function randomBase32(n) {
  const bytes = crypto.randomBytes(n);
  let s = '';
  for (let i = 0; i < n; i++) s += CROCKFORD[bytes[i] & 31];
  return s;
}

/** BK-YYMMDD-XXXX, YYMMDD = booking date. */
function bookingId(dateStr) {
  return `BK-${dateStr.slice(2).replace(/-/g, '')}-${randomBase32(4)}`;
}

/** RP-YYMMDDHHMMSS-XXX, generation time in WIB. */
function reportId() {
  const d = time.nowWIB();
  const p = time.pad;
  const stamp = `${String(d.getUTCFullYear()).slice(2)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
    `${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`;
  return `RP-${stamp}-${randomBase32(3)}`;
}

module.exports = { bookingId, reportId, randomBase32 };

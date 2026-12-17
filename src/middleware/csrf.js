'use strict';
const session = require('../lib/session');

/** Every state-changing request must carry the per-session (or pre-login) token. */
module.exports = function csrf(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const expected = req.session ? req.session.csrf : session.preToken(req.cookies[session.PRE_COOKIE] || '');
  const sent = req.body && req.body._csrf;
  const seeded = req.session || req.cookies[session.PRE_COOKIE];
  if (seeded && session.safeEqual(sent, expected)) return next();
  return res.page('error', { title: 'Session expired', status: 403,
    message: 'This form has expired. Go back, reload the page and try again.' }, 403);
};

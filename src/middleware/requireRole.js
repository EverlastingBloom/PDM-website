'use strict';
// Role gate on every route (NFR-01). Services re-check; hidden links are cosmetic only.

module.exports = function requireRole(roles) {
  return function (req, res, next) {
    if (!req.user) return res.redirect(302, '/login');
    if (roles.includes(req.user.role)) return next();
    if (req.originalUrl.startsWith('/api/')) return res.status(403).json({ error: 'FORBIDDEN' });
    return res.page('error', { title: 'Access denied', status: 403,
      message: 'You do not have permission to open this page.' }, 403);
  };
};

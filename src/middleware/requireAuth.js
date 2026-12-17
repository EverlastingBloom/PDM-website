'use strict';

module.exports = function requireAuth(req, res, next) {
  if (req.user) return next();
  if (req.path.startsWith('/api/') || req.originalUrl.startsWith('/api/')) {
    return res.status(401).json({ error: 'UNAUTHENTICATED', message: 'Please log in' });
  }
  return res.redirect(302, '/login');
};

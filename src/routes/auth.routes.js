'use strict';
const express = require('express');
const auth = require('../services/auth.service');
const session = require('../lib/session');
const { ServiceError } = require('../services/errors');

const router = express.Router();

router.get('/', (req, res) => res.redirect(302, req.user ? auth.homePathFor(req.user.role) : '/login'));

router.get('/login', (req, res) => {
  if (req.user) return res.redirect(302, auth.homePathFor(req.user.role));
  res.page('login', { title: 'Log in', userId: '' });
});

router.post('/login', (req, res, next) => {
  try {
    const user = auth.login(req.body.user_id, req.body.password);
    if (req.session) session.destroy(res, req.session.token);
    session.create(res, user.user_id);
    return res.redirect(302, auth.homePathFor(user.role));
  } catch (e) {
    if (!(e instanceof ServiceError)) return next(e);
    return res.page('login', { title: 'Log in', userId: String(req.body.user_id || '').slice(0, 40), error: e.message, code: e.code }, e.status);
  }
});

router.post('/logout', (req, res) => {
  session.destroy(res, req.session && req.session.token);
  res.redirect(302, '/login');
});

module.exports = router;

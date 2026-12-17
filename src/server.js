'use strict';
const path = require('node:path');
const express = require('express');
const config = require('./config');
const time = require('./lib/time');
const view = require('./lib/view');
const session = require('./lib/session');
const csrf = require('./middleware/csrf');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('views', path.join(__dirname, 'views'));
  app.set('view engine', 'ejs');
  if (config.IS_PROD) app.set('trust proxy', 1);

  // 1. security headers
  app.use((req, res, next) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    next();
  });

  // 2. static
  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: config.IS_PROD ? '1d' : 0 }));

  // 3. body
  app.use(express.urlencoded({ extended: false, limit: '10kb' }));

  // page renderer: view inside layout
  app.use((req, res, next) => {
    res.page = (name, locals = {}, status = 200) => {
      const data = { ...res.locals, ...locals };
      app.render(name, data, (err, body) => {
        if (err) return next(err);
        app.render('layout', { ...data, body }, (err2, html) => {
          if (err2) return next(err2);
          res.status(status).type('html').send(html);
        });
      });
    };
    next();
  });

  // 4. session loader
  app.use((req, res, next) => {
    req.cookies = session.parseCookies(req.headers.cookie);
    const s = session.load(req.cookies[session.COOKIE]);
    if (s) { req.session = s; req.user = s.user; } else if (req.cookies[session.COOKIE]) session.clearCookie(res);
    res.locals.user = req.user || null;
    res.locals.csrf = s ? s.csrf : session.ensurePreSeed(req, res);
    res.locals.flash = req.method === 'GET' && s ? session.takeFlash(s) : null;
    res.locals.path = req.path;
    res.locals.time = time;
    res.locals.view = view;
    res.locals.config = config;
    res.locals.error = null;
    res.flash = (message, type = 'ok') => { if (req.session) session.setFlash(req.session.token, message, type); };
    next();
  });

  // 5. CSRF on POST
  app.use(csrf);

  // 6. routes
  app.use(require('./routes/auth.routes'));
  app.use('/api', require('./routes/api.routes'));
  app.use(require('./routes/user.routes'));
  app.use('/admin', require('./routes/admin.routes'));

  // 7. 404
  app.use((req, res) => res.page('error', { title: 'Not found', status: 404, message: 'That page does not exist.' }, 404));

  // 8. errors
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err.type === 'entity.too.large') {
      return res.status(413).type('text').send('Request too large');
    }
    console.error(err);
    const message = config.IS_PROD ? 'Something went wrong. Please try again.' : String(err.stack || err);
    if (res.headersSent) return res.end();
    try {
      return res.page('error', { title: 'Server error', status: 500, message }, 500);
    } catch {
      return res.status(500).type('text').send('Server error');
    }
  });

  return app;
}

if (require.main === module) {
  const { getDb } = require('./db');
  getDb();
  createApp().listen(config.PORT, () => {
    console.log(`BINUS Sports Hall booking running on http://localhost:${config.PORT}`);
  });
}

module.exports = { createApp };

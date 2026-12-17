'use strict';
// Shared test setup: fresh in-memory DB, frozen WIB clock, in-process server.
const { openDb, setDb, getDb } = require('../src/db');
const { seedBase } = require('../src/db/seed');
const time = require('../src/lib/time');
const crypto = require('node:crypto');

function freshDb() {
  const db = setDb(openDb(':memory:'));
  seedBase(db);
  return db;
}

/** Freeze "now" at a WIB wall-clock time, e.g. freeze('2026-03-02 05:59'). */
function freeze(wib) {
  const ms = Date.parse(wib.replace(' ', 'T') + ':00+07:00');
  if (Number.isNaN(ms)) throw new Error(`bad time ${wib}`);
  time.setClock(() => ms);
  return ms;
}

function advance(minutes) {
  const ms = time.now() + minutes * 60000;
  time.setClock(() => ms);
}

function actor(userId) {
  const u = getDb().prepare('SELECT user_id, name, role FROM users WHERE user_id = ?').get(userId);
  if (!u) throw new Error(`no user ${userId}`);
  return u;
}

const ADMIN = 'A0001', MANAGER = 'M0001', S1 = '2702000001', S2 = '2702000002', LECT = 'D6123', STAFF = 'S1001', INACTIVE = '2702000099';

/** Add a holder user directly (no password needed for service/HTTP tests). */
function addUser(userId, role = 'STUDENT', status = 'ACTIVE') {
  getDb().prepare(`INSERT INTO users (user_id, name, role, status, password_hash) VALUES (?, ?, ?, ?, 'x')`)
    .run(userId, `User ${userId}`, role, status);
  return userId;
}

/** Create a session row directly and return { cookie, csrf }. */
function sessionFor(userId) {
  const token = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(32).toString('hex');
  const expires = new Date(time.now() + 3600e3).toISOString();
  getDb().prepare('INSERT INTO sessions (token, user_id, csrf, expires_at) VALUES (?, ?, ?, ?)').run(token, userId, csrf, expires);
  return { cookie: `sid=${token}`, csrf };
}

async function startServer() {
  const { createApp } = require('../src/server');
  const app = createApp();
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base, close: () => new Promise((r) => { server.close(r); server.closeAllConnections(); }) };
}

function form(obj) {
  return new URLSearchParams(obj).toString();
}

async function post(base, path, sess, body) {
  return fetch(base + path, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: sess ? sess.cookie : '' },
    body: form({ ...(sess ? { _csrf: sess.csrf } : {}), ...body }),
  });
}

async function get(base, path, sess) {
  return fetch(base + path, { redirect: 'manual', headers: { Cookie: sess ? sess.cookie : '' } });
}

module.exports = {
  freshDb, freeze, advance, actor, addUser, sessionFor, startServer, post, get, form,
  ADMIN, MANAGER, S1, S2, LECT, STAFF, INACTIVE,
};

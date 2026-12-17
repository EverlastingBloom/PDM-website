'use strict';
// Sessions stored in the `sessions` table; HttpOnly SameSite=Lax cookie (NFR-02).
const crypto = require('node:crypto');
const config = require('../config');
const { getDb } = require('../db');
const time = require('./time');

const COOKIE = 'sid';
const PRE_COOKIE = 'pre'; // anonymous CSRF seed for the login form

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k || k in out) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed */ }
  }
  return out;
}

function cookieAttrs(maxAgeSec) {
  return `; Path=/; HttpOnly; SameSite=Lax${config.IS_PROD ? '; Secure' : ''}` +
    (maxAgeSec === undefined ? '' : `; Max-Age=${maxAgeSec}`);
}

function appendCookie(res, value) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', [].concat(prev || [], value));
}

const random = (n = 32) => crypto.randomBytes(n).toString('hex');

function create(res, userId) {
  const db = getDb();
  const token = random();
  const csrf = random();
  const expires = new Date(time.now() + config.SESSION_TTL_HOURS * 3600e3).toISOString();
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(new Date(time.now()).toISOString());
  db.prepare('INSERT INTO sessions (token, user_id, csrf, expires_at) VALUES (?, ?, ?, ?)').run(token, userId, csrf, expires);
  appendCookie(res, `${COOKIE}=${token}${cookieAttrs(config.SESSION_TTL_HOURS * 3600)}`);
  return { token, csrf };
}

/** Returns { token, csrf, flash, user } or null. */
function load(token) {
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return null;
  const row = getDb().prepare(`
    SELECT s.token, s.csrf, s.expires_at, s.flash, u.user_id, u.name, u.role, u.status
    FROM sessions s JOIN users u ON u.user_id = s.user_id WHERE s.token = ?`).get(token);
  if (!row || Date.parse(row.expires_at) <= time.now() || row.status !== 'ACTIVE') return null;
  return {
    token: row.token, csrf: row.csrf, flash: row.flash,
    user: { user_id: row.user_id, name: row.name, role: row.role },
  };
}

function destroy(res, token) {
  if (token) getDb().prepare('DELETE FROM sessions WHERE token = ?').run(token);
  appendCookie(res, `${COOKIE}=${cookieAttrs(0)}`);
}

function clearCookie(res) { appendCookie(res, `${COOKIE}=${cookieAttrs(0)}`); }

function setFlash(token, message, type = 'ok') {
  getDb().prepare('UPDATE sessions SET flash = ? WHERE token = ?').run(JSON.stringify({ type, message }), token);
}

function takeFlash(session) {
  if (!session || !session.flash) return null;
  getDb().prepare('UPDATE sessions SET flash = NULL WHERE token = ?').run(session.token);
  try { return JSON.parse(session.flash); } catch { return null; }
}

// ---- anonymous CSRF (login form): token = HMAC(secret, pre-cookie) ----
function preToken(seed) {
  return crypto.createHmac('sha256', config.SESSION_SECRET).update(String(seed)).digest('hex');
}

function ensurePreSeed(req, res) {
  let seed = req.cookies[PRE_COOKIE];
  if (!seed || !/^[0-9a-f]{32}$/.test(seed)) {
    seed = random(16);
    req.cookies[PRE_COOKIE] = seed;
    appendCookie(res, `${PRE_COOKIE}=${seed}${cookieAttrs()}`);
  }
  return preToken(seed);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

module.exports = {
  COOKIE, PRE_COOKIE, parseCookies, create, load, destroy, clearCookie, setFlash, takeFlash,
  preToken, ensurePreSeed, safeEqual,
};

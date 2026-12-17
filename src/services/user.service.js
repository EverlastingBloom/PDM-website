'use strict';
// Manage Users (rule 4: only registered users may book; no self-registration).
const config = require('../config');
const { getDb } = require('../db');
const { hashPassword } = require('../lib/password');
const time = require('../lib/time');
const { ServiceError } = require('./errors');

const COLS = 'user_id, name, role, status, failed_attempts, locked_until, created_at';

function list({ q, role, status } = {}) {
  const where = [], args = [];
  if (q) { where.push('(user_id LIKE ? OR name LIKE ?)'); const l = `%${String(q).replace(/[%_]/g, '')}%`; args.push(l, l); }
  if (config.ROLES.includes(role)) { where.push('role = ?'); args.push(role); }
  if (status === 'ACTIVE' || status === 'INACTIVE') { where.push('status = ?'); args.push(status); }
  return getDb().prepare(`SELECT ${COLS} FROM users ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
    ORDER BY CASE role WHEN 'ADMIN' THEN 0 WHEN 'MANAGER' THEN 1 ELSE 2 END, name`).all(...args)
    .map((u) => ({ ...u, locked: Boolean(u.locked_until && Date.parse(u.locked_until) > time.now()) }));
}

function get(userId) {
  return getDb().prepare(`SELECT ${COLS} FROM users WHERE user_id = ?`).get(String(userId));
}

/** Active users who may hold a booking (for the admin "book on behalf" selector). */
function holders() {
  return getDb().prepare(`SELECT user_id, name, role FROM users WHERE status = 'ACTIVE'
    AND role IN ('STUDENT','LECTURER','STAFF') ORDER BY name`).all();
}

function checkPassword(pw) {
  pw = String(pw || '');
  if (pw.length < 8) throw new ServiceError('INVALID', 'Password must be at least 8 characters');
  if (pw.length > 128) throw new ServiceError('INVALID', 'Password is too long');
  return pw;
}

function create({ user_id, name, role, password }) {
  user_id = String(user_id || '').trim();
  name = String(name || '').trim().replace(/\s+/g, ' ');
  if (!/^[A-Za-z0-9]{3,20}$/.test(user_id)) throw new ServiceError('INVALID', 'User ID must be 3–20 letters or digits (NIM / NIP)');
  if (!name || name.length > 80) throw new ServiceError('INVALID', 'Name is required (max 80 characters)');
  if (!config.ROLES.includes(role)) throw new ServiceError('INVALID', 'Choose a role');
  const pw = checkPassword(password);
  if (get(user_id)) throw new ServiceError('DUPLICATE', `User ID ${user_id} already exists`);
  getDb().prepare('INSERT INTO users (user_id, name, role, password_hash) VALUES (?, ?, ?, ?)')
    .run(user_id, name, role, hashPassword(pw));
  return get(user_id);
}

function setStatus(actor, userId, status) {
  if (!['ACTIVE', 'INACTIVE'].includes(status)) throw new ServiceError('INVALID', 'Unknown status');
  if (!get(userId)) throw new ServiceError('NOT_FOUND', 'User not found', 404);
  if (actor.user_id === userId && status === 'INACTIVE') throw new ServiceError('INVALID', 'You cannot deactivate your own account');
  const db = getDb();
  db.prepare('UPDATE users SET status = ? WHERE user_id = ?').run(status, userId);
  if (status === 'INACTIVE') db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

function resetPassword(userId, password) {
  if (!get(userId)) throw new ServiceError('NOT_FOUND', 'User not found', 404);
  const pw = checkPassword(password);
  const db = getDb();
  db.prepare('UPDATE users SET password_hash = ?, failed_attempts = 0, locked_until = NULL WHERE user_id = ?')
    .run(hashPassword(pw), userId);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

function unlock(userId) {
  if (!get(userId)) throw new ServiceError('NOT_FOUND', 'User not found', 404);
  getDb().prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE user_id = ?').run(userId);
}

module.exports = { list, get, holders, create, setStatus, resetPassword, unlock };

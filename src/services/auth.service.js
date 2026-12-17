'use strict';
// UserLogin module (FR-01, pseudocode §1).
const config = require('../config');
const { getDb } = require('../db');
const { verifyPassword } = require('../lib/password');
const time = require('../lib/time');
const { ServiceError } = require('./errors');

const INVALID_MSG = 'Invalid User ID or Password';

function login(userId, password) {
  userId = String(userId || '').trim();
  password = String(password || '');
  if (!userId || !password) throw new ServiceError('EMPTY', 'User ID and Password cannot be empty');

  const db = getDb();
  const user = db.prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
  if (!user) throw new ServiceError('INVALID', INVALID_MSG, 401);

  const now = time.now();
  if (user.locked_until && Date.parse(user.locked_until) > now) {
    const mins = Math.ceil((Date.parse(user.locked_until) - now) / 60000);
    throw new ServiceError('LOCKED', `Too many failed attempts. Try again in ${mins} minute${mins === 1 ? '' : 's'}`, 429);
  }

  if (!verifyPassword(password, user.password_hash)) {
    const attempts = user.failed_attempts + 1;
    if (attempts >= config.MAX_LOGIN_ATTEMPTS) {
      const until = new Date(now + config.LOCKOUT_MINUTES * 60000).toISOString();
      db.prepare('UPDATE users SET failed_attempts = 0, locked_until = ? WHERE user_id = ?').run(until, user.user_id);
      throw new ServiceError('LOCKED',
        `Too many failed attempts. Try again in ${config.LOCKOUT_MINUTES} minutes`, 429);
    }
    db.prepare('UPDATE users SET failed_attempts = ?, locked_until = NULL WHERE user_id = ?').run(attempts, user.user_id);
    throw new ServiceError('INVALID', `${INVALID_MSG}. Attempts left: ${config.MAX_LOGIN_ATTEMPTS - attempts}`, 401);
  }

  if (user.status !== 'ACTIVE') {
    throw new ServiceError('INACTIVE', 'Your account is inactive. Please contact the administrator', 403);
  }

  db.prepare('UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE user_id = ?').run(user.user_id);
  return publicUser(user);
}

function publicUser(u) {
  return { user_id: u.user_id, name: u.name, role: u.role, status: u.status };
}

function homePathFor(role) {
  if (role === 'ADMIN') return '/admin';
  if (role === 'MANAGER') return '/admin/reports/daily';
  return '/availability';
}

module.exports = { login, homePathFor, publicUser };

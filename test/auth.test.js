'use strict';
const test = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const time = require('../src/lib/time');
const auth = require('../src/services/auth.service');
const { getDb } = require('../src/db');

const code = (fn) => { try { fn(); return 'OK'; } catch (e) { return e.code; } };

test.beforeEach(() => { h.freshDb(); h.freeze('2026-03-02 08:00'); });
test.afterEach(() => time.resetClock());

test('empty fields', () => {
  assert.strictEqual(code(() => auth.login('', 'x')), 'EMPTY');
  assert.strictEqual(code(() => auth.login('2702000001', '')), 'EMPTY');
});

test('unknown user gives the same message as a wrong password', () => {
  let a, b;
  try { auth.login('nobody', 'student123'); } catch (e) { a = e; }
  try { auth.login(h.S1, 'wrong-pass'); } catch (e) { b = e; }
  assert.strictEqual(a.code, 'INVALID');
  assert.strictEqual(b.code, 'INVALID');
  assert.ok(b.message.startsWith(a.message));
});

test('correct password logs in and returns role', () => {
  const u = auth.login(h.S1, 'student123');
  assert.strictEqual(u.role, 'STUDENT');
  assert.strictEqual(auth.homePathFor('ADMIN'), '/admin');
  assert.strictEqual(auth.homePathFor('MANAGER'), '/admin/reports/daily');
});

test('three wrong passwords lock the account for 15 minutes', () => {
  assert.throws(() => auth.login(h.S1, 'bad1'), /Attempts left: 2/);
  assert.throws(() => auth.login(h.S1, 'bad2'), /Attempts left: 1/);
  assert.strictEqual(code(() => auth.login(h.S1, 'bad3')), 'LOCKED');
  // correct password while locked
  assert.strictEqual(code(() => auth.login(h.S1, 'student123')), 'LOCKED');
  h.advance(14);
  assert.strictEqual(code(() => auth.login(h.S1, 'student123')), 'LOCKED');
  h.advance(1);
  assert.strictEqual(code(() => auth.login(h.S1, 'student123')), 'OK');
  const u = getDb().prepare('SELECT failed_attempts, locked_until FROM users WHERE user_id = ?').get(h.S1);
  assert.deepStrictEqual(u, { failed_attempts: 0, locked_until: null });
});

test('a successful login resets the failure counter', () => {
  assert.throws(() => auth.login(h.S1, 'bad1'));
  assert.throws(() => auth.login(h.S1, 'bad2'));
  auth.login(h.S1, 'student123');
  assert.throws(() => auth.login(h.S1, 'bad3'), /Attempts left: 2/);
});

test('inactive account cannot log in', () => {
  assert.strictEqual(code(() => auth.login(h.INACTIVE, 'student123')), 'INACTIVE');
});

test('passwords are stored as salted scrypt hashes', () => {
  const rows = getDb().prepare('SELECT password_hash FROM users WHERE user_id IN (?, ?)').all(h.S1, h.S2);
  for (const r of rows) {
    assert.ok(r.password_hash.startsWith('scrypt$'));
    assert.ok(!r.password_hash.includes('student123'));
  }
  // same password, different salt
  assert.notStrictEqual(rows[0].password_hash, rows[1].password_hash);
});

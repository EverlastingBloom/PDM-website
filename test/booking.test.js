'use strict';
const test = require('node:test');
const assert = require('node:assert');
const h = require('./helpers');
const time = require('../src/lib/time');
const { getDb } = require('../src/db');
const booking = require('../src/services/booking.service');
const schedule = require('../src/services/schedule.service');
const facilities = require('../src/services/facility.service');
const availability = require('../src/services/availability.service');

const DAY = '2026-03-02';
const code = (fn) => { try { fn(); return 'OK'; } catch (e) { return e.code; } };
const book = (actorId, input) => booking.create(h.actor(actorId), { date: DAY, ...input });

test.beforeEach(() => { h.freshDb(); h.freeze('2026-03-02 05:00'); });
test.afterEach(() => time.resetClock());

test('happy path returns a confirmed booking with an ID (FR-09)', () => {
  const b = book(h.S1, { facilityId: 'BSK', hour: 6 });
  assert.match(b.booking_id, /^BK-260302-[0-9A-HJKMNP-TV-Z]{4}$/);
  assert.strictEqual(b.status, 'CONFIRMED');
  assert.strictEqual(b.user_id, h.S1);
  assert.strictEqual(b.start_hour, 6);
  const cell = availability.grid(DAY, h.actor(h.S2)).rows[0].cells[0];
  assert.strictEqual(cell.state, 'BOOKED');
  assert.ok(!cell.userName, 'other students do not see who booked');
  const mine = availability.grid(DAY, h.actor(h.S1)).rows[0].cells[0];
  assert.ok(mine.yours);
});

test('rule 3: facility slot already taken', () => {
  book(h.S1, { facilityId: 'BSK', hour: 9 });
  assert.strictEqual(code(() => book(h.S2, { facilityId: 'BSK', hour: 9 })), 'SLOT_TAKEN');
});

test('rule 5: same user, different facility, same slot', () => {
  book(h.S1, { facilityId: 'BSK', hour: 9 });
  assert.throws(() => book(h.S1, { facilityId: 'FTS', hour: 9 }), (e) => e.code === 'USER_CONFLICT' && /Basketball Court/.test(e.message));
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'FTS', hour: 10 })), 'OK');
});

test('rules 1–2: hours outside 06:00–18:00 or not whole hours', () => {
  for (const hour of [5, 19, 6.5, '6.5', '', 'x', -1, '07:00']) {
    assert.strictEqual(code(() => book(h.S1, { facilityId: 'BSK', hour })), 'OUTSIDE_HOURS', `hour=${hour}`);
  }
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'BSK', hour: '18' })), 'OK');
});

test('dates: past, invalid and beyond horizon', () => {
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'BSK', hour: 9, date: '2026-03-01' })), 'DATE_INVALID');
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'BSK', hour: 9, date: '2026-02-30' })), 'DATE_INVALID');
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'BSK', hour: 9, date: time.addDays(DAY, 31) })), 'DATE_INVALID');
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'BSK', hour: 9, date: time.addDays(DAY, 30) })), 'OK');
});

test('facility in maintenance or unknown', () => {
  facilities.setStatus('VLY', 'MAINTENANCE');
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'VLY', hour: 9 })), 'FACILITY_UNAVAILABLE');
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'NOPE', hour: 9 })), 'FACILITY_UNAVAILABLE');
  assert.strictEqual(availability.grid(DAY).rows[3].cells[2].state, 'MAINTENANCE');
});

test('blocked slot and whole-day closure', () => {
  const admin = h.actor(h.ADMIN);
  schedule.addBlock(admin, { facility_id: 'BDM', block_date: DAY, start_hour: 8, reason: 'Floor cleaning' });
  schedule.addBlock(admin, { facility_id: '', block_date: time.addDays(DAY, 1), start_hour: '', reason: 'Campus event' });
  assert.throws(() => book(h.S1, { facilityId: 'BDM', hour: 8 }), (e) => e.code === 'SLOT_CLOSED' && /Floor cleaning/.test(e.message));
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'BDM', hour: 9 })), 'OK');
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'FTS', hour: 12, date: time.addDays(DAY, 1) })), 'SLOT_CLOSED');
});

test('rule 4: manager, admin and inactive users cannot hold bookings', () => {
  assert.strictEqual(code(() => book(h.MANAGER, { facilityId: 'BSK', hour: 9 })), 'FORBIDDEN');
  assert.strictEqual(code(() => book(h.ADMIN, { facilityId: 'BSK', hour: 9, userId: h.ADMIN })), 'USER_INVALID');
  assert.strictEqual(code(() => book(h.ADMIN, { facilityId: 'BSK', hour: 9, userId: h.MANAGER })), 'USER_INVALID');
  assert.strictEqual(code(() => book(h.ADMIN, { facilityId: 'BSK', hour: 9, userId: h.INACTIVE })), 'USER_INVALID');
  assert.strictEqual(code(() => book(h.ADMIN, { facilityId: 'BSK', hour: 9, userId: 'ghost' })), 'USER_INVALID');
  assert.strictEqual(code(() => book(h.S1, { facilityId: 'BSK', hour: 9, userId: h.S2 })), 'FORBIDDEN');
});

test('admin booking on behalf of a user obeys rules 3 and 5', () => {
  const b = book(h.ADMIN, { facilityId: 'BSK', hour: 10, userId: h.LECT });
  assert.strictEqual(b.user_id, h.LECT);
  assert.strictEqual(b.created_by, h.ADMIN);
  assert.strictEqual(code(() => book(h.ADMIN, { facilityId: 'BSK', hour: 10, userId: h.STAFF })), 'SLOT_TAKEN');
  assert.throws(() => book(h.ADMIN, { facilityId: 'FTS', hour: 10, userId: h.LECT }), (e) => e.code === 'USER_CONFLICT' && /Budi Santoso already has/.test(e.message));
});

test('admin move is atomic: fails without touching the original', () => {
  const a = book(h.S1, { facilityId: 'BSK', hour: 9 });
  book(h.S2, { facilityId: 'FTS', hour: 9 });
  const admin = h.actor(h.ADMIN);
  assert.strictEqual(code(() => booking.move(admin, a.booking_id, { facilityId: 'FTS' })), 'SLOT_TAKEN');
  assert.strictEqual(booking.getBooking(a.booking_id).status, 'CONFIRMED');
  const moved = booking.move(admin, a.booking_id, { facilityId: 'BSK', hour: 11 });
  const old = booking.getBooking(a.booking_id);
  assert.strictEqual(old.status, 'CANCELLED');
  assert.strictEqual(old.cancel_reason, `Moved to ${moved.booking_id}`);
  assert.strictEqual(moved.start_hour, 11);
  assert.strictEqual(moved.user_id, h.S1);
});

test('database indexes enforce rules 3 and 5 even if the service is bypassed', () => {
  const db = getDb();
  const ins = db.prepare(`INSERT INTO bookings (booking_id, user_id, facility_id, booking_date, start_hour, created_by)
    VALUES (?, ?, ?, ?, ?, ?)`);
  ins.run('BK-X-1', h.S1, 'BSK', DAY, 9, h.S1);
  assert.throws(() => ins.run('BK-X-2', h.S2, 'BSK', DAY, 9, h.S2), /UNIQUE/);
  assert.throws(() => ins.run('BK-X-3', h.S1, 'FTS', DAY, 9, h.S1), /UNIQUE/);
  db.prepare(`UPDATE bookings SET status = 'CANCELLED' WHERE booking_id = 'BK-X-1'`).run();
  ins.run('BK-X-4', h.S2, 'BSK', DAY, 9, h.S2);
});

// ---- Access control over HTTP (NFR-01) ----
test('access control is enforced on every route', async () => {
  const srv = await h.startServer();
  try {
    const student = h.sessionFor(h.S1);
    const manager = h.sessionFor(h.MANAGER);
    const admin = h.sessionFor(h.ADMIN);
    const adminGets = ['/admin', '/admin/facilities', '/admin/facilities/BSK', '/admin/schedule', '/admin/bookings',
      '/admin/bookings/new', '/admin/users', '/admin/users/new', `/admin/users/${h.S2}`,
      '/admin/reports/daily', '/admin/reports/monthly'];
    for (const p of adminGets) {
      assert.strictEqual((await h.get(srv.base, p, student)).status, 403, `student GET ${p}`);
      assert.strictEqual((await h.get(srv.base, p)).status, 302, `anonymous GET ${p}`);
      assert.strictEqual((await h.get(srv.base, p, admin)).status, 200, `admin GET ${p}`);
    }
    const adminPosts = [['/admin/facilities', { facility_id: 'TNS', name: 'Tennis' }], ['/admin/schedule', { open_hour: 0, close_hour: 24 }],
      ['/admin/users/new', { user_id: 'X1234', name: 'X', role: 'ADMIN', password: 'password1' }],
      [`/admin/users/${h.S2}`, { action: 'status', status: 'INACTIVE' }], ['/admin/bookings/bulk-cancel', { ids: 'x', reason: 'x' }]];
    for (const [p, body] of adminPosts) {
      assert.strictEqual((await h.post(srv.base, p, student, body)).status, 403, `student POST ${p}`);
      assert.strictEqual((await h.post(srv.base, p, manager, body)).status, 403, `manager POST ${p}`);
    }
    for (const p of ['/admin', '/admin/facilities', '/admin/schedule', '/admin/bookings', '/admin/users']) {
      assert.strictEqual((await h.get(srv.base, p, manager)).status, 403, `manager GET ${p}`);
    }
    assert.strictEqual((await h.get(srv.base, '/admin/reports/daily', manager)).status, 200);
    assert.strictEqual((await h.get(srv.base, '/admin/reports/monthly?format=csv', manager)).status, 200);
    assert.strictEqual((await h.get(srv.base, '/book?facility=BSK&date=2026-03-02&hour=9', manager)).status, 403);
    assert.strictEqual((await h.post(srv.base, '/book', manager, { facility: 'BSK', date: DAY, hour: 9 })).status, 403);

    for (const p of ['/availability', '/bookings', '/api/availability']) {
      const r = await h.get(srv.base, p);
      assert.ok([302, 401].includes(r.status), `anonymous ${p}`);
    }
    const r = await h.get(srv.base, '/availability');
    assert.strictEqual(r.headers.get('location'), '/login');

    // CSRF
    const noCsrf = await fetch(`${srv.base}/book`, { method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: student.cookie },
      body: h.form({ facility: 'BSK', date: DAY, hour: 9 }) });
    assert.strictEqual(noCsrf.status, 403);
    const badCsrf = await h.post(srv.base, '/book', { ...student, csrf: 'f'.repeat(64) }, { facility: 'BSK', date: DAY, hour: 9 });
    assert.strictEqual(badCsrf.status, 403);
    const anonLogin = await fetch(`${srv.base}/login`, { method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: h.form({ user_id: h.S1, password: 'student123' }) });
    assert.strictEqual(anonLogin.status, 403);
    assert.strictEqual(getDb().prepare('SELECT COUNT(*) n FROM bookings').get().n, 0);

    // a student cannot view or cancel another student's booking
    const b = book(h.S2, { facilityId: 'BSK', hour: 9 });
    assert.strictEqual((await h.get(srv.base, `/bookings/${b.booking_id}`, student)).status, 403);
    assert.strictEqual((await h.post(srv.base, `/bookings/${b.booking_id}/cancel`, student, {})).status, 403);
    assert.strictEqual(booking.getBooking(b.booking_id).status, 'CONFIRMED');

    // the happy path over HTTP
    const ok = await h.post(srv.base, '/book', student, { facility: 'FTS', date: DAY, hour: 9 });
    assert.strictEqual(ok.status, 302);
    assert.match(ok.headers.get('location'), /^\/bookings\/BK-260302-/);

    // security headers
    const page = await h.get(srv.base, '/login');
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    assert.strictEqual(page.headers.get('x-frame-options'), 'DENY');
    assert.strictEqual(page.headers.get('x-content-type-options'), 'nosniff');
  } finally {
    await srv.close();
  }
});

test('full login flow over HTTP sets an HttpOnly cookie', async () => {
  const srv = await h.startServer();
  try {
    const page = await h.get(srv.base, '/login');
    const pre = page.headers.get('set-cookie').match(/pre=([0-9a-f]+)/)[1];
    const csrf = (await page.text()).match(/name="_csrf" value="([0-9a-f]+)"/)[1];
    const res = await fetch(`${srv.base}/login`, { method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: `pre=${pre}` },
      body: h.form({ _csrf: csrf, user_id: h.S1, password: 'student123' }) });
    assert.strictEqual(res.status, 302);
    assert.strictEqual(res.headers.get('location'), '/availability');
    const cookie = res.headers.get('set-cookie');
    assert.match(cookie, /sid=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax/);
    const sid = cookie.match(/sid=([0-9a-f]{64})/)[0];
    const avail = await h.get(srv.base, '/availability?date=2026-03-02', { cookie: sid });
    assert.strictEqual(avail.status, 200);
    const html = await avail.text();
    assert.match(html, /href="\/book\?facility=BSK&amp;date=2026-03-02&amp;hour=6"/);
    const bad = await fetch(`${srv.base}/login`, { method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Cookie: `pre=${pre}` },
      body: h.form({ _csrf: csrf, user_id: h.S2, password: 'nope' }) });
    assert.strictEqual(bad.status, 401);
    assert.match(await bad.text(), /Invalid User ID or Password\. Attempts left: 2/);
  } finally {
    await srv.close();
  }
});

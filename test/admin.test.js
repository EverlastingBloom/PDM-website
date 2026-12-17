'use strict';
// Admin functions (FR-13..FR-15, rule 4) and the security of the database itself (NFR-01).
const test = require('node:test');
const assert = require('node:assert');
const { freshDb, closeTemplate, signUp, SCHEMA, SUPABASE_STUBS } = require('./db');
const { execSync } = require('node:child_process');

const DAY = '2026-03-02';
let t;
test.beforeEach(async () => { t = await freshDb(); await t.freeze(`${DAY} 05:00`); });
test.afterEach(async () => { await t.close(); });
test.after(closeTemplate);

const book = (who, fac, hour, date = DAY) => t.call(who, 'book_slot', { p_facility: fac, p_date: date, p_hour: hour });

test('direct table access is refused; only the listed functions can be called', async () => {
  for (const who of ['S1', 'ADMIN', null]) {
    await assert.rejects(t.db.transaction(async (tx) => {
      await tx.exec(`set local role ${who ? 'authenticated' : 'anon'}`);
      await tx.query('select * from bookings');
    }), /permission denied/, `select as ${who}`);
    await assert.rejects(t.db.transaction(async (tx) => {
      await tx.exec(`set local role ${who ? 'authenticated' : 'anon'}`);
      await tx.query(`update facilities set status = 'MAINTENANCE'`);
    }), /permission denied/);
  }
  // signed-out visitors can only look at the grid
  assert.match(await t.code(null, 'whoami'), /permission denied/);
  assert.match(await t.code(null, 'book_slot', { p_facility: 'BSK', p_date: DAY, p_hour: 9 }), /permission denied/);
  assert.match(await t.code(null, 'my_bookings', { p_tab: 'upcoming' }), /permission denied/);
  assert.match(await t.code(null, 'daily_report', { p_date: DAY }), /permission denied/);
  assert.match(await t.code(null, 'list_users', {}), /permission denied/);
  // internal helpers are not callable from the page
  assert.match(await t.code('ADMIN', 'fail', { p_code: 'X', p_msg: 'x' }), /permission denied/);
  assert.match(await t.code('S1', 'booking_json', { p_id: 'x' }), /permission denied/);
});

test('every admin function refuses students and the manager', async () => {
  const calls = [
    ['admin_overview', {}], ['search_bookings', {}], ['list_blocks', {}], ['list_users', {}],
    ['set_hours', { p_open: 0, p_close: 24 }], ['add_facility', { p_id: 'TNS', p_name: 'Tennis' }],
    ['rename_facility', { p_id: 'BSK', p_name: 'X' }], ['set_facility_status', { p_id: 'BSK', p_status: 'MAINTENANCE' }],
    ['facility_upcoming', { p_id: 'BSK' }],
    ['add_block', { p_date: DAY, p_facility: 'BSK', p_hour: 9, p_reason: 'x' }], ['remove_block', { p_id: 1 }],
    ['set_user_role', { p_user_id: '2702000001', p_role: 'NOT_A_ROLE' }], ['set_user_status', { p_user_id: '2702000002', p_status: 'INACTIVE' }],
    ['get_user', { p_user_id: '2702000002' }], ['cancel_bookings', { p_ids: ['x'], p_reason: 'x' }],
  ];
  for (const [fn, args] of calls) {
    for (const who of ['S1', 'LECT', 'MANAGER', 'INACTIVE']) {
      const c = await t.code(who, fn, args);
      assert.ok(c === 'FORBIDDEN' || c === 'INACTIVE', `${who} ${fn} → ${c}`);
    }
    assert.notStrictEqual(await t.code('ADMIN', fn, args), 'FORBIDDEN', `admin ${fn}`);
  }
  for (const fn of ['daily_report', 'monthly_report']) {
    const args = fn === 'daily_report' ? { p_date: DAY } : { p_month: '2026-03' };
    assert.strictEqual(await t.code('S1', fn, args), 'FORBIDDEN');
    assert.strictEqual(await t.code('MANAGER', fn, args), 'OK');
  }
});

test('visitors who are not logged in can see the grid, without names', async () => {
  await book('S1', 'BSK', 9);
  const g = await t.call(null, 'availability', { p_date: DAY });
  const c = g.cells.find((x) => x.f === 'BSK' && x.h === 9);
  assert.deepStrictEqual([c.state, c.yours, c.user_name, c.booking_id], ['BOOKED', false, undefined, undefined]);
  assert.strictEqual(g.cells.filter((x) => x.state === 'AVAILABLE').length, 51);
  assert.strictEqual(await t.code(null, 'availability', { p_date: '2026-01-01' }), 'DATE_INVALID');
  assert.strictEqual((await t.call(null, 'list_facilities', {})).length, 4);
  const info = await t.call(null, 'site_info', {});
  assert.deepStrictEqual([info.today, info.open_hour, info.close_hour, info.horizon], [DAY, 6, 19, 30]);
});

test('anyone can sign up as student, lecturer or staff; never as manager or admin', async () => {
  const id = await signUp(t.db, 'new.student@gmail.com', '2702000123', '  Nadia   Putri ', 'LECTURER');
  const p = (await t.db.query('select user_id, name, role, status from profiles where id = $1', [id])).rows[0];
  assert.deepStrictEqual(p, { user_id: '2702000123', name: 'Nadia Putri', role: 'LECTURER', status: 'ACTIVE' });
  assert.strictEqual(await t.code(id, 'book_slot', { p_facility: 'BSK', p_date: DAY, p_hour: 9 }), 'OK');
  await assert.rejects(signUp(t.db, 'sneaky@gmail.com', 'X9999', 'Sneaky', 'ADMIN'), /INVALID_ROLE/);
  await assert.rejects(signUp(t.db, 'sneaky@gmail.com', 'X9999', 'Sneaky', 'MANAGER'), /INVALID_ROLE/);
  await assert.rejects(signUp(t.db, 'copy@gmail.com', '2702000001', 'Copy Cat', 'STUDENT'), /USER_ID_TAKEN/);
  await assert.rejects(signUp(t.db, 'bad@gmail.com', 'no spaces!', 'Bad', 'STUDENT'), /INVALID_USER_ID/);
  // an account made in the Supabase dashboard (no form data) still gets a usable profile
  const plain = (await t.db.query(`insert into auth.users (email) values ('plain@gmail.com') returning id`)).rows[0].id;
  const q = (await t.db.query('select user_id, name, role from profiles where id = $1', [plain])).rows[0];
  assert.match(q.user_id, /^U[0-9A-F]{9}$/);
  assert.deepStrictEqual([q.name, q.role], ['plain', 'STUDENT']);
});

test('the admin from the ADMIN block exists without signing up', async () => {
  const u = (await t.db.query(`select u.email, u.email_confirmed_at is not null as confirmed, p.user_id, p.role
    from auth.users u join profiles p on p.id = u.id where p.user_id = 'A0001'`)).rows[0];
  assert.deepStrictEqual(u, { email: 'admin@binus.ac.id', confirmed: true, user_id: 'A0001', role: 'ADMIN' });
  const ident = (await t.db.query(`select provider, identity_data->>'email' as email from auth.identities`)).rows;
  assert.deepStrictEqual(ident, [{ provider: 'email', email: 'admin@binus.ac.id' }]);
});

test('admin changes roles: user to admin, admin to user, never the last admin', async () => {
  assert.strictEqual(await t.code('ADMIN', 'set_user_role', { p_user_id: 'A0001', p_role: 'STUDENT' }), 'LAST_ADMIN');
  assert.strictEqual(await t.code('ADMIN', 'set_user_role', { p_user_id: '2702000001', p_role: 'BOSS' }), 'INVALID');
  assert.strictEqual(await t.code('ADMIN', 'set_user_role', { p_user_id: 'nobody', p_role: 'ADMIN' }), 'NOT_FOUND');
  await t.call('ADMIN', 'set_user_role', { p_user_id: '2702000001', p_role: 'ADMIN' });
  assert.strictEqual((await t.call('S1', 'whoami')).role, 'ADMIN');
  assert.strictEqual(await t.code('S1', 'list_users', {}), 'OK');
  assert.strictEqual(await t.code('S1', 'book_slot', { p_facility: 'BSK', p_date: DAY, p_hour: 9 }), 'USER_INVALID');
  // now the original admin can step down to a normal user
  await t.call('ADMIN', 'set_user_role', { p_user_id: 'A0001', p_role: 'STAFF' });
  assert.strictEqual(await t.code('ADMIN', 'list_users', {}), 'FORBIDDEN');
  assert.strictEqual(await t.code('ADMIN', 'book_slot', { p_facility: 'BSK', p_date: DAY, p_hour: 9 }), 'OK');
  // and the new admin gives it back
  await t.call('S1', 'set_user_role', { p_user_id: 'A0001', p_role: 'ADMIN' });
  assert.strictEqual(await t.code('ADMIN', 'list_users', {}), 'OK');
  await t.call('ADMIN', 'set_user_role', { p_user_id: 'M0001', p_role: 'STUDENT' });
  assert.strictEqual(await t.code('MANAGER', 'daily_report', { p_date: DAY }), 'FORBIDDEN');
});

test('users: list, deactivate, reactivate', async () => {
  const all = await t.call('ADMIN', 'list_users', {});
  assert.strictEqual(all.length, 7);
  assert.strictEqual(all[0].role, 'ADMIN');
  assert.strictEqual((await t.call('ADMIN', 'list_users', { p_status: 'INACTIVE' })).length, 1);
  assert.strictEqual((await t.call('ADMIN', 'list_users', { p_q: 'siti' }))[0].user_id, '2702000002');
  assert.strictEqual((await t.call('ADMIN', 'list_users', { p_role: 'LECTURER' }))[0].user_id, 'D6123');

  await book('S2', 'BSK', 9);
  await t.call('ADMIN', 'set_user_status', { p_user_id: '2702000002', p_status: 'INACTIVE' });
  assert.strictEqual(await t.code('S2', 'whoami'), 'INACTIVE');
  assert.strictEqual(await t.code('S2', 'book_slot', { p_facility: 'FTS', p_date: DAY, p_hour: 10 }), 'INACTIVE');
  assert.strictEqual(await t.code('S2', 'availability', { p_date: DAY }), 'INACTIVE');
  const u = await t.call('ADMIN', 'get_user', { p_user_id: '2702000002' });
  assert.strictEqual(u.recent.length, 1, 'bookings are kept');
  assert.strictEqual(await t.code('ADMIN', 'set_user_status', { p_user_id: 'A0001', p_status: 'INACTIVE' }), 'INVALID');
  await t.call('ADMIN', 'set_user_status', { p_user_id: '2702000002', p_status: 'ACTIVE' });
  assert.strictEqual(await t.code('S2', 'whoami'), 'OK');
  // deactivating another admin is fine while one active admin remains
  await t.call('ADMIN', 'set_user_role', { p_user_id: 'S1001', p_role: 'ADMIN' });
  assert.strictEqual(await t.code('ADMIN', 'set_user_status', { p_user_id: 'S1001', p_status: 'INACTIVE' }), 'OK');
});

test('reset.sql clears an older install so schema.sql runs again', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const { PGlite } = await import('@electric-sql/pglite');
  const old = execSync('git show ede4aa1:docs/supabase/schema.sql', { cwd: path.join(__dirname, '..') }).toString();
  const reset = fs.readFileSync(path.join(__dirname, '..', 'docs', 'supabase', 'reset.sql'), 'utf8');
  const db = new PGlite();
  try {
    await db.exec(SUPABASE_STUBS);
    await db.exec(old);
    await db.exec(reset);
    await db.exec(SCHEMA);
    const n = (await db.query(`select count(*)::int as n from profiles where role = 'ADMIN'`)).rows[0].n;
    assert.strictEqual(n, 1);
    assert.strictEqual((await db.query(`select to_regclass('public.invites') as t`)).rows[0].t, null);
  } finally {
    await db.close();
  }
});

test('facilities: add, rename, maintenance lists bookings but keeps them', async () => {
  assert.strictEqual(await t.code('ADMIN', 'add_facility', { p_id: 'T', p_name: 'Tennis' }), 'INVALID');
  assert.strictEqual(await t.code('ADMIN', 'add_facility', { p_id: 'BSK', p_name: 'Other' }), 'DUPLICATE');
  assert.strictEqual(await t.code('ADMIN', 'add_facility', { p_id: 'TNS', p_name: 'futsal court' }), 'DUPLICATE');
  const f = await t.call('ADMIN', 'add_facility', { p_id: 'tns', p_name: ' Tennis   Court ' });
  assert.deepStrictEqual([f.facility_id, f.name, f.sort_order], ['TNS', 'Tennis Court', 5]);
  assert.strictEqual((await t.call('S1', 'availability', { p_date: DAY })).cells.length, 65);
  await t.call('ADMIN', 'rename_facility', { p_id: 'TNS', p_name: 'Tennis Court A' });
  assert.strictEqual(await t.code('ADMIN', 'rename_facility', { p_id: 'TNS', p_name: 'Futsal Court' }), 'DUPLICATE');

  const b = await book('S1', 'FTS', 9);
  const upcoming = await t.call('ADMIN', 'set_facility_status', { p_id: 'FTS', p_status: 'MAINTENANCE' });
  assert.deepStrictEqual(upcoming.map((x) => x.booking_id), [b.booking_id]);
  assert.strictEqual((await t.call('S1', 'get_booking', { p_id: b.booking_id })).status, 'CONFIRMED');
  assert.deepStrictEqual(await t.call('ADMIN', 'set_facility_status', { p_id: 'FTS', p_status: 'ACTIVE' }), []);
});

test('operating hours: validated, bookings outside are listed, not cancelled', async () => {
  const late = await book('S1', 'BSK', 18);
  assert.strictEqual(await t.code('ADMIN', 'set_hours', { p_open: 10, p_close: 9 }), 'INVALID');
  assert.strictEqual(await t.code('ADMIN', 'set_hours', { p_open: 6, p_close: 25 }), 'INVALID');
  const outside = await t.call('ADMIN', 'set_hours', { p_open: 7, p_close: 18 });
  assert.deepStrictEqual(outside.map((x) => x.booking_id), [late.booking_id]);
  assert.strictEqual(await t.code('S2', 'book_slot', { p_facility: 'BSK', p_date: DAY, p_hour: 6 }), 'OUTSIDE_HOURS');
  const g = await t.call('S2', 'availability', { p_date: DAY });
  assert.deepStrictEqual([g.open_hour, g.close_hour, g.cells.length], [7, 18, 44]);
});

test('closures: listed, conflicting bookings reported, removable', async () => {
  const b = await book('S1', 'BDM', 9);
  assert.strictEqual(await t.code('ADMIN', 'add_block', { p_date: '2026-03-01', p_facility: null, p_hour: null, p_reason: 'x' }), 'DATE_INVALID');
  assert.strictEqual(await t.code('ADMIN', 'add_block', { p_date: DAY, p_facility: null, p_hour: null, p_reason: ' ' }), 'INVALID');
  assert.strictEqual(await t.code('ADMIN', 'add_block', { p_date: DAY, p_facility: null, p_hour: 20, p_reason: 'x' }), 'OUTSIDE_HOURS');
  const r = await t.call('ADMIN', 'add_block', { p_date: DAY, p_facility: 'BDM', p_hour: null, p_reason: 'Floor repair' });
  assert.deepStrictEqual(r.affected.map((x) => x.booking_id), [b.booking_id]);
  const list = await t.call('ADMIN', 'list_blocks', {});
  assert.deepStrictEqual([list.length, list[0].facility_name, list[0].start_hour], [1, 'Badminton Court', null]);
  await t.call('ADMIN', 'remove_block', { p_id: r.block_id });
  assert.strictEqual(await t.code('ADMIN', 'remove_block', { p_id: r.block_id }), 'NOT_FOUND');
});

test('booking records search and pages (FR-15)', async () => {
  await book('S1', 'BSK', 9);
  await book('S2', 'BSK', 10, '2026-03-05');
  const c = await book('LECT', 'FTS', 10, '2026-03-05');
  await t.call('LECT', 'cancel_booking', { p_id: c.booking_id });
  const all = await t.call('ADMIN', 'search_bookings', {});
  assert.strictEqual(all.total, 3);
  assert.deepStrictEqual(all.rows.map((r) => r.booking_date), ['2026-03-05', '2026-03-05', '2026-03-02']);
  assert.strictEqual((await t.call('ADMIN', 'search_bookings', { p_status: 'CANCELLED' })).total, 1);
  assert.strictEqual((await t.call('ADMIN', 'search_bookings', { p_user: 'siti' })).total, 1);
  assert.strictEqual((await t.call('ADMIN', 'search_bookings', { p_user: '2702' })).total, 2);
  assert.strictEqual((await t.call('ADMIN', 'search_bookings', { p_facility: 'FTS' })).total, 1);
  assert.strictEqual((await t.call('ADMIN', 'search_bookings', { p_from: '2026-03-03', p_to: '2026-03-31' })).total, 2);
  assert.strictEqual((await t.call('ADMIN', 'search_bookings', { p_id: c.booking_id.slice(-4).toLowerCase() })).total, 1);
  const big = await t.call('ADMIN', 'search_bookings', { p_page: 99 });
  assert.deepStrictEqual([big.page, big.pages], [1, 1]);
});

test('overview counts', async () => {
  await book('S1', 'BSK', 6);
  await book('S2', 'BSK', 7);
  await book('S1', 'BSK', 9, '2026-03-04');
  await t.freeze(`${DAY} 06:30`);
  const o = await t.call('ADMIN', 'admin_overview', {});
  assert.deepStrictEqual([o.booked_today, o.upcoming_later, o.next_hours.length], [2, 1, 2]);
});

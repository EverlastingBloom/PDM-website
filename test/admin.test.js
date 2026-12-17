'use strict';
// Admin functions (FR-13..FR-15, rule 4) and the security of the database itself (NFR-01).
const test = require('node:test');
const assert = require('node:assert');
const { freshDb, closeTemplate } = require('./db');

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
  // signed-out visitors cannot call anything
  assert.match(await t.code(null, 'whoami'), /permission denied/);
  assert.match(await t.code(null, 'availability', { p_date: DAY }), /permission denied/);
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
    ['invite_user', { p_email: 'x@y.z', p_user_id: 'X123', p_name: 'X', p_role: 'ADMIN' }],
    ['cancel_invite', { p_user_id: '2702000002' }], ['set_user_status', { p_user_id: '2702000002', p_status: 'INACTIVE' }],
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

test('sign-up is invite only', async () => {
  await assert.rejects(t.db.query(`insert into auth.users (email) values ('stranger@gmail.com')`), /NOT_INVITED/);
  await t.call('ADMIN', 'invite_user', { p_email: ' New.Student@Binus.ac.id ', p_user_id: '2702000123', p_name: 'New  Student', p_role: 'STUDENT' });
  await t.db.query(`insert into auth.users (email) values ('new.student@binus.ac.id')`);
  const p = (await t.db.query(`select user_id, name, role from profiles where email = 'new.student@binus.ac.id'`)).rows[0];
  assert.deepStrictEqual(p, { user_id: '2702000123', name: 'New Student', role: 'STUDENT' });
  assert.strictEqual(await t.code('ADMIN', 'invite_user', { p_email: 'other@binus.ac.id', p_user_id: '2702000123', p_name: 'X', p_role: 'STUDENT' }), 'DUPLICATE');
  assert.strictEqual(await t.code('ADMIN', 'invite_user', { p_email: 'not-an-email', p_user_id: 'X1234', p_name: 'X', p_role: 'STUDENT' }), 'INVALID');
  assert.strictEqual(await t.code('ADMIN', 'cancel_invite', { p_user_id: '2702000123' }), 'INVALID');
});

test('users: list, deactivate, reactivate', async () => {
  await t.call('ADMIN', 'invite_user', { p_email: 'pending@binus.ac.id', p_user_id: 'P0001', p_name: 'Pending Person', p_role: 'STAFF' });
  const all = await t.call('ADMIN', 'list_users', {});
  assert.strictEqual(all.length, 8);
  assert.strictEqual(all[0].role, 'ADMIN');
  assert.strictEqual(all.find((u) => u.user_id === 'P0001').status, 'INVITED');
  assert.strictEqual((await t.call('ADMIN', 'list_users', { p_status: 'INACTIVE' })).length, 1);
  assert.strictEqual((await t.call('ADMIN', 'list_users', { p_q: 'siti' }))[0].user_id, '2702000002');
  await t.call('ADMIN', 'cancel_invite', { p_user_id: 'P0001' });

  await book('S2', 'BSK', 9);
  await t.call('ADMIN', 'set_user_status', { p_user_id: '2702000002', p_status: 'INACTIVE' });
  assert.strictEqual(await t.code('S2', 'whoami'), 'INACTIVE');
  assert.strictEqual(await t.code('S2', 'book_slot', { p_facility: 'FTS', p_date: DAY, p_hour: 10 }), 'INACTIVE');
  const u = await t.call('ADMIN', 'get_user', { p_user_id: '2702000002' });
  assert.strictEqual(u.recent.length, 1, 'bookings are kept');
  assert.strictEqual(await t.code('ADMIN', 'set_user_status', { p_user_id: 'A0001', p_status: 'INACTIVE' }), 'INVALID');
  await t.call('ADMIN', 'set_user_status', { p_user_id: '2702000002', p_status: 'ACTIVE' });
  assert.strictEqual(await t.code('S2', 'whoami'), 'OK');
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

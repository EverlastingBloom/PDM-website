'use strict';
// Runs docs/supabase/schema.sql in PGlite (real Postgres in WebAssembly) with small stand-ins for
// the parts Supabase provides (auth.users, auth.uid(), the anon / authenticated roles).
const fs = require('node:fs');
const path = require('node:path');

const SCHEMA = fs.readFileSync(path.join(__dirname, '..', 'docs', 'supabase', 'schema.sql'), 'utf8');

const SUPABASE_STUBS = `
create role anon nologin;
create role authenticated nologin;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
`;

// Tests control the clock: app_now() reads "test.now" when it is set.
const TEST_CLOCK = `
create or replace function public.app_now() returns timestamptz language sql stable as
  $$ select coalesce(nullif(current_setting('test.now', true), '')::timestamptz, now()) $$;
`;

const USERS = {
  ADMIN: ['your.email@binus.ac.id', 'A0001', 'Your Name', 'ADMIN'], // the invite at the bottom of schema.sql
  MANAGER: ['manager@binus.ac.id', 'M0001', 'Hendra Gunawan', 'MANAGER'],
  S1: ['andi@binus.ac.id', '2702000001', 'Andi Pratama', 'STUDENT'],
  S2: ['siti@binus.ac.id', '2702000002', 'Siti Rahmawati', 'STUDENT'],
  LECT: ['budi@binus.ac.id', 'D6123', 'Budi Santoso', 'LECTURER'],
  STAFF: ['dewi@binus.ac.id', 'S1001', 'Dewi Lestari', 'STAFF'],
  INACTIVE: ['yoga@binus.ac.id', '2702000099', 'Yoga Firmansyah', 'STUDENT'],
};

let template = null;

async function makeTemplate() {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  await db.exec(SUPABASE_STUBS);
  await db.exec(SCHEMA);
  await db.exec(TEST_CLOCK);
  for (const [key, [email, id, name, role]] of Object.entries(USERS)) {
    if (key !== 'ADMIN') {
      await db.query('insert into invites (email, user_id, name, role) values ($1, $2, $3, $4)', [email, id, name, role]);
    }
    await db.query('insert into auth.users (email) values ($1)', [email]);
  }
  await db.query(`update profiles set status = 'INACTIVE' where user_id = '2702000099'`);
  return db;
}

/** A fresh copy of the seeded database. Call t.close() when done. */
async function freshDb() {
  if (!template) template = await makeTemplate();
  const db = await template.clone();
  const ids = {};
  for (const [key, u] of Object.entries(USERS)) {
    ids[key] = (await db.query('select id from profiles where user_id = $1', [u[1]])).rows[0].id;
  }

  /** Call an RPC as a signed-in user (or anonymously with who = null), the way PostgREST does. */
  async function call(who, fn, args = {}) {
    const names = Object.keys(args);
    const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`;
    return db.transaction(async (tx) => {
      await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [who ? ids[who] || who : '']);
      await tx.exec(`set local role ${who ? 'authenticated' : 'anon'}`);
      const res = await tx.query(sql, names.map((n) => args[n]));
      return res.rows[0].r;
    });
  }

  /** Same, returning the rule code (sent as the error hint) or 'OK'. */
  async function code(who, fn, args) {
    try { await call(who, fn, args); return 'OK'; } catch (e) { return e.hint || e.message; }
  }

  /** Freeze "now" at a WIB wall-clock time, e.g. freeze('2026-03-02 05:59'). */
  async function freeze(wib) {
    await db.exec(`set test.now = '${wib}:00+07'`);
  }

  return { db, ids, call, code, freeze, close: () => db.close() };
}

async function closeTemplate() {
  if (template) { await template.close(); template = null; }
}

module.exports = { freshDb, closeTemplate, USERS };

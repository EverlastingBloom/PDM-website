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
create table auth.users (
  instance_id uuid, id uuid primary key default gen_random_uuid(), aud text, role text, email text unique,
  encrypted_password text, email_confirmed_at timestamptz, raw_app_meta_data jsonb, raw_user_meta_data jsonb,
  created_at timestamptz default now(), updated_at timestamptz,
  confirmation_token text, recovery_token text, email_change_token_new text, email_change text);
create table auth.identities (
  id uuid primary key, user_id uuid references auth.users, provider_id text, identity_data jsonb, provider text,
  last_sign_in_at timestamptz, created_at timestamptz, updated_at timestamptz);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
-- stand-ins for pgcrypto, which Supabase keeps in the "extensions" schema
create schema extensions;
create function extensions.gen_salt(text) returns text language sql as $$ select 'salt' $$;
create function extensions.crypt(text, text) returns text language sql as $$ select md5($1 || $2) $$;
`;

// Tests control the clock: app_now() reads "test.now" when it is set.
const TEST_CLOCK = `
create or replace function public.app_now() returns timestamptz language sql stable as
  $$ select coalesce(nullif(current_setting('test.now', true), '')::timestamptz, now()) $$;
`;

const USERS = {
  ADMIN: ['admin@binus.ac.id', 'A0001', 'Facility Administrator', 'ADMIN'], // created by the ADMIN block of schema.sql
  MANAGER: ['manager@binus.ac.id', 'M0001', 'Hendra Gunawan', 'MANAGER'],
  S1: ['andi@binus.ac.id', '2702000001', 'Andi Pratama', 'STUDENT'],
  S2: ['siti@binus.ac.id', '2702000002', 'Siti Rahmawati', 'STUDENT'],
  LECT: ['budi@binus.ac.id', 'D6123', 'Budi Santoso', 'LECTURER'],
  STAFF: ['dewi@binus.ac.id', 'S1001', 'Dewi Lestari', 'STAFF'],
  INACTIVE: ['yoga@binus.ac.id', '2702000099', 'Yoga Firmansyah', 'STUDENT'],
};

/** Sign up the way the site does: email plus NIM/NIP, name and role in the user metadata. */
async function signUp(db, email, userId, name, role) {
  const r = await db.query('insert into auth.users (email, raw_user_meta_data) values ($1, $2) returning id',
    [email, JSON.stringify({ user_id: userId, name, role })]);
  return r.rows[0].id;
}

let template = null;

async function makeTemplate() {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite();
  await db.exec(SUPABASE_STUBS);
  await db.exec(SCHEMA);
  await db.exec(TEST_CLOCK);
  for (const [key, [email, id, name, role]] of Object.entries(USERS)) {
    if (key === 'ADMIN') continue;
    await signUp(db, email, id, name, role === 'MANAGER' ? 'STAFF' : role);
  }
  // only an admin can give the manager role; done directly here
  await db.query(`update profiles set role = 'MANAGER' where user_id = 'M0001'`);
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

module.exports = { freshDb, closeTemplate, signUp, USERS, SCHEMA, SUPABASE_STUBS };

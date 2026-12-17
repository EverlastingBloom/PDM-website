'use strict';
// Local demo: serves docs/ and stands in for Supabase (log-in and the database functions), using
// PGlite (real Postgres in WebAssembly) running docs/supabase/schema.sql. No account, no Docker.
//
//   npm run demo      → http://localhost:5173
//
// Development only. Data lives in memory and is gone when the server stops.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const PORT = Number(process.env.PORT) || 5173;
const ROOT = path.join(__dirname, '..', 'docs');
const SCHEMA = fs.readFileSync(path.join(ROOT, 'supabase', 'schema.sql'), 'utf8');
const SECRET = crypto.randomBytes(32);

// Demo accounts (local only).
const DEMO = [
  ['admin@binus.ac.id', 'A0001', 'Rina Wijaya', 'ADMIN', 'admin12345'],
  ['manager@binus.ac.id', 'M0001', 'Hendra Gunawan', 'MANAGER', 'manager12345'],
  ['andi@binus.ac.id', '2702000001', 'Andi Pratama', 'STUDENT', 'student12345'],
  ['siti@binus.ac.id', '2702000002', 'Siti Rahmawati', 'STUDENT', 'student12345'],
  ['budi@binus.ac.id', 'D6123', 'Budi Santoso', 'LECTURER', 'lecturer12345'],
  ['dewi@binus.ac.id', 'S1001', 'Dewi Lestari', 'STAFF', 'staff12345'],
];

const STUBS = `
create role anon nologin;
create role authenticated nologin;
create schema auth;
create table auth.users (id uuid primary key default gen_random_uuid(), email text unique, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated;
grant execute on function auth.uid() to anon, authenticated;
`;

const passwords = new Map(); // email -> scrypt hash
const refresh = new Map();   // refresh token -> user id
let db;

// ---------------------------------------------------------------------------------------------
function hash(pw) {
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}
function verify(pw, stored) {
  if (!stored) return false;
  const [salt, h] = stored.split(':');
  const a = crypto.scryptSync(pw, Buffer.from(salt, 'hex'), 32);
  return crypto.timingSafeEqual(a, Buffer.from(h, 'hex'));
}
const b64u = (b) => Buffer.from(b).toString('base64url');
function jwt(user) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64u(JSON.stringify({ sub: user.id, email: user.email, role: 'authenticated', aud: 'authenticated', iat: now, exp: now + 3600 }));
  const sig = crypto.createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
function readJwt(token) {
  const [head, body, sig] = String(token || '').split('.');
  if (!sig) return null;
  const want = crypto.createHmac('sha256', SECRET).update(`${head}.${body}`).digest('base64url');
  if (want.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  const claims = JSON.parse(Buffer.from(body, 'base64url').toString());
  return claims.exp * 1000 > Date.now() ? claims : null;
}
function userJson(u) {
  return { id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, email_confirmed_at: u.created_at,
    app_metadata: { provider: 'email', providers: ['email'] }, user_metadata: {}, identities: [], created_at: u.created_at, updated_at: u.created_at };
}
function session(u) {
  const rt = crypto.randomBytes(24).toString('hex');
  refresh.set(rt, u.id);
  return { access_token: jwt(u), token_type: 'bearer', expires_in: 3600, expires_at: Math.floor(Date.now() / 1000) + 3600,
    refresh_token: rt, user: userJson(u) };
}
async function findUser(where, value) {
  const r = await db.query(`select id::text, email, created_at from auth.users where ${where} = $1`, [value]);
  return r.rows[0];
}

// ---------------------------------------------------------------------------------------------
async function setup() {
  const { PGlite } = await import('@electric-sql/pglite');
  db = new PGlite();
  await db.exec(STUBS);
  await db.exec(SCHEMA.replace(/^insert into public\.invites .*ADMIN'\);\s*$/m, ''));
  for (const [email, id, name, role, pw] of DEMO) {
    await db.query('insert into invites (email, user_id, name, role) values ($1, $2, $3, $4)', [email, id, name, role]);
    await db.query('insert into auth.users (email) values ($1)', [email]);
    passwords.set(email, hash(pw));
  }
  // one invited person without an account yet, to try "Create your password"
  await db.query(`insert into invites (email, user_id, name, role) values ('new.student@binus.ac.id', '2702000123', 'Nadia Putri', 'STUDENT')`);
  await seedBookings();
}

/** About 40 bookings over the current month, written directly (past slots cannot be booked normally). */
async function seedBookings() {
  let seed = 20261217;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const holders = (await db.query(`select id, user_id from profiles where role in ('STUDENT','LECTURER','STAFF')`)).rows;
  const today = (await db.query('select wib_today()::text as d')).rows[0].d;
  const [y, m] = today.split('-').map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const facs = ['BSK', 'FTS', 'VLY', 'BDM'];
  let n = 0;
  for (let guard = 0; n < 42 && guard < 2000; guard++) {
    const date = `${y}-${String(m).padStart(2, '0')}-${String(1 + Math.floor(rnd() * days)).padStart(2, '0')}`;
    const hour = 6 + Math.floor(rnd() * 13);
    const u = holders[Math.floor(rnd() * holders.length)];
    const fac = facs[Math.floor(rnd() * 4)];
    const cancelled = rnd() < 0.2;
    try {
      await db.query(`insert into bookings (booking_id, user_id, facility_id, booking_date, start_hour, status, created_by, cancelled_at, cancelled_by, cancel_reason)
        values (new_booking_id($1::date), $2, $3, $1::date, $4, $5, $2, case when $5 = 'CANCELLED' then now() end,
                case when $5 = 'CANCELLED' then $2::uuid end, case when $5 = 'CANCELLED' then 'Change of plans' end)`,
      [date, u.id, fac, hour, cancelled ? 'CANCELLED' : 'CONFIRMED']);
      n++;
    } catch { /* slot or user already taken that hour: try another */ }
  }
  await db.query(`insert into schedule_blocks (facility_id, block_date, start_hour, reason, created_by)
    select 'BDM', wib_today() + 7, 8, 'Floor cleaning', id from profiles where user_id = 'A0001'`);
}

// ---------------------------------------------------------------------------------------------
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.json': 'application/json', '.sql': 'text/plain; charset=utf-8' };

function send(res, status, body, type = 'application/json') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(body === undefined ? '' : typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 1e6) throw new Error('too large'); chunks.push(c); }
  const text = Buffer.concat(chunks).toString();
  return text ? JSON.parse(text) : {};
}

async function auth(req, res, url) {
  const p = url.pathname.replace('/auth/v1', '');
  const bad = (status, msg, code = 'invalid_credentials') => send(res, status, { code: status, error_code: code, msg, message: msg });
  if (p === '/token' && req.method === 'POST') {
    const body = await readBody(req);
    if (url.searchParams.get('grant_type') === 'refresh_token') {
      const id = refresh.get(body.refresh_token);
      if (!id) return bad(400, 'Invalid Refresh Token', 'refresh_token_not_found');
      refresh.delete(body.refresh_token);
      return send(res, 200, session(await findUser('id::text', id)));
    }
    const email = String(body.email || '').toLowerCase();
    if (!verify(String(body.password || ''), passwords.get(email))) return bad(400, 'Invalid login credentials');
    return send(res, 200, session(await findUser('email', email)));
  }
  if (p === '/signup' && req.method === 'POST') {
    const body = await readBody(req);
    const email = String(body.email || '').toLowerCase();
    if (passwords.has(email)) return bad(422, 'User already registered', 'user_already_exists');
    if (String(body.password || '').length < 6) return bad(422, 'Password should be at least 6 characters', 'weak_password');
    try {
      await db.query('insert into auth.users (email) values ($1)', [email]);
    } catch {
      return bad(500, 'Database error saving new user', 'unexpected_failure');
    }
    passwords.set(email, hash(body.password));
    return send(res, 200, session(await findUser('email', email))); // the demo skips email confirmation
  }
  if (p === '/user') {
    const claims = readJwt((req.headers.authorization || '').replace(/^Bearer /, ''));
    if (!claims) return bad(401, 'Invalid JWT', 'bad_jwt');
    const u = await findUser('id::text', claims.sub);
    if (req.method === 'PUT') {
      const body = await readBody(req);
      if (body.password) passwords.set(u.email, hash(body.password));
    }
    return send(res, 200, userJson(u));
  }
  if (p === '/logout') return send(res, 204);
  if (p === '/recover') return send(res, 200, {}); // no email in the demo
  return bad(404, 'Not found', 'not_found');
}

let queue = Promise.resolve();
async function rpcCall(req, res, url) {
  const fn = decodeURIComponent(url.pathname.slice('/rest/v1/rpc/'.length));
  if (!/^[a-z_]+$/.test(fn)) return send(res, 404, { code: 'PGRST202', message: 'Function not found' });
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  const claims = readJwt(token);
  const args = await readBody(req);
  const names = Object.keys(args).filter((k) => /^p_[a-z_]+$/.test(k));
  const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`;
  const run = async () => db.transaction(async (tx) => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [claims ? claims.sub : '']);
    await tx.exec(`set local role ${claims ? 'authenticated' : 'anon'}`);
    return (await tx.query(sql, names.map((n) => args[n]))).rows[0].r;
  });
  const job = queue.then(run, run);
  queue = job.catch(() => {});
  try {
    const r = await job;
    if (r === null || r === undefined) return send(res, 204);
    return send(res, 200, r);
  } catch (e) {
    const status = e.code === '42501' ? 403 : e.code === '42883' ? 404 : 400;
    return send(res, status, { code: e.code || 'P0001', message: e.message, details: e.detail || null, hint: e.hint || null });
  }
}

function serveStatic(req, res, url) {
  if (url.pathname === '/config.js') {
    return send(res, 200, 'window.SITE = { url: window.location.origin, key: "local-demo-key" };\n', TYPES['.js']);
  }
  const rel = decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname);
  const file = path.resolve(ROOT, '.' + rel);
  if (!file.startsWith(ROOT + path.sep)) return send(res, 403, 'Forbidden', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Not found', 'text/plain');
    send(res, 200, data, TYPES[path.extname(file)] || 'application/octet-stream');
  });
}

setup().then(() => {
  http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host}`);
    try {
      if (url.pathname.startsWith('/auth/v1/')) return await auth(req, res, url);
      if (url.pathname.startsWith('/rest/v1/rpc/') && req.method === 'POST') return await rpcCall(req, res, url);
      if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, url);
      send(res, 405, { message: 'Method not allowed' });
    } catch (e) {
      console.error(e);
      send(res, 500, { message: 'Server error' });
    }
  }).listen(PORT, () => {
    console.log(`Local demo (no Supabase needed): http://localhost:${PORT}`);
    console.log('Demo logins (local only):');
    for (const [email, , , role, pw] of DEMO) console.log(`  ${role.padEnd(8)} ${email.padEnd(22)} ${pw}`);
    console.log('  invited, no account yet: new.student@binus.ac.id (try "Create your password")');
  });
});

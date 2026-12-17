// BINUS Sports Hall: the whole site. Static page on GitHub Pages; every rule is enforced by the
// database (docs/supabase/schema.sql). This file only shows things and calls those functions.
(function () {
  'use strict';

  const main = document.getElementById('main');
  const navEl = document.getElementById('nav');
  const whoEl = document.getElementById('who');
  const cfg = window.SITE || {};

  if (!window.supabase || !cfg.url || /YOUR-PROJECT/.test(cfg.url) || !cfg.key || /YOUR-/.test(cfg.key)) {
    main.innerHTML = '<div class="setup"><h1>Almost there</h1><p class="sub">This site is not connected to a database yet.</p>' +
      '<p>Put your Supabase <b>Project URL</b> and <b>publishable key</b> in <code>docs/config.js</code>, ' +
      'then reload. The README explains every step.</p></div>';
    return;
  }

  const sb = window.supabase.createClient(cfg.url, cfg.key);
  const HOLDERS = ['STUDENT', 'LECTURER', 'STAFF'];
  const ROLE = { STUDENT: 'Student', LECTURER: 'Lecturer', STAFF: 'Staff', MANAGER: 'Facility manager', ADMIN: 'Administrator' };
  const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  let me = null;          // whoami(): the signed-in profile (null for visitors)
  let site = null;        // site_info(): today, hours, horizon as the server sees them (WIB)
  let flash = null;       // one-shot message for the next page
  let timer = null;       // availability auto-refresh
  let recovering = false; // arrived from a password-reset email

  // ===========================================================================================
  // HTML with escaping: html`<p>${text}</p>` escapes text; nested html`` results are kept.
  // ===========================================================================================
  class Raw { constructor(s) { this.s = s; } toString() { return this.s; } }
  const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function fmt(v) {
    if (v instanceof Raw) return v.s;
    if (Array.isArray(v)) return v.map(fmt).join('');
    if (v === null || v === undefined || v === false) return '';
    return String(v).replace(/[&<>"']/g, (c) => ESC[c]);
  }
  function html(strings, ...vals) {
    let out = '';
    strings.forEach((s, i) => { out += s + (i < vals.length ? fmt(vals[i]) : ''); });
    return new Raw(out);
  }

  // ===========================================================================================
  // Dates and times. The server decides "today" (whoami); these only format.
  // ===========================================================================================
  const pad = (n) => String(n).padStart(2, '0');
  const hourLabel = (h) => `${pad(h)}:00`;
  const slotLabel = (h) => `${pad(h)}:00–${pad(h + 1)}:00`;
  const utc = (d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1, dd)); };
  const isoDate = (dt) => `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
  const addDays = (d, n) => { const dt = utc(d); dt.setUTCDate(dt.getUTCDate() + n); return isoDate(dt); };
  const weekday = (d) => DAYS[utc(d).getUTCDay()];
  const longDate = (d) => { const dt = utc(d); return `${DAYS[dt.getUTCDay()]}, ${dt.getUTCDate()} ${MONTHS[dt.getUTCMonth()].slice(0, 3)} ${dt.getUTCFullYear()}`; };
  const monthLabel = (m) => { const [y, mm] = m.split('-').map(Number); return `${MONTHS[mm - 1]} ${y}`; };
  const shiftMonth = (m, n) => { const [y, mm] = m.split('-').map(Number); const dt = new Date(Date.UTC(y, mm - 1 + n, 1)); return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}`; };
  const validDate = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && isoDate(utc(d)) === d;
  const validMonth = (m) => typeof m === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(m);
  const statusLabel = (s) => (s === 'CONFIRMED' ? 'Booked' : 'Cancelled');
  const bar = (p) => `bar w${Math.max(0, Math.min(100, Math.round(Number(p) || 0)))}`;
  const num = (v) => Number(v) || 0;

  // ===========================================================================================
  // Talking to the database
  // ===========================================================================================
  class AppError extends Error { constructor(code, message) { super(message); this.code = code; } }

  function friendly(error) {
    const m = (error && error.message) || '';
    if (error && error.hint && error.code === 'P0001') return m;
    if (/JWT|token/i.test(m) && /expired|invalid/i.test(m)) return 'Your session has expired. Please log in again.';
    if (/permission denied/i.test(m)) return 'You do not have permission to do this.';
    if (/invalid input syntax/i.test(m)) return 'Some of the input is not valid.';
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return 'Could not reach the server. Check your connection and try again.';
    return m || 'Something went wrong. Please try again.';
  }

  async function rpc(fn, args) {
    let res;
    try { res = await sb.rpc(fn, args || {}); } catch (e) { throw new AppError('NETWORK', friendly(e)); }
    if (res.error) {
      const err = new AppError(res.error.hint || res.error.code || 'ERROR', friendly(res.error));
      if (err.code === 'INACTIVE' || /expired/.test(err.message)) { await signOut(err.message); }
      throw err;
    }
    return res.data;
  }

  async function loadMe() {
    const { data } = await sb.auth.getSession();
    me = null;
    if (data.session) {
      try {
        me = await rpc('whoami');
      } catch (e) {
        if (e.code === 'FORBIDDEN') await signOut('This account has no profile. Contact the administrator.');
        else if (e.code !== 'INACTIVE') throw e;
      }
    }
    site = me || await rpc('site_info');
  }

  async function signOut(message) {
    me = null;
    try { await sb.auth.signOut(); } catch { /* already signed out */ }
    if (message) flash = { err: true, text: message };
    go(message ? '/login' : '/availability');
  }

  // ===========================================================================================
  // Routing: #/path?query
  // ===========================================================================================
  function parseHash() {
    const h = location.hash.replace(/^#/, '') || '/';
    const i = h.indexOf('?');
    return { path: i < 0 ? h : h.slice(0, i), q: new URLSearchParams(i < 0 ? '' : h.slice(i + 1)) };
  }
  function qs(obj) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(obj)) if (v !== undefined && v !== null && v !== '') p.set(k, v);
    const s = p.toString();
    return s ? `?${s}` : '';
  }
  function go(path) {
    const target = `#${path}`;
    if (location.hash === target) route(); else location.hash = target;
  }
  const homeFor = (role) => (role === 'ADMIN' ? '/admin' : role === 'MANAGER' ? '/reports/daily' : '/availability');
  const PUBLIC = ['/availability', '/login', '/signup', '/forgot'];
  const AUTH_PAGES = ['/login', '/signup', '/forgot'];
  /** Where to go after logging in: only a path inside this site. */
  const safeNext = (n) => (typeof n === 'string' && /^\/[a-z]/.test(n) && !AUTH_PAGES.includes(n.split('?')[0]) ? n : null);

  const ADMIN = ['ADMIN'];
  const BOOKERS = ['ADMIN', ...HOLDERS];
  const REPORTERS = ['ADMIN', 'MANAGER'];
  const routes = [
    [/^\/availability$/, pageAvailability, null],
    [/^\/book$/, pageBook, BOOKERS],
    [/^\/bookings$/, pageMyBookings, HOLDERS],
    [/^\/booking\/([A-Z0-9-]+)$/, pageBooking, BOOKERS],
    [/^\/admin$/, pageOverview, ADMIN],
    [/^\/admin\/bookings$/, pageRecords, ADMIN],
    [/^\/admin\/bookings\/new$/, (ctx) => pageBookingForm(ctx, null), ADMIN],
    [/^\/admin\/booking\/([A-Z0-9-]+)\/move$/, (ctx) => pageBookingForm(ctx, ctx.m[1]), ADMIN],
    [/^\/admin\/facilities$/, pageFacilities, ADMIN],
    [/^\/admin\/facility\/([A-Z]+)$/, pageFacility, ADMIN],
    [/^\/admin\/schedule$/, pageSchedule, ADMIN],
    [/^\/admin\/users$/, pageUsers, ADMIN],
    [/^\/admin\/user\/([A-Za-z0-9]+)$/, pageUser, ADMIN],
    [/^\/reports\/daily$/, pageDaily, REPORTERS],
    [/^\/reports\/monthly$/, pageMonthly, REPORTERS],
    [/^\/account$/, pageAccount, null],
  ];

  let seq = 0;
  async function route() {
    const mine = ++seq;
    clearInterval(timer);
    timer = null;
    const { path, q } = parseHash();

    if (recovering) return show(pageRecover());
    if (!me) {
      if (path === '/' || path === '') { location.replace('#/availability'); return; }
      if (!PUBLIC.includes(path)) {
        flash = { text: 'Log in or create an account to continue.' };
        location.replace(`#/login${qs({ next: location.hash.slice(1) })}`);
        return;
      }
      renderChrome(path);
      if (path === '/login') return show(pageLogin(q));
      if (path === '/signup') return show(pageSignup(q));
      if (path === '/forgot') return show(pageForgot());
    } else if (path === '/' || AUTH_PAGES.includes(path)) {
      location.replace(`#${safeNext(q.get('next')) || homeFor(me.role)}`);
      return;
    }

    if (me) renderChrome(path);
    const r = routes.map(([re, fn, roles]) => ({ m: path.match(re), fn, roles })).find((x) => x.m);
    if (!r) return show({ title: 'Not found', body: html`<div class="head"><h1>Not found</h1></div><p>That page does not exist. <a href="#/">Back to start</a></p>` });
    if (r.roles && !r.roles.includes(me.role)) {
      return show({ title: 'Access denied', body: html`<div class="head"><h1>Access denied</h1></div><p>You do not have permission to open this page.</p>` });
    }
    try {
      const page = await r.fn({ m: r.m, q, path });
      if (mine === seq) show(page);
    } catch (e) {
      if (mine !== seq) return;
      show({ title: 'Problem', body: html`<div class="head"><h1>Could not load this page</h1></div>
        <p class="msg msg-err" role="alert">${e.message}</p><p><a href="#/">Back to start</a></p>` });
    }
  }

  function show(page) {
    if (!page) return;
    document.title = `${page.title ? page.title + ' · ' : ''}BINUS Sports Hall`;
    const f = flash;
    flash = null;
    main.innerHTML = (f ? `<p class="msg${f.err ? ' msg-err' : ''}" role="status">${fmt(f.text)}</p>` : '') + page.body;
    if (page.mount) page.mount(main);
    main.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }

  function renderChrome(path) {
    if (!me) {
      navEl.innerHTML = fmt(html`<a href="#/availability"${new Raw(path === '/availability' ? ' aria-current="page"' : '')}>Availability</a>`);
      whoEl.innerHTML = fmt(html`<a href="#/login">Log in</a><span class="sep">·</span><a href="#/signup">Create account</a>`);
      return;
    }
    const links = me.role === 'ADMIN'
      ? [['/admin', 'Overview'], ['/availability', 'Availability'], ['/admin/bookings', 'Bookings'], ['/admin/facilities', 'Facilities'],
        ['/admin/schedule', 'Schedule'], ['/admin/users', 'Users'], ['/reports/daily', 'Reports']]
      : me.role === 'MANAGER'
        ? [['/availability', 'Schedule'], ['/reports/daily', 'Daily report'], ['/reports/monthly', 'Monthly report']]
        : [['/availability', 'Availability'], ['/bookings', 'My bookings']];
    const active = (href) => href === '/admin' ? path === '/admin'
      : href === '/reports/daily' && me.role === 'ADMIN' ? path.startsWith('/reports')
        : href === '/bookings' ? path === '/bookings' || path.startsWith('/booking/')
          : path === href || path.startsWith(href + '/') || (href === '/admin/bookings' && path.startsWith('/admin/booking/'))
            || (href === '/admin/facilities' && path.startsWith('/admin/facility/')) || (href === '/admin/users' && path.startsWith('/admin/user/'));
    navEl.innerHTML = fmt(links.map(([href, label]) => html`<a href="#${href}"${new Raw(active(href) ? ' aria-current="page"' : '')}>${label}</a>`));
    whoEl.innerHTML = fmt(html`<a href="#/account" class="me" title="Account and password">${me.name}</a><span class="sep">·</span><span class="muted">${ROLE[me.role]}</span><span class="sep">·</span>
      <button class="linkbtn" type="button" id="logout">Log out</button>`);
    document.getElementById('logout').onclick = () => signOut();
  }

  // ===========================================================================================
  // Forms: confirm dialog, busy state, errors shown above the form
  // ===========================================================================================
  let dialog = null;
  function confirmDialog(message) {
    if (typeof HTMLDialogElement !== 'function') return Promise.resolve(window.confirm(message));
    if (!dialog) {
      dialog = document.createElement('dialog');
      dialog.className = 'confirm';
      dialog.innerHTML = '<p></p><div class="row"><button type="button" class="btn btn-quiet">No, go back</button>' +
        '<button type="button" class="btn btn-danger">Yes, continue</button></div>';
      document.body.appendChild(dialog);
    }
    dialog.querySelector('p').textContent = message;
    const [no, yes] = dialog.querySelectorAll('button');
    return new Promise((resolve) => {
      no.onclick = () => { dialog.close(); resolve(false); };
      yes.onclick = () => { dialog.close(); resolve(true); };
      dialog.oncancel = () => resolve(false);
      dialog.showModal();
      no.focus();
    });
  }

  function formError(form, message) {
    let box = form.previousElementSibling;
    if (!box || !box.classList.contains('form-err')) {
      box = document.createElement('p');
      box.className = 'msg msg-err form-err';
      box.setAttribute('role', 'alert');
      form.parentNode.insertBefore(box, form);
    }
    box.hidden = !message;
    box.textContent = message || '';
    if (message) box.scrollIntoView({ block: 'nearest' });
  }

  /** Wire every form matching selector: confirm (data-confirm), busy state, errors. */
  function onSubmit(root, selector, handler) {
    root.querySelectorAll(selector).forEach((form) => {
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        if (form.dataset.confirm && !(await confirmDialog(form.dataset.confirm))) return;
        const buttons = form.querySelectorAll('button');
        buttons.forEach((b) => { b.disabled = true; b.setAttribute('aria-busy', 'true'); });
        formError(form, '');
        try {
          await handler(Object.fromEntries(new FormData(form)), form, new FormData(form));
        } catch (err) {
          formError(form, err.message);
        } finally {
          buttons.forEach((b) => { b.disabled = false; b.removeAttribute('aria-busy'); });
        }
      });
    });
  }

  const intOrNull = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  const options = (list, selected, valueOf, labelOf, extra) =>
    list.map((x) => html`<option value="${valueOf(x)}"${new Raw(String(valueOf(x)) === String(selected) ? ' selected' : '')}${new Raw(extra ? extra(x) : '')}>${labelOf(x)}</option>`);
  const hourOptions = (selected) => options(range(site.open_hour, site.close_hour), selected, (h) => h, slotLabel);
  function range(a, b) { const out = []; for (let i = a; i < b; i++) out.push(i); return out; }

  // ===========================================================================================
  // Signed out: log in, create password, forgot password, set new password
  // ===========================================================================================
  const siteUrl = () => location.origin + location.pathname;

  function pageLogin(q) {
    const next = safeNext(q && q.get('next'));
    return {
      title: 'Log in',
      body: html`<div class="login">
        <h1>Log in</h1>
        <p class="sub">Sports facility booking, BINUS @Malang.</p>
        <form id="f" class="stack" novalidate>
          <label for="email">Email</label>
          <input id="email" name="email" type="email" autocomplete="username" required autofocus>
          <label for="password">Password</label>
          <input id="password" name="password" type="password" autocomplete="current-password" required>
          <button class="btn" type="submit">Log in</button>
        </form>
        <p class="alt"><a href="#/signup${qs({ next })}">No account yet? Create one</a><a href="#/forgot">Forgot password?</a></p>
        <p class="hint">You can look at the schedule without an account. Booking needs one.</p>
      </div>`,
      mount(root) {
        onSubmit(root, '#f', async ({ email, password }) => {
          if (!email.trim() || !password) throw new Error('Email and password cannot be empty');
          const { error } = await sb.auth.signInWithPassword({ email: email.trim(), password });
          if (error) {
            if (/confirm/i.test(error.message)) throw new Error('Confirm your email first: open the link we sent you, then log in.');
            if (/rate|too many/i.test(error.message)) throw new Error('Too many attempts. Wait a few minutes and try again.');
            throw new Error('Invalid email or password');
          }
          await loadMe();
          if (me) go(next || homeFor(me.role));
        });
      },
    };
  }

  function pageSignup(q) {
    const next = safeNext(q && q.get('next'));
    return {
      title: 'Create account',
      body: html`<div class="login">
        <h1>Create account</h1>
        <p class="sub">For BINUS students, lecturers and staff.</p>
        <form id="f" class="stack" novalidate>
          <label for="email">Email</label>
          <input id="email" name="email" type="email" autocomplete="email" required autofocus>
          <label for="user_id">NIM / NIP</label>
          <input id="user_id" name="user_id" required pattern="[A-Za-z0-9]{3,20}" maxlength="20" autocapitalize="characters" spellcheck="false">
          <label for="name">Full name</label>
          <input id="name" name="name" autocomplete="name" required maxlength="80">
          <label for="role">I am a</label>
          <select id="role" name="role">${options(HOLDERS, 'STUDENT', (r) => r, (r) => ROLE[r])}</select>
          <label for="password">Password <span class="muted">(at least 8 characters)</span></label>
          <input id="password" name="password" type="password" autocomplete="new-password" minlength="8" required>
          <label for="password2">Repeat password</label>
          <input id="password2" name="password2" type="password" autocomplete="new-password" minlength="8" required>
          <button class="btn" type="submit">Create account</button>
        </form>
        <p class="alt"><a href="#/login${qs({ next })}">Already have an account? Log in</a></p>
      </div>`,
      mount(root) {
        onSubmit(root, '#f', async ({ email, user_id: userId, name, role, password, password2 }, form) => {
          email = email.trim();
          userId = userId.trim();
          name = name.trim().replace(/\s+/g, ' ');
          if (!email) throw new Error('Enter your email');
          if (!/^[A-Za-z0-9]{3,20}$/.test(userId)) throw new Error('NIM / NIP must be 3–20 letters or digits, no spaces');
          if (!name) throw new Error('Enter your full name');
          if (password.length < 8) throw new Error('Password must be at least 8 characters');
          if (password !== password2) throw new Error('The two passwords are not the same');
          const { data, error } = await sb.auth.signUp({ email, password,
            options: { emailRedirectTo: siteUrl(), data: { user_id: userId, name, role } } });
          if (error) {
            if (/saving new user|database error/i.test(error.message)) {
              throw new Error(`NIM / NIP ${userId} is already registered, or some details are not valid. If it is yours, log in instead.`);
            }
            if (/registered|exists/i.test(error.message)) throw new Error('This email already has an account. Log in instead.');
            if (/rate|too many/i.test(error.message)) throw new Error('Too many sign-ups right now. Wait a few minutes and try again.');
            throw new Error(error.message);
          }
          if (data.session) {
            await loadMe();
            if (me) { flash = { text: `Welcome, ${me.name}. Your account is ready.` }; go(next || homeFor(me.role)); }
            return;
          }
          form.outerHTML = fmt(html`<p class="msg" role="status">Check your inbox: open the link we sent to ${email} to confirm, then log in.</p>`);
        });
      },
    };
  }

  function pageForgot() {
    return {
      title: 'Forgot password',
      body: html`<div class="login">
        <h1>Forgot password</h1>
        <p class="sub">We will email you a link to set a new one.</p>
        <form id="f" class="stack" novalidate>
          <label for="email">Email</label>
          <input id="email" name="email" type="email" autocomplete="username" required autofocus>
          <button class="btn" type="submit">Send link</button>
        </form>
        <p class="alt"><a href="#/login">Back to log in</a></p>
      </div>`,
      mount(root) {
        onSubmit(root, '#f', async ({ email }, form) => {
          if (!email.trim()) throw new Error('Enter your email');
          const { error } = await sb.auth.resetPasswordForEmail(email.trim(), { redirectTo: siteUrl() });
          if (error && /rate|too many/i.test(error.message)) throw new Error('Too many requests. Wait a few minutes and try again.');
          form.outerHTML = fmt(html`<p class="msg" role="status">If ${email.trim()} has an account, a link is on its way.</p>`);
        });
      },
    };
  }

  function pageRecover() {
    renderChrome();
    return {
      title: 'Set a new password',
      body: html`<div class="login">
        <h1>Set a new password</h1>
        <form id="f" class="stack" novalidate>
          <label for="password">New password <span class="muted">(at least 8 characters)</span></label>
          <input id="password" name="password" type="password" autocomplete="new-password" minlength="8" required autofocus>
          <label for="password2">Repeat password</label>
          <input id="password2" name="password2" type="password" autocomplete="new-password" minlength="8" required>
          <button class="btn" type="submit">Save password</button>
        </form>
      </div>`,
      mount(root) {
        onSubmit(root, '#f', async ({ password, password2 }) => {
          if (password.length < 8) throw new Error('Password must be at least 8 characters');
          if (password !== password2) throw new Error('The two passwords are not the same');
          const { error } = await sb.auth.updateUser({ password });
          if (error) throw new Error(error.message);
          recovering = false;
          await loadMe();
          flash = { text: 'Password changed.' };
          go(me ? homeFor(me.role) : '/availability');
        });
      },
    };
  }

  // ===========================================================================================
  // Availability (FR-03..FR-05)
  // ===========================================================================================
  function cellView(c, date) {
    switch (c.state) {
      case 'AVAILABLE':
        if (!me) {
          return { cls: 'c-free', text: 'Book', title: 'Log in to book',
            href: `#/login${qs({ next: `/book${qs({ facility: c.f, date, hour: c.h })}` })}` };
        }
        return BOOKERS.includes(me.role)
          ? { cls: 'c-free', text: 'Book', href: `#/book${qs({ facility: c.f, date, hour: c.h })}`, title: `Available, ${slotLabel(c.h)}` }
          : { cls: 'c-free c-ro', text: 'Available', title: 'Available' };
      case 'BOOKED':
        if (c.yours) return { cls: 'c-yours', text: `Yours · ${c.booking_id}`, href: `#/booking/${c.booking_id}`, title: 'Your booking' };
        if (c.user_name) {
          return { cls: 'c-booked', text: `Booked · ${c.user_name}`, title: `Booked by ${c.user_name}`,
            href: me && me.role === 'ADMIN' ? `#/booking/${c.booking_id}` : null };
        }
        return { cls: 'c-booked', text: 'Booked', title: 'Already booked' };
      case 'PASSED':
        return { cls: 'c-off' + (c.yours ? ' c-yours-off' : ''), text: c.yours ? 'Yours · passed' : c.booked ? 'Booked · passed' : 'Passed',
          title: 'This time slot has already passed' };
      case 'CLOSED': return { cls: 'c-off', text: 'Closed', title: `Closed: ${c.reason || ''}` };
      default: return { cls: 'c-off', text: 'Maintenance', title: 'Facility under maintenance' };
    }
  }

  function gridBody(g, fac) {
    const byKey = new Map(g.cells.map((c) => [`${c.f}|${c.h}`, c]));
    return range(g.open_hour, g.close_hour).map((h) => html`<tr>
      <th scope="row" class="num t-col">${slotLabel(h)}</th>
      ${g.facilities.map((f) => {
        const c = byKey.get(`${f.id}|${h}`);
        const v = cellView(c, g.date);
        return html`<td class="cell ${v.cls}${f.id !== fac ? ' m-hide' : ''}" data-fac="${f.id}" title="${v.title}">${v.href
          ? html`<a href="${v.href}">${v.text}</a>` : html`<span>${v.text}</span>`}</td>`;
      })}</tr>`);
  }

  async function pageAvailability({ q }) {
    const staff = Boolean(me && REPORTERS.includes(me.role));
    const today = site.today;
    const horizon = addDays(today, site.horizon);
    let date = q.get('date') || today;
    let notice = null;
    if (!validDate(date)) { date = today; notice = 'That date is not valid. Showing today.'; }
    if (!staff && date < today) { date = today; notice = 'Past dates cannot be viewed. Showing today.'; }
    if (!staff && date > horizon) { date = horizon; notice = `Bookings can be made up to ${site.horizon} days ahead.`; }
    const g = await rpc('availability', { p_date: date });
    let fac = g.facilities.some((f) => f.id === q.get('fac')) ? q.get('fac') : (g.facilities[0] || {}).id;
    const prev = staff || date > today ? addDays(date, -1) : null;
    const next = staff || date < horizon ? addDays(date, 1) : null;
    const days = range(0, 7).map((i) => addDays(today, i));
    const link = (d, f) => `#/availability${qs({ date: d, fac: f })}`;

    return {
      title: 'Availability',
      body: html`<div class="head">
        <h1>${me && me.role === 'MANAGER' ? 'Facility schedule' : 'Availability'}</h1>
        <p class="sub">${longDate(date)} · ${hourLabel(g.open_hour)}–${hourLabel(g.close_hour)}, 1-hour slots${!me || BOOKERS.includes(me.role) ? '' : ' · view only'}</p>
      </div>
      ${!me ? html`<p class="msg" role="status">You are viewing as a guest. <a href="#/login">Log in</a> or <a href="#/signup">create an account</a> to book a slot.</p>` : ''}
      ${notice ? html`<p class="msg" role="status">${notice}</p>` : ''}
      <nav class="datebar" aria-label="Choose date">
        ${prev ? html`<a href="${link(prev, fac)}" rel="prev">← Prev</a>` : html`<span class="muted">← Prev</span>`}
        <form class="datepick" id="datepick">
          <label for="date" class="sr">Date</label>
          <input type="date" id="date" name="date" value="${date}"${new Raw(staff ? '' : ` min="${today}" max="${horizon}"`)}>
          <button class="btn btn-quiet" type="submit">Go</button>
        </form>
        ${next ? html`<a href="${link(next, fac)}" rel="next">Next →</a>` : html`<span class="muted">Next →</span>`}
      </nav>
      <nav class="days" aria-label="Next 7 days">
        ${days.map((d) => html`<a href="${link(d, fac)}"${new Raw(d === date ? ' aria-current="date"' : '')}>${d === today ? 'Today' : weekday(d)} <span class="num">${Number(d.slice(8))}</span></a>`)}
      </nav>
      ${!g.facilities.length ? html`<p>No facilities have been set up yet.</p>` : html`
      <nav class="factabs" aria-label="Facility">
        ${g.facilities.map((f) => html`<a href="${link(date, f.id)}" data-fac-tab="${f.id}"${new Raw(f.id === fac ? ' aria-current="true"' : '')}>${f.name}</a>`)}
      </nav>
      <table class="grid">
        <caption class="sr">Availability on ${longDate(date)}</caption>
        <thead><tr><th scope="col" class="t-col">Time</th>
          ${g.facilities.map((f) => html`<th scope="col" class="${f.id !== fac ? 'm-hide' : ''}" data-fac="${f.id}">${f.name}${f.status === 'MAINTENANCE' ? html`<span class="th-note">Maintenance</span>` : ''}</th>`)}
        </tr></thead>
        <tbody id="grid-body">${gridBody(g, fac)}</tbody>
      </table>
      <p class="legend small muted">Book = free slot · Booked = taken · Yours = your booking · Passed, Closed and Maintenance cannot be booked. <span id="refreshed">Updates every 30 seconds.</span></p>`}`,
      mount(root) {
        root.querySelector('#datepick').addEventListener('submit', (e) => {
          e.preventDefault();
          go(`/availability${qs({ date: root.querySelector('#date').value, fac })}`);
        });
        root.querySelectorAll('[data-fac-tab]').forEach((tab) => tab.addEventListener('click', (e) => {
          e.preventDefault();
          fac = tab.dataset.facTab;
          root.querySelectorAll('[data-fac-tab]').forEach((t) => t.removeAttribute('aria-current'));
          tab.setAttribute('aria-current', 'true');
          root.querySelectorAll('.grid [data-fac]').forEach((c) => c.classList.toggle('m-hide', c.dataset.fac !== fac));
          history.replaceState(null, '', link(date, fac));
        }));
        // NFR-08: changes made by others appear within 30 seconds
        const body = root.querySelector('#grid-body');
        if (!body) return;
        timer = setInterval(async () => {
          if (document.hidden) return;
          try {
            const fresh = await rpc('availability', { p_date: date });
            body.innerHTML = fmt(gridBody(fresh, fac));
            const s = root.querySelector('#refreshed');
            const d = new Date();
            if (s) s.textContent = `Updated ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.`;
          } catch { /* keep the current view */ }
        }, 30000);
      },
    };
  }

  // ===========================================================================================
  // Book (FR-06..FR-09)
  // ===========================================================================================
  async function pageBook({ q }) {
    const input = { facility: q.get('facility') || '', date: q.get('date') || '', hour: intOrNull(q.get('hour')) };
    const back = `#/availability${qs({ date: validDate(input.date) ? input.date : '' })}`;
    let slot = null;
    let error = null;
    try {
      slot = await rpc('check_slot', { p_facility: input.facility, p_date: validDate(input.date) ? input.date : null, p_hour: input.hour });
    } catch (e) { error = e.message; }
    const holders = slot && me.role === 'ADMIN' ? (await rpc('list_users', { p_status: 'ACTIVE' })).filter((u) => HOLDERS.includes(u.role)) : [];

    return {
      title: 'Confirm booking',
      body: html`<div class="head"><h1>Confirm booking</h1><p class="sub">Check the details, then confirm.</p></div>
      ${error ? html`<p class="msg msg-err" role="alert">${error}</p><p><a href="${back}">Back to availability</a></p>` : html`
      <dl class="dl">
        <dt>Facility</dt><dd>${slot.facility_name}</dd>
        <dt>Date</dt><dd>${longDate(slot.booking_date)}</dd>
        <dt>Time</dt><dd class="num">${slotLabel(slot.start_hour)}</dd>
        ${me.role !== 'ADMIN' ? html`<dt>Booked for</dt><dd>${me.name} <span class="muted">${me.user_id}</span></dd>` : ''}
      </dl>
      <form id="f" class="stack narrow">
        ${me.role === 'ADMIN' ? html`<label for="user">Booked for</label>
          <select id="user" name="user" required><option value="">Choose a student, lecturer or staff member</option>
            ${options(holders, '', (u) => u.user_id, (u) => `${u.name} · ${u.user_id} · ${ROLE[u.role]}`)}
          </select>` : ''}
        <div class="row"><button class="btn" type="submit">Confirm booking</button><a href="${back}">Back</a></div>
      </form>`}`,
      mount(root) {
        onSubmit(root, '#f', async ({ user }) => {
          const b = await rpc('book_slot', { p_facility: slot.facility_id, p_date: slot.booking_date, p_hour: slot.start_hour,
            p_user: me.role === 'ADMIN' ? user || null : null });
          flash = { text: `Booking confirmed. Your Booking ID is ${b.booking_id}.` };
          go(`/booking/${b.booking_id}`);
        });
      },
    };
  }

  // ===========================================================================================
  // History and one booking (FR-10..FR-12)
  // ===========================================================================================
  async function pageMyBookings({ q }) {
    const tab = ['upcoming', 'past', 'cancelled'].includes(q.get('tab')) ? q.get('tab') : 'upcoming';
    const rows = await rpc('my_bookings', { p_tab: tab });
    return {
      title: 'My bookings',
      body: html`<div class="head"><h1>My bookings</h1><p class="sub">Bookings can be cancelled until the slot starts.</p></div>
      <nav class="tabs" aria-label="Booking history">
        ${[['upcoming', 'Upcoming'], ['past', 'Past'], ['cancelled', 'Cancelled']].map(([k, label]) =>
          html`<a href="#/bookings?tab=${k}"${new Raw(tab === k ? ' aria-current="page"' : '')}>${label}</a>`)}
      </nav>
      ${!rows.length ? html`<p class="empty">${tab === 'upcoming' ? html`No upcoming bookings. <a href="#/availability">Find a free slot</a>.`
        : tab === 'past' ? 'No past bookings.' : 'No cancelled bookings.'}</p>` : html`
      <table class="tbl">
        <thead><tr><th scope="col">Booking ID</th><th scope="col">Facility</th><th scope="col">Date</th><th scope="col">Time</th><th scope="col">Status</th><th scope="col"><span class="sr">Action</span></th></tr></thead>
        <tbody>${rows.map((b) => html`<tr>
          <td><a class="id" href="#/booking/${b.booking_id}">${b.booking_id}</a></td>
          <td>${b.facility_name}</td>
          <td class="num">${longDate(b.booking_date)}</td>
          <td class="num">${slotLabel(b.start_hour)}</td>
          <td>${statusLabel(b.status)}${b.status === 'CANCELLED' ? html` <span class="muted small">${b.cancelled_at}</span>` : ''}</td>
          <td class="act">${b.cancellable ? html`<form class="inline cancel" data-id="${b.booking_id}"
            data-confirm="Cancel booking ${b.booking_id}, ${b.facility_name}, ${longDate(b.booking_date)} ${slotLabel(b.start_hour)}?">
            <button class="linkbtn danger" type="submit">Cancel</button></form>` : ''}</td>
        </tr>`)}</tbody>
      </table>`}`,
      mount(root) {
        onSubmit(root, 'form.cancel', async (_, form) => {
          await rpc('cancel_booking', { p_id: form.dataset.id });
          flash = { text: 'Cancellation successful. The slot is now available to others.' };
          route();
        });
      },
    };
  }

  async function pageBooking({ m }) {
    const b = await rpc('get_booking', { p_id: m[1] });
    const movedTo = b.cancel_reason && /^Moved to (BK-[0-9A-Z-]+)$/.exec(b.cancel_reason);
    const admin = me.role === 'ADMIN';
    return {
      title: `Booking ${b.booking_id}`,
      body: html`<div class="head"><h1>Booking <span class="id">${b.booking_id}</span></h1>
        <p class="sub">${statusLabel(b.status)} · ${b.facility_name} · ${longDate(b.booking_date)} · ${slotLabel(b.start_hour)}</p></div>
      <dl class="dl">
        <dt>Booking ID</dt><dd class="id">${b.booking_id}</dd>
        <dt>Status</dt><dd>${statusLabel(b.status)}</dd>
        <dt>Facility</dt><dd>${b.facility_name}</dd>
        <dt>Date</dt><dd>${longDate(b.booking_date)}</dd>
        <dt>Time</dt><dd class="num">${slotLabel(b.start_hour)}</dd>
        <dt>Booked for</dt><dd>${b.user_name} <span class="muted">${b.user_id} · ${ROLE[b.user_role]}</span></dd>
        <dt>Booked at</dt><dd class="num">${b.created_at} WIB${b.self_booked ? '' : html` <span class="muted">by ${b.created_by_name}</span>`}</dd>
        ${b.status === 'CANCELLED' ? html`<dt>Cancelled at</dt><dd class="num">${b.cancelled_at} WIB <span class="muted">by ${b.cancelled_by_name}</span></dd>
          ${b.cancel_reason ? html`<dt>Reason</dt><dd>${movedTo ? html`Moved to <a class="id" href="#/booking/${movedTo[1]}">${movedTo[1]}</a>` : b.cancel_reason}</dd>` : ''}` : ''}
      </dl>
      ${b.cancellable ? html`<form id="f" class="stack narrow" data-confirm="Cancel this booking? The slot becomes available to others immediately.">
        <label for="reason">Reason <span class="muted">(optional)</span></label>
        <input id="reason" name="reason" maxlength="200">
        <div class="row"><button class="btn btn-danger" type="submit">Cancel booking</button>
          ${admin ? html`<a href="#/admin/booking/${b.booking_id}/move">Move booking</a>` : ''}</div>
      </form>` : b.status === 'CONFIRMED' ? html`<p class="muted">This slot has started, so the booking can no longer be cancelled.</p>` : ''}
      <p><a href="${admin ? '#/admin/bookings' : '#/bookings'}">Back to ${admin ? 'booking records' : 'my bookings'}</a> · <a href="#/availability?date=${b.booking_date}">Availability on this date</a></p>`,
      mount(root) {
        onSubmit(root, '#f', async ({ reason }) => {
          await rpc('cancel_booking', { p_id: b.booking_id, p_reason: reason || null });
          flash = { text: 'Cancellation successful. The slot is now available to others.' };
          route();
        });
      },
    };
  }

  // ===========================================================================================
  // Admin: overview, booking records, new / move booking (FR-15)
  // ===========================================================================================
  async function pageOverview() {
    const o = await rpc('admin_overview');
    return {
      title: 'Overview',
      body: html`<div class="head"><h1>Overview</h1><p class="sub">${longDate(o.today)}</p></div>
      <dl class="stats">
        <div><dt>Booked today</dt><dd class="num">${o.booked_today}</dd></div>
        <div><dt>Cancelled today</dt><dd class="num">${o.cancelled_today}</dd></div>
        <div><dt>Upcoming, later days</dt><dd class="num">${o.upcoming_later}</dd></div>
        <div><dt>In maintenance</dt><dd class="num">${o.maintenance.length}</dd></div>
      </dl>
      <section class="block"><h2>Next 3 hours</h2>
        ${!o.next_hours.length ? html`<p class="empty">No bookings in the next 3 hours.</p>` : html`<table class="tbl">
          <thead><tr><th scope="col">Time</th><th scope="col">Facility</th><th scope="col">User</th><th scope="col">Booking ID</th></tr></thead>
          <tbody>${o.next_hours.map((b) => html`<tr><td class="num">${slotLabel(b.start_hour)}</td><td>${b.facility_name}</td>
            <td>${b.user_name} <span class="muted">${b.user_id}</span></td><td><a class="id" href="#/booking/${b.booking_id}">${b.booking_id}</a></td></tr>`)}</tbody>
        </table>`}</section>
      <section class="block"><h2>Facilities in maintenance</h2>
        ${!o.maintenance.length ? html`<p class="empty">All facilities are active.</p>`
          : html`<ul class="plain">${o.maintenance.map((f) => html`<li><a href="#/admin/facility/${f.facility_id}">${f.name}</a></li>`)}</ul>`}</section>
      <section class="block"><h2>Upcoming closures</h2>
        ${!o.blocks.length ? html`<p class="empty">No closures scheduled.</p>` : html`<ul class="plain">${o.blocks.map((k) =>
          html`<li><span class="num">${k.block_date}</span> · ${k.start_hour === null ? 'whole day' : slotLabel(k.start_hour)} · ${k.facility_name || 'All facilities'} · ${k.reason}</li>`)}</ul>`}
        <p><a href="#/admin/schedule">Manage schedule</a></p></section>`,
    };
  }

  async function pageRecords({ q }) {
    const filters = { from: q.get('from') || '', to: q.get('to') || '', facility: q.get('facility') || '',
      status: q.get('status') || '', user: q.get('user') || '', id: q.get('id') || '' };
    const page = Number(q.get('page')) || 1;
    const [r, facilities] = await Promise.all([
      rpc('search_bookings', { p_from: validDate(filters.from) ? filters.from : null, p_to: validDate(filters.to) ? filters.to : null,
        p_facility: filters.facility || null, p_status: filters.status || null, p_user: filters.user || null, p_id: filters.id || null, p_page: page }),
      rpc('list_facilities'),
    ]);
    return {
      title: 'Booking records',
      body: html`<div class="head"><h1>Booking records</h1><p class="sub">${r.total} record${r.total === 1 ? '' : 's'} · newest date first</p></div>
      <form id="filters" class="filters">
        <div><label for="f-from">From</label><input type="date" id="f-from" name="from" value="${filters.from}"></div>
        <div><label for="f-to">To</label><input type="date" id="f-to" name="to" value="${filters.to}"></div>
        <div><label for="f-fac">Facility</label><select id="f-fac" name="facility"><option value="">All</option>
          ${options(facilities, filters.facility, (f) => f.facility_id, (f) => f.name)}</select></div>
        <div><label for="f-status">Status</label><select id="f-status" name="status"><option value="">All</option>
          ${options([['CONFIRMED', 'Booked'], ['CANCELLED', 'Cancelled']], filters.status, (x) => x[0], (x) => x[1])}</select></div>
        <div><label for="f-user">User ID or name</label><input id="f-user" name="user" value="${filters.user}"></div>
        <div><label for="f-id">Booking ID</label><input id="f-id" name="id" value="${filters.id}" size="14"></div>
        <div class="filters-act"><button class="btn btn-quiet" type="submit">Search</button> <a href="#/admin/bookings">Clear</a></div>
      </form>
      <p><a class="btn" href="#/admin/bookings/new">New booking</a></p>
      ${!r.rows.length ? html`<p class="empty">No bookings match these filters.</p>` : html`
      <table class="tbl">
        <thead><tr><th scope="col">Booking ID</th><th scope="col">Date</th><th scope="col">Time</th><th scope="col">Facility</th><th scope="col">User</th><th scope="col">Status</th><th scope="col"><span class="sr">Actions</span></th></tr></thead>
        <tbody>${r.rows.map((b) => html`<tr${new Raw(b.status === 'CANCELLED' ? ' class="row-off"' : '')}>
          <td><a class="id" href="#/booking/${b.booking_id}">${b.booking_id}</a></td>
          <td class="num">${b.booking_date} <span class="muted">${weekday(b.booking_date)}</span></td>
          <td class="num">${slotLabel(b.start_hour)}</td>
          <td>${b.facility_name}</td>
          <td><a href="#/admin/user/${b.user_id}">${b.user_name}</a> <span class="muted">${b.user_id}</span></td>
          <td>${statusLabel(b.status)}</td>
          <td class="act">${b.cancellable ? html`<a href="#/admin/booking/${b.booking_id}/move">Move</a>
            <form class="inline cancel" data-id="${b.booking_id}" data-confirm="Cancel booking ${b.booking_id} for ${b.user_name}?">
              <button class="linkbtn danger" type="submit">Cancel</button></form>` : ''}</td>
        </tr>`)}</tbody>
      </table>
      ${r.pages > 1 ? html`<nav class="pager" aria-label="Pages">
        ${r.page > 1 ? html`<a href="#/admin/bookings${qs({ ...filters, page: r.page - 1 })}" rel="prev">← Newer</a>` : ''}
        <span class="muted">Page ${r.page} of ${r.pages}</span>
        ${r.page < r.pages ? html`<a href="#/admin/bookings${qs({ ...filters, page: r.page + 1 })}" rel="next">Older →</a>` : ''}
      </nav>` : ''}`}`,
      mount(root) {
        root.querySelector('#filters').addEventListener('submit', (e) => {
          e.preventDefault();
          go(`/admin/bookings${qs(Object.fromEntries(new FormData(e.target)))}`);
        });
        onSubmit(root, 'form.cancel', async (_, form) => {
          await rpc('cancel_booking', { p_id: form.dataset.id, p_reason: 'Cancelled by administrator' });
          flash = { text: 'Cancellation successful. The slot is now available to others.' };
          route();
        });
      },
    };
  }

  async function pageBookingForm({ q }, moveId) {
    const [users, facilities, b] = await Promise.all([
      rpc('list_users', { p_status: 'ACTIVE' }), rpc('list_facilities'), moveId ? rpc('get_booking', { p_id: moveId }) : null,
    ]);
    const holders = users.filter((u) => HOLDERS.includes(u.role));
    const input = b ? { user: b.user_id, facility: b.facility_id, date: b.booking_date, hour: b.start_hour }
      : { user: q.get('user') || '', facility: q.get('facility') || '', date: q.get('date') || site.today, hour: q.get('hour') || '' };
    const blocked = b && (b.status !== 'CONFIRMED' ? 'Only confirmed bookings can be moved.'
      : !b.cancellable ? 'This booking has already started and can no longer be moved.' : null);
    const back = b ? `#/booking/${b.booking_id}` : '#/admin/bookings';
    return {
      title: b ? `Move booking ${b.booking_id}` : 'New booking',
      body: html`<div class="head"><h1>${b ? html`Move booking <span class="id">${b.booking_id}</span>` : 'New booking'}</h1>
        <p class="sub">${b ? 'The old booking is cancelled and a new one is created in one step. If the new slot is not free, nothing changes.'
          : 'Book on behalf of a student, lecturer or staff member. The same rules apply.'}</p></div>
      ${blocked ? html`<p class="msg msg-err" role="alert">${blocked}</p>` : ''}
      <form id="f" class="grid-form">
        <label for="user">Booked for</label>
        <select id="user" name="user" required><option value="">Choose a user</option>
          ${options(holders, input.user, (u) => u.user_id, (u) => `${u.name} · ${u.user_id} · ${ROLE[u.role]}`)}</select>
        <label for="facility">Facility</label>
        <select id="facility" name="facility" required><option value="">Choose a facility</option>
          ${options(facilities, input.facility, (f) => f.facility_id, (f) => f.name + (f.status !== 'ACTIVE' ? ' (maintenance)' : ''),
            (f) => (f.status !== 'ACTIVE' ? ' disabled' : ''))}</select>
        <label for="date">Date</label>
        <input type="date" id="date" name="date" value="${input.date}" min="${site.today}" max="${addDays(site.today, site.horizon)}" required>
        <label for="hour">Time</label>
        <select id="hour" name="hour" required><option value="">Choose a time</option>${hourOptions(input.hour)}</select>
        <span></span>
        <div class="row"><button class="btn" type="submit">${b ? 'Move booking' : 'Create booking'}</button><a href="${back}">Back</a></div>
      </form>`,
      mount(root) {
        onSubmit(root, '#f', async (v) => {
          const nb = b
            ? await rpc('move_booking', { p_id: b.booking_id, p_user: v.user, p_facility: v.facility, p_date: v.date || null, p_hour: intOrNull(v.hour) })
            : await rpc('book_slot', { p_facility: v.facility, p_date: v.date || null, p_hour: intOrNull(v.hour), p_user: v.user || null });
          flash = { text: b ? `Booking moved. ${b.booking_id} was cancelled and replaced by ${nb.booking_id}.`
            : `Booking ${nb.booking_id} created for ${nb.user_name}.` };
          go(`/booking/${nb.booking_id}`);
        });
      },
    };
  }

  /** Bookings that a change touched, with a "cancel selected" form. They are never cancelled automatically. */
  function affectedBlock(rows, heading) {
    if (!rows || !rows.length) return '';
    return html`<section class="block"><h2>${heading}</h2>
      <form id="bulk" data-confirm="Cancel the selected bookings? Users keep the record as cancelled.">
        <table class="tbl"><thead><tr><th scope="col"><span class="sr">Select</span></th><th scope="col">Booking ID</th><th scope="col">Date</th><th scope="col">Time</th><th scope="col">Facility</th><th scope="col">User</th></tr></thead>
        <tbody>${rows.map((b) => html`<tr>
          <td><input type="checkbox" name="ids" value="${b.booking_id}" id="ck-${b.booking_id}" checked></td>
          <td><label for="ck-${b.booking_id}" class="id">${b.booking_id}</label></td>
          <td class="num">${b.booking_date}</td><td class="num">${slotLabel(b.start_hour)}</td>
          <td>${b.facility_name}</td><td>${b.user_name} <span class="muted">${b.user_id}</span></td></tr>`)}</tbody></table>
        <div class="row"><label for="bulk-reason">Reason</label>
          <input id="bulk-reason" name="reason" required maxlength="200" placeholder="e.g. Court maintenance">
          <button class="btn btn-danger" type="submit">Cancel selected bookings</button></div>
      </form></section>`;
  }
  function mountAffected(root) {
    onSubmit(root, '#bulk', async (v, form, fd) => {
      const r = await rpc('cancel_bookings', { p_ids: fd.getAll('ids'), p_reason: v.reason });
      flash = { text: `${r.cancelled} booking${r.cancelled === 1 ? '' : 's'} cancelled.` + (r.skipped.length ? ` Skipped: ${r.skipped.join('; ')}` : '') };
      route();
    });
  }

  // ===========================================================================================
  // Admin: facilities (FR-13)
  // ===========================================================================================
  async function pageFacilities() {
    const list = await rpc('list_facilities');
    return {
      title: 'Facilities',
      body: html`<div class="head"><h1>Facilities</h1><p class="sub">Facilities are never deleted. Set one to maintenance to stop new bookings.</p></div>
      <table class="tbl"><thead><tr><th scope="col">Code</th><th scope="col">Name</th><th scope="col">Status</th><th scope="col"><span class="sr">Action</span></th></tr></thead>
        <tbody>${list.map((f) => html`<tr><td class="id">${f.facility_id}</td><td>${f.name}</td>
          <td>${f.status === 'ACTIVE' ? 'Active' : 'Maintenance'}</td><td class="act"><a href="#/admin/facility/${f.facility_id}">Edit</a></td></tr>`)}</tbody></table>
      <section class="block"><h2>Add facility</h2>
        <form id="add" class="row">
          <label for="facility_id">Code</label>
          <input id="facility_id" name="facility_id" required pattern="[A-Za-z]{2,5}" maxlength="5" size="6" title="2–5 letters">
          <label for="name">Name</label><input id="name" name="name" required maxlength="60">
          <button class="btn" type="submit">Add</button>
        </form></section>`,
      mount(root) {
        onSubmit(root, '#add', async (v) => {
          const f = await rpc('add_facility', { p_id: v.facility_id, p_name: v.name });
          flash = { text: `Facility ${f.name} (${f.facility_id}) added.` };
          route();
        });
      },
    };
  }

  async function pageFacility({ m }) {
    const list = await rpc('list_facilities');
    const f = list.find((x) => x.facility_id === m[1]);
    if (!f) throw new Error('Facility not found');
    const upcoming = await rpc('facility_upcoming', { p_id: f.facility_id });
    const active = f.status === 'ACTIVE';
    return {
      title: f.name,
      body: html`<div class="head"><h1>${f.name} <span class="muted id">${f.facility_id}</span></h1>
        <p class="sub">${active ? 'Active, open for booking' : 'Under maintenance, not bookable'}</p></div>
      <section class="block"><h2>Name</h2>
        <form id="rename" class="row"><label for="name" class="sr">Name</label>
          <input id="name" name="name" value="${f.name}" required maxlength="60">
          <button class="btn btn-quiet" type="submit">Rename</button></form></section>
      <section class="block"><h2>Status</h2>
        <form id="status" class="row"${new Raw(active ? ` data-confirm="${fmt(`Set ${f.name} to maintenance? New bookings will be blocked. Existing bookings are not cancelled automatically.`)}"` : '')}>
          <button class="btn btn-quiet" type="submit">${active ? 'Set to maintenance' : 'Set active'}</button></form></section>
      ${!active ? (upcoming.length ? affectedBlock(upcoming, `Upcoming confirmed bookings (${upcoming.length})`) : html`<p class="empty">No upcoming bookings on this facility.</p>`)
        : upcoming.length ? html`<section class="block"><h2>Upcoming bookings</h2><p>${upcoming.length} confirmed.
          <a href="#/admin/bookings${qs({ facility: f.facility_id, status: 'CONFIRMED', from: site.today })}">View in booking records</a></p></section>` : ''}
      <p><a href="#/admin/facilities">Back to facilities</a></p>`,
      mount(root) {
        onSubmit(root, '#rename', async (v) => {
          await rpc('rename_facility', { p_id: f.facility_id, p_name: v.name });
          flash = { text: 'Facility renamed.' };
          route();
        });
        onSubmit(root, '#status', async () => {
          const r = await rpc('set_facility_status', { p_id: f.facility_id, p_status: active ? 'MAINTENANCE' : 'ACTIVE' });
          flash = { text: active ? `Facility set to maintenance. ${r.length} upcoming booking${r.length === 1 ? '' : 's'} still confirmed.`
            : 'Facility is active and bookable again.' };
          route();
        });
        mountAffected(root);
      },
    };
  }

  // ===========================================================================================
  // Admin: operating schedule and closures (FR-14)
  // ===========================================================================================
  async function pageSchedule(ctx, extra) {
    const [blocks, facilities] = await Promise.all([rpc('list_blocks'), rpc('list_facilities')]);
    const x = extra || {};
    return {
      title: 'Operating schedule',
      body: html`<div class="head"><h1>Operating schedule</h1>
        <p class="sub">Open ${hourLabel(site.open_hour)}–${hourLabel(site.close_hour)} every day, 1-hour slots, last slot starts ${hourLabel(site.close_hour - 1)}.</p></div>
      ${x.notice ? html`<p class="msg" role="status">${x.notice}</p>` : ''}
      ${affectedBlock(x.affected, x.heading)}
      <section class="block"><h2>Opening hours</h2>
        <form id="hours" class="row">
          <label for="open_hour">Opens</label>
          <select id="open_hour" name="open_hour">${options(range(0, 24), site.open_hour, (h) => h, hourLabel)}</select>
          <label for="close_hour">Closes</label>
          <select id="close_hour" name="close_hour">${options(range(1, 25), site.close_hour, (h) => h, hourLabel)}</select>
          <button class="btn btn-quiet" type="submit">Save hours</button>
        </form>
        <p class="small muted">Bookings outside new hours are listed after saving. They are not cancelled automatically.</p></section>
      <section class="block"><h2>Closures</h2>
        ${!blocks.length ? html`<p class="empty">No upcoming closures.</p>` : html`<table class="tbl">
          <thead><tr><th scope="col">Date</th><th scope="col">Time</th><th scope="col">Facility</th><th scope="col">Reason</th><th scope="col"><span class="sr">Action</span></th></tr></thead>
          <tbody>${blocks.map((k) => html`<tr><td class="num">${longDate(k.block_date)}</td>
            <td class="num">${k.start_hour === null ? 'Whole day' : slotLabel(k.start_hour)}</td><td>${k.facility_name || 'All facilities'}</td><td>${k.reason}</td>
            <td class="act"><form class="inline unblock" data-id="${k.block_id}" data-confirm="Remove this closure? The slots become bookable again.">
              <button class="linkbtn danger" type="submit">Remove</button></form></td></tr>`)}</tbody></table>`}
        <h3>Add closure</h3>
        <form id="block" class="grid-form">
          <label for="b-date">Date</label><input type="date" id="b-date" name="block_date" min="${site.today}" required>
          <label for="b-fac">Facility</label>
          <select id="b-fac" name="facility_id"><option value="">All facilities</option>${options(facilities, '', (f) => f.facility_id, (f) => f.name)}</select>
          <label for="b-hour">Time</label>
          <select id="b-hour" name="start_hour"><option value="">Whole day</option>${hourOptions('')}</select>
          <label for="b-reason">Reason</label><input id="b-reason" name="reason" maxlength="200" required placeholder="e.g. Campus event">
          <span></span><div><button class="btn" type="submit">Add closure</button></div>
        </form></section>`,
      mount(root) {
        onSubmit(root, '#hours', async (v) => {
          const outside = await rpc('set_hours', { p_open: Number(v.open_hour), p_close: Number(v.close_hour) });
          await loadMe();
          const label = `Operating hours set to ${hourLabel(site.open_hour)}–${hourLabel(site.close_hour)}.`;
          if (!outside.length) { flash = { text: label }; route(); return; }
          show(await pageSchedule(ctx, { notice: `${label} ${outside.length} upcoming booking${outside.length === 1 ? ' falls' : 's fall'} outside the new hours. They were not cancelled.`,
            affected: outside, heading: 'Bookings outside the new hours' }));
        });
        onSubmit(root, '#block', async (v) => {
          const r = await rpc('add_block', { p_date: v.block_date || null, p_facility: v.facility_id || null, p_hour: intOrNull(v.start_hour), p_reason: v.reason });
          if (!r.affected.length) { flash = { text: 'Closure added.' }; route(); return; }
          show(await pageSchedule(ctx, { notice: `Closure added. ${r.affected.length} confirmed booking${r.affected.length === 1 ? ' is' : 's are'} inside it and still active.`,
            affected: r.affected, heading: 'Bookings inside the new closure' }));
        });
        onSubmit(root, 'form.unblock', async (_, form) => {
          await rpc('remove_block', { p_id: Number(form.dataset.id) });
          flash = { text: 'Closure removed.' };
          route();
        });
        mountAffected(root);
      },
    };
  }

  // ===========================================================================================
  // Admin: users (rule 4)
  // ===========================================================================================
  const statusText = { ACTIVE: 'Active', INACTIVE: 'Inactive' };

  async function pageUsers({ q }) {
    const filters = { q: q.get('q') || '', role: q.get('role') || '', status: q.get('status') || '' };
    const list = await rpc('list_users', { p_q: filters.q || null, p_role: filters.role || null, p_status: filters.status || null });
    return {
      title: 'Users',
      body: html`<div class="head"><h1>Users</h1><p class="sub">People create their own accounts. Only students, lecturers and staff can hold bookings.</p></div>
      <form id="filters" class="filters">
        <div><label for="q">User ID, name or email</label><input id="q" name="q" value="${filters.q}"></div>
        <div><label for="role">Role</label><select id="role" name="role"><option value="">All</option>${options(Object.keys(ROLE), filters.role, (r) => r, (r) => ROLE[r])}</select></div>
        <div><label for="status">Status</label><select id="status" name="status"><option value="">All</option>${options(Object.keys(statusText), filters.status, (s) => s, (s) => statusText[s])}</select></div>
        <div class="filters-act"><button class="btn btn-quiet" type="submit">Search</button> <a href="#/admin/users">Clear</a></div>
      </form>
      ${!list.length ? html`<p class="empty">No users match.</p>` : html`<table class="tbl">
        <thead><tr><th scope="col">User ID</th><th scope="col">Name</th><th scope="col">Email</th><th scope="col">Role</th><th scope="col">Status</th></tr></thead>
        <tbody>${list.map((u) => html`<tr${new Raw(u.status !== 'ACTIVE' ? ' class="row-off"' : '')}>
          <td><a class="id" href="#/admin/user/${u.user_id}">${u.user_id}</a></td><td>${u.name}</td><td>${u.email}</td>
          <td>${ROLE[u.role]}</td><td>${statusText[u.status]}</td></tr>`)}</tbody></table>`}`,
      mount(root) {
        root.querySelector('#filters').addEventListener('submit', (e) => {
          e.preventDefault();
          go(`/admin/users${qs(Object.fromEntries(new FormData(e.target)))}`);
        });
      },
    };
  }

  async function pageUser({ m }) {
    const u = await rpc('get_user', { p_user_id: m[1] });
    const self = u.user_id === me.user_id;
    return {
      title: u.name,
      body: html`<div class="head"><h1>${u.name} <span class="muted id">${u.user_id}</span></h1>
        <p class="sub">${ROLE[u.role]} · ${statusText[u.status]} · ${u.email}</p></div>
      <dl class="dl"><dt>Account created</dt><dd class="num">${u.registered_at} WIB</dd></dl>
      <section class="block"><h2>Role</h2>
        <form id="role" class="row">
          <label for="new-role" class="sr">Role</label>
          <select id="new-role" name="role">${options(Object.keys(ROLE), u.role, (r) => r, (r) => ROLE[r])}</select>
          <button class="btn btn-quiet" type="submit">Change role</button>
        </form>
        <p class="small muted">Administrators manage everything. Facility managers see the schedule and reports.
          Only students, lecturers and staff can book; existing bookings are kept when a role changes.
          ${self ? 'This is your own account: if you stop being an administrator you lose access to these pages.' : ''}</p>
      </section>
      <section class="block"><h2>Account</h2>
        <form id="status" class="row"${new Raw(u.status === 'ACTIVE' ? ` data-confirm="${fmt(`Deactivate ${u.name}? They will not be able to use the site or book. Their bookings are kept.`)}"` : '')}>
          <button class="btn btn-quiet" type="submit"${new Raw(self ? ' disabled' : '')}>${u.status === 'ACTIVE' ? 'Deactivate' : 'Activate'}</button></form>
        <p class="small muted">Forgotten passwords: the user picks "Forgot password?" on the log-in page.</p>
      </section>
      ${HOLDERS.includes(u.role) ? html`<section class="block"><h2>Recent bookings</h2>
        ${!u.recent.length ? html`<p class="empty">No bookings yet.</p>` : html`<table class="tbl">
          <thead><tr><th scope="col">Booking ID</th><th scope="col">Date</th><th scope="col">Time</th><th scope="col">Facility</th><th scope="col">Status</th></tr></thead>
          <tbody>${u.recent.map((b) => html`<tr${new Raw(b.status === 'CANCELLED' ? ' class="row-off"' : '')}><td><a class="id" href="#/booking/${b.booking_id}">${b.booking_id}</a></td>
            <td class="num">${b.booking_date}</td><td class="num">${slotLabel(b.start_hour)}</td><td>${b.facility_name}</td><td>${statusLabel(b.status)}</td></tr>`)}</tbody></table>`}
        <p><a href="#/admin/bookings${qs({ user: u.user_id })}">All bookings for this user</a> · <a href="#/admin/bookings/new${qs({ user: u.user_id })}">Book for this user</a></p>
      </section>` : ''}
      <p><a href="#/admin/users">Back to users</a></p>`,
      mount(root) {
        const sel = root.querySelector('#new-role');
        onSubmit(root, '#role', async (v, form) => {
          if (v.role === u.role) throw new Error(`${u.name} is already ${ROLE[u.role].toLowerCase()}`);
          const msg = self && v.role !== 'ADMIN'
            ? `Change your own role to ${ROLE[v.role]}? You will no longer be an administrator.`
            : `Change ${u.name} from ${ROLE[u.role]} to ${ROLE[v.role]}?`;
          if (!(await confirmDialog(msg))) { sel.value = u.role; return; }
          await rpc('set_user_role', { p_user_id: u.user_id, p_role: v.role });
          if (self) {
            await loadMe();
            flash = { text: `Your role is now ${ROLE[me.role]}.` };
            go(homeFor(me.role));
            return;
          }
          flash = { text: `${u.name} is now ${ROLE[v.role]}.` };
          route();
        });
        onSubmit(root, '#status', async () => {
          await rpc('set_user_status', { p_user_id: u.user_id, p_status: u.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' });
          flash = { text: u.status === 'ACTIVE' ? 'Account deactivated. Existing bookings were kept.' : 'Account activated.' };
          route();
        });
      },
    };
  }

  // ===========================================================================================
  // Own account: change password
  // ===========================================================================================
  function pageAccount() {
    return {
      title: 'Account',
      body: html`<div class="head"><h1>Account</h1><p class="sub">${me.name} · ${me.user_id} · ${ROLE[me.role]} · ${me.email}</p></div>
      <section class="block"><h2>Change password</h2>
        <form id="f" class="stack narrow" novalidate>
          <label for="password">New password <span class="muted">(at least 8 characters)</span></label>
          <input id="password" name="password" type="password" autocomplete="new-password" minlength="8" required>
          <label for="password2">Repeat new password</label>
          <input id="password2" name="password2" type="password" autocomplete="new-password" minlength="8" required>
          <div class="row"><button class="btn" type="submit">Save password</button></div>
        </form></section>`,
      mount(root) {
        onSubmit(root, '#f', async ({ password, password2 }, form) => {
          if (password.length < 8) throw new Error('Password must be at least 8 characters');
          if (password !== password2) throw new Error('The two passwords are not the same');
          const { error } = await sb.auth.updateUser({ password });
          if (error) throw new Error(/same/i.test(error.message) ? 'That is already your password.' : error.message);
          form.reset();
          flash = { text: 'Password changed.' };
          route();
        });
      },
    };
  }

  // ===========================================================================================
  // Reports (FR-16, FR-17): HTML, print, CSV
  // ===========================================================================================
  function csvField(v) {
    let s = v === null || v === undefined ? '' : String(v);
    if (/^[=+\-@]/.test(s)) s = `'${s}`; // neutralise spreadsheet formulas
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }
  function downloadCsv(name, lines) {
    const text = '﻿' + lines.map((l) => (l ? l.map(csvField).join(',') : '')).join('\r\n') + '\r\n';
    const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  const reportNav = (kind) => html`<nav class="tabs noprint" aria-label="Reports">
    <a href="#/reports/daily"${new Raw(kind === 'daily' ? ' aria-current="page"' : '')}>Daily</a>
    <a href="#/reports/monthly"${new Raw(kind === 'monthly' ? ' aria-current="page"' : '')}>Monthly</a></nav>`;

  async function pageDaily({ q }) {
    const asked = q.get('date');
    const date = validDate(asked) ? asked : site.today;
    const r = await rpc('daily_report', { p_date: date });
    const facilities = r.per_facility;
    const confirmed = r.rows.filter((x) => x.status === 'CONFIRMED');
    const summary = { total: r.rows.length, confirmed: confirmed.length, cancelled: r.rows.length - confirmed.length };
    const totalSlots = facilities.reduce((a, f) => a + num(f.total_slots), 0);
    const usage = totalSlots ? Math.round((summary.confirmed / totalSlots) * 1000) / 10 : 0;
    const booked = new Map(confirmed.map((x) => [`${x.facility_id}|${x.start_hour}`, x]));
    const blockFor = (fac, h) => r.blocks.find((k) => (k.facility_id === null || k.facility_id === fac) && (k.start_hour === null || k.start_hour === h));
    const empty = !r.rows.length;
    return {
      title: 'Daily report',
      body: html`<div class="head"><h1>Daily facility usage report</h1>
        <p class="sub">${longDate(date)} · Report <span class="id">${r.report_id}</span> · generated ${r.generated_at} WIB by ${r.generated_by}</p></div>
      ${reportNav('daily')}
      ${asked && !validDate(asked) ? html`<p class="msg msg-err" role="alert">That date is not valid. Showing today.</p>` : ''}
      <form id="pick" class="row noprint">
        <a href="#/reports/daily?date=${addDays(date, -1)}" rel="prev">← Prev</a>
        <label for="date" class="sr">Date</label><input type="date" id="date" name="date" value="${date}">
        <button class="btn btn-quiet" type="submit">Show</button>
        <a href="#/reports/daily?date=${addDays(date, 1)}" rel="next">Next →</a>
        <span class="spacer"></span>
        <button class="linkbtn" type="button" id="csv">Download CSV</button>
        <button class="btn btn-quiet" type="button" id="print">Print</button>
      </form>
      ${empty ? html`<p class="empty">No reservations found for ${longDate(date)}.</p>` : ''}
      <dl class="stats">
        <div><dt>Total bookings</dt><dd class="num">${summary.total}</dd></div>
        <div><dt>Booked</dt><dd class="num">${summary.confirmed}</dd></div>
        <div><dt>Cancelled</dt><dd class="num">${summary.cancelled}</dd></div>
        <div><dt>Overall usage</dt><dd class="num">${usage}%</dd></div>
      </dl>
      <section class="block"><h2>Usage per facility</h2>
        <table class="tbl"><thead><tr><th scope="col">Facility</th><th scope="col" class="r">Booked</th><th scope="col" class="r">Available slots</th><th scope="col" class="r">Usage</th><th scope="col"><span class="sr">Bar</span></th></tr></thead>
          <tbody>${facilities.map((f) => html`<tr><td>${f.name}${f.status !== 'ACTIVE' ? html` <span class="muted small">maintenance</span>` : ''}</td>
            <td class="num r">${f.confirmed}</td><td class="num r">${f.total_slots}</td><td class="num r">${num(f.usage)}%</td>
            <td class="barcell"><span class="${bar(f.usage)}"></span></td></tr>`)}</tbody>
          <tfoot><tr><th scope="row">Total</th><td class="num r">${summary.confirmed}</td><td class="num r">${totalSlots}</td><td class="num r">${usage}%</td><td></td></tr></tfoot>
        </table></section>
      <section class="block"><h2>Schedule</h2>
        <table class="tbl sched"><thead><tr><th scope="col">Time</th>${facilities.map((f) => html`<th scope="col">${f.name}</th>`)}</tr></thead>
          <tbody>${range(r.open_hour, r.close_hour).map((h) => html`<tr><th scope="row" class="num">${slotLabel(h)}</th>${facilities.map((f) => {
            const b = booked.get(`${f.facility_id}|${h}`);
            if (b) return html`<td class="on">${b.user_name} <span class="muted small">${b.user_id}</span></td>`;
            const k = blockFor(f.facility_id, h);
            return k ? html`<td class="muted">Closed: ${k.reason}</td>` : html`<td></td>`;
          })}</tr>`)}</tbody></table></section>
      <section class="block"><h2>Reservations</h2>
        ${empty ? html`<p class="empty">No reservations found for ${longDate(date)}.</p>` : html`<table class="tbl">
          <thead><tr><th scope="col">Time</th><th scope="col">Booking ID</th><th scope="col">Facility</th><th scope="col">User ID</th><th scope="col">Name</th><th scope="col">Role</th><th scope="col">Status</th><th scope="col">Cancelled at</th></tr></thead>
          <tbody>${r.rows.map((b) => html`<tr${new Raw(b.status === 'CANCELLED' ? ' class="row-off"' : '')}><td class="num">${slotLabel(b.start_hour)}</td>
            <td class="id">${b.booking_id}</td><td>${b.facility_name}</td><td class="num">${b.user_id}</td><td>${b.user_name}</td>
            <td>${ROLE[b.user_role]}</td><td>${statusLabel(b.status)}</td><td class="num">${b.cancelled_at || ''}</td></tr>`)}</tbody></table>`}
      </section>`,
      mount(root) {
        root.querySelector('#pick').addEventListener('submit', (e) => { e.preventDefault(); go(`/reports/daily?date=${root.querySelector('#date').value}`); });
        root.querySelector('#print').onclick = () => window.print();
        root.querySelector('#csv').onclick = () => downloadCsv(`daily-report-${date}.csv`, [
          ['Daily Facility Usage Report', date], ['Report ID', r.report_id], null,
          ['Total bookings', 'Confirmed', 'Cancelled'], [summary.total, summary.confirmed, summary.cancelled], null,
          ['Facility', 'Confirmed', 'Available slots', 'Usage %'], ...facilities.map((f) => [f.name, f.confirmed, f.total_slots, num(f.usage)]), null,
          ['Time', 'Booking ID', 'Facility', 'User ID', 'Name', 'Role', 'Status', 'Cancelled at (WIB)'],
          ...r.rows.map((b) => [slotLabel(b.start_hour), b.booking_id, b.facility_name, b.user_id, b.user_name, b.user_role, statusLabel(b.status), b.cancelled_at || '']),
          ...(empty ? [[`No reservations found for ${date}`]] : []),
        ]);
      },
    };
  }

  async function pageMonthly({ q }) {
    const asked = q.get('month');
    const month = validMonth(asked) ? asked : site.today.slice(0, 7);
    const r = await rpc('monthly_report', { p_month: month });
    const t = r.per_facility.reduce((a, f) => ({ confirmed: a.confirmed + num(f.confirmed), cancelled: a.cancelled + num(f.cancelled), capacity: a.capacity + num(f.capacity) }),
      { confirmed: 0, cancelled: 0, capacity: 0 });
    const pct = (a, b) => (b > 0 ? Math.round((a / b) * 1000) / 10 : 0);
    const peakMax = Math.max(0, ...r.peak.map((p) => num(p.confirmed)));
    return {
      title: 'Monthly report',
      body: html`<div class="head"><h1>Monthly facility usage report</h1>
        <p class="sub">${monthLabel(month)} · Report <span class="id">${r.report_id}</span> · generated ${r.generated_at} WIB by ${r.generated_by}</p></div>
      ${reportNav('monthly')}
      ${asked && !validMonth(asked) ? html`<p class="msg msg-err" role="alert">That month is not valid. Showing this month.</p>` : ''}
      <form id="pick" class="row noprint">
        <a href="#/reports/monthly?month=${shiftMonth(month, -1)}" rel="prev">← Prev</a>
        <label for="month" class="sr">Month</label><input type="month" id="month" name="month" value="${month}" placeholder="YYYY-MM">
        <button class="btn btn-quiet" type="submit">Show</button>
        <a href="#/reports/monthly?month=${shiftMonth(month, 1)}" rel="next">Next →</a>
        <span class="spacer"></span>
        <button class="linkbtn" type="button" id="csv">Download CSV</button>
        <button class="btn btn-quiet" type="button" id="print">Print</button>
      </form>
      ${t.confirmed + t.cancelled === 0 ? html`<p class="empty">No reservations found for ${monthLabel(month)}.</p>` : ''}
      <dl class="stats">
        <div><dt>Booked</dt><dd class="num">${t.confirmed}</dd></div>
        <div><dt>Cancelled</dt><dd class="num">${t.cancelled}</dd></div>
        <div><dt>Cancellation rate</dt><dd class="num">${pct(t.cancelled, t.confirmed + t.cancelled)}%</dd></div>
        <div><dt>Overall usage</dt><dd class="num">${pct(t.confirmed, t.capacity)}%</dd></div>
      </dl>
      <section class="block"><h2>Per facility</h2>
        <table class="tbl"><thead><tr><th scope="col">Facility</th><th scope="col" class="r">Booked</th><th scope="col" class="r">Cancelled</th><th scope="col" class="r">Cancel rate</th><th scope="col" class="r">Capacity</th><th scope="col" class="r">Usage</th><th scope="col"><span class="sr">Bar</span></th></tr></thead>
          <tbody>${r.per_facility.map((f) => html`<tr><td>${f.name}</td><td class="num r">${f.confirmed}</td><td class="num r">${f.cancelled}</td>
            <td class="num r">${num(f.cancel_rate)}%</td><td class="num r">${f.capacity}</td><td class="num r">${num(f.usage)}%</td><td class="barcell"><span class="${bar(f.usage)}"></span></td></tr>`)}</tbody>
          <tfoot><tr><th scope="row">Total</th><td class="num r">${t.confirmed}</td><td class="num r">${t.cancelled}</td><td class="num r">${pct(t.cancelled, t.confirmed + t.cancelled)}%</td>
            <td class="num r">${t.capacity}</td><td class="num r">${pct(t.confirmed, t.capacity)}%</td><td></td></tr></tfoot></table>
        <p class="small muted">Capacity = slots per day × days in month − closed slots. Usage = booked ÷ capacity.</p></section>
      <div class="cols">
        <section class="block"><h2>By role</h2><table class="tbl"><thead><tr><th scope="col">Role</th><th scope="col" class="r">Booked</th></tr></thead>
          <tbody>${r.per_role.map((x) => html`<tr><td>${ROLE[x.role]}</td><td class="num r">${x.confirmed}</td></tr>`)}</tbody></table></section>
        <section class="block"><h2>Peak hours</h2><table class="tbl"><thead><tr><th scope="col">Time</th><th scope="col" class="r">Booked</th><th scope="col"><span class="sr">Bar</span></th></tr></thead>
          <tbody>${r.peak.map((p) => html`<tr><td class="num">${slotLabel(p.hour)}</td><td class="num r">${p.confirmed}</td>
            <td class="barcell"><span class="${bar(peakMax ? (num(p.confirmed) / peakMax) * 100 : 0)}"></span></td></tr>`)}</tbody></table></section>
      </div>
      <section class="block"><h2>Per day</h2>
        <table class="tbl"><thead><tr><th scope="col">Date</th>${r.facilities.map((f) => html`<th scope="col" class="r">${f.name}</th>`)}<th scope="col" class="r">Total</th></tr></thead>
          <tbody>${r.per_day.map((d) => html`<tr${new Raw(!d.total ? ' class="row-off"' : '')}><th scope="row" class="num"><a href="#/reports/daily?date=${d.date}">${d.date}</a> <span class="muted">${weekday(d.date)}</span></th>
            ${d.counts.map((n) => html`<td class="num r">${n || ''}</td>`)}<td class="num r">${d.total}</td></tr>`)}</tbody></table></section>`,
      mount(root) {
        root.querySelector('#pick').addEventListener('submit', (e) => { e.preventDefault(); go(`/reports/monthly?month=${root.querySelector('#month').value}`); });
        root.querySelector('#print').onclick = () => window.print();
        root.querySelector('#csv').onclick = () => downloadCsv(`monthly-report-${month}.csv`, [
          ['Monthly Facility Usage Report', month], ['Report ID', r.report_id], null,
          ['Facility', 'Confirmed', 'Cancelled', 'Cancellation rate %', 'Capacity (slots)', 'Usage %'],
          ...r.per_facility.map((f) => [f.name, f.confirmed, f.cancelled, num(f.cancel_rate), f.capacity, num(f.usage)]),
          ['Total', t.confirmed, t.cancelled, pct(t.cancelled, t.confirmed + t.cancelled), t.capacity, pct(t.confirmed, t.capacity)], null,
          ['Date', ...r.facilities.map((f) => f.name), 'Total'], ...r.per_day.map((d) => [d.date, ...d.counts, d.total]), null,
          ['Role', 'Confirmed'], ...r.per_role.map((x) => [x.role, x.confirmed]), null,
          ['Hour', 'Confirmed'], ...r.peak.map((p) => [slotLabel(p.hour), p.confirmed]),
        ]);
      },
    };
  }

  // ===========================================================================================
  // Start
  // ===========================================================================================
  sb.auth.onAuthStateChange((event) => {
    // Never call Supabase inside this callback (it can deadlock); defer instead.
    if (event === 'PASSWORD_RECOVERY') { recovering = true; setTimeout(route, 0); }
    if (event === 'SIGNED_OUT' && me) { me = null; setTimeout(route, 0); }
  });
  window.addEventListener('hashchange', route);

  (async () => {
    try {
      await loadMe();
    } catch (e) {
      flash = { err: true, text: e.message };
    }
    route();
  })();
})();

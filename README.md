# BINUS @Malang Sports Facility Booking System

Book the four campus courts (basketball, futsal, volleyball, badminton) in 1-hour slots, 06:00–19:00 WIB.
Built from the IPO chart, pseudocode, FR-01..FR-17 and NFR-01..NFR-13 in `BINUS_Sports_Facility_Booking_System_part_4.docx`.
The UML diagrams are in [diagrams/](diagrams/), and the original specification is in [PREPARATION.md](PREPARATION.md).

**How it runs:** the site is a static page on **GitHub Pages** (`docs/`). The data and every rule live in a
**Supabase** database (`docs/supabase/schema.sql`). The page cannot read or write the tables directly. It can only
call the database functions, and those check who is asking and enforce the rules. Nothing can be bypassed from the browser.

**Who can do what:** anyone can open the site and see the availability grid (without names). To book, people
create an account (email, NIM/NIP, name, and student / lecturer / staff). The first administrator is written
straight into the database, so it needs no sign-up. An administrator can change anyone's role, including making
a user an admin or stepping down from admin, as long as one active admin is left.

## Set up once

1. **Supabase:** create a free project at supabase.com (region: Southeast Asia / Singapore).
2. **Database:** in Supabase open **SQL Editor → New query**.
   - Already ran an older version of `schema.sql`? First paste and run `docs/supabase/reset.sql`. It deletes all
     booking data. If you created any log-in accounts before, delete them under **Authentication → Users**.
   - Paste the whole of `docs/supabase/schema.sql`. At the very bottom, in the block marked **ADMIN**, change the
     admin's email, password, staff ID and name **in the editor** (never commit a real password). Click **Run**.
3. **Authentication → URL Configuration:** set *Site URL* to `https://everlastingbloom.github.io/PDM-website/` and
   add the same address under *Redirect URLs*.
4. **Authentication → Sign In / Providers → Email:** keep *Allow new users to sign up* **on** and set the minimum
   password length to 8. *Confirm email*: Supabase's built-in mailer only reaches your own team, so either turn it
   **off** or add your own SMTP under **Authentication → Emails → SMTP Settings** (for example a Gmail app password).
5. **Project Settings → API Keys:** put the *Project URL* (only `https://xxxx.supabase.co`, nothing after it) and the
   *publishable* key in `docs/config.js`, then commit and push. **Never** put the *secret / service_role* key in this repository.
6. **GitHub → Settings → Pages:** *Deploy from a branch*, branch `main`, folder **`/docs`**, **Save**.
7. Open the site, **Log in** with the admin email and password from step 2, then click your name (top right) →
   **Change password**.

If the admin cannot log in (Supabase occasionally changes its login tables), make the account another way:
**Authentication → Users → Add user → Create new user** (tick *Auto Confirm User*), then in the SQL Editor run
`update public.profiles set role = 'ADMIN' where email = 'your@email';`.

Supabase's free plan pauses a project after a week with no activity. Open the Supabase dashboard to resume it.

## Try it locally (no Supabase needed)

```sh
npm install
npm run demo        # http://localhost:5173
```

`dev/server.js` serves `docs/` and stands in for Supabase: it handles log-in and runs the real `schema.sql` in
PGlite (Postgres compiled to WebAssembly). It loads sample bookings for the current month. The demo log-ins are
printed in the terminal; they exist only in this local demo. Data is in memory and resets when you stop it.

## Tests

```sh
npm test
```

44 tests run `schema.sql` in PGlite and call the functions as different users, the way the site does. They cover
WIB time boundaries (06:00 / 18:00 / 19:00, independent of the server time zone), every booking and cancellation
rule, admin moves and bulk cancels, facility, schedule and user management, sign-up and role changes (including
"never remove the last admin"), exact report figures, `reset.sql` on an older install, and the security: no direct
table access, visitors can only read the grid, and every admin function refuses other roles.

## Where the rules live (all in `docs/supabase/schema.sql`)

| Rule | Enforced by |
|---|---|
| 1–2. 06:00–19:00, whole-hour slots | `_validate_slot` (hours from `operating_schedule`, editable by the admin) |
| 3. One booking per facility slot | `_assert_facility_free` **and** unique index `ux_facility_slot` |
| 4. Only registered students, lecturers, staff | sign-up trigger (`handle_new_user`), `_holder` |
| 5. One booking per user per slot | `_assert_user_free` **and** unique index `ux_user_slot` |
| 6. No cancelling after the slot starts | `_cancel` (applies to the admin too) |
| 7. A cancelled slot becomes free | availability is computed from confirmed bookings only |
| 8–9. Daily and monthly reports | `daily_report`, `monthly_report` (page adds print and CSV) |

If two people book the same slot at the same moment, the unique indexes let exactly one succeed. The other gets
"Sorry, this facility is already booked at that time".

## Differences from the docx

- **Log in with email**, not NIM/NIP. Supabase accounts are email-based. The NIM/NIP is entered at sign-up and shown everywhere.
- **Anyone can create an account** and picks student, lecturer or staff. Only an admin can give the manager or admin role.
- **No 3-wrong-passwords account lock.** Supabase Auth limits sign-in attempts per IP address instead
  (Authentication → Rate Limits). A per-account lock needs a Supabase auth hook, which isn't on every plan.
- **The admin does not set other people's passwords.** Everyone changes their own (name → Change password), and
  forgotten passwords use "Forgot password?" (an email link, which needs working email from step 4).

## Layout

```
docs/                 the website (GitHub Pages serves this folder)
  index.html  app.js  style.css  config.js
  supabase/schema.sql the whole database: tables, rules, permissions, first admin
  supabase/reset.sql  removes an older install (and its data) before running schema.sql
dev/server.js         local demo without Supabase
test/                 database tests (PGlite)
diagrams/             use case, class and activity diagrams
```

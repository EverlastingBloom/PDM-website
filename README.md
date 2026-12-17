# BINUS @Malang Sports Facility Booking System

Book the four campus courts (basketball, futsal, volleyball, badminton) in 1-hour slots, 06:00–19:00 WIB.
Built from the IPO chart, pseudocode, FR-01..FR-17 and NFR-01..NFR-13 in `BINUS_Sports_Facility_Booking_System_part_4.docx`.
The UML diagrams are in [diagrams/](diagrams/), and the original specification is in [PREPARATION.md](PREPARATION.md).

**How it runs:** the site is a static page on **GitHub Pages** (`docs/`). The data and every rule live in a
**Supabase** database (`docs/supabase/schema.sql`). The page cannot read or write the tables directly. It can only
call the database functions, and those check who is asking and enforce the rules. Nothing can be bypassed from the browser.

## Set up once

1. **Supabase:** create a free project at supabase.com.
2. In `docs/supabase/schema.sql`, put **your** email, staff ID and name on the last line (marked *ADMIN*).
   In Supabase, open **SQL Editor → New query**, paste the whole file, then click **Run**.
3. Supabase → **Authentication → URL Configuration**: set *Site URL* to
   `https://everlastingbloom.github.io/PDM-website/` and add the same address under *Redirect URLs*.
4. Supabase → **Authentication → Sign In / Providers → Email**: keep *Allow new users to sign up* and *Confirm email*
   **on**. The database itself refuses any email that was not invited. Set the minimum password length to 8.
5. Supabase → **Project Settings → API**: copy the *Project URL* and the *publishable* (anon) key into
   `docs/config.js`, then commit and push. Both values are public by design. **Never** put the *secret / service_role* key in this repository.
6. GitHub → this repository → **Settings → Pages**: choose *Deploy from a branch*, branch `main`, folder `/docs`,
   then click **Save**. After a minute the site is live at the address from step 3.
7. Open the site and choose **First time here? Create your password**. Use your admin email, confirm it from the email
   you receive, then log in. Go to **Users → Invite user** to add students, lecturers, staff and the facility manager,
   then send them the link.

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

40 tests run `schema.sql` in PGlite and call the functions as different users, the way the site does. They cover
WIB time boundaries (06:00 / 18:00 / 19:00, independent of the server time zone), every booking and cancellation
rule, admin moves and bulk cancels, facility, schedule and user management, exact report figures, and the
security: no direct table access, signed-out visitors can call nothing, and every admin function refuses other roles.

## Where the rules live (all in `docs/supabase/schema.sql`)

| Rule | Enforced by |
|---|---|
| 1–2. 06:00–19:00, whole-hour slots | `_validate_slot` (hours from `operating_schedule`, editable by the admin) |
| 3. One booking per facility slot | `_assert_facility_free` **and** unique index `ux_facility_slot` |
| 4. Only registered students, lecturers, staff | invite-only sign-up trigger, `_holder` |
| 5. One booking per user per slot | `_assert_user_free` **and** unique index `ux_user_slot` |
| 6. No cancelling after the slot starts | `_cancel` (applies to the admin too) |
| 7. A cancelled slot becomes free | availability is computed from confirmed bookings only |
| 8–9. Daily and monthly reports | `daily_report`, `monthly_report` (page adds print and CSV) |

If two people book the same slot at the same moment, the unique indexes let exactly one succeed. The other gets
"Sorry, this facility is already booked at that time".

## Differences from the docx

- **Log in with email**, not NIM/NIP. Supabase accounts are email-based. The NIM/NIP is still stored and shown everywhere.
- **No 3-wrong-passwords account lock.** Supabase Auth limits sign-in attempts per IP address instead
  (Authentication → Rate Limits). A per-account lock needs a Supabase auth hook, which isn't on every plan.
- **The admin does not set passwords.** The admin invites a person, and they create their own password. Forgotten
  passwords use "Forgot password?" (an email link).

## Layout

```
docs/                 the website (GitHub Pages serves this folder)
  index.html  app.js  style.css  config.js
  supabase/schema.sql the whole database: tables, rules, permissions
dev/server.js         local demo without Supabase
test/                 database tests (PGlite)
diagrams/             use case, class and activity diagrams
```

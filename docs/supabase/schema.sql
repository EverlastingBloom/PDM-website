-- BINUS @Malang Sports Facility Booking System: the database.
-- Run this ONCE in Supabase → SQL Editor → New query → paste → Run.
-- Before running, change the admin's email, password, staff ID and name in the block marked "ADMIN"
-- at the very bottom (change them in the SQL Editor only, never commit a real password).
-- Already ran an older version? Run reset.sql first (it deletes all booking data).
--
-- Every business rule lives here, inside the database. The web page (GitHub Pages) only calls the
-- functions below; it cannot read or write the tables directly, so the rules cannot be bypassed.
-- Anyone may look at the availability grid; booking needs an account, which anyone can create.

-- =============================================================================================
-- Tables
-- =============================================================================================

-- Everyone with an account (rule 4: only registered users can book). Created automatically on sign-up.
create table public.profiles (
  id          uuid primary key references auth.users on delete cascade,
  user_id     text not null unique,
  email       text not null unique,
  name        text not null,
  role        text not null check (role in ('STUDENT','LECTURER','STAFF','MANAGER','ADMIN')),
  status      text not null default 'ACTIVE' check (status in ('ACTIVE','INACTIVE')),
  created_at  timestamptz not null default now()
);

create table public.facilities (
  facility_id  text primary key check (facility_id ~ '^[A-Z]{2,5}$'),
  name         text not null unique,
  status       text not null default 'ACTIVE' check (status in ('ACTIVE','MAINTENANCE')),
  sort_order   int not null default 0
);

-- Opening hours (rule 1). One row; editable by the admin (FR-14).
create table public.operating_schedule (
  id          int primary key check (id = 1),
  open_hour   int not null default 6  check (open_hour  between 0 and 23),
  close_hour  int not null default 19 check (close_hour between 1 and 24),
  check (close_hour > open_hour)
);

-- Closures: a whole day or one hour, one facility or all of them.
create table public.schedule_blocks (
  block_id     bigint generated always as identity primary key,
  facility_id  text references public.facilities,                -- null = all facilities
  block_date   date not null,
  start_hour   int check (start_hour between 0 and 23),          -- null = whole day
  reason       text not null check (length(reason) between 1 and 200),
  created_by   uuid not null references public.profiles,
  created_at   timestamptz not null default now()
);
create index schedule_blocks_date on public.schedule_blocks (block_date);

create table public.bookings (
  booking_id    text primary key,                                -- BK-YYMMDD-XXXX
  user_id       uuid not null references public.profiles,
  facility_id   text not null references public.facilities,
  booking_date  date not null,                                   -- WIB date
  start_hour    int not null check (start_hour between 0 and 23),
  status        text not null default 'CONFIRMED' check (status in ('CONFIRMED','CANCELLED')),
  created_at    timestamptz not null default now(),
  created_by    uuid not null references public.profiles,
  cancelled_at  timestamptz,
  cancelled_by  uuid references public.profiles,
  cancel_reason text
);
-- Rule 3: one confirmed booking per facility and slot.
create unique index ux_facility_slot on public.bookings (facility_id, booking_date, start_hour) where status = 'CONFIRMED';
-- Rule 5: one confirmed booking per user and slot.
create unique index ux_user_slot on public.bookings (user_id, booking_date, start_hour) where status = 'CONFIRMED';
create index bookings_date on public.bookings (booking_date);
create index bookings_user on public.bookings (user_id, booking_date);

create table public.report_log (
  report_id     text primary key,                                -- RP-YYMMDDHHMMSS-XXX
  report_type   text not null check (report_type in ('DAILY','MONTHLY')),
  period        text not null,
  generated_by  uuid not null references public.profiles,
  generated_at  timestamptz not null default now()
);

insert into public.operating_schedule (id, open_hour, close_hour) values (1, 6, 19);
insert into public.facilities (facility_id, name, sort_order) values
  ('BSK', 'Basketball Court', 1), ('FTS', 'Futsal Court', 2),
  ('VLY', 'Volleyball Court', 3), ('BDM', 'Badminton Court', 4);

-- Nobody reads or writes the tables directly: Row Level Security is on and there are no policies.
-- The page goes through the functions below, which check who is asking.
alter table public.profiles           enable row level security;
alter table public.facilities         enable row level security;
alter table public.operating_schedule enable row level security;
alter table public.schedule_blocks    enable row level security;
alter table public.bookings           enable row level security;
alter table public.report_log         enable row level security;
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;

-- =============================================================================================
-- Time (NFR-13): everything is WIB (UTC+7, no daylight saving), whatever the server's time zone.
-- =============================================================================================

create function public.app_now() returns timestamptz
language sql stable as $$ select now() $$;

create function public.wib_now() returns timestamp
language sql stable as $$ select (app_now() at time zone 'UTC') + interval '7 hours' $$;

create function public.wib_today() returns date
language sql stable as $$ select wib_now()::date $$;

-- The instant a slot starts.
create function public.slot_start(d date, h int) returns timestamptz
language sql immutable as $$ select ((d + make_interval(hours => h)) - interval '7 hours') at time zone 'UTC' $$;

create function public.wib_stamp(t timestamptz) returns text
language sql immutable as $$ select to_char((t at time zone 'UTC') + interval '7 hours', 'YYYY-MM-DD HH24:MI') $$;

create function public.hour_label(h int) returns text
language sql immutable as $$ select lpad(h::text, 2, '0') || ':00' $$;

create function public.horizon_days() returns int
language sql immutable as $$ select 30 $$;

create function public.pct(num numeric, den numeric) returns numeric
language sql immutable as $$ select case when den > 0 then round(num * 100.0 / den, 1) else 0 end $$;

create function public.random_code(n int) returns text
language sql volatile as $$
  select string_agg(substr('0123456789ABCDEFGHJKMNPQRSTVWXYZ', 1 + floor(random() * 32)::int, 1), '')
  from generate_series(1, n)
$$;

-- =============================================================================================
-- Errors: a code (for the page and the tests) and a sentence for people (NFR-11).
-- =============================================================================================

create function public.fail(p_code text, p_msg text) returns void
language plpgsql as $$
begin
  raise exception using message = p_msg, hint = p_code, errcode = 'P0001';
end $$;

-- =============================================================================================
-- Who is asking?
-- =============================================================================================

create function public.me() returns public.profiles
language plpgsql security definer set search_path = public as $$
declare p profiles;
begin
  select * into p from profiles where id = auth.uid();
  if p.id is null then perform fail('FORBIDDEN', 'Please log in'); end if;
  if p.status <> 'ACTIVE' then
    perform fail('INACTIVE', 'Your account is inactive. Please contact the administrator');
  end if;
  return p;
end $$;

create function public.require_role(p_roles text[]) returns public.profiles
language plpgsql security definer set search_path = public as $$
declare p profiles := me();
begin
  if not (p.role = any (p_roles)) then perform fail('FORBIDDEN', 'You do not have permission to do this'); end if;
  return p;
end $$;

-- A new account: the sign-up form sends NIM/NIP, name and role (student, lecturer or staff).
-- Nobody can sign themselves up as manager or admin; only an admin can give those roles.
create function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_id text := trim(coalesce(meta->>'user_id', ''));
  v_name text := regexp_replace(trim(coalesce(meta->>'name', '')), '\s+', ' ', 'g');
  v_role text := upper(coalesce(nullif(meta->>'role', ''), 'STUDENT'));
begin
  -- accounts made without the form (e.g. Supabase dashboard → Add user) still get a profile
  if v_id = '' then v_id := 'U' || upper(substr(replace(new.id::text, '-', ''), 1, 9)); end if;
  if v_name = '' then v_name := split_part(coalesce(new.email, 'user'), '@', 1); end if;
  if v_id !~ '^[A-Za-z0-9]{3,20}$' then raise exception 'INVALID_USER_ID: NIM / NIP must be 3-20 letters or digits'; end if;
  if length(v_name) > 80 then raise exception 'INVALID_NAME: name is too long'; end if;
  if v_role not in ('STUDENT', 'LECTURER', 'STAFF') then raise exception 'INVALID_ROLE: choose student, lecturer or staff'; end if;
  if exists (select 1 from profiles where user_id = v_id) then raise exception 'USER_ID_TAKEN: % is already registered', v_id; end if;
  insert into profiles (id, user_id, email, name, role) values (new.id, v_id, lower(coalesce(new.email, '')), v_name, v_role);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function public.handle_new_user();

-- =============================================================================================
-- Shared pieces
-- =============================================================================================

create function public.sched() returns public.operating_schedule
language sql stable security definer set search_path = public as $$ select * from operating_schedule where id = 1 $$;

-- The closure covering a facility slot, if any.
create function public.block_for(p_facility text, p_date date, p_hour int) returns public.schedule_blocks
language sql stable security definer set search_path = public as $$
  select * from schedule_blocks
  where block_date = p_date and (facility_id is null or facility_id = p_facility)
    and (start_hour is null or start_hour = p_hour)
  order by block_id limit 1
$$;

-- How many operating hours of a facility are closed on a date.
create function public.blocked_hours(p_facility text, p_date date) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from generate_series((select open_hour from operating_schedule where id = 1),
                                            (select close_hour from operating_schedule where id = 1) - 1) h
  where exists (select 1 from schedule_blocks k where k.block_date = p_date
                  and (k.facility_id is null or k.facility_id = p_facility)
                  and (k.start_hour is null or k.start_hour = h))
$$;

create function public.booking_json(p_id text) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'booking_id', b.booking_id, 'status', b.status,
    'facility_id', b.facility_id, 'facility_name', f.name,
    'booking_date', b.booking_date, 'start_hour', b.start_hour,
    'user_id', u.user_id, 'user_name', u.name, 'user_role', u.role,
    'created_at', wib_stamp(b.created_at), 'created_by_name', cb.name, 'self_booked', b.created_by = b.user_id,
    'cancelled_at', wib_stamp(b.cancelled_at), 'cancelled_by_name', xb.name, 'cancel_reason', b.cancel_reason,
    'cancellable', b.status = 'CONFIRMED' and app_now() < slot_start(b.booking_date, b.start_hour))
  from bookings b
  join facilities f on f.facility_id = b.facility_id
  join profiles u on u.id = b.user_id
  join profiles cb on cb.id = b.created_by
  left join profiles xb on xb.id = b.cancelled_by
  where b.booking_id = p_id
$$;

create function public.new_booking_id(p_date date) returns text
language sql volatile as $$ select 'BK-' || to_char(p_date, 'YYMMDD') || '-' || random_code(4) $$;

-- =============================================================================================
-- Booking rules (FR-06..FR-09, pseudocode §2), checked in the pseudocode's order.
-- =============================================================================================

-- 1. who is acting, 2. who holds the booking (rule 4).
create function public._holder(p_actor public.profiles, p_user text) returns public.profiles
language plpgsql security definer set search_path = public as $$
declare u profiles;
begin
  if p_actor.role not in ('ADMIN', 'STUDENT', 'LECTURER', 'STAFF') then
    perform fail('FORBIDDEN', 'Your role cannot make bookings');
  end if;
  if p_actor.role <> 'ADMIN' then
    if coalesce(p_user, '') not in ('', p_actor.user_id) then
      perform fail('FORBIDDEN', 'You can only book for yourself');
    end if;
    u := p_actor;
  else
    select * into u from profiles where user_id = coalesce(p_user, '');
  end if;
  if u.id is null or u.status <> 'ACTIVE' or u.role not in ('STUDENT', 'LECTURER', 'STAFF') then
    perform fail('USER_INVALID', 'Only registered students, lecturers and staff can hold a booking');
  end if;
  return u;
end $$;

-- 3. facility, 4. date, 5. hour (rules 1, 2), 6. not passed, 7. not closed.
create function public._validate_slot(p_facility text, p_date date, p_hour int) returns public.facilities
language plpgsql security definer set search_path = public as $$
declare
  f facilities;
  s operating_schedule := sched();
  k schedule_blocks;
  today date := wib_today();
begin
  select * into f from facilities where facility_id = p_facility;
  if f.facility_id is null or f.status <> 'ACTIVE' then
    perform fail('FACILITY_UNAVAILABLE', 'Facility not found or currently under maintenance');
  end if;
  if p_date is null then perform fail('DATE_INVALID', 'Enter a valid booking date'); end if;
  if p_date < today then perform fail('DATE_INVALID', 'Booking date cannot be in the past'); end if;
  if p_date > today + horizon_days() then
    perform fail('DATE_INVALID', format('Bookings can be made up to %s days ahead', horizon_days()));
  end if;
  if p_hour is null or p_hour < s.open_hour or p_hour > s.close_hour - 1 then
    perform fail('OUTSIDE_HOURS', format('Start time must be between %s and %s',
      hour_label(s.open_hour), hour_label(s.close_hour - 1)));
  end if;
  if app_now() >= slot_start(p_date, p_hour) then
    perform fail('SLOT_PASSED', 'This time slot has already passed');
  end if;
  k := block_for(p_facility, p_date, p_hour);
  if k.block_id is not null then perform fail('SLOT_CLOSED', 'This slot is closed: ' || k.reason); end if;
  return f;
end $$;

-- 8. rule 3.
create function public._assert_facility_free(p_facility text, p_date date, p_hour int) returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from bookings where facility_id = p_facility and booking_date = p_date
               and start_hour = p_hour and status = 'CONFIRMED') then
    perform fail('SLOT_TAKEN', 'Sorry, this facility is already booked at that time');
  end if;
end $$;

-- 9. rule 5.
create function public._assert_user_free(p_actor public.profiles, p_user public.profiles, p_date date, p_hour int) returns void
language plpgsql security definer set search_path = public as $$
declare v text;
begin
  select f.name into v from bookings b join facilities f on f.facility_id = b.facility_id
  where b.user_id = p_user.id and b.booking_date = p_date and b.start_hour = p_hour and b.status = 'CONFIRMED';
  if v is not null then
    perform fail('USER_CONFLICT',
      case when p_actor.id = p_user.id then 'You already have' else p_user.name || ' already has' end ||
      ' another booking at this time (' || v || ')');
  end if;
end $$;

-- 10. insert. If two requests race, the unique indexes decide and the loser gets the same message.
create function public._insert_booking(p_actor public.profiles, p_user public.profiles, p_facility text,
                                       p_date date, p_hour int, p_id text default null) returns text
language plpgsql security definer set search_path = public as $$
declare v_id text; v_con text;
begin
  for i in 1..5 loop
    v_id := case when i = 1 and p_id is not null then p_id else new_booking_id(p_date) end;
    begin
      insert into bookings (booking_id, user_id, facility_id, booking_date, start_hour, created_by)
      values (v_id, p_user.id, p_facility, p_date, p_hour, p_actor.id);
      return v_id;
    exception when unique_violation then
      get stacked diagnostics v_con = constraint_name;
      if v_con = 'ux_facility_slot' then
        perform fail('SLOT_TAKEN', 'Sorry, this facility is already booked at that time');
      elsif v_con = 'ux_user_slot' then
        perform fail('USER_CONFLICT', 'This user already has another booking at this time');
      end if;
      -- booking ID collision: try another ID
    end;
  end loop;
  raise exception 'Could not allocate a booking ID';
end $$;

-- The confirm page: same checks, nothing saved. For the admin the holder is checked on submit.
create function public.check_slot(p_facility text, p_date date, p_hour int, p_user text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := me(); u profiles; f facilities;
begin
  if a.role = 'ADMIN' and coalesce(p_user, '') = '' then
    f := _validate_slot(p_facility, p_date, p_hour);
    perform _assert_facility_free(p_facility, p_date, p_hour);
  else
    u := _holder(a, p_user);
    f := _validate_slot(p_facility, p_date, p_hour);
    perform _assert_facility_free(p_facility, p_date, p_hour);
    perform _assert_user_free(a, u, p_date, p_hour);
  end if;
  return jsonb_build_object('facility_id', f.facility_id, 'facility_name', f.name,
                            'booking_date', p_date, 'start_hour', p_hour);
end $$;

-- BookFacility.
create function public.book_slot(p_facility text, p_date date, p_hour int, p_user text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := me(); u profiles; v_id text;
begin
  u := _holder(a, p_user);
  perform _validate_slot(p_facility, p_date, p_hour);
  perform _assert_facility_free(p_facility, p_date, p_hour);
  perform _assert_user_free(a, u, p_date, p_hour);
  v_id := _insert_booking(a, u, p_facility, p_date, p_hour);
  return booking_json(v_id);
end $$;

-- =============================================================================================
-- Cancelling (FR-10..FR-12, pseudocode §4). Soft delete: the record stays for the reports.
-- =============================================================================================

create function public._cancel(p_actor public.profiles, p_id text, p_reason text) returns void
language plpgsql security definer set search_path = public as $$
declare b bookings;
begin
  select * into b from bookings where booking_id = p_id for update;
  if b.booking_id is null then perform fail('NOT_FOUND', 'Booking ID not found'); end if;
  if p_actor.role <> 'ADMIN' and (b.user_id <> p_actor.id or p_actor.role not in ('STUDENT', 'LECTURER', 'STAFF')) then
    perform fail('FORBIDDEN', 'You can only cancel your own bookings');
  end if;
  if b.status = 'CANCELLED' then perform fail('ALREADY_CANCELLED', 'This booking has already been cancelled'); end if;
  -- rule 6, for everyone including the admin
  if app_now() >= slot_start(b.booking_date, b.start_hour) then
    perform fail('STARTED', 'Cannot cancel: the scheduled playing time has already started');
  end if;
  update bookings set status = 'CANCELLED', cancelled_at = app_now(), cancelled_by = p_actor.id,
    cancel_reason = nullif(left(trim(coalesce(p_reason, '')), 200), '')
  where booking_id = p_id;
end $$;

create function public.cancel_booking(p_id text, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform _cancel(me(), p_id, p_reason);
  return booking_json(p_id);
end $$;

-- Admin: cancel several (maintenance, closures). A reason is required. Started ones are skipped.
create function public.cancel_bookings(p_ids text[], p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_role(array['ADMIN']); v_id text; n int := 0; skipped text[] := '{}'; v_msg text;
begin
  if trim(coalesce(p_reason, '')) = '' then perform fail('INVALID', 'A reason is required to cancel bookings'); end if;
  if coalesce(array_length(p_ids, 1), 0) = 0 then perform fail('INVALID', 'No bookings selected'); end if;
  foreach v_id in array p_ids loop
    begin
      perform _cancel(a, v_id, p_reason);
      n := n + 1;
    exception when sqlstate 'P0001' then
      get stacked diagnostics v_msg = message_text;
      skipped := skipped || (v_id || ': ' || v_msg);
    end;
  end loop;
  return jsonb_build_object('cancelled', n, 'skipped', to_jsonb(skipped));
end $$;

-- Admin "edit" = cancel the old booking and create the new one, all or nothing (FR-15).
create function public.move_booking(p_id text, p_user text, p_facility text, p_date date, p_hour int) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_role(array['ADMIN']); b bookings; u profiles; v_user text; v_id text;
begin
  select * into b from bookings where booking_id = p_id;
  if b.booking_id is null then perform fail('NOT_FOUND', 'Booking ID not found'); end if;
  v_user := coalesce(nullif(p_user, ''), (select user_id from profiles where id = b.user_id));
  p_facility := coalesce(nullif(p_facility, ''), b.facility_id);
  p_date := coalesce(p_date, b.booking_date);
  p_hour := coalesce(p_hour, b.start_hour);
  if v_user = (select user_id from profiles where id = b.user_id) and p_facility = b.facility_id
     and p_date = b.booking_date and p_hour = b.start_hour then
    perform fail('UNCHANGED', 'Nothing changed: choose a different facility, date or time');
  end if;
  v_id := new_booking_id(p_date);
  perform _cancel(a, p_id, 'Moved to ' || v_id);
  u := _holder(a, v_user);
  perform _validate_slot(p_facility, p_date, p_hour);
  perform _assert_facility_free(p_facility, p_date, p_hour);
  perform _assert_user_free(a, u, p_date, p_hour);
  v_id := _insert_booking(a, u, p_facility, p_date, p_hour, v_id);
  return booking_json(v_id);
end $$;

-- =============================================================================================
-- Reading
-- =============================================================================================

-- Today, the time and the opening hours, as the server sees them (WIB). Open to everyone.
create function public.site_info() returns jsonb
language plpgsql security definer set search_path = public as $$
declare s operating_schedule := sched();
begin
  return jsonb_build_object('today', wib_today(), 'now', to_char(wib_now(), 'YYYY-MM-DD HH24:MI'),
    'hour', extract(hour from wib_now())::int, 'horizon', horizon_days(), 'open_hour', s.open_hour, 'close_hour', s.close_hour);
end $$;

-- The signed-in person, plus site_info(), so the page never trusts the device clock.
create function public.whoami() returns jsonb
language plpgsql security definer set search_path = public as $$
declare p profiles := me();
begin
  return site_info() || jsonb_build_object('user_id', p.user_id, 'name', p.name, 'role', p.role, 'email', p.email);
end $$;

-- Open to everyone (the availability grid is public).
create function public.list_facilities() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null then perform me(); end if;
  return coalesce((select jsonb_agg(to_jsonb(f) order by sort_order, facility_id) from facilities f), '[]');
end $$;

-- CheckAvailability (FR-03..FR-05, pseudocode §3). Always derived from confirmed bookings.
-- Open to everyone; visitors who are not logged in see only free / booked, never names.
create function public.availability(p_date date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a profiles;
  s operating_schedule := sched();
  today date := wib_today();
  staff boolean;
begin
  if auth.uid() is not null then a := me(); end if;
  staff := coalesce(a.role in ('ADMIN', 'MANAGER'), false);
  if p_date is null then perform fail('DATE_INVALID', 'Enter a valid date'); end if;
  if not staff and (p_date < today or p_date > today + horizon_days()) then
    perform fail('DATE_INVALID', format('Choose a date from today up to %s days ahead', horizon_days()));
  end if;
  return jsonb_build_object(
    'date', p_date, 'today', today, 'horizon', today + horizon_days(),
    'open_hour', s.open_hour, 'close_hour', s.close_hour,
    'facilities', coalesce((select jsonb_agg(jsonb_build_object('id', facility_id, 'name', name, 'status', status)
                                             order by sort_order, facility_id) from facilities), '[]'),
    'cells', coalesce((
      select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
        'f', c.facility_id, 'h', c.h, 'state', c.state, 'reason', c.reason,
        'booked', c.booking_id is not null,
        'yours', coalesce(a.id is not null and c.uid = a.id, false),
        'booking_id', case when (a.id is not null and c.uid = a.id) or staff then c.booking_id end,
        'user_name', case when staff then c.user_name end)) order by c.sort_order, c.facility_id, c.h)
      from (
        select f.facility_id, f.sort_order, h, k.reason, b.booking_id, b.user_id as uid, p.name as user_name,
          case when f.status = 'MAINTENANCE' then 'MAINTENANCE'
               when k.reason is not null then 'CLOSED'
               when app_now() >= slot_start(p_date, h) then 'PASSED'
               when b.booking_id is not null then 'BOOKED'
               else 'AVAILABLE' end as state
        from facilities f
        cross join generate_series(s.open_hour, s.close_hour - 1) h
        left join lateral (select reason from schedule_blocks x
                           where x.block_date = p_date and (x.facility_id is null or x.facility_id = f.facility_id)
                             and (x.start_hour is null or x.start_hour = h)
                           order by block_id limit 1) k on true
        left join bookings b on b.facility_id = f.facility_id and b.booking_date = p_date
                            and b.start_hour = h and b.status = 'CONFIRMED'
        left join profiles p on p.id = b.user_id
      ) c), '[]'));
end $$;

-- Own history (FR-10): upcoming, past, cancelled.
create function public.my_bookings(p_tab text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := me();
begin
  return coalesce((
    select jsonb_agg(booking_json(b.booking_id) order by
      case when p_tab = 'upcoming' then b.booking_date end asc, case when p_tab = 'upcoming' then b.start_hour end asc,
      b.booking_date desc, b.start_hour desc)
    from bookings b
    where b.user_id = a.id and case p_tab
      when 'cancelled' then b.status = 'CANCELLED'
      when 'past' then b.status = 'CONFIRMED' and app_now() >= slot_start(b.booking_date, b.start_hour)
      else b.status = 'CONFIRMED' and app_now() < slot_start(b.booking_date, b.start_hour) end), '[]');
end $$;

create function public.get_booking(p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := me(); b bookings;
begin
  select * into b from bookings where booking_id = p_id;
  if b.booking_id is null then perform fail('NOT_FOUND', 'Booking ID not found'); end if;
  if a.role <> 'ADMIN' and b.user_id <> a.id then perform fail('FORBIDDEN', 'You can only view your own bookings'); end if;
  return booking_json(p_id);
end $$;

-- Admin: booking records (FR-15). 50 per page, date newest first, hour earliest first.
create function public._search_bookings(p_from date, p_to date, p_facility text, p_status text, p_user text, p_id text)
returns table (booking_id text, booking_date date, start_hour int, sort_order int)
language sql stable security definer set search_path = public as $$
  select b.booking_id, b.booking_date, b.start_hour, f.sort_order
  from bookings b join profiles u on u.id = b.user_id join facilities f on f.facility_id = b.facility_id
  where (p_from is null or b.booking_date >= p_from) and (p_to is null or b.booking_date <= p_to)
    and (nullif(p_facility, '') is null or b.facility_id = p_facility)
    and (nullif(p_status, '') is null or b.status = p_status)
    and (nullif(trim(coalesce(p_user, '')), '') is null
         or u.user_id ilike '%' || trim(p_user) || '%' or u.name ilike '%' || trim(p_user) || '%')
    and (nullif(trim(coalesce(p_id, '')), '') is null or b.booking_id like '%' || upper(trim(p_id)) || '%')
$$;

create function public.search_bookings(p_from date default null, p_to date default null, p_facility text default null,
  p_status text default null, p_user text default null, p_id text default null, p_page int default 1) returns jsonb
language plpgsql security definer set search_path = public as $$
declare total int; pages int; pg int;
begin
  perform require_role(array['ADMIN']);
  select count(*) into total from _search_bookings(p_from, p_to, p_facility, p_status, p_user, p_id);
  pages := greatest(1, ceil(total / 50.0)::int);
  pg := least(greatest(coalesce(p_page, 1), 1), pages);
  return jsonb_build_object('total', total, 'page', pg, 'pages', pages, 'rows', coalesce((
    select jsonb_agg(booking_json(x.booking_id) order by x.booking_date desc, x.start_hour, x.sort_order)
    from (select * from _search_bookings(p_from, p_to, p_facility, p_status, p_user, p_id) r
          order by r.booking_date desc, r.start_hour, r.sort_order limit 50 offset (pg - 1) * 50) x), '[]'));
end $$;

create function public.admin_overview() returns jsonb
language plpgsql security definer set search_path = public as $$
declare today date := wib_today(); hr int := extract(hour from wib_now())::int;
begin
  perform require_role(array['ADMIN']);
  return jsonb_build_object(
    'today', today,
    'booked_today', (select count(*) from bookings where booking_date = today and status = 'CONFIRMED'),
    'cancelled_today', (select count(*) from bookings where booking_date = today and status = 'CANCELLED'),
    'upcoming_later', (select count(*) from bookings where booking_date > today and status = 'CONFIRMED'),
    'next_hours', coalesce((select jsonb_agg(booking_json(b.booking_id) order by b.start_hour, f.sort_order)
                            from bookings b join facilities f using (facility_id)
                            where b.booking_date = today and b.status = 'CONFIRMED'
                              and b.start_hour >= hr and b.start_hour < hr + 3), '[]'),
    'maintenance', coalesce((select jsonb_agg(to_jsonb(f) order by sort_order) from facilities f where status = 'MAINTENANCE'), '[]'),
    'blocks', (select list_blocks_internal(5)));
end $$;

-- =============================================================================================
-- Facilities (FR-13). No deleting: maintenance is how a facility is taken out of use.
-- =============================================================================================

create function public.clean_name(p_name text, p_max int) returns text
language plpgsql immutable as $$
declare n text := regexp_replace(trim(coalesce(p_name, '')), '\s+', ' ', 'g');
begin
  if n = '' then perform fail('INVALID', 'Name is required'); end if;
  if length(n) > p_max then perform fail('INVALID', format('Name is too long (max %s characters)', p_max)); end if;
  return n;
end $$;

-- Upcoming confirmed bookings on a facility (not started yet).
create function public.facility_upcoming(p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform require_role(array['ADMIN']);
  return coalesce((select jsonb_agg(booking_json(booking_id) order by booking_date, start_hour) from bookings
    where facility_id = p_id and status = 'CONFIRMED' and app_now() < slot_start(booking_date, start_hour)), '[]');
end $$;

create function public.add_facility(p_id text, p_name text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare id text := upper(trim(coalesce(p_id, ''))); n text;
begin
  perform require_role(array['ADMIN']);
  if id !~ '^[A-Z]{2,5}$' then perform fail('INVALID', 'Facility code must be 2–5 letters'); end if;
  n := clean_name(p_name, 60);
  if exists (select 1 from facilities where facility_id = id) then perform fail('DUPLICATE', format('Facility code %s already exists', id)); end if;
  if exists (select 1 from facilities where lower(name) = lower(n)) then perform fail('DUPLICATE', format('A facility named "%s" already exists', n)); end if;
  insert into facilities (facility_id, name, sort_order) values (id, n, (select coalesce(max(sort_order), 0) + 1 from facilities));
  return (select to_jsonb(f) from facilities f where facility_id = id);
end $$;

create function public.rename_facility(p_id text, p_name text) returns void
language plpgsql security definer set search_path = public as $$
declare n text;
begin
  perform require_role(array['ADMIN']);
  if not exists (select 1 from facilities where facility_id = p_id) then perform fail('NOT_FOUND', 'Facility not found'); end if;
  n := clean_name(p_name, 60);
  if exists (select 1 from facilities where lower(name) = lower(n) and facility_id <> p_id) then
    perform fail('DUPLICATE', format('A facility named "%s" already exists', n));
  end if;
  update facilities set name = n where facility_id = p_id;
end $$;

-- Returns the upcoming bookings that are still confirmed (they are never cancelled automatically).
create function public.set_facility_status(p_id text, p_status text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform require_role(array['ADMIN']);
  if p_status not in ('ACTIVE', 'MAINTENANCE') then perform fail('INVALID', 'Unknown status'); end if;
  if not exists (select 1 from facilities where facility_id = p_id) then perform fail('NOT_FOUND', 'Facility not found'); end if;
  update facilities set status = p_status where facility_id = p_id;
  return case when p_status = 'MAINTENANCE' then facility_upcoming(p_id) else '[]'::jsonb end;
end $$;

-- =============================================================================================
-- Operating schedule and closures (FR-14)
-- =============================================================================================

create function public.list_blocks_internal(p_limit int default null) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(x order by x->>'block_date', (x->>'start_hour')::int nulls first), '[]') from (
    select jsonb_build_object('block_id', k.block_id, 'facility_id', k.facility_id, 'facility_name', f.name,
                              'block_date', k.block_date, 'start_hour', k.start_hour, 'reason', k.reason) as x
    from schedule_blocks k left join facilities f on f.facility_id = k.facility_id
    where k.block_date >= wib_today()
    order by k.block_date, k.start_hour nulls first limit p_limit) t
$$;

create function public.list_blocks() returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform require_role(array['ADMIN']);
  return list_blocks_internal(null);
end $$;

create function public.set_hours(p_open int, p_close int) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  perform require_role(array['ADMIN']);
  if p_open is null or p_close is null or p_open < 0 or p_open > 23 or p_close < 1 or p_close > 24 then
    perform fail('INVALID', 'Hours must be between 00 and 24');
  end if;
  if p_close <= p_open then perform fail('INVALID', 'Closing hour must be later than opening hour'); end if;
  update operating_schedule set open_hour = p_open, close_hour = p_close where id = 1;
  -- upcoming bookings now outside the hours: listed, not cancelled
  return coalesce((select jsonb_agg(booking_json(booking_id) order by booking_date, start_hour) from bookings
    where status = 'CONFIRMED' and (start_hour < p_open or start_hour >= p_close)
      and app_now() < slot_start(booking_date, start_hour)), '[]');
end $$;

create function public.add_block(p_date date, p_facility text, p_hour int, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_role(array['ADMIN']); s operating_schedule := sched(); r text := trim(coalesce(p_reason, '')); v_id bigint;
begin
  p_facility := nullif(p_facility, '');
  if p_date is null then perform fail('DATE_INVALID', 'Enter a valid date'); end if;
  if p_date < wib_today() then perform fail('DATE_INVALID', 'Closures cannot be added to past dates'); end if;
  if r = '' then perform fail('INVALID', 'A reason is required'); end if;
  if length(r) > 200 then perform fail('INVALID', 'Reason is too long (max 200 characters)'); end if;
  if p_hour is not null and (p_hour < s.open_hour or p_hour >= s.close_hour) then
    perform fail('OUTSIDE_HOURS', 'Choose an hour within operating hours');
  end if;
  if p_facility is not null and not exists (select 1 from facilities where facility_id = p_facility) then
    perform fail('NOT_FOUND', 'Facility not found');
  end if;
  insert into schedule_blocks (facility_id, block_date, start_hour, reason, created_by)
  values (p_facility, p_date, p_hour, r, a.id) returning block_id into v_id;
  -- confirmed bookings inside the closure: listed, the admin decides
  return jsonb_build_object('block_id', v_id, 'affected', coalesce((
    select jsonb_agg(booking_json(b.booking_id) order by b.start_hour, f.sort_order)
    from bookings b join facilities f using (facility_id)
    where b.status = 'CONFIRMED' and b.booking_date = p_date
      and (p_facility is null or b.facility_id = p_facility) and (p_hour is null or b.start_hour = p_hour)
      and app_now() < slot_start(b.booking_date, b.start_hour)), '[]'));
end $$;

create function public.remove_block(p_id bigint) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform require_role(array['ADMIN']);
  delete from schedule_blocks where block_id = p_id;
  if not found then perform fail('NOT_FOUND', 'Closure not found'); end if;
end $$;

-- =============================================================================================
-- Users (rule 4). People sign up themselves; the admin can change roles and deactivate accounts.
-- =============================================================================================

create function public.list_users(p_q text default null, p_role text default null, p_status text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare q text := nullif(trim(coalesce(p_q, '')), '');
begin
  perform require_role(array['ADMIN']);
  return coalesce((select jsonb_agg(jsonb_build_object('user_id', p.user_id, 'name', p.name, 'role', p.role,
      'email', p.email, 'status', p.status)
      order by case p.role when 'ADMIN' then 0 when 'MANAGER' then 1 else 2 end, p.name)
    from profiles p
    where (q is null or p.user_id ilike '%' || q || '%' or p.name ilike '%' || q || '%' or p.email ilike '%' || q || '%')
      and (nullif(p_role, '') is null or p.role = p_role)
      and (nullif(p_status, '') is null or p.status = p_status)), '[]');
end $$;

create function public.get_user(p_user_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare p profiles;
begin
  perform require_role(array['ADMIN']);
  select * into p from profiles where user_id = p_user_id;
  if p.id is null then perform fail('NOT_FOUND', 'User not found'); end if;
  return jsonb_build_object('user_id', p.user_id, 'name', p.name, 'role', p.role, 'email', p.email, 'status', p.status,
    'registered_at', wib_stamp(p.created_at),
    'recent', coalesce((select jsonb_agg(booking_json(b.booking_id) order by b.booking_date desc, b.start_hour desc)
                        from (select * from bookings where user_id = p.id
                              order by booking_date desc, start_hour desc limit 20) b), '[]'));
end $$;

-- There must always be at least one active admin, or nobody could manage the site.
create function public._assert_other_admin(p_except uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from profiles where role = 'ADMIN' and status = 'ACTIVE' and id <> p_except) then
    perform fail('LAST_ADMIN', 'There must be at least one active administrator. Make someone else admin first');
  end if;
end $$;

-- Change anyone's role, including your own (admin → user, user → admin).
-- Existing bookings are kept; only students, lecturers and staff can make new ones.
create function public.set_user_role(p_user_id text, p_role text) returns void
language plpgsql security definer set search_path = public as $$
declare p profiles;
begin
  perform require_role(array['ADMIN']);
  if p_role not in ('STUDENT', 'LECTURER', 'STAFF', 'MANAGER', 'ADMIN') then perform fail('INVALID', 'Choose a role'); end if;
  select * into p from profiles where user_id = p_user_id for update;
  if p.id is null then perform fail('NOT_FOUND', 'User not found'); end if;
  if p.role = 'ADMIN' and p_role <> 'ADMIN' then perform _assert_other_admin(p.id); end if;
  update profiles set role = p_role where id = p.id;
end $$;

-- Inactive accounts can still sign in to Supabase but every function refuses them.
create function public.set_user_status(p_user_id text, p_status text) returns void
language plpgsql security definer set search_path = public as $$
declare a profiles := require_role(array['ADMIN']); p profiles;
begin
  if p_status not in ('ACTIVE', 'INACTIVE') then perform fail('INVALID', 'Unknown status'); end if;
  if p_user_id = a.user_id and p_status = 'INACTIVE' then perform fail('INVALID', 'You cannot deactivate your own account'); end if;
  select * into p from profiles where user_id = p_user_id for update;
  if p.id is null then perform fail('NOT_FOUND', 'User not found'); end if;
  if p.role = 'ADMIN' and p_status = 'INACTIVE' then perform _assert_other_admin(p.id); end if;
  update profiles set status = p_status where id = p.id;
end $$;

-- =============================================================================================
-- Reports (FR-16, FR-17, pseudocode §5). Each generation is logged.
-- =============================================================================================

create function public.log_report(p_type text, p_period text, p_by uuid) returns text
language plpgsql security definer set search_path = public as $$
declare v_id text;
begin
  for i in 1..5 loop
    v_id := 'RP-' || to_char(wib_now(), 'YYMMDDHH24MISS') || '-' || random_code(3);
    begin
      insert into report_log (report_id, report_type, period, generated_by) values (v_id, p_type, p_period, p_by);
      return v_id;
    exception when unique_violation then null;
    end;
  end loop;
  raise exception 'Could not allocate a report ID';
end $$;

create function public.daily_report(p_date date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare a profiles := require_role(array['ADMIN', 'MANAGER']); s operating_schedule := sched(); n int; per jsonb; v_rows jsonb;
begin
  if p_date is null then perform fail('DATE_INVALID', 'Enter a valid date'); end if;
  n := s.close_hour - s.open_hour;
  select jsonb_agg(jsonb_build_object('facility_id', f.facility_id, 'name', f.name, 'status', f.status,
           'confirmed', c.confirmed, 'total_slots', n - blocked_hours(f.facility_id, p_date),
           'usage', pct(c.confirmed, n - blocked_hours(f.facility_id, p_date))) order by f.sort_order, f.facility_id)
    into per
  from facilities f
  cross join lateral (select count(*) as confirmed from bookings b
                      where b.facility_id = f.facility_id and b.booking_date = p_date and b.status = 'CONFIRMED') c;
  select jsonb_agg(jsonb_build_object('booking_id', b.booking_id, 'start_hour', b.start_hour, 'facility_id', b.facility_id,
           'facility_name', f.name, 'user_id', u.user_id, 'user_name', u.name, 'user_role', u.role,
           'status', b.status, 'cancelled_at', wib_stamp(b.cancelled_at))
           order by b.start_hour, f.sort_order, b.status desc)
    into v_rows
  from bookings b join facilities f using (facility_id) join profiles u on u.id = b.user_id
  where b.booking_date = p_date;
  return jsonb_build_object(
    'report_id', log_report('DAILY', p_date::text, a.id), 'generated_at', to_char(wib_now(), 'YYYY-MM-DD HH24:MI'),
    'generated_by', a.name, 'date', p_date, 'open_hour', s.open_hour, 'close_hour', s.close_hour,
    'per_facility', coalesce(per, '[]'), 'rows', coalesce(v_rows, '[]'),
    'blocks', coalesce((select jsonb_agg(jsonb_build_object('facility_id', facility_id, 'start_hour', start_hour, 'reason', reason))
                        from schedule_blocks where block_date = p_date), '[]'));
end $$;

create function public.monthly_report(p_month text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  a profiles := require_role(array['ADMIN', 'MANAGER']);
  s operating_schedule := sched();
  first date; last date; days int; n int;
begin
  if coalesce(p_month, '') !~ '^\d{4}-(0[1-9]|1[0-2])$' then perform fail('INVALID', 'Enter a month as YYYY-MM'); end if;
  first := (p_month || '-01')::date;
  last := (first + interval '1 month' - interval '1 day')::date;
  days := last - first + 1;
  n := s.close_hour - s.open_hour;
  return jsonb_build_object(
    'report_id', log_report('MONTHLY', p_month, a.id), 'generated_at', to_char(wib_now(), 'YYYY-MM-DD HH24:MI'),
    'generated_by', a.name, 'month', p_month, 'first', first, 'last', last, 'days', days,
    'facilities', (select jsonb_agg(jsonb_build_object('id', facility_id, 'name', name) order by sort_order, facility_id) from facilities),
    'per_facility', (select jsonb_agg(jsonb_build_object('facility_id', x.facility_id, 'name', x.name,
                       'confirmed', x.confirmed, 'cancelled', x.cancelled, 'blocked', x.blocked,
                       'capacity', n * days - x.blocked, 'cancel_rate', pct(x.cancelled, x.confirmed + x.cancelled),
                       'usage', pct(x.confirmed, n * days - x.blocked)) order by x.sort_order, x.facility_id)
                     from (select f.facility_id, f.name, f.sort_order,
                             (select count(*) from bookings b where b.facility_id = f.facility_id and b.status = 'CONFIRMED'
                                and b.booking_date between first and last) as confirmed,
                             (select count(*) from bookings b where b.facility_id = f.facility_id and b.status = 'CANCELLED'
                                and b.booking_date between first and last) as cancelled,
                             (select coalesce(sum(blocked_hours(f.facility_id, d::date)), 0)
                                from generate_series(first, last, interval '1 day') d) as blocked
                           from facilities f) x),
    'per_day', (select jsonb_agg(jsonb_build_object('date', d::date,
                  'counts', (select jsonb_agg((select count(*) from bookings b where b.facility_id = f.facility_id
                               and b.booking_date = d::date and b.status = 'CONFIRMED') order by f.sort_order, f.facility_id)
                             from facilities f),
                  'total', (select count(*) from bookings b where b.booking_date = d::date and b.status = 'CONFIRMED'))
                  order by d)
                from generate_series(first, last, interval '1 day') d),
    'per_role', (select jsonb_agg(jsonb_build_object('role', r, 'confirmed',
                   (select count(*) from bookings b join profiles u on u.id = b.user_id
                    where u.role = r and b.status = 'CONFIRMED' and b.booking_date between first and last)) order by o)
                 from unnest(array['STUDENT', 'LECTURER', 'STAFF']) with ordinality t(r, o)),
    'peak', (select jsonb_agg(jsonb_build_object('hour', h, 'confirmed',
               (select count(*) from bookings b where b.start_hour = h and b.status = 'CONFIRMED'
                  and b.booking_date between first and last)) order by h)
             from (select generate_series(s.open_hour, s.close_hour - 1) as h
                   union select start_hour from bookings where status = 'CONFIRMED' and booking_date between first and last) hh));
end $$;

-- =============================================================================================
-- Who may call what. Visitors: the availability grid only. Signed-in users: these functions only.
-- =============================================================================================

revoke all on all functions in schema public from public, anon, authenticated;
grant execute on function public.site_info(), public.list_facilities(), public.availability(date) to anon, authenticated;
grant execute on function
  public.whoami(),
  public.check_slot(text, date, int, text), public.book_slot(text, date, int, text),
  public.cancel_booking(text, text), public.my_bookings(text), public.get_booking(text),
  public.cancel_bookings(text[], text), public.move_booking(text, text, text, date, int),
  public.search_bookings(date, date, text, text, text, text, int), public.admin_overview(),
  public.facility_upcoming(text), public.add_facility(text, text), public.rename_facility(text, text),
  public.set_facility_status(text, text),
  public.list_blocks(), public.set_hours(int, int), public.add_block(date, text, int, text), public.remove_block(bigint),
  public.list_users(text, text, text), public.get_user(text), public.set_user_role(text, text), public.set_user_status(text, text),
  public.daily_report(date), public.monthly_report(text)
to authenticated;

-- =============================================================================================
-- ADMIN: the first administrator, written straight into the database (no sign-up needed).
-- Change the four values below in the SQL Editor before running. Log in with this email and
-- password, then change the password on the site (click your name → Change password).
-- =============================================================================================
-- ADMIN-BEGIN
do $$
declare
  v_email    text := 'admin@binus.ac.id';
  v_password text := 'change-this-password';
  v_user_id  text := 'A0001';
  v_name     text := 'Facility Administrator';
  v_id       uuid := gen_random_uuid();
begin
  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
                          raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
                          confirmation_token, recovery_token, email_change_token_new, email_change)
  values ('00000000-0000-0000-0000-000000000000', v_id, 'authenticated', 'authenticated', lower(v_email),
          extensions.crypt(v_password, extensions.gen_salt('bf')), now(),
          '{"provider": "email", "providers": ["email"]}',
          jsonb_build_object('user_id', v_user_id, 'name', v_name, 'role', 'STAFF'),
          now(), now(), '', '', '', '');
  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), v_id, v_id::text,
          jsonb_build_object('sub', v_id::text, 'email', lower(v_email), 'email_verified', true),
          'email', now(), now(), now());
  update public.profiles set role = 'ADMIN' where id = v_id;
end $$;
-- ADMIN-END

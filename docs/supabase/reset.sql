-- Removes this app's tables and functions so schema.sql can be run again from scratch.
-- WARNING: this deletes ALL booking data, facilities, profiles and report logs.
-- It does not delete log-in accounts: remove those in Authentication → Users if you want them gone.
--
-- Supabase → SQL Editor → New query → paste → Run. Then run schema.sql.

drop trigger if exists on_auth_user_created on auth.users;

drop table if exists
  public.report_log, public.bookings, public.schedule_blocks, public.operating_schedule,
  public.facilities, public.profiles, public.invites
cascade;

-- every function this app created in the public schema
do $$
declare r record;
begin
  for r in select p.oid::regprocedure as f from pg_proc p
           where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' loop
    execute 'drop function if exists ' || r.f || ' cascade';
  end loop;
end $$;

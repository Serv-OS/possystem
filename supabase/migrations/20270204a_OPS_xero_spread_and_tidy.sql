-- 20270204a_OPS_xero_spread_and_tidy.sql   OPS database. Safe to run twice.
-- 1. The hourly Xero sales job called every site in the same minute, and the server stopped it for using too
--    much processing (nearly all of 12 Dec 2026). Now it runs every 5 minutes and each site has its own 5
--    minutes of the hour, so each is still asked once an hour.
-- 2. A run that was stopped half way leaves its lock on its row (a finished one always takes it off). Xero takes
--    the old sign in again for 30 minutes, so 6 to 28 minutes later such a site first has its sign in saved
--    (a light call that does nothing else), whatever was being sent, and then its day is tried again.
-- 3. Once a day, connections at Xero to companies no site uses are taken off (they use up a place), and how many
--    places are used is kept in xero_app_watch for the watchdog. One row, read by the server only.
-- Undo: 20270204a_OPS_xero_spread_and_tidy_ROLLBACK.sql.

do $guard$
begin
  if to_regclass('public.xero_connections') is null or to_regclass('public.xero_sync_log') is null then
    raise exception 'This file must be run against the OPS DB.';
  end if;
end
$guard$;

create table if not exists public.xero_app_watch (
  id int primary key default 1 check (id = 1),
  used int not null,
  plan_limit int not null,
  too_many int not null default 0,
  checked_at timestamptz not null default now()
);
alter table public.xero_app_watch enable row level security;
revoke all on public.xero_app_watch from public, anon, authenticated;
grant select, insert, update on public.xero_app_watch to service_role;

create or replace function public.xero_nightly_post()
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  loc record;
  key text;
  v_slot int := floor(extract(minute from now()) / 5)::int;
begin
  select decrypted_secret into key from vault.decrypted_secrets where name = 'xero_cron_key' limit 1;
  if key is null then return; end if;
  for loc in
    select distinct s.location_id
    from public.xero_sync_log s
    join public.xero_connections c on c.location_id = s.location_id
    where s.status <> 'ok' and s.detail ? 'lock'
      and s.updated_at between now() - interval '28 minutes' and now() - interval '6 minutes'
  loop
    perform net.http_post(
      url     := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/xero-connect',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || key),
      body    := jsonb_build_object('action', 'status', 'locationId', loc.location_id)
    );
  end loop;
  for loc in
    select c.location_id
    from public.xero_connections c
    join public.xero_config g on g.location_id = c.location_id
    where g.auto_daily = true
      and (mod(hashtext(c.location_id::text)::bigint + 2147483648, 12) = v_slot
           or exists (select 1 from public.xero_sync_log s
                      where s.location_id = c.location_id and s.kind = 'daily_sales' and s.status <> 'ok' and s.detail ? 'lock'
                        and s.updated_at between now() - interval '28 minutes' and now() - interval '6 minutes'))
  loop
    -- xero-sales IGNORES this date when auto is true and books the venue's last completed business day itself.
    perform net.http_post(
      url     := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/xero-sales',
      headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || key),
      body    := jsonb_build_object(
        'locationId', loc.location_id,
        'date', to_char((now() at time zone 'utc')::date - 1, 'YYYY-MM-DD'),
        'auto', true
      )
    );
  end loop;
end
$function$;

create or replace function public.xero_tidy_connections()
 returns void
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  key text;
begin
  select decrypted_secret into key from vault.decrypted_secrets where name = 'xero_cron_key' limit 1;
  if key is null then return; end if;
  perform net.http_post(
    url     := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/xero-connect',
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || key),
    body    := jsonb_build_object('action', 'tidy')
  );
end
$function$;

revoke all on function public.xero_nightly_post() from public, anon, authenticated;
revoke all on function public.xero_tidy_connections() from public, anon, authenticated;

do $cron$
begin
  perform cron.unschedule(jobname) from cron.job where jobname in ('xero-nightly-sales', 'xero-tidy-connections');
  perform cron.schedule('xero-nightly-sales', '*/5 * * * *', 'select public.xero_nightly_post()');
  perform cron.schedule('xero-tidy-connections', '40 4 * * *', 'select public.xero_tidy_connections()');
end
$cron$;

select (select count(*) from cron.job where (jobname = 'xero-nightly-sales' and schedule = '*/5 * * * *' and active)
           or (jobname = 'xero-tidy-connections' and schedule = '40 4 * * *' and active)) = 2
       and position('v_slot' in pg_get_functiondef('public.xero_nightly_post()'::regprocedure)) > 0
       as xero_jobs_ready;

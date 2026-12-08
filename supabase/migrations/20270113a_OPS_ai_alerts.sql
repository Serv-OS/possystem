-- 20270113a_OPS_ai_alerts.sql  (possystem 5.12.234, AI Manager release 2: alerts, Peter 8 Dec 2026)
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  Run 20270109a (ai_actions) and 20270110a (Device doctor) FIRST.          #
-- #  Safe to run twice. One transaction. Any time, in service too.            #
-- #  The cron key is made here, inside the database vault, never seen.        #
-- ############################################################################
--
-- WHY
--   The AI Manager taps you on the shoulder when something needs you: one short alert
--   ("3 things need you at Preston"), at most one every 15 minutes, only while the venue is open,
--   urgent things (printers, network, card readers) always.
--
-- WHAT THIS ADDS
--   1  ai_alert_devices: each phone or computer that turned AI alerts on.
--        app 'manager' = a Manager app device, about ONE venue (location_id), shared venue device.
--        app 'office'  = an office login (Owner app in a browser, Back Office), about every venue
--                        that login reaches (user_id).
--      Service role only: RLS on, no policies, no grants to browsers.
--   2  The cron key (vault secret ai_notify_cron_key), its check public.ai_notify_cron_ok, and
--      public.ai_notify_send() that the job runs.
--   3  The job 'ai-notify', every 5 minutes.
--
-- BEFORE THIS RUNS: the alert switch on screen says "needs the database update", the ai-notify
-- function refuses the cron. Nothing else changes.

begin;

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.ai_actions') is null then
    raise exception 'Run 20270109a_OPS_ai_actions.sql first (ai_actions). Nothing was changed.';
  end if;
  if to_regclass('vault.decrypted_secrets') is null or to_regprocedure('vault.create_secret(text,text,text,uuid)') is null then
    raise exception 'The database vault is not there (vault.create_secret). Nothing was changed.';
  end if;
  if to_regprocedure('cron.schedule(text,text,text)') is null or to_regprocedure('cron.unschedule(bigint)') is null then
    raise exception 'pg_cron is not there (cron.schedule). Nothing was changed.';
  end if;
end
$guard$;

-- ── 1. the devices ───────────────────────────────────────────────────────────
create table if not exists public.ai_alert_devices (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid,
  app           text not null check (app in ('manager', 'office')),
  location_id   uuid references public.locations(id) on delete cascade,
  user_id       uuid,
  platform      text not null check (platform in ('apns', 'webpush')),
  token         text not null,
  subscription  jsonb,
  environment   text check (environment is null or environment in ('production', 'sandbox')),
  level         text not null default 'all' check (level in ('all', 'urgent', 'off')),
  open_url      text not null default '/',
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  last_sent_at  timestamptz,
  last_item_at  timestamptz,
  constraint ai_alert_devices_who check (
    (app = 'manager' and location_id is not null) or (app = 'office' and user_id is not null)
  )
);

create unique index if not exists ai_alert_devices_one_per_token on public.ai_alert_devices (platform, token);
create index if not exists ai_alert_devices_location on public.ai_alert_devices (location_id) where location_id is not null;
create index if not exists ai_alert_devices_user on public.ai_alert_devices (user_id) where user_id is not null;

alter table public.ai_alert_devices enable row level security;
revoke all on public.ai_alert_devices from anon, authenticated;
grant select, insert, update, delete on public.ai_alert_devices to service_role;

comment on table public.ai_alert_devices is
  '5.12.234: phones and computers that turned on AI alerts. manager = one venue (shared device), office = every venue of that login. Service role only (ai-actions writes, ai-notify reads).';

-- ── 2. the cron key, made here once ──────────────────────────────────────────
do $key$
begin
  if not exists (select 1 from vault.secrets where name = 'ai_notify_cron_key') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'ai_notify_cron_key',
      'pg_cron ai-notify proves itself to the ai-notify function with this (20270113a). Made by the database, never typed.'
    );
  end if;
end
$key$;

create or replace function public.ai_notify_cron_ok(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(length(p_key) >= 32 and exists (
    select 1 from vault.decrypted_secrets s
     where s.name = 'ai_notify_cron_key' and s.decrypted_secret = p_key
  ), false);
$fn$;

comment on function public.ai_notify_cron_ok(text) is
  '5.12.234: is this the ai-notify cron key? Service role only. Never returns the key.';

revoke all on function public.ai_notify_cron_ok(text) from public, anon, authenticated;
grant execute on function public.ai_notify_cron_ok(text) to service_role;

create or replace function public.ai_notify_send()
returns bigint
language plpgsql
volatile
security definer
set search_path = ''
as $fn$
declare
  k text;
  req bigint;
begin
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'ai_notify_cron_key' limit 1;
  if k is null or length(k) < 32 then
    raise exception 'ai_notify_send: no ai_notify_cron_key in the vault (run 20270113a again)';
  end if;
  select net.http_post(
    url := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/ai-notify',
    body := '{"action": "cron"}'::jsonb,
    params := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', k),
    timeout_milliseconds := 60000
  ) into req;
  return req;
end
$fn$;

comment on function public.ai_notify_send() is
  '5.12.234: pg_cron ai-notify. Posts {"action":"cron"} to ai-notify with the vault key in x-cron-key. Never grant it to anyone.';

revoke all on function public.ai_notify_send() from public, anon, authenticated, service_role;

-- ── 3. the job: every 5 minutes ──────────────────────────────────────────────
do $cron$
declare
  j record;
begin
  for j in select jobid from cron.job where jobname = 'ai-notify' loop
    perform cron.unschedule(j.jobid);
  end loop;
  perform cron.schedule('ai-notify', '*/5 * * * *', 'select public.ai_notify_send();');
end
$cron$;

commit;

-- Check (expect: rls on, 0 policies, browser cannot read; 1 job active)
select c.relname, c.relrowsecurity as rls_on,
  (select count(*) from pg_policies p where p.tablename = c.relname) as policies,
  has_table_privilege('authenticated', c.oid, 'select') as browser_can_read
from pg_class c where c.relname = 'ai_alert_devices';
select jobname, schedule, active from cron.job where jobname = 'ai-notify';

-- UNDO (by hand, only if asked): select cron.unschedule('ai-notify'); the table can stay.

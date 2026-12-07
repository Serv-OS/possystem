-- 20270110a_OPS_device_doctor.sql  (possystem 5.12.226, the Device doctor, Peter 7 Dec 2026)
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  Run 20270109a_OPS_ai_actions.sql FIRST (this stops cleanly if not).      #
-- #  Safe to run twice. One transaction. Any time, in service too: nothing    #
-- #  a POS, stand, table or customer sees is touched. Nothing to copy: the    #
-- #  cron key is made here, inside the database vault, never seen.            #
-- ############################################################################
--
-- WHY
--   "Device doctor: printer moved IP: finds the printer by its fixed hardware address through
--   UniFi, updates the IP, reprints stuck tickets; stop it happening again: asks UniFi to keep the
--   printer's IP fixed; network health: weak WiFi, access point down; stale app on a POS."
--   Like every AI agent it only SUGGESTS: each fix is an action item a manager or owner taps Yes or
--   No on, and only Yes runs it (ai-actions).
--
-- WHAT THIS ADDS
--   1  public.device_doctor_printers  each printer's hardware address (MAC), learned from UniFi
--                          while the printer prints. Its own table, service role only: the printers
--                          table is writable from the POS and Back Office, and the address that
--                          decides where ServOS looks for a printer must never be set by a browser.
--   2  public.device_doctor_state     one row per venue: when the doctor last looked, when it last
--                          asked UniFi about the network, what it saw (summary), UniFi's last error.
--   3  ai_actions kinds: printer.update_ip, print.retry, unifi.fixed_ip (as well as the four of
--      20270109a). The partial unique index ai_actions_one_pending (20270109a) already keeps one
--      waiting item per venue, kind and thing (a printer, an access point, a device).
--   4  The cron key (vault secret ai_device_doctor_cron_key), its check
--      public.ai_device_doctor_cron_ok (service role only), public.ai_device_doctor_send() (what the
--      job runs) and the job 'ai-device-doctor' every 10 minutes. The same pattern as
--      'ai-morning-brief' (20270109a). No AI model is called: the doctor costs nothing.
--
-- Browsers never touch the new tables: RLS on with no policies, no grants to anon or authenticated.
--
-- ORDER (either order is safe)
--   Run this file, then deploy ai-device-doctor and ai-actions (--no-verify-jwt, as the others).
--   Before the function is deployed the job's post gets a 404 and nothing else happens. Before this
--   file has run, ai-device-doctor answers "needs the database update" and refuses the cron.

begin;

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.ai_actions') is null or to_regclass('public.ai_agent_settings') is null
     or to_regprocedure('public.ai_brief_cron_ok(text)') is null then
    raise exception 'Run 20270109a_OPS_ai_actions.sql first (ai_actions). Nothing was changed.';
  end if;
  if to_regclass('public.printers') is null or to_regclass('public.print_jobs') is null then
    raise exception 'The printers tables are not there. Nothing was changed.';
  end if;
  if to_regclass('vault.decrypted_secrets') is null or to_regprocedure('vault.create_secret(text,text,text,uuid)') is null then
    raise exception 'The database vault is not there (vault.create_secret). Nothing was changed.';
  end if;
  if to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null then
    raise exception 'pg_net is not there (net.http_post). Nothing was changed.';
  end if;
  if to_regprocedure('cron.schedule(text,text,text)') is null or to_regprocedure('cron.unschedule(bigint)') is null then
    raise exception 'pg_cron is not there (cron.schedule). Nothing was changed.';
  end if;
end
$guard$;

-- ── 1. each printer's hardware address ───────────────────────────────────────
create table if not exists public.device_doctor_printers (
  printer_id   text primary key,                     -- printers.id
  location_id  uuid not null,                        -- the OPS location id
  mac          text not null check (mac ~ '^[0-9a-f]{2}(:[0-9a-f]{2}){5}$'),
  learned_ip   text,                                 -- the address it was at when learned (or moved to)
  learned_at   timestamptz not null default now()
);

comment on table public.device_doctor_printers is
  '5.12.226: Device doctor. Each printer''s hardware address (MAC), learned from UniFi while it prints, so a printer that moves address can be found again. Service role only.';

create index if not exists device_doctor_printers_loc on public.device_doctor_printers (location_id);

-- ── 2. the doctor's last look, per venue ─────────────────────────────────────
create table if not exists public.device_doctor_state (
  location_id         uuid primary key,
  org_id              uuid,
  last_run_at         timestamptz,
  network_checked_at  timestamptz,                   -- the last time UniFi was asked about the network
  unifi_error         text,
  summary             jsonb not null default '{}'::jsonb,   -- printers ok/down, stuck tickets, network, old app
  updated_at          timestamptz not null default now()
);

comment on table public.device_doctor_state is
  '5.12.226: Device doctor. One row per venue: when it last looked, what it saw, UniFi''s last error. Service role only.';

alter table public.device_doctor_printers enable row level security;
alter table public.device_doctor_state enable row level security;
revoke all on public.device_doctor_printers from anon, authenticated;
revoke all on public.device_doctor_state from anon, authenticated;
grant select, insert, update, delete on public.device_doctor_printers to service_role;
grant select, insert, update, delete on public.device_doctor_state to service_role;

-- ── 3. the new kinds of action item ──────────────────────────────────────────
alter table public.ai_actions drop constraint if exists ai_actions_kind_check;
alter table public.ai_actions add constraint ai_actions_kind_check
  check (kind in ('timesheet.approve', 'timeoff.decide', 'po.raise', 'note', 'printer.update_ip', 'print.retry', 'unifi.fixed_ip'));

-- ── 4. the cron key, made here once ──────────────────────────────────────────
do $key$
begin
  if not exists (select 1 from vault.secrets where name = 'ai_device_doctor_cron_key') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'ai_device_doctor_cron_key',
      'pg_cron ai-device-doctor proves itself to the ai-device-doctor function with this (20270110a). Made by the database, never typed.'
    );
  end if;
end
$key$;

create or replace function public.ai_device_doctor_cron_ok(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(length(p_key) >= 32 and exists (
    select 1 from vault.decrypted_secrets s
     where s.name = 'ai_device_doctor_cron_key' and s.decrypted_secret = p_key
  ), false);
$fn$;

comment on function public.ai_device_doctor_cron_ok(text) is
  '5.12.226: is this the ai-device-doctor cron key? Service role only (the function asks it). Never returns the key.';

revoke all on function public.ai_device_doctor_cron_ok(text) from public, anon, authenticated;
grant execute on function public.ai_device_doctor_cron_ok(text) to service_role;

create or replace function public.ai_device_doctor_send()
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
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'ai_device_doctor_cron_key' limit 1;
  if k is null or length(k) < 32 then
    raise exception 'ai_device_doctor_send: no ai_device_doctor_cron_key in the vault (run 20270110a again)';
  end if;
  select net.http_post(
    url := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/ai-device-doctor',
    body := '{"action": "cron"}'::jsonb,
    params := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', k),
    timeout_milliseconds := 120000
  ) into req;
  return req;
end
$fn$;

comment on function public.ai_device_doctor_send() is
  '5.12.226: pg_cron ai-device-doctor. Posts {"action":"cron"} to ai-device-doctor with the vault key in x-cron-key. Holds no key itself. Never grant it to anyone.';

revoke all on function public.ai_device_doctor_send() from public, anon, authenticated, service_role;

-- ── 5. the job: every 10 minutes ─────────────────────────────────────────────
do $cron$
declare
  j record;
begin
  for j in select jobid from cron.job where jobname = 'ai-device-doctor' loop
    perform cron.unschedule(j.jobid);
  end loop;
  perform cron.schedule('ai-device-doctor', '*/10 * * * *', 'select public.ai_device_doctor_send();');
end
$cron$;

commit;

-- Check (expect: 2 tables, rls on, no policies, browsers cannot read; the kinds; 1 job)
select c.relname, c.relrowsecurity as rls_on,
  (select count(*) from pg_policies p where p.tablename = c.relname) as policies,
  has_table_privilege('authenticated', c.oid, 'select') as browser_can_read
from pg_class c where c.relname in ('device_doctor_printers', 'device_doctor_state') order by 1;
select pg_get_constraintdef(oid) as kinds from pg_constraint where conname = 'ai_actions_kind_check';
select jobname, schedule, active from cron.job where jobname = 'ai-device-doctor';

-- UNDO (by hand, only if asked): select cron.unschedule('ai-device-doctor'); the tables can stay
-- (the action items they led to are in the audit log, ai_actions).

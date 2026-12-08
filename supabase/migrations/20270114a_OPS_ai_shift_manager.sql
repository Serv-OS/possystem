-- 20270114a_OPS_ai_shift_manager.sql  (possystem 5.12.235, AI Manager release 3: Shift manager, Peter 8 Dec 2026)
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  Run 20270109a, 20270110a and 20270111a FIRST.                            #
-- #  Safe to run twice. One transaction. Any time, in service too.            #
-- #  The cron key is made here, inside the database vault, never seen.        #
-- ############################################################################
--
-- WHY
--   The Shift manager watches the rota all day: no shows (who is free to cover), people still
--   clocked in after their shift (Yes clocks them out), breaks due (UK). It suggests; a manager
--   says Yes or No.
--
-- WHAT THIS CHANGES
--   1  ai_actions.kind may also be 'timesheet.clock_out' (runs through manager-approve on a Yes).
--   2  The cron key (vault secret ai_shift_cron_key), its check public.ai_shift_cron_ok, and
--      public.ai_shift_send() that the job runs.
--   3  The job 'ai-shift-manager', every 5 minutes.
--
-- BEFORE THIS RUNS: the function refuses the cron; nothing else changes.

begin;

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.ai_actions') is null or to_regclass('public.ai_agent_settings') is null then
    raise exception 'Run 20270109a_OPS_ai_actions.sql first. Nothing was changed.';
  end if;
  if to_regclass('vault.decrypted_secrets') is null or to_regprocedure('vault.create_secret(text,text,text,uuid)') is null then
    raise exception 'The database vault is not there (vault.create_secret). Nothing was changed.';
  end if;
  if to_regprocedure('cron.schedule(text,text,text)') is null then
    raise exception 'pg_cron is not there (cron.schedule). Nothing was changed.';
  end if;
end
$guard$;

-- ── 1. the new kind ──────────────────────────────────────────────────────────
alter table public.ai_actions drop constraint if exists ai_actions_kind_check;
alter table public.ai_actions add constraint ai_actions_kind_check
  check (kind in ('timesheet.approve', 'timeoff.decide', 'po.raise', 'note', 'printer.update_ip', 'print.retry', 'unifi.fixed_ip', 'timesheet.clock_out'));

-- ── 2. the cron key, made here once ──────────────────────────────────────────
do $key$
begin
  if not exists (select 1 from vault.secrets where name = 'ai_shift_cron_key') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'ai_shift_cron_key',
      'pg_cron ai-shift-manager proves itself to the ai-shift-manager function with this (20270114a). Made by the database, never typed.'
    );
  end if;
end
$key$;

create or replace function public.ai_shift_cron_ok(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(length(p_key) >= 32 and exists (
    select 1 from vault.decrypted_secrets s
     where s.name = 'ai_shift_cron_key' and s.decrypted_secret = p_key
  ), false);
$fn$;

revoke all on function public.ai_shift_cron_ok(text) from public, anon, authenticated;
grant execute on function public.ai_shift_cron_ok(text) to service_role;

create or replace function public.ai_shift_send()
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
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'ai_shift_cron_key' limit 1;
  if k is null or length(k) < 32 then
    raise exception 'ai_shift_send: no ai_shift_cron_key in the vault (run 20270114a again)';
  end if;
  select net.http_post(
    url := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/ai-shift-manager',
    body := '{"action": "cron"}'::jsonb,
    params := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', k),
    timeout_milliseconds := 60000
  ) into req;
  return req;
end
$fn$;

revoke all on function public.ai_shift_send() from public, anon, authenticated, service_role;

-- ── 3. the job: every 5 minutes ──────────────────────────────────────────────
do $cron$
declare
  j record;
begin
  for j in select jobid from cron.job where jobname = 'ai-shift-manager' loop
    perform cron.unschedule(j.jobid);
  end loop;
  perform cron.schedule('ai-shift-manager', '*/5 * * * *', 'select public.ai_shift_send();');
end
$cron$;

commit;

-- Check (expect: the kinds include timesheet.clock_out; 1 job active)
select pg_get_constraintdef(oid) as kinds from pg_constraint where conname = 'ai_actions_kind_check';
select jobname, schedule, active from cron.job where jobname = 'ai-shift-manager';

-- UNDO (by hand, only if asked): select cron.unschedule('ai-shift-manager');

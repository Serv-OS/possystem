-- 20270115a_OPS_ai_ops_agents.sql  (possystem 5.12.236, AI Manager release 4: Stock, Customers, Cards and cash, Peter 8 Dec 2026)
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  Run 20270109a FIRST.                                                     #
-- #  Safe to run twice. One transaction. Any time, in service too.            #
-- #  The cron key is made here, inside the database vault, never seen.        #
-- ############################################################################
--
-- WHY
--   Three more AI agents watch the venue every 15 minutes and tell a manager when something needs a
--   look: supplier price rises and high waste (Stock), bad reviews with no reply and big bookings
--   (Customers), card payments not on a check, failing readers and drawers not cashed up (Cards and
--   cash). They only write notes; they never change anything.
--
-- WHAT THIS CHANGES
--   1  The cron key (vault secret ai_ops_cron_key), its check public.ai_ops_cron_ok, and
--      public.ai_ops_send() that the job runs.
--   2  The job 'ai-ops-agents', every 15 minutes.
--   No table changes: the agents write ordinary notes (kind 'note').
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

-- ── 1. the cron key, made here once ──────────────────────────────────────────
do $key$
begin
  if not exists (select 1 from vault.secrets where name = 'ai_ops_cron_key') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'ai_ops_cron_key',
      'pg_cron ai-ops-agents proves itself to the ai-ops-agents function with this (20270115a). Made by the database, never typed.'
    );
  end if;
end
$key$;

create or replace function public.ai_ops_cron_ok(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(length(p_key) >= 32 and exists (
    select 1 from vault.decrypted_secrets s
     where s.name = 'ai_ops_cron_key' and s.decrypted_secret = p_key
  ), false);
$fn$;

revoke all on function public.ai_ops_cron_ok(text) from public, anon, authenticated;
grant execute on function public.ai_ops_cron_ok(text) to service_role;

create or replace function public.ai_ops_send()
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
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'ai_ops_cron_key' limit 1;
  if k is null or length(k) < 32 then
    raise exception 'ai_ops_send: no ai_ops_cron_key in the vault (run 20270115a again)';
  end if;
  select net.http_post(
    url := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/ai-ops-agents',
    body := '{"action": "cron"}'::jsonb,
    params := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', k),
    timeout_milliseconds := 60000
  ) into req;
  return req;
end
$fn$;

revoke all on function public.ai_ops_send() from public, anon, authenticated, service_role;

-- ── 2. the job: every 15 minutes ──────────────────────────────────────────────
do $cron$
declare
  j record;
begin
  for j in select jobid from cron.job where jobname = 'ai-ops-agents' loop
    perform cron.unschedule(j.jobid);
  end loop;
  perform cron.schedule('ai-ops-agents', '2-59/15 * * * *', 'select public.ai_ops_send();');
end
$cron$;

commit;

-- Check (expect: 1 job active, 1 key)
select jobname, schedule, active from cron.job where jobname = 'ai-ops-agents';
select count(*) as keys from vault.secrets where name = 'ai_ops_cron_key';

-- UNDO (by hand, only if asked): select cron.unschedule('ai-ops-agents');

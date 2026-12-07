-- 20270109a_OPS_ai_actions.sql  (possystem 5.12.225, AI action items + morning brief, Peter 7 Dec 2026)
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  Safe to run twice. One transaction. Any time, in service too: nothing    #
-- #  a POS, stand, table or customer sees is touched. Nothing to copy: the    #
-- #  cron key is made here, inside the database vault, never seen.            #
-- ############################################################################
--
-- WHY
--   "Action items somewhere logical: things you can say yes or no to, and the AI does or does not
--   do it." Every AI agent starts at "Suggests only": the AI never writes anything by itself. It
--   writes an action item; a person taps Yes or No; only on Yes does the server carry it out,
--   through manager-approve (the same fenced path a person uses by hand), as that person.
--
-- WHAT THIS ADDS
--   1  public.ai_actions   one row per action item. THE AUDIT LOG: never deleted. Who decided, when,
--                          and what happened (result). A partial unique index stops the same thing
--                          (one timesheet, one time off request, one supplier) being suggested twice
--                          while one is still waiting.
--   2  public.ai_briefs    one morning brief per venue per day (unique), with how many tries it took.
--   3  public.ai_agent_settings  how far each agent may go, per company. Default 'suggest'. Only
--                          'off' and 'suggest' exist today; a later release may add more.
--   4  The cron key (vault secret ai_brief_cron_key), its check public.ai_brief_cron_ok (service
--      role only), public.ai_morning_brief_send() (what the job runs) and the job
--      'ai-morning-brief' every 15 minutes. The function decides per venue whether it is 06:00 on
--      that venue's clock and its brief for the day is not written yet (most ticks do nothing and
--      cost nothing: no AI call is made unless a venue is due).
--
-- Only edge functions (service role) read or write these tables. Browsers never touch them: RLS on
-- with no policies, no grants to anon or authenticated (the same as ai_usage, 20270108a). The
-- screens read and answer items through the ai-actions edge function.
--
-- ORDER (either order is safe)
--   Run this file, then deploy ai-actions and ai-morning-brief (--no-verify-jwt, as the others).
--   Before the functions are deployed the job's post gets a 404 and nothing else happens. Before
--   this file has run, ai-actions answers "needs a database update" and the brief refuses the cron.

begin;

-- Wrong database guard (Ops has user_locations and no billing_state) and what this needs.
do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.organisations') is null or to_regclass('public.ai_settings') is null then
    raise exception 'Run 20270108a_OPS_ai_spend.sql first (ai_settings). Nothing was changed.';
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

-- ── 1. action items (the audit log) ──────────────────────────────────────────
create table if not exists public.ai_actions (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid,                                   -- the company (locations.org_id)
  location_id      uuid not null,                          -- the OPS location id
  agent            text not null,                          -- 'morning_brief'
  kind             text not null check (kind in ('timesheet.approve', 'timeoff.decide', 'po.raise', 'note')),
  target_key       text,                                   -- the timesheet, time off request or supplier it is about
  title            text not null,
  why              text,                                   -- the plain reason, in the AI's words
  payload          jsonb not null default '{}'::jsonb,     -- what runs on Yes (built from real data, never from the AI)
  status           text not null default 'pending'
                   check (status in ('pending', 'approved', 'declined', 'done', 'failed', 'expired')),
  brief_id         uuid,
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null,
  decided_by_id    text,                                   -- the staff id (PIN) or the login id (office)
  decided_by_name  text,
  decided_by_kind  text check (decided_by_kind is null or decided_by_kind in ('staff_pin', 'office')),
  decided_at       timestamptz,
  finished_at      timestamptz,
  result           jsonb
);

comment on table public.ai_actions is
  '5.12.225: AI action items. The AI only suggests; a person says Yes or No; on Yes ai-actions runs it through manager-approve as that person. The audit log of every AI suggestion: never deleted. Service role only.';

create index if not exists ai_actions_loc_time on public.ai_actions (location_id, created_at desc);
create index if not exists ai_actions_loc_pending on public.ai_actions (location_id, expires_at) where status = 'pending';
-- one waiting item per thing: a second brief never suggests the same timesheet twice
create unique index if not exists ai_actions_one_pending on public.ai_actions (location_id, kind, target_key)
  where status = 'pending' and target_key is not null;

-- ── 2. morning briefs ────────────────────────────────────────────────────────
create table if not exists public.ai_briefs (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid,
  location_id   uuid not null,
  brief_day     date not null,                            -- the venue's date the brief is for (this morning)
  report_day    date not null,                            -- the business day it reports on (yesterday)
  status        text not null default 'writing' check (status in ('writing', 'ok', 'failed')),
  attempts      integer not null default 1,
  body          jsonb,                                    -- { bullets: [{ text, labour }], figures, by }
  error         text,
  run_by        text,                                     -- cron_key | manual
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (location_id, brief_day)
);

comment on table public.ai_briefs is
  '5.12.225: one AI morning brief per venue per day (written by ai-morning-brief, read through ai-actions). Service role only.';

-- ── 3. how far each agent may go ─────────────────────────────────────────────
create table if not exists public.ai_agent_settings (
  org_id      uuid not null references public.organisations(id) on delete cascade,
  agent       text not null,
  autonomy    text not null default 'suggest' check (autonomy in ('off', 'suggest')),
  updated_at  timestamptz not null default now(),
  updated_by  uuid,
  primary key (org_id, agent)
);

comment on table public.ai_agent_settings is
  '5.12.225: per company, per AI agent: off or suggest (the default, and the only level built: the AI suggests, a person decides). A later release may add a higher level. Service role only.';

alter table public.ai_actions enable row level security;
alter table public.ai_briefs enable row level security;
alter table public.ai_agent_settings enable row level security;
revoke all on public.ai_actions from anon, authenticated;
revoke all on public.ai_briefs from anon, authenticated;
revoke all on public.ai_agent_settings from anon, authenticated;
grant select, insert, update on public.ai_actions to service_role;          -- no delete: it is the audit log
revoke delete, truncate on public.ai_actions from service_role;
grant select, insert, update on public.ai_briefs to service_role;
grant select, insert, update, delete on public.ai_agent_settings to service_role;

-- The audit log is never deleted, not even by a function with the service key.
create or replace function public.ai_actions_no_delete()
returns trigger language plpgsql as $fn$
begin
  raise exception 'ai_actions is the audit log of AI suggestions: rows are never deleted.';
end
$fn$;
drop trigger if exists ai_actions_no_delete on public.ai_actions;
create trigger ai_actions_no_delete before delete on public.ai_actions
  for each row execute function public.ai_actions_no_delete();

-- ── 4. the cron key, made here once ──────────────────────────────────────────
do $key$
begin
  if not exists (select 1 from vault.secrets where name = 'ai_brief_cron_key') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'ai_brief_cron_key',
      'pg_cron ai-morning-brief proves itself to the ai-morning-brief function with this (20270109a). Made by the database, never typed.'
    );
  end if;
end
$key$;

create or replace function public.ai_brief_cron_ok(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(length(p_key) >= 32 and exists (
    select 1 from vault.decrypted_secrets s
     where s.name = 'ai_brief_cron_key' and s.decrypted_secret = p_key
  ), false);
$fn$;

comment on function public.ai_brief_cron_ok(text) is
  '5.12.225: is this the ai-morning-brief cron key? Service role only (the function asks it). Never returns the key.';

revoke all on function public.ai_brief_cron_ok(text) from public, anon, authenticated;
grant execute on function public.ai_brief_cron_ok(text) to service_role;

-- What the job runs. The URL is written out, like 20261022b's job, and this file only runs on Ops.
create or replace function public.ai_morning_brief_send()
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
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'ai_brief_cron_key' limit 1;
  if k is null or length(k) < 32 then
    raise exception 'ai_morning_brief_send: no ai_brief_cron_key in the vault (run 20270109a again)';
  end if;
  select net.http_post(
    url := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/ai-morning-brief',
    body := '{"action": "cron"}'::jsonb,
    params := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', k),
    timeout_milliseconds := 60000
  ) into req;
  return req;
end
$fn$;

comment on function public.ai_morning_brief_send() is
  '5.12.225: pg_cron ai-morning-brief. Posts {"action":"cron"} to ai-morning-brief with the vault key in x-cron-key. Holds no key itself. Never grant it to anyone.';

revoke all on function public.ai_morning_brief_send() from public, anon, authenticated, service_role;

-- ── 5. the job: every 15 minutes; the function decides which venues are at 06:00 ──
do $cron$
declare
  j record;
begin
  for j in select jobid from cron.job where jobname = 'ai-morning-brief' loop
    perform cron.unschedule(j.jobid);
  end loop;
  perform cron.schedule('ai-morning-brief', '*/15 * * * *', 'select public.ai_morning_brief_send();');
end
$cron$;

commit;

-- Check (expect: 3 tables, rls on, no policies, browsers cannot read; 1 job)
select c.relname, c.relrowsecurity as rls_on,
  (select count(*) from pg_policies p where p.tablename = c.relname) as policies,
  has_table_privilege('authenticated', c.oid, 'select') as browser_can_read
from pg_class c where c.relname in ('ai_actions', 'ai_briefs', 'ai_agent_settings') order by 1;
select jobname, schedule, active from cron.job where jobname = 'ai-morning-brief';

-- UNDO (by hand, only if asked): select cron.unschedule('ai-morning-brief'); the tables are the
-- audit log and are left in place.

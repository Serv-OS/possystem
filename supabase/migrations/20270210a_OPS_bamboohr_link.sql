-- 20270210a_OPS_bamboohr_link.sql  (5.12.338, the BambooHR link)
--
-- ServOS keeps BambooHR up to date, one way: main position, location and pay, other sites, approved
-- time off and signed onboarding documents. Spec: "BambooHR link: spec (22 Dec 2026)".
--
--   bamboohr_connections  one row per ServOS company: the BambooHR company name, the mode
--                         (off, preview, on), the matches HR picked, the day sending went live.
--                         The API key is NOT here: it is in the vault (bamboohr_key:<company id>).
--   bamboohr_people       one row per person: which BambooHR employee, whether something changed
--                         and is waiting to be sent ("dirty"), and when to try again after a failure.
--   bamboohr_sent         time off requests and documents already in BambooHR (never sent twice).
--   bamboohr_log          what was sent, previewed, blocked or failed, for the Back Office card.
--
-- A change to a person, their pay, their job's pay, their time off or their onboarding marks the
-- person dirty (triggers below). The triggers can never stop a save: any error is swallowed.
-- pg_cron posts to the bamboohr edge function every 5 minutes, only when someone is waiting, and
-- marks everyone at 09:00 UTC each night so a missed change is still sent.
--
-- Service role only: RLS on and NO policies. Back Office reads and writes through the bamboohr
-- edge function. Safe to run twice. No begin or commit (the SQL editor). ASCII only.

do $guard$
begin
  if to_regprocedure('vault.create_secret(text,text,text,uuid)') is null
     or to_regprocedure('net.http_post(text,jsonb,jsonb,jsonb,integer)') is null
     or to_regprocedure('cron.schedule(text,text,text)') is null then
    raise exception 'The vault, pg_net or pg_cron is missing here. Nothing was changed.';
  end if;
  if to_regclass('public.wf_staff') is null or to_regclass('public.wf_time_off') is null
     or to_regclass('public.wf_onboarding') is null or to_regclass('public.wf_roles') is null then
    raise exception 'Workforce tables are missing here. Nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';

-- ============================================================================
-- TABLES
-- ============================================================================
create table if not exists public.bamboohr_connections (
  org_id          uuid primary key,
  company_domain  text not null check (company_domain ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  mode            text not null default 'preview' check (mode in ('off', 'preview', 'on')),
  mapping         jsonb not null default '{}'::jsonb,
  go_live_date    date,
  go_live_at      timestamptz,   -- the moment sending was first switched On: time off decided after it is sent
  disconnected_at timestamptz,   -- disconnected: the row stays (mode off, key gone) so a later connect knows which BambooHR it was
  connected_by    uuid,
  connected_at    timestamptz not null default now(),
  last_run_at     timestamptz,
  last_error      text,
  last_error_at   timestamptz,
  updated_at      timestamptz not null default now()
);
alter table public.bamboohr_connections enable row level security;

create table if not exists public.bamboohr_people (
  org_id        uuid not null,
  person_key    text not null,
  bamboo_id     text,
  matched_by    text check (matched_by is null or matched_by in ('email', 'name', 'hand', 'created')),
  status        text not null default 'new' check (status in ('new', 'ok', 'unmatched', 'confirm', 'blocked', 'failed', 'preview', 'leaver')),
  note          text,
  plan_print    text,
  dirty         boolean not null default true,
  dirty_seq     bigint not null default 0,   -- raised by every change; a run clears dirty only if no change came in meanwhile
  locked_until  timestamptz not null default 'epoch',   -- a run's hold on this person; the change markers never touch it
  attempts      integer not null default 0,
  next_try_at   timestamptz not null default now(),
  last_sent_at  timestamptz,
  updated_at    timestamptz not null default now(),
  primary key (org_id, person_key)
);
alter table public.bamboohr_people enable row level security;
create index if not exists bamboohr_people_due_idx on public.bamboohr_people (next_try_at) where dirty;
create unique index if not exists bamboohr_people_one_employee on public.bamboohr_people (org_id, bamboo_id) where bamboo_id is not null;

create table if not exists public.bamboohr_sent (
  org_id      uuid not null,
  kind        text not null check (kind in ('time_off', 'document')),
  ref_id      text not null,
  person_key  text,
  bamboo_id   text,
  state       text not null default 'sent' check (state in ('sending', 'sent', 'cancelled')),   -- sending: claimed before the call, so never sent twice
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  primary key (org_id, kind, ref_id)
);
alter table public.bamboohr_sent enable row level security;

create table if not exists public.bamboohr_log (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null,
  person_key  text,
  kind        text not null,
  status      text not null check (status in ('sent', 'preview', 'failed', 'blocked', 'info')),
  summary     text not null,
  detail      jsonb,
  by_user     uuid,
  created_at  timestamptz not null default now()
);
alter table public.bamboohr_log enable row level security;
create index if not exists bamboohr_log_org_idx on public.bamboohr_log (org_id, created_at desc);

-- Safe to run again over an earlier copy of this file: new columns and the wider checks.
alter table public.bamboohr_connections add column if not exists go_live_at timestamptz;
alter table public.bamboohr_connections add column if not exists disconnected_at timestamptz;
alter table public.bamboohr_people add column if not exists dirty_seq bigint not null default 0;
alter table public.bamboohr_people add column if not exists locked_until timestamptz not null default 'epoch';
alter table public.bamboohr_people drop constraint if exists bamboohr_people_status_check;
alter table public.bamboohr_people add constraint bamboohr_people_status_check
  check (status in ('new', 'ok', 'unmatched', 'confirm', 'blocked', 'failed', 'preview', 'leaver'));
alter table public.bamboohr_sent drop constraint if exists bamboohr_sent_state_check;
alter table public.bamboohr_sent add constraint bamboohr_sent_state_check check (state in ('sending', 'sent', 'cancelled'));

revoke all on table public.bamboohr_connections, public.bamboohr_people, public.bamboohr_sent, public.bamboohr_log from public, anon, authenticated;
grant all on table public.bamboohr_connections, public.bamboohr_people, public.bamboohr_sent, public.bamboohr_log to service_role;

-- ============================================================================
-- THE API KEY, IN THE VAULT (service role only; the browser never sees it)
-- ============================================================================
create or replace function public.bamboohr_key_put(p_org uuid, p_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  v_id uuid;
begin
  if p_org is null or p_key is null or length(trim(p_key)) < 20 then
    raise exception 'bamboohr_key_put: a company and a key are needed';
  end if;
  select s.id into v_id from vault.secrets s where s.name = 'bamboohr_key:' || p_org::text limit 1;
  if v_id is null then
    perform vault.create_secret(trim(p_key), 'bamboohr_key:' || p_org::text, 'BambooHR API key for one ServOS company');
  else
    perform vault.update_secret(v_id, trim(p_key));
  end if;
end
$fn$;

create or replace function public.bamboohr_key_get(p_org uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $fn$
  select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'bamboohr_key:' || p_org::text limit 1;
$fn$;

create or replace function public.bamboohr_key_drop(p_org uuid)
returns void
language sql
security definer
set search_path = ''
as $fn$
  delete from vault.secrets s where s.name = 'bamboohr_key:' || p_org::text;
$fn$;

-- ============================================================================
-- CHANGES MARK THE PERSON (never stop a save)
-- ============================================================================
create or replace function public.bamboohr__dirty_staff(p_staff uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  insert into public.bamboohr_people as p (org_id, person_key, dirty, next_try_at, attempts)
  select s.org_id, coalesce(s.person_id, s.id)::text, true, now(), 0
    from public.wf_staff s
    join public.bamboohr_connections c on c.org_id = s.org_id and c.mode <> 'off'
   where s.id = p_staff
  on conflict (org_id, person_key) do update set dirty = true, dirty_seq = p.dirty_seq + 1, next_try_at = now(), attempts = 0, updated_at = now();
end
$fn$;

-- Mark people to check from the edge function: the change counter goes up in the database, never
-- read then written, so a mark is never lost to a run working at the same time.
create or replace function public.bamboohr_mark(p_org uuid, p_keys text[], p_fresh_plan boolean default false)
returns integer
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  n integer;
begin
  insert into public.bamboohr_people as p (org_id, person_key, dirty, next_try_at, attempts)
  select p_org, k, true, now(), 0 from unnest(p_keys) k where k is not null
  on conflict (org_id, person_key) do update
    set dirty = true, dirty_seq = p.dirty_seq + 1, next_try_at = now(), attempts = 0, updated_at = now(),
        plan_print = case when p_fresh_plan then null else p.plan_print end;
  get diagnostics n = row_count;
  return n;
end
$fn$;

create or replace function public.bamboohr__on_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  -- The cheap check first, outside the error catcher: with no company sending, a save costs one
  -- index read and no savepoint.
  if not exists (select 1 from public.bamboohr_connections c where c.mode <> 'off') then
    return null;
  end if;
  begin
    if tg_table_name = 'wf_staff' then
      perform public.bamboohr__dirty_staff(new.id);
    elsif tg_table_name = 'wf_time_off' then
      if tg_op in ('INSERT', 'UPDATE') then
        perform public.bamboohr__dirty_staff(new.staff_id);
      end if;
      if tg_op in ('UPDATE', 'DELETE') then
        perform public.bamboohr__dirty_staff(old.staff_id);
      end if;
    elsif tg_table_name = 'wf_onboarding' then
      perform public.bamboohr__dirty_staff(new.staff_id);
    elsif tg_table_name = 'wf_roles' then
      insert into public.bamboohr_people as p (org_id, person_key, dirty, next_try_at, attempts)
      select distinct s.org_id, coalesce(s.person_id, s.id)::text, true, now(), 0
        from public.wf_staff s
        join public.bamboohr_connections c on c.org_id = s.org_id and c.mode <> 'off'
       where s.location_id = new.location_id and s.role_key = new.key
      on conflict (org_id, person_key) do update set dirty = true, dirty_seq = p.dirty_seq + 1, next_try_at = now(), attempts = 0, updated_at = now();
    end if;
  exception when others then
    raise warning 'bamboohr__on_change (%): %', tg_table_name, sqlerrm;
  end;
  return null;
end
$fn$;

drop trigger if exists bamboohr_on_change on public.wf_staff;
create trigger bamboohr_on_change
  after insert or update of role_key, rate_override, salary_annual, contract_type, primary_venue_id, status,
                            person_id, location_id, name, email, start_date
  on public.wf_staff for each row execute function public.bamboohr__on_change();

drop trigger if exists bamboohr_on_change on public.wf_time_off;
create trigger bamboohr_on_change
  after insert or update or delete on public.wf_time_off
  for each row execute function public.bamboohr__on_change();

drop trigger if exists bamboohr_on_change on public.wf_onboarding;
create trigger bamboohr_on_change
  after insert or update of meta on public.wf_onboarding
  for each row execute function public.bamboohr__on_change();

drop trigger if exists bamboohr_on_change on public.wf_roles;
create trigger bamboohr_on_change
  after update of base_rate, salary_annual, label on public.wf_roles
  for each row execute function public.bamboohr__on_change();

-- ============================================================================
-- THE TIMED JOBS
-- ============================================================================
create or replace function public.bamboohr_cron_ok(p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select coalesce(length(p_key) >= 32 and exists (
    select 1 from vault.decrypted_secrets s where s.name = 'bamboohr_cron_key' and s.decrypted_secret = p_key
  ), false);
$fn$;

-- Every 5 minutes: post to the edge function only when someone is waiting.
create or replace function public.bamboohr_cron_run()
returns bigint
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  k text;
  req bigint;
begin
  if not exists (
    select 1 from public.bamboohr_people p
      join public.bamboohr_connections c on c.org_id = p.org_id and c.mode <> 'off'
     where p.dirty and p.next_try_at <= now()
  ) then
    return null;
  end if;
  select s.decrypted_secret into k from vault.decrypted_secrets s where s.name = 'bamboohr_cron_key' limit 1;
  if k is null or length(k) < 32 then
    raise exception 'bamboohr_cron_run: no bamboohr_cron_key in the vault (run 20270210a again).';
  end if;
  select net.http_post(
    url := 'https://tbetcegmszzotrwdtqhi.supabase.co/functions/v1/bamboohr',
    body := '{"action": "run"}'::jsonb,
    params := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-key', k),
    timeout_milliseconds := 25000
  ) into req;
  return req;
end
$fn$;

-- Each night: every working person of a connected company is checked again.
create or replace function public.bamboohr_nightly()
returns integer
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  n integer;
begin
  insert into public.bamboohr_people as p (org_id, person_key, dirty, next_try_at, attempts)
  select distinct s.org_id, coalesce(s.person_id, s.id)::text, true, now(), 0
    from public.wf_staff s
    join public.bamboohr_connections c on c.org_id = s.org_id and c.mode <> 'off'
   where coalesce(s.status, '') <> 'leaver'
  on conflict (org_id, person_key) do update set dirty = true, dirty_seq = p.dirty_seq + 1, next_try_at = now(), attempts = 0, updated_at = now();
  get diagnostics n = row_count;
  return n;
end
$fn$;

do $cron$
declare
  j record;
begin
  if not exists (select 1 from vault.secrets s where s.name = 'bamboohr_cron_key') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'bamboohr_cron_key',
      'x-cron-key for pg_cron posting to the bamboohr edge function');
  end if;
  for j in select c.jobid from cron.job c where c.jobname in ('bamboohr-run', 'bamboohr-nightly') loop
    perform cron.unschedule(j.jobid);
  end loop;
  perform cron.schedule('bamboohr-run', '*/5 * * * *', 'select public.bamboohr_cron_run();');
  perform cron.schedule('bamboohr-nightly', '0 9 * * *', 'select public.bamboohr_nightly();');
end
$cron$;

-- ============================================================================
-- GRANTS: every new function revoked, then only what is needed
-- ============================================================================
revoke all on function public.bamboohr_key_put(uuid, text) from public, anon, authenticated;
revoke all on function public.bamboohr_key_get(uuid) from public, anon, authenticated;
revoke all on function public.bamboohr_key_drop(uuid) from public, anon, authenticated;
revoke all on function public.bamboohr__dirty_staff(uuid) from public, anon, authenticated, service_role;
revoke all on function public.bamboohr__on_change() from public, anon, authenticated, service_role;
revoke all on function public.bamboohr_cron_ok(text) from public, anon, authenticated;
revoke all on function public.bamboohr_mark(uuid, text[], boolean) from public, anon, authenticated;
revoke all on function public.bamboohr_cron_run() from public, anon, authenticated, service_role;
revoke all on function public.bamboohr_nightly() from public, anon, authenticated, service_role;
grant execute on function public.bamboohr_key_put(uuid, text) to service_role;
grant execute on function public.bamboohr_key_get(uuid) to service_role;
grant execute on function public.bamboohr_mark(uuid, text[], boolean) to service_role;
grant execute on function public.bamboohr_key_drop(uuid) to service_role;
grant execute on function public.bamboohr_cron_ok(text) to service_role;

-- ============================================================================
-- CHECK (the last line should say ok true)
-- ============================================================================
select
  (to_regclass('public.bamboohr_connections') is not null and to_regclass('public.bamboohr_people') is not null
   and to_regclass('public.bamboohr_sent') is not null and to_regclass('public.bamboohr_log') is not null) as tables_ok,
  (select count(*) from pg_trigger t where t.tgname = 'bamboohr_on_change' and not t.tgisinternal)::integer as triggers_4,
  (select count(*) from cron.job c where c.jobname in ('bamboohr-run', 'bamboohr-nightly'))::integer as cron_jobs_2,
  (select count(*) from vault.secrets s where s.name = 'bamboohr_cron_key')::integer as cron_key_1,
  (select count(*) from public.bamboohr_connections)::integer as connections_0,
  ((select count(*) from pg_trigger t where t.tgname = 'bamboohr_on_change' and not t.tgisinternal) = 4
   and (select count(*) from cron.job c where c.jobname in ('bamboohr-run', 'bamboohr-nightly')) = 2) as ok;

-- 20261223a_OPS_wf_timesheet_lock_history.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  Needs 20261112a + 20261114a (overtime across sites, both run on Ops).    #
-- #  Adds 2 columns, 1 table, 3 triggers. No existing row is changed.         #
-- #  Safe to run twice.                                                       #
-- ############################################################################
--
-- WHY (payroll shared core, part 1, 29 Nov 2026)
--   Payroll to Xero (UK) and QuickBooks (US) both start from timesheets, so the timesheets must be
--   a record the law accepts:
--   1. A PAID timesheet (in a closed pay run) could still be edited or deleted by anyone with the
--      site: only the Back Office screen hid the buttons. The database now refuses it.
--   2. Most changes left no trace (Back Office edit, approve, delete). Every change is now kept in
--      wf_timesheet_history: what changed, before and after, who, when, and the reason if given.
--      US federal law keeps time cards 2 years and payroll 3 years; UK HMRC 3 years.
--   3. A timesheet did not say which job it was for: payroll read the person's job TODAY. Each new
--      timesheet now keeps the job (role_key) it was worked in. Older rows stay blank (payroll
--      falls back to the person's job, as now).
--
-- WHAT IS ALLOWED ON A PAID TIMESHEET
--   Nothing, except the overtime the database works out itself (wf_ot_recompute) and the
--   updated_at stamp. A mistake in a paid period is put right in the next pay period.
--
-- ORDER FOR PETER
--   1. Run this file on Ops (SQL editor). Read the check row at the bottom (expected values above it).
--   2. In Back Office, Workforce, Timesheets: edit a pending timesheet with a reason, then press
--      History on it. The change and the reason show.
--
-- UNDO: 20261223a_OPS_wf_timesheet_lock_history_ROLLBACK.sql (keeps the history table and its rows).
--
-- Bare statements, no begin or commit: the SQL editor runs the paste as one transaction, so any
-- error means nothing changed.

do $guard$
begin
  if to_regclass('public.wf_timesheets') is null then
    raise exception 'wf_timesheets is missing: this is not the Ops database';
  end if;
  if to_regprocedure('public.wf_ot_recompute(uuid,timestamptz)') is null then
    raise exception 'wf_ot_recompute is missing: run 20261112a and 20261114a first';
  end if;
end
$guard$;

-- 1. The job a timesheet was worked in, and the reason for the latest change.
alter table public.wf_timesheets add column if not exists role_key text;
alter table public.wf_timesheets add column if not exists edit_reason text;
comment on column public.wf_timesheets.role_key is 'The job (wf_roles.key) this timesheet was worked in, kept at clock in (20261223a). Blank on older rows.';
comment on column public.wf_timesheets.edit_reason is 'Why the latest change was made, typed by the editor; copied into wf_timesheet_history (20261223a).';

-- 2. The history. Append only: written by the trigger below, never by an app.
create table if not exists public.wf_timesheet_history (
  id bigint generated always as identity primary key,
  timesheet_id uuid not null,
  location_id uuid,
  org_id uuid,
  staff_id uuid,
  action text not null check (action in ('insert', 'update', 'delete')),
  changed text[] not null default '{}',
  before jsonb,
  after jsonb,
  reason text,
  by_user uuid,
  by_role text,
  at timestamptz not null default now()
);
create index if not exists wf_timesheet_history_sheet_idx on public.wf_timesheet_history (timesheet_id, at);
create index if not exists wf_timesheet_history_loc_idx on public.wf_timesheet_history (location_id, at desc);
comment on table public.wf_timesheet_history is 'Every change to a timesheet: before, after, who, when, why (20261223a). Append only.';

alter table public.wf_timesheet_history enable row level security;
revoke all on table public.wf_timesheet_history from public, anon, authenticated;
grant select on table public.wf_timesheet_history to authenticated;
drop policy if exists wf_timesheet_history_select on public.wf_timesheet_history;
create policy wf_timesheet_history_select on public.wf_timesheet_history
  for select to authenticated
  using ((location_id)::text in (select public.user_accessible_locations()));

create or replace function public.wf_timesheet_history_append_only()
returns trigger
language plpgsql set search_path = public, pg_temp as $f$
begin
  raise exception 'wf_timesheet_history is append only';
end
$f$;
drop trigger if exists wf_timesheet_history_append_only_trg on public.wf_timesheet_history;
create trigger wf_timesheet_history_append_only_trg
  before update or delete on public.wf_timesheet_history
  for each row execute function public.wf_timesheet_history_append_only();

-- 3. A new timesheet keeps the person's job at clock in (when the writer did not name one).
create or replace function public.wf_timesheet_role_at_clock_in()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if new.role_key is null and new.staff_id is not null then
    select w.role_key into new.role_key from public.wf_staff w where w.id = new.staff_id;
  end if;
  return new;
end
$f$;
revoke all on function public.wf_timesheet_role_at_clock_in() from public, anon, authenticated, service_role;
drop trigger if exists wf_timesheets_role_trg on public.wf_timesheets;
create trigger wf_timesheets_role_trg
  before insert on public.wf_timesheets
  for each row execute function public.wf_timesheet_role_at_clock_in();

-- 4. The lock: a paid timesheet cannot be changed or deleted.
create or replace function public.wf_timesheet_paid_lock()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_ctx text;
  v_skip text[] := array['updated_at', 'overtime_hours', 'overtime_premium'];
begin
  if old.status is distinct from 'paid' then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  if tg_op = 'UPDATE' then
    get diagnostics v_ctx = pg_context;
    if v_ctx ~ 'function (public\.)?wf_ot_recompute\(uuid,timestamp with time zone\)' then
      return new;
    end if;
    if (to_jsonb(new) - v_skip) = (to_jsonb(old) - v_skip) then
      return new;
    end if;
  end if;
  raise exception using errcode = 'P0001',
    message = 'This timesheet is in a closed pay run, so it cannot be changed or deleted. Put any correction in the next pay period.';
end
$f$;
revoke all on function public.wf_timesheet_paid_lock() from public, anon, authenticated, service_role;
drop trigger if exists wf_timesheets_lock_trg on public.wf_timesheets;
create trigger wf_timesheets_lock_trg
  before update or delete on public.wf_timesheets
  for each row execute function public.wf_timesheet_paid_lock();

-- 5. Every change is written to the history.
create or replace function public.wf_timesheet_log_change()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) else null end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) else null end;
  v_noise text[] := array['updated_at', 'edit_reason'];
  v_changed text[] := '{}';
  v_before jsonb := null;
  v_after jsonb := null;
  v_reason text := null;
  v_claims jsonb;
  v_sub text;
  v_row jsonb := coalesce(v_new, v_old);
  k text;
begin
  if tg_op = 'UPDATE' then
    select coalesce(array_agg(key order by key), '{}') into v_changed
      from jsonb_object_keys(v_new) as key
     where not (key = any (v_noise)) and (v_new -> key) is distinct from (v_old -> key);
    -- Overtime the database works out itself is not an edit.
    if v_changed <@ array['overtime_hours', 'overtime_premium'] then
      return null;
    end if;
    v_before := '{}'; v_after := '{}';
    foreach k in array v_changed loop
      v_before := v_before || jsonb_build_object(k, v_old -> k);
      v_after := v_after || jsonb_build_object(k, v_new -> k);
    end loop;
    if (v_new ->> 'edit_reason') is distinct from (v_old ->> 'edit_reason') then
      v_reason := v_new ->> 'edit_reason';
    end if;
  elsif tg_op = 'INSERT' then
    v_after := v_new - v_noise;
    v_reason := v_new ->> 'edit_reason';
  else
    v_before := v_old - v_noise;
    v_reason := v_old ->> 'edit_reason';
  end if;

  begin
    v_claims := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  exception when others then
    v_claims := null;
  end;
  v_sub := v_claims ->> 'sub';

  insert into public.wf_timesheet_history
    (timesheet_id, location_id, org_id, staff_id, action, changed, before, after, reason, by_user, by_role)
  values (
    (v_row ->> 'id')::uuid,
    (v_row ->> 'location_id')::uuid,
    (v_row ->> 'org_id')::uuid,
    (v_row ->> 'staff_id')::uuid,
    lower(tg_op),
    v_changed,
    v_before,
    v_after,
    nullif(btrim(v_reason), ''),
    case when v_sub ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then v_sub::uuid else null end,
    coalesce(v_claims ->> 'role', current_user::text)
  );
  return null;
end
$f$;
revoke all on function public.wf_timesheet_log_change() from public, anon, authenticated, service_role;
drop trigger if exists wf_timesheets_history_trg on public.wf_timesheets;
create trigger wf_timesheets_history_trg
  after insert or update or delete on public.wf_timesheets
  for each row execute function public.wf_timesheet_log_change();

-- VISIBLE CHECK. Expected: role_col true, reason_col true, history true, triggers 4,
-- history_open_to_insert false.
select
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'wf_timesheets' and column_name = 'role_key') as role_col,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'wf_timesheets' and column_name = 'edit_reason') as reason_col,
  to_regclass('public.wf_timesheet_history') is not null as history,
  (select count(*)::int from pg_trigger where not tgisinternal and tgname in
    ('wf_timesheets_role_trg', 'wf_timesheets_lock_trg', 'wf_timesheets_history_trg', 'wf_timesheet_history_append_only_trg')) as triggers,
  has_table_privilege('authenticated', 'public.wf_timesheet_history', 'insert') as history_open_to_insert;

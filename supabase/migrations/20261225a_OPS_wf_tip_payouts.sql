-- 20261225a_OPS_wf_tip_payouts.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  Adds 1 table. No existing row is changed. Safe to run twice.             #
-- ############################################################################
--
-- WHY (payroll shared core, part 3, the tip ledger, 29 Nov 2026)
--   Many sites hand card tips to staff in cash at the end of the night. Payroll must still report
--   those tips (they are taxed) but must not pay them again, or the person is paid twice and the
--   Tips payable account in the books never clears. ServOS had nowhere to record them.
--
-- WHAT
--   wf_tip_payouts: one row each time tips are handed to a person in cash from the drawer: who,
--   how much, which day, who recorded it, a note. Payroll takes them off what it still pays
--   (tipLedger.js). A payout inside a closed pay run cannot be changed or deleted.
--
-- ORDER FOR PETER
--   1. Run this file on Ops (SQL editor). Read the check row at the bottom (expected values above it).
--   2. Back Office, Workforce, Payroll: "Tips paid in cash" records one.
--
-- UNDO: 20261225a_OPS_wf_tip_payouts_ROLLBACK.sql.
--
-- Bare statements, no begin or commit: the SQL editor runs the paste as one transaction, so any
-- error means nothing changed.

do $guard$
begin
  if to_regclass('public.wf_staff') is null or to_regclass('public.wf_payroll_runs') is null then
    raise exception 'wf_staff or wf_payroll_runs is missing: this is not the Ops database';
  end if;
end
$guard$;

create table if not exists public.wf_tip_payouts (
  id uuid primary key default gen_random_uuid(),
  location_id uuid not null,
  org_id uuid not null,
  staff_id uuid not null,
  amount numeric(10,2) not null check (amount > 0 and amount <= 10000),
  paid_on date not null,
  note text check (note is null or length(note) <= 200),
  recorded_by uuid,
  created_at timestamptz not null default now()
);
create index if not exists wf_tip_payouts_loc_day_idx on public.wf_tip_payouts (location_id, paid_on);
comment on table public.wf_tip_payouts is 'Tips handed to staff in cash from the drawer (20261225a). Payroll reports them and does not pay them again.';

alter table public.wf_tip_payouts enable row level security;
revoke all on table public.wf_tip_payouts from public, anon;
grant select, insert, delete on table public.wf_tip_payouts to authenticated;
drop policy if exists wf_tip_payouts_select on public.wf_tip_payouts;
create policy wf_tip_payouts_select on public.wf_tip_payouts for select to authenticated
  using ((location_id)::text in (select public.user_accessible_locations()));
drop policy if exists wf_tip_payouts_insert on public.wf_tip_payouts;
create policy wf_tip_payouts_insert on public.wf_tip_payouts for insert to authenticated
  with check ((location_id)::text in (select public.user_accessible_locations()));
drop policy if exists wf_tip_payouts_delete on public.wf_tip_payouts;
create policy wf_tip_payouts_delete on public.wf_tip_payouts for delete to authenticated
  using ((location_id)::text in (select public.user_accessible_locations()));

-- A payout inside a closed pay run is part of the payroll record: no change, no delete, and none
-- added to it afterwards.
create or replace function public.wf_tip_payout_closed_lock()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  v_row public.wf_tip_payouts := case when tg_op = 'DELETE' then old else new end;
begin
  if exists (select 1 from public.wf_payroll_runs r
              where r.location_id = v_row.location_id
                and v_row.paid_on between r.period_start and r.period_end) then
    raise exception using errcode = 'P0001',
      message = 'That day is in a closed pay run, so its tips paid in cash cannot be added, changed or deleted. Put any correction in the next pay period.';
  end if;
  if tg_op = 'UPDATE' then
    raise exception 'A tip payout cannot be changed: delete it and record it again';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end
$f$;
revoke all on function public.wf_tip_payout_closed_lock() from public, anon, authenticated, service_role;
drop trigger if exists wf_tip_payouts_lock_trg on public.wf_tip_payouts;
create trigger wf_tip_payouts_lock_trg
  before insert or update or delete on public.wf_tip_payouts
  for each row execute function public.wf_tip_payout_closed_lock();

-- VISIBLE CHECK. Expected: payouts true, trigger 1, anon_reads false.
select
  to_regclass('public.wf_tip_payouts') is not null as payouts,
  (select count(*)::int from pg_trigger where not tgisinternal and tgname = 'wf_tip_payouts_lock_trg') as trigger,
  has_table_privilege('anon', 'public.wf_tip_payouts', 'select') as anon_reads;

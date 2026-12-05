-- 20270107a_OPS_wf_pay_adjustments.sql  (possystem 5.12.221, HR feedback 5 Dec 2026)
--
-- Payroll adjustments: a one off amount added to or taken off a person's next payroll (a bonus,
-- a pay correction, an advance paid back, an attachment of earnings order ...). Before or after tax,
-- always with a note. Closing payroll stamps each one with its run (payroll_run_id), so it is paid
-- once. Deleting is soft (deleted_at, who and why) and only before it is in a closed run.
--
-- Only the workforce-compute edge function (service role) reads or writes this table, after it has
-- checked the login is an owner, admin or manager of the site. Browsers never touch it: RLS on with
-- no policies, and no grants to anon or authenticated.
--
-- Safe to run twice. Adds one table; changes nothing else.

create table if not exists public.wf_pay_adjustments (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid,
  location_id     uuid not null references public.locations(id) on delete cascade,
  staff_id        uuid not null references public.wf_staff(id) on delete cascade,
  apply_on        date not null,
  type            text not null,
  amount          numeric(12,2) not null check (amount <> 0),
  tax             text not null check (tax in ('before', 'after')),
  note            text not null,
  currency        text,
  created_by      uuid,
  created_by_name text,
  created_at      timestamptz not null default now(),
  payroll_run_id  uuid references public.wf_payroll_runs(id) on delete set null,
  deleted_at      timestamptz,
  deleted_by      uuid,
  delete_reason   text
);

create index if not exists wf_pay_adjustments_open on public.wf_pay_adjustments (location_id, apply_on) where payroll_run_id is null and deleted_at is null;
create index if not exists wf_pay_adjustments_run on public.wf_pay_adjustments (payroll_run_id) where payroll_run_id is not null;
create index if not exists wf_pay_adjustments_staff on public.wf_pay_adjustments (staff_id);

alter table public.wf_pay_adjustments enable row level security;
revoke all on public.wf_pay_adjustments from anon, authenticated;

-- Check: the table is there, RLS is on, and browsers have no rights.
select c.relname, c.relrowsecurity as rls_on,
       has_table_privilege('authenticated', 'public.wf_pay_adjustments', 'select') as browser_can_read
from pg_class c where c.relname = 'wf_pay_adjustments';

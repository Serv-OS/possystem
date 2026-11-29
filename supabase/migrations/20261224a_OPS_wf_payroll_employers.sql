-- 20261224a_OPS_wf_payroll_employers.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  Needs 20261111a (people across sites, run on Ops).                       #
-- #  Adds 2 tables and 1 column. No existing row is changed.                  #
-- #  Safe to run twice.                                                       #
-- ############################################################################
--
-- WHY (payroll shared core, part 2, 29 Nov 2026)
--   Payroll is run by the EMPLOYER, the legal company that pays the staff: one EIN in the US (one
--   QuickBooks company), one PAYE scheme in the UK (one Xero organisation). Mozz runs one LLC per
--   site; a group can also run many sites under one company. ServOS had no employer at all, so a
--   payroll file could not say whose payroll it is, and one payroll ID was copied to every linked
--   site even when the sites are different employers.
--
-- WHAT
--   1. wf_employers: the organisation's employers. Legal name, country, tax reference (US EIN, UK
--      PAYE reference), UK Accounts Office reference, and the payroll provider.
--   2. wf_venue_settings.employer_id: the employer of each site's staff. Set on its own (Workforce,
--      Settings, Employer for payroll), never by the other settings save.
--   3. wf_payroll_ids: one person's ID at one employer (their payroll number, and later the Xero or
--      QuickBooks employee id the senders find). The person is wf_staff.person_id when the records
--      are linked across sites, else the wf_staff id.
--
-- ORDER FOR PETER
--   1. Run this file on Ops (SQL editor). Read the check row at the bottom (expected values above it).
--   2. Back Office, Workforce, Settings, Employer for payroll: add the employer and save.
--
-- UNDO: 20261224a_OPS_wf_payroll_employers_ROLLBACK.sql.
--
-- Bare statements, no begin or commit: the SQL editor runs the paste as one transaction, so any
-- error means nothing changed.

do $guard$
begin
  if to_regclass('public.wf_venue_settings') is null or to_regclass('public.wf_staff') is null then
    raise exception 'wf_venue_settings or wf_staff is missing: this is not the Ops database';
  end if;
  if not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'wf_staff' and column_name = 'person_id') then
    raise exception 'wf_staff.person_id is missing: run 20261111a first';
  end if;
end
$guard$;

-- 1. Employers.
create table if not exists public.wf_employers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  legal_name text not null check (length(btrim(legal_name)) between 1 and 200),
  country text not null check (country in ('US', 'GB', 'IE')),
  tax_ref text check (tax_ref is null or length(tax_ref) <= 40),
  accounts_office_ref text check (accounts_office_ref is null or length(accounts_office_ref) <= 40),
  payroll_provider text not null default 'none'
    check (payroll_provider in ('none', 'xero', 'quickbooks', 'gusto', 'adp', 'paychex', 'toast', 'other')),
  provider_name text check (provider_name is null or length(provider_name) <= 80),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists wf_employers_org_idx on public.wf_employers (org_id);
comment on table public.wf_employers is 'The legal companies that pay an organisation''s staff (US EIN, UK PAYE scheme), 20261224a.';
comment on column public.wf_employers.tax_ref is 'US: EIN (12-3456789). UK: employer PAYE reference (123/AB45678).';
comment on column public.wf_employers.accounts_office_ref is 'UK only: Accounts Office reference (123PA00045678).';

alter table public.wf_employers enable row level security;
revoke all on table public.wf_employers from public, anon;
grant select, insert, update on table public.wf_employers to authenticated;
drop policy if exists wf_employers_select on public.wf_employers;
create policy wf_employers_select on public.wf_employers for select to authenticated
  using ((org_id)::text in (select public.user_accessible_orgs()));
drop policy if exists wf_employers_insert on public.wf_employers;
create policy wf_employers_insert on public.wf_employers for insert to authenticated
  with check ((org_id)::text in (select public.user_accessible_orgs()));
drop policy if exists wf_employers_update on public.wf_employers;
create policy wf_employers_update on public.wf_employers for update to authenticated
  using ((org_id)::text in (select public.user_accessible_orgs()))
  with check ((org_id)::text in (select public.user_accessible_orgs()));

-- 2. Each site's employer.
alter table public.wf_venue_settings add column if not exists employer_id uuid references public.wf_employers (id);
comment on column public.wf_venue_settings.employer_id is 'The employer (wf_employers) of this site''s staff, for payroll (20261224a).';

-- A site can only point at an employer of its own organisation.
create or replace function public.wf_site_employer_same_org()
returns trigger
language plpgsql security definer set search_path = public, pg_temp as $f$
begin
  if new.employer_id is not null and new.employer_id is distinct from old.employer_id then
    if not exists (select 1 from public.wf_employers e where e.id = new.employer_id and e.org_id = new.org_id) then
      raise exception 'That employer belongs to another organisation';
    end if;
  end if;
  return new;
end
$f$;
revoke all on function public.wf_site_employer_same_org() from public, anon, authenticated, service_role;
drop trigger if exists wf_venue_settings_employer_trg on public.wf_venue_settings;
create trigger wf_venue_settings_employer_trg
  before insert or update of employer_id on public.wf_venue_settings
  for each row execute function public.wf_site_employer_same_org();

-- 3. One person's IDs at one employer.
create table if not exists public.wf_payroll_ids (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  employer_id uuid not null references public.wf_employers (id),
  person_key uuid not null,
  payroll_number text check (payroll_number is null or length(payroll_number) <= 40),
  xero_employee_id text check (xero_employee_id is null or length(xero_employee_id) <= 60),
  qbo_employee_id text check (qbo_employee_id is null or length(qbo_employee_id) <= 60),
  updated_at timestamptz not null default now(),
  unique (employer_id, person_key)
);
comment on table public.wf_payroll_ids is 'One person''s IDs at one employer (20261224a). person_key = wf_staff.person_id when linked across sites, else wf_staff.id.';

alter table public.wf_payroll_ids enable row level security;
revoke all on table public.wf_payroll_ids from public, anon;
grant select, insert, update, delete on table public.wf_payroll_ids to authenticated;
drop policy if exists wf_payroll_ids_all on public.wf_payroll_ids;
create policy wf_payroll_ids_all on public.wf_payroll_ids for all to authenticated
  using ((org_id)::text in (select public.user_accessible_orgs()))
  with check ((org_id)::text in (select public.user_accessible_orgs())
    and exists (select 1 from public.wf_employers e where e.id = employer_id and e.org_id = wf_payroll_ids.org_id));

-- VISIBLE CHECK. Expected: employers true, site_column true, payroll_ids true, trigger 1,
-- anon_reads_employers false.
select
  to_regclass('public.wf_employers') is not null as employers,
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'wf_venue_settings' and column_name = 'employer_id') as site_column,
  to_regclass('public.wf_payroll_ids') is not null as payroll_ids,
  (select count(*)::int from pg_trigger where not tgisinternal and tgname = 'wf_venue_settings_employer_trg') as trigger,
  has_table_privilege('anon', 'public.wf_employers', 'select') as anon_reads_employers;

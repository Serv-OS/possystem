-- 20261224a_OPS_wf_payroll_employers_ROLLBACK.sql
--
-- OPS DB ONLY (tbetcegmszzotrwdtqhi). Undoes 20261224a. This DELETES every employer and every
-- payroll ID typed since: export them first if any were entered.

drop trigger if exists wf_venue_settings_employer_trg on public.wf_venue_settings;
drop function if exists public.wf_site_employer_same_org();
alter table public.wf_venue_settings drop column if exists employer_id;
drop table if exists public.wf_payroll_ids;
drop table if exists public.wf_employers;

-- CHECK. Expected: employers false, payroll_ids false.
select to_regclass('public.wf_employers') is not null as employers, to_regclass('public.wf_payroll_ids') is not null as payroll_ids;

-- 20261223a_OPS_wf_timesheet_lock_history_ROLLBACK.sql
--
-- OPS DB ONLY (tbetcegmszzotrwdtqhi). Undoes 20261223a: removes the lock, the history writer and
-- the job at clock in. KEEPS the wf_timesheet_history table, its rows and the two new columns, so
-- no record is lost (drop them by hand only if you are sure).

drop trigger if exists wf_timesheets_history_trg on public.wf_timesheets;
drop trigger if exists wf_timesheets_lock_trg on public.wf_timesheets;
drop trigger if exists wf_timesheets_role_trg on public.wf_timesheets;
drop function if exists public.wf_timesheet_log_change();
drop function if exists public.wf_timesheet_paid_lock();
drop function if exists public.wf_timesheet_role_at_clock_in();

-- CHECK. Expected: triggers 0.
select count(*)::int as triggers from pg_trigger where not tgisinternal and tgname in
  ('wf_timesheets_role_trg', 'wf_timesheets_lock_trg', 'wf_timesheets_history_trg');

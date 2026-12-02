-- 20261231b_OPS_msm_recipe_scan_old_failed_rows.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  OPTIONAL. Peter runs this by hand, after 20261231a. Deletes rows: it     #
-- #  cannot be undone (there is no rollback file). Safe to run twice.         #
-- ############################################################################
--
-- WHY: 20261231a stops the fault. The failed 'msm_recipe' rows it left in stock_save_queue (986 on
-- 2 Dec 2026, one for each hour since 22 Oct 2026) are not jobs. Each is a note the runner wrote to
-- say "the scan failed this hour": no site, attempts 1, payload {"stage":"scan"}. There is nothing in
-- them to retry (the work of those minutes was "read nothing"), and no screen shows them (the stock
-- screens list failed jobs by site, and these have no site). Left alone they do no harm. They only
-- mislead whoever reads the queue next, so this file removes them.
--
-- WHAT THIS FILE DOES
--   Deletes from stock_save_queue ONLY rows that are all of: kind 'msm_recipe', status 'failed',
--   no site, payload exactly {"stage":"scan"}, and the error  record "v_last" is not assigned yet.
--   Every other row stays: other kinds, a failed 'run' stage, a scan that failed for any other reason.
--   Refuses when 20261231a has not been run (the rows would only come back, one an hour).
-- ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_msm_recipe_scan()') is null
     or position('if v_scanned > 0 then' in pg_get_functiondef('public.stock_msm_recipe_scan()'::regprocedure)) = 0 then
    raise exception 'Run 20261231a_OPS_msm_recipe_scan_empty.sql first. Nothing was changed.';
  end if;
end
$guard$;

-- One row back. removed: how many went (986, plus one for each hour between 2 Dec 18:02 UTC and the
-- minute 20261231a was run). failed_msm_recipe_left: 0 unless a scan or run failed for another reason.
with gone as (
  delete from public.stock_save_queue q
   where q.kind = 'msm_recipe'
     and q.status = 'failed'
     and q.location_id is null
     and q.payload = '{"stage":"scan"}'::jsonb
     and q.last_error = 'record "v_last" is not assigned yet'
  returning q.id
)
select (select count(*) from gone) as removed,
       (select count(*) from public.stock_save_queue q
         where q.kind = 'msm_recipe' and q.status = 'failed' and q.id not in (select g.id from gone g)) as failed_msm_recipe_left;

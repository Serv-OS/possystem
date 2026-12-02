-- 20261231a_OPS_msm_recipe_scan_empty.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Changes one line of one function, no table, no  #
-- #  row. Safe to run twice, safe during service. Needs 20261025a (Drop 2).   #
-- ############################################################################
--
-- WHY (found 2 Dec 2026): the stock save queue held 986 failed 'msm_recipe' rows since 22 Oct 2026,
-- every one with  record "v_last" is not assigned yet.
--   stock_msm_recipe_scan() runs each minute inside stock_save_queue_run. It reads the Multi site menu
--   site runs that finished since its cursor and keeps the last one read in v_last (a plpgsql record).
--   After the loop it asked  if v_last.finished_at is not null  to know whether to move the cursor.
--   When NO site run finished in that minute (nearly every minute) the loop never ran, v_last was never
--   set, and reading a field of a record that was never set is an error in plpgsql. The runner caught
--   it and kept one failed 'msm_recipe' row an hour: 986 rows, one for each hour since.
--   Nothing was lost: a minute that HAD a finished site run always read it and moved the cursor. Only
--   the empty minutes failed, and they had nothing to do.
--
-- WHAT THIS FILE DOES
--   stock_msm_recipe_scan  asks  if v_scanned > 0  instead (the count of rows the loop read). The same
--                          answer whenever the loop ran, and no error when it did not: an empty minute
--                          now only stamps scanned_at on the cursor, as it was written to.
-- The function is read as it is on this database now, the one line is swapped, and it is made again
-- with every other line untouched. If the line is not there exactly once, nothing changes.
-- The 986 old rows are left alone by this file (see 20261231b, optional).
-- UNDO: 20261231a_OPS_msm_recipe_scan_empty_ROLLBACK.sql. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_msm_recipe_scan()') is null then
    raise exception 'Run 20261025a_OPS_stock_native_2.sql first. Nothing was changed.';
  end if;
end
$guard$;

do $patch$
declare
  v_old constant text := $q$  if v_last.finished_at is not null then$q$;
  v_new constant text := $q$  if v_scanned > 0 then$q$;
  v_def text;
  n1 integer;
begin
  perform set_config('lock_timeout', '3s', true);
  v_def := pg_get_functiondef('public.stock_msm_recipe_scan()'::regprocedure);
  if position(v_new in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_old, ''))) / length(v_old);
    if n1 <> 1 then raise exception 'stock_msm_recipe_scan holds the cursor test % times, 1 was expected. Nothing was changed.', n1; end if;
    execute replace(v_def, v_old, v_new);
  end if;
end
$patch$;

-- Check row. Expected: scan_fixed true, old_test_gone true
select
  position('if v_scanned > 0 then' in pg_get_functiondef('public.stock_msm_recipe_scan()'::regprocedure)) > 0 as scan_fixed,
  position('if v_last.finished_at is not null then' in pg_get_functiondef('public.stock_msm_recipe_scan()'::regprocedure)) = 0 as old_test_gone;

-- Two minutes later, to see it working (read only):
--   select scanned_at, now() - scanned_at as age from public.stock_msm_recipe_cursor;
--     age is under a minute or two (before this file it only moved when a menu was published)
--   select max(done_at) from public.stock_save_queue where kind = 'msm_recipe' and status = 'failed';
--     stays at the time it shows now: no new failed row an hour later

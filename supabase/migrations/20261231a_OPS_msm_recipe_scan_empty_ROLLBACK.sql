-- ROLLBACK of 20261231a_OPS_msm_recipe_scan_empty.sql: stock_msm_recipe_scan back to before.
-- OPS DB ONLY. This brings the fault back: every minute with no finished Multi site menu site run
-- fails again and the save queue gains one failed 'msm_recipe' row an hour. Changes no table and no
-- row. Safe to run twice. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_msm_recipe_scan()') is null then
    raise exception 'stock_msm_recipe_scan is not on this database. Nothing was changed.';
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
  if position(v_old in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_new, ''))) / length(v_new);
    if n1 <> 1 then raise exception 'stock_msm_recipe_scan holds the new cursor test % times, 1 was expected. Nothing was changed.', n1; end if;
    execute replace(v_def, v_new, v_old);
  end if;
end
$patch$;

-- Check row. Expected: back_to_before true
select position('if v_last.finished_at is not null then' in pg_get_functiondef('public.stock_msm_recipe_scan()'::regprocedure)) > 0
   and position('if v_scanned > 0 then' in pg_get_functiondef('public.stock_msm_recipe_scan()'::regprocedure)) = 0 as back_to_before;

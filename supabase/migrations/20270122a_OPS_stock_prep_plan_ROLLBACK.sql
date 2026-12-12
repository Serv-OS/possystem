-- ROLLBACK of 20270122a_OPS_stock_prep_plan.sql: the three functions and the two tables go.
-- OPS DB ONLY. Nothing else read or wrote them. The Prep list then shows today only, as before
-- 5.12.293. The days made ahead, prep days and amounts set by hand are lost. Safe to run twice.
-- ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

drop function if exists public.stock_prep_plan(uuid, integer);
drop function if exists public.stock_prep_rule_save(uuid, uuid, integer, integer[], text);
drop function if exists public.stock_prep_plan_set(uuid, uuid, date, numeric, text);
drop table if exists public.stock_prep_plan_changes;
drop table if exists public.stock_prep_rules;

notify pgrst, 'reload schema';

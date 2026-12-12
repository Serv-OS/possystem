-- ROLLBACK of 20270120a_OPS_stock_forecast_plan.sql: the function and the starting mix table go.
-- OPS DB ONLY. Nothing else read or wrote them. The Forecast screen's Items by day and Stock
-- needed by day then say they need the database file. Safe to run twice. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

drop function if exists public.stock_forecast_plan(uuid, date, integer);
drop table if exists public.stock_forecast_seed;

notify pgrst, 'reload schema';

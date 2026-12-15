-- supabase/tests/forecast_modifiers/rollback_test.sql: after 20270127a's rollback ran (twice).
\set L1 '''a1000000-0000-4000-8000-000000000001'''
\set L3 '''a3000000-0000-4000-8000-000000000003'''
select rig.res('R1 the forecast body is the 20270124a body word for word again',
  (select p.prosrc from pg_proc p where p.oid = 'public.stock_forecast_plan_core(uuid,date,integer)'::regprocedure)
  = (select p.prosrc from pg_proc p where p.proname = 'stock_forecast_plan_core_was'), '');
select rig.res('R2 the same settings: definer, stable, the search path, closed to anon and a signed in login',
  (select p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=public, pg_temp'] from pg_proc p where p.oid = 'public.stock_forecast_plan_core(uuid,date,integer)'::regprocedure)
  and not has_function_privilege('authenticated', 'public.stock_forecast_plan_core(uuid,date,integer)', 'execute')
  and not has_function_privilege('anon', 'public.stock_forecast_plan_core(uuid,date,integer)', 'execute'),
  (select array_to_string(p.proconfig, ';') from pg_proc p where p.oid = 'public.stock_forecast_plan_core(uuid,date,integer)'::regprocedure));
select rig.res('R3 the two tables, the three functions and the job are gone',
  to_regclass('public.stock_forecast_addon_days') is null and to_regclass('public.stock_forecast_addon_built') is null
  and to_regprocedure('public.stock_forecast_addons_rebuild(uuid,date,date)') is null
  and to_regprocedure('public._stock_forecast_addons_catch_up(uuid)') is null
  and to_regprocedure('public.stock_forecast_addons_run(integer)') is null
  and not exists (select 1 from cron.job c where c.jobname = 'stock-forecast-addons'), '');
select rig.res('R4 the forecast answers as it did before 20270127a',
  stock_forecast_plan_core(:L1, null, 14) = stock_forecast_plan_core_was(:L1, null, 14)
  and stock_forecast_plan_core(:L3, null, 14) = stock_forecast_plan_core_was(:L3, null, 14), '');

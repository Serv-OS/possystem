-- 20261222a_OPS_stock_new_supplier_fee_waiver_ROLLBACK.sql
--
-- OPS DB ONLY (tbetcegmszzotrwdtqhi). Undoes 20261222a: both functions go back to how they were.
-- WARNING: after this, saving a NEW supplier fails again (fee_waived_over_min is null), and the
-- "No delivery fee over the minimum" tick is refused again. No row is changed.
-- Safe to run twice.

set local lock_timeout = '3s';

do $patch$
declare
  v_save_old  constant text := '''accepts_price_changes'', true, ''order_method'', ''email'', ''row_version'', 1,';
  v_save_new  constant text := '''accepts_price_changes'', true, ''fee_waived_over_min'', false, ''order_method'', ''email'', ''row_version'', 1,';
  v_allow_old constant text := '"min_order_value":"money","delivery_fee":"money"}''::jsonb' || chr(10) || '    when ''supplier_site'' then';
  v_allow_new constant text := '"min_order_value":"money","delivery_fee":"money","fee_waived_over_min":"bool"}''::jsonb' || chr(10) || '    when ''supplier_site'' then';
  v_def text;
  v_n   integer;
begin
  -- 1. back to the blank start
  v_def := pg_get_functiondef('public.stock_save_supplier(jsonb,jsonb,integer,text)'::regprocedure);
  if position(v_save_new in v_def) > 0 then
    v_n := (length(v_def) - length(replace(v_def, v_save_new, ''))) / length(v_save_new);
    if v_n <> 1 then
      raise exception 'stock_save_supplier holds the new supplier start % times, 1 was expected. Nothing was changed.', v_n;
    end if;
    execute replace(v_def, v_save_new, v_save_old);
  end if;

  -- 2. back to the old field list
  v_def := pg_get_functiondef('public.stock_co__allowed(text)'::regprocedure);
  if position(v_allow_new in v_def) > 0 then
    v_n := (length(v_def) - length(replace(v_def, v_allow_new, ''))) / length(v_allow_new);
    if v_n <> 1 then
      raise exception 'stock_co__allowed holds the supplier field list % times, 1 was expected. Nothing was changed.', v_n;
    end if;
    execute replace(v_def, v_allow_new, v_allow_old);
  end if;
end
$patch$;

-- VISIBLE CHECK (the SQL editor shows this last result). Expected:
--   new_supplier_starts_false false, waiver_tick_allowed false, anon_can_save false
select
  (select position('''fee_waived_over_min'', false' in pg_get_functiondef('public.stock_save_supplier(jsonb,jsonb,integer,text)'::regprocedure)) > 0)
    as new_supplier_starts_false,
  (select position('"fee_waived_over_min":"bool"' in pg_get_functiondef('public.stock_co__allowed(text)'::regprocedure)) > 0)
    as waiver_tick_allowed,
  has_function_privilege('anon', 'public.stock_save_supplier(jsonb,jsonb,integer,text)'::regprocedure, 'execute') as anon_can_save;

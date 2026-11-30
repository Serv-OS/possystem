-- 20261228a_OPS_supplier_delivery_time.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Adds one column, changes no row. Safe to run    #
-- #  twice, safe during service. Needs 20261222a (run 29 Nov).                #
-- ############################################################################
--
-- WHY (Mozz feedback, 30 Nov 2026): a supplier's delivery days and order by day and time are set on
-- its Order rules tab, but there was nowhere to say WHEN on the day it arrives ("Delivery time").
--   1. stock_co_suppliers.delivery_time: words such as "7:00 to 10:00" (40 letters at most).
--   2. stock_co__allowed('supplier') takes it as text, so the supplier's Details tab can save it.
--   3. stock_save_supplier writes it. The same update also never wrote fee_waived_over_min (the
--      "No delivery fee over the minimum" tick, 20261222a), so that tick did not save on an existing
--      supplier: it is written now too.
-- Each function is read as it is on this database now, the one piece is swapped, and it is made
-- again with every other line untouched. If a piece is not there exactly once, nothing changes.
-- UNDO: 20261228a_OPS_supplier_delivery_time_ROLLBACK.sql

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if position('"fee_waived_over_min":"bool"' in pg_get_functiondef('public.stock_co__allowed(text)'::regprocedure)) = 0 then
    raise exception 'Run 20261222a_OPS_stock_new_supplier_fee_waiver.sql first. Nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';

alter table public.stock_co_suppliers add column if not exists delivery_time text;
do $c$
begin
  if not exists (select 1 from pg_constraint where conname = 'stock_co_suppliers_delivery_time_len') then
    alter table public.stock_co_suppliers add constraint stock_co_suppliers_delivery_time_len
      check (delivery_time is null or char_length(delivery_time) <= 40);
  end if;
end
$c$;

do $patch$
declare
  v_allow_old constant text := '"fee_waived_over_min":"bool"}''::jsonb' || chr(10) || '    when ''supplier_site'' then';
  v_allow_new constant text := '"fee_waived_over_min":"bool","delivery_time":"text"}''::jsonb' || chr(10) || '    when ''supplier_site'' then';
  v_cols_old constant text := 'min_order_value, delivery_fee, row_version, updated_at)';
  v_cols_new constant text := 'min_order_value, delivery_fee, fee_waived_over_min, delivery_time, row_version, updated_at)';
  v_vals_old constant text := 'v_new.min_order_value, v_new.delivery_fee,' || chr(10) || '            v_new.row_version, v_new.updated_at)';
  v_vals_new constant text := 'v_new.min_order_value, v_new.delivery_fee, v_new.fee_waived_over_min, v_new.delivery_time,' || chr(10) || '            v_new.row_version, v_new.updated_at)';
  v_def text;
  n1 integer; n2 integer;
begin
  v_def := pg_get_functiondef('public.stock_co__allowed(text)'::regprocedure);
  if position(v_allow_new in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_allow_old, ''))) / length(v_allow_old);
    if n1 <> 1 then raise exception 'stock_co__allowed holds the supplier field list % times, 1 was expected. Nothing was changed.', n1; end if;
    execute replace(v_def, v_allow_old, v_allow_new);
  end if;

  v_def := pg_get_functiondef('public.stock_save_supplier(jsonb,jsonb,integer,text)'::regprocedure);
  if position(v_cols_new in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_cols_old, ''))) / length(v_cols_old);
    n2 := (length(v_def) - length(replace(v_def, v_vals_old, ''))) / length(v_vals_old);
    if n1 <> 1 or n2 <> 1 then raise exception 'stock_save_supplier holds the supplier update % and % times, 1 and 1 were expected. Nothing was changed.', n1, n2; end if;
    execute replace(replace(v_def, v_cols_old, v_cols_new), v_vals_old, v_vals_new);
  end if;
end
$patch$;

-- Check row. Expected: has_column true, allowed true, save_writes_it true, waiver_now_saved true
select
  exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'stock_co_suppliers' and column_name = 'delivery_time') as has_column,
  position('"delivery_time":"text"' in pg_get_functiondef('public.stock_co__allowed(text)'::regprocedure)) > 0 as allowed,
  position('v_new.delivery_time' in pg_get_functiondef('public.stock_save_supplier(jsonb,jsonb,integer,text)'::regprocedure)) > 0 as save_writes_it,
  position('v_new.fee_waived_over_min, v_new.delivery_time' in pg_get_functiondef('public.stock_save_supplier(jsonb,jsonb,integer,text)'::regprocedure)) > 0 as waiver_now_saved;

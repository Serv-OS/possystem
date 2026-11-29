-- 20261222a_OPS_stock_new_supplier_fee_waiver.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand (Claude cannot run DDL on production).           #
-- #  Needs the stock files 20261024a and 20261027a (both run on Ops already). #
-- #  No table is changed, no row is changed: safe any time, service too.     #
-- #  Safe to run twice.                                                       #
-- ############################################################################
--
-- WHY (customer feedback, 29 Nov 2026)
--   Saving a NEW supplier fails with:
--     null value in column "fee_waived_over_min" of relation "stock_co_suppliers" violates not-null constraint
--   20261027a added the column (boolean, not null, default false). public.stock_save_supplier makes a
--   new supplier from a blank row (jsonb_populate_record(null::stock_co_suppliers, ...)), so a column
--   it does not name is null, not its default. It names every other not null column (id, org_id,
--   accepts_price_changes, order_method, row_version, created_at, updated_at; name is required), but
--   not this one. So every new supplier fails since 20261027a.
--   The app cannot send the value: public.stock_co__allowed('supplier') does not list the field, so
--   the save refuses it ("The field ... cannot be changed here"). The same refusal also breaks the
--   "No delivery fee over the minimum" tick on a supplier's Details tab.
--
-- HOW
--   1. stock_save_supplier: a new supplier starts with fee_waived_over_min = false (the column default).
--   2. stock_co__allowed('supplier'): takes fee_waived_over_min as a yes or no, so the tick saves.
--   Each function is read as it is on this database right now, the one piece is swapped, and the
--   function is made again with every other line untouched. If a function does not hold the piece
--   exactly once, the file stops and nothing is changed.
--
-- ORDER FOR PETER
--   1. Run this file on Ops (SQL editor). Read the check row at the bottom (expected values above it).
--   2. Add a supplier in Stock, Suppliers. It saves.
--
-- UNDO: 20261222a_OPS_stock_new_supplier_fee_waiver_ROLLBACK.sql.
--
-- Bare statements, no begin or commit: the SQL editor runs the paste as one transaction, so any
-- error means nothing changed.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regprocedure('public.stock_save_supplier(jsonb,jsonb,integer,text)') is null
     or to_regprocedure('public.stock_co__allowed(text)') is null then
    raise exception 'Run 20261024a_OPS_stock_native_1.sql first. Nothing was changed.';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'stock_co_suppliers' and column_name = 'fee_waived_over_min') then
    raise exception 'Run 20261027a_OPS_stock_native_3.sql first. Nothing was changed.';
  end if;
end
$guard$;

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
  -- 1. a new supplier starts with no fee waiver
  v_def := pg_get_functiondef('public.stock_save_supplier(jsonb,jsonb,integer,text)'::regprocedure);
  if position(v_save_new in v_def) = 0 then
    v_n := (length(v_def) - length(replace(v_def, v_save_old, ''))) / length(v_save_old);
    if v_n <> 1 then
      raise exception 'stock_save_supplier holds the new supplier start % times, 1 was expected. Nothing was changed.', v_n;
    end if;
    execute replace(v_def, v_save_old, v_save_new);
  end if;

  -- 2. the save takes the waiver tick
  v_def := pg_get_functiondef('public.stock_co__allowed(text)'::regprocedure);
  if position(v_allow_new in v_def) = 0 then
    v_n := (length(v_def) - length(replace(v_def, v_allow_old, ''))) / length(v_allow_old);
    if v_n <> 1 then
      raise exception 'stock_co__allowed holds the supplier field list % times, 1 was expected. Nothing was changed.', v_n;
    end if;
    execute replace(v_def, v_allow_old, v_allow_new);
  end if;
end
$patch$;

-- VISIBLE CHECK (the SQL editor shows this last result). Expected:
--   new_supplier_starts_false true, waiver_tick_allowed true, anon_can_save false
select
  (select position('''fee_waived_over_min'', false' in pg_get_functiondef('public.stock_save_supplier(jsonb,jsonb,integer,text)'::regprocedure)) > 0)
    as new_supplier_starts_false,
  (select position('"fee_waived_over_min":"bool"' in pg_get_functiondef('public.stock_co__allowed(text)'::regprocedure)) > 0)
    as waiver_tick_allowed,
  has_function_privilege('anon', 'public.stock_save_supplier(jsonb,jsonb,integer,text)'::regprocedure, 'execute') as anon_can_save;

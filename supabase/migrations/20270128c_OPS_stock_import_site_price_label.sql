-- 20270128c_OPS_stock_import_site_price_label.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Changes one function, no table, no column, no  #
-- #  row. Safe to run twice, safe during service. Needs 20270128b.          #
-- ############################################################################
--
-- WHY: the check screen of a stock import shows each supplier price row as Same or Change. A price row
-- that names a site sets the price AT THAT SITE (stock_co__import_apply hands the site to
-- stock_co__price_apply, which writes the site's own price), and a one site company's import names its
-- site on every price row. But Same or Change was worked out against the COMPANY price. A site with its
-- own price (one from an invoice, say) could show Same when its price was about to change, or Change when
-- nothing would change at all, and the headline counted those rows wrong.
--
-- WHAT THIS FILE DOES
--   stock_co__import_check_row  for a supplier price row that names a site of the company, Same or Change
--                               is read against the price that site pays now: its own price, else the
--                               company price it follows (price_here is null). A row with no site, or a
--                               site that does not have this pack yet, is read against the company price,
--                               exactly as before. Agreed until and Allowed difference % (20270128b) are
--                               still read against the company pack, where the import writes them.
--   Nothing the import writes changes: only the label on the check screen and the count of changes.
-- The function is read as it is on this database now (with 20270128b in), one piece is swapped (two lines
-- become the same two lines with the site's price read between them), and it is made again with every
-- other line untouched (the way 20270128a and 20270128b changed it). If the piece is not there exactly
-- once, nothing changes. Its owner, SECURITY DEFINER, search_path and grants are kept (CREATE OR REPLACE
-- keeps them; it stays owner only). The lines 20270128b added are not touched, so either undo can run first.
-- UNDO: 20270128c_OPS_stock_import_site_price_label_ROLLBACK.sql. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if position('Allowed difference must be a number from 0 to 100.' in pg_get_functiondef('public.stock_co__import_check_row(uuid,text,jsonb)'::regprocedure)) = 0 then
    raise exception 'Run 20270128b_OPS_stock_import_agreed_terms.sql first. Nothing was changed.';
  end if;
end
$guard$;

do $patch$
declare
  v_lbl_old constant text := $q$    select * into v_x from stock_co_supplier_items si where si.id = v_id;
    return jsonb_build_object('target_id', v_id, 'action',
$q$;
  v_lbl_new constant text := $q$    select * into v_x from stock_co_supplier_items si where si.id = v_id;
    -- 20270128c: a row that names a site sets the price at that site (stock_co__import_apply hands the site to
    -- stock_co__price_apply), so Same or Change is read against the price that site pays now: its own price,
    -- else the company price it follows. The site is found as the apply finds it. A row with no site, or a
    -- site that does not have this pack yet, is read against the company price, as before.
    select l.id into v_loc from locations l
     where l.org_id = v_org and nullif(btrim(coalesce(p_data ->> 'site', '')), '') is not null and lower(l.name) = lower(btrim(p_data ->> 'site'))
     order by l.id limit 1;
    if v_loc is not null then
      v_x.pack_price := coalesce((select x.price_here from stock_co_supplier_item_sites x
                                   where x.supplier_item_id = v_id and x.location_id = v_loc), v_x.pack_price);
    end if;
    return jsonb_build_object('target_id', v_id, 'action',
$q$;
  v_def text;
  n1 integer;
begin
  perform set_config('lock_timeout', '3s', true);
  v_def := pg_get_functiondef('public.stock_co__import_check_row(uuid,text,jsonb)'::regprocedure);
  if position('-- 20270128c: a row that names a site sets the price at that site' in v_def) = 0 then
    n1 := (length(v_def) - length(replace(v_def, v_lbl_old, ''))) / length(v_lbl_old);
    if n1 <> 1 then
      raise exception 'stock_co__import_check_row holds the piece % times, 1 was expected. Nothing was changed.', n1;
    end if;
    execute replace(v_def, v_lbl_old, v_lbl_new);
  end if;
end
$patch$;

notify pgrst, 'reload schema';

-- Check row. Expected: label_reads_site_price true, agreed_terms_still_in true, still_owner_only true
select
  position('-- 20270128c: a row that names a site sets the price at that site' in pg_get_functiondef('public.stock_co__import_check_row(uuid,text,jsonb)'::regprocedure)) > 0 as label_reads_site_price,
  position('Allowed difference must be a number from 0 to 100.' in pg_get_functiondef('public.stock_co__import_check_row(uuid,text,jsonb)'::regprocedure)) > 0 as agreed_terms_still_in,
  not has_function_privilege('authenticated', 'public.stock_co__import_check_row(uuid,text,jsonb)', 'execute') as still_owner_only;

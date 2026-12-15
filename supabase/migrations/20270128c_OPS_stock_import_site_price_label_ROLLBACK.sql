-- ROLLBACK of 20270128c_OPS_stock_import_site_price_label.sql: stock_co__import_check_row back to before,
-- word for word (the piece swapped back). OPS DB ONLY. After this a supplier price row that names a site is
-- shown as Same or Change against the company price again; nothing an import wrote changes. The lines
-- 20270128b added are not touched, so this can run before or after the undo of 20270128b. Safe to run
-- twice. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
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
  if position('-- 20270128c: a row that names a site sets the price at that site' in v_def) > 0 then
    n1 := (length(v_def) - length(replace(v_def, v_lbl_new, ''))) / length(v_lbl_new);
    if n1 <> 1 then
      raise exception 'stock_co__import_check_row holds the piece % times, 1 was expected. Nothing was changed.', n1;
    end if;
    execute replace(v_def, v_lbl_new, v_lbl_old);
  end if;
end
$patch$;

notify pgrst, 'reload schema';

-- Check row. Expected: label_reads_site_price false, still_owner_only true
select
  position('-- 20270128c: a row that names a site sets the price at that site' in pg_get_functiondef('public.stock_co__import_check_row(uuid,text,jsonb)'::regprocedure)) > 0 as label_reads_site_price,
  not has_function_privilege('authenticated', 'public.stock_co__import_check_row(uuid,text,jsonb)', 'execute') as still_owner_only;

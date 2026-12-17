-- 20270203a_OPS_stock_tools_every_company_ROLLBACK.sql
-- OPS DB ONLY (tbetcegmszzotrwdtqhi). Undoes 20270203a: the five functions ask for 2 or more sites again.
-- Safe to run twice. ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

do $patch$
declare
  v_f text;
  v_def text;
  v_n integer;
begin
  foreach v_f in array array[
    'public.stock_co__notify_due_d3()',
    'public.stock_co__po_send_block(uuid)',
    'public.stock_co__weekly_stage()',
    'public.stock_needs_attention(uuid,uuid[])',
    'public.stock_post_invoice(uuid,jsonb,jsonb,jsonb,uuid)']
  loop
    if to_regprocedure(v_f) is null then
      raise exception 'The function % is not on this database. Nothing was changed.', v_f;
    end if;
    v_def := pg_get_functiondef(v_f::regprocedure);
    v_n := (length(v_def) - length(replace(v_def, 'public.stock_co__tools(', ''))) / length('public.stock_co__tools(');
    if v_n = 0 and position('public.stock_co__multi(' in v_def) > 0 then
      continue;  -- already done
    end if;
    if v_n <> 1 then
      raise exception 'The function % is not the one this file was written for (% places, 1 expected). Nothing was changed.', v_f, v_n;
    end if;
    execute replace(v_def, 'public.stock_co__tools(', 'public.stock_co__multi(');
  end loop;
end
$patch$;

do $vat$
declare
  v_def text := pg_get_functiondef('public.stock_post_invoice(uuid,jsonb,jsonb,jsonb,uuid)'::regprocedure);
begin
  if position('as tax_up' in v_def) = 0 then
    return;
  end if;
  v_def := replace(v_def, $q$sis.supplier_item_id, sis.price_here,
           -- 20270203a: 1.2 for a pack priced with 20% tax in it, else 1 (the invoice line is always without tax)
           case when sp.price_includes_tax then 1 + coalesce((select tr.rate from tax_rates tr where tr.id = coalesce(sp.purchase_tax_rate_id,
                  (select i.purchase_tax_rate_id from inventory_items i where i.id = sp.inventory_item_id))), 0) else 1 end as tax_up,
$q$, $q$sis.supplier_item_id, sis.price_here,
$q$);
  v_def := replace(v_def, $q$v_new := round(v_l.line_total / v_packs * v_l.tax_up, 4);$q$, $q$v_new := round(v_l.line_total / v_packs, 4);$q$);
  v_def := replace(v_def, $q$'charged', round(v_new / v_l.tax_up, 4), 'agreed', round(v_agreed / v_l.tax_up, 4), 'amount', round(v_packs * (v_new - v_agreed) / v_l.tax_up, 2)$q$, $q$'charged', v_new, 'agreed', v_agreed, 'amount', round(v_packs * (v_new - v_agreed), 2)$q$);
  execute v_def;
end
$vat$;

do $two$
declare
  v_def text;
begin
  v_def := pg_get_functiondef('public.stock_co__inbox_place_auto(uuid)'::regprocedure);
  if position($q$  -- 20270203a: a company with one open site has only one place it can go
  if v_how is null then
    select count(*), min(l.id::text)::uuid into v_n, v_loc
      from locations l where l.org_id = v.org_id and coalesce(l.status, 'active') = 'active';
    if v_n = 1 then
      v_how := 'only_site';
    end if;
  end if;
  if v_how is null then
    return null;
  end if;
  update stock_invoice_inbox i$q$ in v_def) > 0 then
    execute replace(v_def, $q$  -- 20270203a: a company with one open site has only one place it can go
  if v_how is null then
    select count(*), min(l.id::text)::uuid into v_n, v_loc
      from locations l where l.org_id = v.org_id and coalesce(l.status, 'active') = 'active';
    if v_n = 1 then
      v_how := 'only_site';
    end if;
  end if;
  if v_how is null then
    return null;
  end if;
  update stock_invoice_inbox i$q$, $q$  if v_how is null then
    return null;
  end if;
  update stock_invoice_inbox i$q$);
  end if;
  v_def := pg_get_functiondef('public.stock_co__po_submit_core(uuid,uuid,text,boolean)'::regprocedure);
  if position($q$  -- 20270203a: an order that waited and is now inside the limit needs nobody: its waiting mark goes, or the
  -- email would go out and the order could never be marked sent
  delete from stock_po_approvals a where a.po_id = p_po;
  return jsonb_build_object('ok', true, 'send', true, 'po_id', p_po, 'cleared', true);
$q$ in v_def) > 0 then
    execute replace(v_def, $q$  -- 20270203a: an order that waited and is now inside the limit needs nobody: its waiting mark goes, or the
  -- email would go out and the order could never be marked sent
  delete from stock_po_approvals a where a.po_id = p_po;
  return jsonb_build_object('ok', true, 'send', true, 'po_id', p_po, 'cleared', true);
$q$, $q$  return jsonb_build_object('ok', true, 'send', true, 'po_id', p_po);
$q$);
  end if;
end
$two$;
-- a file placed as the only site keeps its site; the word is the closest of the older three
update public.stock_invoice_inbox set placed_how = 'by_hand' where placed_how = 'only_site';
alter table public.stock_invoice_inbox drop constraint if exists stock_invoice_inbox_placed_how_check;
alter table public.stock_invoice_inbox add constraint stock_invoice_inbox_placed_how_check
  check (placed_how is null or placed_how in ('account_number', 'address', 'by_hand'));

drop function if exists public.stock_co__tools(uuid);

select to_regprocedure('public.stock_co__tools(uuid)') is null as one_site_tools_undone;

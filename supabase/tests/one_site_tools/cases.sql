-- cases.sql: a ONE SITE company can use every stock function (20270203a), run by run.sh on a copy of the
-- stock_native rig. Nothing here is a real company. The caller is a manager of the one site (not an owner).
create or replace function pg_temp.ok(n text, c boolean, d text default '') returns void language plpgsql as $$
begin raise notice '%', case when c then 'ok   ' else 'FAIL ' end || n || case when c or d = '' then '' else ' (' || d || ')' end; end $$;
create or replace function pg_temp.as_login(u text) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', u, 'aal', 'aal2', 'is_anonymous', false, 'aud', 'authenticated')::text, false) $$;
create or replace function pg_temp.tried(q text) returns jsonb language plpgsql as $$
declare j jsonb; begin execute q into j; return coalesce(j, '{}'::jsonb); exception when others then return jsonb_build_object('error', sqlerrm); end $$;

do $t$
declare
  solo uuid := 'b1000000-0000-4000-8000-000000000b51'; org uuid := '0b000000-0000-4000-8000-0000000000b5';
  mgr text := (select id::text from user_profiles where org_id = '0b000000-0000-4000-8000-0000000000b5' and role = 'manager' limit 1);
  boss text := (select id::text from user_profiles where org_id = '0b000000-0000-4000-8000-0000000000b5' and role = 'owner' limit 1);
  sup uuid := '60000000-0000-4000-8000-000000000c01'; water uuid := '40000000-0000-4000-8000-000000000c01'; pack uuid := '61000000-0000-4000-8000-000000000c01';
  co_item uuid; co_sup uuid; co_pack uuid; j jsonb; k jsonb; v integer; po uuid; t text; n integer;
begin
  select company_ref into co_item from inventory_items where id = water;
  select company_ref into co_sup from suppliers where id = sup;
  select supplier_item_id into co_pack from stock_co_supplier_item_sites where site_supplier_product_id = pack;
  perform pg_temp.as_login(mgr);

  -- A. who and what
  j := pg_temp.tried(format('select public.stock_site_scope(%L)', solo));
  perform pg_temp.ok('A1 the company is read, one site', j ->> 'org_id' = org::text and (j ->> 'multi')::boolean is false and jsonb_array_length(j -> 'sites') = 1, j::text);
  perform pg_temp.ok('A2 the tools are on for it', public.stock_co__tools(org) and not public.stock_co__multi(org));
  perform pg_temp.ok('A3 never for no company', not public.stock_co__tools(null));

  -- B. the company screens read for one site
  perform pg_temp.ok('B1 the item list', jsonb_array_length(coalesce(pg_temp.tried(format('select public.stock_items_page(%L, array[%L]::uuid[])', org, solo)) -> 'rows', '[]')) = 1);
  j := pg_temp.tried(format('select public.stock_item_detail(%L)', co_item));
  perform pg_temp.ok('B2 the item page', j -> 'item' ->> 'id' = co_item::text, j::text);

  -- C. a manager can do every job on an item
  v := (j -> 'item' ->> 'row_version')::int;
  k := pg_temp.tried(format('select public.stock_save_item(%L, null, %s, %L)', jsonb_build_object('id', co_item, 'returns_to_shelf', true, 'key_item', true, 'exclude_from_gp', true, 'barcode', '5000000000012'), v, 'inventory'));
  perform pg_temp.ok('C1 back on the shelf, key item, left out of GP and the barcode save', not k ? 'error', k::text);
  perform pg_temp.ok('C2 the site item follows: a refund puts it back on the shelf', (select returns_to_shelf from inventory_items where id = water));
  k := pg_temp.tried(format('select public.stock_pause_items(array[%L]::uuid[], array[%L]::uuid[], current_date, current_date + 3, true, %L)', co_item, solo, 'inventory'));
  perform pg_temp.ok('C3 pause', not k ? 'error', k::text);
  k := pg_temp.tried(format('select public.stock_pause_items(array[%L]::uuid[], array[%L]::uuid[], null, null, false, %L)', co_item, solo, 'inventory'));
  perform pg_temp.ok('C4 unpause', not k ? 'error', k::text);
  k := pg_temp.tried(format('select public.stock_save_category(%L, null, %L)', jsonb_build_object('org_id', org, 'name', 'Test category', 'accounting_code', '5001'), 'inventory'));
  perform pg_temp.ok('C5 a category with its accounting code', not k ? 'error', k::text);
  k := pg_temp.tried(format('select public.stock_save_item(%L, %L, null, %L)', jsonb_build_object('location_id', solo, 'name', 'Test new item', 'base_unit', 'each'), jsonb_build_array(jsonb_build_object('location_id', solo)), 'inventory'));
  perform pg_temp.ok('C6 a new item lands on the shelf of the one site, never local', not k ? 'error' and exists (select 1 from inventory_items i join stock_co_items c on c.id = i.company_ref where i.location_id = solo and i.name = 'Test new item' and c.local_location_id is null), k::text);

  -- D. the supplier: order rules, approval limit, standing order, agreed prices
  k := pg_temp.tried(format('select public.stock_save_supplier_site(%L, %L, %L, %s, %L)', co_sup, solo, jsonb_build_object('approval_limit', 20, 'email', 'orders@example.test'), (select row_version from suppliers where id = sup), 'purchasing'));
  perform pg_temp.ok('D1 the approval limit and the order email', not k ? 'error', k::text);
  k := pg_temp.tried(format('select public.stock_save_order_rules(%L, %L, %L, %s, %L)', co_sup, solo, '[{"delivery_dow":2,"order_by_dow":1,"order_by_time":"16:00"},{"delivery_dow":5,"order_by_dow":4,"order_by_time":"16:00"}]', (select row_version from suppliers where id = sup), 'purchasing'));
  perform pg_temp.ok('D2 a different order by time for each delivery day', not k ? 'error' and (select count(*) from stock_order_rules where supplier_id = sup) = 2, k::text);
  k := pg_temp.tried(format('select public.stock_save_standing_order(%L, null, %L)', jsonb_build_object('location_id', solo, 'supplier_id', sup, 'name', 'Test weekly', 'delivery_dows', jsonb_build_array(2), 'active', true,
         'lines', jsonb_build_array(jsonb_build_object('inventory_item_id', water, 'supplier_product_id', pack, 'qty_packs', 2))), 'purchasing'));
  perform pg_temp.ok('D3 a standing order', not k ? 'error', k::text);

  -- E. an order over the limit waits for approval; under it does not
  insert into purchase_orders (id, location_id, supplier_id, status, reference) values (gen_random_uuid(), solo, sup, 'DRAFT', 'T-OVER') returning id into po;
  insert into po_lines (location_id, po_id, inventory_item_id, supplier_product_id, description, qty_packs, unit_price) values (solo, po, water, pack, 'Bottled Water', 5, 9.60);
  perform pg_temp.ok('E1 48.00 over a limit of 20: it cannot just be sent', public.stock_co__po_send_block(po) like '%approval limit%', coalesce(public.stock_co__po_send_block(po), 'null'));
  k := pg_temp.tried(format('select public.stock_po_submit(%L, %L)', po, 'purchasing'));
  perform pg_temp.ok('E2 submitted, it waits', (k ->> 'needs_approval')::boolean, k::text);
  j := pg_temp.tried(format('select public.stock_needs_attention(%L, array[%L]::uuid[])', org, solo));
  perform pg_temp.ok('E3 the alert says an order waits', exists (select 1 from jsonb_array_elements(j -> 'alerts') a where a ->> 'kind' = 'approvals_waiting'), j::text);
  perform pg_temp.ok('E4 the person who raised it cannot approve it', pg_temp.tried(format('select public.stock_po_decide(%L, %L, null, %L)', po, 'approve', 'purchasing')) ->> 'error' like 'You raised this order%');
  perform pg_temp.as_login(boss);
  k := pg_temp.tried(format('select public.stock_po_decide(%L, %L, null, %L)', po, 'approve', 'purchasing'));
  perform pg_temp.ok('E5 the owner approves it', k ->> 'status' = 'approved', k::text);
  perform pg_temp.as_login(mgr);
  k := pg_temp.tried(format('select public.stock_save_supplier_site(%L, %L, %L, %s, %L)', co_sup, solo, jsonb_build_object('approval_limit', null), (select row_version from suppliers where id = sup), 'purchasing'));
  insert into purchase_orders (id, location_id, supplier_id, status, reference) values (gen_random_uuid(), solo, sup, 'DRAFT', 'T-FREE') returning id into po;
  insert into po_lines (location_id, po_id, inventory_item_id, supplier_product_id, description, qty_packs, unit_price) values (solo, po, water, pack, 'Bottled Water', 5, 9.60);
  perform pg_temp.ok('E6 with no limit an order goes as it always did', public.stock_co__po_send_block(po) is null and not coalesce((pg_temp.tried(format('select public.stock_po_submit(%L, %L)', po, 'purchasing')) ->> 'needs_approval')::boolean, false));

  -- E7. an order that waited, then came inside the limit: it goes, and it can be marked sent
  k := pg_temp.tried(format('select public.stock_save_supplier_site(%L, %L, %L, %s, %L)', co_sup, solo, jsonb_build_object('approval_limit', 20), (select row_version from suppliers where id = sup), 'purchasing'));
  insert into purchase_orders (id, location_id, supplier_id, status, reference) values (gen_random_uuid(), solo, sup, 'DRAFT', 'T-LESS') returning id into po;
  insert into po_lines (location_id, po_id, inventory_item_id, supplier_product_id, description, qty_packs, unit_price) values (solo, po, water, pack, 'Bottled Water', 5, 9.60);
  k := pg_temp.tried(format('select public.stock_po_submit(%L, %L)', po, 'purchasing'));
  update po_lines set qty_packs = 1 where po_id = po;
  j := pg_temp.tried(format('select public.stock_po_submit(%L, %L)', po, 'purchasing'));
  perform pg_temp.ok('E7 waited at 48.00, now 9.60: it goes and can be marked sent', (k ->> 'needs_approval')::boolean and (j ->> 'send')::boolean
    and pg_temp.tried(format('with u as (update purchase_orders set status = %L where id = %L returning 1) select to_jsonb(count(*)) from u', 'SENT', po)) = '1', j::text);
  insert into stock_invoice_inbox (org_id, source, status, file_path) values (org, 'upload', 'waiting', 'test/a.pdf') returning id into po;
  t := public.stock_co__inbox_place_auto(po);
  perform pg_temp.ok('E8 an invoice sent in goes to the only site', t = 'only_site' and (select location_id = solo and status = 'placed' from stock_invoice_inbox where id = po));
  select id into po from locations where org_id = 'a59a6d97-ffaa-470e-8bb7-04cba789f335' limit 1;
  insert into stock_invoice_inbox (org_id, source, status, file_path) values ('a59a6d97-ffaa-470e-8bb7-04cba789f335', 'upload', 'waiting', 'test/b.pdf') returning id into po;
  perform pg_temp.ok('E9 with 2 sites it still waits to be told', public.stock_co__inbox_place_auto(po) is null);

  -- F. agreed prices: an invoice over the agreed price asks for the money back, and the price stays
  select row_version into v from stock_co_suppliers where id = co_sup;
  k := pg_temp.tried(format('select public.stock_save_supplier(%L, null, %s, %L)', jsonb_build_object('id', co_sup, 'location_id', solo, 'accepts_price_changes', false), v, 'purchasing'));
  perform pg_temp.ok('F1 agreed prices on the supplier', not k ? 'error' and not (select accepts_price_changes from stock_co_suppliers where id = co_sup), k::text);
  k := pg_temp.tried(format('select public.stock_post_invoice(%L, %L, %L, %L)', solo, jsonb_build_object('client_id', gen_random_uuid(), 'supplier_id', sup, 'invoice_number', 'T-1', 'invoice_date', current_date, 'total', 24),
         jsonb_build_array(jsonb_build_object('description', 'Water', 'qty', 2, 'unit_price', 12, 'line_total', 24, 'supplier_product_id', pack, 'matched_item_id', water)),
         jsonb_build_array(jsonb_build_object('item_id', water, 'qty_base', 48, 'unit_cost', 0.5, 'line_index', 0))));
  perform pg_temp.ok('F2 12.00 against 9.60 agreed, 2 packs: a credit request for 4.80', (select count(*) = 1 and sum(amount) = 4.80 from stock_credit_requests where location_id = solo),
    k::text || ' / ' || coalesce((select string_agg(reason || ':' || amount, ',') from stock_credit_requests where location_id = solo), 'none'));
  perform pg_temp.ok('F3 and the agreed price stays', (select pack_price from supplier_products where id = pack) = 9.60);

  -- F4. a pack priced with 20% VAT in it: the invoice line (without VAT) is the same price, so nothing moves
  perform set_config('servos.stock_co_write', txid_current()::text, true);
  update stock_co_suppliers set accepts_price_changes = true where id = co_sup;
  update inventory_items set purchase_tax_rate_id = (select id from tax_rates where location_id = solo and rate = 0.2 limit 1) where id = water;
  update stock_co_supplier_items set price_includes_tax = true, purchase_vat_rate = 0.2, pack_price = 12 where id = co_pack;
  update supplier_products set price_includes_tax = true, pack_price = 12 where id = pack;
  update stock_co_supplier_item_sites set price_here = 12 where site_supplier_product_id = pack;
  k := pg_temp.tried(format('select public.stock_post_invoice(%L, %L, %L, %L)', solo, jsonb_build_object('client_id', gen_random_uuid(), 'supplier_id', sup, 'invoice_number', 'T-2', 'invoice_date', current_date, 'total', 24),
         jsonb_build_array(jsonb_build_object('description', 'Water', 'qty', 2, 'unit_price', 10, 'line_total', 20, 'supplier_product_id', pack, 'matched_item_id', water)),
         jsonb_build_array(jsonb_build_object('item_id', water, 'qty_base', 48, 'unit_cost', 0.41667, 'line_index', 0))));
  perform pg_temp.ok('F4 12.00 with VAT, invoiced at 10.00 without: the price stays 12.00', (select pack_price from supplier_products where id = pack) = 12 and k #>> '{price_rule,0,rule}' = 'none', k::text);
  k := pg_temp.tried(format('select public.stock_post_invoice(%L, %L, %L, %L)', solo, jsonb_build_object('client_id', gen_random_uuid(), 'supplier_id', sup, 'invoice_number', 'T-3', 'invoice_date', current_date, 'total', 26.4),
         jsonb_build_array(jsonb_build_object('description', 'Water', 'qty', 2, 'unit_price', 11, 'line_total', 22, 'supplier_product_id', pack, 'matched_item_id', water)),
         jsonb_build_array(jsonb_build_object('item_id', water, 'qty_base', 48, 'unit_cost', 0.45833, 'line_index', 0))));
  perform pg_temp.ok('F5 invoiced at 11.00 without: the price becomes 13.20 with VAT, and one is worth 0.4583', (select pack_price from supplier_products where id = pack) = 13.2
    and round((select current_cost from inventory_items where id = water), 4) = 0.4583, k::text || ' / ' || (select current_cost::text from inventory_items where id = water));

  -- G. counts: a plan, the second approval, locking a period
  k := pg_temp.tried(format('select public.stock_save_count_plan(%L)', jsonb_build_object('org_id', org, 'name', 'Test weekly count', 'count_type', 'FULL', 'every', 'week', 'dows', jsonb_build_array(1), 'due_by', '10:00', 'sites', jsonb_build_array(solo), 'active', true)));
  perform pg_temp.ok('G1 a count plan', not k ? 'error', k::text);
  select row_version into v from stock_co_settings where org_id = org;
  k := pg_temp.tried(format('select public.stock_save_settings(%L, %L, %s)', org, '{"count_second_approval_over":50,"send_unapproved_at_cutoff":true,"invoice_tolerance_amount":5}', coalesce(v::text, 'null')));
  perform pg_temp.ok('G2 the second approval limit and the order by time rule save', not k ? 'error', k::text);

  -- H. a company with 2 or more sites gets the same answer as before
  perform pg_temp.ok('H1 every company with 2 sites has the tools too', (select bool_and(public.stock_co__tools(x.org_id)) from (select distinct l.org_id from locations l where public.stock_co__multi(l.org_id)) x));
end $t$;

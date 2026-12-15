-- supabase/tests/forecast_modifiers/fixtures.sql: made up sites, recipes, option rules and finished orders.
-- Loaded after the real function bodies and before the migration (the migration's fill counts them).
-- Every date is counted back from the rig's own today (the venue clock: Europe/London, day from 06:00).
--   L1  the worked example (Margherita and Extra mozzarella on Fridays), removed add ons, instructions,
--       an add on no longer on the menu, and the option rules (Vegan cheese replaces the mozzarella,
--       No cheese removes it, both on one line) on a Wednesday
--   L2  one Thursday of mixed orders over five order types, for the exact replay against the sale
--   L3  no add ons at all: the forecast must answer exactly as before
--   L8  a young site with a starting mix and 7 days of its own sales, all takeaway
--   L9  checks with no order type (none at all, and a blank one) beside dine in and takeaway ones, with a
--       Salad whose plate only dine in takes and a Side salad add on that takes a plate the same way
set check_function_bodies = off;

create function rig.id(p_a text, p_b text) returns uuid language sql immutable as $$ select md5(p_a || '|' || p_b)::uuid $$;
create function rig.org() returns uuid language sql immutable as $$ select '0f000000-0000-4000-8000-000000000001'::uuid $$;

-- a site recipe (and its company twin's id in company_ref): p_lines = [[component, qty, unit, order types csv], ...]
create function rig.recipe(p_loc uuid, p_name text, p_type text, p_out text, p_yield numeric, p_yunit text, p_lines text[]) returns uuid
language plpgsql as $$
declare
  v_id uuid := rig.id(p_loc::text, p_name);
  i integer;
begin
  insert into public.recipes (id, location_id, name, company_ref, output_item_id, recipe_type, yield_qty, yield_unit)
  values (v_id, p_loc, p_name, rig.id(rig.org()::text, p_name), case when p_out is not null then rig.id(p_loc::text, p_out) end, p_type, p_yield, p_yunit);
  for i in 1 .. coalesce(array_length(p_lines, 1), 0) loop
    insert into public.recipe_lines (recipe_id, location_id, component_item_id, qty, unit, order_types, sort_order)
    values (v_id, p_loc, rig.id(p_loc::text, p_lines[i][1]), p_lines[i][2]::numeric, p_lines[i][3],
            case when p_lines[i][4] = '' then null else to_jsonb(string_to_array(p_lines[i][4], ',')) end, i);
  end loop;
  return v_id;
end $$;

create function rig.dish(p_loc uuid, p_mid text, p_name text, p_recipe text, p_on_menu boolean default true) returns void language plpgsql as $$
begin
  if p_on_menu then insert into public.menu_items (id, location_id, name) values (p_mid, p_loc::text, p_name); end if;
  if p_recipe is not null then
    insert into public.menu_item_recipes (location_id, menu_item_id, recipe_id) values (p_loc, p_mid, rig.id(p_loc::text, p_recipe));
  end if;
end $$;

create function rig.build_site(p_loc uuid, p_name text) returns void language plpgsql as $$
declare
  o text := rig.org()::text;
  it record;
begin
  insert into public.locations (id, org_id, name, timezone) values (p_loc, rig.org(), p_name, 'Europe/London');
  insert into public.venue_clock values (p_loc, 'Europe/London', '06:00');
  for it in select * from (values ('Dough ball', 'each', 'batches'), ('Flour', 'oz', 'bought'), ('Shred mozzarella', 'oz', 'bought'),
      ('Vegan cheese', 'oz', 'bought'), ('Tomato sauce', 'floz', 'to_order'), ('Tomatoes', 'oz', 'bought'), ('Garlic sauce', 'floz', 'batches'),
      ('Garlic', 'oz', 'bought'), ('Dip pot', 'each', 'bought'), ('Takeaway lid', 'each', 'bought'), ('Fries', 'oz', 'bought'),
      ('Drive thru bag', 'each', 'bought'), ('Sticker', 'each', 'bought')) v(name, unit, mode) loop
    insert into public.inventory_items (id, location_id, name, base_unit, category, on_hand, company_ref)
    values (rig.id(p_loc::text, it.name), p_loc, it.name, it.unit, 'Food', 0, rig.id(o, it.name));
    insert into public.stock_co_item_sites (item_id, site_item_id, location_id, supply_mode) values (rig.id(o, it.name), rig.id(p_loc::text, it.name), p_loc, it.mode);
  end loop;
  -- made here: dough balls (batches of 1, 5 oz flour each), tomato sauce made to order (1.5 oz tomatoes a fl oz),
  -- garlic sauce in batches of 100 fl oz (40 oz garlic)
  perform rig.recipe(p_loc, 'R dough', 'BATCH', 'Dough ball', 1, 'each', array[['Flour', '5', 'oz', '']]);
  perform rig.recipe(p_loc, 'R tomato sauce', 'PREP', 'Tomato sauce', 1, 'floz', array[['Tomatoes', '1.5', 'oz', '']]);
  perform rig.recipe(p_loc, 'R garlic sauce', 'BATCH', 'Garlic sauce', 100, 'floz', array[['Garlic', '40', 'oz', '']]);
  insert into public.stock_co_recipes (id, name, kind, output_item_id, yield_qty, yield_unit) values
    (rig.id(o, 'R garlic sauce'), 'Garlic sauce', 'batch', rig.id(o, 'Garlic sauce'), 100, 'floz')
  on conflict (id) do nothing;
  insert into public.stock_co_recipe_sites (recipe_id, site_recipe_id, location_id) values (rig.id(o, 'R garlic sauce'), rig.id(p_loc::text, 'R garlic sauce'), p_loc);
  -- the dishes and the add ons (an add on is a menu item: the option's itemId)
  perform rig.recipe(p_loc, 'R marg', 'DISH', null, 1, 'each', array[['Dough ball', '1', 'each', ''], ['Shred mozzarella', '4', 'oz', ''], ['Tomato sauce', '3', 'floz', '']]);
  perform rig.recipe(p_loc, 'R xmozz', 'DISH', null, 1, 'each', array[['Shred mozzarella', '2', 'oz', '']]);
  perform rig.recipe(p_loc, 'R vegan', 'DISH', null, 1, 'each', array[['Vegan cheese', '5', 'oz', ''], ['Sticker', '1', 'each', '']]);
  perform rig.recipe(p_loc, 'R dip', 'DISH', null, 1, 'each', array[['Garlic sauce', '2', 'floz', ''], ['Dip pot', '1', 'each', ''], ['Takeaway lid', '1', 'each', 'takeaway']]);
  perform rig.recipe(p_loc, 'R fries', 'DISH', null, 1, 'each', array[['Fries', '6', 'oz', ''], ['Drive thru bag', '1', 'each', 'drive-thru'], ['Takeaway lid', '1', 'each', 'takeaway']]);
  perform rig.recipe(p_loc, 'R old topping', 'DISH', null, 1, 'each', array[['Shred mozzarella', '1', 'oz', '']]);
  perform rig.dish(p_loc, 'm-marg', 'Margherita', 'R marg');
  perform rig.dish(p_loc, 'm-xmozz', 'Extra mozzarella', 'R xmozz');
  perform rig.dish(p_loc, 'm-vegan', 'Vegan cheese', 'R vegan');
  perform rig.dish(p_loc, 'm-dip', 'Garlic dip', 'R dip');
  perform rig.dish(p_loc, 'm-fries', 'Fries', 'R fries');
  perform rig.dish(p_loc, 'm-cola', 'Cola', null);
  perform rig.dish(p_loc, 'm-napkins', 'Extra napkins', null);
  perform rig.dish(p_loc, 'm-oldtop', 'Old topping', 'R old topping', false);   -- taken off the menu, its recipe link kept
  -- the option rules of the company Margherita, matched here on the site's own modifier ids
  insert into public.stock_co_option_rule_sites (rule_id, location_id, site_modifier_id) values
    (rig.id(o, 'rule replace'), p_loc, 'm-vegan'), (rig.id(o, 'rule remove'), p_loc, 'opt-nocheese');
end $$;

insert into public.stock_units (code, dimension, to_canonical) values ('oz', 'mass', 28.349523125), ('lb', 'mass', 453.59237), ('g', 'mass', 1),
  ('floz', 'volume', 29.5735295625), ('l', 'volume', 1000), ('each', 'count', 1);
insert into public.stock_co_option_rules (id, recipe_id, kind, option_company_item_id, replaces_item_id, removes_item_id) values
  (rig.id(rig.org()::text, 'rule replace'), rig.id(rig.org()::text, 'R marg'), 'replace', rig.id(rig.org()::text, 'Vegan cheese'), rig.id(rig.org()::text, 'Shred mozzarella'), null),
  (rig.id(rig.org()::text, 'rule remove'), rig.id(rig.org()::text, 'R marg'), 'remove', null, null, rig.id(rig.org()::text, 'Shred mozzarella'));

-- an order line and the add ons, as the POS sends them
create function rig.line(p_mid text, p_qty numeric, p_price numeric, p_mods jsonb default '[]', p_voided boolean default false) returns jsonb
language sql volatile as $$
  select jsonb_build_object('uid', md5(random()::text), 'id', p_mid, 'itemId', p_mid, 'qty', p_qty, 'price', p_price, 'mods', p_mods)
         || case when p_voided then '{"voided": true}'::jsonb else '{}'::jsonb end;
$$;
create function rig.m(p_kind text, p_qty numeric default null) returns jsonb language sql immutable as $$
  select case p_kind
    when 'xm'       then '{"id": "opt-xm", "name": "Extra mozzarella", "price": 1.5, "itemId": "m-xmozz"}'::jsonb
    when 'xm_gone'  then '{"id": "opt-xm", "name": "Extra mozzarella", "price": 1.5, "itemId": "m-xmozz", "removed": true}'::jsonb
    when 'vegan'    then '{"id": "opt-vegan", "name": "Vegan cheese", "price": 1, "itemId": "m-vegan"}'::jsonb
    when 'nocheese' then '{"id": "opt-nocheese", "name": "No cheese", "price": 0}'::jsonb
    when 'dip'      then '{"id": "opt-dip", "name": "Garlic dip", "price": 2, "itemId": "m-dip"}'::jsonb
    when 'napkins'  then '{"id": "opt-nap", "name": "Extra napkins", "price": 0, "itemId": "m-napkins"}'::jsonb
    when 'oldtop'   then '{"id": "opt-old", "name": "Old topping", "price": 1, "itemId": "m-oldtop"}'::jsonb
    when 'note'     then '{"groupLabel": "Cook", "label": "Well done", "price": 0, "_instruction": true}'::jsonb
    when 'note_item' then '{"label": "Mozzarella on the side", "price": 0, "_instruction": true, "itemId": "m-xmozz"}'::jsonb
    when 'side'     then '{"id": "opt-side", "name": "Side salad", "price": 3, "itemId": "m-sidesalad"}'::jsonb
  end || case when p_qty is not null then jsonb_build_object('qty', p_qty) else '{}'::jsonb end;
$$;
create function rig.chk(p_loc uuid, p_id text, p_day date, p_ot text, p_items jsonb, p_hour integer default 12, p_voided boolean default false) returns void
language sql as $$
  insert into public.closed_checks (id, location_id, closed_at, items, order_type, voided, status)
  values (p_id, p_loc::text, (p_day + make_time(p_hour, 0, 0)) at time zone 'Europe/London', p_items, p_ot, p_voided, case when p_voided then 'voided' else 'closed' end);
$$;

\set L1 '''a1000000-0000-4000-8000-000000000001'''
\set L2 '''a2000000-0000-4000-8000-000000000002'''
\set L3 '''a3000000-0000-4000-8000-000000000003'''
\set L8 '''a8000000-0000-4000-8000-000000000008'''
\set L9 '''a9000000-0000-4000-8000-000000000009'''
select rig.build_site(:L1, 'Worked example'), rig.build_site(:L2, 'Exact replay'), rig.build_site(:L3, 'No add ons'),
       rig.build_site(:L8, 'Young, takeaway only'), rig.build_site(:L9, 'No order type');

-- L1: last Friday 60 Margheritas (18 with Extra mozzarella; 10 with it removed; 5 with an instruction; 3
-- with an instruction that names the item; 5 with an add on taken off the menu); the Friday before 40 (12
-- with Extra mozzarella). 100 on Fridays, 30 with Extra mozzarella. A voided check, a demo check and a voided
-- line each carry Extra mozzarella too and count nothing.
do $l1$
declare
  l uuid := 'a1000000-0000-4000-8000-000000000001';
  t date := public.stock_co__today('a1000000-0000-4000-8000-000000000001');
  f1 date := rig.last_dow(t, 5);
  i integer;
begin
  for i in 1 .. 60 loop
    perform rig.chk(l, 'l1-f1-' || i, f1, 'dine-in', jsonb_build_array(rig.line('m-marg', 1, 10,
      case when i <= 18 then jsonb_build_array(rig.m('xm')) when i <= 28 then jsonb_build_array(rig.m('xm_gone'))
           when i <= 33 then jsonb_build_array(rig.m('note')) when i <= 36 then jsonb_build_array(rig.m('note_item'))
           when i <= 41 then jsonb_build_array(rig.m('oldtop')) else '[]'::jsonb end)));
  end loop;
  for i in 1 .. 40 loop
    perform rig.chk(l, 'l1-f2-' || i, f1 - 7, 'dine-in', jsonb_build_array(rig.line('m-marg', 1, 10, case when i <= 12 then jsonb_build_array(rig.m('xm')) else '[]'::jsonb end)));
  end loop;
  perform rig.chk(l, 'l1-void', f1, 'dine-in', jsonb_build_array(rig.line('m-marg', 1, 10, jsonb_build_array(rig.m('xm')))), 13, true);
  perform rig.chk(l, 'demo-l1', f1, 'dine-in', jsonb_build_array(rig.line('m-marg', 1, 10, jsonb_build_array(rig.m('xm')))));
  perform rig.chk(l, 'l1-vline', f1, 'dine-in', jsonb_build_array(rig.line('m-marg', 1, 10, jsonb_build_array(rig.m('xm')), true)));
  -- last Monday: 50 Margheritas, no add ons
  for i in 1 .. 50 loop
    perform rig.chk(l, 'l1-m1-' || i, rig.last_dow(t, 1), 'dine-in', jsonb_build_array(rig.line('m-marg', 1, 10)));
  end loop;
  -- last Wednesday: 40 Margheritas: 10 Vegan cheese (replaces the mozzarella), 5 No cheese (removes it), 5 both (remove wins), 20 plain
  for i in 1 .. 40 loop
    perform rig.chk(l, 'l1-w1-' || i, rig.last_dow(t, 3), 'dine-in', jsonb_build_array(rig.line('m-marg', 1, 10,
      case when i <= 10 then jsonb_build_array(rig.m('vegan')) when i <= 15 then jsonb_build_array(rig.m('nocheese'))
           when i <= 20 then jsonb_build_array(rig.m('nocheese'), rig.m('vegan')) else '[]'::jsonb end)));
  end loop;
end
$l1$;

-- L2: last Thursday, 150 orders over five order types ('Eat In' is dine in), lines of 1 to 2, every kind of add on:
-- plain (qty 1 and 2), removed, instructions, the replace rule, the remove rule, both on one line, a rule with a
-- plain add on beside it, the rule's option on an item it has no rule for, an add on with no recipe, a dip whose lid is takeaway only, fries whose bag is drive
-- thru only, tomato sauce made to order, dough balls and garlic sauce made in batches, a voided line.
do $l2$
declare
  l uuid := 'a2000000-0000-4000-8000-000000000002';
  d date := rig.last_dow(public.stock_co__today('a2000000-0000-4000-8000-000000000002'), 4);
  i integer;
  v_items jsonb;
  v_ot text;
begin
  for i in 1 .. 150 loop
    v_ot := (array['dine-in', 'takeaway', 'drive-thru', 'delivery', 'Eat In'])[1 + i % 5];
    v_items := jsonb_build_array(rig.line('m-marg', 1 + (i % 4 = 0)::integer, 10,
      case i % 9 when 0 then jsonb_build_array(rig.m('xm')) when 1 then jsonb_build_array(rig.m('xm', 2))
                 when 2 then jsonb_build_array(rig.m('vegan')) when 3 then jsonb_build_array(rig.m('nocheese'))
                 when 4 then jsonb_build_array(rig.m('vegan'), rig.m('nocheese')) when 5 then jsonb_build_array(rig.m('xm'), rig.m('vegan'))
                 when 6 then jsonb_build_array(rig.m('xm_gone'), rig.m('note')) when 7 then jsonb_build_array(rig.m('note_item'), rig.m('napkins'))
                 else '[]'::jsonb end));
    if i % 3 <> 0 then
      -- Vegan cheese on fries meets no rule of the fries: there it is a unit of its own (its 5 oz and a sticker)
      v_items := v_items || jsonb_build_array(rig.line('m-fries', 1 + (i % 4 = 0)::integer, 4,
        case i % 5 when 0 then jsonb_build_array(rig.m('dip')) when 1 then jsonb_build_array(rig.m('dip', 2))
                   when 2 then jsonb_build_array(rig.m('dip'), rig.m('napkins')) when 3 then jsonb_build_array(rig.m('vegan')) else '[]'::jsonb end));
    end if;
    if i % 7 = 0 then v_items := v_items || jsonb_build_array(rig.line('m-dip', 1, 2, '[]', i % 14 = 0)); end if;
    if i % 10 = 3 then v_items := v_items || jsonb_build_array(rig.line('m-cola', 2, 2)); end if;
    perform rig.chk(l, 'l2-' || i, d, v_ot, v_items, 12 + i % 8);
  end loop;
end
$l2$;

-- L3: three days of Margheritas, fries, dips and cola with no add on at all
do $l3$
declare
  l uuid := 'a3000000-0000-4000-8000-000000000003';
  t date := public.stock_co__today('a3000000-0000-4000-8000-000000000003');
  i integer;
  k integer;
begin
  for k in 1 .. 3 loop
    for i in 1 .. 30 + 10 * k loop
      perform rig.chk(l, 'l3-' || k || '-' || i, t - k, (array['dine-in', 'takeaway', 'drive-thru'])[1 + i % 3],
        jsonb_build_array(rig.line('m-marg', 1 + (i % 5 = 0)::integer, 10), rig.line('m-fries', 1, 4))
        || case when i % 3 = 0 then jsonb_build_array(rig.line('m-dip', 1, 2), rig.line('m-cola', 1, 2)) else '[]'::jsonb end);
    end loop;
  end loop;
end
$l3$;

-- L8: the last 7 days, 20 takeaway Margheritas a day (200 of net): 10 with Extra mozzarella, 4 with a Garlic
-- dip, 2 with Vegan cheese (the replace rule), 4 plain. No dine in sale at all. Its starting mix: 100
-- Margheritas per 1,000 of net (it says nothing of order types). 7 days of its own = own weight 0.25.
do $l8$
declare
  l uuid := 'a8000000-0000-4000-8000-000000000008';
  t date := public.stock_co__today('a8000000-0000-4000-8000-000000000008');
  k integer;
  i integer;
begin
  for k in 1 .. 7 loop
    for i in 1 .. 20 loop
      perform rig.chk(l, 'l8-' || k || '-' || i, t - k, 'takeaway', jsonb_build_array(rig.line('m-marg', 1, 10,
        case when i <= 10 then jsonb_build_array(rig.m('xm')) when i <= 14 then jsonb_build_array(rig.m('dip'))
             when i <= 16 then jsonb_build_array(rig.m('vegan')) else '[]'::jsonb end)));
    end loop;
  end loop;
end
$l8$;
insert into public.stock_forecast_seed (location_id, menu_item_id, per_1000) values (:L8, 'm-marg', 100);

-- L9: last Tuesday, 60 orders: 30 with no order type, 10 with a blank one, 10 dine in, 10 takeaway. Each has a
-- Salad (3 oz of leaves, and a plate only dine in takes) and a Margherita (1 or 2) with Extra mozzarella, a
-- Garlic dip (its lid only takeaway takes), a Side salad (2 oz of leaves, and a plate only dine in takes) or
-- nothing; every other one has Fries (the bag only drive thru takes, the lid only takeaway). A sale takes an
-- order with no order type, or a blank one, as dine in.
do $l9$
declare
  l uuid := 'a9000000-0000-4000-8000-000000000009';
  o text := rig.org()::text;
  d date := rig.last_dow(public.stock_co__today('a9000000-0000-4000-8000-000000000009'), 2);
  it record;
  i integer;
begin
  for it in select * from (values ('Plate', 'each'), ('Salad leaves', 'oz')) v(name, unit) loop
    insert into public.inventory_items (id, location_id, name, base_unit, category, on_hand, company_ref)
    values (rig.id(l::text, it.name), l, it.name, it.unit, 'Food', 0, rig.id(o, it.name));
    insert into public.stock_co_item_sites (item_id, site_item_id, location_id, supply_mode) values (rig.id(o, it.name), rig.id(l::text, it.name), l, 'bought');
  end loop;
  perform rig.recipe(l, 'R salad', 'DISH', null, 1, 'each', array[['Salad leaves', '3', 'oz', ''], ['Plate', '1', 'each', 'dine-in']]);
  perform rig.recipe(l, 'R side salad', 'DISH', null, 1, 'each', array[['Salad leaves', '2', 'oz', ''], ['Plate', '1', 'each', 'dine-in']]);
  perform rig.dish(l, 'm-salad', 'Salad', 'R salad');
  perform rig.dish(l, 'm-sidesalad', 'Side salad', 'R side salad');
  for i in 1 .. 60 loop
    perform rig.chk(l, 'l9-' || i, d, case when i <= 30 then null when i <= 40 then '' when i <= 50 then 'dine-in' else 'takeaway' end,
      jsonb_build_array(rig.line('m-salad', 1, 8), rig.line('m-marg', 1 + (i % 5 = 0)::integer, 10,
        case i % 4 when 0 then jsonb_build_array(rig.m('xm')) when 1 then jsonb_build_array(rig.m('dip'))
                   when 2 then jsonb_build_array(rig.m('side')) else '[]'::jsonb end))
      || case when i % 2 = 0 then jsonb_build_array(rig.line('m-fries', 1, 4)) else '[]'::jsonb end, 12 + i % 8);
  end loop;
end
$l9$;

select rig.sales_days(:L1), rig.sales_days(:L2), rig.sales_days(:L3), rig.sales_days(:L8), rig.sales_days(:L9);
-- L1: the next Friday has the forecast of the window's two Fridays together (so 100 Margheritas)
insert into public.wf_sales_forecast (location_id, org_id, forecast_date, amount)
select :L1, rig.org(), rig.next_dow(public.stock_co__today(:L1), 5),
       (select sum(s.net) from public.sales_day_sums s where s.location_id = :L1 and extract(dow from s.business_day) = 5);
-- L2: the next Thursday has the forecast of last Thursday's sales
insert into public.wf_sales_forecast (location_id, org_id, forecast_date, amount)
select :L2, rig.org(), rig.next_dow(public.stock_co__today(:L2), 4), (select sum(s.net) from public.sales_day_sums s where s.location_id = :L2);
-- L9: the next Tuesday has the forecast of last Tuesday's sales
insert into public.wf_sales_forecast (location_id, org_id, forecast_date, amount)
select :L9, rig.org(), rig.next_dow(public.stock_co__today(:L9), 2), (select sum(s.net) from public.sales_day_sums s where s.location_id = :L9);

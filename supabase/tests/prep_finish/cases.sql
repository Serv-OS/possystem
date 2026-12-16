\set ON_ERROR_STOP 1
set client_min_messages = notice;
select set_config('t.sites', t_loc()::text, false), set_config('t.anon', 'true', false), set_config('t.uid', 'a0000000-0000-4000-8000-000000000061', false);

-- The spec's own example: Test Bolognese, batch 10 l, keeps 3 days. A Lasagne takes 0.5 l, a Big Lasagne takes a
-- Ragu Tray (made here too) that holds 1 l. F = day 3. Forecast of F: 1,000 a day, 20 Lasagne per 1,000.
create function t_item(p_id text, p_name text, p_unit text, p_mode text) returns void language sql as $$
  insert into inventory_items (id, location_id, name, base_unit, on_hand) values (p_id::uuid, t_loc(), p_name, p_unit, 0);
  insert into stock_co_item_sites (item_id, site_item_id, location_id, supply_mode) values (('c' || substr(p_id, 2))::uuid, p_id::uuid, t_loc(), p_mode) $$;
create function t_site_recipe(p_id text, p_name text, p_type text, p_out uuid, p_yield numeric, p_unit text, p_comp uuid, p_qty numeric, p_cu text) returns void language sql as $$
  insert into recipes (id, location_id, name, output_item_id, recipe_type, yield_qty, yield_unit) values (p_id::uuid, t_loc(), p_name, p_out, p_type, p_yield, p_unit);
  insert into recipe_lines (recipe_id, location_id, component_item_id, qty, unit, sort_order) values (p_id::uuid, t_loc(), p_comp, p_qty, p_cu, 1) $$;
create function t_dish(p_mid text, p_name text, p_recipe text, p_comp uuid, p_qty numeric, p_unit text) returns void language sql as $$
  insert into menu_items (id, location_id, name) values (p_mid, t_loc()::text, p_name);
  select t_site_recipe(p_recipe, 'R ' || p_name, 'DISH', null, 1, 'each', p_comp, p_qty, p_unit);
  insert into menu_item_recipes (location_id, menu_item_id, recipe_id) values (t_loc(), p_mid, p_recipe::uuid) $$;
create function t_sold(p_mid text, k int, p_q numeric, p_net numeric default 0) returns void language sql as $$
  -- sold on the four same weekdays before day k
  insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, qty, net)
  select t_loc(), t_day(k) - 7 * w, p_mid, 'dine-in', p_q, p_net from generate_series(1, 4) w where t_day(k) - 7 * w < t_day() $$;
create function t_why(k int) returns jsonb language sql as $$ select t_plan() -> 'why' -> k::text $$;

select t_site_recipe('a0000000-0000-4000-8000-000000000022', 'Test Bolognese', 'BATCH', t_bol(), 10, 'l', 'a0000000-0000-4000-8000-000000000012', 4, 'kg');
select t_item('a0000000-0000-4000-8000-000000000013', 'Ragu Tray', 'each', 'batches');
select t_site_recipe('a0000000-0000-4000-8000-000000000023', 'Ragu Tray', 'BATCH', 'a0000000-0000-4000-8000-000000000013', 1, 'each', t_bol(), 1, 'l');
select t_dish('m-las', 'Lasagne', 'a0000000-0000-4000-8000-000000000101', t_bol(), 0.5, 'l');
select t_dish('m-big', 'Big Lasagne', 'a0000000-0000-4000-8000-000000000102', 'a0000000-0000-4000-8000-000000000013', 1, 'each');
select t_dish('m-pas', 'Pasta', 'a0000000-0000-4000-8000-000000000103', t_bol(), 0.1, 'l');
select t_dish('m-tst', 'Toast', 'a0000000-0000-4000-8000-000000000104', t_bol(), 0.01, 'l');
select t_dish('m-tea', 'Tea', 'a0000000-0000-4000-8000-000000000105', 'a0000000-0000-4000-8000-000000000012', 0.1, 'kg');

delete from stock_prep_rules; delete from prep_schedule; delete from sales_day_sums;
update inventory_items set on_hand = 3 where id = t_bol();
select t_sold('m-las', 3, 20, 1000);
select t_ok(t_n('need', 3) = 10, 'A1 20 Lasagne on F need 10 l (the real forecast)');
select t_ok(t_n('make', 3) = 10 and t_why(3) -> 'dishes' = '[{"n": 20.00, "name": "Lasagne"}]'::jsonb and (t_why(3) ->> 'fc_from')::int = 3 and (t_why(3) ->> 'fc_to')::int = 3 and t_why(3) ->> 'par_from' is null and (t_why(3) ->> 'forecast')::numeric = 10, 'A2 the top up says why: 20 Lasagne, for F');
select t_ok((select count(*) from jsonb_object_keys(t_plan() -> 'why')) = 1, 'A3 a day with no top up says nothing');
select t_sched(1, 'batch', array[t_dow(3)]);
select t_ok(t_n('make', 3) = 10 and t_why(3) is null, 'A4 the schedule covers it: no top up, no why');
insert into stock_prep_rules (location_id, recipe_id, lead_days, use_forecast, par_by_day) values (t_loc(), 'a0000000-0000-4000-8000-000000000021', 0, false, t_par(3, 15));
select t_ok(t_n('make', 3) = 20 and (t_why(3) ->> 'par')::numeric = 15 and t_why(3) -> 'dishes' = '[]'::jsonb and t_why(3) ->> 'forecast' is null, 'A5 the spec''s line: 1 batch scheduled, 1 top up (prep par 15 l)');

-- several dishes, and one that takes it through another item made here
delete from stock_prep_rules; delete from prep_schedule;
select t_sold('m-big', 3, 12), t_sold('m-pas', 3, 30), t_sold('m-tst', 3, 40), t_sold('m-tea', 3, 99);
select t_ok((select string_agg((d ->> 'n')::numeric::int || ' ' || (d ->> 'name'), ', ') from jsonb_array_elements(t_why(3) -> 'dishes') d) = '12 Big Lasagne, 20 Lasagne, 30 Pasta' and (t_why(3) ->> 'more')::int = 1,
  'B1 the dishes that take the most first, through a made item too, and 1 more; Tea takes none and is not named');
select t_ok(abs((t_why(3) ->> 'forecast')::numeric - (20 * 0.5 + 12 * 1 + 30 * 0.1 + 40 * 0.01)) < 0.01, 'B2 and they add up to the litres needed');

-- a batch that covers several days names them all
delete from sales_day_sums; select t_sold('m-las', 3, 20, 1000), t_sold('m-las', 4, 6, 1000), t_sold('m-las', 5, 4, 1000);
insert into stock_prep_rules (location_id, recipe_id, lead_days, prep_days, use_forecast) values (t_loc(), 'a0000000-0000-4000-8000-000000000021', 1, array[t_dow(2)], true);
select t_ok((t_why(2) ->> 'fc_from')::int = 3 and (t_why(2) ->> 'fc_to')::int = 5 and (t_why(2) -> 'dishes' -> 0 ->> 'n')::numeric = 30, 'C1 made the day before, for three days: 30 Lasagne from F to F + 2');

-- a forecast day and a par day in one batch keep their own days
update stock_prep_rules set par_by_day = t_par(5, 15); delete from sales_day_sums where business_day in (select t_day(5) - 7 * w from generate_series(1, 4) w) or business_day in (select t_day(4) - 7 * w from generate_series(1, 4) w);
select t_ok((t_why(2) ->> 'fc_from')::int = 3 and (t_why(2) ->> 'fc_to')::int = 3 and (t_why(2) ->> 'par_from')::int = 5 and (t_why(2) ->> 'par_to')::int = 5 and (t_why(2) ->> 'par')::numeric = 15, 'C2 the forecast on F, the par on F + 2: each with its own day');
-- sizes say their dish; two dishes of one name are one
delete from stock_prep_rules; delete from sales_day_sums; select t_sold('m-las', 3, 20, 1000);
select t_dish('m-sml', 'Small', 'a0000000-0000-4000-8000-000000000106', t_bol(), 0.4, 'l'); update menu_items set parent_id = 'm-big' where id = 'm-sml';
select t_dish('m-lad', 'Large Lasagne Bake', 'a0000000-0000-4000-8000-000000000107', t_bol(), 0.3, 'l'); update menu_items set parent_id = 'm-las' where id = 'm-lad';
select t_dish('m-la2', 'Lasagne', 'a0000000-0000-4000-8000-000000000108', t_bol(), 0.5, 'l');
select t_sold('m-sml', 3, 5), t_sold('m-lad', 3, 2), t_sold('m-la2', 3, 12);
select t_ok((select string_agg((d ->> 'n')::numeric::int || ' ' || (d ->> 'name'), ', ') from jsonb_array_elements(t_why(3) -> 'dishes') d) = '32 Lasagne, 5 Small Big Lasagne, 2 Large Lasagne Bake', 'C3 a size says its dish, a name that has it is not doubled, one name is one line');
-- the same thing sold as an add on counts (Toast here), through a made item once
insert into stock_forecast_addon_built (location_id, business_day) select t_loc(), t_day(3) - 7 * w from generate_series(1, 4) w on conflict do nothing;
insert into stock_forecast_addon_days (location_id, business_day, menu_item_id, order_type, kind, key, qty, lines)
  select t_loc(), t_day(3) - 7 * w, 'm-las', 'dine-in', x.kind, x.key, x.qty, x.qty from generate_series(1, 4) w, (values ('p', '', 20), ('u', 'm-big', 10)) x(kind, key, qty);
select t_ok((t_why(3) -> 'dishes' -> 0 ->> 'name') = 'Lasagne' and (select (d ->> 'n')::numeric from jsonb_array_elements(t_why(3) -> 'dishes') d where d ->> 'name' = 'Big Lasagne') = 10, 'C4 10 Big Lasagne picked as an add on are named, with their number');
select t_ok(abs((t_why(3) ->> 'forecast')::numeric - (32 * 0.5 + 5 * 0.4 + 2 * 0.3 + 10 * 1)) < 0.02, 'C5 and the litres still add up');
delete from stock_forecast_addon_days; delete from stock_forecast_addon_built;
-- more than 40 dishes: the count is true
select t_dish('m-x' || g, 'Dish ' || g, ('a0000000-0000-4000-8000-0000000002' || lpad(g::text, 2, '0')), t_bol(), 0.01, 'l') from generate_series(1, 60) g;
select t_sold('m-x' || g, 3, 5) from generate_series(1, 60) g;
select t_ok((t_why(3) ->> 'more')::int = 60, 'C6 63 dishes: 3 named and 60 more');
-- today, part sold: the dishes still to come
delete from sales_day_sums; update inventory_items set on_hand = 0 where id = t_bol(); select t_sold('m-las', 0, 40, 1000);
insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, qty, net) values (t_loc(), t_day(0), 'm-las', 'dine-in', 36, 900);
select t_ok(abs(t_n('need', 0) - 2) < 0.01 and abs((t_why(0) -> 'dishes' -> 0 ->> 'n')::numeric - 4) < 0.05, 'C7 36 of 40 sold: 4 Lasagne still to come, 2 l');
delete from sales_day_sums; delete from menu_item_recipes where menu_item_id like 'm-x%'; update inventory_items set on_hand = 3 where id = t_bol(); select t_sold('m-las', 3, 20, 1000), t_sold('m-big', 3, 12);

-- the Forecast screen's answer does not change
select t_ok(not (stock_forecast_plan(t_loc(), null, 7) ? 'why') and (stock_forecast_plan_core(t_loc(), null, 7) ? 'why'), 'D1 the Forecast screen''s answer has no why');
select t_ok(stock_forecast_plan(t_loc(), null, 14) = t_fc_was(t_loc(), null, 14), 'D2 and is the same as before, figure for figure');
select t_ok((select jsonb_agg(r - 'why' order by r ->> 'name') from jsonb_array_elements(stock_prep_plan_core(t_loc(), 7, null) -> 'rows') r)
          = (select jsonb_agg(r order by r ->> 'name') from jsonb_array_elements(t_prep_was(t_loc(), 7, null) -> 'rows') r), 'D3 the prep plan is the same as before but for why');

-- past days
delete from stock_prep_rules; delete from prep_schedule; delete from production_batches; delete from stock_movements;
insert into production_batches (id, location_id, output_item_id, output_name, status, planned_for, planned_qty, output_unit, actual_qty, produced_at, produced_by_name) values
  (gen_random_uuid(), t_loc(), t_bol(), 'Test Bolognese', 'COMPLETED', t_day(-2), 1, 'batch', 2, now() - interval '2 days', 'Sam Tester'),
  (gen_random_uuid(), t_loc(), 'a0000000-0000-4000-8000-000000000013', 'Ragu Tray', 'PLANNED', t_day(-2), 6, 'each', null, null, null),
  (gen_random_uuid(), t_loc(), t_bol(), 'Test Bolognese', 'CANCELLED', t_day(-3), 1, 'batch', null, null, null),
  (gen_random_uuid(), t_loc(), t_bol(), 'Test Bolognese', 'COMPLETED', t_day(0), 1, 'batch', 1, now(), 'Alex Tester');
insert into stock_prep_plan_changes (location_id, recipe_id, make_day, qty, set_by_name, set_at) values (t_loc(), 'a0000000-0000-4000-8000-000000000021', t_day(-2), 30, 'Jo Office', now() - interval '3 days');
insert into stock_movements (location_id, inventory_item_id, qty_base, movement_type, source_id) select t_loc(), t_bol(), 20, 'PRODUCTION_OUTPUT', id::text from production_batches where status = 'COMPLETED' and planned_for = t_day(-2);
create temp table t_p as select stock_prep_past(t_loc(), t_day(-2)) as p;
select t_ok((select jsonb_array_length(p -> 'rows') from t_p) = 2 and (select p -> 'rows' -> 1 ->> 'name' from t_p) = 'Test Bolognese', 'E1 two items that day, by name');
select t_ok((select (p -> 'rows' -> 1 -> 'made' ->> 'qty')::numeric = 20 and p -> 'rows' -> 1 -> 'made' -> 'batches' -> 0 ->> 'by_name' = 'Sam Tester' and (p -> 'rows' -> 1 ->> 'batch')::numeric = 10 from t_p), 'E2 2 batches, 20 l, made by Sam Tester');
select t_ok((select (p -> 'rows' -> 1 -> 'changed' ->> 'qty')::numeric = 30 and p -> 'rows' -> 1 -> 'changed' ->> 'by_name' = 'Jo Office' from t_p), 'E3 and Jo Office had set 30 l');
select t_ok((select (p -> 'rows' -> 0 -> 'made' ->> 'qty')::numeric = 0 and (p -> 'rows' -> 0 -> 'not_made' -> 0 ->> 'qty')::numeric = 6 from t_p), 'E4 the Ragu Trays were planned and never recorded');
select t_ok(jsonb_array_length(stock_prep_past(t_loc(), t_day(-3)) -> 'rows') = 0, 'E5 a cancelled batch is not shown; a quiet day is empty');
-- a schedule nobody opened the app for
delete from production_batches; delete from stock_movements; delete from stock_prep_plan_changes;
select t_sched(3, 'batch', array[t_dow(-1)]); update prep_schedule set created_at = now() - interval '30 days', updated_at = now() - interval '30 days';
select t_ok((stock_prep_past(t_loc(), t_day(-1)) -> 'rows' -> 0 -> 'not_made' -> 0 ->> 'qty')::numeric = 3, 'E8 3 batches on the schedule and nobody recorded anything: it says so');
insert into production_batches (id, location_id, output_item_id, output_name, status, planned_for, planned_qty, output_unit, actual_qty, produced_at, produced_by_name) values ('a0000000-0000-4000-8000-000000000301', t_loc(), t_bol(), 'Test Bolognese', 'COMPLETED', t_day(-1), 30, 'l', 30, now() - interval '1 day', 'Sam Tester');
insert into stock_movements (location_id, inventory_item_id, qty_base, movement_type, source_id) values (t_loc(), t_bol(), 30, 'PRODUCTION_OUTPUT', 'a0000000-0000-4000-8000-000000000301');
select t_ok(stock_prep_past(t_loc(), t_day(-1)) -> 'rows' -> 0 -> 'not_made' = '[]'::jsonb, 'E9 the 30 l made by hand cover it: nothing missing');
update prep_schedule set updated_at = now(); delete from production_batches;
select t_ok(jsonb_array_length(stock_prep_past(t_loc(), t_day(-1)) -> 'rows') = 0, 'E10 a schedule changed since says nothing about that day');
delete from prep_schedule;
insert into production_batches (id, location_id, output_item_id, output_name, status, planned_for, planned_qty, output_unit, actual_qty, produced_at, produced_by_name) values ('a0000000-0000-4000-8000-000000000302', t_loc(), t_bol(), 'Test Bolognese', 'COMPLETED', t_day(-4), 1, 'batch', 1, now() - interval '1 day', 'Sam Tester');
insert into stock_movements (location_id, inventory_item_id, qty_base, movement_type, source_id) values (t_loc(), t_bol(), 10, 'PRODUCTION_OUTPUT', 'a0000000-0000-4000-8000-000000000302');
select t_ok((stock_prep_past(t_loc(), t_day(-4)) -> 'rows' -> 0 -> 'made' -> 'batches' -> 0 ->> 'day')::date between t_day(-2) and t_day(-1), 'E11 planned 4 days ago, recorded yesterday: the day it was recorded is there');
insert into venue_clock (location_id, timezone, day_start) values (t_loc(), 'America/Denver', '06:00') on conflict (location_id) do update set timezone = excluded.timezone;
select t_ok(stock_prep_past(t_loc(), t_day(-4)) ->> 'tz' = 'America/Denver', 'E12 the times are on the clock the day is cut by');
delete from venue_clock where location_id = t_loc();
do $$ declare d date; begin
  foreach d in array array[t_day(0), t_day(1), t_day(-401), null] loop
    begin perform stock_prep_past(t_loc(), d); raise notice 'FAIL E6 %', d; exception when sqlstate '22023' then null; end;
  end loop; raise notice 'ok   E6 today, a later day, too long ago and no day are refused'; end $$;
select set_config('t.deny', 'yes', false);
do $$ begin perform stock_prep_past(t_loc(), t_day(-2)); raise notice 'FAIL E7'; exception when insufficient_privilege then raise notice 'ok   E7 a login that does not reach the site is refused'; end $$;
select set_config('t.deny', '', false);

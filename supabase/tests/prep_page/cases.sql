\set ON_ERROR_STOP 1
-- made up: org O, site L, Bolognese (batch 10 l, keeps 3 days)
insert into locations (id, org_id, name, timezone) values ('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-0000000000aa', 'Prep test site', 'Europe/London') on conflict do nothing;
insert into inventory_items (id, location_id, name, base_unit, on_hand) values ('a0000000-0000-4000-8000-000000000011', 'a0000000-0000-4000-8000-000000000001', 'Test Bolognese', 'l', 3) on conflict do nothing;
insert into stock_co_recipes (id, name, kind, output_item_id, yield_qty, yield_unit, shelf_life_days, org_id) values ('a0000000-0000-4000-8000-000000000021', 'Test Bolognese', 'batch', 'a0000000-0000-4000-8000-000000000031', 10, 'l', 3, 'a0000000-0000-4000-8000-0000000000aa') on conflict do nothing;
insert into stock_co_recipe_sites (recipe_id, site_recipe_id, location_id, on_here) values ('a0000000-0000-4000-8000-000000000021', 'a0000000-0000-4000-8000-000000000022', 'a0000000-0000-4000-8000-000000000001', true);
insert into stock_co_item_sites (item_id, site_item_id, location_id, supply_mode) values ('a0000000-0000-4000-8000-000000000031', 'a0000000-0000-4000-8000-000000000011', 'a0000000-0000-4000-8000-000000000001', 'batches');

create or replace function t_plan() returns jsonb language sql as $$ select r from jsonb_array_elements(stock_prep_plan_core('a0000000-0000-4000-8000-000000000001', 7, null) -> 'rows') r limit 1 $$;
create or replace function t_was() returns jsonb language sql as $$ select r from jsonb_array_elements(stock_prep_plan_core_was('a0000000-0000-4000-8000-000000000001', 7, null) -> 'rows') r limit 1 $$;
create or replace function t_ok(c boolean, what text) returns void language plpgsql as $$ begin if c is not true then raise exception 'FAIL %', what; end if; raise notice 'ok   %', what; end $$;
create or replace function t_dow(k int) returns int language sql as $$ select extract(dow from stock_co__today('a0000000-0000-4000-8000-000000000001') + k)::int $$;
create or replace function t_par(k int, q numeric) returns numeric[] language sql as $$ select array_agg(case when g = t_dow(k) then q else 0 end order by g) from generate_series(0, 6) g $$;

-- F = day 3. Schedule: 1 batch on F's weekday. Forecast F 10 l. Par F 15 l. On hand 3 l. Made the same day, any day.
insert into prep_schedule (location_id, active, output_item_id, qty, unit, days_of_week) values ('a0000000-0000-4000-8000-000000000001', true, 'a0000000-0000-4000-8000-000000000011', 1, 'batch', array[t_dow(3)]);
insert into t_fc values ('a0000000-0000-4000-8000-000000000011', 3, 10);
insert into stock_prep_rules (location_id, recipe_id, org_id, lead_days, prep_days, use_forecast, par_by_day) values ('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000021', 'a0000000-0000-4000-8000-0000000000aa', 0, null, true, t_par(3, 15));

select t_ok((t_plan() -> 'scheduled' ->> 3)::numeric = 10, 'A1 1 batch on the schedule counts as 10 l (one recipe yield), not 1 l');
select t_ok((t_plan() -> 'need' ->> 3)::numeric = 10 and t_plan() -> 'need_from' ->> 3 = 'forecast', 'A2 the forecast wins over the par: need 10 l from the forecast, the par of 15 l is not used');
select t_ok((t_plan() -> 'make' ->> 3)::numeric = 10, 'A3 have 3 l + the scheduled 10 l = 13 l for a need of 10 l: no top up, make 1 batch (10 l)');
select t_ok(t_plan() -> 'need_from' ->> 2 is null and (t_plan() -> 'need' ->> 2)::numeric = 0, 'A4 a day with no forecast and no par needs nothing');

update t_fc set qty = 25;
select t_ok((t_plan() -> 'make' ->> 3)::numeric = 30, 'B1 forecast 25 l: short 12 l after on hand and schedule, so 2 whole batches on top: make 30 l');

update stock_prep_rules set use_forecast = false;
select t_ok((t_plan() -> 'need' ->> 3)::numeric = 15 and t_plan() -> 'need_from' ->> 3 = 'par' and (t_plan() -> 'make' ->> 3)::numeric = 20, 'C1 forecast off: the par of 15 l is the need, 15 - 3 - 10 = 2 l short, 1 batch on top: make 20 l');
update stock_prep_rules set use_forecast = true; update t_fc set qty = 0;
select t_ok(t_plan() -> 'need_from' ->> 3 = 'par' and (t_plan() -> 'make' ->> 3)::numeric = 20, 'C2 forecast on but it needs none that day: the par is used');
update stock_prep_rules set par_by_day = null, use_forecast = false;
select t_ok((t_plan() -> 'make' ->> 3)::numeric = 10 and (t_plan() -> 'need' ->> 3)::numeric = 0, 'C3 forecast off and no par: the fixed schedule only (10 l)');
update stock_prep_rules set use_forecast = true, par_by_day = t_par(3, 15); update t_fc set qty = 10;

-- today's scheduled cook already made is on hand: not counted again
insert into prep_schedule (id, location_id, active, output_item_id, qty, unit, days_of_week) values ('a0000000-0000-4000-8000-000000000041', 'a0000000-0000-4000-8000-000000000001', true, 'a0000000-0000-4000-8000-000000000011', 5, 'l', array[t_dow(0)]);
select t_ok((t_plan() -> 'scheduled' ->> 0)::numeric = 5, 'D1 a schedule in litres counts as litres (5 l today)');
insert into production_batches (id, location_id, output_item_id, status, schedule_id, planned_for, planned_qty, output_unit) values (gen_random_uuid(), 'a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000011', 'COMPLETED', 'a0000000-0000-4000-8000-000000000041', stock_co__today('a0000000-0000-4000-8000-000000000001'), 5, 'l');
select t_ok((t_plan() -> 'scheduled' ->> 0)::numeric = 0 and (t_plan() -> 'scheduled' ->> 7) is null, 'D2 today''s scheduled cook already made is not counted again');
delete from prep_schedule where id = 'a0000000-0000-4000-8000-000000000041';

-- a schedule with no days picked is every day, an empty list too (the Batches screen plans it so)
insert into prep_schedule (location_id, active, output_item_id, qty, unit, days_of_week) values ('a0000000-0000-4000-8000-000000000001', true, 'a0000000-0000-4000-8000-000000000011', 2, 'l', '{}');
select t_ok((t_plan() -> 'scheduled' ->> 1)::numeric = 2 and (t_plan() -> 'scheduled' ->> 3)::numeric = 12, 'E1 a schedule with no days picked counts every day');
delete from prep_schedule where qty = 2;

-- a batch planned by hand in batches
insert into production_batches (location_id, output_item_id, status, planned_for, planned_qty, output_unit) values ('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000011', 'PLANNED', stock_co__today('a0000000-0000-4000-8000-000000000001') + 1, 2, 'batch');
select t_ok((t_plan() -> 'planned' ->> 1)::numeric = 20, 'E2 2 batches planned by hand tomorrow count as 20 l');
delete from production_batches where status = 'PLANNED';

-- the answer lists every item made here for + Add a line
select t_ok(jsonb_array_length(stock_prep_plan_core('a0000000-0000-4000-8000-000000000001', 7, null) -> 'items') = 1
  and (stock_prep_plan_core('a0000000-0000-4000-8000-000000000001', 7, null) -> 'items' -> 0 ->> 'batch')::numeric = 10
  and stock_prep_plan_core('a0000000-0000-4000-8000-000000000001', 7, null) -> 'items' -> 0 ->> 'site_recipe_id' = 'a0000000-0000-4000-8000-000000000022', 'F1 items: the made items with their site recipe and batch size');

-- no rule, schedule in base units: the same need, make, suggested and short as before this file
delete from stock_prep_rules; delete from prep_schedule;
insert into prep_schedule (location_id, active, output_item_id, qty, days_of_week) values ('a0000000-0000-4000-8000-000000000001', true, 'a0000000-0000-4000-8000-000000000011', 4, array[t_dow(1), t_dow(5)]);
update t_fc set qty = 7; insert into t_fc values ('a0000000-0000-4000-8000-000000000011', 0, 2), ('a0000000-0000-4000-8000-000000000011', 5, 13);
select t_ok(t_plan() -> 'need' = t_was() -> 'need' and t_plan() -> 'make' = t_was() -> 'make' and t_plan() -> 'suggested' = t_was() -> 'suggested'
  and t_plan() -> 'short' = t_was() -> 'short' and t_plan() -> 'runs_out' = t_was() -> 'runs_out', 'G1 an item with no par and the forecast on plans exactly as before');

-- review item 5: forecast or par is picked on the WHOLE day, then today's need is cut to the part still to come
delete from stock_prep_rules; delete from prep_schedule; delete from t_fc;
insert into stock_prep_rules (location_id, recipe_id, org_id, lead_days, prep_days, use_forecast, par_by_day) values ('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000021', 'a0000000-0000-4000-8000-0000000000aa', 0, null, true, t_par(0, 8));
insert into t_fc values ('a0000000-0000-4000-8000-000000000011', 0, 6);
insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, qty, net) values ('a0000000-0000-4000-8000-000000000001', stock_co__today('a0000000-0000-4000-8000-000000000001'), 'a0000000-0000-4000-8000-000000000099', 'dine_in', 1, 500);
select t_ok((t_plan() -> 'need' ->> 0)::numeric = 3 and t_plan() -> 'need_from' ->> 0 = 'forecast', 'I1 half the day sold: the forecast of 6 l still wins over the par of 8 l, and only 3 l is still needed today');
update sales_day_sums set net = 1000;
select t_ok((t_plan() -> 'need' ->> 0)::numeric = 0 and t_plan() -> 'need_from' ->> 0 = 'forecast', 'I2 the whole day sold: nothing more needed, never the full par');
update sales_day_sums set net = 500; update stock_prep_rules set use_forecast = false;
select t_ok((t_plan() -> 'need' ->> 0)::numeric = 4 and t_plan() -> 'need_from' ->> 0 = 'par', 'I3 forecast off: today''s par of 8 l is cut by the same half, 4 l');
delete from sales_day_sums; delete from t_fc; delete from stock_prep_rules;
insert into t_fc values ('a0000000-0000-4000-8000-000000000011', 3, 10);

-- settings save
select stock_prep_settings_save('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000022', 1, array[1,2,3,4,5,6], false, t_par(3, 15), 'produce');
select t_ok((select use_forecast = false and lead_days = 1 and prep_days = array[1,2,3,4,5,6] and par_by_day = t_par(3, 15) and updated_by_name = 'Sam Tester' from stock_prep_rules), 'H1 settings save: days ahead, prep days, forecast off, the par, who');
select stock_prep_settings_save('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000022', 0, null, true, array[0,0,0,0,0,0,0]::numeric[], 'produce');
select t_ok((select use_forecast and par_by_day is null and prep_days is null from stock_prep_rules), 'H2 all zero par saves as no par');
select stock_prep_rule_save('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000022', 2, null, 'produce');
do $$ begin perform stock_prep_settings_save('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000022', 0, null, true, array[1,2]::numeric[], 'produce'); raise exception 'no refusal'; exception when sqlstate '22023' then raise notice 'ok   H3 a par of the wrong length is refused'; end $$;
do $$ begin perform stock_prep_settings_save('a0000000-0000-4000-8000-000000000001', 'a0000000-0000-4000-8000-000000000022', 0, null, true, array[1,2,3,4,5,6,-1]::numeric[], 'produce'); raise exception 'no refusal'; exception when sqlstate '22023' then raise notice 'ok   H4 a negative par is refused'; end $$;

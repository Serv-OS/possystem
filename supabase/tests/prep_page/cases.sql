\set ON_ERROR_STOP 1
set client_min_messages = notice;
select set_config('t.sites', t_loc()::text, false), set_config('t.anon', 'true', false), set_config('t.uid', 'c0000000-0000-4000-8000-000000000001', false);

-- A to F: the rule. F = day 3. 1 batch on F's weekday, forecast F 10 l, par F 15 l, on hand 3 l
select t_reset(3); select t_sched(1, 'batch', array[t_dow(3)]);
insert into t_fc values (t_bol(), 3, 10);
insert into stock_prep_rules (location_id, recipe_id, lead_days, use_forecast, par_by_day) values (t_loc(), 'a0000000-0000-4000-8000-000000000021', 0, true, t_par(3, 15));
select t_ok(t_n('scheduled', 3) = 10, 'A1 1 batch on the schedule counts as 10 l, not 1 l');
select t_ok(t_n('need', 3) = 10 and t_plan() -> 'need_from' ->> 3 = 'forecast', 'A2 the forecast wins over the par of 15 l');
select t_ok(t_n('make', 3) = 10, 'A3 3 l + the scheduled 10 l cover a need of 10 l: no top up');
select t_ok(t_plan() -> 'need_from' ->> 2 is null and t_n('need', 2) = 0, 'A4 a day with no forecast and no par needs nothing');
update t_fc set qty = 25;
select t_ok(t_n('make', 3) = 30, 'B1 forecast 25 l: 12 l short, 2 whole batches on top of the schedule');
update stock_prep_rules set use_forecast = false;
select t_ok(t_n('need', 3) = 15 and t_plan() -> 'need_from' ->> 3 = 'par' and t_n('make', 3) = 20, 'C1 forecast off: the par is the need');
update stock_prep_rules set use_forecast = true; update t_fc set qty = 0;
select t_ok(t_plan() -> 'need_from' ->> 3 = 'par' and t_n('make', 3) = 20, 'C2 the forecast needs none that day: the par is used');
update stock_prep_rules set par_by_day = null, use_forecast = false;
select t_ok(t_n('make', 3) = 10 and t_n('need', 3) = 0, 'C3 forecast off and no par: the fixed schedule only');
select t_reset(3); select t_sched(5, 'l', array[t_dow(0)]);
select t_ok(t_n('scheduled', 0) = 5, 'D1 a schedule in litres counts as litres');
select t_reset(3); select t_sched(2, 'l', '{}');
select t_ok(t_n('scheduled', 1) = 2 and t_n('scheduled', 5) = 2, 'E1 a schedule with no days picked counts every day');
insert into production_batches (location_id, output_item_id, status, planned_for, planned_qty, output_unit) values (t_loc(), t_bol(), 'PLANNED', t_day(1), 2, 'batch');
select t_ok(t_n('planned', 1) = 20, 'E2 2 batches planned by hand tomorrow count as 20 l');
select t_ok((stock_prep_plan_core(t_loc(), 7, null) -> 'items' -> 0 ->> 'batch')::numeric = 10, 'F1 the items made here, for + Add a line');
select t_reset(3); select t_sched(4, 'l', array[t_dow(1), t_dow(5)]);
insert into t_fc values (t_bol(), 0, 2), (t_bol(), 3, 7), (t_bol(), 5, 13);
select t_ok((select bool_and(t_plan() -> e.key = e.value) from jsonb_each(t_was()) e), 'G1 nothing made today, no par, readable units: every field of the old answer is the same');

-- H: settings
select stock_prep_settings_save(t_loc(), 'a0000000-0000-4000-8000-000000000022', 1, array[1,2,3,4,5,6], false, t_par(3, 15), 'produce') is not null;
select t_ok((select use_forecast = false and lead_days = 1 and prep_days = array[1,2,3,4,5,6] and par_by_day = t_par(3, 15) and updated_by_name = 'Sam Tester' from stock_prep_rules), 'H1 settings saved, with who');
select stock_prep_settings_save(t_loc(), 'a0000000-0000-4000-8000-000000000022', 0, null, true, array[0,0,0,0,0,0,0]::numeric[], 'produce') is not null;
select t_ok((select use_forecast and par_by_day is null and prep_days is null from stock_prep_rules), 'H2 an all zero par saves as no par');
do $$ begin perform stock_prep_settings_save(t_loc(), 'a0000000-0000-4000-8000-000000000022', 0, null, true, array[1,2]::numeric[], 'produce'); raise notice 'FAIL H3'; exception when sqlstate '22023' then raise notice 'ok   H3 a par of the wrong length is refused'; end $$;
do $$ begin perform stock_prep_settings_save(t_loc(), 'a0000000-0000-4000-8000-000000000022', 0, null, true, array[1,2,3,4,5,6,-1]::numeric[], 'produce'); raise notice 'FAIL H4'; exception when sqlstate '22023' then raise notice 'ok   H4 a negative par is refused'; end $$;

-- I: today, forecast or par picked on the whole day, then cut to the part still to come
select t_reset(0);
insert into stock_prep_rules (location_id, recipe_id, lead_days, use_forecast, par_by_day) values (t_loc(), 'a0000000-0000-4000-8000-000000000021', 0, true, t_par(0, 8));
insert into t_fc values (t_bol(), 0, 6);
insert into sales_day_sums values (t_loc(), t_day(), 'm', 'dine_in', 1, 500);
select t_ok(t_n('need', 0) = 3 and t_plan() -> 'need_from' ->> 0 = 'forecast', 'I1 half the day sold: the forecast still wins, 3 l still needed');
update sales_day_sums set net = 1000; insert into t_fc values (t_bol(), 1, 1);
select t_ok(t_n('need', 0) = 0 and t_plan() -> 'need_from' ->> 0 = 'forecast', 'I2 the whole day sold: nothing more needed, never the full par');
update sales_day_sums set net = 500; update stock_prep_rules set use_forecast = false;
select t_ok(t_n('need', 0) = 4, 'I3 forecast off: the par is cut by the same half');

-- J: example A. Need 10 l today and 10 l tomorrow, batch 10 l, nothing on hand
select t_reset(0); insert into t_fc values (t_bol(), 0, 10), (t_bol(), 1, 10);
select t_ok(t_n('make', 0) = 10 and t_n('make', 1) = 10, 'J1 example A before: 1 batch today, 1 batch tomorrow');
select t_make(null, 10, 'l', 10, 'a0000000-0000-4000-8000-000000000051', 0) ->> 'ok';
select t_ok(t_hand() = 10 and t_n('make', 0) = 0 and t_n('make', 1) = 10 and t_n('short', 1) = 0, 'J2 example A, 10 l made: nothing left today and TOMORROW STILL PLANS 1 BATCH');
select t_ok((t_plan() -> 'made' ->> 'qty')::numeric = 10 and t_plan() -> 'made' -> 'batches' -> 0 ->> 'by_name' = 'Sam Tester' and t_plan() -> 'changed' = '{}'::jsonb, 'J3 the line says 10 l made by Sam Tester, and nobody set an amount');
-- typed 3 batches, then 1 made
select t_reset(0); insert into t_fc values (t_bol(), 0, 10), (t_bol(), 1, 10);
insert into stock_prep_plan_changes (location_id, recipe_id, make_day, qty, set_by_name, set_at) values (t_loc(), 'a0000000-0000-4000-8000-000000000021', t_day(), 30, 'Jo Office', now());
select t_make(null, 10, 'l', 10) ->> 'ok';
select t_ok(t_n('make', 0) = 20 and (t_plan() -> 'changed' -> '0' ->> 'qty')::numeric = 30, 'K1 typed 3 batches, 1 made: 2 left, and the typed 3 still shows');
select t_ok(t_n('make', 1) = 0, 'K2 10 l on hand + the 2 batches left - today''s 10 l covers tomorrow');
-- a scheduled cook made
select t_reset(0); insert into t_fc values (t_bol(), 0, 10), (t_bol(), 1, 10);
select t_make(t_planned(t_sched(1, 'batch', array[t_dow(0)])), 1, 'batch', 10) ->> 'ok';
select t_ok(t_n('make', 0) = 0 and t_n('scheduled', 0) = 0 and t_n('make', 1) = 10, 'L1 the scheduled cook made: nothing left today, tomorrow plans its batch');
-- two schedule rows, one made
select t_reset(0); select t_sched(5, 'l', array[t_dow(0)], 'Evening cook');
select t_make(t_planned(t_sched(1, 'batch', array[t_dow(0)], 'Morning cook')), 1, 'batch', 10) ->> 'ok';
select t_ok(t_n('make', 0) = 5 and t_n('scheduled', 0) = 5, 'L2 two cooks scheduled (10 l and 5 l), the 10 l made: 5 l left');
-- more made than planned
select t_reset(0); insert into t_fc values (t_bol(), 0, 10), (t_bol(), 1, 10);
select t_make(t_planned(t_sched(1, 'batch', array[t_dow(0)])), 1.8, 'batch', 18) ->> 'ok';
select t_ok(t_n('make', 0) = 0 and (t_plan() -> 'made' ->> 'qty')::numeric = 18 and t_n('make', 1) = 10, 'L3 18 l made of 10 l planned: nothing left, never below 0, and the 8 l over counts for tomorrow (2 l short, 1 batch)');
-- a batch made by hand on Batches, the way 5.12.307 does it
select t_reset(0); select t_sched(1, 'batch', array[t_dow(0)]);
select t_make_307(null, 10, 'l', 10) is not null;
select t_ok(t_n('make', 0) = 0 and (t_plan() -> 'made' ->> 'qty')::numeric = 10 and t_plan() -> 'made' -> 'batches' -> 0 ->> 'by_name' is null, 'L4 a batch made by hand on Batches (5.12.307''s own way) counts');
-- a hand planned batch done, beside a schedule
select t_reset(0); select t_sched(1, 'batch', array[t_dow(0)]);
insert into production_batches (id, location_id, output_item_id, status, planned_for, planned_qty, output_unit) values ('a0000000-0000-4000-8000-000000000071', t_loc(), t_bol(), 'PLANNED', t_day(), 20, 'l');
select t_make('a0000000-0000-4000-8000-000000000071', 20, 'l', 20) ->> 'ok';
select t_ok(t_n('make', 0) = 10, 'L5 a batch planned by hand for today made: the scheduled 10 l is still to make');
-- a half sold day, part made
select t_reset(0); insert into t_fc values (t_bol(), 0, 20); insert into sales_day_sums values (t_loc(), t_day(), 'm', 'dine_in', 1, 500);
select t_make(null, 10, 'l', 10) ->> 'ok';
select t_ok(t_n('make', 0) = 0, 'L6 half the day sold and 10 l on the shelf: the 10 l still needed is covered');
-- yesterday's batch is not today's
select t_reset(0); select t_sched(1, 'batch', array[t_dow(0)]); select t_make_307(null, 10, 'l', 10) is not null;
update production_batches set produced_at = now() - interval '1 day';
select t_ok(t_n('make', 0) = 10 and (t_plan() -> 'made' ->> 'qty')::numeric = 0, 'L7 a batch made yesterday is on hand, not made today');

-- M: one batch, once
select t_reset(0);
create temp table t_b as select t_planned(t_sched(1, 'batch', array[t_dow(0)])) as id;
create temp table t_r as select t_make((select id from t_b), 1, 'batch', 10, 'a0000000-0000-4000-8000-000000000051') as r;
insert into t_r select t_make((select id from t_b), 1, 'batch', 10, 'a0000000-0000-4000-8000-000000000052');
select t_ok(t_hand() = 10 and t_hand('a0000000-0000-4000-8000-000000000012') = 90 and (select count(*) from stock_movements) = 2, 'M1 two completions of one batch move stock once');
select t_ok((select count(*) from t_r where (r ->> 'already')::boolean and r ->> 'by' = 'Sam Tester' and (r ->> 'qty')::numeric = 1) = 1 and (select produced_by_name from production_batches) = 'Sam Tester', 'M2 the second is told Sam Tester recorded it, and the batch keeps Sam''s name');
delete from t_r; insert into t_r select t_make(null, 10, 'l', 10, 'a0000000-0000-4000-8000-000000000052', 0);
select t_ok((select (r ->> 'changed')::boolean and r ->> 'by' = 'Sam Tester' from t_r) and t_hand() = 10 and (select count(*) from production_batches) = 1, 'M3 a list from before that batch cannot make a second one: nothing is written');
select t_ok((t_make(null, 10, 'l', 10, 'a0000000-0000-4000-8000-000000000052', 10) ->> 'ok')::boolean and t_hand() = 20, 'M4 a list that saw it can');
select t_make_307((select id from t_b), 1, 'batch', 10) is not null;
select t_ok(t_hand() = 20, 'M5 an old app completing the same batch again moves nothing');
-- the same new batch sent twice (a lost answer)
select t_reset(0);
select stock_batch_make(t_loc(), 'a0000000-0000-4000-8000-000000000072', '{}', '{"qty":10,"unit":"l"}', jsonb_build_array(jsonb_build_object('item', t_bol(), 'qty', 10))) ->> 'ok';
select t_ok((stock_batch_make(t_loc(), 'a0000000-0000-4000-8000-000000000072', '{}', '{"qty":10,"unit":"l"}', jsonb_build_array(jsonb_build_object('item', t_bol(), 'qty', 10))) ->> 'already')::boolean and t_hand() = 10, 'M6 a new batch sent twice is made once');
-- a failure half way writes nothing
select t_reset(0); select t_planned(t_sched(1, 'batch', array[t_dow(0)])) is not null;
do $$ begin
  perform stock_batch_make(t_loc(), (select id from production_batches), null, '{"qty":1}', jsonb_build_array(jsonb_build_object('item', t_bol(), 'qty', 10), jsonb_build_object('item', 'f0000000-0000-4000-8000-000000000009', 'qty', -1)));
  raise notice 'FAIL M7'; exception when others then null; end $$;
select t_ok(t_hand() = 0 and (select status from production_batches) = 'PLANNED' and (select count(*) from stock_movements) = 0, 'M7 a stock line that fails leaves the batch waiting and no stock moved');
-- who may
select t_make(null, 1, 'l', 1, 'a0000000-0000-4000-8000-000000000053') ->> 'ok';
select t_ok((select count(*) from production_batches where status = 'COMPLETED' and produced_by_name is null) = 1, 'N1 a staff id of another company is never written as the maker');
select set_config('t.anon', 'false', false), set_config('t.uid', 'a0000000-0000-4000-8000-000000000061', false);
select t_make(null, 1, 'l', 1, null) ->> 'ok';
select t_ok((select count(*) from production_batches where produced_by_name = 'Jo Office') = 1, 'N2 a Back Office login is the maker by name');
select set_config('t.sites', 'b0000000-0000-4000-8000-000000000001', false), set_config('request.jwt.claims', '{"role":"authenticated"}', false);
do $$ begin perform t_make(null, 1, 'l', 1); raise notice 'FAIL N3'; exception when insufficient_privilege then raise notice 'ok   N3 a login that does not reach the site is refused'; end $$;
do $$ begin perform stock_prep_today(t_loc()); raise notice 'FAIL N4'; exception when insufficient_privilege then raise notice 'ok   N4 and cannot read its day'; end $$;
select set_config('t.sites', t_loc()::text, false);
select t_ok((stock_prep_today(t_loc()) ->> 'business_day')::date = t_day(), 'N5 the stock business day');
select t_ok(has_function_privilege('authenticated', 'stock_batch_make(uuid,uuid,jsonb,jsonb,jsonb,uuid,numeric)', 'execute') and not has_function_privilege('anon', 'stock_batch_make(uuid,uuid,jsonb,jsonb,jsonb,uuid,numeric)', 'execute')
  and not has_function_privilege('authenticated', 'stock_prep__made(uuid,date)', 'execute') and not has_function_privilege('authenticated', 'stock_prep_plan_core(uuid,integer,date)', 'execute') and has_function_privilege('service_role', 'stock_prep_plan_core(uuid,integer,date)', 'execute'), 'N6 who may call what');

-- P: units that cannot be read
select t_reset(0); select t_sched(3, 'tub', array[t_dow(0)], 'Tub cook'); select t_sched(5, 'l', array[t_dow(0)]);
select t_ok(t_n('make', 0) = 5 and t_plan() -> 'unreadable' -> 0 ->> 'name' = 'Tub cook' and t_plan() -> 'unreadable' -> 0 ->> 'unit' = 'tub' and jsonb_array_length(t_plan() -> 'unreadable') = 1, 'P1 3 tub is named and never guessed; the 5 l beside it counts');
insert into item_packaging_formats (id, inventory_item_id, qty_in_base, name) values (gen_random_uuid(), t_bol(), 2, 'Tub');
select t_ok(t_n('make', 0) = 11 and t_plan() -> 'unreadable' = '[]'::jsonb, 'P2 a pack named Tub of 2 l makes it readable: 6 l + 5 l');
select t_reset(0); select t_sched(3, 'tub', array[t_dow(0)], 'Tub cook');
select t_ok(t_n('make', 0) = 0 and jsonb_array_length(t_plan() -> 'unreadable') = 1, 'P3 an item with only that cook still has its line, so it is seen');

-- Q: the run out alert, example A with one prep day (today covers today and tomorrow)
select set_config('t.role', 'service_role', false);
create or replace function t_alert() returns jsonb language sql as $$ select stock_prep_runouts(array[t_loc()]) -> (t_loc()::text) -> 'rows' -> 0 $$;
select t_reset(0); insert into t_fc values (t_bol(), 0, 10), (t_bol(), 1, 10);
select t_ok((t_alert() ->> 'runs_out_k')::int = 0 and (t_alert() ->> 'make_today')::numeric = 10, 'Q1 example A before: runs out today, make 10 l');
select t_make(null, 10, 'l', 10) ->> 'ok';
select t_ok((t_alert() ->> 'runs_out_k')::int = 1 and (t_alert() ->> 'make_today')::numeric = 0 and (t_alert() ->> 'done_today')::numeric = 0 and (t_alert() ->> 'short_tomorrow')::numeric = 0, 'Q2 example A after: runs out tomorrow, nothing to make today, tomorrow''s batch covers it');
insert into stock_prep_rules (location_id, recipe_id, lead_days, prep_days) values (t_loc(), 'a0000000-0000-4000-8000-000000000021', 0, array[t_dow(0)]);
select t_ok((t_alert() ->> 'runs_out_k')::int = 1 and (t_alert() ->> 'make_today')::numeric = 10, 'Q3 the same with today the only prep day: the alert still asks for the second batch today (the frozen amount hid it)');
\echo ALERT_JSON
select t_alert();

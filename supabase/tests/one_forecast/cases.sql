\set ON_ERROR_STOP 1
set client_min_messages = notice;
select set_config('t.sites', t_loc()::text, false), set_config('t.anon', 'true', false), set_config('t.uid', 'a0000000-0000-4000-8000-000000000061', false);

-- A made up site: 8 weeks of sales, 1,000 a day plus 100 for each weekday number, 10 Lasagne a day.
create function t_fc(p jsonb) returns jsonb language sql as $$ select p - 'why' $$;
create function t_new() returns jsonb language sql as $$ select stock_forecast_plan_core(t_loc(), t_day(), 7) $$;
create function t_old() returns jsonb language sql as $$ select t_fc_was(t_loc(), t_day(), 7) $$;
create function t_ai(k int) returns numeric language sql as $$ select (forecast__ai(t_loc(), t_day(k), t_day(k)) -> to_char(t_day(k), 'YYYY-MM-DD') ->> 'amount')::numeric $$;
create function t_save_ai() returns void language sql as $$
  insert into wf_sales_forecast (location_id, org_id, forecast_date, amount)
  select t_loc(), 'a0000000-0000-4000-8000-0000000000aa', t_day(k), t_ai(k) from generate_series(0, 6) k
  on conflict (location_id, forecast_date) do update set amount = excluded.amount $$;
create function t_okd(c boolean, what text, d jsonb) returns void language plpgsql as $$ begin raise notice '%', case when c is true then 'ok   ' || what else 'FAIL ' || what || ' | ' || coalesce(left(d::text, 600), 'null') end; end $$;

delete from wf_sales_forecast; delete from sales_day_sums; delete from stock_forecast_seed;
insert into menu_items (id, location_id, name) values ('m-las', t_loc()::text, 'Lasagne') on conflict do nothing;
insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, qty, net)
select t_loc(), t_day() - g, 'm-las', 'dine-in', 10, 1000 + 100 * extract(dow from t_day() - g) from generate_series(1, 56) g;

select t_okd((select bool_and(d ->> 'source' = 'ai' and (d ->> 'amount')::numeric = t_ai((d ->> 'k')::int)) from jsonb_array_elements(t_new() -> 'days') d),
  'C1 no forecast set: every day plans on the AI forecast, and says so', t_new() -> 'days');
select t_okd(t_ai(0) = 1000 + 100 * extract(dow from t_day()), 'C1b the AI forecast of a steady site is its steady day', to_jsonb(t_ai(0)));
select t_save_ai();
create temp table t_was_plan as select t_old() as p;
delete from wf_sales_forecast;
select t_okd(t_new() -> 'menu' = (select p -> 'menu' from t_was_plan) and t_new() -> 'stock' = (select p -> 'stock' from t_was_plan),
  'C2 the items and stock planned on the AI forecast are what they were with that forecast typed in', t_new() -> 'menu');
insert into wf_sales_forecast (location_id, org_id, forecast_date, amount) values (t_loc(), 'a0000000-0000-4000-8000-0000000000aa', t_day(2), 5000);
select t_okd((t_new() -> 'days' -> 2 ->> 'source') = 'saved' and (t_new() -> 'days' -> 2 ->> 'amount')::numeric = 5000 and (t_new() -> 'days' -> 1 ->> 'source') = 'ai',
  'C3 a saved day wins, the days around it stay on the AI forecast', t_new() -> 'days');
select t_save_ai();
select t_okd(t_fc(t_new()) = t_fc(t_old()), 'C4 every day saved: the answer is word for word what it was', t_new() -> 'days');
delete from wf_sales_forecast; delete from sales_day_sums;
select t_okd(t_fc(t_new()) = t_fc(t_old()) and (t_new() -> 'days' -> 0 ->> 'source') = 'none', 'C5 no sales and no forecast: nothing, as before', t_new() -> 'days');

-- forecast__days: each day's forecast, where it came from, both figures, the actual
insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, qty, net)
select t_loc(), t_day() - g, 'm-las', 'dine-in', 10, 1000 + 100 * extract(dow from t_day() - g) from generate_series(1, 56) g;
insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, qty, net) values (t_loc(), t_day(), 'm-las', 'dine-in', 3, 123.456);
insert into wf_sales_forecast (location_id, org_id, forecast_date, amount, reason, reason_note, edited_by_name) values (t_loc(), 'a0000000-0000-4000-8000-0000000000aa', t_day(1), 2500, 'event', 'Match day', 'Jo Office');
create temp table t_d as select forecast__days(t_loc(), t_day(-1), t_day(2)) as a;
select t_okd((select a -> 'days' -> 2 from t_d) @> '{"source": "saved", "forecast": 2500, "saved": 2500, "reason": "event", "reason_note": "Match day", "edited_by_name": "Jo Office"}'
         and ((select a -> 'days' -> 2 ->> 'ai' from t_d))::numeric = t_ai(1),
  'D1 a saved day: the saved figure, its reason, who set it, and the AI figure beside it', (select a from t_d));
select t_okd((select a -> 'days' -> 3 ->> 'source' from t_d) = 'ai' and (select (a -> 'days' -> 3 ->> 'forecast')::numeric from t_d) = t_ai(2) and (select a -> 'days' -> 3 -> 'saved' from t_d) = 'null'::jsonb,
  'D2 a day with none saved: the AI figure is the forecast', (select a from t_d));
select t_okd((select (a -> 'days' -> 0 ->> 'actual')::numeric from t_d) = 1000 + 100 * extract(dow from t_day(-1)) and (select (a -> 'days' -> 1 ->> 'actual')::numeric from t_d) = 123.46
         and (select a -> 'days' -> 2 -> 'actual' from t_d) = 'null'::jsonb and (select a ->> 'today' from t_d) = to_char(t_day(), 'YYYY-MM-DD'),
  'D3 actual net sales for yesterday and today so far, none for tomorrow', (select a from t_d));
select t_okd((select count(*) from jsonb_array_elements((forecast__days(t_loc(), t_day(-400), t_day()) -> 'days'))) = 401, 'D4 400 days back is allowed', null);
do $$ begin perform forecast__days(t_loc(), t_day(-401), t_day()); raise notice 'FAIL D5 401 days is refused'; exception when others then raise notice 'ok   D5 401 days is refused'; end $$;

-- who may call what
select t_okd(has_function_privilege('authenticated', 'forecast_days(uuid,date,date)', 'execute') and not has_function_privilege('anon', 'forecast_days(uuid,date,date)', 'execute')
         and not has_function_privilege('authenticated', 'forecast__ai(uuid,date,date)', 'execute') and not has_function_privilege('authenticated', 'forecast__days(uuid,date,date)', 'execute')
         and not has_function_privilege('authenticated', 'forecast_days_many(uuid[],date,date)', 'execute') and has_function_privilege('service_role', 'forecast_days_many(uuid[],date,date)', 'execute')
         and not has_function_privilege('authenticated', 'stock_forecast_plan_core(uuid,date,integer)', 'execute'),
  'G1 a signed in person may read one site through the check; the inner parts and many sites are the server''s', null);
select t_okd(forecast_days(t_loc(), t_day(), t_day(1)) = forecast__days(t_loc(), t_day(), t_day(1)), 'G2 forecast_days is forecast__days after the check', null);
do $$ begin perform forecast_days_many(array[t_loc()], current_date, current_date); raise notice 'FAIL G3 many sites refuses a signed in person'; exception when insufficient_privilege then raise notice 'ok   G3 many sites refuses a signed in person'; end $$;
select set_config('t.role', 'service_role', false);
select t_okd(forecast_days_many(array[t_loc(), t_loc(), 'b0000000-0000-4000-8000-000000000999'::uuid], t_day(), t_day(1)) = jsonb_build_object(t_loc()::text, forecast__days(t_loc(), t_day(), t_day(1))),
  'G4 the server reads many sites; a site that cannot be read is left out, the rest come back', forecast_days_many(array[t_loc()], t_day(), t_day(1)));
select set_config('t.role', '', false);

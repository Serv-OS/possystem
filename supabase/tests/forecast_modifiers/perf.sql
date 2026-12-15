-- supabase/tests/forecast_modifiers/perf.sql: the cost on busy sites. psql -v N=<checks a day>.
-- Each busy site: 57 days x N checks, 3 lines a check from 61 items (Margheritas carry Vegan cheese or No
-- cheese now and then, so the option rules are read too), 20 add ons with recipes, a batch made item.
--   L4 'every'   0 to 3 add ons a line, any of the 20, three order types: nearly every item, order type
--                and add on every day (the worst case for the count)
--   L7 'typical' a third of lines with one add on, from 3 the item is known for; two order types
-- Prints PERF|what|milliseconds or count.
\set L4 '''a4000000-0000-4000-8000-000000000004'''
\set L7 '''a7000000-0000-4000-8000-000000000007'''
create function rig.busy_site(p_loc uuid, p_name text, p_n integer, p_typical boolean) returns void language plpgsql as $$
declare
  i integer;
begin
  perform rig.build_site(p_loc, p_name);
  for i in 1 .. 60 loop
    perform rig.recipe(p_loc, 'R d' || i, 'DISH', null, 1, 'each', array[['Flour', '2', 'oz', ''], ['Shred mozzarella', '3', 'oz', ''], ['Tomatoes', '1', 'oz', 'takeaway']]);
    perform rig.dish(p_loc, 'm-d' || i, 'Dish ' || i, 'R d' || i);
  end loop;
  for i in 1 .. 20 loop
    perform rig.recipe(p_loc, 'R a' || i, 'DISH', null, 1, 'each', array[['Garlic', '0.5', 'oz', '']]);
    perform rig.dish(p_loc, 'm-a' || i, 'Add on ' || i, 'R a' || i);
  end loop;
  insert into public.closed_checks (id, location_id, closed_at, items, order_type, voided, status)
  select left(p_loc::text, 2) || '-' || g.d || '-' || g.i, p_loc::text,
         ((public.stock_co__today(p_loc) - g.d) + time '11:00' + (g.i % 600) * interval '1 minute') at time zone 'Europe/London',
         (select jsonb_agg(jsonb_build_object('uid', g.d || '-' || g.i || '-' || j.j, 'id', x.mid, 'itemId', x.mid, 'qty', 1 + (x.h % 7 = 0)::integer, 'price', 10,
                                              'mods', (select coalesce(jsonb_agg(case when x.mid = 'm-marg' and y.hm % 3 = 0 then rig.m(case when y.hm % 2 = 0 then 'vegan' else 'nocheese' end)
                                                                                      else jsonb_build_object('id', 'opt-a' || y.a, 'name', 'Add on', 'price', 1, 'itemId', 'm-a' || y.a) end), '[]'::jsonb)
                                                         from generate_series(1, case when not p_typical then (x.h / 10) % 4
                                                                                      when (x.h / 10) % 20 = 0 then 2 when (x.h / 10) % 3 = 0 then 1 else 0 end) m
                                                        cross join lateral (select abs(hashtext(x.h || '-' || m)) as hm) y0
                                                        cross join lateral (select y0.hm, case when p_typical then 1 + (x.dn * 3 + y0.hm % 3) % 20 else 1 + y0.hm % 20 end as a) y)))
            from generate_series(1, 3) j(j)
           cross join lateral (select abs(hashtext(g.d || '-' || g.i || '-' || j.j)) as h) hh
           cross join lateral (select hh.h, 1 + hh.h % 60 as dn, case when hh.h % 10 = 0 then 'm-marg' else 'm-d' || (1 + hh.h % 60) end as mid) x),
         case when p_typical then (array['dine-in', 'takeaway'])[1 + (g.i % 3 = 0)::integer] else (array['dine-in', 'takeaway', 'delivery'])[1 + g.i % 3] end,
         false, 'closed'
    from generate_series(1, 57) gd(d) cross join generate_series(1, p_n) gi(i)
   cross join lateral (select gd.d, gi.i) g;
  perform rig.sales_days(p_loc);
end $$;

select rig.busy_site(:L4, 'Busy, every add on', :N, false), rig.busy_site(:L7, 'Busy, typical', :N, true);
analyze;

select 'PERF|checks at each busy site|' || count(*) from closed_checks where location_id = :L4::text;

-- the worst case
select clock_timestamp() as t0 \gset
select public._stock_forecast_addons_catch_up(:L4);
select 'PERF|every: count its 57 days (the fill, one site), ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000);
analyze stock_forecast_addon_days;
select 'PERF|every: rows for 57 days (items, add ons, sets of add ons)|' || count(*) filter (where kind = 'p') || ', ' || count(*) filter (where kind = 'u') || ', ' || count(*) filter (where kind = 's') from stock_forecast_addon_days where location_id = :L4;
select clock_timestamp() as t0 \gset
select public._stock_forecast_addons_catch_up(:L4);
select 'PERF|every: the hourly catch up of one counted site (2 days), ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000);
select stock_forecast_plan_core(:L4, null, 14) is not null, stock_forecast_plan_core_was(:L4, null, 14) is not null;
select clock_timestamp() as t0 \gset
select sum(length(z.p::text)) from generate_series(1, 5) g cross join lateral (select stock_forecast_plan_core_was(:L4, null, 14 + 0 * g) as p offset 0) z;
select 'PERF|every: the old forecast, 14 days, one call, ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000 / 5);
select clock_timestamp() as t0 \gset
select sum(length(z.p::text)) from generate_series(1, 5) g cross join lateral (select stock_forecast_plan_core(:L4, null, 14 + 0 * g) as p offset 0) z;
select 'PERF|every: the new forecast, 14 days, one call, ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000 / 5);
select clock_timestamp() as t0 \gset
select sum(length(z.p::text)) from generate_series(1, 50) g cross join lateral (select stock_prep_plan_core(:L4, 7 + 0 * g, null) as p offset 0) z;
select 'PERF|every: the prep plan 50 times (the run out job for 50 such sites), ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000);
select clock_timestamp() as t0 \gset
select sum(length(z.p::text)) from generate_series(1, 50) g cross join lateral (select stock_prep_plan_core_was(:L4, 7 + 0 * g, null) as p offset 0) z;
select 'PERF|every: the same 50 with the old forecast, ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000);

-- the typical site
select clock_timestamp() as t0 \gset
select public._stock_forecast_addons_catch_up(:L7);
select 'PERF|typical: count its 57 days (the fill, one site), ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000);
analyze stock_forecast_addon_days;
select 'PERF|typical: rows for 57 days (items, add ons, sets of add ons)|' || count(*) filter (where kind = 'p') || ', ' || count(*) filter (where kind = 'u') || ', ' || count(*) filter (where kind = 's') from stock_forecast_addon_days where location_id = :L7;
select stock_forecast_plan_core(:L7, null, 14) is not null, stock_forecast_plan_core_was(:L7, null, 14) is not null;
select clock_timestamp() as t0 \gset
select sum(length(z.p::text)) from generate_series(1, 5) g cross join lateral (select stock_forecast_plan_core_was(:L7, null, 14 + 0 * g) as p offset 0) z;
select 'PERF|typical: the old forecast, 14 days, one call, ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000 / 5);
select clock_timestamp() as t0 \gset
select sum(length(z.p::text)) from generate_series(1, 5) g cross join lateral (select stock_forecast_plan_core(:L7, null, 14 + 0 * g) as p offset 0) z;
select 'PERF|typical: the new forecast, 14 days, one call, ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000 / 5);
select clock_timestamp() as t0 \gset
select sum(length(z.p::text)) from generate_series(1, 50) g cross join lateral (select stock_prep_plan_core(:L7, 7 + 0 * g, null) as p offset 0) z;
select 'PERF|typical: the prep plan 50 times (the run out job for 50 such sites), ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000);
select clock_timestamp() as t0 \gset
select sum(length(z.p::text)) from generate_series(1, 50) g cross join lateral (select stock_prep_plan_core_was(:L7, 7 + 0 * g, null) as p offset 0) z;
select 'PERF|typical: the same 50 with the old forecast, ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000);
select 'PERF|typical: add on rows in Items by day; stock rows with an add on part|' || (select count(*) from jsonb_array_elements(stock_forecast_plan_core(:L7, null, 14) -> 'menu') m where (m ->> 'add_on')::boolean)
       || '; ' || (select count(*) from jsonb_array_elements(stock_forecast_plan_core(:L7, null, 14) -> 'stock') s where s ? 'add_ons');

select clock_timestamp() as t0 \gset
call public.stock_forecast_addons_run();
select 'PERF|the hourly job over every site (steady), ms|' || round(extract(epoch from clock_timestamp() - :'t0'::timestamptz) * 1000);

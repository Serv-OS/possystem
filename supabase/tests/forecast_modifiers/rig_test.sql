-- supabase/tests/forecast_modifiers/rig_test.sql: the proof of 20270127a on the rig, after the migration ran
-- (its fill counted L1, L2 and L3). Every line it prints is RES|case|t or f|detail. Cases that change data
-- are rolled back, except section G, which is last.
\set L1 '''a1000000-0000-4000-8000-000000000001'''
\set L2 '''a2000000-0000-4000-8000-000000000002'''
\set L3 '''a3000000-0000-4000-8000-000000000003'''
\set OWNER '''{"role":"authenticated","sub":"10000000-0000-4000-8000-00000000000a"}'''

create function rig.k(p jsonb, p_day date) returns integer language sql as $$
  select (d ->> 'k')::integer from jsonb_array_elements(p -> 'days') d where (d ->> 'day')::date = p_day $$;
create function rig.mq(p jsonb, p_mid text, p_add boolean, p_k integer) returns numeric language sql as $$
  select coalesce(sum((m -> 'by_day' ->> p_k::text)::numeric), 0) from jsonb_array_elements(p -> 'menu') m
   where m ->> 'menu_item_id' = p_mid and coalesce((m ->> 'add_on')::boolean, false) = p_add $$;
create function rig.mrow(p jsonb, p_mid text, p_add boolean) returns jsonb language sql as $$
  select m from jsonb_array_elements(p -> 'menu') m where m ->> 'menu_item_id' = p_mid and coalesce((m ->> 'add_on')::boolean, false) = p_add $$;
create function rig.sq(p jsonb, p_name text, p_key text, p_k integer) returns numeric language sql as $$
  select coalesce((select (s -> p_key ->> p_k::text)::numeric from jsonb_array_elements(p -> 'stock') s where s ->> 'name' = p_name), 0) $$;
create function rig.strip(p jsonb) returns jsonb language sql as $$ select p #- '{basis,add_ons}' #- '{basis,add_on_days}' $$;
create function rig.sdesc(p jsonb, p_k integer) returns text language sql as $$
  select string_agg((s ->> 'name') || ' ' || coalesce(s -> 'direct' ->> p_k::text, '-') || coalesce(' (add ons ' || (s -> 'add_ons' ->> p_k::text) || ')', ''), ', ' order by s ->> 'name')
    from jsonb_array_elements(p -> 'stock') s $$;
-- what the sale took for a site's orders of business days p_from to p_to (the drainer's own call, each order
-- under its own order type, none or a blank one as the sale passes it), x p_w: { item id: base qty }
create function rig.take(p_loc uuid, p_from date, p_to date, p_w numeric default 1) returns jsonb language sql as $$
  select jsonb_object_agg(z.item, z.q) from (
    select x.inventory_item_id::text as item, sum(x.qty_base) * p_w as q
      from public.closed_checks c cross join lateral public.stock_explode(p_loc, c.items, c.order_type, 'qty') x
     where c.location_id = p_loc::text and not coalesce(c.voided, false) and left(c.id, 5) <> 'demo-'
       and (c.closed_at at time zone 'Europe/London' - interval '6 hours')::date between p_from and p_to
     group by 1) z $$;
-- every stock item of a plan on day p_k against such a take, to 4 places: the ones that differ (null: none)
create function rig.take_gap(p_plan jsonb, p_k integer, p_take jsonb) returns text language sql as $$
  with f as (select s ->> 'inventory_item_id' as item, coalesce((s -> 'direct' ->> p_k::text)::numeric, 0) as q
               from jsonb_array_elements(p_plan -> 'stock') s),
       t as (select x.key as item, round(x.value::text::numeric, 4) as q from jsonb_each(coalesce(p_take, '{}')) x)
  select string_agg(coalesce(i.name, item) || ' forecast ' || coalesce(f.q, 0) || ' sale ' || coalesce(t.q, 0), ', ' order by coalesce(i.name, item))
    from f full join t using (item) left join inventory_items i on i.id::text = item
   where coalesce(f.q, 0) <> coalesce(t.q, 0) $$;
-- every stock item on every day where the need now, less its 'add_ons', is not the need before 20270127a
-- (direct and via each way, to 4 places): null when 'add_ons' holds every bit the add ons add
create function rig.addon_gap(p_new jsonb, p_was jsonb) returns text language sql as $$
  with n as (select s ->> 'inventory_item_id' as item, s ->> 'name' as name, d.k,
                    coalesce((s -> 'direct' ->> d.k)::numeric, 0) + coalesce((s -> 'via' ->> d.k)::numeric, 0) as t,
                    coalesce((s -> 'add_ons' ->> d.k)::numeric, 0) as a
               from jsonb_array_elements(p_new -> 'stock') s cross join lateral (select x ->> 'k' as k from jsonb_array_elements(p_new -> 'days') x) d),
       w as (select s ->> 'inventory_item_id' as item, s ->> 'name' as name, d.k,
                    coalesce((s -> 'direct' ->> d.k)::numeric, 0) + coalesce((s -> 'via' ->> d.k)::numeric, 0) as t
               from jsonb_array_elements(p_was -> 'stock') s cross join lateral (select x ->> 'k' as k from jsonb_array_elements(p_was -> 'days') x) d)
  select string_agg(coalesce(n.name, w.name) || ' day ' || k || ': ' || coalesce(n.t, 0) || ' less add ons ' || coalesce(n.a, 0) || ', was ' || coalesce(w.t, 0), '; ' order by coalesce(n.name, w.name), k)
    from n full join w using (item, k)
   where abs(coalesce(n.t, 0) - coalesce(n.a, 0) - coalesce(w.t, 0)) > 0.0005 $$;

-- ---------------------------------------------------------------------------------------------
-- A. The fill: what the add on count holds
-- ---------------------------------------------------------------------------------------------
select rig.res('A1 the fill counted 57 days at each of the three sites',
  (select count(*) from stock_forecast_addon_built b where b.location_id in (:L1, :L2, :L3)) = 171
  and (select min(b.business_day) from stock_forecast_addon_built b where b.location_id = :L1) = stock_co__today(:L1) - 57
  and (select max(b.business_day) from stock_forecast_addon_built b where b.location_id = :L1) = stock_co__today(:L1) - 1,
  (select count(*) from stock_forecast_addon_built b where b.location_id in (:L1, :L2, :L3))::text);
select rig.res('A2 last Friday at L1: 60 Margheritas; the voided check, the demo check and the voided line are left out',
  (select a.qty from stock_forecast_addon_days a where a.location_id = :L1 and a.business_day = rig.last_dow(stock_co__today(:L1), 5)
      and a.menu_item_id = 'm-marg' and a.kind = 'p') = 60,
  (select string_agg(a.kind || ' ' || a.key || ' x ' || a.qty, '; ' order by a.kind, a.key) from stock_forecast_addon_days a
    where a.location_id = :L1 and a.business_day = rig.last_dow(stock_co__today(:L1), 5)));
select rig.res('A3 its add ons as units: 18 Extra mozzarella (not the 10 removed, not the 3 notes naming it), 5 of an old topping',
  (select jsonb_object_agg(a.key, a.qty) from stock_forecast_addon_days a
    where a.location_id = :L1 and a.business_day = rig.last_dow(stock_co__today(:L1), 5) and a.kind = 'u')
  = '{"m-xmozz": 18, "m-oldtop": 5}'::jsonb, '');
select rig.res('A4 its sets of add ons, for the option rules: 18 Extra mozzarella, 3 a note naming an item, 5 an old topping; none for plain lines',
  (select jsonb_object_agg(a.sig::text, a.qty) from stock_forecast_addon_days a
    where a.location_id = :L1 and a.business_day = rig.last_dow(stock_co__today(:L1), 5) and a.kind = 's')
  = jsonb_build_object('[{"i": "m-xmozz", "k": "m-xmozz", "q": 1, "x": false}]', 18,
                       '[{"i": "m-xmozz", "k": "m-xmozz", "q": 1, "x": true}]', 3,
                       '[{"i": "m-oldtop", "k": "m-oldtop", "q": 1, "x": false}]', 5)
  and exists (select 1 from stock_forecast_addon_days a where a.location_id = :L1 and a.kind = 's' and a.qty = 5
               and a.sig = '[{"i": "m-vegan", "k": "m-vegan", "q": 1, "x": false}, {"i": null, "k": "opt-nocheese", "q": 1, "x": false}]'::jsonb),
  'a line with Vegan cheese and No cheese keeps both, sorted; No cheese has no item');

-- ---------------------------------------------------------------------------------------------
-- B. The worked example: Margherita sold 100 times on Fridays, 30 with Extra mozzarella (2 oz Shred mozzarella)
-- ---------------------------------------------------------------------------------------------
create temp table p1 as
select stock_forecast_plan_core(:L1, null, 14) as p, stock_forecast_plan_core_was(:L1, null, 14) as w,
       rig.next_dow(stock_co__today(:L1), 5) as fri, rig.next_dow(stock_co__today(:L1), 1) as mon, rig.next_dow(stock_co__today(:L1), 3) as wed;
select rig.res('B1 the next Friday: 100 Margheritas, as before',
  rig.mq(p, 'm-marg', false, rig.k(p, fri)) = 100 and rig.mq(w, 'm-marg', false, rig.k(w, fri)) = 100, rig.mrow(p, 'm-marg', false)::text) from p1;
select rig.res('B2 the next Friday: 30 Extra mozzarella, listed as an add on with a recipe',
  rig.mq(p, 'm-xmozz', true, rig.k(p, fri)) = 30 and rig.mrow(p, 'm-xmozz', true) ->> 'name' = 'Extra mozzarella'
  and (rig.mrow(p, 'm-xmozz', true) ->> 'has_recipe')::boolean and rig.mrow(w, 'm-xmozz', true) is null,
  rig.mrow(p, 'm-xmozz', true)::text) from p1;
select rig.res('B3 Shred mozzarella on the Friday: 460 oz, 60 oz more than the old forecast (400 oz)',
  rig.sq(p, 'Shred mozzarella', 'direct', rig.k(p, fri)) = 460 and rig.sq(w, 'Shred mozzarella', 'direct', rig.k(w, fri)) = 400,
  rig.sdesc(p, rig.k(p, fri))) from p1;
select rig.res('B4 of which 60 oz from add ons',
  rig.sq(p, 'Shred mozzarella', 'add_ons', rig.k(p, fri)) = 60, '') from p1;
select rig.res('B5 a removed add on and an instruction count nothing (not 43 Extra mozzarella, not 486 oz)',
  rig.mq(p, 'm-xmozz', true, rig.k(p, fri)) = 30 and rig.sq(p, 'Shred mozzarella', 'direct', rig.k(p, fri)) = 460, '') from p1;
select rig.res('B6 an add on taken off the menu is not planned, the same rule as an item',
  rig.mrow(p, 'm-oldtop', true) is null and rig.mrow(p, 'm-oldtop', false) is null, '') from p1;
select rig.res('B7 the Monday shape: 50 Margheritas and no Extra mozzarella (none were picked on Mondays)',
  rig.mq(p, 'm-marg', false, rig.k(p, mon)) = 50 and rig.mq(p, 'm-xmozz', true, rig.k(p, mon)) = 0
  and rig.sq(p, 'Shred mozzarella', 'direct', rig.k(p, mon)) = 200, rig.sdesc(p, rig.k(p, mon))) from p1;
select rig.res('B8 what it says it is worked out from: add ons counted, 4 trading days counted',
  (p -> 'basis' ->> 'add_ons')::boolean and (p -> 'basis' ->> 'add_on_days')::integer = 4 and not (w -> 'basis' ->> 'add_ons')::boolean,
  (p -> 'basis')::text) from p1;
select rig.res('B9 made items still follow: Flour for the dough balls on the Friday is 500 oz, as before',
  rig.sq(p, 'Flour', 'via', rig.k(p, fri)) = 500 and rig.sq(w, 'Flour', 'via', rig.k(w, fri)) = 500, '') from p1;

-- ---------------------------------------------------------------------------------------------
-- C. Option rules: last Wednesday 40 Margheritas: 10 Vegan cheese (replace), 5 No cheese (remove), 5 both, 20 plain
-- ---------------------------------------------------------------------------------------------
select rig.res('C1 the next Wednesday: 40 Margheritas, 15 Vegan cheese picked (an add on); No cheese has no item so is not listed',
  rig.mq(p, 'm-marg', false, rig.k(p, wed)) = 40 and rig.mq(p, 'm-vegan', true, rig.k(p, wed)) = 15
  and not exists (select 1 from jsonb_array_elements(p -> 'menu') m where m ->> 'menu_item_id' = 'opt-nocheese'),
  rig.mrow(p, 'm-vegan', true)::text) from p1;
select rig.res('C2 the replace rule swaps the ingredient: Shred mozzarella 80 oz (20 plain lines), Vegan cheese 40 oz (10 lines x 4 oz)',
  rig.sq(p, 'Shred mozzarella', 'direct', rig.k(p, wed)) = 80 and rig.sq(p, 'Vegan cheese', 'direct', rig.k(p, wed)) = 40
  and rig.sq(w, 'Shred mozzarella', 'direct', rig.k(w, wed)) = 160 and rig.sq(w, 'Vegan cheese', 'direct', rig.k(w, wed)) = 0,
  rig.sdesc(p, rig.k(p, wed))) from p1;
select rig.res('C3 a rule add on does not also take its own recipe (5 oz Vegan cheese and a Sticker): no Sticker',
  rig.sq(p, 'Sticker', 'direct', rig.k(p, wed)) = 0, '') from p1;
select rig.res('C4 remove wins over replace on one line; add ons say Shred mozzarella -80 oz, Vegan cheese +40 oz',
  rig.sq(p, 'Shred mozzarella', 'add_ons', rig.k(p, wed)) = -80 and rig.sq(p, 'Vegan cheese', 'add_ons', rig.k(p, wed)) = 40, '') from p1;
select rig.res('C5 the Wednesday is exactly what the sale took last Wednesday, item by item',
  not exists (select 1 from (select s ->> 'inventory_item_id' as item, (s -> 'direct' ->> rig.k(p, wed)::text)::numeric as q
                               from p1, jsonb_array_elements(p1.p -> 'stock') s) f
               full join (select x.item::text as item, round(x.q, 4) as q from rig.sale_takes(:L1, rig.last_dow(stock_co__today(:L1), 3)) x) t using (item)
              where coalesce(f.q, 0) <> coalesce(t.q, 0)),
  (select string_agg(i.name || ' ' || round(x.q, 4), ', ' order by i.name) from rig.sale_takes(:L1, rig.last_dow(stock_co__today(:L1), 3)) x join inventory_items i on i.id = x.item));

-- ---------------------------------------------------------------------------------------------
-- D. The exact replay: L2's last Thursday (150 mixed orders) against the sale take off, check by check
-- ---------------------------------------------------------------------------------------------
create temp table p2 as
select stock_forecast_plan_core(:L2, null, 14) as p, stock_forecast_plan_core_was(:L2, null, 14) as w,
       rig.last_dow(stock_co__today(:L2), 4) as d, rig.next_dow(stock_co__today(:L2), 4) as thu;
create temp table d2_takes as
select x.item::text as item, i.name, round(x.q, 4) as q from p2, rig.sale_takes(:L2, p2.d) x join inventory_items i on i.id = x.item;
create temp table d2_fc as
select s ->> 'inventory_item_id' as item, s ->> 'name' as name, coalesce((s -> 'direct' ->> rig.k(p2.p, p2.thu)::text)::numeric, 0) as q
  from p2, jsonb_array_elements(p2.p -> 'stock') s;
select rig.res('D1 every stock item the next Thursday = the sum of what the sale took for each order last Thursday, to 4 places',
  not exists (select 1 from d2_fc f full join d2_takes t using (item) where coalesce(f.q, 0) <> coalesce(t.q, 0))
  and (select count(*) from d2_takes) >= 10,
  (select string_agg(coalesce(f.name, t.name) || ' forecast ' || coalesce(f.q, 0) || ' sale ' || coalesce(t.q, 0), ', ' order by coalesce(f.name, t.name))
     from d2_fc f full join d2_takes t using (item) where coalesce(f.q, 0) <> 0 or coalesce(t.q, 0) <> 0));
select rig.res('D2 without add ons it was not: the old forecast differs from the sale',
  exists (select 1 from p2, jsonb_array_elements(p2.w -> 'stock') s full join d2_takes t on t.item = s ->> 'inventory_item_id'
           where coalesce((s -> 'direct' ->> rig.k(p2.w, p2.thu)::text)::numeric, 0) <> coalesce(t.q, 0)), '');
select rig.res('D3 each add on listed = how many were picked (line qty x add on qty, removed and instructions out)',
  not exists (
    select 1
      from (select public.stock_js_key(md -> 'itemId') as i, sum(public.stock_js_qty(l -> 'qty') * public.stock_js_qty(md -> 'qty')) as n
              from closed_checks c cross join lateral jsonb_array_elements(c.items) l cross join lateral jsonb_array_elements(l -> 'mods') md
             where c.location_id = :L2::text and not public.stock_js_truthy(l -> 'voided') and public.stock_js_truthy(md -> 'itemId')
               and not public.stock_js_truthy(md -> 'removed') and not public.stock_js_truthy(md -> '_instruction')
             group by 1) e
      full join (select m ->> 'menu_item_id' as i, (m -> 'by_day' ->> rig.k(p2.p, p2.thu)::text)::numeric as n
                   from p2, jsonb_array_elements(p2.p -> 'menu') m where (m ->> 'add_on')::boolean) f using (i)
     where coalesce(e.n, 0) <> coalesce(f.n, 0)),
  (select string_agg((m ->> 'name') || ' ' || (m -> 'by_day' ->> rig.k(p2.p, p2.thu)::text), ', ') from p2, jsonb_array_elements(p2.p -> 'menu') m where (m ->> 'add_on')::boolean));
select rig.res('D4 the Garlic dip sold as an item and as an add on are two rows; an add on with no recipe says so; only items are in the no recipe list',
  rig.mrow(p, 'm-dip', false) is not null and rig.mrow(p, 'm-dip', true) is not null
  and not (rig.mrow(p, 'm-napkins', true) ->> 'has_recipe')::boolean
  and (select string_agg(x ->> 'menu_item_id', ',') from jsonb_array_elements(p -> 'no_recipe') x) = 'm-cola',
  (p -> 'no_recipe')::text) from p2;
select rig.res('D5 the prep plan gets the add ons through the forecast: garlic sauce needed the next Thursday = the sale''s garlic sauce',
  (select (r -> 'need' ->> rig.k(p2.p, p2.thu))::numeric from jsonb_array_elements(stock_prep_plan_core(:L2, 7, null) -> 'rows') r where r ->> 'name' = 'Garlic sauce')
    = (select q from d2_takes where name = 'Garlic sauce')
  and (select q from d2_takes where name = 'Garlic sauce') > rig.sq(w, 'Garlic sauce', 'direct', rig.k(w, thu)),
  (select q from d2_takes where name = 'Garlic sauce')::text || ' fl oz, was ' || rig.sq(w, 'Garlic sauce', 'direct', rig.k(w, thu))) from p2;
select rig.res('D6 Garlic, which goes into the garlic sauce made in batches, shows its add on part: 79.2 oz of its 88 oz (0.4 oz for each of the 198 fl oz of garlic sauce add ons take), not blank',
  rig.sq(p, 'Garlic', 'via', rig.k(p, thu)) = 88 and rig.sq(w, 'Garlic', 'via', rig.k(w, thu)) = 8.8
  and rig.sq(p, 'Garlic sauce', 'add_ons', rig.k(p, thu)) = 198 and rig.sq(p, 'Garlic', 'add_ons', rig.k(p, thu)) = 79.2,
  rig.sdesc(p, rig.k(p, thu)) || ' | Garlic add ons ' || rig.sq(p, 'Garlic', 'add_ons', rig.k(p, thu))) from p2;
select rig.res('D7 every stock item, every day, at L1 and L2: the need less its From add ons part = the need before 20270127a (straight and through made items)',
  rig.addon_gap(p, w) is null
  and rig.addon_gap(stock_forecast_plan_core(:L1, null, 14), stock_forecast_plan_core_was(:L1, null, 14)) is null,
  coalesce(rig.addon_gap(p, w), '') || coalesce(rig.addon_gap(stock_forecast_plan_core(:L1, null, 14), stock_forecast_plan_core_was(:L1, null, 14)), '')) from p2;
-- L8 (a young site) and L9 (checks with no order type) also have item mix changes of 20270127a, so their need
-- with no add ons is the same forecast with no add on counts
begin;
create temp table d8 on commit drop as
select l.id, stock_forecast_plan_core(l.id, null, 7) as p
  from (values ('a8000000-0000-4000-8000-000000000008'::uuid), ('a9000000-0000-4000-8000-000000000009'::uuid)) l(id);
delete from stock_forecast_addon_days where location_id in ('a8000000-0000-4000-8000-000000000008', 'a9000000-0000-4000-8000-000000000009');
select rig.res('D8 every stock item, every day, at L8 and L9: the need less its From add ons part = the need with no add ons counted',
  bool_and(rig.addon_gap(d8.p, stock_forecast_plan_core(d8.id, null, 7)) is null)
  and bool_and(jsonb_path_exists(d8.p, '$.stock[*].add_ons')),
  string_agg(rig.addon_gap(d8.p, stock_forecast_plan_core(d8.id, null, 7)), ' | ')) from d8;
rollback;

-- ---------------------------------------------------------------------------------------------
-- E. A site with no add on sales gets exactly the old answer
-- ---------------------------------------------------------------------------------------------
select rig.res('E1 L3 (no add ons, 3 days, 3 order types, made items): the same answer word for word',
  rig.strip(stock_forecast_plan_core(:L3, null, 14)) = rig.strip(stock_forecast_plan_core_was(:L3, null, 14))
  and jsonb_array_length(stock_forecast_plan_core(:L3, null, 14) -> 'stock') > 5,
  (select count(*) from stock_forecast_addon_days a where a.location_id = :L3 and a.kind <> 'p')::text || ' add on rows');
select rig.res('E2 L3 from a later day and for 7 days: the same', rig.strip(stock_forecast_plan_core(:L3, stock_co__today(:L3) + 3, 7)) = rig.strip(stock_forecast_plan_core_was(:L3, stock_co__today(:L3) + 3, 7)), '');
begin;
delete from stock_forecast_addon_days where location_id in (:L1, :L2);
select rig.res('E3 L1 and L2 before their add ons are counted: the same answer as before',
  rig.strip(stock_forecast_plan_core(:L1, null, 14)) = rig.strip(stock_forecast_plan_core_was(:L1, null, 14))
  and rig.strip(stock_forecast_plan_core(:L2, null, 14)) = rig.strip(stock_forecast_plan_core_was(:L2, null, 14)), '');
rollback;

-- ---------------------------------------------------------------------------------------------
-- F. A weekday with no count of its own falls back to every counted day
-- ---------------------------------------------------------------------------------------------
begin;
delete from stock_forecast_addon_days where location_id = :L1 and business_day = rig.last_dow(stock_co__today(:L1), 1);
create temp table p3 on commit drop as select stock_forecast_plan_core(:L1, null, 14) as p, rig.next_dow(stock_co__today(:L1), 1) as mon;
select rig.res('F1 Monday not counted: 50 Margheritas x 30 of 140 = 10.71 Extra mozzarella', rig.mq(p, 'm-xmozz', true, rig.k(p, mon)) = 10.71,
  rig.mq(p, 'm-xmozz', true, rig.k(p, mon))::text) from p3;
rollback;

-- ---------------------------------------------------------------------------------------------
-- H. A young site with a starting mix and only takeaway sales of its own (L8, own weight 0.25). An item with
--    a starting mix row is blended as one item over every order type (0.25 of its own rate, 0.75 of its
--    starting mix), then spread over the order types it sells in here (that weekday, else every trading
--    day), and its add ons go at the rate of each order type, as its own sales do. So for the same orders
--    the plan is what the sale takes. 20 takeaway Margheritas a day of its own, a starting mix of 100 per
--    1,000 of net (20 a day at 200): 20 a day. The item mix before 20270127a said 35 (its own 20 takeaway in
--    full, plus 0.75 of the starting mix as dine in).
-- ---------------------------------------------------------------------------------------------
\set L8 '''a8000000-0000-4000-8000-000000000008'''
create temp table p8 as select stock_forecast_plan_core(:L8, null, 7) as p, stock_forecast_plan_core_was(:L8, null, 7) as w,
                               rig.take(:L8, stock_co__today(:L8) - 1, stock_co__today(:L8) - 1) as t1;
select rig.res('H1 the young site''s Margheritas: 20 a day, 0.25 x 20 of its own + 0.75 x 20 from its starting mix (100 per 1,000 of 200), as the screen says; before 20270127a 35',
  (p -> 'basis' ->> 'own_weight')::numeric = 0.25 and (p -> 'basis' ->> 'seed')::boolean
  and (select bool_and(rig.mq(p, 'm-marg', false, k) = 20 and rig.mq(w, 'm-marg', false, k) = 35) from generate_series(0, 6) k),
  (p -> 'basis')::text || ' ' || rig.mrow(p, 'm-marg', false)::text) from p8;
select rig.res('H2 Extra mozzarella 10 a day, every day: 50% of the 20, as its own sales picked it',
  (select bool_and(rig.mq(p, 'm-xmozz', true, k) = 10) from generate_series(0, 6) k), rig.mrow(p, 'm-xmozz', true)::text) from p8;
select rig.res('H3 Garlic dip 4 a day (20%), Vegan cheese 2 a day (10%)',
  rig.mq(p, 'm-dip', true, 0) = 4 and rig.mq(p, 'm-vegan', true, 0) = 2,
  rig.mrow(p, 'm-dip', true)::text || ' ' || rig.mrow(p, 'm-vegan', true)::text) from p8;
select rig.res('H4 Shred mozzarella 92 oz a day: 80 oz for the Margheritas, 20 oz more for Extra mozzarella, 8 oz less where Vegan cheese replaces it (From add ons 12 oz)',
  rig.sq(p, 'Shred mozzarella', 'direct', 0) = 92 and rig.sq(p, 'Shred mozzarella', 'add_ons', 0) = 12 and rig.sq(p, 'Vegan cheese', 'direct', 0) = 8,
  rig.sdesc(p, 0)) from p8;
select rig.res('H5 the starting mix share goes as takeaway, the only order type it sells in here: 4 dip pots and 4 takeaway lids, one for each dip',
  rig.sq(p, 'Dip pot', 'direct', 0) = 4 and rig.sq(p, 'Takeaway lid', 'direct', 0) = 4, rig.sdesc(p, 0)) from p8;
select rig.res('H6 every stock item, every day = the sale''s take of a day of its orders, to 4 places',
  (select bool_and(rig.take_gap(p, k, t1) is null) from generate_series(0, 6) k) and (select count(*) from jsonb_object_keys(t1)) = 7,
  coalesce(rig.take_gap(p, 0, t1), '')) from p8;
begin;
-- a starting mix of 150 per 1,000 (30 a day at 200): 0.25 x 20 + 0.75 x 30 = 27.5, 1.375 times the orders of a day
update stock_forecast_seed set per_1000 = 150 where location_id = :L8 and menu_item_id = 'm-marg';
create temp table p8s on commit drop as select stock_forecast_plan_core(:L8, null, 7) as p;
select rig.res('H7 a starting mix of 150 per 1,000: 27.5 Margheritas a day (0.25 x 20 of its own + 0.75 x 30), 13.75 Extra mozzarella; every stock item = 1.375 x the sale''s take of a day of its orders',
  (select bool_and(rig.mq(p, 'm-marg', false, k) = 27.5 and rig.mq(p, 'm-xmozz', true, k) = 13.75
                   and rig.take_gap(p, k, rig.take(:L8, stock_co__today(:L8) - 1, stock_co__today(:L8) - 1, 1.375)) is null) from generate_series(0, 6) k),
  rig.mrow(p, 'm-marg', false)::text || ' | ' || coalesce(rig.take_gap(p, 0, rig.take(:L8, stock_co__today(:L8) - 1, stock_co__today(:L8) - 1, 1.375)), '')) from p8s;
rollback;
begin;
-- yesterday 4 plain dine in Margheritas as well: on that weekday (day 6 of 7) it sold 24, 20 takeaway and 4 dine in
select rig.chk(:L8, 'l8-dine-' || i, stock_co__today(:L8) - 1, 'dine-in', jsonb_build_array(rig.line('m-marg', 1, 10))) from generate_series(1, 4) i;
select rig.sales_days(:L8);
select stock_forecast_addons_rebuild(:L8, stock_co__today(:L8) - 1, stock_co__today(:L8) - 1);
create temp table p8b on commit drop as select stock_forecast_plan_core(:L8, null, 7) as p;
select rig.res('H8 4 plain dine in Margheritas yesterday: 24 on that weekday (20 takeaway and 4 dine in, as it sold), 20 on the others; Extra mozzarella 10 every day (the dine in ones had none)',
  rig.mq(p, 'm-marg', false, 6) = 24 and (select bool_and(rig.mq(p, 'm-marg', false, k) = 20) from generate_series(0, 5) k)
  and (select bool_and(rig.mq(p, 'm-xmozz', true, k) = 10) from generate_series(0, 6) k),
  rig.mrow(p, 'm-marg', false)::text || ' | ' || rig.mrow(p, 'm-xmozz', true)::text) from p8b;
select rig.res('H9 on that weekday every stock item = the sale''s take of yesterday''s orders, each under its own order type, to 4 places',
  rig.take_gap(p, 6, rig.take(:L8, stock_co__today(:L8) - 1, stock_co__today(:L8) - 1)) is null,
  coalesce(rig.take_gap(p, 6, rig.take(:L8, stock_co__today(:L8) - 1, stock_co__today(:L8) - 1)), '')) from p8b;
rollback;
begin;
-- the other way: yesterday 1 dine in Margherita with Extra mozzarella
select rig.chk(:L8, 'l8-dine-x', stock_co__today(:L8) - 1, 'dine-in', jsonb_build_array(rig.line('m-marg', 1, 10, jsonb_build_array(rig.m('xm')))));
select rig.sales_days(:L8);
select stock_forecast_addons_rebuild(:L8, stock_co__today(:L8) - 1, stock_co__today(:L8) - 1);
create temp table p8c on commit drop as select stock_forecast_plan_core(:L8, null, 7) as p;
select rig.res('H10 1 dine in Margherita with Extra mozzarella yesterday: 21 on that weekday with 11 Extra mozzarella (10 takeaway, 1 dine in), 10 on the others; that day every stock item = the sale''s take of yesterday''s orders',
  rig.mq(p, 'm-marg', false, 6) = 21 and rig.mq(p, 'm-xmozz', true, 6) = 11
  and (select bool_and(rig.mq(p, 'm-xmozz', true, k) = 10) from generate_series(0, 5) k)
  and rig.take_gap(p, 6, rig.take(:L8, stock_co__today(:L8) - 1, stock_co__today(:L8) - 1)) is null,
  rig.mrow(p, 'm-xmozz', true)::text || ' | ' || coalesce(rig.take_gap(p, 6, rig.take(:L8, stock_co__today(:L8) - 1, stock_co__today(:L8) - 1)), '')) from p8c;
rollback;
begin;
-- 3 days ago only Cola sold (100, 200 of net), and yesterday 4 of the plain Margheritas were dine in: over its 6
-- trading days the Margherita sold 116 takeaway and 4 dine in, and none on the weekday of 3 days ago (day 4 of 7)
update closed_checks set items = jsonb_build_array(rig.line('m-cola', 5, 2)) where location_id = :L8::text and id like 'l8-3-%';
update closed_checks set order_type = 'dine-in' where location_id = :L8::text and id in ('l8-1-17', 'l8-1-18', 'l8-1-19', 'l8-1-20');
select rig.sales_days(:L8);
select stock_forecast_addons_rebuild(:L8, stock_co__today(:L8) - 7, stock_co__today(:L8) - 1);
create temp table p8d on commit drop as select stock_forecast_plan_core(:L8, null, 7) as p, stock_forecast_plan_core_was(:L8, null, 7) as w;
select rig.res('H11 a weekday with no Margherita of its own: 15 from its starting mix (0.75 x 100 per 1,000 of 200), spread as it sold over every trading day (14.5 takeaway, 0.5 dine in), with 7.5 Extra mozzarella and 3 dips; every stock item = 0.125 x the sale''s take of all its orders',
  (p -> 'basis' ->> 'own_weight')::numeric = 0.25
  and rig.mq(p, 'm-marg', false, 4) = 15 and rig.mq(p, 'm-xmozz', true, 4) = 7.5 and rig.mq(p, 'm-dip', true, 4) = 3
  and rig.take_gap(p, 4, rig.take(:L8, stock_co__today(:L8) - 7, stock_co__today(:L8) - 1, 0.125)) is null,
  rig.mrow(p, 'm-marg', false)::text || ' | ' || coalesce(rig.take_gap(p, 4, rig.take(:L8, stock_co__today(:L8) - 7, stock_co__today(:L8) - 1, 0.125)), '')) from p8d;
select rig.res('H12 an item the starting mix never had goes at the site''s own figure from its first sale, as before: 100 Cola on that weekday',
  rig.mq(p, 'm-cola', false, 4) = 100 and rig.mq(w, 'm-cola', false, 4) = 100, rig.mrow(p, 'm-cola', false)::text) from p8d;
rollback;
begin;
-- a site 3 days in: only its last 3 days of sales are kept (own weight 3/28), and every plan day has a saved
-- forecast of 200. The plan's first 4 days fall on weekdays it has not traded yet (days 0 to 3 of 7). There
-- its own share is not known yet, not 0, so it reads its own sales over every trading day: 20 Margheritas
-- every day, as its own sales and its starting mix both say. Before, those 4 days planned 17.86 (25/28 of
-- the starting mix and nothing of its own).
delete from closed_checks where location_id = :L8::text and (id like 'l8-4-%' or id like 'l8-5-%' or id like 'l8-6-%' or id like 'l8-7-%');
select rig.sales_days(:L8);
select stock_forecast_addons_rebuild(:L8, stock_co__today(:L8) - 7, stock_co__today(:L8) - 1);
insert into wf_sales_forecast (location_id, org_id, forecast_date, amount)
select :L8, rig.org(), stock_co__today(:L8) + k, 200 from generate_series(0, 6) k
on conflict (location_id, forecast_date) do update set amount = excluded.amount;
create temp table p8e on commit drop as select stock_forecast_plan_core(:L8, null, 7) as p, stock_forecast_plan_core_was(:L8, null, 7) as w,
                                               rig.take(:L8, stock_co__today(:L8) - 1, stock_co__today(:L8) - 1) as t1;
select rig.res('H13 3 days in, with 200 saved every day: 20 Margheritas and 10 Extra mozzarella every day, the 4 weekdays not traded yet included (before: 17.86 there); every stock item, every day = the sale''s take of a day of its orders',
  (p -> 'basis' ->> 'own_days')::integer = 3 and (p -> 'basis' ->> 'own_weight')::numeric = 0.107
  and (select bool_and(rig.mq(p, 'm-marg', false, k) = 20 and rig.mq(p, 'm-xmozz', true, k) = 10 and rig.take_gap(p, k, t1) is null) from generate_series(0, 6) k)
  and (select bool_and(rig.mq(w, 'm-marg', false, k) = 17.86) from generate_series(0, 3) k)
  and (select count(*) from jsonb_object_keys(t1)) = 7,
  rig.mrow(p, 'm-marg', false)::text || ' | ' || coalesce(rig.take_gap(p, 0, t1), '')) from p8e;
rollback;
begin;
-- the same 3 days in, with the 4 plain Margheritas of each day sold as 20 Cola instead (the same 200 of net a
-- day): its own sales say 80 Margheritas per 1,000 and its starting mix 100, so 19.57 a day
-- (3/28 x 80 + 25/28 x 100, x 0.2), and an item the starting mix never had goes at its own figure, 20 Cola.
-- Every day plans the same, the weekdays not traded yet included. Before, Cola was 0 there.
delete from closed_checks where location_id = :L8::text and (id like 'l8-4-%' or id like 'l8-5-%' or id like 'l8-6-%' or id like 'l8-7-%');
update closed_checks set items = jsonb_build_array(rig.line('m-cola', 5, 2))
 where location_id = :L8::text and id in (select 'l8-' || k || '-' || i from generate_series(1, 3) k, generate_series(17, 20) i);
select rig.sales_days(:L8);
select stock_forecast_addons_rebuild(:L8, stock_co__today(:L8) - 7, stock_co__today(:L8) - 1);
insert into wf_sales_forecast (location_id, org_id, forecast_date, amount)
select :L8, rig.org(), stock_co__today(:L8) + k, 200 from generate_series(0, 6) k
on conflict (location_id, forecast_date) do update set amount = excluded.amount;
create temp table p8f on commit drop as select stock_forecast_plan_core(:L8, null, 7) as p, stock_forecast_plan_core_was(:L8, null, 7) as w;
select rig.res('H14 3 days in, an item the starting mix never had: 20 Cola every day (before: 0 on the 4 weekdays not traded yet); 19.57 Margheritas every day; every stock item the same every day',
  (select bool_and(rig.mq(p, 'm-cola', false, k) = 20 and rig.mq(p, 'm-marg', false, k) = 19.57) from generate_series(0, 6) k)
  and (select bool_and(rig.mq(w, 'm-cola', false, k) = 0) from generate_series(0, 3) k)
  and (select bool_and(n = 1) from (select count(distinct coalesce(s -> 'direct' ->> k::text, '0')) as n
                                     from jsonb_array_elements(p -> 'stock') s cross join generate_series(0, 6) k group by s ->> 'name') z)
  and jsonb_array_length(p -> 'stock') > 5,
  rig.mrow(p, 'm-cola', false)::text || ' | ' || rig.mrow(p, 'm-marg', false)::text || ' | day 0: ' || rig.sdesc(p, 0) || ' | day 6: ' || rig.sdesc(p, 6)) from p8f;
rollback;

-- ---------------------------------------------------------------------------------------------
-- N. Checks with no order type (L9). The sales day totals keep them as 'unknown'; a sale takes them with no
--    order type, as dine in (stock_norm_order_type of null or a blank), and so does the forecast now. Last
--    Tuesday: 30 with none, 10 blank, 10 dine in, 10 takeaway. A Salad and a Side salad add on each take a
--    plate only dine in takes; a Garlic dip add on takes a lid only takeaway takes.
-- ---------------------------------------------------------------------------------------------
\set L9 '''a9000000-0000-4000-8000-000000000009'''
create temp table p9 as
select stock_forecast_plan_core(:L9, null, 7) as p, stock_forecast_plan_core_was(:L9, null, 7) as w,
       rig.take(:L9, rig.last_dow(stock_co__today(:L9), 2), rig.last_dow(stock_co__today(:L9), 2)) as t, rig.next_dow(stock_co__today(:L9), 2) as tue;
select rig.res('N1 every stock item the next Tuesday = what the sale took last Tuesday, order by order, to 4 places',
  rig.take_gap(p, rig.k(p, tue), t) is null and (select count(*) from jsonb_object_keys(t)) >= 9,
  coalesce(rig.take_gap(p, rig.k(p, tue), t), '') || ' | ' || rig.sdesc(p, rig.k(p, tue))) from p9;
select rig.res('N2 the plates: the 50 Salads and 16 Side salads not sold as takeaway take 66, as the sale did; before 20270127a 20 (none for the 30 checks with no order type)',
  rig.sq(p, 'Plate', 'direct', rig.k(p, tue)) = 66 and (t ->> rig.id(:L9::text, 'Plate')::text)::numeric = 66
  and rig.sq(w, 'Plate', 'direct', rig.k(w, tue)) = 20, rig.sdesc(p, rig.k(p, tue))) from p9;
select rig.res('N3 the items by day are as before, item by item: no order type changes what an item takes, not how many sell',
  (select count(*) from jsonb_array_elements(p -> 'menu') m where not coalesce((m ->> 'add_on')::boolean, false)) = jsonb_array_length(w -> 'menu')
  and not exists (select 1 from jsonb_array_elements(w -> 'menu') m where m is distinct from rig.mrow(p, m ->> 'menu_item_id', false)),
  (select string_agg((m ->> 'name') || ' ' || (m ->> 'total'), ', ') from jsonb_array_elements(p -> 'menu') m)) from p9;
begin;
delete from stock_forecast_addon_days where location_id = :L9;
create temp table p9b on commit drop as select stock_forecast_plan_core(:L9, null, 7) as p, p9.w, p9.tue,
  (select jsonb_object_agg(z.item, z.q)
     from (select x.inventory_item_id::text as item, sum(x.qty_base) as q
             from closed_checks c
            cross join lateral public.stock_explode(:L9, (select jsonb_agg(l - 'mods') from jsonb_array_elements(c.items) l), c.order_type, 'qty') x
            where c.location_id = :L9::text group by 1) z) as t
  from p9;
select rig.res('N4 with no add ons counted: every stock item = the sale''s take of the same orders without their add ons, and only the Plate, which only dine in takes, moved from before (20 to 50)',
  rig.take_gap(p, rig.k(p, tue), t) is null and rig.sq(p, 'Plate', 'direct', rig.k(p, tue)) = 50
  and (select string_agg(coalesce(a.name, b.name), ',')
         from (select s ->> 'inventory_item_id' as item, s ->> 'name' as name, s -> 'direct' as dq, s -> 'via' as vq from jsonb_array_elements(p -> 'stock') s) a
         full join (select s ->> 'inventory_item_id' as item, s ->> 'name' as name, s -> 'direct' as dq, s -> 'via' as vq from jsonb_array_elements(w -> 'stock') s) b using (item)
        where (a.dq, a.vq) is distinct from (b.dq, b.vq)) = 'Plate',
  coalesce(rig.take_gap(p, rig.k(p, tue), t), '') || ' | ' || rig.sdesc(p, rig.k(p, tue))) from p9b;
rollback;

-- ---------------------------------------------------------------------------------------------
-- G. Closed to the browser; the hourly job
-- ---------------------------------------------------------------------------------------------
select rig.res('G1 both tables: row level security on, no grant to anon, authenticated or the service role',
  (select bool_and(c.relrowsecurity) from pg_class c where c.oid in ('public.stock_forecast_addon_days'::regclass, 'public.stock_forecast_addon_built'::regclass))
  and not has_table_privilege('anon', 'public.stock_forecast_addon_days', 'select')
  and not has_table_privilege('authenticated', 'public.stock_forecast_addon_days', 'select')
  and not has_table_privilege('authenticated', 'public.stock_forecast_addon_built', 'select')
  and not has_table_privilege('service_role', 'public.stock_forecast_addon_days', 'select'), '');
select rig.res('G2 the forecast body, the count, the catch up and the job are closed to anon and a signed in login',
  not has_function_privilege('authenticated', 'public.stock_forecast_plan_core(uuid,date,integer)', 'execute')
  and not has_function_privilege('anon', 'public.stock_forecast_plan_core(uuid,date,integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.stock_forecast_addons_rebuild(uuid,date,date)', 'execute')
  and not has_function_privilege('anon', 'public.stock_forecast_addons_rebuild(uuid,date,date)', 'execute')
  and not has_function_privilege('authenticated', 'public._stock_forecast_addons_catch_up(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.stock_forecast_addons_run(integer)', 'execute')
  and (select p.prosecdef and p.provolatile = 's' from pg_proc p where p.oid = 'public.stock_forecast_plan_core(uuid,date,integer)'::regprocedure), '');
begin;
select set_config('request.jwt.claims', :OWNER, true);
do $$ begin perform public.stock_forecast_addons_rebuild('a1000000-0000-4000-8000-000000000001', current_date - 3, current_date - 1);
  raise notice 'RES|G3 a signed in token is refused inside the count too|f|it ran';
exception when others then raise notice 'RES|G3 a signed in token is refused inside the count too|t|%', sqlerrm; end $$;
rollback;
select rig.res('G4 the hourly job: one row, minute 17, the run procedure',
  (select count(*) from cron.job c where c.jobname = 'stock-forecast-addons') = 1
  and (select c.schedule || ' ' || c.command from cron.job c where c.jobname = 'stock-forecast-addons') = '17 * * * * call public.stock_forecast_addons_run();', '');

-- yesterday at L3 gets a late order with Extra mozzarella; a new site gets recipe links; a site with a broken clock
select rig.chk(:L3, 'l3-late', stock_co__today(:L3) - 1, 'dine-in', jsonb_build_array(rig.line('m-marg', 1, 10, jsonb_build_array(rig.m('xm')))), 20);
select rig.build_site('a5000000-0000-4000-8000-000000000005', 'New with recipes');
select rig.chk('a5000000-0000-4000-8000-000000000005', 'l5-1', stock_co__today('a5000000-0000-4000-8000-000000000005') - 30, 'dine-in',
  jsonb_build_array(rig.line('m-marg', 1, 10, jsonb_build_array(rig.m('xm')))));
select rig.build_site('a6000000-0000-4000-8000-000000000006', 'Broken clock');
update venue_clock set timezone = 'Not/A_Zone' where location_id = 'a6000000-0000-4000-8000-000000000006';
create temp table before_run as select location_id, business_day, built_at from stock_forecast_addon_built;
call public.stock_forecast_addons_run();
select rig.res('G5 the run counts the late order at L3 (yesterday is counted again each hour)',
  exists (select 1 from stock_forecast_addon_days a where a.location_id = :L3 and a.business_day = stock_co__today(:L3) - 1
           and a.kind = 'u' and a.key = 'm-xmozz' and a.qty = 1), '');
select rig.res('G6 the run counts the last 2 days again at a counted site and leaves the 55 before alone',
  (select count(*) from stock_forecast_addon_built b join before_run r using (location_id, business_day)
    where b.location_id = :L1 and b.built_at <> r.built_at) = 2, '');
select rig.res('G7 a site that gets recipe links is counted for its last 57 days on the next run',
  (select count(*) from stock_forecast_addon_built b where b.location_id = 'a5000000-0000-4000-8000-000000000005') = 57
  and exists (select 1 from stock_forecast_addon_days a where a.location_id = 'a5000000-0000-4000-8000-000000000005' and a.kind = 'u'), '');
select rig.res('G8 one site that fails (a broken clock) stops no other: nothing counted there, L5 counted',
  not exists (select 1 from stock_forecast_addon_built b where b.location_id = 'a6000000-0000-4000-8000-000000000006')
  and exists (select 1 from stock_forecast_addon_built b where b.location_id = 'a5000000-0000-4000-8000-000000000005'), '');
create temp table before_run2 as select location_id, business_day, built_at from stock_forecast_addon_built;
call public.stock_forecast_addons_run();
select rig.res('G9 run again: the same rows, nothing older than 57 days, every counted site still has 57 days',
  (select count(*) from stock_forecast_addon_built) = (select count(*) from before_run2)
  and (select bool_and(n = 57) from (select count(*) as n from stock_forecast_addon_built group by location_id) z), '');
select rig.res('G10 the forecast still gives the worked example after the runs',
  rig.mq(stock_forecast_plan_core(:L1, null, 14), 'm-xmozz', true, rig.k(stock_forecast_plan_core(:L1, null, 14), rig.next_dow(stock_co__today(:L1), 5))) = 30, '');

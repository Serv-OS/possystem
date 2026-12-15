-- snapshot.sql: harness only (names start ry_). Everything the yield rule can move, written down as text
-- (numeric scale included), so two phases compare to the last digit. run.sh calls
--   select ry_snap_pg('<phase>')      as postgres: the sale rule, the daily cost rows, the forecast, the prep plan
--   select ry_snap_login('<phase>')   as the owner (a signed in login): stock_recipe_cost and stock_plate_costs
create table if not exists ry_snap (phase text not null, kind text not null, key text not null, val text, primary key (phase, kind, key));
grant select, insert, delete on ry_snap to authenticated;

-- baskets beyond one item: a dish with a modifier that has its own recipe, two dishes on one check, a voided line
create table if not exists ry_baskets (loc uuid not null, name text not null, items jsonb not null, primary key (loc, name));
insert into ry_baskets values
  ('7218c716-eeb4-4f96-b284-f3500823595c', 'latte with a flat white modifier', '[{"itemId":"m-latte","qty":2,"uid":"u1","mods":[{"itemId":"m-flat","qty":1}]}]'),
  ('7218c716-eeb4-4f96-b284-f3500823595c', 'burger, soup and a voided board', '[{"itemId":"m-burger","qty":1,"uid":"u1"},{"itemId":"m-soup","qty":2,"uid":"u2"},{"itemId":"m-board","qty":1,"uid":"u3","voided":true}]'),
  ('c3ebfa7f-61b3-4fbc-a192-e7e3949f370e', 'lasagne one with a bread modifier', '[{"itemId":"m-ry-lasagne1","qty":1,"uid":"u1","mods":[{"itemId":"m-bread_949f370e","qty":2}]}]'),
  ('c3ebfa7f-61b3-4fbc-a192-e7e3949f370e', 'lasagne and a latte', '[{"itemId":"m-ry-lasagne","qty":2,"uid":"u1"},{"itemId":"m-latte_949f370e","qty":1,"uid":"u2"}]')
on conflict do nothing;

create or replace function ry_explode_text(p_loc uuid, p_items jsonb, p_ot text, p_key text default 'qty') returns text
language sql stable as $$
  select coalesce(string_agg(concat_ws(':', x.line_no, x.line_uid, x.menu_item_id, x.line_qty, x.inventory_item_id, x.unit_qty_base, x.qty_base, x.note), ' '
                             order by x.line_no, x.inventory_item_id, x.note), '')
    from public.stock_explode_lines(p_loc, p_items, p_ot, p_key) x
$$;

create or replace function ry_snap_pg(p_phase text) returns integer
language plpgsql as $$
declare
  v_n integer;
  v_site constant uuid := 'c3ebfa7f-61b3-4fbc-a192-e7e3949f370e';
begin
  delete from ry_snap where phase = p_phase and kind in ('explode', 'basket', 'refund', 'daily', 'forecast', 'prep');
  -- the sale rule: every POS link at every site, 1 and 3 sold, every order type
  insert into ry_snap
  select p_phase, 'explode', m.location_id || '|' || m.menu_item_id || '|' || ot || '|' || q,
         ry_explode_text(m.location_id, jsonb_build_array(jsonb_build_object('itemId', m.menu_item_id, 'qty', q, 'uid', 'u1')), ot)
    from menu_item_recipes m
   cross join unnest(array['dine-in', 'takeaway', 'delivery', 'drive-thru', 'collection']) ot
   cross join unnest(array[1, 3]) q;
  insert into ry_snap
  select p_phase, 'basket', b.loc || '|' || b.name || '|' || ot, ry_explode_text(b.loc, b.items, ot)
    from ry_baskets b cross join unnest(array['dine-in', 'takeaway']) ot;
  -- a part refund reads the same rule (refundQty)
  insert into ry_snap
  select p_phase, 'refund', m.location_id || '|' || m.menu_item_id,
         ry_explode_text(m.location_id, jsonb_build_array(jsonb_build_object('itemId', m.menu_item_id, 'qty', 3, 'refundQty', 2, 'uid', 'u1')), 'dine-in', 'refundQty')
    from menu_item_recipes m;
  -- the daily cost rows (Recipe list, Sites tab, Below target), for one fixed day
  perform public.stock_co__cost_rows(null, null, '2026-12-01');
  insert into ry_snap
  select p_phase, 'daily', c.location_id || '|' || r.name,
         concat_ws('|', c.cost, c.cost_per_yield, c.yield_base, c.menu_item_id, c.sale_price, c.sale_price_net, c.gp_pct, c.missing)
    from recipe_cost_daily c join stock_co_recipes r on r.id = c.recipe_id
   where c.day = '2026-12-01';
  -- the forecast (stock needed, through the recipes) and the prep plan built on it
  insert into ry_snap
  select p_phase, 'forecast', s ->> 'name', concat_ws('|', s -> 'direct', s -> 'via', s ->> 'total', s ->> 'unit')
    from jsonb_array_elements(public.stock_forecast_plan_core(v_site, '2027-01-18', 7) -> 'stock') s;
  insert into ry_snap
  select p_phase, 'prep', e ->> 'name', concat_ws('|', e -> 'need', e -> 'make', e -> 'suggested', e ->> 'batch', e ->> 'unit')
    from jsonb_array_elements(public.stock_prep_plan_core(v_site, 7, '2027-01-18') -> 'rows') e;
  select count(*) into v_n from ry_snap where phase = p_phase;
  return v_n;
end
$$;

create or replace function ry_snap_login(p_phase text) returns integer
language plpgsql as $$
declare
  v_n integer;
  r record;
begin
  delete from ry_snap where phase = p_phase and kind in ('cost', 'plate');
  for r in select c.id, c.name from stock_co_recipes c
            where c.org_id = 'a59a6d97-ffaa-470e-8bb7-04cba789f335' and c.archived_at is null and exists (select 1 from stock_co_recipe_sites s where s.recipe_id = c.id and s.on_here)
  loop
    insert into ry_snap values (p_phase, 'cost', r.name || '|' || r.id || '|eat in', public.stock_recipe_cost(r.id, null, null)::text),
                               (p_phase, 'cost', r.name || '|' || r.id || '|takeaway', public.stock_recipe_cost(r.id, null, 'takeaway')::text);
  end loop;
  insert into ry_snap
  select p_phase, 'plate', l.id || '|' || (x ->> 'menu_item_id'), x::text
    from locations l
   cross join lateral jsonb_array_elements(public.stock_plate_costs(l.id) -> 'rows') x
   where l.org_id = 'a59a6d97-ffaa-470e-8bb7-04cba789f335';
  select count(*) into v_n from ry_snap where phase = p_phase and kind in ('cost', 'plate');
  return v_n;
end
$$;
grant execute on function ry_snap_login(text) to authenticated;

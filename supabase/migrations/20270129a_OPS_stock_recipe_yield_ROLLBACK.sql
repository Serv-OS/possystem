-- ROLLBACK of 20270129a_OPS_stock_recipe_yield.sql: the four bodies go back to their live text word
-- for word (stock_explode_lines and stock_recipe_cost md5 as read on live 14 Dec 2026, stock_plate_costs
-- and stock_co__cost_rows as 20261025a), today's cost rows of any recipe of more than 1 portion are
-- worked out again the old way, and stock_recipe_portions goes. A sale then takes every recipe line
-- once for each one sold, whatever the Yield says, as before 20270129a. OPS DB ONLY. No table.
-- Safe to run twice. One paste is one transaction. ASCII only. Run 20270129b's rollback first if
-- 20270129b ran (its recipe card reads the portions): this file stops, changing nothing, until it has.
--
-- BEFORE YOU RUN IT (5.12.304 review): a dish saved as 4 portions holds the amounts for all 4 in its
-- lines. After this rollback each sale of it takes every line in full, 4 times the stock, and its plate
-- cost is the whole recipe. So first list them (the same count as 20270129a's pos_links_not_1_portion):
--   select l.name as site, m.menu_item_id, r.name as recipe, r.yield_qty, r.yield_unit
--     from menu_item_recipes m join recipes r on r.id = m.recipe_id and r.archived_at is null
--     join locations l on l.id = r.location_id
--    where public.stock_recipe_portions(r.yield_qty, r.yield_unit) <> 1 order by 1, 3;
-- and set each one back to 1 portion with the amounts for 1 plate. The check row counts what is left:
-- pos_links_not_1_portion and the first 20 of them by name (not_1_portion_dishes). 0 and empty means no
-- dish takes more after the rollback. Open Back Office tabs follow within 5 minutes (portionsRule.js).

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';
set local statement_timeout = '120s';

-- Each body must be 20270129a's or the live one it replaced (a second run); anything else stops here.
do $bodies$
declare
  v_bad text;
begin
  select string_agg(e.sig, ', ' order by e.sig) into v_bad
    from (values
      ('public.stock_explode_lines(uuid,jsonb,text,text)', '437f972860fe2da0f55bb9c98d2e4dca', '8f324f9048f6589f1028ab448d4c1ec2'),
      ('public.stock_recipe_cost(uuid,uuid[],text)', 'd2ad20dabdac0a050c726f6ac8edca51', '5552dd299952e5ba65f5fa9340db4d93'),
      ('public.stock_plate_costs(uuid,text,integer)', '807163794582a7ea0c59e903ffeb1bce', 'cca18c6316be2acdc31657bc537441d4'),
      ('public.stock_co__cost_rows(uuid[],uuid[],date)', '1c3d20f27439425cd1b730e7a7a10fd4', 'd5fbdf49a283a93d5f02f02d96657a24')
    ) as e(sig, was, now)
    left join pg_proc p on p.oid = to_regprocedure(e.sig)
   where p.oid is null or md5(p.prosrc) not in (e.was, e.now);
  if v_bad is not null then
    raise exception 'A stock function changed since 20270129a. Ask Claude for a new rollback. Changed: %. Nothing was changed.', v_bad;
  end if;
  -- stock_recipe_portions goes at the end: no other function may still call it (20270129b's recipe card
  -- does, so its rollback runs first)
  select string_agg(p.oid::regprocedure::text, ', ' order by p.proname) into v_bad
    from pg_proc p
   where p.pronamespace = 'public'::regnamespace and p.prosrc like '%stock_recipe_portions(%'
     and p.proname not in ('stock_explode_lines', 'stock_recipe_cost', 'stock_plate_costs', 'stock_co__cost_rows', 'stock_recipe_portions');
  if v_bad is not null then
    raise exception 'Run 20270129b_OPS_stock_recipe_card_portions_ROLLBACK.sql first: % still reads the portions. Nothing was changed.', v_bad;
  end if;
end
$bodies$;

-- The recipes whose cost rows change back: more or less than 1 portion (the stock_recipe_portions
-- rule written out, so a second run with the function gone still reads).
create temp table _yield_rollback_ids on commit drop as
select c.id from stock_co_recipes c
 where c.archived_at is null and c.yield_qty > 0
   and ((lower(btrim(coalesce(c.yield_unit, ''))) in ('', 'each') and c.yield_qty <> 1)
        or (lower(btrim(coalesce(c.yield_unit, ''))) = 'dozen' and c.yield_qty * 12 <> 1));

-- The POS links whose recipe makes more than 1 portion, counted before anything changes (the rule
-- written out, so a second run with stock_recipe_portions gone still reads). Shown in the check row.
create temp table _yield_rollback_links on commit drop as
select l.name as site, r.name as recipe from menu_item_recipes m
  join recipes r on r.id = m.recipe_id and r.archived_at is null
  left join locations l on l.id = r.location_id
 where r.yield_qty > 0
   and ((lower(btrim(coalesce(r.yield_unit, ''))) in ('', 'each') and r.yield_qty <> 1)
        or (lower(btrim(coalesce(r.yield_unit, ''))) = 'dozen' and r.yield_qty * 12 <> 1));

-- stock_explode_lines: the 20261023a text, word for word (md5 437f972860fe2da0f55bb9c98d2e4dca).
create or replace function public.stock_explode_lines(p_loc uuid, p_lines jsonb, p_order_type text, p_qty_key text default 'qty')
returns table (line_no integer, line_uid text, menu_item_id text, line_qty numeric, inventory_item_id uuid,
               unit_qty_base numeric, qty_base numeric, note text)
language sql
stable
security definer
set search_path = public, pg_temp
as $fn$
  with line as (
    -- R1: every element, numbered over all of them; voided lines out unless a refund is read
    select o.n::integer as n,
           public.stock_js_key(o.l -> 'uid') as uid,
           coalesce(public.stock_js_key(o.l -> 'itemId'), public.stock_js_key(o.l -> 'id')) as mid,
           case when p_qty_key = 'refundQty'
                then coalesce(nullif(public.stock_js_num(o.l -> 'refundQty'), 0), public.stock_js_num(o.l -> 'qty'))
                else public.stock_js_qty(o.l -> 'qty') end as q,
           case when jsonb_typeof(o.l -> 'mods') = 'array' then o.l -> 'mods' else '[]'::jsonb end as mods
      from jsonb_array_elements(case when jsonb_typeof(p_lines) = 'array' then p_lines else '[]'::jsonb end) with ordinality as o(l, n)
     where jsonb_typeof(o.l) = 'object'
       and (p_qty_key = 'refundQty' or not public.stock_js_truthy(o.l -> 'voided'))
  ),
  sold as (
    select ln.n, ln.uid, ln.mid, ln.q, ln.mods from line ln where ln.mid is not null and ln.q > 0
  ),
  -- R6: the option rules of each sold line's own dish that one of its modifiers matched, with the
  -- site items they hit and bring (a site item counts only when it is live at this site)
  rules as (
    select sl.n, rc.id as recipe_id, ru.id as rule_id, ru.kind, rs.site_modifier_id,
           (select si.site_item_id
              from stock_co_item_sites si
              join inventory_items ii on ii.id = si.site_item_id and ii.location_id = p_loc and ii.archived_at is null
             where si.location_id = p_loc
               and si.item_id = case when ru.kind = 'remove' then ru.removes_item_id else ru.replaces_item_id end) as hit_item,
           (select si.site_item_id
              from stock_co_item_sites si
              join inventory_items ii on ii.id = si.site_item_id and ii.location_id = p_loc and ii.archived_at is null
             where si.location_id = p_loc and si.item_id = ru.option_company_item_id) as with_item
      from sold sl
      join menu_item_recipes r on r.location_id = p_loc and r.menu_item_id = sl.mid
      join recipes rc on rc.id = r.recipe_id and rc.location_id = p_loc and rc.archived_at is null
      join stock_co_option_rules ru on ru.recipe_id = rc.company_ref and ru.archived_at is null
      join stock_co_option_rule_sites rs on rs.rule_id = ru.id and rs.location_id = p_loc and rs.site_modifier_id is not null
     where exists (select 1 from jsonb_array_elements(sl.mods) md
                    where jsonb_typeof(md) = 'object' and not public.stock_js_truthy(md -> 'removed')
                      and coalesce(public.stock_js_key(md -> 'itemId'), public.stock_js_key(md -> 'id')) = rs.site_modifier_id)
  ),
  -- R2: sold units: the line itself, and each modifier as a unit of its own menu id per one unit of
  -- the line (a modifier that matched an option rule of its line does not also take its own recipe)
  units as (
    select sl.n, sl.uid, sl.mid as line_mid, sl.q, sl.mid as unit_mid, 1::numeric as uq, true as own
      from sold sl
    union all
    select sl.n, sl.uid, sl.mid, sl.q, public.stock_js_key(md -> 'itemId'), public.stock_js_qty(md -> 'qty'), false
      from sold sl
     cross join lateral jsonb_array_elements(sl.mods) md
     where jsonb_typeof(md) = 'object'
       and public.stock_js_truthy(md -> 'itemId')
       and not public.stock_js_truthy(md -> '_instruction')
       and not public.stock_js_truthy(md -> 'removed')
       and public.stock_js_key(md -> 'itemId') is not null
       and public.stock_js_qty(md -> 'qty') > 0
       and not exists (select 1 from rules ru
                        where ru.n = sl.n
                          and ru.site_modifier_id = coalesce(public.stock_js_key(md -> 'itemId'), public.stock_js_key(md -> 'id')))
  ),
  -- R3 and R4: each unit's live recipes at this site and their lines that apply to the order type
  rl as (
    select u.n, u.uid, u.line_mid, u.q, u.own, u.uq * coalesce(nullif(r.portion, 0), 1) as mult,
           rc.id as recipe_id, x.component_item_id as comp, x.qty, x.unit, coalesce(x.usable_pct, 100) as usable
      from units u
      join menu_item_recipes r on r.location_id = p_loc and r.menu_item_id = u.unit_mid
      join recipes rc on rc.id = r.recipe_id and rc.location_id = p_loc and rc.archived_at is null
      join recipe_lines x on x.recipe_id = r.recipe_id and x.location_id = p_loc
     where coalesce(x.usable_pct, 100) > 0
       and public.stock_line_applies(x.order_types, public.stock_norm_order_type(p_order_type),
             exists (select 1 from recipe_lines y where y.recipe_id = x.recipe_id and y.location_id = p_loc
                      and jsonb_typeof(y.order_types) = 'array' and y.order_types ? 'drive-thru'))
  ),
  -- R6: the rule that wins on each line of the dish (remove over replace, then the lowest rule id)
  opt as (
    select rl.n, rl.uid, rl.line_mid, rl.q, rl.mult, rl.comp, rl.qty, rl.unit, rl.usable, w.kind as rule_kind, w.with_item
      from rl
      left join lateral (select ru.kind, ru.with_item
                           from rules ru
                          where rl.own and ru.n = rl.n and ru.recipe_id = rl.recipe_id and ru.hit_item = rl.comp
                          order by (ru.kind = 'remove') desc, ru.rule_id
                          limit 1) w on true
  ),
  -- R5 and R7: base quantity per recipe line (a remove takes nothing and is not noted)
  conv as (
    select o.n, o.uid, o.line_mid, o.q, o.mult, o.usable, o.comp as item,
           public.stock_qty_to_base(o.qty, o.unit, o.comp) as b, 'unit'::text as miss
      from opt o
     where o.rule_kind is null
       and exists (select 1 from inventory_items i where i.id = o.comp and i.location_id = p_loc and i.archived_at is null)
    union all
    select o.n, o.uid, o.line_mid, o.q, o.mult, o.usable, o.with_item,
           case when o.with_item is not null
                then public.stock_qty_to_base(public.stock_qty_to_base(o.qty, o.unit, o.comp), i.base_unit, o.with_item) end,
           'replace_unit'::text
      from opt o
      join inventory_items i on i.id = o.comp
     where o.rule_kind = 'replace'
  ),
  -- R8: per one unit of the line, exactly this expression order
  contrib as (
    select cv.n, cv.uid, cv.line_mid, cv.q, cv.item, (cv.b / (cv.usable / 100.0)) * cv.mult as cq
      from conv cv
     where cv.b is not null
  ),
  -- R9: made to order at this site becomes its own recipe's ingredients
  outrows as (
    select k.n, k.uid, k.line_mid, k.q, k.item, k.cq, null::text as note
      from contrib k
     where not exists (select 1 from stock_co_item_sites si
                        where si.site_item_id = k.item and si.location_id = p_loc and si.supply_mode = 'to_order')
    union all
    select k.n, k.uid, k.line_mid, k.q, z.inventory_item_id, z.qty_base, z.note
      from contrib k
     cross join lateral public._stock_explode_made(p_loc, k.item, k.cq, p_order_type, '{}'::uuid[]) z
     where exists (select 1 from stock_co_item_sites si
                    where si.site_item_id = k.item and si.location_id = p_loc and si.supply_mode = 'to_order')
    union all
    select cv.n, cv.uid, cv.line_mid, cv.q, null::uuid, null::numeric, cv.miss
      from conv cv
     where cv.b is null
  )
  -- R10: one row per (line, item), no per line filter; and the note rows
  select ot.n, ot.uid, ot.line_mid, ot.q, ot.item, sum(ot.cq), sum(ot.cq) * ot.q, null::text
    from outrows ot
   where ot.item is not null
   group by ot.n, ot.uid, ot.line_mid, ot.q, ot.item
  union all
  select ot.n, ot.uid, ot.line_mid, ot.q, null::uuid, null::numeric, null::numeric, ot.note
    from outrows ot
   where ot.item is null and ot.note is not null;
$fn$;

-- stock_recipe_cost: the 20261025a text, word for word (md5 d2ad20dabdac0a050c726f6ac8edca51).
create or replace function public.stock_recipe_cost(p_recipe uuid, p_sites uuid[] default null, p_order_type text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_id uuid;
  v_org uuid;
  v_scope uuid[];
  v_sites uuid[];
  v_rows jsonb := '[]'::jsonb;
  v_loc uuid;
  t record;
  v_sum numeric := 0;
  v_n integer := 0;
begin
  perform public.stock_co__signed_in();
  if p_sites is not null and cardinality(p_sites) > 50 then
    raise exception 'Pick 50 sites or fewer.' using errcode = '22023';
  end if;
  v_id := public.stock_co__company_id('recipe', p_recipe);
  select r.org_id into v_org from stock_co_recipes r where r.id = v_id;
  if v_org is null then
    raise exception 'That record was not found, or this login cannot change it.' using errcode = '42501';
  end if;
  v_scope := public.stock_co__read_scope(v_org, p_sites);
  v_sites := array(select s.location_id from stock_co_recipe_sites s
                    where s.recipe_id = v_id and s.on_here and s.location_id = any(v_scope) order by s.location_id);
  if cardinality(v_sites) > 50 then
    raise exception 'Pick 50 sites or fewer.' using errcode = '22023';
  end if;
  foreach v_loc in array v_sites loop
    select * into t from public.stock_co__recipe_total(v_id, v_loc, p_order_type);
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'location_id', v_loc, 'total', t.total, 'yield_base', t.yield_base, 'per_yield', t.per_yield,
      'missing', coalesce((select jsonb_agg(jsonb_build_object('line_id', c.line_id, 'name', i.name, 'why', c.missing) order by c.line_id)
                             from public.stock_co__recipe_cost_at(v_id, v_loc, p_order_type) c
                             left join stock_co_items i on i.id = c.component_item_id
                            where c.missing is not null), '[]'::jsonb),
      'lines', coalesce((select jsonb_agg(jsonb_build_object('line_id', c.line_id, 'component_item_id', c.component_item_id,
                                                             'qty_base', c.qty_base, 'usable_pct', c.usable_pct, 'unit_cost', c.unit_cost,
                                                             'cost', c.cost))
                           from public.stock_co__recipe_cost_at(v_id, v_loc, p_order_type) c), '[]'::jsonb)));
    if t.total is not null and coalesce(t.missing, 0) = 0 then
      v_sum := v_sum + t.total;
      v_n := v_n + 1;
    end if;
  end loop;
  return jsonb_build_object('rows', v_rows, 'avg', case when v_n > 0 then v_sum / v_n end);
end
$fn$;

-- stock_plate_costs: the 20261025a text, word for word (md5 807163794582a7ea0c59e903ffeb1bce).
create or replace function public.stock_plate_costs(p_loc uuid, p_after text default null, p_limit integer default 1000)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_org uuid;
  v_lim integer := least(greatest(coalesce(p_limit, 1000), 1), 1000);
  v_rows jsonb;
  v_n integer;
  v_last text;
begin
  perform public.stock_co__signed_in();
  select l.org_id into v_org from locations l where l.id = p_loc;
  perform public.stock_co__read_scope(v_org, array[p_loc]);
  with page as (
    select m.menu_item_id, m.recipe_id as site_recipe_id, t.company_ref, m.portion
      from menu_item_recipes m
      join recipes t on t.id = m.recipe_id and t.archived_at is null
     where m.location_id = p_loc and (p_after is null or m.menu_item_id > p_after)
     order by m.menu_item_id
     limit v_lim
  )
  select coalesce(jsonb_agg(jsonb_build_object('menu_item_id', p.menu_item_id, 'site_recipe_id', p.site_recipe_id,
                                               'recipe_id', p.company_ref,
                                               'cost', case when p.company_ref is not null then
                                                         (select x.total * coalesce(p.portion, 1)
                                                            from public.stock_co__recipe_total(p.company_ref, p_loc, null) x) end)
                            order by p.menu_item_id), '[]'::jsonb),
         count(*)::integer, max(p.menu_item_id)
    into v_rows, v_n, v_last
    from page p;
  return jsonb_build_object('rows', v_rows, 'next', case when v_n >= v_lim then v_last end);
end
$fn$;

-- stock_co__cost_rows: the 20261025a text, word for word (md5 1c3d20f27439425cd1b730e7a7a10fd4).
create or replace function public.stock_co__cost_rows(p_recipe_ids uuid[], p_locs uuid[], p_day date)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  r record;
  v_total numeric;
  v_yield numeric;
  v_per numeric;
  v_miss integer;
  v_gross numeric;
  v_net numeric;
  v_rate numeric;
  v_day date;
  v_gp numeric;
  v_n integer := 0;
begin
  for r in
    select rs.recipe_id, rs.location_id, rs.site_menu_item_id, c.kind
      from stock_co_recipe_sites rs
      join stock_co_recipes c on c.id = rs.recipe_id
     where rs.on_here and c.archived_at is null
       and (p_recipe_ids is null or rs.recipe_id = any(p_recipe_ids))
       and (p_locs is null or rs.location_id = any(p_locs))
     order by rs.location_id, rs.recipe_id
  loop
    v_day := coalesce(p_day, public.stock_co__today(r.location_id));
    select t.total, t.yield_base, t.per_yield, t.missing into v_total, v_yield, v_per, v_miss
      from public.stock_co__recipe_total(r.recipe_id, r.location_id, case when r.kind = 'dish' then 'dine-in' end) t;
    v_gross := null;
    v_net := null;
    v_rate := null;
    if r.site_menu_item_id is not null then
      select p.gross, p.net, p.rate into v_gross, v_net, v_rate
        from public.stock_co__menu_price_net(r.location_id, r.site_menu_item_id) p;
    end if;
    v_gp := case when v_total is not null and v_net is not null and v_net > 0 then round((v_net - v_total) / v_net * 100, 4) end;
    insert into recipe_cost_daily (location_id, recipe_id, day, cost, cost_per_yield, yield_base, menu_item_id, sale_price,
                                   sale_price_net, gp_pct, missing, computed_at)
    values (r.location_id, r.recipe_id, v_day, v_total, v_per, v_yield, r.site_menu_item_id, v_gross, v_net, v_gp,
            coalesce(v_miss, 0), now())
    on conflict (location_id, recipe_id, day) do update
      set cost = excluded.cost, cost_per_yield = excluded.cost_per_yield, yield_base = excluded.yield_base,
          menu_item_id = excluded.menu_item_id, sale_price = excluded.sale_price, sale_price_net = excluded.sale_price_net,
          gp_pct = excluded.gp_pct, missing = excluded.missing, computed_at = now();
    v_n := v_n + 1;
  end loop;
  return v_n;
end
$fn$;

revoke all on function public.stock_explode_lines(uuid, jsonb, text, text) from public, anon, authenticated, service_role;
revoke all on function public.stock_co__cost_rows(uuid[], uuid[], date) from public, anon, authenticated, service_role;
revoke all on function public.stock_recipe_cost(uuid, uuid[], text) from public, anon, authenticated, service_role;
revoke all on function public.stock_plate_costs(uuid, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.stock_recipe_cost(uuid, uuid[], text) to authenticated;
grant execute on function public.stock_plate_costs(uuid, text, integer) to authenticated;

-- today's cost rows of those recipes, the old way (the recipe total is the cost)
select public.stock_co__cost_rows(array(select x.id from _yield_rollback_ids x order by x.id), null, null)
 where exists (select 1 from _yield_rollback_ids);

drop function if exists public.stock_recipe_portions(numeric, text);

notify pgrst, 'reload schema';

-- THE CHECK ROW: bodies_back t, portions_gone t, pos_links_not_1_portion 0 and not_1_portion_dishes empty.
-- A count above 0 names the dishes that now take every line in full on each sale (see BEFORE YOU RUN IT).
select (select count(*) from pg_proc p
         where (p.oid = to_regprocedure('public.stock_explode_lines(uuid,jsonb,text,text)') and md5(p.prosrc) = '437f972860fe2da0f55bb9c98d2e4dca')
            or (p.oid = to_regprocedure('public.stock_recipe_cost(uuid,uuid[],text)') and md5(p.prosrc) = 'd2ad20dabdac0a050c726f6ac8edca51')
            or (p.oid = to_regprocedure('public.stock_plate_costs(uuid,text,integer)') and md5(p.prosrc) = '807163794582a7ea0c59e903ffeb1bce')
            or (p.oid = to_regprocedure('public.stock_co__cost_rows(uuid[],uuid[],date)') and md5(p.prosrc) = '1c3d20f27439425cd1b730e7a7a10fd4')) = 4 as bodies_back,
       to_regprocedure('public.stock_recipe_portions(numeric,text)') is null as portions_gone,
       (select count(*) from _yield_rollback_links)::integer as pos_links_not_1_portion,
       coalesce((select string_agg(x.recipe || ' (' || coalesce(x.site, 'no site') || ')', ', ' order by x.site, x.recipe)
                   from (select * from _yield_rollback_links order by site, recipe limit 20) x), '') as not_1_portion_dishes;

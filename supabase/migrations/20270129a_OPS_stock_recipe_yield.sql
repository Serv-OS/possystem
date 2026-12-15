-- 20270129a_OPS_stock_recipe_yield.sql
--
-- ############################################################################
-- #  OPS DB ONLY   project ref  tbetcegmszzotrwdtqhi                          #
-- #  Peter runs this by hand. Adds ONE function and changes FOUR. No table.  #
-- #  Safe to run twice, safe during service. One paste is one transaction.   #
-- ############################################################################
--
-- WHY (the owner's rule, 14 Dec 2026: "yield has no relevance to waste, you waste portions not a
-- yield ... the trickle up math needs to work"): a recipe's Yield is how many portions (or units) it
-- makes. A sale of 1 takes every recipe line divided by the yield, and the cost of a plate is the
-- recipe total divided by the yield. Waste stays Wastage % and Usable %, untouched. Each step divides
-- by its own yield (ingredient, batch, portion, dish), so the stock a sale takes, the plate cost, GP,
-- the theoretical cost, the forecast and the prep plan all agree.
--
-- Worked example: Lasagne, a dish linked to the POS item Lasagne, Yield 4 portions. Lines: Pasta
-- sheets 1 kg, Bolognese 2 l (a batch of 10 l), Mozzarella 500 g, Takeaway box 4 each (takeaway only).
-- One Lasagne eaten in takes 250 g pasta, 0.5 l Bolognese, 125 g mozzarella; to go, 1 box as well.
-- Where Bolognese is Made to order, the 0.5 l becomes 0.05 of the batch's lines. The plate costs a
-- quarter of the four lines. 20 Lasagne in the forecast need 5 kg pasta, 10 l Bolognese, 2.5 kg
-- mozzarella.
--
-- WHAT CHANGES
--   stock_recipe_portions(qty, unit)  NEW. How many portions a yield is: a count (each, or no unit) is
--       that many, a dozen is 12 each, 0 or nothing is 1, and a weight or volume (4 kg, 10 l) is 1.
--       The browser twin is src/lib/stock/costing.js recipePortions. Open to signed in logins (it
--       reads nothing, it only works out a number): the screens ask it whether this file has run
--       (src/lib/stock/portionsRule.js). Until it answers they keep the old rule, a sale takes every
--       line in full, so a screen never shows a plate the database does not take.
--   stock_explode_lines   the one stock rule every sale, refund, void, dish waste, the forecast and
--       the prep plan use. Each recipe line is divided by the portions its recipe makes, only when
--       that is not 1. Made to order then divides by the batch yield as before. The portions rule is
--       written out in it word for word (no call to stock_recipe_portions): a function with a search
--       path cannot be inlined, and a sale reads it once for every recipe line.
--   stock_recipe_cost     each site row adds portions and plate (total over portions); avg_plate.
--   stock_plate_costs     the plate cost of a POS link is the total over the portions, times the link's
--       portion (a half portion link stays a half).
--   stock_co__cost_rows   a dish's cost in recipe_cost_daily is the plate; GP is on the plate.
-- Each body starts from its live text (md5 checked below) and changes only that. Security definer,
-- search path and grants stay exactly as they are. theo_cost (sales_day_sums) is the value of what the
-- sale took, so it follows with no change of its own; so do the forecast and the prep plan.
--
-- A YIELD IN WEIGHT OR VOLUME (the safe rule): a recipe whose yield is not a count (4 kg, 10 l) is
-- 1 portion, so a sale takes every line once, exactly as today. The screens only take a count for a
-- dish ("Portions this recipe makes"); a batch or prep sold on the POS with a weight or volume yield is
-- named on its Sites tab. The check row counts those POS links so none is silent.
--
-- NOTHING ON LIVE CHANGES WHEN THIS RUNS: every recipe linked to the POS on live is 1 portion (182
-- dishes, all 1 each). For 1 portion every changed expression is the old one, word for word, so the
-- answers are the same to the last digit. The check row shows pos_links_not_1_portion: 0 on live.
--
-- RELEASE ORDER (5.12.304; the same in 20270129a, b, c and d):
--   1. Run 20270129d. It writes no row and changes nothing on live, and the one site Swap an ingredient
--      that 5.12.304 brings needs it: without it a Save from a second screen can undo a swap.
--   2. Merge and deploy 5.12.304.
--   3. Reload the Back Office and check it shows 5.12.304.
--   4. Run 20270129a. Not before step 3: the 5.12.303 screens show the whole recipe as the plate, and
--      their import saves 'Qty per portion' as the whole line, so a dish of 4 portions saved on them
--      after this file would take a quarter of its stock on each sale.
--   5. Run 20270129b (it reads the function 20270129a adds).
--   20270129c can run at any time after step 2 (until it runs, the one site screen says a recipe with no
--   company record needs a database update).
--
-- HOW IT RUNS
--   Only once 5.12.304 is live (step 4 above). Paste the whole file into the SQL editor and run it
--   once. If a body is not the text this file was written against: 'A stock function changed since this file was written. Ask Claude for a new
--   file.' and nothing changes. The check row is the last thing shown. Paste it back.
-- ROLLBACK: 20270129a_OPS_stock_recipe_yield_ROLLBACK.sql (the four old bodies word for word, then the
-- new function goes). ASCII only.

do $guard$
begin
  if to_regclass('public.user_locations') is null or to_regclass('public.billing_state') is not null then
    raise exception 'This migration must be run against the OPS DB (tbetcegmszzotrwdtqhi). This is not it, nothing was changed.';
  end if;
  if to_regclass('public.recipe_cost_daily') is null or to_regclass('public.stock_co_recipes') is null then
    raise exception 'Run 20261025a_OPS_stock_native_2.sql first. Nothing was changed.';
  end if;
end
$guard$;

set local lock_timeout = '3s';
set local statement_timeout = '120s';

-- The bodies this file replaces or leans on, as live (md5 of the text between the dollar quotes, read
-- on live 14 Dec 2026 for the first three; the last two are the 20261025a text the rig is built from).
-- Each must be the live text or this file's own (a second run); anything else stops here.
do $bodies$
declare
  v_bad text;
begin
  select string_agg(e.sig, ', ' order by e.sig) into v_bad
    from (values
      ('public.stock_explode_lines(uuid,jsonb,text,text)', '437f972860fe2da0f55bb9c98d2e4dca', '8f324f9048f6589f1028ab448d4c1ec2'),
      ('public._stock_explode_made(uuid,uuid,numeric,text,uuid[])', 'd949ae001e11a6409b114cc47b2d13df', 'd949ae001e11a6409b114cc47b2d13df'),
      ('public.stock_recipe_cost(uuid,uuid[],text)', 'd2ad20dabdac0a050c726f6ac8edca51', '5552dd299952e5ba65f5fa9340db4d93'),
      ('public.stock_plate_costs(uuid,text,integer)', '807163794582a7ea0c59e903ffeb1bce', 'cca18c6316be2acdc31657bc537441d4'),
      ('public.stock_co__cost_rows(uuid[],uuid[],date)', '1c3d20f27439425cd1b730e7a7a10fd4', 'd5fbdf49a283a93d5f02f02d96657a24')
    ) as e(sig, was, now)
    left join pg_proc p on p.oid = to_regprocedure(e.sig)
   where p.oid is null or md5(p.prosrc) not in (e.was, e.now);
  if v_bad is not null then
    raise exception 'A stock function changed since this file was written. Ask Claude for a new file. Changed: %. Nothing was changed.', v_bad;
  end if;
end
$bodies$;

-- ---------------------------------------------------------------------------------------------
-- stock_recipe_portions: how many portions (or units) a recipe's yield is. The number a sale divides
-- every recipe line by, and the number the plate cost is the recipe total over.
--   a count: each, or no unit             that many (Yield 4 each: 4 portions)
--   a dozen                               12 each (2 dozen: 24)
--   a weight or volume, or any other unit 1 (4 kg, 10 l: the sale takes every line once, as today)
--   no yield, 0 or below                  1
-- MIRRORED in src/lib/stock/costing.js recipePortions, and written out word for word in the R3 step
-- of stock_explode_lines below (p_qty as rc.yield_qty, p_unit as rc.yield_unit): change all three together.
-- ---------------------------------------------------------------------------------------------
create or replace function public.stock_recipe_portions(p_qty numeric, p_unit text)
returns numeric
language sql
immutable
parallel safe
set search_path = public, pg_temp
as $fn$
  select case when p_qty is null or not (p_qty > 0) or p_qty in ('NaN'::numeric, 'Infinity'::numeric) then 1::numeric
              when lower(btrim(coalesce(p_unit, ''))) in ('', 'each') then p_qty
              when lower(btrim(coalesce(p_unit, ''))) = 'dozen' then p_qty * 12
              else 1::numeric end;
$fn$;

-- ---------------------------------------------------------------------------------------------
-- stock_explode_lines (20261023a, live md5 437f972860fe2da0f55bb9c98d2e4dca): the live body with one
-- change. R3 also reads how many portions each recipe makes (yp, the stock_recipe_portions rule written
-- out, so no function is called for each line), and R8 divides each line's quantity by it when it is
-- not 1. Everything else, the expression order included, is the live text.
-- ---------------------------------------------------------------------------------------------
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
  -- R3 and R4: each unit's live recipes at this site and their lines that apply to the order type;
  -- yp is how many portions the recipe makes (its Yield, 20270129a): the stock_recipe_portions rule
  -- written out word for word, so a sale calls no function for each recipe line it reads
  rl as (
    select u.n, u.uid, u.line_mid, u.q, u.own, u.uq * coalesce(nullif(r.portion, 0), 1) as mult,
           case when rc.yield_qty is null or not (rc.yield_qty > 0) or rc.yield_qty in ('NaN'::numeric, 'Infinity'::numeric) then 1::numeric
                when lower(btrim(coalesce(rc.yield_unit, ''))) in ('', 'each') then rc.yield_qty
                when lower(btrim(coalesce(rc.yield_unit, ''))) = 'dozen' then rc.yield_qty * 12
                else 1::numeric end as yp,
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
    select rl.n, rl.uid, rl.line_mid, rl.q, rl.mult, rl.yp, rl.comp, rl.qty, rl.unit, rl.usable, w.kind as rule_kind, w.with_item
      from rl
      left join lateral (select ru.kind, ru.with_item
                           from rules ru
                          where rl.own and ru.n = rl.n and ru.recipe_id = rl.recipe_id and ru.hit_item = rl.comp
                          order by (ru.kind = 'remove') desc, ru.rule_id
                          limit 1) w on true
  ),
  -- R5 and R7: base quantity per recipe line (a remove takes nothing and is not noted)
  conv as (
    select o.n, o.uid, o.line_mid, o.q, o.mult, o.yp, o.usable, o.comp as item,
           public.stock_qty_to_base(o.qty, o.unit, o.comp) as b, 'unit'::text as miss
      from opt o
     where o.rule_kind is null
       and exists (select 1 from inventory_items i where i.id = o.comp and i.location_id = p_loc and i.archived_at is null)
    union all
    select o.n, o.uid, o.line_mid, o.q, o.mult, o.yp, o.usable, o.with_item,
           case when o.with_item is not null
                then public.stock_qty_to_base(public.stock_qty_to_base(o.qty, o.unit, o.comp), i.base_unit, o.with_item) end,
           'replace_unit'::text
      from opt o
      join inventory_items i on i.id = o.comp
     where o.rule_kind = 'replace'
  ),
  -- R8: per one unit of the line, exactly this expression order; then over the portions the recipe
  -- makes (20270129a), only when that is not 1, so a recipe of 1 portion takes exactly what it took
  contrib as (
    select cv.n, cv.uid, cv.line_mid, cv.q, cv.item,
           case when cv.yp = 1 then (cv.b / (cv.usable / 100.0)) * cv.mult
                else (cv.b / (cv.usable / 100.0)) * cv.mult / cv.yp end as cq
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

-- ---------------------------------------------------------------------------------------------
-- stock_recipe_cost (20261025a, live md5 d2ad20dabdac0a050c726f6ac8edca51): the live body, and each
-- site row adds portions (how many the recipe makes) and plate (the total over them: the cost of what
-- one sale takes); the answer adds avg_plate beside avg. Nothing it answered before changes.
-- ---------------------------------------------------------------------------------------------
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
  v_p numeric;
  v_plate numeric;
  v_psum numeric := 0;
begin
  perform public.stock_co__signed_in();
  if p_sites is not null and cardinality(p_sites) > 50 then
    raise exception 'Pick 50 sites or fewer.' using errcode = '22023';
  end if;
  v_id := public.stock_co__company_id('recipe', p_recipe);
  select r.org_id, public.stock_recipe_portions(r.yield_qty, r.yield_unit) into v_org, v_p from stock_co_recipes r where r.id = v_id;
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
    -- 20270129a: the plate is the recipe total over the portions it makes (what one sale takes)
    v_plate := case when t.total is null or v_p = 1 then t.total else t.total / v_p end;
    v_rows := v_rows || jsonb_build_array(jsonb_build_object(
      'location_id', v_loc, 'total', t.total, 'yield_base', t.yield_base, 'per_yield', t.per_yield,
      'portions', v_p, 'plate', v_plate,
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
      v_psum := v_psum + v_plate;
      v_n := v_n + 1;
    end if;
  end loop;
  return jsonb_build_object('rows', v_rows, 'avg', case when v_n > 0 then v_sum / v_n end,
                            'avg_plate', case when v_n > 0 then v_psum / v_n end);
end
$fn$;

-- ---------------------------------------------------------------------------------------------
-- stock_plate_costs (20261025a): the live body, and the cost of a POS link is the recipe total over
-- the portions the recipe makes (its own site copy's yield, the one the sale reads), times the link's
-- portion as before. For 1 portion the expression is the live one.
-- ---------------------------------------------------------------------------------------------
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
    select m.menu_item_id, m.recipe_id as site_recipe_id, t.company_ref, m.portion,
           public.stock_recipe_portions(t.yield_qty, t.yield_unit) as yp
      from menu_item_recipes m
      join recipes t on t.id = m.recipe_id and t.archived_at is null
     where m.location_id = p_loc and (p_after is null or m.menu_item_id > p_after)
     order by m.menu_item_id
     limit v_lim
  )
  select coalesce(jsonb_agg(jsonb_build_object('menu_item_id', p.menu_item_id, 'site_recipe_id', p.site_recipe_id,
                                               'recipe_id', p.company_ref,
                                               'cost', case when p.company_ref is not null then
                                                         (select case when p.yp = 1 then x.total * coalesce(p.portion, 1)
                                                                      else x.total / p.yp * coalesce(p.portion, 1) end
                                                            from public.stock_co__recipe_total(p.company_ref, p_loc, null) x) end)
                            order by p.menu_item_id), '[]'::jsonb),
         count(*)::integer, max(p.menu_item_id)
    into v_rows, v_n, v_last
    from page p;
  return jsonb_build_object('rows', v_rows, 'next', case when v_n >= v_lim then v_last end);
end
$fn$;

-- ---------------------------------------------------------------------------------------------
-- stock_co__cost_rows (20261025a): the live body, and the plate (the total over the portions the
-- recipe makes) is a dish's cost and what GP is on. A batch or prep keeps its batch cost; its GP,
-- when a POS product sells it, is on the plate too. For 1 portion every figure is as before.
-- ---------------------------------------------------------------------------------------------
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
  v_plate numeric;
begin
  for r in
    select rs.recipe_id, rs.location_id, rs.site_menu_item_id, c.kind,
           public.stock_recipe_portions(c.yield_qty, c.yield_unit) as yp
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
    -- 20270129a: the plate is the recipe total over the portions it makes (what one sale takes)
    v_plate := case when v_total is null or r.yp = 1 then v_total else v_total / r.yp end;
    v_gross := null;
    v_net := null;
    v_rate := null;
    if r.site_menu_item_id is not null then
      select p.gross, p.net, p.rate into v_gross, v_net, v_rate
        from public.stock_co__menu_price_net(r.location_id, r.site_menu_item_id) p;
    end if;
    v_gp := case when v_plate is not null and v_net is not null and v_net > 0 then round((v_net - v_plate) / v_net * 100, 4) end;
    insert into recipe_cost_daily (location_id, recipe_id, day, cost, cost_per_yield, yield_base, menu_item_id, sale_price,
                                   sale_price_net, gp_pct, missing, computed_at)
    values (r.location_id, r.recipe_id, v_day, case when r.kind = 'dish' then v_plate else v_total end, v_per, v_yield, r.site_menu_item_id, v_gross, v_net, v_gp,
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

-- The grants as they are (create or replace keeps them; written out so a reader sees them).
-- stock_recipe_portions is new: open to signed in logins, so the screens can ask whether this file has
-- run. It reads no table, so it shows nothing about any company.
revoke all on function public.stock_recipe_portions(numeric, text) from public, anon, authenticated, service_role;
grant execute on function public.stock_recipe_portions(numeric, text) to authenticated;
revoke all on function public.stock_explode_lines(uuid, jsonb, text, text) from public, anon, authenticated, service_role;
revoke all on function public.stock_co__cost_rows(uuid[], uuid[], date) from public, anon, authenticated, service_role;
revoke all on function public.stock_recipe_cost(uuid, uuid[], text) from public, anon, authenticated, service_role;
revoke all on function public.stock_plate_costs(uuid, text, integer) from public, anon, authenticated, service_role;
grant execute on function public.stock_recipe_cost(uuid, uuid[], text) to authenticated;
grant execute on function public.stock_plate_costs(uuid, text, integer) to authenticated;

-- Today's cost row of every live recipe that makes more (or less) than 1 portion, worked out again
-- with the plate (none on live today: every POS recipe is 1 portion).
select public.stock_co__cost_rows(array(
         select c.id from stock_co_recipes c
          where c.archived_at is null and public.stock_recipe_portions(c.yield_qty, c.yield_unit) <> 1
          order by c.id), null, null)
 where exists (select 1 from stock_co_recipes c
                where c.archived_at is null and public.stock_recipe_portions(c.yield_qty, c.yield_unit) <> 1);

notify pgrst, 'reload schema';

-- THE CHECK ROW. On live: bodies_ok t, portions_ok t, pos_links_not_1_portion 0 (nothing a sale takes
-- changes), explode_closed t (the sale rule stays owner only), cost_reads_open t (the two cost reads
-- and the portions rule the screens ask). pos_links_weight_volume_yield counts the POS links
-- whose recipe makes a weight or volume (not 1 of it): a sale of those takes every line once, as today.
select (select count(*) from pg_proc p
         where p.oid in (to_regprocedure('public.stock_explode_lines(uuid,jsonb,text,text)'),
                         to_regprocedure('public.stock_recipe_cost(uuid,uuid[],text)'),
                         to_regprocedure('public.stock_plate_costs(uuid,text,integer)'),
                         to_regprocedure('public.stock_co__cost_rows(uuid[],uuid[],date)'))
           and p.prosecdef and p.proconfig = array['search_path=public, pg_temp']
           and md5(p.prosrc) in ('8f324f9048f6589f1028ab448d4c1ec2', '5552dd299952e5ba65f5fa9340db4d93', 'cca18c6316be2acdc31657bc537441d4', 'd5fbdf49a283a93d5f02f02d96657a24')) = 4 as bodies_ok,
       public.stock_recipe_portions(4, 'each') = 4 and public.stock_recipe_portions(2, 'dozen') = 24
         and public.stock_recipe_portions(10, 'l') = 1 and public.stock_recipe_portions(null, null) = 1 as portions_ok,
       (select count(*) from menu_item_recipes m join recipes r on r.id = m.recipe_id and r.archived_at is null)::integer as pos_links,
       (select count(*) from menu_item_recipes m join recipes r on r.id = m.recipe_id and r.archived_at is null
         where public.stock_recipe_portions(r.yield_qty, r.yield_unit) <> 1)::integer as pos_links_not_1_portion,
       (select count(*) from menu_item_recipes m join recipes r on r.id = m.recipe_id and r.archived_at is null
         where lower(btrim(coalesce(r.yield_unit, ''))) not in ('', 'each', 'dozen') and r.yield_qty is distinct from 1)::integer
         as pos_links_weight_volume_yield,
       not has_function_privilege('authenticated', 'public.stock_explode_lines(uuid,jsonb,text,text)', 'execute')
         and not has_function_privilege('anon', 'public.stock_recipe_portions(numeric,text)', 'execute') as explode_closed,
       has_function_privilege('authenticated', 'public.stock_recipe_cost(uuid,uuid[],text)', 'execute')
         and has_function_privilege('authenticated', 'public.stock_plate_costs(uuid,text,integer)', 'execute')
         and has_function_privilege('authenticated', 'public.stock_recipe_portions(numeric,text)', 'execute') as cost_reads_open;

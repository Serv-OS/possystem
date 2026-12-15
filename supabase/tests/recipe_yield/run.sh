#!/bin/zsh
# run.sh: proves 20270129a_OPS_stock_recipe_yield.sql (a recipe's Yield is how many portions it makes)
# and its rollback on the throwaway local PostgreSQL the stock_native rig builds. It never connects to
# Supabase and never touches a real database.
#
#   STOCKN_KEEP=1 STOCKN_STOP_AT=40 node supabase/tests/stock_native/run.mjs --drop3 --quick
#   # the last line prints:  kept: psql -h <dir> -p <port> -U postgres -d n_prop0
#   zsh supabase/tests/recipe_yield/run.sh <dir> <port>
#
# It copies the rig's n_d3_after database (Drop 3, the drainer and Drop 2 as live), runs the forecast and
# prep plan files 20270120a to 20270124a, checks the three bodies the lead read on live have the live md5
# here, saves the worked example through the real company saves (seed.sql), writes down everything the rule
# can move (snapshot.sql), runs 20270129a, and checks:
#   the worked example: one Lasagne eaten in, to go, 3 of them, made to order, a half portion link, the
#     cost of a plate and GP, 20 in the forecast and the prep plan, the stock and theoretical cost a real
#     sale books through the drainer, and the browser's plate to the cent
#   Yield 1 is today: every other POS link, basket, refund, daily cost row, cost read, plate cost,
#     forecast row and prep row is the same text to the last digit as before the file
#   the rollback: the live bodies back (live md5), every figure as before the file, then the file again
# Exit code 0 only when every check holds.
set -u
H=$1; PORT=$2
REPO=${0:A:h}/../../..
HERE=${0:A:h}
MIG=$REPO/supabase/migrations/20270129a_OPS_stock_recipe_yield.sql
RB=$REPO/supabase/migrations/20270129a_OPS_stock_recipe_yield_ROLLBACK.sql
OWNER=10000000-0000-4000-8000-00000000000a
SITE=c3ebfa7f-61b3-4fbc-a192-e7e3949f370e
DB=${RY_DB:-ry_t}   # RY_DB=<name> runs on a copy of its own, beside another run on the same rig
P=(psql -h $H -p $PORT -U postgres -X -q -A -t -v ON_ERROR_STOP=1)
fails=0; checks=0
ok() { checks=$((checks+1)); if [ "$1" = "$2" ]; then echo "  ok   $3"; else echo "  FAIL $3 (got: $1, want: $2)"; fails=$((fails+1)); fi }
q() { $P -d $DB -c "$1" 2>&1; }
as() { $P -d $DB 2>&1 <<SQL
begin;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"$OWNER","aal":"aal2","is_anonymous":false,"aud":"authenticated"}', true) \g /dev/null
set local role authenticated;
$1;
commit;
SQL
}
# one item's take of a basket at the site: '<unit_qty_base>/<qty_base>' trimmed, '' when none
take() { q "select coalesce((select trim_scale(x.unit_qty_base)::text || '/' || trim_scale(x.qty_base)::text
                               from public.stock_explode_lines('$SITE', '$1'::jsonb, '$2') x join inventory_items i on i.id = x.inventory_item_id
                              where i.name = '$3' and x.line_no = ${4:-1}), '')"; }
names() { q "select coalesce(string_agg(i.name, ',' order by i.name), '') from public.stock_explode_lines('$SITE', '$1'::jsonb, '$2') x join inventory_items i on i.id = x.inventory_item_id"; }
# how many rows of a kind differ between two phases (missing on either side counts); $4 a filter on the key
same() { q "select count(*) from (select * from ry_snap where phase = '$1' and kind = '$3') a
              full join (select * from ry_snap where phase = '$2' and kind = '$3') b on b.key = a.key
             where (a.key is null or b.key is null or a.val is distinct from b.val) ${4:+and coalesce(a.key, b.key) $4}"; }
counted() { q "select count(*) from ry_snap where phase = '$1' and kind = '$2' ${3:+and key $3}"; }
md5of() { q "select coalesce((select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure('public.$1')), 'none')"; }

echo "Recipe Yield (20270129a) on the local rig"
$P -d postgres -c "drop database if exists $DB with (force)" -c "create database $DB template n_d3_after" >/dev/null 2>&1
for f in 20270120a_OPS_stock_forecast_plan 20270121a_OPS_stock_forecast_plan_test_days 20270122a_OPS_stock_prep_plan 20270123a_OPS_stock_prep_plan_from 20270124a_OPS_stock_prep_runouts; do
  $P -d $DB -1 -f $REPO/supabase/migrations/$f.sql >/dev/null 2>&1 || { echo "  FAIL $f did not run"; exit 1; }
done

echo "\n1. The rig's bodies are the live ones"
ok "$(md5of 'stock_explode_lines(uuid,jsonb,text,text)')" 437f972860fe2da0f55bb9c98d2e4dca 'stock_explode_lines: the live md5'
ok "$(md5of '_stock_explode_made(uuid,uuid,numeric,text,uuid[])')" d949ae001e11a6409b114cc47b2d13df '_stock_explode_made: the live md5'
ok "$(md5of 'stock_recipe_cost(uuid,uuid[],text)')" d2ad20dabdac0a050c726f6ac8edca51 'stock_recipe_cost: the live md5'
ok "$(md5of 'stock_plate_costs(uuid,text,integer)')" 807163794582a7ea0c59e903ffeb1bce 'stock_plate_costs: the 20261025a text'
ok "$(md5of 'stock_co__cost_rows(uuid[],uuid[],date)')" 1c3d20f27439425cd1b730e7a7a10fd4 'stock_co__cost_rows: the 20261025a text'

echo "\n2. The worked example, saved through the company saves"
q "insert into menu_items (id, location_id, name, menu_name, pricing, allergens) values
     ('m-ry-lasagne', '$SITE', 'Lasagne', 'Lasagne', '{\"base\": 12}', '{}'), ('m-ry-lasagne1', '$SITE', 'Lasagne one', 'Lasagne one', '{\"base\": 12}', '{}')" >/dev/null
r=$(as "$(cat $HERE/seed.sql)"); [ -n "$(echo $r | grep -i error)" ] && echo "  seed: $r"
q "update inventory_items i set current_cost = v.c from (values ('RY Pasta sheets', 0.004), ('RY Mozzarella', 0.012), ('RY Takeaway box', 0.25),
     ('RY Beef mince', 0.009), ('RY Chopped tomatoes', 0.002), ('RY Bolognese', 0.0037)) v(n, c) where i.name = v.n and i.location_id = '$SITE'" >/dev/null
q "insert into stock_forecast_seed (location_id, menu_item_id, per_1000) values ('$SITE', 'm-ry-lasagne', 20), ('$SITE', 'm-latte_949f370e', 10)" >/dev/null
q "insert into wf_sales_forecast (location_id, org_id, forecast_date, amount)
   select '$SITE', 'a59a6d97-ffaa-470e-8bb7-04cba789f335', d::date, 1000 from generate_series('2027-01-18'::date, '2027-01-24', '1 day') d" >/dev/null
ok "$(q "select string_agg(r.name || ' ' || trim_scale(r.yield_qty) || ' ' || r.yield_unit, ', ' order by r.name) from recipes r where r.name like 'RY %'")" \
  'RY Bolognese batch 10 l, RY Lasagne 4 each, RY Lasagne one 1 each' 'site recipes: Bolognese 10 l, Lasagne 4 portions, Lasagne one 1'
ok "$(q "select string_agg(m.menu_item_id || ' ' || trim_scale(m.portion), ', ' order by 1) from menu_item_recipes m join recipes r on r.id = m.recipe_id where r.name like 'RY %'")" \
  'm-ry-lasagne 1, m-ry-lasagne1 1' 'both dishes linked to their POS items, portion 1'
$P -d $DB -f $HERE/snapshot.sql >/dev/null 2>&1
ok "$([ "$(q "select ry_snap_pg('before')")" -gt 100 ] && echo yes)" yes 'the old rule written down (links, baskets, refunds, daily rows, forecast, prep plan)'
ok "$([ "$(as "select ry_snap_login('before')" | tail -1)" -gt 10 ] && echo yes)" yes 'the old cost reads written down (stock_recipe_cost, stock_plate_costs)'
ok "$(take '[{"itemId":"m-ry-lasagne","qty":1}]' dine-in 'RY Pasta sheets')" '1000/1000' 'before: one Lasagne takes the whole 1 kg of pasta (the yield is not read)'

echo "\n3. The file, as the SQL editor runs it"
row=$($P -d $DB -1 -f $MIG 2>&1 | tail -1)
ok "$row" 't|t|14|1|0|t|t' 'the check row: bodies, portions rule, 14 POS links, 1 not 1 portion (the Lasagne), none in weight or volume, the rule closed, the reads and the portions helper open'
ok "$(q "select proacl::text from pg_proc where oid = 'public.stock_explode_lines(uuid,jsonb,text,text)'::regprocedure")" '{postgres=X/postgres}' 'stock_explode_lines: owner only, as live'
ok "$(q "select proacl::text from pg_proc where oid = 'public.stock_recipe_cost(uuid,uuid[],text)'::regprocedure")" '{postgres=X/postgres,authenticated=X/postgres}' 'stock_recipe_cost: signed in logins, as live'
ok "$(q "select proacl::text from pg_proc where oid = 'public.stock_recipe_portions(numeric,text)'::regprocedure")" '{postgres=X/postgres,authenticated=X/postgres}' 'stock_recipe_portions: signed in logins, never anon (the screens ask it whether this file has run)'
ok "$(as "select public.stock_recipe_portions(4, 'each')" | tail -1)" '4' 'a signed in login asks it and is told 4: the screens divide a sale by the portions'
ok "$(q "select prosecdef::text || array_to_string(proconfig, ';') from pg_proc where oid in ('public.stock_explode_lines(uuid,jsonb,text,text)'::regprocedure, 'public.stock_plate_costs(uuid,text,integer)'::regprocedure, 'public.stock_co__cost_rows(uuid[],uuid[],date)'::regprocedure, 'public.stock_recipe_cost(uuid,uuid[],text)'::regprocedure) group by 1")" \
  'truesearch_path=public, pg_temp' 'all four: security definer, search path public, pg_temp'
row2=$($P -d $DB -1 -f $MIG 2>&1 | tail -1)
ok "$row2" "$row" 'a second paste runs and says the same'

echo "\n4. A sale of the worked example"
L1='[{"itemId":"m-ry-lasagne","qty":1}]'
ok "$(take $L1 dine-in 'RY Pasta sheets')" '250/250' 'eat in: 250 g pasta sheets'
ok "$(take $L1 dine-in 'RY Bolognese')" '500/500' 'eat in: 0.5 l Bolognese (500 ml)'
ok "$(take $L1 dine-in 'RY Mozzarella')" '125/125' 'eat in: 125 g mozzarella'
ok "$(names $L1 dine-in)" 'RY Bolognese,RY Mozzarella,RY Pasta sheets' 'eat in: no box'
ok "$(names $L1 takeaway)" 'RY Bolognese,RY Mozzarella,RY Pasta sheets,RY Takeaway box' 'to go: the same three'
ok "$(take $L1 takeaway 'RY Takeaway box')" '1/1' 'to go: plus 1 box'
ok "$(take $L1 takeaway 'RY Pasta sheets')" '250/250' 'to go: still 250 g pasta'
ok "$(take '[{"itemId":"m-ry-lasagne","qty":3}]' dine-in 'RY Pasta sheets')" '250/750' '3 sold: 250 g each, 750 g in all'
ok "$(take '[{"itemId":"m-ry-lasagne1","qty":1}]' dine-in 'RY Pasta sheets')" '1000/1000' 'Lasagne one (Yield 1): the whole 1 kg, as before'
# the portions rule is written out in the sale, so a sale calls no function for it (a function with a search
# path is never inlined: about 2 microseconds for every recipe line). The control proves the counter sees a call.
calls=$($P -d $DB 2>&1 <<SQL | tail -1
begin;
set local track_functions = 'all';
select coalesce(pg_stat_get_xact_function_calls('public.stock_recipe_portions(numeric,text)'::regprocedure), 0) as n0,
       coalesce(pg_stat_get_xact_function_calls('public.stock_explode_lines(uuid,jsonb,text,text)'::regprocedure), 0) as e0 \gset
select count(*) from public.stock_explode_lines('$SITE', '[{"itemId":"m-ry-lasagne","qty":2},{"itemId":"m-ry-lasagne1","qty":1}]'::jsonb, 'takeaway') \g /dev/null
select coalesce(pg_stat_get_xact_function_calls('public.stock_recipe_portions(numeric,text)'::regprocedure), 0) as n1 \gset
select count(public.stock_recipe_portions(r.yield_qty, r.yield_unit)) from recipes r where r.name like 'RY %' \g /dev/null
select (:n1 - :n0) || '|' || (coalesce(pg_stat_get_xact_function_calls('public.stock_recipe_portions(numeric,text)'::regprocedure), 0) - :n1)
       || '|' || (coalesce(pg_stat_get_xact_function_calls('public.stock_explode_lines(uuid,jsonb,text,text)'::regprocedure), 0) - :e0);
commit;
SQL
)
ok "$calls" '0|3|1' 'a sale (8 recipe lines read) calls stock_recipe_portions 0 times (the first file of 20270129a called it 8 times); the control: 3 calls of it are counted, and the 1 sale'
ok "$(q "select count(*) from ry_snap where phase = 'before' and kind = 'explode' and key like '$SITE|m-ry-lasagne1|%'")" 10 'Lasagne one was written down 10 ways before'
q "begin; update stock_co_item_sites s set supply_mode = 'to_order' from inventory_items i where i.id = s.site_item_id and i.name = 'RY Bolognese' and s.location_id = '$SITE';
   create table ry_mto as select i.name, trim_scale(x.unit_qty_base) as u, x.menu_item_id as m from public.stock_explode_lines('$SITE', '[{\"itemId\":\"m-ry-lasagne\",\"qty\":1},{\"itemId\":\"m-ry-lasagne1\",\"qty\":1}]'::jsonb, 'dine-in') x join inventory_items i on i.id = x.inventory_item_id; commit;" >/dev/null
ok "$(q "select string_agg(name || ' ' || u, ', ' order by name) from ry_mto where m = 'm-ry-lasagne'")" 'RY Beef mince 150, RY Chopped tomatoes 250, RY Mozzarella 125, RY Pasta sheets 250' \
  'made to order: the 0.5 l is 0.05 of the batch (150 g beef of 3 kg, 250 g tomatoes of 5 kg), no Bolognese taken'
ok "$(q "select string_agg(name || ' ' || u, ', ' order by name) from ry_mto where m = 'm-ry-lasagne1'")" 'RY Beef mince 600, RY Chopped tomatoes 1000, RY Mozzarella 500, RY Pasta sheets 1000' \
  'made to order, Yield 1: 2 l is 0.2 of the batch, as before'
q "drop table ry_mto; update stock_co_item_sites s set supply_mode = 'batches' from inventory_items i where i.id = s.site_item_id and i.name = 'RY Bolognese' and s.location_id = '$SITE'" >/dev/null
q "begin; update menu_item_recipes set portion = 0.5 where menu_item_id = 'm-ry-lasagne';
   create table ry_half as select i.name, trim_scale(x.unit_qty_base) as u from public.stock_explode_lines('$SITE', '[{\"itemId\":\"m-ry-lasagne\",\"qty\":1}]'::jsonb, 'dine-in') x join inventory_items i on i.id = x.inventory_item_id; commit;" >/dev/null
ok "$(q "select string_agg(name || ' ' || u, ', ' order by name) from ry_half")" 'RY Bolognese 250, RY Mozzarella 62.5, RY Pasta sheets 125' 'a half portion link: 0.5 of the above'
HALF=$(as "select round((x ->> 'cost')::numeric, 4) from jsonb_array_elements(public.stock_plate_costs('$SITE') -> 'rows') x where x ->> 'menu_item_id' = 'm-ry-lasagne'" | tail -1)
ok "$HALF" '2.1750' 'a half portion link: half the plate (4.35 / 2)'
q "drop table ry_half; update menu_item_recipes set portion = 1 where menu_item_id = 'm-ry-lasagne'" >/dev/null

echo "\n5. The cost of a plate and GP"
cost() { as "select concat_ws('|', round((x ->> 'total')::numeric, 4), round((x ->> 'plate')::numeric, 4), trim_scale((x ->> 'portions')::numeric))
               from stock_co_recipes c, jsonb_array_elements(public.stock_recipe_cost(c.id, array['$SITE'::uuid], $2) -> 'rows') x
              where c.name = '$1' and c.org_id = 'a59a6d97-ffaa-470e-8bb7-04cba789f335'" | tail -1; }
ok "$(cost 'RY Lasagne' null)" '17.4000|4.3500|4' 'stock_recipe_cost eat in: the four lines 17.40, a plate 4.35 (a quarter)'
ok "$(cost 'RY Lasagne' "'takeaway'")" '18.4000|4.6000|4' 'stock_recipe_cost to go: 18.40, a plate 4.60'
ok "$(cost 'RY Lasagne one' null)" '17.4000|17.4000|1' 'Yield 1: the plate is the total'
JS=$(cd $REPO && node --input-type=module -e "
import { computeRecipe } from './src/lib/stock/costing.js';
import { setPortionsRuleLive } from './src/lib/stock/portionsRule.js';
setPortionsRuleLive(true);   // the screens' rule once stock_recipe_portions answers (20270129a has run here)
const it = (id, kind, baseUnit, currentCost) => ({ id, kind, baseUnit, currentCost, itemConversions: [] });
const ctx = { itemsById: { p: it('p', 'PURCHASED', 'g', 0.004), m: it('m', 'PURCHASED', 'g', 0.012), x: it('x', 'PURCHASED', 'each', 0.25), b: it('b', 'PURCHASED', 'g', 0.009), t: it('t', 'PURCHASED', 'g', 0.002), o: it('o', 'MADE', 'ml', null) },
  recipesByOutputItem: { o: { outputItemId: 'o', yieldQty: 10, yieldUnit: 'l', lines: [{ componentItemId: 'b', qty: 3, unit: 'kg' }, { componentItemId: 't', qty: 5, unit: 'kg' }] } } };
const r = { yieldQty: 4, yieldUnit: 'each', wastagePct: 0, lines: [{ componentItemId: 'p', qty: 1, unit: 'kg' }, { componentItemId: 'o', qty: 2, unit: 'l' }, { componentItemId: 'm', qty: 500, unit: 'g' }, { componentItemId: 'x', qty: 4, unit: 'each', orderTypes: ['takeaway'] }] };
const a = computeRecipe(r, { baseUnit: 'each' }, ctx, new Set(), 'dine-in'), b = computeRecipe(r, { baseUnit: 'each' }, ctx, new Set(), 'takeaway');
console.log(a.plateCost.toFixed(2) + '|' + b.plateCost.toFixed(2));" 2>&1)
SQLP=$(as "select concat_ws('|', (select round((x ->> 'plate')::numeric, 2) from stock_co_recipes c, jsonb_array_elements(public.stock_recipe_cost(c.id, array['$SITE'::uuid], null) -> 'rows') x where c.name = 'RY Lasagne'),
                               (select round((x ->> 'plate')::numeric, 2) from stock_co_recipes c, jsonb_array_elements(public.stock_recipe_cost(c.id, array['$SITE'::uuid], 'takeaway') -> 'rows') x where c.name = 'RY Lasagne'))" | tail -1)
ok "$JS" "$SQLP" 'the browser (costing.js) and the database agree to the cent, eat in and to go'
ok "$(as "select round((x ->> 'cost')::numeric, 4) from jsonb_array_elements(public.stock_plate_costs('$SITE') -> 'rows') x where x ->> 'menu_item_id' = 'm-ry-lasagne'" | tail -1)" '4.3500' 'stock_plate_costs (Menu manager, Recipe GP, Multi site menu): 4.35'
q "select ry_snap_pg('after')" >/dev/null; as "select ry_snap_login('after')" >/dev/null
ok "$(q "select concat_ws('|', round(cost, 4), round(sale_price_net, 2), round(gp_pct, 2)) from recipe_cost_daily c join stock_co_recipes r on r.id = c.recipe_id where r.name = 'RY Lasagne' and c.day = '2026-12-01'")" \
  '4.3500|10.00|56.50' 'the daily row: cost 4.35 a plate, 10.00 without tax (12.00 with 20% VAT in), GP 56.5%'
ok "$(q "select concat_ws('|', round(cost, 4), round(gp_pct, 2)) from recipe_cost_daily c join stock_co_recipes r on r.id = c.recipe_id where r.name = 'RY Lasagne one' and c.day = '2026-12-01'")" \
  '17.4000|-74.00' 'the daily row, Yield 1: the whole recipe is the plate, as before'

echo "\n6. The forecast and the prep plan (no change of their own)"
fc() { q "select val from ry_snap where phase = '$1' and kind = 'forecast' and key = '$2'"; }
ok "$(q "select (s ->> 'total') || '|' || (s -> 'direct' ->> '0') from jsonb_array_elements(public.stock_forecast_plan_core('$SITE', '2027-01-18', 7) -> 'stock') s where s ->> 'name' = 'RY Pasta sheets'")" '35000.0000|5000.0000' \
  '20 Lasagne a day: 5 kg pasta sheets a day (5000 g), 35 kg in the week'
ok "$(q "select s -> 'direct' ->> '0' from jsonb_array_elements(public.stock_forecast_plan_core('$SITE', '2027-01-18', 7) -> 'stock') s where s ->> 'name' = 'RY Bolognese'")" '10000.0000' '20 Lasagne a day: 10 l Bolognese (10000 ml)'
ok "$(q "select s -> 'direct' ->> '0' from jsonb_array_elements(public.stock_forecast_plan_core('$SITE', '2027-01-18', 7) -> 'stock') s where s ->> 'name' = 'RY Mozzarella'")" '2500.0000' '20 Lasagne a day: 2.5 kg mozzarella (2500 g)'
ok "$(q "select s -> 'via' ->> '0' from jsonb_array_elements(public.stock_forecast_plan_core('$SITE', '2027-01-18', 7) -> 'stock') s where s ->> 'name' = 'RY Beef mince'")" '3000.0000' 'through the batch: 10 l of Bolognese is 1 batch, 3 kg beef'
ok "$(fc before 'RY Pasta sheets' | cut -d'|' -f3)" '140000.0000' 'before the file the forecast asked for 4 times that (140 kg a week)'
ok "$(q "select (e -> 'need' ->> 0) || '|' || (e -> 'suggested' ->> 0) from jsonb_array_elements(public.stock_prep_plan_core('$SITE', 7, '2027-01-18') -> 'rows') e where e ->> 'name' = 'RY Bolognese batch'")" \
  '10000.0000|10000.0000000000000000' 'the prep plan: 10 l of Bolognese a day, 1 batch'

echo "\n7. Yield 1 is today, to the last digit"
ok "$(same before after explode "not like '%|m-ry-lasagne|%'")" 0 "every other POS link at every site, 1 and 3 sold, 5 order types, Lasagne one too: the same text ($(counted before explode "not like '%|m-ry-lasagne|%'") compared)"
ok "$(same before after basket "not like '%lasagne and a latte%'")" 0 "baskets with modifiers and a voided line: the same ($(counted before basket "not like '%lasagne and a latte%'") compared)"
ok "$(same before after refund "not like '%|m-ry-lasagne'")" 0 "a part refund (refundQty) of every other link: the same ($(counted before refund "not like '%|m-ry-lasagne'") compared)"
ok "$(same before after daily "not like '%|RY Lasagne'")" 0 "every other daily cost row (cost, cost per yield, price, GP): the same ($(counted before daily "not like '%|RY Lasagne'") compared)"
ok "$(q "select count(*) from (select * from ry_snap where phase = 'before' and kind = 'cost' and key not like 'RY Lasagne|%') a
          full join (select * from ry_snap where phase = 'after' and kind = 'cost' and key not like 'RY Lasagne|%') b on b.key = a.key
         where a.key is null or b.key is null
            or a.val::jsonb is distinct from (b.val::jsonb - 'avg_plate' - 'rows') || jsonb_build_object('rows',
               (select coalesce(jsonb_agg(x - 'portions' - 'plate' order by o), '[]'::jsonb) from jsonb_array_elements(b.val::jsonb -> 'rows') with ordinality t(x, o)))")" 0 \
  "every other stock_recipe_cost answer, eat in and to go: every old key the same, only portions and plate added ($(counted before cost "not like 'RY Lasagne|%'") compared)"
ok "$(q "select count(*) from ry_snap b, jsonb_array_elements(b.val::jsonb -> 'rows') x where b.phase = 'after' and b.kind = 'cost' and b.key not like 'RY Lasagne|%'
          and ((x ->> 'portions')::numeric <> 1 or (x ->> 'plate') is distinct from (x ->> 'total'))")" 0 "and there the plate is the total, the very same number ($(q "select count(*) from ry_snap b, jsonb_array_elements(b.val::jsonb -> 'rows') x where b.phase = 'after' and b.kind = 'cost' and b.key not like 'RY Lasagne|%'") site rows)"
ok "$(same before after plate "not like '%|m-ry-lasagne'")" 0 "every other stock_plate_costs row: the same ($(counted before plate "not like '%|m-ry-lasagne'") compared)"
ok "$(same before after forecast "not like 'RY %'")" 0 "every other forecast row (the latte's milk, beans and cups): the same ($(counted before forecast "not like 'RY %'") compared)"
ok "$(same before after prep "not like 'RY %'")" 0 "every other prep plan row: the same ($(counted before prep "not like 'RY %'") compared)"

echo "\n8. The rollback, then the file again"
rb=$($P -d $DB -1 -f $RB 2>&1 | tail -1)
ok "$rb" 't|t|1|RY Lasagne (Location 2)' 'the rollback check row: the bodies back, the helper gone, and the one dish of 4 portions named (it now takes every line in full)'
ok "$(md5of 'stock_explode_lines(uuid,jsonb,text,text)')" 437f972860fe2da0f55bb9c98d2e4dca 'stock_explode_lines: the live md5 again'
ok "$(md5of 'stock_recipe_cost(uuid,uuid[],text)')" d2ad20dabdac0a050c726f6ac8edca51 'stock_recipe_cost: the live md5 again'
ok "$(md5of 'stock_plate_costs(uuid,text,integer)')" 807163794582a7ea0c59e903ffeb1bce 'stock_plate_costs: the 20261025a md5 again'
ok "$(md5of 'stock_co__cost_rows(uuid[],uuid[],date)')" 1c3d20f27439425cd1b730e7a7a10fd4 'stock_co__cost_rows: the 20261025a md5 again'
ok "$(q "select proacl::text from pg_proc where oid = 'public.stock_plate_costs(uuid,text,integer)'::regprocedure")" '{postgres=X/postgres,authenticated=X/postgres}' 'grants as before'
q "select ry_snap_pg('back')" >/dev/null; as "select ry_snap_login('back')" >/dev/null
for k in explode basket refund daily cost plate forecast prep; do ok "$(same before back $k)" 0 "after the rollback, every $k figure is the one before the file (the Lasagne too)"; done
ok "$($P -d $DB -1 -f $RB 2>&1 | tail -1)" 't|t|1|RY Lasagne (Location 2)' 'a second rollback runs and says the same'
ok "$($P -d $DB -1 -f $MIG 2>&1 | tail -1)" "$row" 'the file again after the rollback'

echo "\n9. A real sale through the drainer: the stock taken and the theoretical cost"
q "insert into closed_checks (id, location_id, items, order_type, source, ref, closed_at, subtotal, total, tax_amount, tenders) values
   ('ry-c1', '$SITE', '[{\"itemId\":\"m-ry-lasagne\",\"qty\":1,\"price\":12,\"uid\":\"u1\"},{\"itemId\":\"m-ry-lasagne1\",\"qty\":1,\"price\":12,\"uid\":\"u2\"}]', 'dine-in', 'pos', 'RY1', now() - interval '1 minute', 24, 24, 4, '[{\"method\":\"card\",\"amount\":24}]'),
   ('ry-c2', '$SITE', '[{\"itemId\":\"m-ry-lasagne\",\"qty\":2,\"price\":12,\"uid\":\"u1\"}]', 'takeaway', 'pos', 'RY2', now() - interval '1 minute', 24, 24, 4, '[{\"method\":\"card\",\"amount\":24}]')" >/dev/null
q "call public.stock_outbox_drain(10, 50, 0.05, true)" >/dev/null 2>&1
mv() { q "select coalesce(trim_scale(sum(m.qty_base))::text, '') from stock_movements m join inventory_items i on i.id = m.inventory_item_id
            where m.source_type = 'closed_check' and m.source_id = '$1' and i.name = '$2' and m.movement_type = 'SALE_DEPLETION'"; }
ok "$(mv ry-c1 'RY Pasta sheets')" '-1250' 'check 1 (a Lasagne and a Lasagne one, eat in): 250 g + 1000 g of pasta off'
ok "$(mv ry-c1 'RY Takeaway box')" '' 'check 1: no box'
ok "$(mv ry-c2 'RY Pasta sheets')" '-500' 'check 2 (2 Lasagne to go): 500 g of pasta off'
ok "$(mv ry-c2 'RY Takeaway box')" '-2' 'check 2: 2 boxes off'
ok "$(q "select string_agg((x ->> 'n') || '=' || round((x ->> 'c')::numeric, 2), ' ' order by (x ->> 'n')::int) from stock_sale_takes t, jsonb_array_elements(t.lines) x where t.check_id = 'ry-c1'")" '1=4.35 2=17.40' \
  'the theoretical cost of each line: 4.35 a Lasagne (the plate), 17.40 a Lasagne one (Yield 1)'
DAY=$(q "select d.business_day from public.stock_co__venue_day('$SITE', now() - interval '1 minute') d")
q "select public.sales_day_sums_rebuild('$SITE', '$DAY', '$DAY')" >/dev/null
ok "$(q "select string_agg(menu_item_id || ' ' || order_type || ' ' || round(theo_cost, 2), ', ' order by menu_item_id, order_type) from sales_day_sums where location_id = '$SITE' and business_day = '$DAY'")" \
  'm-ry-lasagne dine-in 4.35, m-ry-lasagne takeaway 9.20, m-ry-lasagne1 dine-in 17.40' 'theo_cost in sales_day_sums: 4.35 a plate eaten in, 2 x 4.60 to go, 17.40 for Yield 1'

echo "\n$([ $fails -eq 0 ] && echo PASS || echo FAIL): $((checks - fails))/$checks checks"
[ $fails -eq 0 ]

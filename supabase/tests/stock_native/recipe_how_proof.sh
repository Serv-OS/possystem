#!/bin/zsh
# recipe_how_proof.sh: proves 20270101a_OPS_stock_import_recipe_how.sql (and its rollback) on the
# throwaway local PostgreSQL the stock_native rig builds. It never connects to Supabase.
#
#   STOCKN_KEEP=1 STOCKN_STOP_AT=40 node supabase/tests/stock_native/run.mjs --drop3 --quick
#   # the last line prints:  kept: psql -h <dir> -p <port> -U postgres -d n_prop0
#   zsh supabase/tests/stock_native/recipe_how_proof.sh <dir> <port>
#
# It copies the rig's n_d3_after database, runs the US units file, 20261208a and 20261230a (so the import
# functions are byte for byte the live ones), then checks: the paste and a second paste; a How that is
# not one of the three, or a How on a dish, is a problem on the check screen; the commit sets Made here
# and Made to order at the site through stock_co__set_how (the site's item becomes MADE, the change log
# says import), leaves a Prep row with no How exactly as before (Purchased, no price), and a dish that
# uses the made items is costed from their recipes, with a free item (a price of 0) counted as 0; Made
# to order while the site holds the item is refused in words and the rest of the import stands; a second
# run changes nothing; the recipe read names the made item; a recipe linked to a POS item takes that item's
# Multi site menu product as its Menu product; an item that had a price of 0 before the paste is costed by
# the paste; the rollback.
# Exit code 0 only when every check holds.
set -u
H=$1; PORT=$2
REPO=${0:A:h}/../../..
MIG=$REPO/supabase/migrations/20270101a_OPS_stock_import_recipe_how.sql
RB=$REPO/supabase/migrations/20270101a_OPS_stock_import_recipe_how_ROLLBACK.sql
OWNER=10000000-0000-4000-8000-00000000000a
ORG=a59a6d97-ffaa-470e-8bb7-04cba789f335
LOC2=c3ebfa7f-61b3-4fbc-a192-e7e3949f370e
P=(psql -h $H -p $PORT -U postgres -X -q -A -t -v ON_ERROR_STOP=1)
fails=0; checks=0
ok() { checks=$((checks+1)); if [ "$1" = "$2" ]; then echo "  ok   $3"; else echo "  FAIL $3 (got: $1, want: $2)"; fails=$((fails+1)); fi }
q() { $P -d rh_t -c "$1" 2>&1; }
as() { $P -d rh_t 2>&1 <<SQL
begin;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"$OWNER","aal":"aal2","is_anonymous":false,"aud":"authenticated"}', true) \g /dev/null
set local role authenticated;
$1;
commit;
SQL
}
run_queue() { for i in 1 2 3 4 5 6 7 8; do n=$(q "select coalesce(min(id)::text, '') from stock_save_queue where status = 'waiting' and due_at <= now()"); [ -z "$n" ] && break; q "select public.stock_co__run_job($n)" >/dev/null; done; }
md5s() { q "select string_agg(md5(p.prosrc), ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('stock_co__import_check_row', 'stock_co__import_apply', 'stock_recipe_detail', 'stock_co__cost_step')"; }
stage() { as "select public.stock_import_stage(null, '$1'::jsonb, '{\"org_id\":\"$ORG\",\"source\":\"csv\",\"file_name\":\"$2\",\"sites\":[\"$3\"]}'::jsonb)"; }
field() { echo "$1" | python3 -c "import sys,json; d=json.loads(sys.stdin.read().strip().splitlines()[-1]); print(eval('d'+sys.argv[1]))" "$2" 2>/dev/null; }
item() { echo "{\"row_no\":$1,\"kind\":\"item\",\"data\":{\"name\":\"$2\",\"base_unit\":\"$3\",\"type\":\"food\"}}"; }
# a prep recipe that makes the item of its own name: 10 Lemons make 20 each; $3 is the how piece ('' = none)
prep() { echo "{\"row_no\":$1,\"kind\":\"recipe\",\"data\":{\"name\":\"$2\",\"kind\":\"prep\",\"yield_qty\":20,\"yield_unit\":\"each\",\"output_item\":\"$2\",\"lines\":[{\"item\":\"Lemons\",\"qty\":10,\"unit\":\"each\"}$4]$3}}"; }
dish() { echo "{\"row_no\":$1,\"kind\":\"recipe\",\"data\":{\"name\":\"$2\",\"kind\":\"dish\",\"yield_qty\":1,\"yield_unit\":\"each\",\"lines\":[$3]$4}}"; }
how_at() { q "select coalesce((select s.how from stock_co_recipe_sites s join stock_co_recipes c on c.id = s.recipe_id where c.org_id = '$ORG' and c.archived_at is null and c.name = '$1' and s.location_id = '$LOC2'), '')"; }
kind_at() { q "select coalesce((select ii.kind from stock_co_items i join stock_co_item_sites s on s.item_id = i.id and s.location_id = '$LOC2' join inventory_items ii on ii.id = s.site_item_id where i.org_id = '$ORG' and i.archived_at is null and i.name = '$1'), '')"; }
# one line of a recipe's cost at the site: '<cost to 4 places>/<missing>' for the component of that name
line_cost() { q "select coalesce(round(x.cost, 4)::text, '') || '/' || coalesce(x.missing, '') from stock_co_recipes c, lateral public.stock_co__recipe_cost_at(c.id, '$LOC2', null) x join stock_co_items i on i.id = x.component_item_id where c.org_id = '$ORG' and c.archived_at is null and c.name = '$1' and i.name = '$2'"; }
notes() { q "select coalesce(string_agg(x, ' || '), '') from (select jsonb_array_elements(coalesce(progress -> 'refused', '[]'::jsonb)) ->> 'error' as x from stock_save_queue where id = (select queue_id from stock_co_import_jobs where id = '$1')) t"; }

$P -d postgres -c "drop database if exists rh_t with (force)" -c "create database rh_t template n_d3_after" >/dev/null 2>&1
for f in 20261120c_OPS_stock_us_units.sql 20261208a_OPS_stock_import_unit_bridges.sql 20261230a_OPS_stock_import_pos_item_link.sql; do $P -d rh_t -f $REPO/supabase/migrations/$f >/dev/null 2>&1; done
BEFORE=$(md5s)
cost_at() { q "select coalesce((select round(ii.current_cost, 4)::text from stock_co_items i join stock_co_item_sites s on s.item_id = i.id and s.location_id = '$LOC2' join inventory_items ii on ii.id = s.site_item_id where i.org_id = '$ORG' and i.archived_at is null and i.name = '$1'), 'none')"; }
# before the paste: an item with a price of 0 has no cost at all (the old rule)
r=$(stage "[$(item 1000002 'RH Free' each),{\"row_no\":2000002,\"kind\":\"supplier\",\"data\":{\"name\":\"RH In house\"}},{\"row_no\":3000002,\"kind\":\"supplier_item\",\"data\":{\"supplier\":\"RH In house\",\"item\":\"RH Free\",\"pack_qty\":1,\"inner_qty\":1,\"inner_unit\":\"each\",\"pack_price\":0,\"currency\":\"GBP\"}}]" free.csv $LOC2); JOB=$(field "$r" "['job_id']")
as "select public.stock_import_commit('$JOB')" >/dev/null; run_queue

echo "== 0. before"
ok "$(cost_at 'RH Free')" "none" "an item with a price of 0 has no cost before the paste"

echo "== 1. the paste"
out=$($P -d rh_t -f $MIG 2>&1); ok "$?" "0" "the file runs (${out##*$'\n'})"
AFTER=$(md5s)
ok "$([ "$BEFORE" != "$AFTER" ] && echo changed)" "changed" "the four functions are replaced"
out=$($P -d rh_t -f $MIG 2>&1); ok "$?" "0" "a second paste is harmless"
ok "$(md5s)" "$AFTER" "and leaves the same four bodies"
ok "$(cost_at 'RH Free')" "0.0000" "the paste costs the item that already had a price of 0"

echo "== 2. the check screen"
r=$(stage "[$(item 1000002 'RH Check' each),$(prep 5000002 'RH Check' ',"how":"sometimes"' ''),$(dish 5000003 'RH Dish How' '{"item":"Lemons","qty":1,"unit":"each"}' ',"how":"batches"'),$(prep 5000004 'RH Check' ',"how":"batches"' '')]" check.csv $LOC2)
JOB=$(field "$r" "['job_id']")
ok "$(q "select problem from stock_co_import_rows where job_id = '$JOB' and row_no = 5000002")" "How must be Made here, Made to order or Bought in." "a How that is not one of the three is a problem, in words"
ok "$(q "select problem from stock_co_import_rows where job_id = '$JOB' and row_no = 5000003")" "Only a Prep or Batch recipe has a How. Leave it empty for a dish." "a How on a dish is a problem, in words"
ok "$(q "select action from stock_co_import_rows where job_id = '$JOB' and row_no = 5000004")" "new" "a Prep row with Made here reads New"
as "select public.stock_import_cancel('$JOB')" >/dev/null

echo "== 3. the commit"
L0=$(q "select count(*) from stock_change_log where field = 'how' and source = 'import'")
M0=$(q "select count(*) || '/' || coalesce(sum(qty_base), 0) from stock_movements")
ROWS="[$(item 1000002 'RH Dough' each),$(item 1000003 'RH Trim' each),$(item 1000004 'RH Plain' each),$(item 1000005 'RH Water' each),
{\"row_no\":3000002,\"kind\":\"supplier_item\",\"data\":{\"supplier\":\"RH In house\",\"item\":\"RH Water\",\"pack_qty\":1,\"inner_qty\":1,\"inner_unit\":\"each\",\"pack_price\":0,\"currency\":\"GBP\"}},
$(prep 5000002 'RH Dough' ',"how":"batches"' ',{"item":"RH Water","qty":5,"unit":"each"}'),
$(prep 5000003 'RH Trim' ',"how":"to_order"' ''),
$(prep 5000004 'RH Plain' '' ''),
$(dish 5000005 'RH Pizza' '{"item":"RH Dough","qty":1,"unit":"each"},{"item":"RH Trim","qty":2,"unit":"each"},{"item":"RH Plain","qty":1,"unit":"each"}' ',"till_product":"Latte"'),
$(dish 5000006 'RH No Menu' '{"item":"Lemons","qty":1,"unit":"each"}' ',"till_product":"Lemonade"')]"
LATTE=$(q "select ps.product_id from msm_product_sites ps join menu_items m on m.id = ps.venue_item_id and m.location_id = ps.location_id where ps.location_id = '$LOC2' and m.name = 'Latte' limit 1")
q "update stock_co_recipes set msm_product_id = null where org_id = '$ORG' and msm_product_id = '$LATTE'" >/dev/null
r=$(stage "$ROWS" how.csv $LOC2); JOB=$(field "$r" "['job_id']")
ok "$(field "$r" "['counts']['problem']")" "0" "items, a free price, three prep recipes and two dishes: no problems"
as "select public.stock_import_commit('$JOB')" >/dev/null; run_queue
ok "$(q "select status from stock_co_import_jobs where id = '$JOB'")" "done" "the real queue commits it"
ok "$(notes $JOB)" "" "with no notes"
ok "$(how_at 'RH Dough')/$(kind_at 'RH Dough')" "batches/MADE" "Made here: the How is set and the site's item is MADE"
ok "$(how_at 'RH Trim')/$(kind_at 'RH Trim')" "to_order/MADE" "Made to order: the How is set and the site's item is MADE"
ok "$(how_at 'RH Plain')/$(kind_at 'RH Plain')" "/PURCHASED" "a Prep row with no How is exactly as before"
ok "$(cost_at 'RH Water')" "0.0000" "an item with a price of 0 costs 0 at the site, not nothing"
ok "$(line_cost 'RH Pizza' 'RH Dough')" "0.1500/" "the dish costs the Made here item from its recipe (10 Lemons at 0.30 and free water make 20)"
ok "$(line_cost 'RH Pizza' 'RH Trim')" "0.3000/" "and the Made to order item from its recipe"
ok "$(line_cost 'RH Pizza' 'RH Plain')" "/no price" "the item with no How still says no price, as before"
ok "$(( $(q "select count(*) from stock_change_log where field = 'how' and source = 'import'") - L0 ))" "2" "the two Hows are in the change log as import"
ok "$(q "select count(*) || '/' || coalesce(sum(qty_base), 0) from stock_movements")" "$M0" "nothing was posted to the ledger"
RID=$(q "select id from stock_co_recipes where org_id = '$ORG' and name = 'RH Dough' and archived_at is null")
ok "$(as "select public.stock_recipe_detail('$RID') -> 'recipe' ->> 'output_item_name'" | tail -1)" "RH Dough" "the recipe read names its made item"
PID=$(q "select id from stock_co_recipes where org_id = '$ORG' and name = 'RH Pizza' and archived_at is null")
ok "$(as "select coalesce(public.stock_recipe_detail('$PID') -> 'recipe' ->> 'output_item_name', 'null')" | tail -1)" "null" "and a dish has none"

ok "$(q "select coalesce(msm_product_id::text, '') from stock_co_recipes where id = '$PID'")" "$LATTE" "a recipe linked to a POS item takes that item's Multi site menu product as its Menu product"
ok "$(q "select count(*) from stock_change_log where entity = 'recipe' and entity_id = '$PID' and field = 'msm_product_id' and source = 'import'")" "1" "and the change log says so, as import"
ok "$(q "select coalesce(msm_product_id::text, 'none') from stock_co_recipes where org_id = '$ORG' and name = 'RH No Menu' and archived_at is null")" "none" "a POS item that is not in the Multi site menu leaves the Menu product empty"

echo "== 4. again, and a refusal"
SNAP() { q "select md5(coalesce(string_agg(s.recipe_id::text || coalesce(s.how, '-') || s.row_version::text, ',' order by s.recipe_id), '')) from stock_co_recipe_sites s where s.location_id = '$LOC2'"; }
S0=$(SNAP)
r=$(stage "$ROWS" how.csv $LOC2); JOB=$(field "$r" "['job_id']")
ok "$(field "$r" "['counts']['problem']")" "0" "the same file again: no problems"
as "select public.stock_import_commit('$JOB')" >/dev/null; run_queue
ok "$(SNAP)" "$S0" "committing it leaves every How and row version exactly as it was"
ok "$(( $(q "select count(*) from stock_change_log where field = 'how' and source = 'import'") - L0 ))" "2" "and writes no second line in the change log"
ok "$(q "select count(*) from stock_change_log where entity = 'recipe' and entity_id = '$PID' and field = 'msm_product_id' and source = 'import'")" "1" "nor a second Menu product line"
# the site now holds some of the Made here item: Made to order must be refused in words, the rest stands
q "update inventory_items ii set on_hand = 3 from stock_co_item_sites s join stock_co_items i on i.id = s.item_id where ii.id = s.site_item_id and s.location_id = '$LOC2' and i.org_id = '$ORG' and i.name = 'RH Dough'" >/dev/null
r=$(stage "[$(prep 5000002 'RH Dough' ',"how":"to_order"' ',{"item":"RH Water","qty":5,"unit":"each"}'),$(prep 5000004 'RH Plain' ',"how":"batches"' '')]" refuse.csv $LOC2); JOB=$(field "$r" "['job_id']")
as "select public.stock_import_commit('$JOB')" >/dev/null; run_queue
ok "$(q "select status from stock_co_import_jobs where id = '$JOB'")" "done" "an import with one refused How still finishes"
ok "$(notes $JOB | grep -c 'Use it up or count it to zero first, then switch to Made to order')" "1" "the refusal is said in the import's notes"
ok "$(how_at 'RH Dough')" "batches" "the refused recipe keeps its How"
ok "$(how_at 'RH Plain')/$(kind_at 'RH Plain')" "batches/MADE" "and the other row of the file is done"

echo "== 5. the rollback"
out=$($P -d rh_t -f $RB 2>&1); ok "$?" "0" "the rollback runs (${out##*$'\n'})"
ok "$(md5s)" "$BEFORE" "the four functions are the bodies from before, by md5"
ok "$(how_at 'RH Trim')" "to_order" "a How the import set stays"
r=$(stage "[$(prep 5000002 'RH Trim' ',"how":"sometimes"' '')]" after.csv $LOC2); JOB=$(field "$r" "['job_id']")
ok "$(field "$r" "['counts']['problem']")" "0" "after the rollback a How is ignored again (no problem)"
as "select public.stock_import_cancel('$JOB')" >/dev/null
out=$($P -d rh_t -f $RB 2>&1); ok "$?" "0" "a second rollback is harmless"
out=$($P -d rh_t -f $MIG 2>&1); ok "$?" "0" "and the file can be run again after its rollback"
ok "$(md5s)" "$AFTER" "giving the same four bodies"

echo
echo "$([ $fails -eq 0 ] && echo PASS || echo FAIL): $((checks-fails))/$checks checks"
exit $([ $fails -eq 0 ] && echo 0 || echo 1)

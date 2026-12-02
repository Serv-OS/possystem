#!/bin/zsh
# pos_item_link_proof.sh: proves 20261230a_OPS_stock_import_pos_item_link.sql (and its rollback) on the
# throwaway local PostgreSQL the stock_native rig builds. It never connects to Supabase.
#
#   STOCKN_KEEP=1 STOCKN_STOP_AT=40 node supabase/tests/stock_native/run.mjs --drop3 --quick
#   # the last line prints:  kept: psql -h <dir> -p <port> -U postgres -d n_prop0
#   zsh supabase/tests/stock_native/pos_item_link_proof.sh <dir> <port>
#
# It copies the rig's n_d3_after database, runs the US units file and 20261208a (so the two import
# functions are byte for byte the live ones), then checks: the paste and a second paste; a POS item no
# site has is a problem on the check screen; the commit links a recipe by the product's name and by its
# id, leaves a row with no POS item unlinked as before, moves a product's link from another recipe,
# says so when a site has no such product or two of that name (the recipe is still on there); a second
# run changes nothing; the rollback.
# Exit code 0 only when every check holds.
set -u
H=$1; PORT=$2
REPO=${0:A:h}/../../..
MIG=$REPO/supabase/migrations/20261230a_OPS_stock_import_pos_item_link.sql
RB=$REPO/supabase/migrations/20261230a_OPS_stock_import_pos_item_link_ROLLBACK.sql
OWNER=10000000-0000-4000-8000-00000000000a
ORG=a59a6d97-ffaa-470e-8bb7-04cba789f335
PROVO=7218c716-eeb4-4f96-b284-f3500823595c
LOC2=c3ebfa7f-61b3-4fbc-a192-e7e3949f370e
P=(psql -h $H -p $PORT -U postgres -X -q -A -t -v ON_ERROR_STOP=1)
fails=0; checks=0
ok() { checks=$((checks+1)); if [ "$1" = "$2" ]; then echo "  ok   $3"; else echo "  FAIL $3 (got: $1, want: $2)"; fails=$((fails+1)); fi }
q() { $P -d pl_t -c "$1" 2>&1; }
as() { $P -d pl_t 2>&1 <<SQL
begin;
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"$OWNER","aal":"aal2","is_anonymous":false,"aud":"authenticated"}', true) \g /dev/null
set local role authenticated;
$1;
commit;
SQL
}
run_queue() { for i in 1 2 3 4 5 6 7 8; do n=$(q "select coalesce(min(id)::text, '') from stock_save_queue where status = 'waiting' and due_at <= now()"); [ -z "$n" ] && break; q "select public.stock_co__run_job($n)" >/dev/null; done }
md5s() { q "select string_agg(md5(p.prosrc), ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('stock_co__import_check_row', 'stock_co__import_apply')"; }
stage() { as "select public.stock_import_stage(null, '$1'::jsonb, '{\"org_id\":\"$ORG\",\"source\":\"csv\",\"file_name\":\"$2\",\"sites\":[\"$3\"]}'::jsonb)"; }
field() { echo "$1" | python3 -c "import sys,json; d=json.loads(sys.stdin.read().strip().splitlines()[-1]); print(eval('d'+sys.argv[1]))" "$2" 2>/dev/null; }
# the POS product a recipe is linked to at a site, by the recipe's name ('' = none)
linked() { q "select coalesce((select m.name from stock_co_recipes c join stock_co_recipe_sites s on s.recipe_id = c.id and s.location_id = '$2' join menu_items m on m.id = s.site_menu_item_id and m.location_id = '$2' where c.org_id = '$ORG' and c.name = '$1' and c.archived_at is null), '')"; }
site_link() { q "select count(*) from menu_item_recipes x join stock_co_recipe_sites s on s.site_recipe_id = x.recipe_id and s.location_id = x.location_id join stock_co_recipes c on c.id = s.recipe_id where c.name = '$1' and x.location_id = '$2' and x.menu_item_id = s.site_menu_item_id"; }
on_at() { q "select count(*) from stock_co_recipes c join stock_co_recipe_sites s on s.recipe_id = c.id where c.name = '$1' and s.location_id = '$2' and s.on_here"; }
dish() { echo "{\"row_no\":$1,\"kind\":\"recipe\",\"data\":{\"name\":\"$2\",\"kind\":\"dish\",\"yield_qty\":1,\"yield_unit\":\"each\",\"lines\":[{\"item\":\"Lemons\",\"qty\":1,\"unit\":\"each\"}]$3}$4}"; }

$P -d postgres -c "drop database if exists pl_t with (force)" -c "create database pl_t template n_d3_after" >/dev/null 2>&1
$P -d pl_t -f $REPO/supabase/migrations/20261120c_OPS_stock_us_units.sql >/dev/null 2>&1
$P -d pl_t -f $REPO/supabase/migrations/20261208a_OPS_stock_import_unit_bridges.sql >/dev/null 2>&1
BEFORE=$(md5s)
SOUP=$(q "select id from menu_items where location_id = '$LOC2' and name = 'Soup Bowl' and not coalesce(archived, false) limit 1")
# two live products called the same at Location 2, and one that only Location 2 has
q "insert into menu_items (id, location_id, name, type) select 'pl-flat-white-2', location_id, name, type from menu_items where location_id = '$LOC2' and name = 'Flat White' limit 1" >/dev/null
q "insert into menu_items (id, location_id, name, type) values ('pl-only-loc2', '$LOC2', 'PL Only Here', 'simple')" >/dev/null

echo "== 1. the paste"
out=$($P -d pl_t -f $MIG 2>&1); ok "$?" "0" "the file runs (${out##*$'\n'})"
AFTER=$(md5s)
ok "$([ "$BEFORE" != "$AFTER" ] && echo changed)" "changed" "the two functions are replaced"
out=$($P -d pl_t -f $MIG 2>&1); ok "$?" "0" "a second paste is harmless"
ok "$(md5s)" "$AFTER" "and leaves the same two bodies"

echo "== 2. the check screen"
r=$(stage "[$(dish 5000002 'PL Bad' ',"till_product":"No Such Product"' ''),$(dish 5000003 'PL Good' ',"till_product":"lemonade"' '')]" check.csv $LOC2)
JOB=$(field "$r" "['job_id']")
ok "$(field "$r" "['counts']['problem']")/$(field "$r" "['counts']['new']")" "1/1" "a POS item no site has is a problem; one a site has reads New (case blind)"
ok "$(q "select problem from stock_co_import_rows where job_id = '$JOB' and row_no = 5000002")" "No POS product called No Such Product at any site. Correct it, or leave the POS item empty." "and it is said in words"
as "select public.stock_import_cancel('$JOB')" >/dev/null

echo "== 3. the commit"
OLD_LATTE=$(q "select coalesce((select c.name from menu_item_recipes x join stock_co_recipe_sites s on s.site_recipe_id = x.recipe_id join stock_co_recipes c on c.id = s.recipe_id join menu_items m on m.id = x.menu_item_id and m.location_id = '$LOC2' where x.location_id = '$LOC2' and m.name = 'Latte'), '')")
ROWS="[$(dish 5000002 'PL By Name' ',"till_product":"Lemonade"' ''),
$(dish 5000003 'PL By Id' ",\"till_product\":\"$SOUP\"" ''),
$(dish 5000004 'PL No Item' '' ''),
$(dish 5000005 'PL Two Names' ',"till_product":"Flat White"' ''),
$(dish 5000006 'PL Takes Latte' ',"till_product":"Latte"' ''),
$(dish 5000007 'PL Two Sites' ',"till_product":"PL Only Here"' ",\"sites\":[\"$PROVO\",\"$LOC2\"]")]"
M0=$(q "select count(*) || '/' || coalesce(sum(qty_base), 0) from stock_movements")
L0=$(q "select count(*) from stock_change_log where entity = 'menu_link' and source = 'import'")
r=$(stage "$ROWS" links.csv $LOC2); JOB=$(field "$r" "['job_id']")
ok "$(field "$r" "['counts']['problem']")/$(field "$r" "['counts']['new']")" "0/6" "six recipe rows, no problems"
as "select public.stock_import_commit('$JOB')" >/dev/null; run_queue
ok "$(q "select status from stock_co_import_jobs where id = '$JOB'")" "done" "the real queue commits it"
ok "$(linked 'PL By Name' $LOC2)/$(site_link 'PL By Name' $LOC2)" "Lemonade/1" "a POS item given by name is linked (company row and the site's menu_item_recipes row)"
ok "$(linked 'PL By Id' $LOC2)/$(site_link 'PL By Id' $LOC2)" "Soup Bowl/1" "a POS item given by its id at the site is linked"
ok "$(linked 'PL No Item' $LOC2)/$(on_at 'PL No Item' $LOC2)" "/1" "a row with no POS item is on at the site with no link, as before"
ok "$(linked 'PL Two Names' $LOC2)/$(on_at 'PL Two Names' $LOC2)" "/1" "two live products of that name: no link, the recipe is still on"
ok "$(linked 'PL Takes Latte' $LOC2)" "Latte" "a product that had another recipe now has this one"
[ -n "$OLD_LATTE" ] && ok "$(linked "$OLD_LATTE" $LOC2)" "" "and the recipe it had ($OLD_LATTE) no longer claims it"
ok "$(q "select count(*) from menu_item_recipes x join menu_items m on m.id = x.menu_item_id and m.location_id = '$LOC2' where x.location_id = '$LOC2' and m.name = 'Latte'")" "1" "one link row for that product, not two"
ok "$(linked 'PL Two Sites' $LOC2)/$(linked 'PL Two Sites' $PROVO)/$(on_at 'PL Two Sites' $PROVO)" "PL Only Here//1" "a row for two sites: linked where the product is, on with no link where it is not"
NOTES=$(q "select coalesce(string_agg(x, ' || '), '') from (select jsonb_array_elements(coalesce(progress -> 'refused', '[]'::jsonb)) ->> 'error' as x from stock_save_queue where id = (select queue_id from stock_co_import_jobs where id = '$JOB')) t")
ok "$(echo "$NOTES" | grep -c '2 POS products are called Flat White at this site')" "1" "the import says which name two products share"
ok "$(echo "$NOTES" | grep -c 'No POS product called PL Only Here at this site')" "1" "and which site has no such product"
ok "$(( $(q "select count(*) from stock_change_log where entity = 'menu_link' and source = 'import'") - L0 ))" "4" "the four links are in the change log as import"
ok "$(q "select count(*) || '/' || coalesce(sum(qty_base), 0) from stock_movements")" "$M0" "nothing was posted to the ledger"

echo "== 4. again"
SNAP() { q "select md5(coalesce(string_agg(x.location_id::text || x.menu_item_id || x.recipe_id::text, ',' order by x.location_id, x.menu_item_id), '')) from menu_item_recipes x"; }
S0=$(SNAP)
r=$(stage "$ROWS" links.csv $LOC2); JOB=$(field "$r" "['job_id']")
ok "$(field "$r" "['counts']['same']")" "6" "the same file again: six Same"
as "select public.stock_import_commit('$JOB')" >/dev/null; run_queue
ok "$(SNAP)" "$S0" "committing it leaves every link exactly as it was"
ok "$(( $(q "select count(*) from stock_change_log where entity = 'menu_link' and source = 'import'") - L0 ))" "4" "and writes no second link line in the change log"

echo "== 5. the rollback"
out=$($P -d pl_t -f $RB 2>&1); ok "$?" "0" "the rollback runs (${out##*$'\n'})"
ok "$(md5s)" "$BEFORE" "the two functions are the bodies from before, by md5"
ok "$(linked 'PL By Name' $LOC2)" "Lemonade" "links the import made stay"
r=$(stage "[$(dish 5000002 'PL After' ',"till_product":"No Such Product"' '')]" after.csv $LOC2); JOB=$(field "$r" "['job_id']")
ok "$(field "$r" "['counts']['problem']")" "0" "after the rollback a POS item is ignored again (no problem, no link)"
as "select public.stock_import_cancel('$JOB')" >/dev/null
out=$($P -d pl_t -f $RB 2>&1); ok "$?" "0" "a second rollback is harmless"
out=$($P -d pl_t -f $MIG 2>&1); ok "$?" "0" "and the file can be run again after its rollback"
ok "$(md5s)" "$AFTER" "giving the same two bodies"

echo
echo "$([ $fails -eq 0 ] && echo PASS || echo FAIL): $((checks-fails))/$checks checks"
exit $([ $fails -eq 0 ] && echo 0 || echo 1)

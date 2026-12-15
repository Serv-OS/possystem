#!/bin/zsh
# run.sh: proves 20270129d_OPS_stock_recipe_lines_version.sql (a company write that changes only the lines
# of a site recipe moves that site recipe's version) and its rollback on the throwaway local PostgreSQL the
# stock_native rig builds. It never connects to Supabase and never touches a real database.
#
#   STOCKN_KEEP=1 STOCKN_STOP_AT=40 node supabase/tests/stock_native/run.mjs --drop3 --quick
#   # the last line prints:  kept: psql -h <dir> -p <port> -U postgres -d n_prop0
#   zsh supabase/tests/recipe_lines_version/run.sh <dir> <port>
#
# It copies the rig's n_d3_after database (Drop 3, the drainer and Drop 2 as live), runs the forecast and
# prep plan files 20270120a to 20270124a and this release's 20270129a, b and c (live as it will be), and
# plays the one site Recipes screen as recipeSaveArgs sends its Save: the site recipe id and the site
# recipe's version it read. Device A has a dish open (Cheddar 100 g); device B changes its lines; device A
# then saves its old lines with the old version.
#   before the file   a Swap leaves the site version as it is, so device A's Save passes and Cheddar is
#                     back (the gap); a Save on device B is refused (the control)
#   after the file    a Swap moves the site version by 1, so device A's Save is refused in words and the
#                     swap stays; a Save still adds exactly 1 and answers the version it wrote, so the
#                     same screen saves again; a column change adds 1 (not 2); the company page's Save
#                     (company id and company version) works as before; the check mode writes nothing
#   the rollback      the 20261021a body back (its md5) and the gap back, then the file again
# Exit code 0 only when every check holds.
set -u
H=$1; PORT=$2
REPO=${0:A:h}/../../..
MIG=$REPO/supabase/migrations/20270129d_OPS_stock_recipe_lines_version.sql
RB=$REPO/supabase/migrations/20270129d_OPS_stock_recipe_lines_version_ROLLBACK.sql
OWNER=10000000-0000-4000-8000-00000000000a
SITE=c3ebfa7f-61b3-4fbc-a192-e7e3949f370e
DB=${RLV_DB:-rlv_t}   # RLV_DB=<name> runs on a copy of its own, beside another run on the same rig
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
norm() { q "select coalesce((select md5(btrim(regexp_replace(p.prosrc, '\\s+', ' ', 'g'))) from pg_proc p where p.oid = to_regprocedure('public.$1')), 'none')"; }

echo "Site recipe version on a line change (20270129d) on the local rig"
$P -d postgres -c "drop database if exists $DB with (force)" -c "create database $DB template n_d3_after" >/dev/null 2>&1
for f in 20270120a_OPS_stock_forecast_plan 20270121a_OPS_stock_forecast_plan_test_days 20270122a_OPS_stock_prep_plan 20270123a_OPS_stock_prep_plan_from 20270124a_OPS_stock_prep_runouts \
         20270129a_OPS_stock_recipe_yield 20270129b_OPS_stock_recipe_card_portions 20270129c_OPS_stock_recipe_join_company; do
  $P -d $DB -1 -f $REPO/supabase/migrations/$f.sql >/dev/null 2>&1 || { echo "  FAIL $f did not run"; exit 1; }
done
q "insert into menu_items (id, location_id, name, menu_name, pricing, allergens) values ('m-lv-toastie', '$SITE', 'LV Toastie', 'LV Toastie', '{\"base\": 8}', '{}')" >/dev/null

echo "\n1. The rig's bodies are the live ones"
ok "$(norm 'stock_co__sync_recipes(uuid,uuid[],boolean,boolean)')" 77d43d74e1791813cffdf82254f650ad 'stock_co__sync_recipes: the live md5 (spaces folded)'
ok "$(norm 'stock_co__plan_recipes(uuid,uuid[])')" c5d4dabdbc022eba3bc29f6fac2c3f35 'stock_co__plan_recipes: the live md5 (spaces folded)'

# A dish 'LV Toastie <tag>' (Cheddar <tag> 100 g) and a second item Mozzarella <tag>, saved through the real
# company saves as the owner. Sets SID, CID, A_SITE, A_CO, B_SITE, B_CO.
make_dish() {
  local tag=$1
  as "do \$s\$ declare v_sites jsonb := '[{\"location_id\":\"$SITE\",\"on\":true}]'; a uuid; begin
      a := (public.stock_save_item('{\"name\":\"LV Cheddar $tag\",\"base_unit\":\"g\",\"type\":\"food\"}', v_sites) ->> 'id')::uuid;
      perform public.stock_save_item('{\"name\":\"LV Mozzarella $tag\",\"base_unit\":\"g\",\"type\":\"food\"}', v_sites);
      perform public.stock_save_recipe(jsonb_build_object('name', 'LV Toastie $tag', 'recipe_type', 'MENU', 'yield_qty', 1, 'yield_unit', 'each', 'wastage_pct', 0,
             'sites', jsonb_build_array(jsonb_build_object('location_id', '$SITE', 'on', true))),
           jsonb_build_array(jsonb_build_object('component_item_id', a, 'qty', 100, 'unit', 'g', 'sort_order', 0)));
    end \$s\$" >/dev/null
  SID=$(q "select id from recipes where name = 'LV Toastie $tag' and location_id = '$SITE'")
  CID=$(q "select company_ref from recipes where id = '$SID'")
  A_SITE=$(q "select id from inventory_items where name = 'LV Cheddar $tag' and location_id = '$SITE'")
  A_CO=$(q "select company_ref from inventory_items where id = '$A_SITE'")
  B_SITE=$(q "select id from inventory_items where name = 'LV Mozzarella $tag' and location_id = '$SITE'")
  B_CO=$(q "select company_ref from inventory_items where id = '$B_SITE'")
}
sver() { q "select row_version from recipes where id = '$SID'"; }
cver() { q "select row_version from stock_co_recipes where id = '$CID'"; }
site_lines() { q "select coalesce(string_agg(i.name || ' ' || trim_scale(l.qty) || l.unit, ', ' order by l.sort_order), '') from recipe_lines l join inventory_items i on i.id = l.component_item_id where l.recipe_id = '$SID'"; }
co_lines() { q "select coalesce(string_agg(i.name || ' ' || trim_scale(l.qty) || l.unit, ', ' order by l.sort_order), '') from stock_co_recipe_lines l join stock_co_items i on i.id = l.component_item_id where l.recipe_id = '$CID'"; }
# Swap an ingredient (stockApi.swapIngredient, no preview): <from company item> <to company item>
swap() { as "select (public.stock_swap_ingredient(jsonb_build_object('mode','swap','from_item_id','$1','to_item_id','$2','recipe_ids',jsonb_build_array('$CID')), false, 'produce') ->> 'changed')"; }
# The one site Save as recipeSaveArgs sends it: <site item> <qty> <version> [name]; answers ok|row_version|error
site_save() { as "select concat_ws('|', a ->> 'ok', a ->> 'row_version', a ->> 'error') from (select public.stock_save_recipe(
      jsonb_build_object('site_recipe_id','$SID','location_id','$SITE','name','${4:-LV Toastie $TAG}','recipe_type','MENU','yield_qty',1,'yield_unit','each','wastage_pct',0,'gp_target_pct',null,'method',null,'photo',null),
      jsonb_build_array(jsonb_build_object('site_component_item_id','$1','qty',$2,'unit','g','usable_pct',100,'sort_order',0,'note',null,'order_types',null)), $3, 'produce') a) x"; }
# The company page's Save lines (RecipeIngredientsTab): the company id and the company version
co_save() { as "select concat_ws('|', a ->> 'ok', a ->> 'error') from (select public.stock_save_recipe(jsonb_build_object('id','$CID','location_id','$SITE'),
      jsonb_build_array(jsonb_build_object('component_item_id','$1','qty',$2,'unit','g','usable_pct',100,'sort_order',0)), $3, 'produce') a) x"; }

echo "\n2. Before the file: a Swap does not move the site version, so an older Save undoes it (the gap)"
TAG=S0; make_dish $TAG
V0=$(sver)
ok "$(swap $A_CO $B_CO)" 1 'device B swaps Cheddar for Mozzarella in 1 recipe'
ok "$(site_lines)" "LV Mozzarella $TAG 100g" 'the site lines are Mozzarella'
ok "$(sver)" "$V0" 'the site version did not move'
ok "$(site_save $A_SITE 100 $V0 | cut -d'|' -f1)" true "device A's older Save passes"
ok "$(site_lines)" "LV Cheddar $TAG 100g" 'and Cheddar is back at the site (the gap)'
ok "$(co_lines)" "LV Cheddar $TAG 100g" 'and in the company record'
TAG=C0; make_dish $TAG
V0=$(sver)
ok "$(site_save $B_SITE 100 $V0 | cut -d'|' -f1)" true 'the control: device B saves Mozzarella from this screen'
ok "$(site_save $A_SITE 100 $V0 | cut -d'|' -f1)" false "device A's older Save is refused"
ok "$(site_lines)" "LV Mozzarella $TAG 100g" 'Mozzarella stays'

echo "\n3. The file as the SQL editor runs it"
row=$($P -d $DB -1 -f $MIG 2>&1 | tail -1)
ok "$row" 't|t' 'the check row: body_ok t, owner_only t'
ok "$(norm 'stock_co__sync_recipes(uuid,uuid[],boolean,boolean)')" b07d642cda3efa6ee702631839fcde28 'the new body (md5, spaces folded)'
ok "$(q "select p.prosecdef::text || ' ' || array_to_string(p.proconfig, ',') from pg_proc p where p.oid = to_regprocedure('public.stock_co__sync_recipes(uuid,uuid[],boolean,boolean)')")" 'true search_path=public, pg_temp' 'security definer and search path as live'
ok "$($P -d $DB -1 -f $MIG 2>&1 | tail -1)" "$row" 'a second paste runs and says the same'

echo "\n4. After the file: a Swap moves the site version, so an older Save is refused and the swap stays"
TAG=S1; make_dish $TAG
V0=$(sver)
ok "$(swap $A_CO $B_CO)" 1 'device B swaps Cheddar for Mozzarella in 1 recipe'
ok "$(site_lines)" "LV Mozzarella $TAG 100g" 'the site lines are Mozzarella'
ok "$(sver)" "$((V0 + 1))" 'the site version moved by 1'
A=$(site_save $A_SITE 100 $V0)
ok "$(echo $A | cut -d'|' -f1)" false "device A's older Save is refused"
ok "$(echo $A | grep -c 'saved this first at .*Reload to see the change, then save again.')" 1 'in words: saved this first, reload to see the change'
ok "$(site_lines)" "LV Mozzarella $TAG 100g" 'Mozzarella stays at the site'
ok "$(co_lines)" "LV Mozzarella $TAG 100g" 'and in the company record'
# the screen that ran the swap reads the recipe again (keepOpen) and saves with the version it read
V1=$(sver)
A=$(site_save $B_SITE 120 $V1)
ok "$(echo $A | cut -d'|' -f1)" true 'the screen that read the recipe again saves'
ok "$(sver)" "$((V1 + 1))" 'a Save of the lines adds exactly 1 (the sync moved it, the Save did not move it again)'
ok "$(echo $A | cut -d'|' -f2)" "$((V1 + 1))" 'and answers the version it wrote'
ok "$(site_save $B_SITE 130 $((V1 + 1)) | cut -d'|' -f1)" true 'so the same screen saves again with that answer'
V2=$(sver)
ok "$(site_save $B_SITE 130 $V2 "LV Toastie $TAG renamed" | cut -d'|' -f1)" true 'a Save of a column only'
ok "$(sver)" "$((V2 + 1))" 'adds exactly 1, as before'
V3=$(sver)
ok "$(site_save $A_SITE 50 $V3 "LV Toastie $TAG again" | cut -d'|' -f1)" true 'a Save of a column and the lines together'
ok "$(sver)" "$((V3 + 1))" 'adds exactly 1 (one update), not 2'

# a new recipe from this screen (no site recipe id), then its next Save with the version the answer gave
# (recipeSaveOutcome reads site_row.row_version): the made item Recipe tab and the Recipes screen do this
NEWA=$(as "select concat_ws('|', a ->> 'site_recipe_id', a -> 'site_row' ->> 'row_version') from (select public.stock_save_recipe(
      jsonb_build_object('location_id','$SITE','name','LV New $TAG','recipe_type','MENU','yield_qty',1,'yield_unit','each','wastage_pct',0),
      jsonb_build_array(jsonb_build_object('site_component_item_id','$A_SITE','qty',10,'unit','g','usable_pct',100,'sort_order',0)), null, 'produce') a) x")
NSID=$(echo $NEWA | cut -d'|' -f1); NV=$(echo $NEWA | cut -d'|' -f2)
ok "$(q "select row_version from recipes where id = '$NSID'")" "$NV" 'a new recipe answers the version its site row has'
ok "$(as "select (public.stock_save_recipe(jsonb_build_object('site_recipe_id','$NSID','location_id','$SITE','name','LV New $TAG','recipe_type','MENU','yield_qty',1,'yield_unit','each','wastage_pct',0),
      jsonb_build_array(jsonb_build_object('site_component_item_id','$B_SITE','qty',10,'unit','g','usable_pct',100,'sort_order',0)), $NV, 'produce') ->> 'ok')")" true 'so its next Save from the same screen passes'

echo "\n5. After the file: the company page's Save and the check mode"
TAG=P1; make_dish $TAG
V0=$(sver); CV0=$(cver)
ok "$(co_save $B_CO 100 $CV0 | cut -d'|' -f1)" true "the company page saves Mozzarella with the company version"
ok "$(sver)" "$((V0 + 1))" 'and the site version moves, so a one site screen open from before is told'
ok "$(site_save $A_SITE 100 $V0 | cut -d'|' -f1)" false "that screen's older Save is refused"
ok "$(co_save $A_CO 100 $CV0 | cut -d'|' -f1)" false "an older company page Save is refused, as before"
ok "$(site_lines)" "LV Mozzarella $TAG 100g" 'Mozzarella stays'
ok "$(q "select (public.stock_co__sync_recipes('$SITE', null, false, false) ->> 'writes')")" 0 'the check mode: nothing left to write at the site'
BEFORE=$(q "select string_agg(id || ':' || row_version, ',' order by id) from recipes where location_id = '$SITE'")
q "select public.stock_co__sync_recipes('$SITE', null, true, false)" >/dev/null
ok "$(q "select string_agg(id || ':' || row_version, ',' order by id) from recipes where location_id = '$SITE'")" "$BEFORE" 'a write with nothing to change moves no version'

echo "\n6. The rollback"
rb=$($P -d $DB -1 -f $RB 2>&1 | tail -1)
ok "$rb" 't|t' 'the check row: body_back t, owner_only t'
ok "$(norm 'stock_co__sync_recipes(uuid,uuid[],boolean,boolean)')" 77d43d74e1791813cffdf82254f650ad 'the live body back (md5, spaces folded)'
TAG=S2; make_dish $TAG
V0=$(sver)
ok "$(swap $A_CO $B_CO)" 1 'a swap after the rollback'
ok "$(sver)" "$V0" 'leaves the site version as it was again'
ok "$($P -d $DB -1 -f $RB 2>&1 | tail -1)" 't|t' 'a second rollback runs and says the same'
ok "$($P -d $DB -1 -f $MIG 2>&1 | tail -1)" "$row" 'the file again after the rollback'
TAG=S3; make_dish $TAG
V0=$(sver)
ok "$(swap $A_CO $B_CO)" 1 'a swap after the file again'
ok "$(sver)" "$((V0 + 1))" 'moves the site version again'

$P -d postgres -c "drop database if exists $DB with (force)" >/dev/null 2>&1
echo
if [ $fails -eq 0 ]; then echo "PASS: $checks/$checks checks"; exit 0; fi
echo "FAIL: $fails of $checks checks"; exit 1

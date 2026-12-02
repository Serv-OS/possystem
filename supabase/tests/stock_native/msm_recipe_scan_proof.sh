#!/bin/zsh
# msm_recipe_scan_proof.sh: proves 20261231a_OPS_msm_recipe_scan_empty.sql, its rollback and the
# optional 20261231b on the throwaway local PostgreSQL the stock_native rig builds. It never connects
# to Supabase.
#
#   STOCKN_KEEP=1 STOCKN_STOP_AT=40 node supabase/tests/stock_native/run.mjs --drop3 --quick
#   # the last line prints:  kept: psql -h <dir> -p <port> -U postgres -d n_prop0
#   zsh supabase/tests/stock_native/msm_recipe_scan_proof.sh <dir> <port>
#
# It copies the rig's n_d3_after database (stock_msm_recipe_scan there is byte for byte the live one:
# the md5 below was read from Ops on 2 Dec 2026), then checks: the fault as it was (an empty minute
# fails, the runner keeps one failed row); the paste and a second paste; one line changed and nothing
# else of the function; an empty minute now runs clean and stamps the cursor; no new failed row; a
# Multi site menu publish still makes its job and the recipe is on and linked; an old failed row put
# back to waiting runs clean and writes nothing; 20261231b removes only those rows; the rollback.
# Exit code 0 only when every check holds.
set -u
H=$1; PORT=$2
REPO=${0:A:h}/../../..
MIG=$REPO/supabase/migrations/20261231a_OPS_msm_recipe_scan_empty.sql
RB=$REPO/supabase/migrations/20261231a_OPS_msm_recipe_scan_empty_ROLLBACK.sql
TIDY=$REPO/supabase/migrations/20261231b_OPS_msm_recipe_scan_old_failed_rows.sql
LIVE_MD5=eb5bfdbf1bef7d6a3295f95eaf6c4d37
ORG=a59a6d97-ffaa-470e-8bb7-04cba789f335
LOC2=c3ebfa7f-61b3-4fbc-a192-e7e3949f370e
PROD=66000000-0000-4000-8000-0000000000f2
ERR='record "v_last" is not assigned yet'
P=(psql -h $H -p $PORT -U postgres -X -q -A -t -v ON_ERROR_STOP=1)
fails=0; checks=0
ok() { checks=$((checks+1)); if [ "$1" = "$2" ]; then echo "  ok   $3"; else echo "  FAIL $3 (got: $1, want: $2)"; fails=$((fails+1)); fi }
q() { $P -d mr_t -c "$1" 2>&1; }
def_md5() { q "select md5(pg_get_functiondef('public.stock_msm_recipe_scan()'::regprocedure))"; }
# everything about the function but its body: owner, definer, settings, grants
shape() { q "select r.rolname || '|' || p.prosecdef || '|' || coalesce(p.proconfig::text, '') || '|' || coalesce(p.proacl::text, '') || '|' || p.provolatile from pg_proc p join pg_roles r on r.oid = p.proowner where p.oid = 'public.stock_msm_recipe_scan()'::regprocedure"; }
failed() { q "select count(*) from stock_save_queue where kind = 'msm_recipe' and status = 'failed'"; }
# the runner writes at most one failed row an hour: age the ones there so a new failure would show
age() { q "update stock_save_queue set done_at = done_at - interval '2 hours' where kind = 'msm_recipe' and status = 'failed'" >/dev/null; }
cursor() { q "select finished_at || '|' || coalesce(version_id::text, '') || '|' || coalesce(location_id, '') from stock_msm_recipe_cursor"; }
menus() { q "select md5(coalesce(string_agg(x, '|' order by x), '')) from (select 'v:' || t::text x from msm_version_sites t union all select 'p:' || t::text from msm_products t union all select 's:' || t::text from msm_product_sites t union all select 'm:' || t::text from msm_menus t union all select 'i:' || t::text from menu_items t) z"; }

$P -d postgres -c "drop database if exists mr_t with (force)" -c "create database mr_t template n_d3_after" >/dev/null 2>&1

echo "== 1. the fault, before"
ok "$(def_md5)" "$LIVE_MD5" "the function here is byte for byte the live one (read from Ops 2 Dec 2026)"
SHAPE0=$(shape)
q "select pg_get_functiondef('public.stock_msm_recipe_scan()'::regprocedure)" > /tmp/mr_before.$$ 
out=$(q "select public.stock_msm_recipe_scan()")
ok "$(echo "$out" | head -1)" "ERROR:  $ERR" "a minute with no finished site run fails"
F0=$(failed)
q "call public.stock_save_queue_run(5)" >/dev/null
ok "$(failed)" "$((F0+1))" "and the runner keeps one failed row for it"
ok "$(q "select org_id is not null and location_id is null and attempts = 1 and payload = '{\"stage\":\"scan\"}'::jsonb and last_error = '$ERR' from stock_save_queue where kind = 'msm_recipe' and status = 'failed' order by id desc limit 1")" "t" "shaped as the 986 live rows: no site, 1 try, stage scan, the same words"

echo "== 2. the paste"
out=$($P -d mr_t -f $MIG 2>&1); ok "$?" "0" "the file runs (${out##*$'\n'})"
ok "${out##*$'\n'}" "t|t" "its check row says scan_fixed and old_test_gone"
AFTER=$(def_md5)
ok "$([ "$AFTER" != "$LIVE_MD5" ] && echo changed)" "changed" "the function is replaced"
q "select pg_get_functiondef('public.stock_msm_recipe_scan()'::regprocedure)" > /tmp/mr_after.$$
ok "$(diff /tmp/mr_before.$$ /tmp/mr_after.$$ | grep -c '^[<>]')" "2" "exactly one line of it differs"
ok "$(diff /tmp/mr_before.$$ /tmp/mr_after.$$ | grep '^>' )" ">   if v_scanned > 0 then" "and it is the cursor test"
ok "$(shape)" "$SHAPE0" "owner, definer, search path and grants are as before"
out=$($P -d mr_t -f $MIG 2>&1); ok "$?" "0" "a second paste is harmless"
ok "$(def_md5)" "$AFTER" "and leaves the same body"

echo "== 3. an empty minute runs clean"
C0=$(cursor); S0=$(q "select scanned_at from stock_msm_recipe_cursor"); J0=$(q "select count(*) from stock_msm_recipe_jobs"); M0=$(menus)
out=$(q "select public.stock_msm_recipe_scan()")
ok "$(echo "$out" | python3 -c "import sys,json; d=json.loads(sys.stdin.read().strip()); print(d['scanned'], d['jobs'], d['skipped'])" 2>&1)" "0 0 0" "the scan answers scanned 0, jobs 0, skipped 0"
ok "$(cursor)" "$C0" "the cursor stays where it was"
ok "$(q "select scanned_at > '$S0'::timestamptz from stock_msm_recipe_cursor")" "t" "and scanned_at is stamped"
ok "$(q "select count(*) from stock_msm_recipe_jobs")" "$J0" "no job is made"
age; F1=$(failed)
q "call public.stock_save_queue_run(5)" >/dev/null
q "call public.stock_save_queue_run(5)" >/dev/null
ok "$(failed)" "$F1" "two runner calls, an hour clear: no new failed row"
ok "$(menus)" "$M0" "no menu row is touched"

echo "== 4. a publish that adds a product still makes its job"
FLAT=$(q "select c.id from stock_co_recipes c join stock_co_recipe_sites s on s.recipe_id = c.id where c.org_id = '$ORG' and c.name = 'Flat White' and c.archived_at is null and s.location_id = '$LOC2' and s.on_here order by c.id limit 1")
q "update stock_co_recipes set msm_product_id = '$PROD' where id = '$FLAT';
   insert into menu_items (id, location_id, name, menu_name, pricing, allergens) values ('mr-flat-new', '$LOC2', 'Flat White', 'Flat White', '{\"base\": 3.2}', '{}');
   delete from msm_product_sites where product_id = '$PROD' and location_id = '$LOC2';
   insert into msm_product_sites (product_id, location_id, venue_item_id, active) values ('$PROD', '$LOC2', 'mr-flat-new', true);
   select public.stock_co__recipe_off_at('$FLAT', '$LOC2', 'harness');" >/dev/null
ok "$(q "select count(*) from stock_co_recipe_sites where recipe_id = '$FLAT' and location_id = '$LOC2' and on_here")" "0" "(the recipe is off at Location 2 to begin with)"
q "insert into msm_version_sites (version_id, location_id, org_id, status, finished_at, writes)
   values ('67000000-0000-4000-8000-0000000000b1', '$LOC2', '$ORG', 'done', now(), '[{\"table\":\"items\",\"id\":\"mr-flat-new\",\"before\":null,\"after\":{\"name\":\"Flat White\"}}]')" >/dev/null
age; F2=$(failed)
q "call public.stock_save_queue_run(5)" >/dev/null
ok "$(q "select status from stock_msm_recipe_jobs where menu_item_id = 'mr-flat-new'")" "done" "one runner call after the publish: the job is done"
ok "$(q "select count(*) from menu_item_recipes m join stock_co_recipe_sites s on s.site_recipe_id = m.recipe_id where s.recipe_id = '$FLAT' and s.on_here and m.location_id = '$LOC2' and m.menu_item_id = 'mr-flat-new'")" "1" "the company recipe is on at Location 2 with the new POS product linked"
ok "$(q "select version_id || '|' || location_id from stock_msm_recipe_cursor")" "67000000-0000-4000-8000-0000000000b1|$LOC2" "the cursor moved to that site run"
q "call public.stock_save_queue_run(5)" >/dev/null
ok "$(q "select count(*) from stock_msm_recipe_jobs where menu_item_id = 'mr-flat-new'")/$(failed)" "1/$F2" "the next (empty) minute makes no second job and no failed row"

echo "== 5. an old failed row, put back to waiting, runs clean and writes nothing"
OLD=$(q "select min(id) from stock_save_queue where kind = 'msm_recipe' and status = 'failed' and last_error = '$ERR'")
W0=$(q "select (select count(*) from stock_msm_recipe_jobs) || '/' || (select count(*) from menu_item_recipes) || '/' || (select count(*) from stock_co_recipe_sites where on_here) || '/' || (select count(*) from stock_change_log)")
q "update stock_save_queue set status = 'waiting', due_at = now() where id = $OLD" >/dev/null
out=$(q "select public.stock_co__run_job($OLD)")
ok "$out/$(q "select status from stock_save_queue where id = $OLD")" "done/done" "it finishes done (the row is bookkeeping: there is nothing in it to do)"
ok "$(q "select (select count(*) from stock_msm_recipe_jobs) || '/' || (select count(*) from menu_item_recipes) || '/' || (select count(*) from stock_co_recipe_sites where on_here) || '/' || (select count(*) from stock_change_log)")" "$W0" "no job, link, site tick or change log row comes of it"
q "update stock_save_queue set status = 'failed', last_error = '$ERR' where id = $OLD" >/dev/null   # as it was, for section 6

echo "== 6. 20261231b: only the old rows go"
q "insert into stock_save_queue (org_id, location_id, kind, payload, status, attempts, last_error, started_at, done_at)
   select '$ORG', null, 'msm_recipe', '{\"stage\":\"scan\"}', 'failed', 1, '$ERR', now() - (g || ' hours')::interval, now() - (g || ' hours')::interval from generate_series(3, 40) g;
   insert into stock_save_queue (org_id, location_id, kind, payload, status, attempts, last_error, started_at, done_at) values
     ('$ORG', null, 'msm_recipe', '{\"stage\":\"run\"}', 'failed', 1, '$ERR', now(), now()),
     ('$ORG', null, 'msm_recipe', '{\"stage\":\"scan\"}', 'failed', 1, 'some other fault', now(), now()),
     ('$ORG', '$LOC2', 'msm_recipe', '{\"stage\":\"scan\"}', 'failed', 1, '$ERR', now(), now()),
     ('$ORG', null, 'dated_prices', '{}', 'failed', 1, '$ERR', now(), now()),
     ('$ORG', null, 'msm_recipe', '{\"stage\":\"scan\"}', 'done', 1, '$ERR', now(), now())" >/dev/null
OLDN=$(q "select count(*) from stock_save_queue where kind = 'msm_recipe' and status = 'failed' and location_id is null and payload = '{\"stage\":\"scan\"}'::jsonb and last_error = '$ERR'")
ALL0=$(q "select count(*) from stock_save_queue")
out=$($P -d mr_t -f $TIDY 2>&1); ok "$?" "0" "the file runs (${out##*$'\n'})"
ok "${out##*$'\n'}" "$OLDN|3" "it says how many went ($OLDN) and that 3 other failed msm_recipe rows stay"
ok "$(q "select count(*) from stock_save_queue")" "$((ALL0-OLDN))" "only those rows are gone: every other queue row is still there"
out=$($P -d mr_t -f $TIDY 2>&1); ok "${out##*$'\n'}" "0|3" "a second run removes nothing"

echo "== 7. the rollback"
out=$($P -d mr_t -f $RB 2>&1); ok "$?" "0" "the rollback runs"
ok "${out##*$'\n'}" "t" "its check row says back_to_before"
ok "$(def_md5)" "$LIVE_MD5" "the function is byte for byte the live one again"
ok "$(shape)" "$SHAPE0" "owner, definer, search path and grants are as before"
out=$($P -d mr_t -f $RB 2>&1); ok "$?/$(def_md5)" "0/$LIVE_MD5" "a second rollback is harmless"
out=$($P -d mr_t -f $TIDY 2>&1); ok "$(echo "$out" | grep -c 'Run 20261231a_OPS_msm_recipe_scan_empty.sql first')" "1" "20261231b refuses while the fault is in (the rows would only come back)"
out=$(q "select public.stock_msm_recipe_scan()"); ok "$(echo "$out" | head -1)" "ERROR:  $ERR" "and the fault is back, as the rollback file says"
out=$($P -d mr_t -f $MIG 2>&1); ok "$?/$(def_md5)" "0/$AFTER" "the migration goes back on after a rollback"

rm -f /tmp/mr_before.$$ /tmp/mr_after.$$
$P -d postgres -c "drop database if exists mr_t with (force)" >/dev/null 2>&1
echo
if [ $fails -eq 0 ]; then echo "PASS: $checks/$checks checks"; exit 0; else echo "FAIL: $fails of $checks checks"; exit 1; fi

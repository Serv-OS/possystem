#!/bin/zsh
# run.sh: proves 20270202a_OPS_stock_recipe_steps.sql (step by step recipes) and its rollback on the
# throwaway local PostgreSQL the stock_native rig builds. It never connects to Supabase.
#
#   STOCKN_KEEP=1 STOCKN_STOP_AT=40 node supabase/tests/stock_native/run.mjs --drop3 --quick
#   # the last line prints:  kept: psql -h <dir> -p <port> -U postgres -d n_prop0
#   zsh supabase/tests/recipe_steps/run.sh <dir> <port>
#
# It copies n_d3_after, adds 20270129a to d and the live text of stock_recipe_detail, checks the six
# functions are the live ones, types a method the old way, runs the file twice, runs cases.sql, then the
# rollback twice (live md5s back, every word kept) and the file once more.
set -u
H=$1; PORT=$2; HERE=${0:A:h}; MIG=$HERE/../../migrations
F=$MIG/20270202a_OPS_stock_recipe_steps; DB=${RS_DB:-rs_t}; PATH=/opt/homebrew/bin:$PATH
P=(psql -h $H -p $PORT -U postgres -X -q -A -t -v ON_ERROR_STOP=1)
fails=0; checks=0
ok() { checks=$((checks+1)); if [ "$1" = "$2" ]; then echo "  ok   $3"; else echo "  FAIL $3 (got: $1, want: $2)"; fails=$((fails+1)); fi }
q() { $P -d $DB -c "$1" 2>&1; }
md5s() { q "select string_agg(p.proname || ' ' || md5(p.prosrc), ' ' order by p.proname) from pg_proc p where p.proname in ('stock_recipe_card','stock_recipe_detail','stock_set_recipe_restricted','stock_co__make_size','stock_co__mirror_recipe','stock_co__link')"; }
LIVE='stock_co__link bc393cb8168ebf9a189cd82751f5a29c stock_co__make_size ea1d555a03b8faac96d503a7738e0fbc stock_co__mirror_recipe 40dee5ee915af625ceb9e8bb7ac765f5 stock_recipe_card a5aced21d231ff81261c240c7783a82f stock_recipe_detail 1d13b5fbe84cb62764e878a65e6ea40b stock_set_recipe_restricted 845070495162aeafd4cf89e749b3fd0a'
$P -d postgres -c "drop database if exists $DB with (force)" -c "create database $DB template n_d3_after" >/dev/null 2>&1
for f in 20270129a_OPS_stock_recipe_yield 20270129b_OPS_stock_recipe_card_portions 20270129c_OPS_stock_recipe_join_company 20270129d_OPS_stock_recipe_lines_version; do
  $P -d $DB -1 -f $MIG/$f.sql >/dev/null 2>&1 || { echo "  FAIL $f did not run"; exit 1; }
done
$P -d $DB -f $HERE/live_stock_recipe_detail.sql >/dev/null 2>&1
ok "$(md5s)" "$LIVE" 'the six functions are the live ones'
q "select set_config('servos.stock_co_write', txid_current()::text, true); update stock_co_recipes set method = E'Pull a double shot\nSteam the milk' where name = 'Latte'" >/dev/null
for t in first second; do ok "$($P -d $DB -1 -f $F.sql 2>/dev/null | tail -1)" 't|1' "the file, the $t time"; done
out=$($P -d $DB -f $HERE/cases.sql 2>&1); echo "$out" | grep -oE '(ok  |FAIL) .*'
echo "$out" | grep -q ERROR && { echo "$out" | grep -A3 ERROR; fails=$((fails+1)); }
checks=$((checks + $(echo "$out" | grep -cE 'NOTICE:  (ok   |FAIL )'))); fails=$((fails + $(echo "$out" | grep -cE 'NOTICE:  FAIL ')))
was=$(q "select md5(string_agg(id::text || coalesce(method, ''), '|' order by id)) from stock_co_recipes")
for t in first second; do ok "$($P -d $DB -1 -f ${F}_ROLLBACK.sql 2>/dev/null | tail -1)" t "the rollback, the $t time"; done
ok "$(md5s)" "$LIVE" 'after the rollback the six functions are the live ones again'
ok "$(q "select md5(string_agg(id::text || coalesce(method, ''), '|' order by id)) from stock_co_recipes")" "$was" 'and every typed word is still there'
ok "$(q "select count(*) from information_schema.columns where column_name = 'steps' and table_name like 'stock_co_recipe%'")" 0 'no steps column left'
ok "$($P -d $DB -1 -f $F.sql 2>/dev/null | tail -1 | cut -c1)" t 'the file again after the rollback'
q "create table billing_state (id int)" >/dev/null
ok "$($P -d $DB -1 -f $F.sql 2>&1 | grep -c 'must be run against the OPS DB')" 1 'refuses a database that is not Ops'
[ -z "${RS_KEEP:-}" ] && $P -d postgres -c "drop database if exists $DB with (force)" >/dev/null 2>&1
echo "\n$([ $fails = 0 ] && echo PASS || echo FAIL): $((checks-fails))/$checks"; [ $fails = 0 ]

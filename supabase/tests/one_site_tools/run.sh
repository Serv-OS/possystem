#!/bin/zsh
# run.sh: proves 20270203a_OPS_stock_tools_every_company.sql (every stock function for a one site company)
# and its rollback on the throwaway local PostgreSQL the stock_native rig builds. Never connects to Supabase.
#   STOCKN_KEEP=1 STOCKN_STOP_AT=40 node supabase/tests/stock_native/run.mjs --drop3 --quick   # prints dir and port
#   zsh supabase/tests/one_site_tools/run.sh <dir> <port>
set -u
H=$1; PORT=$2; HERE=${0:A:h}; MIG=$HERE/../../migrations; F=$MIG/20270203a_OPS_stock_tools_every_company; DB=${OT_DB:-ot_t}; PATH=/opt/homebrew/bin:$PATH
P=(psql -h $H -p $PORT -U postgres -X -q -A -t -v ON_ERROR_STOP=1)
fails=0; checks=0
ok() { checks=$((checks+1)); if [ "$1" = "$2" ]; then echo "  ok   $3"; else echo "  FAIL $3 (got: $1, want: $2)"; fails=$((fails+1)); fi }
q() { $P -d $DB -c "$1" 2>&1; }
md5s() { q "select string_agg(p.proname || ' ' || md5(p.prosrc), ' ' order by p.proname) from pg_proc p where p.proname in ('stock_post_invoice','stock_co__po_send_block','stock_needs_attention','stock_co__notify_due_d3','stock_co__weekly_stage','stock_co__inbox_place_auto','stock_co__po_submit_core')"; }
LIVE='stock_co__inbox_place_auto b61242bcc32914e1ce0acb6ee9160bfc stock_co__notify_due_d3 dfa5b4258cea7b4cb534b1b76cd6976f stock_co__po_send_block 01b87388102a84658d7d49ddbf429cd2 stock_co__po_submit_core a7a3be15c5cc76aa3977341c98e197e4 stock_co__weekly_stage 48ddf09fc47c54b1eceb8ca504b11175 stock_needs_attention e8a756e431c8b3c4072863e664665d34 stock_post_invoice 9172d7fc9ddaac4d68480b0e1c69fb2b'
$P -d postgres -c "drop database if exists $DB with (force)" -c "create database $DB template n_d3_after" >/dev/null 2>&1
# Drop 4b renamed stock_notify_due to stock_co__notify_due_d3 and added stock_co__weekly_stage: the same two here
q "alter function public.stock_notify_due() rename to stock_co__notify_due_d3" >/dev/null
python3 - "$MIG/20261030a_OPS_stock_native_4b.sql" > /tmp/ot_weekly.sql <<'PY'
import re,sys
t=open(sys.argv[1]).read()
print(re.search(r'create or replace function public\.stock_co__weekly_stage\(.*?\$function\$.*?\$function\$;|create or replace function public\.stock_co__weekly_stage\(.*?\bas \$(\w*)\$.*?\$\1\$;',t,re.S|re.I).group(0))
PY
$P -d $DB -f /tmp/ot_weekly.sql >/dev/null 2>&1
ok "$(md5s)" "$LIVE" 'the seven functions are the live ones'
for t in first second; do ok "$($P -d $DB -1 -f $F.sql 2>&1 | tail -1)" t "the file, the $t time"; done
out=$($P -d $DB -f $HERE/cases.sql 2>&1); echo "$out" | grep -oE '(ok  |FAIL) .*'
echo "$out" | grep -q ERROR && { echo "$out" | grep -A3 ERROR; fails=$((fails+1)); }
checks=$((checks + $(echo "$out" | grep -cE 'NOTICE:  (ok   |FAIL )'))); fails=$((fails + $(echo "$out" | grep -cE 'NOTICE:  FAIL ')))
ok "$(q "select has_function_privilege('authenticated','public.stock_co__tools(uuid)','execute') or has_function_privilege('anon','public.stock_co__tools(uuid)','execute')")" f 'nobody outside the database can call stock_co__tools'
for t in first second; do ok "$($P -d $DB -1 -f ${F}_ROLLBACK.sql 2>&1 | tail -1)" t "the rollback, the $t time"; done
ok "$(md5s)" "$LIVE" 'after the rollback the seven functions are the live ones again'
ok "$($P -d $DB -1 -f $F.sql 2>&1 | tail -1)" t 'the file again after the rollback'
q "create table billing_state (id int)" >/dev/null
ok "$($P -d $DB -1 -f $F.sql 2>&1 | grep -c 'must be run against the OPS DB')" 1 'refuses a database that is not Ops'
[ -z "${OT_KEEP:-}" ] && $P -d postgres -c "drop database if exists $DB with (force)" >/dev/null 2>&1
echo "\n$([ $fails = 0 ] && echo PASS || echo FAIL): $((checks-fails))/$checks"; [ $fails = 0 ]

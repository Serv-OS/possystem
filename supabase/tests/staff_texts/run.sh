#!/bin/bash
# 20270131a on a scratch PostgreSQL: the migration twice, every case, the rollback twice. Usage: bash run.sh
set -eu
cd "$(dirname "$0")/../../migrations"
B=${PGBIN:-/opt/homebrew/opt/postgresql@17/bin}; S=$(mktemp -d /tmp/stx.XXXX)
trap '"$B/pg_ctl" -D "$S/d" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$S"' EXIT
LC_ALL=C "$B/initdb" -D "$S/d" -U postgres -A trust --locale=C >/dev/null
LC_ALL=C "$B/pg_ctl" -D "$S/d" -o "-p 55471 -k $S -c listen_addresses=''" -l "$S/l" -w start >/dev/null || { cat "$S/l"; exit 1; }
q() { "$B/psql" -h "$S" -p 55471 -U postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
is() { local got; got=$(q -c "$2"); if [ "$got" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1: got [$got] wanted [$3]"; exit 1; fi; }
UP=20270131a_OPS_staff_text_consents.sql; DOWN=20270131a_OPS_staff_text_consents_ROLLBACK.sql
q -c "create role anon; create role authenticated; create role service_role"
if q -1 -f $UP 2>/dev/null; then echo "FAIL ran on the wrong database"; exit 1; else echo "ok   refuses a database that is not Ops"; fi
q -c "create table user_locations(id int); create table locations(id uuid primary key); create table wf_staff(id uuid primary key, org_id uuid, location_id uuid, mobile text, status text, name text)"
[ "$(q -1 -f $UP)" = t ] && [ "$(q -1 -f $UP 2>/dev/null)" = t ] && echo "ok   runs, and runs twice"
q -c "insert into locations values ('00000000-0000-0000-0000-0000000000a1');
insert into wf_staff select ('00000000-0000-0000-0000-00000000000'||n)::uuid,null,'00000000-0000-0000-0000-0000000000a1','(801) 555-0142','active','P'||n from generate_series(1,5) n;
insert into wf_staff_text_consents(staff_id,location_id,phone,consented,words,source) select id,location_id,'+18015550142',name<>'P4','w','staff_app' from wf_staff where name<>'P5'"
rows() { echo "select string_agg(c.source||' '||c.consented, ', ' order by c.id) from wf_staff s join wf_staff_text_consents c on c.staff_id=s.id where s.name='$1'"; }
q -c "update wf_staff set mobile='+1 801 555 0142' where name='P1'; update wf_staff set status='onHold' where name='P1'"
is "the same number typed another way, and on hold, change nothing" "$(rows P1)" "staff_app true"
q -c "update wf_staff set mobile='8015559999' where name='P2'"
is "a new number closes the yes" "$(rows P2)" "staff_app true, number_changed false"
q -c "update wf_staff set mobile='8015550142' where name='P2'"
is "changing back does not bring it back, and adds no row" "$(rows P2)" "staff_app true, number_changed false"
q -c "update wf_staff set status='leaver' where name='P3'"
is "leaving closes the yes" "$(rows P3)" "staff_app true, left false"
q -c "update wf_staff set mobile='1', status='leaver' where name in ('P4','P5')"
is "a no stays one row" "$(rows P4)" "staff_app false"
is "someone who never chose has no row" "select count(*) from wf_staff s join wf_staff_text_consents c on c.staff_id=s.id where s.name='P5'" 0
is "the old number is the one closed" "select phone from wf_staff_text_consents where source='number_changed'" "+18015550142"
q -c "alter table wf_staff_text_consents rename column words to w2; update wf_staff set mobile='2' where name='P1'; alter table wf_staff_text_consents rename column w2 to words" 2>/dev/null
is "a fault in the trigger never stops a staff save" "select mobile from wf_staff where name='P1'" 2
q -c "insert into wf_staff_text_consents(staff_id,location_id,phone,consented,words,source) select id,location_id,'+1',false,'w','stopped' from wf_staff where name='P5'"
is "a STOP can be saved" "$(rows P5)" "stopped false"
if q -c "insert into wf_staff_text_consents(staff_id,location_id,phone,consented,words,source) select id,location_id,'+1',true,'w','manager' from wf_staff where name='P5'" 2>/dev/null; then echo "FAIL took an unknown source"; exit 1; else echo "ok   no other source is taken"; fi
is "no login or browser can read or write it" "select has_table_privilege('anon','wf_staff_text_consents','select,insert,update,delete') or has_table_privilege('authenticated','wf_staff_text_consents','select,insert,update,delete')" f
is "our server can add and read, never change or delete" "select has_table_privilege('service_role','wf_staff_text_consents','select') and has_table_privilege('service_role','wf_staff_text_consents','insert') and not has_table_privilege('service_role','wf_staff_text_consents','update') and not has_table_privilege('service_role','wf_staff_text_consents','delete')" t
q -1 -f $DOWN >/dev/null 2>&1; [ "$(q -1 -f $DOWN 2>/dev/null)" = t ] && echo "ok   rollback runs twice"
is "rollback keeps the choices" "select count(*)>0 from wf_staff_text_consents" t
q -c "truncate wf_staff_text_consents"; q -1 -f $DOWN >/dev/null
is "and drops an empty table" "select to_regclass('public.wf_staff_text_consents') is null" t
[ "$(q -1 -f $UP 2>/dev/null)" = t ] && echo "ok   runs again after the rollback"

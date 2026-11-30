#!/usr/bin/env node
// readtimes.mjs: proves 20261229a (announcement read times, app 5.12.175) on a local, throwaway
// PostgreSQL, on top of 20261103a and 20261105a (20261110a touches no chat function), before Peter runs it on the Ops
// database. Never connects to Supabase.
//
//   node supabase/tests/team_chat/readtimes.mjs
//
// Exit code 0 only when every check holds.

import { spawnSync } from 'node:child_process';
import { readFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const CHAT = join(repo, 'supabase/migrations/20261103a_OPS_team_chat.sql');
const NOTIFY = join(repo, 'supabase/migrations/20261105a_OPS_chat_notifications.sql');
const MIGRATION = join(repo, 'supabase/migrations/20261229a_OPS_chat_read_times.sql');
const ROLLBACK = join(repo, 'supabase/migrations/20261229a_OPS_chat_read_times_ROLLBACK.sql');
const POSUP_TEST = 'a59a6d97-ffaa-470e-8bb7-04cba789f335';

const bin = (name) => (existsSync(`/opt/homebrew/bin/${name}`) ? `/opt/homebrew/bin/${name}` : name);
const env = { ...process.env, LC_ALL: 'en_US.UTF-8', PGOPTIONS: '-c client_min_messages=warning' };
let failures = 0, passes = 0;
const ok = (cond, msg) => { if (cond) { passes++; console.log(`  ok   ${msg}`); } else { failures++; console.log(`  FAIL ${msg}`); } };

const port = String(55800 + Math.floor(Math.random() * 80));
const dir = mkdtempSync(join(tmpdir(), 'pgn.'));
const data = join(dir, 'data');
{
  let r = spawnSync(bin('initdb'), ['-D', data, '-U', 'postgres', '--auth=trust', '-E', 'UTF8'], { env, encoding: 'utf8' });
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(2); }
  r = spawnSync(bin('pg_ctl'), ['-D', data, '-l', join(dir, 'pg.log'), '-w', '-o', `-p ${port} -c listen_addresses='' -k ${dir} -c timezone=UTC`, 'start'], { env, encoding: 'utf8' });
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(2); }
}
function stop() { spawnSync(bin('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], { env, encoding: 'utf8' }); rmSync(dir, { recursive: true, force: true }); }
const psqlArgs = (login, extra = []) => ['-h', dir, '-p', port, '-U', login, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-At', ...extra];
function psql({ login = 'postgres', input, args = [], allowFail = false }) {
  const r = spawnSync(bin('psql'), psqlArgs(login, args), { env, input, encoding: 'utf8' });
  if (r.status !== 0 && !allowFail) { console.error('psql failed:\n', (input || '').slice(0, 400), '\n', r.stderr || r.stdout); stop(); process.exit(2); }
  return r;
}
const sql = (q) => psql({ input: q }).stdout.trim();
const lit = (v) => (v == null ? 'null' : `'${String(v).replace(/'/g, "''")}'`);
const arr = (xs) => `array[${xs.map(lit).join(',')}]::uuid[]`;
const id = (p, n) => `${p}-0000-4000-8000-${String(n).padStart(12, '0')}`;
function as(role, body, { sub = null } = {}) {
  const lines = ['begin;'];
  const claims = role === 'service_role' ? { role } : { role, sub, aud: 'authenticated' };
  lines.push(`select set_config('request.jwt.claims', ${lit(JSON.stringify(claims))}, true) \\g /dev/null`, `set local role ${role};`, body.trim().replace(/;?$/, ';'), 'commit;');
  const r = psql({ login: 'authenticator', input: lines.join('\n') + '\n', allowFail: true });
  const m = /ERROR:\s+(?:([0-9A-Z]{5}):\s*)?(.*)/.exec(r.stderr || '');
  return { status: r.status, sqlstate: m ? (m[1] || (/permission denied/.test(m[2]) ? '42501' : null)) : null, message: m ? m[2] : '', out: r.stdout.trim() };
}
const fn = (name, ...args) => JSON.parse(as('service_role', `select public.${name}(${args.join(', ')})`).out || 'null');
const fnSrc = (file, name) => { const s = readFileSync(file, 'utf8'); const i = s.indexOf(`function public.${name}(`); const a = s.indexOf('$f$', i) + 3; return s.slice(a, s.indexOf('$f$', a)); };

const ORG_A = POSUP_TEST, ORG_B = id('0b000000', 1);
const LA = id('a0000000', 1), LB = id('b0000000', 1);
const U = { s1: id('10000000', 1), s2: id('10000000', 2), s3: id('10000000', 3), b1: id('10000000', 4), mA: id('20000000', 1), oA: id('20000000', 2), oB: id('20000000', 3) };
const S = { s1: id('c0000000', 1), s2: id('c0000000', 2), s3: id('c0000000', 3), b1: id('c0000000', 4) };


try {
  console.log('1. the chat as live (20261103a, 20261105a), then 20261229a');
  psql({ args: ['-1', '-f', join(here, 'schema.sql')] });
  sql(`insert into public.organisations values (${lit(ORG_A)}, 'POSUP Test'), (${lit(ORG_B)}, 'Other Co');
       insert into public.locations (id, org_id, name, timezone) values (${lit(LA)}, ${lit(ORG_A)}, 'Leeds', 'Europe/London'), (${lit(LB)}, ${lit(ORG_B)}, 'Provo', 'America/Denver');
       insert into public.user_profiles (id, org_id, role, full_name) values (${lit(U.mA)}, ${lit(ORG_A)}, 'manager', 'Mo'), (${lit(U.oA)}, ${lit(ORG_A)}, 'owner', 'Olive'), (${lit(U.oB)}, ${lit(ORG_B)}, 'owner', 'Otto');
       insert into public.user_locations (user_id, location_id, role) values (${lit(U.mA)}, ${lit(LA)}, 'manager'), (${lit(U.oA)}, ${lit(LA)}, 'owner'), (${lit(U.oB)}, ${lit(LB)}, 'owner');
       insert into public.wf_staff (id, org_id, location_id, name, role_key, portal_user_id) values
         (${lit(S.s1)}, ${lit(ORG_A)}, ${lit(LA)}, 'Cara C', 'bar', ${lit(U.s1)}), (${lit(S.s2)}, ${lit(ORG_A)}, ${lit(LA)}, 'Dev D', 'bar', ${lit(U.s2)}),
         (${lit(S.s3)}, ${lit(ORG_A)}, ${lit(LA)}, 'Quinn Q', 'kitchen', ${lit(U.s3)}), (${lit(S.b1)}, ${lit(ORG_B)}, ${lit(LB)}, 'Xan X', 'bar', ${lit(U.b1)});`);
  psql({ args: ['-1', '-f', CHAT] });
  psql({ args: ['-1', '-f', NOTIFY] });
  const M = (staffId) => sql(`select id from public.chat_profiles where staff_id = ${lit(staffId)}`);
  const MA = { s1: M(S.s1), s2: M(S.s2), s3: M(S.s3), b1: M(S.b1) };
  const office = (org, uid, name) => fn('chat_profile_for', lit(org), 'null', lit(uid), lit(name)).member_id;
  const MO = { mA: office(ORG_A, U.mA, 'Mo'), oA: office(ORG_A, U.oA, 'Olive') };
  fn('chat_sync_org', lit(ORG_A)); fn('chat_sync_org', lit(ORG_B));
  const V = sql(`select id from public.chat_conversations where kind = 'venue' and location_id = ${lit(LA)}`);
  const ann = fn('chat_group_create', lit(MO.mA), lit('announce'), lit('Leeds news'), 'null', lit(LA), 'null', 'null', "'{}'");
  ok(ann.ok, `an Announcements chat (${ann.code || 'ok'})`);
  const A = ann.conversation_id;
  const send = (from, conv, text) => fn('chat_send', lit(from), lit(conv), lit(text), "'[]'", 'null', 'false', 'null', "'{}'");
  const readTo = (who, conv, msgId) => fn('chat_read', lit(who), lit(conv), String(msgId));
  const m1 = send(MO.mA, A, 'Fire drill at 3').message.id;
  ok(readTo(MA.s1, A, m1).ok, 'Cara read it before the SQL ran');
  ok(as('service_role', `select public.chat_seen_times(${lit(MO.mA)}, ${lit(A)}, ${m1})`).status !== 0, 'before: no such function (team-chat answers not_ready, the screen shows names only)');

  const mig = psql({ args: ['-1', '-f', MIGRATION] });
  const check = mig.stdout.trim().split('\n').pop();
  ok(/^t\|t\|t\|\d+$/.test(check) && Number(check.split('|')[3]) >= 1, `check row as documented (${check})`);
  const again = psql({ args: ['-1', '-f', MIGRATION] });
  ok(again.stdout.trim().split('\n').pop() === check, 'a second run changes nothing');
  const raw = readFileSync(MIGRATION, 'utf8') + readFileSync(ROLLBACK, 'utf8');
  ok([...raw].every((c) => c.charCodeAt(0) < 128), 'both files are ASCII');

  console.log('2. read times');
  ok(readTo(MA.s2, A, m1).ok, 'Dev reads it now');
  const seen = (who, msg) => fn('chat_seen_times', lit(who), lit(A), String(msg));
  let r = seen(MO.mA, m1);
  const by = (x) => Object.fromEntries((x.reads || []).map((e) => [e.member_id, e.read_at]));
  ok(r.ok, `the sender may read the list (${r.code || 'ok'})`);
  ok(MA.s1 in by(r) && by(r)[MA.s1] === null, 'Cara: seen, no time (read before times were kept)');
  ok(typeof by(r)[MA.s2] === 'string', `Dev: seen with a time (${by(r)[MA.s2]})`);
  ok(!(MA.s3 in by(r)), 'Quinn: not seen');
  const m2 = send(MO.mA, A, 'Rota is out').message.id;
  sql(`select pg_sleep(0.05)`);
  readTo(MA.s1, A, m2);
  r = seen(MO.mA, m1);
  ok(by(r)[MA.s1] === null, 'Cara reading the next one does not give the first one a wrong time');
  r = seen(MO.mA, m2);
  ok(typeof by(r)[MA.s1] === 'string' && !(MA.s2 in by(r)), 'the second one: Cara with a time, Dev not yet');
  readTo(MA.s2, A, m2);
  const t1 = by(seen(MO.mA, m1))[MA.s2], t2 = by(seen(MO.mA, m2))[MA.s2];
  ok(t1 && t2 && Date.parse(t1) <= Date.parse(t2), 'Dev keeps his first read time on the first one');
  ok(Number(sql(`select count(*) from public.chat_read_times where conversation_id = ${lit(A)} and member_id = ${lit(MA.s2)}`)) === 2, 'one row per step forward');
  readTo(MA.s2, A, m1);
  ok(Number(sql(`select count(*) from public.chat_read_times where conversation_id = ${lit(A)} and member_id = ${lit(MA.s2)}`)) === 2, 'reading an older one again adds nothing (marker never goes back)');

  console.log('3. only Announcements, only the right people');
  const v1 = send(MA.s1, V, 'hello all').message.id;
  readTo(MA.s2, V, v1);
  ok(sql(`select count(*) from public.chat_read_times where conversation_id = ${lit(V)}`) === '0', 'a venue chat keeps no times');
  ok(seen(MA.s2, m1).code === 'not_allowed', 'a plain member who did not send it is refused');
  ok(seen(MA.b1, m1).code !== undefined && seen(MA.b1, m1).ok === false, 'another company is refused');
  const own = seen(MO.oA, m1);
  ok(own.ok || own.code === 'not_member', `the owner reads it when in the chat (${own.code || 'ok'})`);
  const anon = as('anon', `select count(*) from public.chat_read_times`);
  ok(anon.status !== 0, 'anon cannot read the table');
  const cara = as('authenticated', `select count(*) from public.chat_read_times`, { sub: U.s1 });
  ok(cara.status === 0 && Number(cara.out) > 0, `a member reads their chat's rows (${cara.out || cara.message})`);
  const xan = as('authenticated', `select count(*) from public.chat_read_times`, { sub: U.b1 });
  ok(xan.status === 0 && xan.out === '0', 'another company sees none');
  const w = as('authenticated', `insert into public.chat_read_times values (${lit(A)}, ${lit(MA.s1)}, ${lit(ORG_A)}, 1, now())`, { sub: U.s1 });
  ok(w.status !== 0, 'nobody writes rows through the API');
  const ex = as('authenticated', `select public.chat_seen_times(${lit(MA.s1)}, ${lit(A)}, ${m1})`, { sub: U.s1 });
  ok(ex.status !== 0, 'the read function is the service role\'s only');

  console.log('4. rollback');
  const rb = psql({ args: ['-1', '-f', ROLLBACK] });
  ok(rb.stdout.trim().split('\n').pop() === 'f|f|f', `rollback check row (${rb.stdout.trim().split('\n').pop()})`);
  const m3 = send(MO.mA, A, 'after rollback').message.id;
  ok(readTo(MA.s2, A, m3).ok, 'reading still works after the rollback');
  const re = psql({ args: ['-1', '-f', MIGRATION] });
  ok(/^t\|t\|t\|\d+$/.test(re.stdout.trim().split('\n').pop()), 'and 20261229a applies again after it');
} finally {
  stop();
}
console.log(`\n${passes} checks passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

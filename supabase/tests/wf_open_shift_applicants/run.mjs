#!/usr/bin/env node
// run.mjs: proves 20261227a (several people ask for one open shift, a manager picks one) on a local,
// throwaway PostgreSQL, before Peter runs it on the Ops database. It never connects to Supabase.
//
//   node supabase/tests/wf_open_shift_applicants/run.mjs
//
// It builds the live shape (../wf_people_across_sites_2/schema.sql and the chain of migrations up to
// 20261206b, which hold the judge exactly as it is live on 30 Nov 2026), then:
//   1. BEFORE: the fault. At a venue where a manager approves, the second person to ask for an open
//      shift is refused ('taken');
//   2. the migration applies, its check row reads as documented, a second run is refused;
//   3. AFTER: three people ask and wait in order (place 1, 2, 3); asking twice is refused; a person
//      can withdraw; the venue setting 'instant' is still first come, first served; a dropped shift
//      still holds one live request;
//   4. picking the second person puts them on the shift at their own rate, declines the other two
//      (picked_other) and names them; picking again is refused; an ask on a shift someone was put on
//      in the rota is refused, not moved;
//   5. the ROLLBACK refuses while a shift has several people waiting, then puts the old index and
//      functions back, and the migration applies again after it.
// Exit code 0 only when every check holds.

import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..', '..', '..');
const M = (f) => join(repo, 'supabase/migrations', f);
const SCHEMA = join(here, '..', 'wf_people_across_sites_2', 'schema.sql');
const CHAIN = ['20261031a_OPS_wf_open_shifts.sql', '20261104a_OPS_wf_staff_identity_fence.sql', '20261111a_OPS_wf_people_across_sites.sql',
  '20261112a_OPS_wf_people_across_sites_2.sql', '20261206b_OPS_wf_claim_availability_week.sql'].map(M);
const MIGRATION = M('20261227a_OPS_wf_open_shift_applicants.sql');
const ROLLBACK = M('20261227a_OPS_wf_open_shift_applicants_ROLLBACK.sql');

const bin = (name) => (existsSync(`/opt/homebrew/bin/${name}`) ? `/opt/homebrew/bin/${name}` : name);
const env = { ...process.env, LC_ALL: 'en_US.UTF-8', PGOPTIONS: '-c client_min_messages=error' };
let failures = 0, passes = 0;
const ok = (cond, msg) => { if (cond) { passes++; console.log(`  ok   ${msg}`); } else { failures++; console.log(`  FAIL ${msg}`); } };

const port = process.env.WFOA_PGPORT || String(56000 + Math.floor(Math.random() * 80));
const dir = mkdtempSync(join(tmpdir(), 'pgo.'));
const data = join(dir, 'data');
{
  let r = spawnSync(bin('initdb'), ['-D', data, '-U', 'postgres', '--auth=trust', '-E', 'UTF8'], { env, encoding: 'utf8' });
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(2); }
  r = spawnSync(bin('pg_ctl'), ['-D', data, '-l', join(dir, 'pg.log'), '-w', '-o', `-p ${port} -c listen_addresses='' -k ${dir} -c timezone=UTC`, 'start'], { env, encoding: 'utf8' });
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(2); }
}
function stop() { spawnSync(bin('pg_ctl'), ['-D', data, '-m', 'fast', '-w', 'stop'], { env, encoding: 'utf8' }); rmSync(dir, { recursive: true, force: true }); }
process.on('uncaughtException', (e) => { console.error(e); stop(); process.exit(2); });

const psqlArgs = (extra = []) => ['-h', dir, '-p', port, '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', '-X', '-q', '-At', ...extra];
function psql({ input, args = [], allowFail = false }) {
  const r = spawnSync(bin('psql'), psqlArgs(args), { env, input, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0 && !allowFail) { console.error('psql failed:\n', input?.slice(0, 600), '\n', r.stderr || r.stdout); stop(); process.exit(2); }
  return r;
}
const sql = (q) => psql({ input: q }).stdout.trim();
const lit = (v) => (v == null ? 'null' : `'${String(v).replace(/'/g, "''")}'`);
const id = (p, n) => `${p}-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ORG = id('0a000000', 1), SITE = id('a0000000', 1);
const SAM = id('5a000000', 1), RIA = id('5a000000', 2), TIA = id('5a000000', 3), PIP = id('5a000000', 4), NED = id('5a000000', 5);
const j = (q) => JSON.parse(sql(q));

try {
  console.log('schema and the live chain (the judge as it is live, 20261206b)');
  psql({ args: ['-1', '-f', SCHEMA] });
  sql(`insert into public.locations (id, org_id, name, timezone, currency) values (${lit(SITE)}, ${lit(ORG)}, 'Provo', 'America/Denver', 'USD');`);
  for (const f of CHAIN) psql({ args: ['-1', '-f', f] });
  sql(`insert into public.wf_roles (location_id, org_id, key, label, base_rate) values (${lit(SITE)}, ${lit(ORG)}, 'server', 'Server', 12);`);
  sql(`insert into public.wf_staff (id, org_id, location_id, name, role_key, status, rate_override) values
         (${lit(SAM)}, ${lit(ORG)}, ${lit(SITE)}, 'Sam', 'server', 'active', 15), (${lit(RIA)}, ${lit(ORG)}, ${lit(SITE)}, 'Ria', 'server', 'active', null),
         (${lit(TIA)}, ${lit(ORG)}, ${lit(SITE)}, 'Tia', 'server', 'active', 13), (${lit(PIP)}, ${lit(ORG)}, ${lit(SITE)}, 'Pip', 'server', 'active', null),
         (${lit(NED)}, ${lit(ORG)}, ${lit(SITE)}, 'Ned', 'server', 'active', null);`);
  sql(`insert into public.wf_venue_settings (location_id, org_id, settings) values (${lit(SITE)}, ${lit(ORG)}, '{"shiftSwaps":{"approval":"manager"}}');`);
  const day = (n) => sql(`select (current_date + ${n})::text`);
  const shift = (n, staff = null) => sql(`insert into public.wf_shifts (location_id, org_id, staff_id, role_key, shift_date, start_time, finish_time, break_mins, status, effective_rate, computed_cost)
    values (${lit(SITE)}, ${lit(ORG)}, ${staff ? lit(staff) : 'null'}, 'server', ${lit(day(n))}, '10:00', '16:00', 0, 'published', 12, 72) returning id`);
  const claim = (staff, sh) => j(`select public.wf_shift_claim(${lit(staff)}, ${lit(sh)})`);
  const decide = (req, d) => j(`select public.wf_swap_decide(${lit(SITE)}, ${lit(req)}, ${lit(d)}, '{"id":"m1","name":"Mia"}')`);
  const cancel = (staff, req) => j(`select public.wf_swap_cancel(${lit(staff)}, ${lit(req)})`);
  const statusOf = (req) => sql(`select status || '/' || coalesce(decided_how, '') from public.wf_swap_requests where id = ${lit(req)}`);
  const setMode = (m) => sql(`update public.wf_venue_settings set settings = jsonb_build_object('shiftSwaps', jsonb_build_object('approval', ${lit(m)})) where location_id = ${lit(SITE)}`);

  console.log('1. before: the fault');
  const before = shift(10);
  ok(claim(SAM, before).outcome === 'pending', 'the first person to ask waits for a manager');
  ok(claim(RIA, before).code === 'taken', 'the second is refused: someone has already asked');

  console.log('2. the migration');
  {
    const mig = psql({ args: ['-f', MIGRATION] });
    const row = mig.stdout.trim().split('\n').pop();
    ok(row === 't|t|t|t|t|f', `check row as documented (${row})`);
    const again = psql({ args: ['-f', MIGRATION], allowFail: true });
    ok(again.status !== 0 && /has run already/.test(again.stderr), 'a second run is refused');
    ok(sql(`select has_function_privilege('service_role', 'public.wf_shift_claim(uuid,uuid)', 'EXECUTE')::text`) === 'true'
      && sql(`select has_function_privilege('authenticated', 'public.wf_swap_decide(uuid,uuid,text,jsonb)', 'EXECUTE')::text`) === 'false', 'only the service role may call the judge');
  }

  console.log('3. after: everyone who asks goes on the list');
  ok(claim(RIA, before).place === 2, 'the shift that was locked now takes a second ask');
  const sh = shift(11);
  const a1 = claim(SAM, sh), a2 = claim(TIA, sh), a3 = claim(PIP, sh);
  ok(a1.outcome === 'pending' && a1.place === 1 && a2.place === 2 && a3.place === 3, 'three people ask: places 1, 2 and 3, all waiting');
  ok(claim(TIA, sh).code === 'already_asked', 'asking twice is refused');
  const a4 = claim(NED, sh);
  ok(cancel(NED, a4.request_id).outcome === 'cancelled' && statusOf(a4.request_id) === 'cancelled/owner', 'a person can withdraw their own ask');
  ok(sql(`select count(*) from public.wf_swap_requests where shift_id = ${lit(sh)} and status = 'pending'`) === '3', 'the others still wait');
  ok(claim(NED, sh).outcome === 'pending', 'and they can ask again after withdrawing');
  sql(`update public.wf_swap_requests set status = 'cancelled' where to_staff_id = ${lit(NED)} and shift_id = ${lit(sh)} and status = 'pending'`);
  {
    const instant = shift(12);
    setMode('instant');
    ok(claim(SAM, instant).outcome === 'assigned', "venue setting 'instant': the first claim takes it straight away");
    ok(claim(RIA, instant).code === 'own' || claim(RIA, instant).code === 'not_offered', 'and nobody can take it after that');
    setMode('manager');
  }
  {
    const mine = shift(13, RIA);
    const drop = j(`select public.wf_shift_drop(${lit(RIA)}, ${lit(mine)}, null, null)`);
    ok(drop.ok, 'a dropped shift goes up');
    ok(claim(SAM, mine).outcome === 'pending', 'one person asks for the dropped shift');
    ok(claim(TIA, mine).code === 'taken', 'a dropped shift still holds one live request (unchanged)');
  }

  console.log('4. the manager picks');
  {
    const r = decide(a2.request_id, 'approved');
    ok(r.ok && r.outcome === 'assigned' && r.to_staff_id === TIA, 'picking the second person puts them on the shift');
    ok(sql(`select staff_id || '/' || effective_rate::numeric(10,2) || '/' || computed_cost from public.wf_shifts where id = ${lit(sh)}`) === `${TIA}/13.00/78.00`,
      'at their own rate (13 an hour, 6 hours = 78.00)');
    const others = (r.others || []).map((o) => o.to_staff_id);
    ok(others.length === 2 && others[0] === SAM && others[1] === PIP, 'the answer names the other two, in the order they asked');
    ok(statusOf(a1.request_id) === 'declined/picked_other' && statusOf(a3.request_id) === 'declined/picked_other', 'their asks are declined: someone else was picked');
    ok(sql(`select count(*) from public.wf_swap_requests where id = ${lit(a4.request_id)} and status = 'cancelled'`) === '1', 'a withdrawn ask is left as it was');
    ok(decide(a1.request_id, 'approved').code === 'not_pending', 'picking someone else afterwards is refused');
  }
  {
    const other = shift(14);
    const b1 = claim(SAM, other), b2 = claim(RIA, other);
    ok(decide(b1.request_id, 'declined').outcome === 'declined' && statusOf(b2.request_id) === 'pending/', 'declining one ask leaves the others waiting');
    sql(`update public.wf_shifts set staff_id = ${lit(PIP)} where id = ${lit(other)}`);
    ok(decide(b2.request_id, 'approved').code === 'not_offered', 'an ask on a shift someone was put on in the rota is refused, not moved');
    ok(sql(`select staff_id from public.wf_shifts where id = ${lit(other)}`) === PIP, 'the rota is left as the manager set it');
  }

  console.log('5. rollback');
  {
    const busy = shift(15);
    claim(SAM, busy); claim(RIA, busy);
    const refused = psql({ args: ['-f', ROLLBACK], allowFail: true });
    ok(refused.status !== 0 && /more than one person waiting/.test(refused.stderr), 'it refuses while a shift has several people waiting');
    ok(sql(`select to_regclass('public.wf_swap_requests_one_ask') is not null`) === 't', 'and changes nothing');
    sql(`update public.wf_swap_requests set status = 'declined' where status in ('open', 'pending') and to_staff_id = ${lit(RIA)}`);
    const rb = psql({ args: ['-f', ROLLBACK] });
    const row = rb.stdout.trim().split('\n').pop();
    ok(row === 't|0|t|t', `rollback check row (${row})`);
    const again = shift(16);
    claim(SAM, again);
    ok(claim(TIA, again).code === 'taken', 'the old rule is back: one ask per open shift');
    sql(`update public.wf_swap_requests set status = 'declined' where status in ('open', 'pending')`);
    const mig = psql({ args: ['-f', MIGRATION] });
    ok(mig.stdout.trim().split('\n').pop() === 't|t|t|t|t|f', 'the migration applies again after the rollback');
  }
} finally {
  stop();
}
console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);

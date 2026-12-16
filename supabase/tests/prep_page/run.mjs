#!/usr/bin/env node
// supabase/tests/prep_page/run.mjs: the rig proof of 20270130a (Produce > Prep, 5.12.308).
// A throwaway local PostgreSQL 17 only; nothing here connects anywhere else.   node supabase/tests/prep_page/run.mjs
// Steps: a new cluster; the tables (forecast_modifiers/schema.sql + stubs.sql); the LIVE bodies cut word for word from
// the migrations (their md5 checked against live, 16 Dec 2026); the migration twice; cases.sql; two sessions completing
// one batch at the same moment; the proof that 5.12.307, the app live now, reads the new answer; the rollback twice;
// the migration again. Exit 0 only when every case holds.
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fnText as cut } from '../forecast_modifiers/run.mjs';
import { runOutFinding } from '../../functions/_shared/opsAgents.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIG = path.join(HERE, '../../migrations');
const BIN = '/opt/homebrew/bin';
const UP = path.join(MIG, '20270130a_OPS_stock_prep_page.sql');
const DOWN = path.join(MIG, '20270130a_OPS_stock_prep_page_ROLLBACK.sql');
const LIVE_APP = '7b0b85a9';   // develop after 5.12.307, the app live before this release
const CORE = '11336784bedb6d8771786be86b4e7d45';
const BODIES = [
  ['20261021a_OPS_stock_native_0a.sql', ['stock_co__clock_of', 'stock_co__day_start_at', 'stock_co__venue_day', 'stock_caller_reaches'], { stock_caller_reaches: '13d1f5eb8c52ad742ae832f2464be647' }],
  ['20261024a_OPS_stock_native_1.sql', ['stock_co__today'], {}],
  ['20261023a_OPS_stock_drainer_v2.sql', ['stock_qty_to_base'], {}],
  ['20261018c_OPS_central_stock_depletion.sql', ['post_stock_movement'], { post_stock_movement: '757d7d5135a9ffc546737ab3bfc6ed01' }],
  ['20261019b_OPS_stock_phase0.sql', ['_post_stock_movement'], { _post_stock_movement: '4c2670f6cf1d3ffe34c9cf3c7b612b3a' }],
  ['20270124a_OPS_stock_prep_runouts.sql', ['stock_prep_plan_core', 'stock_prep_runouts'], { stock_prep_plan_core: CORE, stock_prep_runouts: '6927990a227f7a75dcf137b33791d011' }],
];

const fnText = (s, n) => cut(s.replace(/CREATE OR REPLACE FUNCTION/g, 'create or replace function'), n);
const run = (cmd, argv, opts = {}) => {
  const r = spawnSync(path.join(BIN, cmd), argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C', LANG: 'C', PGTZ: 'UTC' }, ...opts });
  if (r.status !== 0 && !opts.okFail) throw new Error(`${cmd}\n${r.stdout}\n${r.stderr}`);
  return r;
};
const results = [];
const res = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const take = (r) => { for (const m of `${r.stdout}\n${r.stderr}`.matchAll(/NOTICE:\s+(ok  |FAIL) (.*)/g)) res(m[2], m[1] === 'ok  '); };

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pprig.'));
const data = path.join(dir, 'data');
const base = ['-h', dir, '-p', '5432', '-U', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', 'rig'];
const file = (f, extra = []) => run('psql', [...base, ...extra, '-f', f]);
const sql = (q) => run('psql', [...base, '-c', q]).stdout.trim();
const psqlAsync = (q) => new Promise((resolve) => { const p = spawn(path.join(BIN, 'psql'), [...base, '-c', q]); let o = ''; p.stdout.on('data', (d) => { o += d; }); p.stderr.on('data', (d) => { o += d; }); p.on('close', () => resolve(o)); });
const WHO = "select set_config('t.sites', t_loc()::text, false), set_config('t.anon', 'true', false);";
let ok = false;
try {
  run('initdb', ['-D', data, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C']);
  run('pg_ctl', ['-D', data, '-l', path.join(dir, 'log'), '-w', 'start', '-o', `-p 5432 -k ${dir} -c listen_addresses= -c fsync=off`], { stdio: 'ignore' });
  run('createdb', ['-h', dir, '-p', '5432', '-U', 'postgres', 'rig']);
  file(path.join(HERE, '../forecast_modifiers/schema.sql'));
  let bodies = 'set check_function_bodies = off;\n';
  for (const [f, names] of BODIES) { const s = fs.readFileSync(path.join(MIG, f), 'utf8'); for (const n of names) bodies += `${fnText(s, n)}\n\n`; }
  const live = fnText(fs.readFileSync(path.join(MIG, '20270124a_OPS_stock_prep_runouts.sql'), 'utf8'), 'stock_prep_plan_core');
  bodies += live.replace('public.stock_prep_plan_core(', 'public.stock_prep_plan_core_was(');
  fs.writeFileSync(path.join(dir, 'bodies.sql'), bodies);
  file(path.join(dir, 'bodies.sql'), ['-c', 'set check_function_bodies = off']);
  file(path.join(HERE, 'stubs.sql'), ['-c', 'set check_function_bodies = off']);
  for (const [, , pins] of BODIES) for (const [n, h] of Object.entries(pins)) res(`0 ${n} is the live body`, sql(`select md5(prosrc) from pg_proc where proname = '${n}'`) === h);

  for (const t of ['first', 'second']) res(`1 the migration, the ${t} time`, file(UP, ['-1']).stdout.trim().endsWith('t'));
  const cases = file(path.join(HERE, 'cases.sql'));
  take(cases);
  const alert = JSON.parse(cases.stdout.trim().split('\n').pop());
  const note = runOutFinding({ rows: [alert], businessDay: '2026-12-16', nowMs: Date.now() });
  res('Q4 the alert a manager reads, from the same number', /runs out tomorrow/.test(note?.title || '') && /Make 1 batch \(10 l\) today/.test(note?.why || ''), JSON.stringify(note));

  // two phones, one batch, the same moment: the first holds its transaction open while the second asks
  sql('select t_reset(0)');
  const id = sql("select t_planned(t_sched(1, 'batch', array[t_dow(0)]))");
  const one = (staff, hold) => psqlAsync(`${WHO} begin; select t_make('${id}', 1, 'batch', 10, 'a0000000-0000-4000-8000-0000000000${staff}', 0); ${hold ? 'select pg_sleep(1.2);' : ''} commit;`);
  const p1 = one(51, true); await new Promise((r) => setTimeout(r, 400)); const p2 = one(52, false);
  const [o1, o2] = await Promise.all([p1, p2]);
  res('R1 two phones at the same moment: one made it, the other is told who', /"ok": true/.test(o1) && /"already": true/.test(o2) && /"by": "Sam Tester"/.test(o2), o2);
  res('R2 and stock rose by one batch', sql('select t_hand()') === '10.0000' || Number(sql('select t_hand()')) === 10, sql('select t_hand()'));
  // the same for a top up with no planned batch
  sql('select t_reset(0)');
  const top = (staff, hold) => psqlAsync(`${WHO} begin; select t_make(null, 10, 'l', 10, 'a0000000-0000-4000-8000-0000000000${staff}', 0); ${hold ? 'select pg_sleep(1.2);' : ''} commit;`);
  const q1 = top(51, true); await new Promise((r) => setTimeout(r, 400)); const q2 = top(52, false);
  const [t1, t2] = await Promise.all([q1, q2]);
  res('R3 the same for a top up with no planned batch', /"ok": true/.test(t1) && /"changed": true/.test(t2) && Number(sql('select t_hand()')) === 10 && sql('select count(*) from production_batches') === '1', t2);

  // ── safe with the app that is live now (5.12.307): its own code on the new answer ──
  const root = path.join(HERE, '../../..');
  const old = (f) => execFileSync('git', ['-C', root, 'show', `${LIVE_APP}:${f}`], { encoding: 'utf8' });
  const tmp = path.join(dir, 'app307'); fs.mkdirSync(tmp);
  fs.writeFileSync(path.join(dir, 'app307.tar'), execFileSync('git', ['-C', root, 'archive', LIVE_APP, 'package.json', 'src/lib', 'supabase/functions/_shared'], { maxBuffer: 256 * 1024 * 1024 }));
  execFileSync('tar', ['-xf', path.join(dir, 'app307.tar'), '-C', tmp]);
  const app = await import(pathToFileURL(path.join(tmp, 'src/lib/stock/prepPlan.js')));
  res('S1 the alert code is 5.12.307\'s own, unchanged', old('supabase/functions/_shared/opsAgents.js') === fs.readFileSync(path.join(root, 'supabase/functions/_shared/opsAgents.js'), 'utf8'));
  const states = {
    'nothing made': "select t_reset(3); select t_sched(4, 'l', array[t_dow(0), t_dow(1)]); insert into t_fc values (t_bol(), 0, 2), (t_bol(), 5, 13);",
    'a cook made by 5.12.307': "select t_reset(0); insert into t_fc values (t_bol(), 0, 10), (t_bol(), 1, 10); select t_make_307(t_planned(t_sched(10, 'l', array[t_dow(0)])), 10, 'l', 10);",
    'an amount typed and a Done tick': "select t_reset(0); insert into t_fc values (t_bol(), 0, 10); insert into stock_prep_plan_changes (location_id, recipe_id, make_day, qty, set_by_name, set_at) values (t_loc(), 'a0000000-0000-4000-8000-000000000021', t_day(), 30, 'Jo Office', now()); insert into stock_prep_ticks (location_id, business_day, recipe_id, qty, done_by_name, done_at) values (t_loc(), t_day(), 'a0000000-0000-4000-8000-000000000021', 10, 'Jo Office', now());",
  };
  for (const [name, q] of Object.entries(states)) {
    sql(q);
    const was = JSON.parse(sql('select stock_prep_plan_core_was(t_loc(), 7, null)'));
    const now = JSON.parse(sql('select stock_prep_plan_core(t_loc(), 7, null)'));
    const ty = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
    const same = (a, b) => Object.keys(a).every((k) => k in b && (ty(a[k]) === ty(b[k]) || a[k] === null || b[k] === null));
    res(`S2 ${name}: every field 5.12.307 reads is there, the same type`, same(was, now) && same(was.rows[0], now.rows[0]), JSON.stringify(now.rows[0]));
    const a = app.planFromServer(was), b = app.planFromServer(now);
    res(`S3 ${name}: 5.12.307's Prep list reads it with no missing number`, b.rows.length === a.rows.length && b.days.length === 7
      && Object.keys(a.rows[0]).every((k) => k in b.rows[0]) && !/NaN|undefined/.test(`${app.makeParts(b.rows[0].make[0], b.rows[0]).main}${app.warnWords(b.rows[0], b.days)}${app.ruleWords(b.rows[0])}`));
    if (name === 'nothing made') res('S4 with nothing made the two answers are the same, figure for figure', JSON.stringify(a) === JSON.stringify(b));
    if (name.startsWith('a cook')) res('S5 a cook 5.12.307 made: the old answer still asked for it again (make 10), the new one does not', a.rows[0].make[0] === 10 && b.rows[0].make[0] === 0 && b.rows[0].make[1] === 10, `${a.rows[0].make} / ${b.rows[0].make}`);
  }
  sql("select t_reset(0); select t_sched(1, 'batch', '{}')");

  for (const t of ['first', 'second']) res(`T1 the rollback, the ${t} time, is the live body again`, file(DOWN, ['-1']).stdout.trim().endsWith('t') && sql("select md5(prosrc) from pg_proc where proname = 'stock_prep_plan_core'") === CORE);
  res('T2 the rollback takes the new functions and keeps who made each batch', sql("select count(*) from pg_proc where proname in ('stock_batch_make', 'stock_prep_today', 'stock_prep__made', 'stock_prep__base', 'stock_prep_settings_save')") === '0'
    && sql("select count(*) from information_schema.columns where table_name = 'production_batches' and column_name = 'produced_by_name'") === '1');
  res('T3 the migration again after the rollback', file(UP, ['-1']).stdout.trim().endsWith('t'));
  // any other database is refused, both files
  sql('create table billing_state (id int)');
  for (const f of [UP, DOWN]) res(`T4 ${path.basename(f)} refuses a database that is not Ops`, /must be run against the OPS DB/.test(run('psql', [...base, '-1', '-f', f], { okFail: true }).stderr));
  ok = results.length > 0 && results.every((r) => r.ok);
} catch (e) { console.error(String(e.message || e)); } finally {
  for (const r of results) console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${!r.ok && r.detail ? `\n         ${r.detail}` : ''}`);
  console.log(`\n${ok ? 'PASS' : 'FAIL'}: ${results.filter((r) => r.ok).length}/${results.length} cases`);
  if (process.env.PP_KEEP) console.log(`kept: psql -h ${dir} -U postgres -d rig`);
  else { run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop'], { okFail: true, stdio: 'ignore' }); fs.rmSync(dir, { recursive: true, force: true }); }
}
process.exit(ok ? 0 : 1);

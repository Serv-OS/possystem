#!/usr/bin/env node
// supabase/tests/prep_finish/run.mjs: the proof of 20270201a (Prep: past days, and why each top up), 5.12.316.
// A throwaway local PostgreSQL 17 only; nothing here connects anywhere else.   node supabase/tests/prep_finish/run.mjs
// The REAL forecast (20270127a) and the REAL prep plan (20270130a) run on a made up site: the spec's own example.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fnText } from '../forecast_modifiers/run.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIG = path.join(HERE, '../../migrations');
const BIN = '/opt/homebrew/bin';
const UP = path.join(MIG, '20270201a_OPS_stock_prep_finish.sql');
const DOWN = path.join(MIG, '20270201a_OPS_stock_prep_finish_ROLLBACK.sql');
const LIVE = { stock_forecast_plan_core: 'e0980369bacb7c9f5afa581bfac4a5a3', stock_prep_plan_core: '5478645a6150738547ebe6ade1ed519b', stock_forecast_plan: '513fe659d67cad64e994b16c0b4066ab', stock_prep__made: 'ba5b38f5a8ff53c051f2fd03de7e876d' };
const BODIES = [
  ['20261018c_OPS_central_stock_depletion.sql', ['stock_js_truthy', 'stock_js_num', 'stock_js_qty', 'stock_js_key', 'stock_norm_order_type', 'stock_line_applies', 'post_stock_movement']],
  ['20261021a_OPS_stock_native_0a.sql', ['stock_co__clock_of', 'stock_co__day_start_at', 'stock_co__venue_day', 'stock_caller_reaches']],
  ['20261024a_OPS_stock_native_1.sql', ['stock_co__today']],
  ['20261023a_OPS_stock_drainer_v2.sql', ['stock_qty_to_base', '_stock_explode_made', 'stock_explode_lines', 'stock_explode']],
  ['20261019b_OPS_stock_phase0.sql', ['_post_stock_movement']],
  ['20261029a_OPS_reports_align.sql', ['_sales_is_demo']],
  ['20270124a_OPS_stock_prep_runouts.sql', ['stock_prep_plan_core', 'stock_prep_runouts']],
];
const read = (f) => fs.readFileSync(path.join(MIG, f), 'utf8').replace(/CREATE OR REPLACE FUNCTION/g, 'create or replace function');
const run = (cmd, argv, opts = {}) => {
  const r = spawnSync(path.join(BIN, cmd), argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C', LANG: 'C', PGTZ: 'UTC' }, ...opts });
  if (r.status !== 0 && !opts.okFail) throw new Error(`${cmd}\n${r.stdout}\n${r.stderr}`);
  return r;
};
const results = [];
const res = (name, ok, detail = '') => results.push({ name, ok: !!ok, detail });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pfrig.'));
const data = path.join(dir, 'data');
const base = ['-h', dir, '-p', '5432', '-U', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', 'rig'];
const file = (f, extra = []) => run('psql', [...base, ...extra, '-f', f]);
const sql = (q) => run('psql', [...base, '-c', q]).stdout.trim();
const text = (name, s) => { const f = path.join(dir, name); fs.writeFileSync(f, `set check_function_bodies = off;\n${s}`); return file(f); };
let ok = false;
try {
  run('initdb', ['-D', data, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C']);
  run('pg_ctl', ['-D', data, '-l', path.join(dir, 'log'), '-w', 'start', '-o', `-p 5432 -k ${dir} -c listen_addresses= -c fsync=off`], { stdio: 'ignore' });
  run('createdb', ['-h', dir, '-p', '5432', '-U', 'postgres', 'rig']);
  file(path.join(HERE, '../forecast_modifiers/schema.sql'));
  const old = read('20270124a_OPS_stock_prep_runouts.sql');
  text('bodies.sql', BODIES.map(([f, names]) => names.map((n) => fnText(read(f), n)).join('\n\n')).join('\n\n')
    + `\n\n${fnText(old, 'stock_prep_plan_core').replace('public.stock_prep_plan_core(', 'public.stock_prep_plan_core_was(')}`);
  file(path.join(HERE, '../prep_page/stubs.sql'), ['-c', 'set check_function_bodies = off']);
  // columns the live tables have and the older rigs did not need (read from live, 16 Dec 2026)
  sql('alter table menu_items add column parent_id text, add column menu_name text; alter table prep_schedule add column created_at timestamptz default now(), add column updated_at timestamptz default now()');
  // the stubs bring a made up forecast: the live one goes back over it, then the live files on top
  text('forecast.sql', `drop function public.stock_forecast_plan_core(uuid, date, integer);\n${fnText(old, 'stock_forecast_plan_core')}\n\n${fnText(old, 'stock_forecast_plan')}\n`
    + `create or replace function public.stock_co__read_scope(o uuid, l uuid[]) returns uuid[] language plpgsql as $$ begin if current_setting('t.deny', true) = 'yes' then raise exception 'no' using errcode = '42501'; end if; return l; end $$;`);
  file(path.join(MIG, '20270127a_OPS_stock_forecast_modifiers.sql'), ['-1']);
  file(path.join(MIG, '20270130a_OPS_stock_prep_page.sql'), ['-1']);
  for (const [n, h] of Object.entries(LIVE)) res(`0 ${n} is the live body`, sql(`select md5(prosrc) from pg_proc where proname = '${n}'`) === h);
  const fc = read('20270127a_OPS_stock_forecast_modifiers.sql'), pc = read('20270130a_OPS_stock_prep_page.sql');
  text('was.sql', `${fnText(fc, 'stock_forecast_plan_core').replace('public.stock_forecast_plan_core(', 'public.t_fc_was(')}\n\n`
    + fnText(pc, 'stock_prep_plan_core').replace('public.stock_prep_plan_core(', 'public.t_prep_was(').replace('public.stock_forecast_plan_core(p_loc, v_from, v_h)', 'public.t_fc_was(p_loc, v_from, v_h)'));
  for (const t of ['first', 'second']) res(`1 the migration, the ${t} time`, file(UP, ['-1']).stdout.trim().endsWith('t'));
  const out = file(path.join(HERE, 'cases.sql'));
  for (const m of `${out.stdout}\n${out.stderr}`.matchAll(/NOTICE:\s+(ok  |FAIL) (.*)/g)) res(m[2], m[1] === 'ok  ');
  for (const t of ['first', 'second']) res(`R1 the rollback, the ${t} time, is the live code again`, file(DOWN, ['-1']).stdout.trim().endsWith('t') && Object.entries(LIVE).every(([n, h]) => sql(`select md5(prosrc) from pg_proc where proname = '${n}'`) === h));
  res('R2 the migration again after the rollback', file(UP, ['-1']).stdout.trim().endsWith('t'));
  sql('create table billing_state (id int)');
  for (const f of [UP, DOWN]) res(`R3 ${path.basename(f)} refuses a database that is not Ops`, /must be run against the OPS DB/.test(run('psql', [...base, '-1', '-f', f], { okFail: true }).stderr));
  ok = results.every((r) => r.ok);
} catch (e) { console.error(String(e.message || e).slice(0, 3000)); } finally {
  for (const r of results) console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${!r.ok && r.detail ? `\n         ${r.detail}` : ''}`);
  console.log(`\n${ok ? 'PASS' : 'FAIL'}: ${results.filter((r) => r.ok).length}/${results.length} cases`);
  if (process.env.PP_KEEP) console.log(`kept: psql -h ${dir} -U postgres -d rig`);
  else { run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop'], { okFail: true, stdio: 'ignore' }); fs.rmSync(dir, { recursive: true, force: true }); }
}
process.exit(ok ? 0 : 1);

#!/usr/bin/env node
// supabase/tests/forecast_modifiers/run.mjs: the rig proof of 20270127a (the stock forecast counts add ons).
// A throwaway local PostgreSQL 17 only (/opt/homebrew/bin); nothing here connects anywhere else.
//   node supabase/tests/forecast_modifiers/run.mjs            # proof, then the busy site at 800 checks a day
//   node supabase/tests/forecast_modifiers/run.mjs --quick    # the busy site at 200 checks a day
//   node supabase/tests/forecast_modifiers/run.mjs --no-perf  # the proof only
//   FM_KEEP=1 ...                                             # keep the cluster and print how to reach it
// Steps: a new cluster; the Ops tables the functions read (schema.sql); the LIVE function bodies, cut word
// for word from the newest migration that defines each one; the 20270124a forecast and prep plan bodies
// kept a second time as *_was (the answer before); the made up sites (fixtures.sql); 20270127a run twice in
// one transaction each as the SQL editor runs it; the cases (rig_test.sql); the rollback twice and its cases;
// 20270127a again after the rollback; the busy site (perf.sql). Exit 0 only when every case holds.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIG = path.join(HERE, '../../migrations');
const BIN = '/opt/homebrew/bin';
const args = new Set(process.argv.slice(2));
const N = args.has('--quick') ? 200 : 800;

const UP = path.join(MIG, '20270127a_OPS_stock_forecast_modifiers.sql');
const DOWN = path.join(MIG, '20270127a_OPS_stock_forecast_modifiers_ROLLBACK.sql');

// The live bodies: the newest migration that defines each function (checked by hand on 14 Dec 2026: no
// later file redefines any of them; the forecast and prep plan bodies of 20270124a were verified live 12 Dec).
const BODIES = [
  ['20261018c_OPS_central_stock_depletion.sql', ['stock_js_truthy', 'stock_js_num', 'stock_js_qty', 'stock_js_key', 'stock_norm_order_type', 'stock_line_applies']],
  ['20261021a_OPS_stock_native_0a.sql', ['stock_co__clock_of', 'stock_co__day_start_at', 'stock_co__venue_day']],
  ['20261024a_OPS_stock_native_1.sql', ['stock_co__today']],
  ['20261023a_OPS_stock_drainer_v2.sql', ['stock_qty_to_base', '_stock_explode_made', 'stock_explode_lines', 'stock_explode']],
  ['20261029a_OPS_reports_align.sql', ['_sales_is_demo']],
  ['20270124a_OPS_stock_prep_runouts.sql', ['stock_forecast_plan_core', 'stock_prep_plan_core']],
];

export function fnText(sql, name) {
  const start = sql.indexOf(`create or replace function public.${name}(`);
  if (start < 0) throw new Error(`no body for ${name}`);
  const m = /\bas\s+(\$[A-Za-z_]*\$)/i.exec(sql.slice(start));
  if (!m) throw new Error(`no dollar quote for ${name}`);
  const open = start + m.index + m[0].length;
  const close = sql.indexOf(m[1], open);
  return sql.slice(start, sql.indexOf(';', close) + 1);
}

const freePort = () => new Promise((resolve) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const run = (cmd, argv, opts = {}) => {
  const r = spawnSync(path.join(BIN, cmd), argv, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C', LANG: 'C', PGTZ: 'UTC' }, ...opts });
  if (r.status !== 0 && !opts.okFail) throw new Error(`${cmd} ${argv.join(' ')}\n${r.stdout}\n${r.stderr}`);
  return r;
};

const results = [];
const perf = [];
const take = (out) => {
  for (const line of `${out.stdout}\n${out.stderr}`.split('\n')) {
    const i = line.indexOf('RES|');
    if (i >= 0) { const [, name, ok, ...rest] = line.slice(i).split('|'); results.push({ name, ok: ok === 't', detail: rest.join('|') }); }
    const j = line.indexOf('PERF|');
    if (j >= 0) { const [, name, ...rest] = line.slice(j).split('|'); perf.push(`${name}: ${rest.join('|')}`); }
  }
};

const main = async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fmrig.'));
  const data = path.join(dir, 'data');
  const port = await freePort();
  run('initdb', ['-D', data, '-U', 'postgres', '--auth=trust', '-E', 'UTF8', '--locale=C'], { stdio: 'pipe' });
  run('pg_ctl', ['-D', data, '-l', path.join(dir, 'log'), '-w', 'start', '-o', `-p ${port} -k ${dir} -c listen_addresses= -c fsync=off -c synchronous_commit=off -c work_mem=32MB`]);
  const base = ['-h', dir, '-p', String(port), '-U', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1'];
  const psql = (db, file, extra = []) => run('psql', [...base, '-d', db, ...extra, '-f', file]);
  let ok = false;
  try {
    run('psql', [...base, '-d', 'postgres', '-c', 'create database rig']);
    psql('rig', path.join(HERE, 'schema.sql'));
    let bodies = 'set check_function_bodies = off;\n';
    for (const [file, names] of BODIES) {
      const sql = fs.readFileSync(path.join(MIG, file), 'utf8');
      for (const n of names) bodies += `${fnText(sql, n)}\n\n`;
    }
    const was = fs.readFileSync(path.join(MIG, '20270124a_OPS_stock_prep_runouts.sql'), 'utf8');
    bodies += `${fnText(was, 'stock_forecast_plan_core').replace('public.stock_forecast_plan_core(', 'public.stock_forecast_plan_core_was(')}\n\n`;
    bodies += `${fnText(was, 'stock_prep_plan_core').replace('public.stock_prep_plan_core(', 'public.stock_prep_plan_core_was(')
      .replace('public.stock_forecast_plan_core(p_loc, v_from, v_h)', 'public.stock_forecast_plan_core_was(p_loc, v_from, v_h)')}\n`;
    const bf = path.join(dir, 'bodies.sql');
    fs.writeFileSync(bf, bodies);
    psql('rig', bf);
    psql('rig', path.join(HERE, 'fixtures.sql'));

    const t0 = Date.now();
    take(psql('rig', UP, ['-1']));
    const t1 = Date.now();
    take(psql('rig', UP, ['-1']));
    results.push({ name: '0 the migration runs in one transaction, and again (safe to run twice)', ok: true, detail: `${t1 - t0} ms the first time with its fill` });
    take(psql('rig', path.join(HERE, 'rig_test.sql')));

    take(psql('rig', DOWN, ['-1']));
    take(psql('rig', DOWN, ['-1']));
    take(psql('rig', path.join(HERE, 'rollback_test.sql')));
    take(psql('rig', UP, ['-1']));
    const again = run('psql', [...base, '-d', 'rig', '-c',
      `select rig.res('R5 run again after the rollback: counted again by its fill, the worked example back',
         (select (m -> 'by_day' ->> (select (d ->> 'k') from jsonb_array_elements(p -> 'days') d where (d ->> 'day')::date = rig.next_dow(stock_co__today('a1000000-0000-4000-8000-000000000001'), 5)))::numeric
            from (select stock_forecast_plan_core('a1000000-0000-4000-8000-000000000001', null, 14) as p) x, jsonb_array_elements(x.p -> 'menu') m
           where m ->> 'menu_item_id' = 'm-xmozz' and (m ->> 'add_on')::boolean) = 30, '')`]);
    take(again);

    if (!args.has('--no-perf')) take(psql('rig', path.join(HERE, 'perf.sql'), ['-v', `N=${N}`]));
    ok = results.length > 0 && results.every((r) => r.ok);
  } catch (e) {
    console.error(String(e.message || e));
  } finally {
    for (const r of results) console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${r.detail && (!r.ok || r.name.startsWith('0')) ? `\n         ${r.detail}` : ''}`);
    if (perf.length) { console.log(`\nThe busy site (${N} checks a day):`); for (const p of perf) console.log(`  ${p}`); }
    console.log(`\n${ok ? 'PASS' : 'FAIL'}: ${results.filter((r) => r.ok).length}/${results.length} cases`);
    if (process.env.FM_KEEP) console.log(`kept: psql -h ${dir} -p ${port} -U postgres -d rig`);
    else { run('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop'], { okFail: true }); fs.rmSync(dir, { recursive: true, force: true }); }
  }
  process.exit(ok ? 0 : 1);
};

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) main();

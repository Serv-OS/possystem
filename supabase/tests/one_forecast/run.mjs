#!/usr/bin/env node
// supabase/tests/one_forecast/run.mjs: the proof of 20270205a (one forecast everywhere), 5.12.322.
// A throwaway local PostgreSQL 17 only; nothing here connects anywhere else.   node supabase/tests/one_forecast/run.mjs
// Built as the prep_finish rig builds it (the live forecast and prep plan of 20270201a), then 20270205a on top.
// It proves: the database AI forecast is the Forecast page's suggestForecast to the penny on 300 made up sites;
// a day with no saved forecast plans on the AI one; a day with a saved forecast plans exactly as before; who
// may call what; the rollback puts the live code back word for word.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fnText } from '../forecast_modifiers/run.mjs';
import { suggestForecast } from '../../functions/_shared/salesForecast.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIG = path.join(HERE, '../../migrations');
const BIN = '/opt/homebrew/bin';
const UP = path.join(MIG, '20270205a_OPS_one_forecast.sql');
const DOWN = path.join(MIG, '20270205a_OPS_one_forecast_ROLLBACK.sql');
const LIVE_FC = 'c8ec363281386fb1dd917a8ee93119e1';   // stock_forecast_plan_core on live, 18 Dec 2026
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
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofrig.'));
const data = path.join(dir, 'data');
const base = ['-h', dir, '-p', '5432', '-U', 'postgres', '-X', '-q', '-At', '-v', 'ON_ERROR_STOP=1', '-d', 'rig'];
const file = (f, extra = []) => run('psql', [...base, ...extra, '-f', f]);
const sql = (q) => run('psql', [...base, '-c', q]).stdout.trim();
const text = (name, s) => { const f = path.join(dir, name); fs.writeFileSync(f, `set check_function_bodies = off;\n${s}`); return file(f); };
const md5 = (n) => sql(`select md5(prosrc) from pg_proc where proname = '${n}'`);

// a made up site's history: one seed, a pseudo random walk with closed days, quiet days and the odd refund day
function rng(seed) { let s = seed >>> 0; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
function history(seed, today, days = 84) {
  const r = rng(seed), h = {};
  const level = 200 + r() * 3000, weekly = [0.8, 0.9, 1, 1.1, 1.4, 1.9, 1.2].map((x) => x * (0.8 + r() * 0.4));
  for (let k = days; k >= 1; k--) {
    const d = new Date(Date.parse(`${today}T00:00:00Z`) - k * 86400000);
    const iso = d.toISOString().slice(0, 10);
    const x = r();
    if (x < 0.06) continue;                                   // closed: no row at all
    let net = Math.round(level * weekly[d.getUTCDay()] * (0.7 + r() * 0.6) * 100) / 100;
    if (x < 0.09) net = 0;                                     // a row with nothing sold
    if (x > 0.985) net = -Math.round(r() * 50 * 100) / 100;     // a refund only day
    h[iso] = net;
  }
  return h;
}
const add = (iso, n) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
// The figure the screen formula gives for each day AS OF that day (5.12.322 review): a day from today on reads the
// 84 days before today, a past day the 84 days before itself, so a past day's figure never moves.
function asOf(hist, targets, today) {
  const out = {};
  for (const t of targets) {
    const a = t < today ? t : today, lo = add(a, -84);
    const win = Object.fromEntries(Object.entries(hist).filter(([d]) => d >= lo && d < a));
    const one = suggestForecast(win, [t])[t];
    if (one) out[t] = { amount: one.amount, samples: one.samples };
  }
  return out;
}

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
  sql('alter table menu_items add column parent_id text, add column menu_name text; alter table prep_schedule add column created_at timestamptz default now(), add column updated_at timestamptz default now()');
  text('forecast.sql', `drop function public.stock_forecast_plan_core(uuid, date, integer);\n${fnText(old, 'stock_forecast_plan_core')}\n\n${fnText(old, 'stock_forecast_plan')}\n`
    + `create or replace function public.stock_co__read_scope(o uuid, l uuid[]) returns uuid[] language plpgsql as $$ begin if current_setting('t.deny', true) = 'yes' then raise exception 'no' using errcode = '42501'; end if; return l; end $$;`);
  for (const f of ['20270127a_OPS_stock_forecast_modifiers.sql', '20270130a_OPS_stock_prep_page.sql', '20270201a_OPS_stock_prep_finish.sql']) file(path.join(MIG, f), ['-1']);
  // what the live tables have and the older rigs did not need
  sql(`alter table wf_sales_forecast add column reason text, add column reason_note text, add column edited_by_name text;
       create table stock_co_site_forecast_source (location_id uuid primary key, borrow_from_location_id uuid, scale numeric);
       create table if not exists stock_budgets (id uuid, org_id uuid, location_id uuid, rule text, amount numeric, pct numeric);`);
  res('0 stock_forecast_plan_core is the live body', md5('stock_forecast_plan_core') === LIVE_FC);
  // the stock budgets' forecast, from 20261027a (the live body, md5 checked on live 18 Dec 2026)
  text('fa.sql', fnText(read('20261027a_OPS_stock_native_3.sql'), 'stock_co__forecast_amount'));
  const LIVE_FA = 'd053630f74304898193a12be973b0c8a';
  res('0 stock_co__forecast_amount is the live body', md5('stock_co__forecast_amount') === LIVE_FA);
  // the two budget functions that sum it (live bodies, md5 checked on live 18 Dec 2026)
  text('bud.sql', `${fnText(read('20261027a_OPS_stock_native_3.sql'), 'stock_co__budget_of')}\n\n${fnText(read('20261030a_OPS_stock_native_4b.sql'), 'stock_rp__budget')}`);
  const LIVE_BO = '16d5b6d91a418d40245263a61eab11e4', LIVE_RB = '4c993226d42bd2840d34c8a5b7465c9c';
  res('0 the budget functions are the live bodies', md5('stock_co__budget_of') === LIVE_BO && md5('stock_rp__budget') === LIVE_RB);
  text('was.sql', fnText(read('20270201a_OPS_stock_prep_finish.sql'), 'stock_forecast_plan_core').replace('public.stock_forecast_plan_core(', 'public.t_fc_was('));
  for (const t of ['first', 'second']) res(`1 the migration, the ${t} time`, file(UP, ['-1']).stdout.trim().endsWith('t'));

  // 2. The AI forecast is the Forecast page's, to the penny: 300 made up sites, 21 days each (a week back, two on).
  const today = sql(`select stock_co__today(t_loc())`);
  const target = Array.from({ length: 21 }, (_, i) => add(today, i - 14));
  let same = 0, firstBad = '';
  for (let seed = 1; seed <= 300; seed++) {
    const h = history(seed, today, 140);
    const rows = Object.entries(h).map(([d, n]) => `('${d}', 'm-x', 'dine-in', ${n})`);
    text('h.sql', `delete from sales_day_sums where location_id = t_loc(); delete from stock_co_site_forecast_source;\n`
      + (rows.length ? `insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, net) select t_loc(), d::date, m, o, n from (values ${rows.join(',')}) v(d, m, o, n);` : ''));
    const db = JSON.parse(sql(`select forecast__ai(t_loc(), '${target[0]}', '${target[20]}')`));
    // the page reads stock_sales_history: rows of net per day, rounded to the penny (historyFromRows)
    const hist = Object.fromEntries(Object.entries(h).map(([d, n]) => [d, Math.round(n * 100) / 100]));
    const want = asOf(hist, target, today);
    if (JSON.stringify(Object.keys(want).sort().map((k) => [k, want[k].amount, want[k].samples])) === JSON.stringify(Object.keys(db).sort().map((k) => [k, Number(db[k].amount), db[k].samples]))) same++;
    else if (!firstBad) firstBad = `seed ${seed}: js ${JSON.stringify(want)} db ${JSON.stringify(db)}`;
  }
  res('2 the AI forecast is the Forecast page figure on 300 made up sites (closed days, quiet days, refund days), a past day as of that day', same === 300, `${same}/300 ${firstBad}`.slice(0, 1500));

  // P. A past day's AI figure never moves: sales on later days do not change it
  {
    const hp = history(21, today, 140);
    text('hp.sql', `delete from sales_day_sums; insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, net) select t_loc(), d::date, 'm-x', 'dine-in', n from (values ${Object.entries(hp).map(([d, n]) => `('${d}', ${n})`).join(',')}) v(d, n);`);
    const past = add(today, -10), q = `select forecast__ai(t_loc(), '${past}', '${past}') -> '${past}' ->> 'amount'`;
    const before = sql(q);
    sql(`insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, net) values (t_loc(), '${add(today, -3)}', 'm-y', 'dine-in', 99999), (t_loc(), '${past}', 'm-y', 'dine-in', 99999)`);
    res('P1 a past day\'s AI forecast does not move with sales on that day or after it', before !== '' && sql(q) === before, `${before} then ${sql(q)}`);
    sql('delete from sales_day_sums');
  }

  // 3. A new site borrows another site's sales at its scale, as the page does
  const other = 'b0000000-0000-4000-8000-000000000001';
  const hb = history(7, today);
  const brows = Object.entries(hb).map(([d, n]) => `('${d}', ${n})`);
  text('b.sql', `delete from sales_day_sums; insert into locations (id, org_id, name, timezone) values ('${other}', 'a0000000-0000-4000-8000-0000000000aa', 'Other site', 'Europe/London') on conflict do nothing;
    insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, net) select '${other}', d::date, 'm-x', 'dine-in', n from (values ${brows.join(',')}) v(d, n);
    insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, net) values (t_loc(), '${add(today, -1)}', 'm-x', 'dine-in', 500);
    insert into stock_co_site_forecast_source values (t_loc(), '${other}', 0.5);`);
  const bh = {};
  for (const [d, n] of Object.entries(hb)) bh[d] = Math.round(Math.round(n * 100) / 100 * 0.5 * 100) / 100;
  bh[add(today, -1)] = 500;   // its own day wins over the borrowed one
  const bjs = asOf(bh, target, today), bdb = JSON.parse(sql(`select forecast__ai(t_loc(), '${target[0]}', '${target[20]}')`));
  res('3 a new site borrows another site at its scale, its own days win', target.every((d) => (bjs[d]?.amount ?? null) === (bdb[d] ? Number(bdb[d].amount) : null)), `${JSON.stringify(bjs).slice(0, 300)} | ${JSON.stringify(bdb).slice(0, 300)}`);
  sql('delete from stock_co_site_forecast_source; delete from sales_day_sums');

  // B. The stock budgets' forecast: saved wins, else the AI forecast (the same figure), else the old average
  const hB = history(11, today);
  text('hb.sql', `delete from sales_day_sums; delete from wf_sales_forecast where location_id = t_loc();
    insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, net) select t_loc(), d::date, 'm-x', 'dine-in', n from (values ${Object.entries(hB).map(([d, n]) => `('${d}', ${n})`).join(',')}) v(d, n);`);
  const dayB = add(today, 2), aiB = JSON.parse(sql(`select forecast__ai(t_loc(), '${dayB}', '${dayB}')`))[dayB];
  res('B1 a budget day with no forecast set uses the AI forecast', aiB != null && Number(sql(`select stock_co__forecast_amount(t_loc(), '${dayB}')`)) === Number(aiB.amount), `${sql(`select stock_co__forecast_amount(t_loc(), '${dayB}')`)} vs ${aiB?.amount}`);
  sql(`insert into wf_sales_forecast (location_id, forecast_date, amount) values (t_loc(), '${dayB}', 0)`);
  res('B2 a saved forecast wins, even a saved 0', Number(sql(`select stock_co__forecast_amount(t_loc(), '${dayB}')`)) === 0);
  sql(`delete from wf_sales_forecast where location_id = t_loc(); delete from sales_day_sums`);
  res('B3 no sales and none set: 0, as before', Number(sql(`select stock_co__forecast_amount(t_loc(), '${dayB}')`)) === 0);
  // B4: the one read sum is the day by day sum, over a mix of saved, saved 0, AI and old average days
  text('hb2.sql', `insert into sales_day_sums (location_id, business_day, menu_item_id, order_type, net) select t_loc(), d::date, 'm-x', 'dine-in', n from (values ${Object.entries(hB).map(([d, n]) => `('${d}', ${n})`).join(',')}) v(d, n);
    insert into wf_sales_forecast (location_id, forecast_date, amount) values (t_loc(), '${add(today, 1)}', 1234), (t_loc(), '${add(today, 3)}', 0), (t_loc(), '${add(today, -20)}', 77);`);
  for (const [a, b] of [[-200, 40], [-30, 30], [0, 6], [-500, 10]]) {
    const from = add(today, a), to = add(today, b);
    const one = sql(`select stock_co__forecast_sum(t_loc(), '${from}', '${to}')`);
    const each = sql(`select coalesce(sum(stock_co__forecast_amount(t_loc(), '${from}'::date + k)), 0) from generate_series(0, '${to}'::date - '${from}'::date) k`);
    res(`B4 the one read sum is the day by day sum (${a} to ${b} days)`, Number(one) === Number(each), `${one} vs ${each}`);
  }
  res('B5 an empty or back to front range is 0', Number(sql(`select stock_co__forecast_sum(t_loc(), '${today}', '${add(today, -1)}')`)) === 0);
  sql(`delete from wf_sales_forecast where location_id = t_loc(); delete from sales_day_sums`);

  // 4..: the stock plan and the days, on SQL cases
  const out = file(path.join(HERE, 'cases.sql'));
  for (const m of `${out.stdout}\n${out.stderr}`.matchAll(/NOTICE:\s+(ok  |FAIL) (.*)/g)) res(m[2], m[1] === 'ok  ');

  const NEW = md5('stock_forecast_plan_core');
  for (const t of ['first', 'second']) res(`R1 the rollback, the ${t} time, is the live code again`, file(DOWN, ['-1']).stdout.trim().endsWith('t') && md5('stock_forecast_plan_core') === LIVE_FC && md5('stock_co__forecast_amount') === LIVE_FA && md5('stock_co__budget_of') === LIVE_BO && md5('stock_rp__budget') === LIVE_RB && sql(`select to_regprocedure('public.stock_co__forecast_sum(uuid,date,date)') is null`) === 't' && sql(`select to_regprocedure('public.forecast_days(uuid,date,date)') is null`) === 't');
  res('R2 the migration again after the rollback', file(UP, ['-1']).stdout.trim().endsWith('t') && md5('stock_forecast_plan_core') === NEW);
  sql('create table billing_state (id int)');
  for (const f of [UP, DOWN]) res(`R3 ${path.basename(f)} refuses a database that is not Ops`, /must be run against the OPS DB/.test(run('psql', [...base, '-1', '-f', f], { okFail: true }).stderr));
  ok = results.every((r) => r.ok);
} catch (e) { console.error(String(e.message || e).slice(0, 3000)); } finally {
  for (const r of results) console.log(`  ${r.ok ? 'ok  ' : 'FAIL'} ${r.name}${!r.ok && r.detail ? `\n         ${r.detail}` : ''}`);
  console.log(`\n${ok ? 'PASS' : 'FAIL'}: ${results.filter((r) => r.ok).length}/${results.length} cases`);
  if (process.env.OF_KEEP) console.log(`kept: psql -h ${dir} -U postgres -d rig`);
  else { run('pg_ctl', ['-D', data, '-m', 'immediate', 'stop'], { okFail: true, stdio: 'ignore' }); fs.rmSync(dir, { recursive: true, force: true }); }
}
process.exit(ok ? 0 : 1);

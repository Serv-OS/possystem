// 5.12.255: the AI Manager's "coming later" agents (Peter, 9 Dec 2026): sold out everywhere, quiet
// day offers, send home early, rota gaps, shift swaps. Pure rules and the wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sendHomeFinding, rotaGapFindings, swapFindings } from '../../supabase/functions/_shared/shiftManager.js';
import { soldOutFindings, quietDayFinding, productKey } from '../../supabase/functions/_shared/opsAgents.js';
import { approveBody, MANAGER_APPROVE_KINDS, resultWords } from '../../supabase/functions/_shared/aiActions.js';
import { IMPACT_MINUTES, KIND_LABELS, RATE_KINDS } from '../../supabase/functions/_shared/aiImpact.js';
import { buttonWords, yesDoes, OPEN_SECTIONS } from './aiManagerView.js';

const U = '11111111-2222-4333-8444-555555555555';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-08T15:00:00Z');   // Tue 8 Dec, 15:00 London
const clean = (f) => { assert.doesNotMatch(f.title + f.why, /[–—]/); assert.doesNotMatch(f.title + f.why, /\btill\b/i); };
const staff = [{ id: 'a', name: 'Ana Smith' }, { id: 'b', name: 'Ben Jones' }, { id: 'c', name: 'Cal Lee' }];
const sh = (id, staff_id, d, s, f) => ({ id, staff_id, shift_date: d, start_time: s, finish_time: f, status: 'published' });

test('send home: quiet with 3 on picks the latest shift with 2 hours left, percent only', () => {
  const shifts = [sh('s1', 'a', '2026-12-08', '10:00', '16:00'), sh('s2', 'b', '2026-12-08', '12:00', '22:00'), sh('s3', 'c', '2026-12-08', '11:00', '19:00')];
  const ts = shifts.map((s, i) => ({ id: `t${i}`, staff_id: s.staff_id, shift_id: s.id, clock_in: '2026-12-08T10:00:00Z', clock_out: null }));
  const f = sendHomeFinding({ shifts, timesheets: ts, staff, salesNow: 100, salesUsual: [400, 500, 300, 0], nowMs: NOW });
  assert.equal(f.target_key, 'sendhome:2026-12-08');
  assert.match(f.title, /Ben/);
  assert.match(f.why, /25%/);
  assert.doesNotMatch(f.why, /£|\$/);
  clean(f);
  assert.equal(sendHomeFinding({ shifts, timesheets: ts, staff, salesNow: 300, salesUsual: [400, 500, 300], nowMs: NOW }), null, 'not quiet');
  assert.equal(sendHomeFinding({ shifts, timesheets: ts.slice(0, 2), staff, salesNow: 10, salesUsual: [400, 500], nowMs: NOW }), null, 'only 2 on');
  assert.equal(sendHomeFinding({ shifts, timesheets: ts, staff, salesNow: 10, salesUsual: [400, 0, 0], nowMs: NOW }), null, 'too little history');
});

test('rota gaps: an empty day, a short day and open shifts', () => {
  const history = [];
  for (const d of ['2026-11-13', '2026-11-20', '2026-11-27', '2026-12-04']) for (const p of ['a', 'b', 'c', 'a']) history.push(sh(`${d}${p}${history.length}`, p, d, '09:00', '17:00'));   // Fridays: 4
  for (const d of ['2026-11-14', '2026-11-21', '2026-11-28', '2026-12-05']) for (const p of ['a', 'b', 'c']) history.push(sh(`${d}${p}${history.length}`, p, d, '09:00', '17:00'));        // Saturdays: 3
  const upcoming = [sh('x1', 'a', '2026-12-12', '09:00', '17:00'), sh('x2', 'b', '2026-12-12', '09:00', '17:00'), sh('x3', 'c', '2026-12-12', '09:00', '17:00'), sh('o1', null, '2026-12-12', '18:00', '23:00')];
  const out = rotaGapFindings({ upcoming, history, nowMs: NOW });
  const fri = out.find((f) => f.target_key === 'rotagap:2026-12-11');
  assert.ok(fri && /Nobody/.test(fri.title), 'Friday has nobody');
  const sat = out.find((f) => f.target_key === 'openshift:2026-12-12');
  assert.ok(sat && /1 open shift/.test(sat.title), 'Saturday open shift');
  assert.ok(!out.some((f) => f.target_key === 'rotagap:2026-12-09'), 'Wednesday has no history: not asked');
  out.forEach(clean);
});

test('swaps: waiting an hour, before the shift, becomes a Yes item that approves', () => {
  const req = { id: U, status: 'pending', kind: 'offer', shift_id: 'S', from_staff_id: 'a', to_staff_id: 'b', created_at: '2026-12-08T13:00:00Z' };
  const shifts = [{ id: 'S', shift_date: '2026-12-11', start_time: '17:00', finish_time: '23:00' }];
  const [f] = swapFindings({ requests: [req], shifts, staff, nowMs: NOW });
  assert.equal(f.kind, 'swap.decide');
  assert.match(f.title, /Ben take Ana's/);
  clean(f);
  assert.equal(swapFindings({ requests: [{ ...req, created_at: '2026-12-08T14:30:00Z' }], shifts, staff, nowMs: NOW }).length, 0, 'not an hour yet');
  assert.equal(swapFindings({ requests: [req], shifts: [{ ...shifts[0], shift_date: '2026-12-07' }], staff, nowMs: NOW }).length, 0, 'shift started');
  const body = approveBody({ kind: 'swap.decide', location_id: U, payload: { target_id: U } });
  assert.deepEqual(body, { action: 'swap.decide', ops_location_id: U, target_id: U, decision: 'approved' });
  assert.equal(approveBody({ kind: 'swap.decide', location_id: U, payload: { target_id: 'x' } }), null);
  assert.ok(MANAGER_APPROVE_KINDS.includes('swap.decide'));
  assert.ok(IMPACT_MINUTES['swap.decide'] > 0 && KIND_LABELS['swap.decide'] && RATE_KINDS.includes('swap.decide'));
  assert.match(buttonWords({ is_write: true, kind: 'swap.decide' }).yes, /swap/);
  assert.ok(yesDoes({ is_write: true, kind: 'swap.decide' }));
  assert.match(resultWords({ kind: 'swap.decide', status: 'done' }), /approved/);
});

test('sold out everywhere: 2 of 3 sites by the Multi site menu link, one note at each', () => {
  const sites = [{ id: 'L1', name: 'Sandy' }, { id: 'L2', name: 'Provo' }, { id: 'L3', name: 'Orem' }];
  const items = [
    { id: 'i1', location_id: 'L1', name: 'Pepperoni', master_id: 'M' }, { id: 'i2', location_id: 'L2', name: 'Pepperoni pizza', master_id: 'M' },
    { id: 'i3', location_id: 'L3', name: 'Pepperoni', master_id: 'M' }, { id: 'j1', location_id: 'L1', name: 'Garlic bread' }, { id: 'j3', location_id: 'L3', name: 'Garlic bread' },
  ];
  const out = soldOutFindings({ sites, items, eightySix: [{ location_id: 'L1', item_id: 'i1' }, { location_id: 'L2', item_id: 'i2' }, { location_id: 'L1', item_id: 'j1' }], nowMs: NOW });
  assert.deepEqual(Object.keys(out).sort(), ['L1', 'L2']);
  assert.match(out.L1[0].title, /2 of 3 sites/);
  assert.match(out.L1[0].why, /Provo/);
  assert.equal(out.L1.length, 1, 'garlic bread at one site only is not a supply problem');
  assert.equal(productKey({ name: '  Garlic  Bread ' }), 'n:garlic bread');
  clean(out.L1[0]);
});

test('quiet day: tomorrow weekday well under a usual day, asked in the afternoon only', () => {
  const days = [];
  for (let i = 1; i <= 28; i += 1) {
    const d = new Date(Date.parse('2026-12-08T12:00:00Z') - i * 86400000).toISOString().slice(0, 10);
    const dow = new Date(`${d}T12:00:00Z`).getUTCDay();
    days.push({ business_day: d, net_sales: dow === 3 ? 300 : 1000 });   // Wednesdays are quiet
  }
  const f = quietDayFinding({ days, bookings: [{ booking_date: '2026-12-09', covers: 4, status: 'confirmed' }], nowMs: NOW });
  assert.equal(f.target_key, 'quiet:2026-12-09');
  assert.match(f.title, /Wednesday/);
  assert.match(f.why, /4 covers/);
  clean(f);
  assert.equal(quietDayFinding({ days, nowMs: Date.parse('2026-12-08T08:00:00Z') }), null, 'morning: not yet');
  assert.equal(quietDayFinding({ days: days.map((d) => ({ ...d, net_sales: 1000 })), nowMs: NOW }), null, 'not quiet');
});

test('wiring: the cron fns run the new rules, Open buttons exist, SQL adds the kind', () => {
  const shift = read('../../supabase/functions/ai-shift-manager/index.ts');
  for (const w of ['swapFindings(', 'rotaGapFindings(', 'sendHomeFinding(', "from('wf_swap_requests')", '8 * DAY']) assert.ok(shift.includes(w), w);
  const ops = read('../../supabase/functions/ai-ops-agents/index.ts');
  for (const w of ['soldOutFindings(', 'quietDayFinding(', "rpc('report_day_sums'", "from('eighty_six')"]) assert.ok(ops.includes(w), w);
  for (const k of ['menu', 'marketing', 'rota']) assert.ok(OPEN_SECTIONS[k]?.section, k);
  assert.match(read('../../supabase/functions/ai-actions/index.ts'), /item\.kind === 'swap\.decide'/);
  assert.match(read('../../supabase/migrations/20270116a_OPS_ai_swap_kind.sql'), /'swap\.decide'/);
});

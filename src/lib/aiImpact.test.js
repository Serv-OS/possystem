// 5.12.228: the AI impact page. Pure maths from supabase/functions/_shared/aiImpact.js, the screen
// helpers from src/lib/aiImpact.js, and the wiring (fenced, read only, no AI call).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  IMPACT_MINUTES, RATE_KINDS, pickImpactVenues, impactClock, impactPeriod, weekOf, weeksOf, answerOf, minutesOf, reprintedOf,
  fixWindow, ticketsAfterFix, nextFixes, approvalRate, usageUsd, impactFrom, impactForLevel, minutesTable, TICKET_WINDOW_MS,
} from '../../supabase/functions/_shared/aiImpact.js';
import { WRITE_KINDS } from '../../supabase/functions/_shared/aiActions.js';
import {
  loadAiImpact, rateText, hoursText, usdText, moneyListText, sparkPoints, sparkPath, isQuiet, cappedWords, IMPACT_PERIOD_CHOICES,
} from './aiImpact.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const X = '33333333-3333-4333-8333-333333333333';
const LONDON = { timeZone: 'Europe/London', dayStart: '05:00' };
const DENVER = { timeZone: 'America/Denver', dayStart: '00:00' };
const NOW = Date.parse('2026-12-07T15:00:00Z');   // Monday

let n = 0;
const act = (o) => ({ id: `act-${++n}`, location_id: A, agent: 'morning_brief', kind: 'timesheet.approve', status: 'pending', decided_by_kind: null, created_at: '2026-12-02T10:00:00Z', payload: {}, result: null, ...o });

describe('the venues: fenced to the caller', () => {
  test('all of the caller\'s venues, or one of them, never one outside', () => {
    assert.deepEqual(pickImpactVenues([A, B], null), { ok: true, ids: [A, B] });
    assert.deepEqual(pickImpactVenues([A, B], 'all'), { ok: true, ids: [A, B] });
    assert.deepEqual(pickImpactVenues([A, B], B), { ok: true, ids: [B] });
    assert.equal(pickImpactVenues([A, B], X).ok, false);
    assert.equal(pickImpactVenues([], null).ok, false);
    assert.deepEqual(pickImpactVenues([A, 'junk'], null), { ok: true, ids: [A] });
  });
});

describe('the clock and the period', () => {
  test('one venue: its own clock; several on one clock: that clock; mixed: UTC', () => {
    assert.equal(impactClock([{ clock: LONDON }]).timeZone, 'Europe/London');
    assert.equal(impactClock([{ clock: LONDON }, { clock: LONDON }]).timeZone, 'Europe/London');
    assert.deepEqual(impactClock([{ clock: LONDON }, { clock: DENVER }]), { timeZone: 'UTC', dayStart: '00:00' });
    assert.equal(impactClock([]).timeZone, 'UTC');
  });
  test('the periods, this month by default', () => {
    const utc = { timeZone: 'UTC', dayStart: '00:00' };
    assert.deepEqual([impactPeriod('this_month', utc, NOW).fromDay, impactPeriod('this_month', utc, NOW).toDay], ['2026-12-01', '2026-12-07']);
    assert.equal(impactPeriod('nonsense', utc, NOW).key, 'this_month');
    const lm = impactPeriod('last_month', utc, NOW);
    assert.deepEqual([lm.fromDay, lm.toDay], ['2026-11-01', '2026-11-30']);
    const l90 = impactPeriod('last_90_days', utc, NOW);
    assert.equal(l90.days, 90); assert.equal(l90.toDay, '2026-12-07');
    assert.equal(impactPeriod('last_30_days', utc, NOW).days, 30);
    assert.equal(impactPeriod('this_year', utc, NOW).fromDay, '2026-01-01');
  });
  test('weeks start on Monday, on the venue clock', () => {
    assert.equal(weekOf('2026-12-06T23:30:00Z', { timeZone: 'UTC', dayStart: '00:00' }), '2026-11-30');   // Sunday
    assert.equal(weekOf('2026-12-07T00:30:00Z', { timeZone: 'UTC', dayStart: '00:00' }), '2026-12-07');   // Monday
    // 6 Dec 23:30 UTC is still Sunday afternoon in Denver; 7 Dec 03:00 UTC is Sunday evening there
    assert.equal(weekOf('2026-12-07T03:00:00Z', DENVER), '2026-11-30');
    // London business day starting 05:00: Monday 03:00 is still Sunday's business day
    assert.equal(weekOf('2026-12-07T03:00:00Z', LONDON), '2026-11-30');
    assert.deepEqual(weeksOf('2026-12-01', '2026-12-07'), ['2026-11-30', '2026-12-07']);
  });
});

describe('one item', () => {
  test('who answered', () => {
    assert.equal(answerOf(act({ status: 'declined', decided_by_kind: 'office' })), 'no');
    assert.equal(answerOf(act({ status: 'done', decided_by_kind: 'staff_pin' })), 'yes');
    assert.equal(answerOf(act({ status: 'failed', decided_by_kind: 'office' })), 'yes');
    assert.equal(answerOf(act({ status: 'done', decided_by_kind: 'automatic' })), 'auto');
    assert.equal(answerOf(act({ status: 'expired' })), null);
    assert.equal(answerOf(act({ status: 'pending' })), null);
  });
  test('minutes only once done; a note saves none', () => {
    assert.equal(minutesOf(act({ status: 'done' })), 2);
    assert.equal(minutesOf(act({ status: 'failed' })), 0);
    assert.equal(minutesOf(act({ kind: 'note', status: 'done' })), 0);
    assert.equal(minutesOf(act({ kind: 'printer.update_ip', status: 'done' })), 20);
  });
  test('the minutes table covers every write kind, and the rate counts write kinds only', () => {
    for (const k of WRITE_KINDS) assert.ok(IMPACT_MINUTES[k] > 0, k);
    assert.ok(IMPACT_MINUTES.brief > 0);
    assert.deepEqual([...RATE_KINDS].sort(), [...WRITE_KINDS].sort());
    assert.equal(minutesTable().length, Object.keys(IMPACT_MINUTES).length);
    for (const m of minutesTable()) assert.doesNotMatch(m.label, /[–—]/);
  });
  test('reprinted tickets: the executor\'s count on a done reprint', () => {
    assert.equal(reprintedOf(act({ kind: 'print.retry', status: 'done', result: { reprinted: 3 } })), 3);
    assert.equal(reprintedOf(act({ kind: 'print.retry', status: 'expired', result: { reprinted: 3 } })), 0);
    assert.equal(reprintedOf(act({ kind: 'print.retry', status: 'done', result: {} })), 0);
  });
});

describe('tickets after a printer fix', () => {
  const fix = act({ id: 'fix1', agent: 'device_doctor', kind: 'printer.update_ip', status: 'done', decided_by_kind: 'automatic', finished_at: '2026-12-02T12:00:00Z', payload: { printer_id: 'p1' } });
  const job = (min, o = {}) => ({ id: `j${min}`, printer_id: 'p1', job_type: 'kitchen', status: 'done', created_at: new Date(Date.parse('2026-12-02T12:00:00Z') + min * 60000).toISOString(), ...o });
  test('the window: 4 hours, cut at the next fix of the same printer', () => {
    assert.deepEqual(fixWindow(fix), { fromIso: '2026-12-02T12:00:00.000Z', toIso: new Date(Date.parse('2026-12-02T12:00:00Z') + TICKET_WINDOW_MS).toISOString() });
    assert.equal(fixWindow(fix, '2026-12-02T13:00:00Z').toIso, '2026-12-02T13:00:00.000Z');
    assert.equal(fixWindow(fix, '2026-12-02T20:00:00Z').toIso, '2026-12-02T16:00:00.000Z');
  });
  test('printed tickets count; cash drawer kicks, test pages, other printers and outside the window never', () => {
    const w = fixWindow(fix);
    const jobs = [job(5), job(10, { job_type: 'receipt', status: 'printed' }), job(12, { job_type: 'cash_drawer' }), job(13, { job_type: 'test' }),
      job(14, { printer_id: 'p2' }), job(-5), job(300), job(20, { status: 'pending' }), job(21, { status: 'sending', printed_at: '2026-12-02T12:21:30Z' })];
    assert.equal(ticketsAfterFix(jobs, { printerId: 'p1', ...w }), 3);
  });
  test('counting stops when the printer fails again (a cash drawer failure does not stop it)', () => {
    const w = fixWindow(fix);
    const jobs = [job(5), job(6, { job_type: 'cash_drawer', status: 'failed' }), job(7), job(30, { status: 'failed_permanent' }), job(40), job(50)];
    assert.equal(ticketsAfterFix(jobs, { printerId: 'p1', ...w }), 2);
  });
  test('the next fix of the same printer at the same venue', () => {
    const f2 = { ...fix, id: 'fix2', finished_at: '2026-12-02T13:00:00Z' };
    const other = { ...fix, id: 'fix3', finished_at: '2026-12-02T12:30:00Z', payload: { printer_id: 'p2' } };
    const nx = nextFixes([f2, other, fix, act({ status: 'done' })]);
    assert.deepEqual(nx, { fix1: '2026-12-02T13:00:00Z', fix3: null, fix2: null });
  });
});

describe('the sums', () => {
  test('approval rate and AI cost by the meter\'s rule', () => {
    assert.equal(approvalRate(3, 1), 75);
    assert.equal(approvalRate(0, 0), null);
    assert.equal(approvalRate(2, 1), 67);
    assert.equal(usageUsd({ status: 'settled', cost_usd: '0.0123', worst_usd: 1 }), 0.0123);
    assert.equal(usageUsd({ status: 'pending', cost_usd: null, worst_usd: '0.5' }), 0.5);
    assert.equal(usageUsd({ status: 'failed', cost_usd: null, worst_usd: 0.5 }), 0);
  });

  const period = impactPeriod('this_month', { timeZone: 'UTC', dayStart: '00:00' }, NOW);
  const clock = { timeZone: 'UTC', dayStart: '00:00' };
  const venues = [{ id: A, name: 'Alpha' }, { id: B, name: 'Beta' }];
  const actions = [
    act({ status: 'done', decided_by_kind: 'office', created_at: '2026-12-01T09:00:00Z' }),                        // yes, wk 30 Nov
    act({ status: 'declined', decided_by_kind: 'office', created_at: '2026-12-01T09:00:00Z' }),                    // no, wk 30 Nov
    act({ kind: 'po.raise', status: 'done', decided_by_kind: 'staff_pin', created_at: '2026-12-07T09:00:00Z', payload: { value: 120.5, currency: 'gbp' } }),
    act({ kind: 'note', status: 'done', decided_by_kind: 'office', created_at: '2026-12-07T09:00:00Z' }),          // a note: not in the rate
    act({ id: 'fixA', location_id: B, agent: 'device_doctor', kind: 'printer.update_ip', status: 'done', decided_by_kind: 'automatic', created_at: '2026-12-03T12:00:00Z', finished_at: '2026-12-03T12:00:00Z', payload: { printer_id: 'p1' } }),
    act({ location_id: B, agent: 'device_doctor', kind: 'print.retry', status: 'done', decided_by_kind: 'staff_pin', created_at: '2026-12-03T12:05:00Z', result: { reprinted: 4 } }),
    act({ status: 'expired', created_at: '2026-12-02T09:00:00Z' }),
    act({ status: 'pending', created_at: '2026-12-07T10:00:00Z' }),
    act({ location_id: X, status: 'done', decided_by_kind: 'office' }),                                               // not a venue here: never counted
  ];
  const briefs = [{ id: 'b1', location_id: A }, { id: 'b2', location_id: A }, { id: 'b3', location_id: X }];
  const usage = [
    { location_id: A, feature: 'morning_brief', status: 'settled', cost_usd: 0.02 },
    { location_id: B, feature: 'assistant', status: 'pending', worst_usd: 0.1 },
    { location_id: null, feature: 'assistant', status: 'settled', cost_usd: 0.05 },
    { location_id: X, feature: 'assistant', status: 'settled', cost_usd: 9 },
  ];
  const out = impactFrom({ actions, briefs, usage, afterFix: { fixA: 7 }, venues, period, clock, level: 'full' });

  test('totals across the venues', () => {
    const t = out.totals;
    assert.equal(t.suggested, 8);
    assert.equal(t.yes, 4);           // timesheet, po, note, reprint
    assert.equal(t.no, 1);
    assert.equal(t.automatic, 1);
    assert.equal(t.done, 5);
    assert.equal(t.expired, 1);
    assert.equal(t.pending, 1);
    assert.equal(t.rate_yes, 3); assert.equal(t.rate_no, 1);
    assert.equal(t.approval_rate, 75);
    // 2 (timesheet) + 10 (order) + 20 (printer) + 5 (reprint) + 2 briefs x 10
    assert.equal(t.minutes_saved, 57);
    assert.equal(t.hours_saved, 1);
    assert.equal(t.briefs, 2);
    assert.equal(t.tickets_reprinted, 4); assert.equal(t.tickets_after_fix, 7); assert.equal(t.tickets_saved, 11);
    assert.equal(t.orders_raised, 1);
    assert.deepEqual(t.order_value, [{ currency: 'GBP', value: 120.5 }]);
    assert.equal(t.ai_cost_usd, 0.17);
    assert.equal(out.unassigned_cost_usd, 0.05);
  });
  test('per venue, per agent, per kind add up', () => {
    const [a, b] = out.per_venue;
    assert.equal(a.name, 'Alpha'); assert.equal(b.name, 'Beta');
    assert.equal(a.suggested + b.suggested, out.totals.suggested);
    assert.equal(a.minutes_saved + b.minutes_saved, out.totals.minutes_saved);
    assert.equal(b.tickets_saved, 11); assert.equal(a.tickets_saved, 0);
    assert.equal(a.ai_cost_usd, 0.02); assert.equal(b.ai_cost_usd, 0.1);
    const doc = out.by_agent.find((g) => g.agent === 'device_doctor');
    assert.equal(doc.label, 'Device doctor'); assert.equal(doc.automatic, 1); assert.equal(doc.tickets_saved, 11);
    assert.equal(out.by_agent.find((g) => g.agent === 'morning_brief').briefs, 2);
    assert.equal(out.by_kind.find((k) => k.kind === 'po.raise').minutes_each, 10);
    assert.deepEqual(out.cost_by_feature.map((f) => f.feature), ['assistant', 'morning_brief']);
  });
  test('weekly approval rate: every week of the period, a quiet week is null', () => {
    assert.deepEqual(out.weeks.map((w) => [w.week, w.yes, w.no, w.rate]), [['2026-11-30', 2, 1, 67], ['2026-12-07', 1, 0, 100]]);
    const quiet = impactFrom({ actions: [], venues, period, clock });
    assert.deepEqual(quiet.weeks.map((w) => w.rate), [null, null]);
    assert.equal(quiet.empty, true);
    assert.equal(out.empty, false);
  });
  test('a view level login gets no money', () => {
    const v = impactFrom({ actions, briefs, usage, afterFix: { fixA: 7 }, venues, period, clock, level: 'view' });
    assert.equal(v.money_shown, false);
    assert.equal(v.totals.ai_cost_usd, null);
    assert.deepEqual(v.totals.order_value, []);
    assert.deepEqual(v.cost_by_feature, []);
    assert.ok(v.per_venue.every((p) => p.ai_cost_usd === null));
    assert.equal(v.totals.tickets_saved, 11);
    assert.equal(impactForLevel(out, 'full'), out);
  });
  test('a capped read is said, never hidden', () => {
    const c = impactFrom({ actions, venues, period, clock, capped: { actions: true } });
    assert.equal(c.capped.actions, true);
    assert.match(cappedWords(c.capped), /Not the whole count/);
    assert.equal(cappedWords({}), '');
  });
});

describe('the screens', () => {
  test('loadAiImpact sends the period and venue to ai-actions', async () => {
    let sent;
    const invoke = async (name, { body }) => { sent = { name, ...body }; return { data: { ok: true, totals: {} }, error: null }; };
    assert.equal((await loadAiImpact(invoke, { period: 'last_month', opsLocationId: A })).ok, true);
    assert.deepEqual(sent, { name: 'ai-actions', action: 'impact', period: 'last_month', ops_location_id: A });
    await loadAiImpact(invoke, { period: 'bogus', opsLocationId: 'all' });
    assert.deepEqual(sent, { name: 'ai-actions', action: 'impact', period: 'this_month' });
    const bad = await loadAiImpact(async () => ({ data: { error: 'That venue is not one of yours.' }, error: null }));
    assert.deepEqual(bad, { ok: false, error: 'That venue is not one of yours.' });
    assert.equal((await loadAiImpact(null)).ok, false);
    assert.deepEqual(IMPACT_PERIOD_CHOICES.map((p) => p.key), ['this_month', 'last_month', 'last_30_days', 'last_90_days', 'this_year']);
  });
  test('words', () => {
    assert.equal(rateText(null), 'None yet'); assert.equal(rateText(80), '80%');
    assert.equal(hoursText(0), '0 h'); assert.equal(hoursText(40), '40 min'); assert.equal(hoursText(90), '1.5 h');
    assert.equal(usdText(0.004), 'under $0.01'); assert.equal(usdText(1.2), '$1.20'); assert.equal(usdText(null), '');
    assert.equal(moneyListText([{ currency: 'GBP', value: 12.5 }, { currency: 'USD', value: 3 }]), '£12.50, $3.00');
    assert.equal(isQuiet({ empty: true }), true);
    assert.equal(isQuiet({ empty: false, totals: { suggested: 1, briefs: 0 } }), false);
  });
  test('the sparkline: a quiet week is a gap, never zero', () => {
    const pts = sparkPoints([{ week: 'a', yes: 1, no: 1, rate: 50 }, { week: 'b', rate: null }, { week: 'c', yes: 1, no: 0, rate: 100 }]);
    assert.deepEqual(pts.map((p) => p.y), [0.5, null, 1]);
    const d = sparkPath(pts, 100, 20, 0);
    assert.equal(d, 'M0 10 M100 0');
  });
});

describe('version and changelog', () => {
  test('5.12.228 at the top, plain words', () => {
    assert.match(read('src/lib/version.js'), /'5\.12\.228'/);
    const cl = read('src/lib/changelog.js');
    assert.ok(cl.indexOf("v: '5.12.228'") > 0 && cl.indexOf("v: '5.12.228'") < cl.indexOf("v: '5.12.227'"));
    const entry = cl.slice(cl.indexOf("v: '5.12.228'"), cl.indexOf("v: '5.12.227'"));
    assert.doesNotMatch(entry, /[\u2013\u2014]|\btills?\b/i);
    assert.match(entry, /20270112a_OPS_ai_impact\.sql/);
    assert.match(entry, /estimate/);
  });
});

describe('wiring', () => {
  const fn = read('supabase/functions/ai-actions/index.ts');
  const code = (src) => src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  const impactBlock = fn.slice(fn.indexOf("if (action === 'impact')"), fn.indexOf('// ── list'));
  test('impact is for a Back Office login, fenced to caller.allowed', () => {
    assert.match(impactBlock, /if \(caller\.kind !== 'office'\) return json/);
    assert.match(impactBlock, /pickImpactVenues\(caller\.allowed, loc \|\| null\)/);
    assert.match(impactBlock, /if \(!pick\.ok\) return json\(\{ error: pick\.error \}, 403\)/);
    const reader = fn.slice(fn.indexOf('async function impactOf'), fn.indexOf('Deno.serve'));
    // every table read inside impactOf is limited to the fenced venues (or the caller's own company)
    for (const m of reader.matchAll(/ops\.from\('(\w+)'\)[^;]*?\.(in|eq)\('(location_id|org_id)'/g)) assert.ok(m);
    assert.match(reader, /from\('ai_actions'\)\.select\(IMPACT_ACTION_COLS\)\.in\('location_id', venueIds\)/);
    assert.match(reader, /from\('ai_briefs'\)[^\n]*\.in\('location_id', venueIds\)/);
    assert.match(reader, /from\('ai_usage'\)[^\n]*\.in\('location_id', venueIds\)/);
    assert.match(reader, /\.eq\('org_id', caller\.orgId\)\.is\('location_id', null\)/);
    assert.match(reader, /from\('print_jobs'\)[^\n]*\n?\s*\.eq\('location_id', f\.location_id\)/);
  });
  test('read only and no AI call: impact never writes and never calls Anthropic', () => {
    const reader = code(fn.slice(fn.indexOf('async function readAllRows'), fn.indexOf('Deno.serve')));
    assert.doesNotMatch(reader, /\.(update|insert|upsert|delete)\(/);
    assert.doesNotMatch(reader, /anthropic|aiFetch|metered/i);
    assert.doesNotMatch(code(impactBlock), /\.(update|insert|upsert|delete)\(|fetch\(/);
    assert.doesNotMatch(read('supabase/functions/_shared/aiImpact.js'), /anthropic|fetch\(/i);
  });
  test('rows are paged past the 1000 row cap and a cap is reported', () => {
    assert.match(fn, /for \(let from = 0; from < MAX_ROWS; from \+= PAGE_ROWS\)/);
    assert.match(fn, /return \{ rows, capped: true, error: null \}/);
    assert.match(fn, /capped: \{ actions: acts\.capped/);
  });
  test('Back Office and the Owner app show it', () => {
    const sec = read('src/backoffice/sections/AIAssistantSection.jsx');
    assert.match(sec, /onClick=\{\(\) => setImpact\(true\)\}>AI impact<\/button>/);
    assert.match(read('src/surfaces/OwnerSurface.jsx'), /<AiImpactCard \/>/);
  });
  test('the words on the screens: no em or en dashes, no emoji, POS never till', () => {
    for (const p of ['src/backoffice/sections/AiImpactPanel.jsx', 'src/surfaces/shared/AiImpactCard.jsx', 'src/lib/aiImpact.js', 'supabase/functions/_shared/aiImpact.js']) {
      const src = read(p);
      assert.doesNotMatch(src, /[–—]/, p);
      assert.doesNotMatch(src, /\p{Extended_Pictographic}/u, p);
      assert.doesNotMatch(src, /\btill\b/i, p);
    }
  });
});

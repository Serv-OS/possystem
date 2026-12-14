// 5.12.225: AI action items and the morning brief. The AI suggests, a person says Yes or No, and only
// on Yes does the server carry it out (as that person, through manager-approve). Pure rules from
// supabase/functions/_shared/aiActions.js, the screen helpers from src/lib/aiActions.js, and wiring.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  WRITE_KINDS, ACTION_KINDS, isWriteKind, autonomyOf, parseDecision, mayDecide, stillOpen, flipTo, approveBody, outcomeOf,
  resultWords, cleanWords, dayWords, briefDue, briefExpiry, briefFigures, briefForLevel, plainBrief, candidatesFrom,
  briefPrompt, parseBriefReply, validateProposals, MANAGER_DECIDES_WORDS, MAX_NOTES, BRIEF_MAX_ATTEMPTS,
} from '../../supabase/functions/_shared/aiActions.js';
import { roleFlags } from '../../supabase/functions/_shared/managerAccess.js';
import { FEATURES } from '../../supabase/functions/_shared/aiSpend.js';
import { listAiActions, decideAiAction, splitItems, withItem, statusWords } from './aiActions.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const LOC = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const TS = '33333333-3333-4333-8333-333333333333';
const LV = '44444444-4444-4444-8444-444444444444';
const SUP = '55555555-5555-4555-8555-555555555555';
const SUP2 = '66666666-6666-4666-8666-666666666666';
const IT1 = '77777777-7777-4777-8777-777777777777';
const IT2 = '88888888-8888-4888-8888-888888888888';
const IT3 = '99999999-9999-4999-8999-999999999999';
const LONDON = { timeZone: 'Europe/London', dayStart: '05:00' };
const DENVER = { timeZone: 'America/Denver', dayStart: '00:00' };

const manager = { allowed: [LOC], level: 'full', mayApprove: true };
const supervisor = { allowed: [LOC], level: 'view', mayApprove: false };
const staffWithApprovals = { allowed: [LOC], level: 'none', mayApprove: true };
const staff = { allowed: [LOC], level: 'none', mayApprove: false };
const officeView = { allowed: [LOC, OTHER], level: 'view', mayApprove: false };

describe('the whitelist', () => {
  test('seven kinds write (four through manager-approve, three Device doctor fixes, 5.12.226; clock out 5.12.235), a note only informs', () => {
    assert.deepEqual([...WRITE_KINDS], ['timesheet.approve', 'timeoff.decide', 'po.raise', 'timesheet.clock_out', 'swap.decide', 'printer.update_ip', 'print.retry', 'unifi.fixed_ip']);
    assert.deepEqual([...ACTION_KINDS], ['timesheet.approve', 'timeoff.decide', 'po.raise', 'timesheet.clock_out', 'swap.decide', 'printer.update_ip', 'print.retry', 'unifi.fixed_ip', 'note']);
    assert.equal(isWriteKind('note'), false);
    assert.equal(isWriteKind('stock.waste'), false);
    assert.equal(isWriteKind('po.receive'), false);
  });
  test('autonomy is never more than suggest', () => {
    assert.equal(autonomyOf('off'), 'off');
    assert.equal(autonomyOf('suggest'), 'suggest');
    assert.equal(autonomyOf('act'), 'suggest');
    assert.equal(autonomyOf(undefined), 'suggest');
  });
  test('the migration knows the same kinds, statuses and autonomy', () => {
    const sql = read('supabase/migrations/20270109a_OPS_ai_actions.sql');
    assert.match(sql, /check \(kind in \('timesheet\.approve', 'timeoff\.decide', 'po\.raise', 'note'\)\)/);
    assert.match(sql, /check \(status in \('pending', 'approved', 'declined', 'done', 'failed', 'expired'\)\)/);
    assert.match(sql, /autonomy    text not null default 'suggest' check \(autonomy in \('off', 'suggest'\)\)/);
  });
});

describe('who may answer', () => {
  const write = { location_id: LOC, kind: 'timesheet.approve' };
  const note = { location_id: LOC, kind: 'note' };
  test('a manager (PIN or login) may answer a write', () => {
    assert.deepEqual(mayDecide(manager, write), { ok: true });
    assert.deepEqual(mayDecide(staffWithApprovals, write), { ok: true });
  });
  test('a supervisor or member of staff never answers a write, Yes or No', () => {
    assert.equal(mayDecide(supervisor, write).ok, false);
    assert.equal(mayDecide(supervisor, write).error, MANAGER_DECIDES_WORDS);
    assert.equal(mayDecide(supervisor, write).status, 403);
    assert.equal(mayDecide(staff, write).ok, false);
    assert.equal(mayDecide(officeView, { ...write, kind: 'po.raise' }).ok, false);
  });
  test('a note anyone who can see may clear; staff with no reach may not', () => {
    assert.equal(mayDecide(supervisor, note).ok, true);
    assert.equal(mayDecide(officeView, note).ok, true);
    assert.equal(mayDecide(staff, note).ok, false);
  });
  test('another venue, or a kind outside the list, is refused', () => {
    assert.equal(mayDecide(manager, { ...write, location_id: OTHER }).ok, false);
    assert.equal(mayDecide(manager, { ...write, kind: 'stock.count_approve' }).ok, false);
    assert.equal(mayDecide(null, write).ok, false);
  });
  test('mayApprove is the same people manager-approve lets approve (roleFlags team_approvals)', () => {
    assert.equal(roleFlags('manager').team_approvals, true);
    assert.equal(roleFlags('owner').team_approvals, true);
    assert.equal(roleFlags('supervisor').team_approvals, false);
    assert.equal(roleFlags('staff').team_approvals, false);
    assert.equal(roleFlags('staff', ['manager_approvals']).team_approvals, true);
    const ma = read('supabase/functions/manager-approve/index.ts');
    assert.match(ma, /return role === 'manager' \|\| role === 'owner' \|\| perms\.includes\('manager_approvals'\);/);
    const caller = read('supabase/functions/_shared/aiCaller.ts');
    assert.match(caller, /const mayApprove = flags\.team_approvals === true;/);
    assert.match(caller, /mayApprove: level === 'full'/);   // a Back Office login: owner, admin, manager only
  });
});

describe('deciding', () => {
  const now = Date.parse('2026-12-08T10:00:00Z');
  const item = { status: 'pending', expires_at: '2026-12-09T05:00:00.000Z' };
  test('Yes or No, nothing else', () => {
    assert.equal(parseDecision('yes'), 'yes');
    assert.equal(parseDecision('NO'), 'no');
    assert.equal(parseDecision('approve'), 'yes');
    assert.equal(parseDecision('maybe'), null);
    assert.equal(parseDecision(true), null);
  });
  test('only a pending item that has not expired is open (a double tap finds it answered)', () => {
    assert.deepEqual(stillOpen(item, now), { ok: true });
    assert.equal(stillOpen({ ...item, status: 'approved' }, now).status, 409);
    assert.equal(stillOpen({ ...item, status: 'done' }, now).ok, false);
    const ex = stillOpen({ ...item, expires_at: '2026-12-08T09:59:59Z' }, now);
    assert.equal(ex.ok, false); assert.equal(ex.expire, true);
    assert.equal(stillOpen(null, now).status, 404);
  });
  test('the flip: Yes on a write is approved (then done or failed), Yes on a note done, No declined', () => {
    assert.equal(flipTo('po.raise', 'yes'), 'approved');
    assert.equal(flipTo('note', 'yes'), 'done');
    assert.equal(flipTo('timesheet.approve', 'no'), 'declined');
  });
  test('the function flips in ONE update from pending, before it runs anything', () => {
    const fn = read('supabase/functions/ai-actions/index.ts');
    const flip = fn.indexOf(".eq('id', id).eq('status', 'pending').gt('expires_at', nowIso)");
    const run = fn.indexOf('/functions/v1/manager-approve');
    assert.ok(flip > 0 && run > flip, 'flip before run');
    assert.match(fn, /if \(!flipped\) return json\(\{ error: 'Someone has already answered this one\.' \}, 409\)/);
    assert.match(fn, /\.eq\('id', id\)\.eq\('status', 'approved'\)/);   // the result lands only on the item it flipped
  });
  test('the manager-approve body comes from the stored payload only', () => {
    assert.deepEqual(approveBody({ kind: 'timesheet.approve', location_id: LOC, payload: { target_id: TS } }),
      { action: 'timesheet.approve', ops_location_id: LOC, target_id: TS });
    assert.deepEqual(approveBody({ kind: 'timeoff.decide', location_id: LOC, payload: { target_id: LV, decision: 'denied' } }),
      { action: 'timeoff.decide', ops_location_id: LOC, target_id: LV, decision: 'denied' });
    assert.equal(approveBody({ kind: 'timeoff.decide', location_id: LOC, payload: { target_id: LV } }), null);
    assert.equal(approveBody({ kind: 'timesheet.approve', location_id: LOC, payload: { target_id: 'x' } }), null);
    assert.equal(approveBody({ kind: 'note', location_id: LOC, payload: {} }), null);
    assert.equal(approveBody({ kind: 'stock.waste', location_id: LOC, payload: { target_id: TS } }), null);
    const po = approveBody({ kind: 'po.raise', location_id: LOC, payload: { supplier_id: SUP, supplier_name: 'Brakes', lines: [
      { inventory_item_id: IT1, description: 'Milk', qty_packs: 2.2 }, { inventory_item_id: 'bad', qty_packs: 1 }, { inventory_item_id: IT2, qty_packs: 0 }] } });
    assert.deepEqual(po, { action: 'po.raise', ops_location_id: LOC, supplier_id: SUP, supplier_name: 'Brakes', lines: [{ inventory_item_id: IT1, description: 'Milk', qty_packs: 3 }] });
    assert.equal(approveBody({ kind: 'po.raise', location_id: LOC, payload: { supplier_id: SUP, lines: [] } }), null);
  });
  test('what manager-approve answered becomes done or failed, in its words', () => {
    assert.deepEqual(outcomeOf(true, { ok: true }), { status: 'done', result: { ok: true } });
    assert.deepEqual(outcomeOf(true, { ok: true, po_id: 'p', reference: 'MGR-1', emailed: true, secret: 1 }).result, { ok: true, po_id: 'p', reference: 'MGR-1', emailed: true });
    assert.deepEqual(outcomeOf(false, { error: 'not allowed to approve' }), { status: 'failed', result: { ok: false, error: 'not allowed to approve' } });
    assert.equal(outcomeOf(false, { error: 'x', done: true }).result.partly_done, true);
    assert.equal(outcomeOf(false, null).status, 'failed');
    assert.equal(outcomeOf(true, { ok: false, error: 'no' }).status, 'failed');
  });
  test('the words after', () => {
    assert.equal(resultWords({ status: 'declined' }), 'No: nothing was done.');
    assert.equal(resultWords({ status: 'done', kind: 'note' }), 'Noted.');
    assert.equal(resultWords({ status: 'done', kind: 'timeoff.decide', payload: { decision: 'denied' } }), 'Done: time off declined.');
    assert.equal(resultWords({ status: 'done', kind: 'po.raise', result: { reference: 'MGR-1', needs_approval: true } }), 'Order MGR-1 raised. It waits for approval before it is sent.');
    assert.equal(resultWords({ status: 'failed', result: { error: 'PIN not recognised' } }), 'Not done: PIN not recognised');
  });
});

describe('when the brief is due, on the venue clock', () => {
  const at = (iso) => Date.parse(iso);
  test('London: from 06:00 venue time to before 11:00', () => {
    assert.equal(briefDue({ nowMs: at('2026-12-08T05:59:00Z'), clock: LONDON }).reason, 'too_early');
    const d = briefDue({ nowMs: at('2026-12-08T06:05:00Z'), clock: LONDON });
    assert.deepEqual(d, { due: true, briefDay: '2026-12-08', reportDay: '2026-12-07', reason: 'new' });
    assert.equal(briefDue({ nowMs: at('2026-12-08T11:00:00Z'), clock: LONDON }).reason, 'too_late');
  });
  test('London in summer time: 06:00 BST is 05:00 UTC', () => {
    assert.equal(briefDue({ nowMs: at('2026-07-08T05:05:00Z'), clock: LONDON }).due, true);
    assert.equal(briefDue({ nowMs: at('2026-07-08T04:55:00Z'), clock: LONDON }).due, false);
  });
  test('a US venue: 06:15 in Denver is 13:15 UTC in December, when London is past its window', () => {
    const d = briefDue({ nowMs: at('2026-12-08T13:15:00Z'), clock: DENVER });
    assert.deepEqual(d, { due: true, briefDay: '2026-12-08', reportDay: '2026-12-07', reason: 'new' });
    assert.equal(briefDue({ nowMs: at('2026-12-08T12:30:00Z'), clock: DENVER }).reason, 'too_early');   // 05:30 in Denver
    assert.equal(briefDue({ nowMs: at('2026-12-08T06:15:00Z'), clock: DENVER }).reason, 'too_late');    // 23:15 the night before
    assert.equal(briefDue({ nowMs: at('2026-12-08T13:15:00Z'), clock: LONDON }).reason, 'too_late');
  });
  test('a venue whose business day starts after 06:00 waits for it', () => {
    const late = { timeZone: 'Europe/London', dayStart: '07:00' };
    assert.equal(briefDue({ nowMs: at('2026-12-08T06:30:00Z'), clock: late }).reason, 'day_not_started');
    assert.equal(briefDue({ nowMs: at('2026-12-08T07:00:00Z'), clock: late }).due, true);
  });
  test('once written it is not written again; a failure is tried again, at most three times', () => {
    const nowMs = at('2026-12-08T07:00:00Z');
    const row = (o) => ({ status: 'ok', attempts: 1, updated_at: '2026-12-08T06:00:00Z', ...o });
    assert.equal(briefDue({ nowMs, clock: LONDON, existing: row({}) }).reason, 'written');
    assert.equal(briefDue({ nowMs, clock: LONDON, existing: row({ status: 'writing', updated_at: '2026-12-08T06:50:00Z' }) }).reason, 'writing');
    assert.equal(briefDue({ nowMs, clock: LONDON, existing: row({ status: 'writing', updated_at: '2026-12-08T06:25:00Z' }) }).reason, 'retry_stuck');
    assert.equal(briefDue({ nowMs, clock: LONDON, existing: row({ status: 'failed', updated_at: '2026-12-08T06:55:00Z' }) }).due, false);
    assert.equal(briefDue({ nowMs, clock: LONDON, existing: row({ status: 'failed', updated_at: '2026-12-08T06:45:00Z' }) }).reason, 'retry_failed');
    assert.equal(briefDue({ nowMs, clock: LONDON, existing: row({ status: 'failed', attempts: BRIEF_MAX_ATTEMPTS }) }).reason, 'gave_up');
  });
  test('a manager asking now: any time, but a fresh brief is not written twice', () => {
    const nowMs = at('2026-12-08T15:00:00Z');
    assert.equal(briefDue({ nowMs, clock: LONDON, force: true }).due, true);
    assert.equal(briefDue({ nowMs, clock: LONDON, force: true, existing: { status: 'ok', attempts: 1, updated_at: '2026-12-08T14:50:00Z' } }).due, false);
    assert.equal(briefDue({ nowMs, clock: LONDON, force: true, existing: { status: 'ok', attempts: 1, updated_at: '2026-12-08T07:00:00Z' } }).reason, 'rewrite');
  });
  test('items expire at the end of the business day after the brief', () => {
    assert.equal(briefExpiry('2026-12-08', LONDON), '2026-12-10T05:00:00.000Z');
    assert.equal(briefExpiry('2026-12-08', DENVER), '2026-12-10T07:00:00.000Z');
  });
});

describe('the candidates come from real data, never from the model', () => {
  const inMs = Date.parse('2026-12-07T17:00:00Z');
  const snap = {
    team: {
      pendingTimesheets: [
        { id: TS, name: 'Sam Jones', inMs, outMs: inMs + 8.5 * 3600000, breakMins: 30 },
        { id: 'not-a-uuid', name: 'X', inMs, outMs: inMs + 3600000 },
      ],
      pendingTimeOff: [{ id: LV, name: 'Ali', type: 'holiday', startDate: '2026-12-20', endDate: '2026-12-22', days: 3 }],
    },
    kitchen: {
      items: [
        { itemId: IT1, name: 'Milk', onHand: 2, par: 10, supplierId: SUP, supplier: 'Dairy Co', pack: { perPackBase: 4, packPrice: 3.5, description: '4 x 1 l' } },
        { itemId: IT2, name: 'Butter', onHand: 5, par: 4, supplierId: SUP, supplier: 'Dairy Co', pack: { perPackBase: 1, packPrice: 2 } },   // not below par
        { itemId: IT3, name: 'Flour', onHand: 0, par: 3, supplierId: SUP, supplier: 'Dairy Co', pack: null },                              // no pack
        { itemId: IT3, name: 'Beef', onHand: 0, par: 3, supplierId: SUP2, supplier: 'Butcher', pack: { perPackBase: 1, packPrice: 10 } },   // already on order
      ],
      deliveries: [{ supplierId: SUP2 }],
    },
  };
  test('a timesheet on the venue clock (UK 24 hour), hours less the break', () => {
    const { list } = candidatesFrom(snap, { timeZone: 'Europe/London', currency: 'GBP' });
    const t = list.find((c) => c.kind === 'timesheet.approve');
    assert.equal(t.ref, 'T1');
    assert.equal(t.title, "Approve Sam Jones's timesheet: Mon 7 Dec, 17:00 to 01:30 (8 h)");
    assert.deepEqual(t.payload, { target_id: TS, staff_name: 'Sam Jones', day: '2026-12-07', hours: 8 });
    assert.equal(list.filter((c) => c.kind === 'timesheet.approve').length, 1);   // a bad id is never a candidate
  });
  test('a US venue reads 12 hour times on its own clock', () => {
    const { list } = candidatesFrom(snap, { timeZone: 'America/Denver', currency: 'USD' });
    assert.equal(list[0].title, "Approve Sam Jones's timesheet: Mon 7 Dec, 10:00 AM to 6:30 PM (8 h)");
    assert.match(list.find((c) => c.kind === 'po.raise').title, /about \$7\.00 before tax/);
  });
  test('time off and one order per supplier, in whole packs; no pack or already on order is left out', () => {
    const { list, byRef } = candidatesFrom(snap, { timeZone: 'Europe/London', currency: 'GBP' });
    assert.equal(byRef.L1.title, 'Ali: holiday, Sun 20 Dec to Tue 22 Dec');
    const po = list.filter((c) => c.kind === 'po.raise');
    assert.equal(po.length, 1);
    assert.equal(po[0].target_key, SUP);
    assert.deepEqual(po[0].payload.lines, [{ inventory_item_id: IT1, description: 'Milk', qty_packs: 2 }]);
    assert.deepEqual(po[0].payload.display, ['2 x Milk (4 x 1 l)']);
    assert.equal(po[0].title, 'Order from Dairy Co: 1 item below par, about £7.00 before tax');
  });
  test('no snapshot, no candidates', () => {
    assert.deepEqual(candidatesFrom(null).list, []);
  });
});

describe('every proposal is checked', () => {
  const { byRef } = candidatesFrom({
    team: {
      pendingTimesheets: [{ id: TS, name: 'Sam', inMs: 0, outMs: 3600000 * 8 }],
      pendingTimeOff: [{ id: LV, name: 'Ali', type: 'holiday', startDate: '2026-12-20', endDate: '2026-12-20' }],
    },
    kitchen: { items: [{ itemId: IT1, name: 'Milk', onHand: 0, par: 4, supplierId: SUP, supplier: 'Dairy Co', pack: { perPackBase: 4, packPrice: 3 } }] },
  });
  test('only refs that are candidates, each once; the title and payload are the server\'s', () => {
    const out = validateProposals([
      { ref: 'T1', why: 'Normal shift — looks right', title: 'Pay Sam a bonus', payload: { target_id: OTHER } },
      { ref: 'T1', why: 'again' },
      { ref: 'T9', why: 'made up' },
      { ref: 's1', why: 'Milk is low' },
      { ref: 'L1', decision: 'maybe', why: 'x' },
      { ref: 'S1', kind: 'timesheet.approve', why: 'wrong kind' },
      { kind: 'stock.waste', title: 'Bin it' },
      'nonsense',
    ], byRef);
    assert.equal(out.length, 2);
    assert.equal(out[0].kind, 'timesheet.approve');
    assert.equal(out[0].payload.target_id, TS);
    assert.match(out[0].title, /^Approve Sam's timesheet/);
    assert.equal(out[0].why, 'Normal shift, looks right');   // no dashes reach the screen
    assert.equal(out[1].kind, 'po.raise');
    assert.equal(out[1].target_key, SUP);
  });
  test('time off needs approved or denied, and says which in the title', () => {
    const [a] = validateProposals([{ ref: 'L1', decision: 'denied', why: 'Short staffed that week' }], byRef);
    assert.equal(a.payload.decision, 'denied');
    assert.match(a.title, /^Decline time off: Ali/);
  });
  test(`notes: a title is needed, at most ${MAX_NOTES}`, () => {
    const notes = Array.from({ length: 5 }, (_, i) => ({ kind: 'note', title: `Look at ${i}`, why: 'x' }));
    const out = validateProposals([...notes, { kind: 'note', why: 'no title' }], byRef);
    assert.equal(out.length, MAX_NOTES);
    assert.ok(out.every((o) => o.kind === 'note' && o.target_key === null && Object.keys(o.payload).length === 0));
  });
  test('the reply reader tolerates words around the JSON and marks labour bullets', () => {
    const r = parseBriefReply('Here you go:\n{"bullets":["Net sales £1,200, up 8% on last Monday.",{"text":"Labour was 31% — high","labour":false}],"actions":[{"ref":"T1","why":"ok"}]}\nThanks');
    assert.equal(r.bullets.length, 2);
    assert.equal(r.bullets[0].labour, false);
    assert.equal(r.bullets[1].labour, true);
    assert.equal(r.bullets[1].text, 'Labour was 31%, high');
    assert.equal(r.actions.length, 1);
    assert.equal(parseBriefReply('no json'), null);
    assert.equal(parseBriefReply('{bad json}'), null);
  });
  test('the prompt: UK English, no dashes, never "till", suggest only, candidates by ref', () => {
    const { system, user } = briefPrompt({ venueName: 'Kitchen', figures: { net_sales: 10 }, candidates: [byRef.T1] });
    assert.match(system, /UK English/);
    assert.match(system, /Never use em dashes or en dashes/);
    assert.match(system, /say "POS"/);
    assert.match(system, /You may only SUGGEST actions/);
    assert.doesNotMatch(system, /[–—]/);
    const u = JSON.parse(user);
    assert.equal(u.candidates[0].ref, 'T1');
    assert.equal(u.candidates[0].target_id, undefined);   // the model never sees an id
  });
});

describe('the brief as each person may read it', () => {
  const figures = briefFigures({
    now: { net_sales: 1200, labour: 360, labour_pct: 30, refunds: 12, refund_count: 1 }, before: { net_sales: 1000, labour_pct: 28 },
    checks: [{ total: 50, covers: 2, items: [{ name: 'Latte', qty: 3 }, { name: 'Toast' }] }, { total: 30, covers: 1, items: [{ name: 'Latte', qty: 1 }] }],
    voids: 2, currency: 'GBP', reportDay: '2026-12-07', compareDay: '2026-11-30',
  });
  test('the figures', () => {
    assert.equal(figures.net_sales_change_pct, 20);
    assert.equal(figures.covers, 3);
    assert.equal(figures.average_check, 40);
    assert.equal(figures.voids, 2);
    assert.deepEqual(figures.top_items[0], { name: 'Latte', qty: 4 });
  });
  test('a supervisor never sees labour or profit, in a bullet or a figure', () => {
    const body = { bullets: [{ text: 'Sales up 20%', labour: false }, { text: 'Labour 30%', labour: true }, { text: 'Wages ran high', labour: false }], figures };
    const view = briefForLevel(body, 'view');
    assert.deepEqual(view.bullets.map((b) => b.text), ['Sales up 20%']);
    assert.equal(view.figures.labour_pct, undefined);
    assert.equal(view.figures.labour_cost, undefined);
    assert.equal(view.figures.net_sales, 1200);
    assert.equal(briefForLevel(body, 'full'), body);
  });
  test('no sales: a plain brief', () => {
    const b = plainBrief({ ...figures, report_day: '2026-12-07' }, 'Kitchen');
    assert.equal(b.bullets[0].text, 'No sales were recorded at Kitchen on Mon 7 Dec.');
  });
  test('words', () => {
    assert.equal(cleanWords('a — b – c'), 'a, b, c');
    assert.equal(cleanWords('**bold** text'), 'bold text');
    assert.equal(cleanWords('x'.repeat(300), 20).length, 20);
    assert.equal(dayWords('2026-12-08'), 'Tue 8 Dec');
  });
});

describe('the screen helpers', () => {
  test('the list is timed; a Yes or No never is', async () => {
    const hang = () => new Promise(() => {});
    const r = await listAiActions(hang, {}, 20);
    assert.deepEqual(r, { ok: false, error: 'Could not reach ServOS. Try again.' });
    const src = read('src/lib/aiActions.js');
    const decide = src.slice(src.indexOf('export async function decideAiAction'), src.indexOf('export function splitItems'));
    assert.doesNotMatch(decide, /withTimeout/);
  });
  test('they send what the server needs, and the server\'s own words come back', async () => {
    let sent;
    const ok = await listAiActions(async (name, o) => { sent = { name, ...o.body }; return { data: { ok: true, items: [{ id: 'a' }], briefs: [], may_approve: true } }; }, { opsLocationId: LOC, pin: '1234' });
    assert.deepEqual(sent, { name: 'ai-actions', action: 'list', ops_location_id: LOC, pin: '1234' });
    assert.equal(ok.mayApprove, true);
    const no = await decideAiAction(async () => ({ data: { error: 'A manager decides this one.' } }), { id: 'a', decision: 'yes' });
    assert.deepEqual(no, { ok: false, error: 'A manager decides this one.' });
    assert.equal((await decideAiAction(async () => ({}), { id: 'a', decision: 'perhaps' })).ok, false);
  });
  test('split, replace, words', () => {
    const items = [{ id: '1', status: 'pending' }, { id: '2', status: 'done', decided_at: '2026-12-08T07:00:00Z' }, { id: '3', status: 'declined', decided_at: '2026-12-08T08:00:00Z' }];
    const s = splitItems(items);
    assert.deepEqual(s.waiting.map((i) => i.id), ['1']);
    assert.deepEqual(s.answered.map((i) => i.id), ['3', '2']);
    assert.equal(withItem(items, { id: '1', status: 'done' })[0].status, 'done');
    assert.equal(statusWords('declined'), 'Said no');
  });
});

describe('wiring', () => {
  const actions = read('supabase/functions/ai-actions/index.ts');
  const brief = read('supabase/functions/ai-morning-brief/index.ts');
  const code = (src) => src.split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
  test('every Anthropic call in the brief goes through the AI spend meter as morning_brief', () => {
    assert.ok(FEATURES.morning_brief && FEATURES.morning_brief.maxTokens >= 1500);
    assert.match(brief, /aiFetch\(ops, \{ feature: 'morning_brief'/);
    assert.match(brief, /metered\('https:\/\/api\.anthropic\.com\/v1\/messages'/);
    assert.doesNotMatch(actions, /anthropic/i);
  });
  test('the AI never writes: neither function writes to a workforce, stock or order table', () => {
    for (const src of [code(actions), code(brief)]) {
      assert.doesNotMatch(src, /from\('(wf_timesheets|wf_time_off|purchase_orders|po_lines|inventory_items)'\)\.(update|insert|upsert|delete)/);
    }
    assert.doesNotMatch(code(brief), /manager-approve/);
  });
  test('a Yes runs through manager-approve as the person: their own sign in and their own PIN', () => {
    assert.match(actions, /fetch\(`\$\{SUPABASE_URL\}\/functions\/v1\/manager-approve`/);
    assert.match(actions, /Authorization: req\.headers\.get\('Authorization'\) \?\? ''/);
    assert.match(actions, /\.\.\.\(caller\.kind === 'device' \? \{ pin \} : \{\}\)/);
    assert.doesNotMatch(actions, /Bearer \$\{SERVICE_ROLE\}/);
    assert.match(actions, /const allowed = mayDecide\(caller, item\);\n\s+if \(!allowed\.ok\) return json/);
  });
  test('the caller rule is shared (one copy), second step first, the PIN read on the server', () => {
    for (const src of [actions, brief, read('supabase/functions/ai-assistant/index.ts')]) {
      assert.match(src, /aiCallerTools\(\{ ops, platform, serviceRole: SERVICE_ROLE \}\)/);
      assert.match(src, /const secondStepBlock = await secondStepRefusal\(req\); if \(secondStepBlock\) return secondStepBlock;/);
      assert.doesNotMatch(src, /body\??\.(staff_id|staffId|operator|role|permissions)/);
    }
    assert.match(actions, /whoIsAsking\(req, loc, pin, \{ what: 'action items', levelNeeded: false \}\)/);
  });
  test('the cron is fenced by its own vault key; a manual run needs a manager', () => {
    assert.match(brief, /ops\.rpc\('ai_brief_cron_ok', \{ p_key: key \}\)/);
    assert.match(brief, /if \(!who\.caller\.mayApprove \|\| who\.caller\.level !== 'full'\)/);
    assert.match(brief, /validateProposals\(parsed\.actions, byRef\)/);
    const sql = read('supabase/migrations/20270109a_OPS_ai_actions.sql');
    assert.match(sql, /cron\.schedule\('ai-morning-brief', '\*\/15 \* \* \* \*', 'select public\.ai_morning_brief_send\(\);'\)/);
    assert.match(sql, /'x-cron-key', k/);
    assert.match(sql, /functions\/v1\/ai-morning-brief/);
  });
  test('the tables are closed to browsers, and the audit log is never deleted', () => {
    const sql = read('supabase/migrations/20270109a_OPS_ai_actions.sql');
    for (const t of ['ai_actions', 'ai_briefs', 'ai_agent_settings']) {
      assert.match(sql, new RegExp(`alter table public\\.${t} enable row level security`));
      assert.match(sql, new RegExp(`revoke all on public\\.${t} from anon, authenticated`));
    }
    assert.doesNotMatch(sql, /create policy/i);
    assert.match(sql, /revoke delete, truncate on public\.ai_actions from service_role/);
    assert.match(sql, /create trigger ai_actions_no_delete before delete on public\.ai_actions/);
    assert.match(sql, /unique \(location_id, brief_day\)/);
    assert.match(sql, /create unique index if not exists ai_actions_one_pending/);
    assert.doesNotMatch(code(actions), /\.delete\(\)/);
    assert.doesNotMatch(code(brief), /\.delete\(\)/);
  });
  test('the screens: Manager app Home with the signed in PIN, the Owner app across venues, Back Office with history', () => {
    const home = read('src/surfaces/manager/ManagerHome.jsx');
    assert.match(home, /<AiActionItems opsLocationId=\{ctx\.loc\} pin=\{operator\?\.pin\} \/>/);
    assert.ok(home.indexOf('<AiActionItems') < home.indexOf('ctx.openAskAi && ('), 'above Ask AI');
    const owner = read('src/surfaces/OwnerSurface.jsx');
    assert.match(owner, /<OwnerTodo showVenue=\{multi\} hidden=\{!!open\} \/>/);
    assert.match(read('src/surfaces/owner/OwnerTodo.jsx'), /<AiActionItems source=\{s\} showVenue=\{showVenue\} briefLast hideHead \/>/);
    const bo = read('src/backoffice/sections/AIAssistantSection.jsx');
    assert.match(bo, /<AiActionItems variant="office" showVenue history \/>/);
    for (const p of ['src/surfaces/shared/AiActionItems.jsx', 'src/backoffice/sections/AIAssistantSection.jsx', 'src/lib/aiActions.js']) {
      const src = read(p);
      assert.doesNotMatch(src, /\p{Extended_Pictographic}/u, p);
      assert.doesNotMatch(src, /[–—]/, p);
      assert.doesNotMatch(src, /\btills?\b/i, p);
    }
    assert.match(read('src/surfaces/shared/AiActionItems.jsx'), /<Icon name=/);
  });
  test('version and changelog: no dashes, never "till"', () => {
    // 14 Dec 2026: 5.12.300 and later count too (the pin stopped at 5.12.299).
    assert.match(read('src/lib/version.js'), /'5\.12\.22[5-9]'|'5\.12\.2[3-9]\d'|'5\.12\.[3-9]\d\d'/);
    const cl = read('src/lib/changelog.js');
    const entry = cl.slice(cl.indexOf("v: '5.12.225'"), cl.indexOf("v: '5.12.224'"));
    assert.ok(entry.length > 200);
    assert.doesNotMatch(entry, /[–—]|\btill\b/i);
  });
});

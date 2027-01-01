// src/lib/openShiftApplicants.test.js
//
// 5.12.177 (Mozz feedback, 30 Nov 2026): several people ask for one open shift, a manager picks.
// The rules (supabase/functions/_shared/openShiftApplicants.js), the SQL text of 20261227a and its
// ROLLBACK (the local Postgres proof is supabase/tests/wf_open_shift_applicants/run.mjs), and the
// wiring in the staff app, Back Office, the Manager app and the two edge functions.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { placeWords, applicantsByShift, applicantRate, applicantCost, plannedHours, cheapestApplicant, askedWords } from '../../supabase/functions/_shared/openShiftApplicants.js';
import { textNotPicked, problemText, PROBLEM_WORDS, swapMode } from '../../supabase/functions/_shared/openShiftRules.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const MIG = read('supabase/migrations/20261227a_OPS_wf_open_shift_applicants.sql');
const RB = read('supabase/migrations/20261227a_OPS_wf_open_shift_applicants_ROLLBACK.sql');
// src/staff/labour.js imports './seed' with no extension (Vite only), so its two rate functions are
// lifted from its text, unchanged, and run here.
const LABOUR = read('src/staff/labour.js');
const lift = (name) => { const a = LABOUR.indexOf(`export function ${name}(`); const b = LABOUR.indexOf('\n}\n', a) + 3; return LABOUR.slice(a, b).replace('export ', ''); };
const resolveRateOn = new Function(`const CONTRACTED_WEEK = 40;\n${lift('resolveRate')}\n${lift('resolveRateOn')}\nreturn resolveRateOn;`)();

// ── the rules ───────────────────────────────────────────────────────────────
test('placeWords: 1st, 2nd, 3rd, 4th, and the teens', () => {
  assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 101, 111].map(placeWords), ['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '22nd', '101st', '111th']);
  assert.equal(placeWords(0), '1st');
});

test('applicantsByShift: only waiting asks, grouped by shift, in the order asked', () => {
  const g = applicantsByShift([
    { id: 'c', shiftId: 'S1', kind: 'claim', status: 'pending', toStaffId: 'tia', claimedAt: '2026-11-30T10:05:00Z' },
    { id: 'a', shiftId: 'S1', kind: 'claim', status: 'pending', toStaffId: 'sam', claimedAt: '2026-11-30T09:00:00Z' },
    { id: 'b', shiftId: 'S1', kind: 'claim', status: 'pending', toStaffId: 'ria', claimedAt: '2026-11-30T09:30:00Z' },
    { id: 'x', shiftId: 'S1', kind: 'claim', status: 'cancelled', toStaffId: 'ned', claimedAt: '2026-11-30T08:00:00Z' },
    { id: 'd', shiftId: 'S2', kind: 'drop', status: 'pending', toStaffId: 'pip' },
    { id: 'e', shiftId: 'S3', kind: 'claim', status: 'pending', toStaffId: 'pip', createdAt: '2026-11-30T07:00:00Z' },
  ]);
  assert.deepEqual(Object.keys(g).sort(), ['S1', 'S3']);
  assert.deepEqual(g.S1.map((r) => [r.toStaffId, r.place]), [['sam', 1], ['ria', 2], ['tia', 3]]);
  assert.equal(g.S3[0].place, 1, 'no claimedAt: the time it was made');
});

test('applicantRate is the Back Office rule (labour.js resolveRateOn) in every case', () => {
  const role = { key: 'server', rate: 12, salary: null, contractedWeek: 40 };
  const salaried = { key: 'gm', rate: null, salary: 52000, contractedWeek: 50 };
  const changes = [
    { status: 'scheduled', effectiveFrom: '2026-12-01', targetKind: 'role', roleKey: 'server', newRate: 12.5 },
    { status: 'scheduled', effectiveFrom: '2026-12-10', targetKind: 'staff', staffId: 'tia', newRate: 14 },
    { status: 'applied', effectiveFrom: '2026-11-01', targetKind: 'staff', staffId: 'sam', newRate: 99 },
    { status: 'scheduled', effectiveFrom: '2026-12-05', targetKind: 'role', roleKey: 'gm', newRate: null, newSalaryAnnual: 62400 },
  ];
  const people = [
    { id: 'sam', rateOverride: 15 }, { id: 'ria', rateOverride: null }, { id: 'tia', rateOverride: 13 },
    { id: 'pip' }, { id: 'ned', rateOverride: null, contractedWeek: 30 },
  ];
  for (const st of [...people, null]) {
    for (const r of [role, salaried, null]) {
      for (const day of ['2026-11-30', '2026-12-02', '2026-12-12', null]) {
        for (const ch of [changes, [], undefined]) {
          const want = resolveRateOn(st, r, day, ch);
          const got = applicantRate(st, r, day, ch);
          assert.equal(Math.round(got.rate * 10000), Math.round(want.rate * 10000), `${st?.id} ${r?.key} ${day} ${ch ? ch.length : 'none'}`);
          assert.equal(got.source, want.source);
        }
      }
    }
  }
});

test('applicantCost: paid hours times the rate, to the cent; a premium is added when the venue has one', () => {
  const sh = { date: '2026-12-02', start: '10:00', finish: '16:30', breakMins: 30 };
  assert.equal(plannedHours(sh), 6);
  assert.equal(applicantCost(sh, 13), 78);
  assert.equal(applicantCost(sh, 12.345), 74.07);
  assert.equal(plannedHours({ date: '2026-12-02', start: '22:00', finish: '02:00', breakMins: 0 }), 4, 'over midnight');
  assert.equal(applicantCost(sh, 13, { premiums: null }), 78, 'no premiums: nothing added');
  assert.equal(applicantCost(sh, 0), 0);
});

test('cheapestApplicant: the one clear lowest cost, never a tie or a lone ask', () => {
  assert.equal(cheapestApplicant([{ id: 'a', cost: 90 }, { id: 'b', cost: 72 }, { id: 'c', cost: 78 }]), 'b');
  assert.equal(cheapestApplicant([{ id: 'a', cost: 72 }, { id: 'b', cost: 72 }]), null);
  assert.equal(cheapestApplicant([{ id: 'a', cost: 72 }]), null);
  assert.equal(cheapestApplicant([{ id: 'a', cost: null }, { id: 'b', cost: 72 }]), null, 'an unpriced person is not compared');
});

test('askedWords: the venue clock, UK and US', () => {
  assert.equal(askedWords('2026-11-30T14:05:00Z', 'Europe/London', 'UK'), 'Mon 30 Nov, 14:05');
  assert.match(askedWords('2026-11-30T21:05:00Z', 'America/Denver', 'US'), /Mon, Nov 30, 2:05\s?PM/);
  assert.equal(askedWords(null, 'Europe/London'), '');
});

test('the words: a not picked text, and asking twice', () => {
  const t = textNotPicked('Mozzarella Bar', { date: '2026-12-02', start: '10:00', finish: '16:00' }, 'US');
  assert.equal(t, 'Mozzarella Bar: the shift Wed Dec 2, 10:00 AM to 4:00 PM has gone to someone else this time. Thank you for asking. Nothing has changed on your schedule.');
  assert.ok(!/[–—!]/.test(t), 'no dashes, no exclamation mark');
  assert.equal(problemText('already_asked'), PROBLEM_WORDS.already_asked);
  assert.match(problemText('already_asked'), /already asked/);
  assert.match(problemText('already_asked', 'manager'), /They have already asked/);
  assert.equal(swapMode({ shiftSwaps: { approval: 'instant' } }), 'instant', 'the venue setting stays');
});

// ── the SQL ─────────────────────────────────────────────────────────────────
test('20261227a is used by this change alone (its file and its ROLLBACK)', () => {
  const files = readdirSync(new URL('../../supabase/migrations/', import.meta.url)).filter((f) => f.startsWith('20261227a_'));
  assert.deepEqual(files.sort(), ['20261227a_OPS_wf_open_shift_applicants.sql', '20261227a_OPS_wf_open_shift_applicants_ROLLBACK.sql']);
});

test('both files: ASCII, no exclamation mark, Ops only, one transaction, a 3 s lock wait, a check row', () => {
  for (const [name, s] of [['migration', MIG], ['rollback', RB]]) {
    assert.ok([...s].every((c) => c.charCodeAt(0) < 128), `${name} is ASCII`);
    assert.ok(!s.includes('!'), `${name} has no exclamation mark`);
    assert.match(s, /to_regclass\('public\.billing_state'\) is not null/, `${name} refuses the Platform database`);
    assert.match(s, /^begin;$/m); assert.match(s, /^commit;$/m);
    assert.match(s, /set local lock_timeout = '3s';/);
    assert.match(s, /-- VISIBLE CHECK/);
  }
  assert.match(MIG, /has run already\. Nothing was changed\./);
  assert.ok(MIG.indexOf('do $guard$') < MIG.indexOf('drop index'), 'the guard runs before any change');
  assert.match(RB, /more than one person waiting/);
  assert.ok(RB.indexOf('do $guard$') < RB.indexOf('drop index'), 'the rollback guard runs first');
});

test('the indexes: one live drop or offer per shift, one waiting ask per person per shift', () => {
  assert.match(MIG, /drop index if exists public\.wf_swap_requests_one_live;/);
  assert.match(MIG, /create unique index wf_swap_requests_one_live_swap on public\.wf_swap_requests \(shift_id\)\s+where status in \('open', 'pending'\) and shift_id is not null and kind <> 'claim';/);
  assert.match(MIG, /create unique index wf_swap_requests_one_ask on public\.wf_swap_requests \(shift_id, to_staff_id\)\s+where status = 'pending' and shift_id is not null and kind = 'claim';/);
  assert.match(RB, /create unique index wf_swap_requests_one_live on public\.wf_swap_requests \(shift_id\)\s+where status in \('open', 'pending'\) and shift_id is not null;/);
});

test('the judge: a list only for an open shift where a manager approves; the old text for every other case', () => {
  const claim = MIG.slice(MIG.indexOf('create or replace function public.wf_shift_claim'), MIG.indexOf('create or replace function public.wf_swap_decide'));
  assert.match(claim, /if coalesce\(v_mode, 'manager'\) = 'manager' and sh\.staff_id is null then/);
  assert.match(claim, /'already_asked'/);
  assert.match(claim, /_wf_claim_problem\(sh\.id, p_staff_id, null, false\)/, 'another ask never blocks this one');
  assert.match(claim, /'place', v_place/);
  // The old body follows, word for word.
  const OLD = read('supabase/migrations/20261031a_OPS_wf_open_shifts.sql');
  const oldTail = OLD.slice(OLD.indexOf('  select * into rq from public.wf_swap_requests\n   where shift_id = sh.id'), OLD.indexOf('-- "I can\'t do this shift"')).trim();
  assert.ok(claim.includes(oldTail.slice(0, oldTail.lastIndexOf('$f$;')).trim()), 'the instant and dropped shift paths are unchanged');

  const decide = MIG.slice(MIG.indexOf('create or replace function public.wf_swap_decide'));
  assert.match(decide, /decided_how = 'picked_other'/);
  assert.match(decide, /where shift_id = sh\.id and kind = 'claim' and status = 'pending' and id <> rq\.id/);
  assert.match(decide, /'others', v_others/);
  assert.match(decide, /if rq\.kind = 'claim' and sh\.staff_id is not null then\s+return jsonb_build_object\('ok', false, 'code', 'not_offered'\);/);
  assert.ok(decide.indexOf("decided_how = 'picked_other'") > decide.indexOf('perform public._wf_assign'), 'the others are declined only once the pick is on the shift');
  for (const s of [MIG, RB]) {
    assert.match(s, /revoke all on function %s from public, anon, authenticated|create or replace function/);
  }
  assert.match(MIG, /grant execute on function %s to service_role/);
});

test('the rollback puts back 20261031a word for word', () => {
  const OLD = read('supabase/migrations/20261031a_OPS_wf_open_shifts.sql');
  for (const fn of ['wf_shift_claim', 'wf_swap_decide']) {
    const a = OLD.indexOf(`create function public.${fn}(`);
    const body = OLD.slice(a, OLD.indexOf('$f$;', a) + 4).replace('create function', 'create or replace function');
    assert.ok(RB.includes(body), `${fn} is the 20261031a text`);
  }
});

// ── the wiring ──────────────────────────────────────────────────────────────
test('manager-approve: picking tells everyone not picked; shift.removed closes every live request on the shift', () => {
  const s = read('supabase/functions/manager-approve/index.ts');
  assert.match(s, /textNotPicked/);
  assert.match(s, /Array\.isArray\(r\.others\)/);
  // 5.12.357: each person not picked is told on their own request (one call each).
  assert.match(s, /for \(const o of others\) \{[\s\S]*?notifyStaff\(venue, \[p\], textNotPicked\(/);
  assert.match(s, /not_picked: others/, 'the audit names them');
  const removed = s.slice(s.indexOf("if (action === 'shift.removed')"), s.indexOf('// ── po.raise'));
  assert.match(removed, /\.in\('status', \['open', 'pending'\]\)/);
  assert.match(removed, /\.eq\('shift_id', String\(target_id\)\)/);
  assert.match(removed, /await q\.limit\(200\)/, 'every applicant on the shift, not just one');
  assert.match(removed, /for \(const r of reqs/);
});

test('staff-portal: another ask never blocks mine where a manager approves; my ask shows with Withdraw', () => {
  const s = read('supabase/functions/staff-portal/openShifts.ts');
  assert.match(s, /if \(mode === 'manager'\) continue;/);
  assert.match(s, /myAsk\[r\.shiftId\] = r/);
  assert.match(s, /requestId: myOwn\.id, asked: true/);
  assert.match(s, /place: Number\(r\.place\)/);
  const ui = read('src/staff/StaffShiftSwaps.jsx');
  assert.match(ui, /'Ask for this shift'/);
  assert.match(ui, /You asked\. Waiting for the manager\./);
  assert.match(ui, /action: 'swap_cancel', request_id: o\.requestId/);
  assert.match(ui, /'Someone else got it'/);
});

test('Back Office and the Manager app: applicants in order, with rate, cost and Pick', () => {
  const card = read('src/backoffice/sections/workforce/WfOpenShifts.jsx');
  for (const w of ['Order', 'Asked', 'Pay rate', 'Shift cost', "'Pick'", 'placeWords(a.place)', 'lowest cost']) assert.ok(card.includes(w), w);
  const rota = read('src/backoffice/sections/workforce/WfRota.jsx');
  assert.match(rota, /const priceOf = \(staffId, sh\) =>/);
  assert.match(rota, /resolveRateOn\(s, role, sh\.date, rateChanges\)/);
  assert.equal((rota.match(/priceOf=\{priceOf\}/g) || []).length, 2, 'both rota views');
  const snap = read('supabase/functions/manager-snapshot/index.ts');
  assert.match(snap, /applicantRate\(person, role, sh\.date, changes\)/);
  assert.match(snap, /shiftId: r\.shift_id, toStaffId: r\.to_staff_id/);
  const app = read('src/surfaces/manager/ManagerTeam.jsx');
  assert.match(app, /askGroups\.map/);
  assert.match(app, /pickSw\(g, w\.id\)/);
  assert.match(app, /placeWords\(w\.place\)/);
});

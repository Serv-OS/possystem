// 5.12.311 (release 2 of the UK and US words): what the team reads about work. Every UK line is pinned
// letter for letter; a US venue reads Schedule, Time off, Tip pool, New hire and Labor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { problemText, shiftWords, textDeclined, textNotPicked, textOpenShift, textShiftRemoved, claimProblem } from '../../supabase/functions/_shared/openShiftRules.js';
import { rotaGapFindings } from '../../supabase/functions/_shared/shiftManager.js';
import { weekProblem } from '../../supabase/functions/_shared/availabilityChoices.js';
import { answersEmail, exitSummary, reasonWords } from '../../supabase/functions/_shared/exitSurvey.js';
import { addressChangeProblem } from '../../supabase/functions/_shared/staffAddress.js';
import { aiEnglish, buildSystemPrompt } from '../../supabase/functions/_shared/aiAssistantCore.js';
import { briefPrompt, parseBriefReply } from '../../supabase/functions/_shared/aiActions.js';
import { filterNav, NAV_IA } from './boSections.js';
import { clashWarnings } from '../staff/wfClash.js';
import { describeChange } from '../staff/timesheetHistory.js';
import { templatesForVenue } from '../staff/docTemplates.js';
import { systemFields } from './hq/systemDay.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const sh = { date: '2026-12-19', start: '17:00', finish: '23:00' };

test('staff texts: the schedule and 5:00 PM in the US, the same text as always elsewhere', () => {
  assert.equal(textOpenShift('V', sh, 'US'), 'V: an open shift is up for grabs, Sat Dec 19, 5:00 PM to 11:00 PM. Open the staff app to claim it.');
  assert.equal(textShiftRemoved('V', sh, 'US'), 'V: the shift Sat Dec 19, 5:00 PM to 11:00 PM has been taken off the schedule, so your request for it is closed.');
  assert.match(textNotPicked('V', sh, 'US'), /Nothing has changed on your schedule\.$/);
  for (const c of ['UK', 'IE', undefined]) {
    assert.equal(shiftWords(sh, c), 'Sat 19 Dec, 17:00 to 23:00');
    assert.equal(textDeclined('V', sh, c), 'V: a manager declined the change to the shift Sat 19 Dec, 17:00 to 23:00. Nothing has changed on the rota.');
    assert.equal(problemText('not_published', 'staff', c), 'This shift is not on the published rota.');
  }
  assert.equal(problemText('not_published', 'manager', 'US'), 'This shift is not on the published schedule.');
  assert.equal(claimProblem({ shift: { status: 'draft' }, country: 'US' }).text, 'This shift is not on the published schedule.');
  assert.equal(claimProblem({ shift: { status: 'draft' } }).text, 'This shift is not on the published rota.');
});

test('the AI shift manager names the Schedule page at a US venue and the Rota at a UK one', () => {
  const day = (n) => new Date(Date.UTC(2026, 11, 16 + n)).toISOString().slice(0, 10);
  const history = [7, 14, 21, 28].flatMap((n) => ['a', 'b', 'c', 'd'].map((id) => ({ status: 'published', staff_id: id, shift_date: day(1 - n), start_time: '09:00', finish_time: '17:00' })));
  const of = (us) => rotaGapFindings({ upcoming: [], history, nowMs: Date.UTC(2026, 11, 16, 18), timeZone: us ? 'America/Denver' : 'Europe/London', us }).find((f) => f.payload.day === day(1));
  assert.equal(of(true).title, 'Nobody is on the schedule for Thu Dec 17');
  assert.match(of(true).why, /Add shifts in Schedule and publish them/);
  assert.equal(of(false).title, 'Nobody is on the rota for Thu 17 Dec');
  assert.match(of(false).why, /Add shifts in Rota and publish them/);
  assert.equal(of(true).payload.open, 'rota', 'the key the button opens is not a word');
});

test('the menu: Schedule and Tip pool in the US, Rota and Tronc elsewhere; the page keys never move', () => {
  const store = {};
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } };
  try {
    const wf = () => Object.fromEntries(filterNav(NAV_IA, { role: 'owner' }).find((r) => r.label === 'Workforce').children);
    store['rpos-active-currency'] = 'USD';
    assert.deepEqual([wf()['wf-rota'], wf()['wf-tronc']], ['Schedule', 'Tip pool']);
    for (const c of ['GBP', 'EUR']) { store['rpos-active-currency'] = c; assert.deepEqual([wf()['wf-rota'], wf()['wf-tronc']], ['Rota', 'Tronc / tips']); }
  } finally { delete globalThis.localStorage; }
});

test('two things are never both called Schedule: a pay change set for later is planned at a US venue', () => {
  const pay = read('src/backoffice/sections/workforce/WfPay.jsx');
  for (const [us, uk] of [['Planned rate changes', 'Scheduled rate changes'], ['Plan a rate change', 'Schedule change'], ['Plan a rate change', 'Schedule a rate change'], ['Planned', 'Scheduled']]) {
    assert.ok(pay.includes(`us ? '${us}' : '${uk}'`), `${us} / ${uk}`);
  }
  assert.match(read('src/backoffice/sections/Workforce.jsx'), /section === 'wf-rota' \? 'Shifts & labor'/, 'the line under Schedule is not Schedule again');
});

test('the AI: US English for US venues, UK English everywhere else, both words for a company in two countries', () => {
  assert.deepEqual(aiEnglish(['GBP', 'EUR', null]), { name: 'UK English', extra: [] });
  assert.equal(aiEnglish(['USD']).name, 'US English');
  assert.match(aiEnglish(['USD']).extra[0], /"schedule", never "rota"/);
  assert.equal(aiEnglish(['GBP', 'USD']).name, 'UK English');
  assert.match(aiEnglish(['GBP', 'USD']).extra[0], /when the answer is about a venue in USD/);
  const v = (currency) => ({ id: currency, name: currency, currency, today: '2026-12-16' });
  assert.match(buildSystemPrompt({ venues: [v('USD')] }), /the menu, the schedule or anything else/);
  assert.match(buildSystemPrompt({ venues: [v('GBP')] }), /HOW TO WRITE: UK English\.[\s\S]*the menu, the rota or anything else/);
  assert.doesNotMatch(buildSystemPrompt({ venues: [v('GBP')] }), /US WORDS/);
  // two sites: the one this person is looking at decides
  assert.match(buildSystemPrompt({ venues: [v('GBP'), v('USD')], focusId: 'USD' }), /the menu, the schedule or/);
  assert.match(buildSystemPrompt({ venues: [v('GBP'), v('USD')], focusId: 'GBP' }), /the menu, the rota or/);
  assert.match(briefPrompt({ currency: 'USD' }).system, /Write in US English/);
  assert.match(briefPrompt({}).system, /Write in UK English/);
});

test('a brief written in US English still hides pay from people who may not see it', () => {
  const r = parseBriefReply('{"bullets":[{"text":"Labor was 31% of sales.","labour":false},{"text":"Labour was 31%.","labour":false},{"text":"Net sales were $900.","labour":false}],"actions":[]}');
  assert.deepEqual(r.bullets.map((b) => b.labour), [true, true, false], 'the word is caught however it is spelled');
});

test('exit surveys, time off, availability, address and history', () => {
  assert.equal(reasonWords({ reason: 'rota' }), 'Rota or shift patterns');
  assert.equal(reasonWords({ reason: 'rota' }, 'USD'), 'Schedule or shift patterns');
  assert.equal(exitSummary([{ completed_at: 'x', answers: { reason: 'rota' } }], 'USD').reasons[0].key, 'rota', 'the saved answer is the same key');
  assert.match(answersEmail({ name: 'S', answers: { reason: 'rota' }, venue: 'USD' }).text, /Main reason: Schedule or shift patterns/);
  const off = { staffName: 'Jane B', staffId: 'j', dateIso: '2026-12-16', timeOff: [{ staffId: 'j', status: 'approved', startDate: '2026-12-10', endDate: '2026-12-20', type: 'holiday' }], availability: [] };
  assert.deepEqual(clashWarnings(off), ['Jane is on holiday that day']);
  assert.deepEqual(clashWarnings({ ...off, venue: 'USD' }), ['Jane is on time off that day']);
  assert.equal(weekProblem('2026-12-14', '2026-12-21'), 'That week is already on the rota. Pick a later week.');
  assert.equal(weekProblem('2026-12-14', '2026-12-21', 'USD'), 'That week is already on the schedule. Pick a later week.');
  assert.match(addressChangeProblem('1 High St', 'old', 'UK'), /^Add your postcode to your address\./);
  const row = { action: 'update', changed: ['scheduled_hours'], before: { scheduled_hours: 7 }, after: { scheduled_hours: 8 } };
  assert.deepEqual(describeChange(row).lines, ['Hours on the rota: 7 to 8']);
  assert.deepEqual(describeChange(row, { venue: 'USD' }).lines, ['Hours on the schedule: 7 to 8']);
  const day = { trading: { actual_sales: 900, labour_actual: 0, labour_theo: 150 }, ymd: '2026-12-16', today: '2026-12-20' };
  assert.match(systemFields(day).labour.words, /The rota planned 150/);
  assert.match(systemFields({ ...day, venue: 'USD' }).labour.words, /The schedule planned 150/);
  assert.match(systemFields({ ...day, venue: 'USD' }).net_sales.words, /net of sales tax and refunds/);
});

test('templates: a US venue is never offered the UK contract, and its own saved ones are not touched', () => {
  const own = [{ id: 'x', kind: 'contract', name: 'Our contract', body: 'Holiday, rota and tronc, {{start_date}}' }];
  const us = templatesForVenue(own, { country: 'US' });
  assert.equal(us[0], own[0], 'the very same row');
  assert.ok(!us.some((t) => t.id === 'builtin-contract'));
  assert.ok(us.some((t) => t.id === 'builtin-offer'));
});

test('what must not move: the sender, the saved values and the payroll files', () => {
  const rota = read('src/backoffice/sections/workforce/WfRota.jsx');
  assert.match(rota, /sendStaffSms\(member\.mobile, smsMsg, ctx\.locationId, 'rota_notification', wk\.startIso\)/);
  assert.match(rota, /action: 'rota\.publish', entity: 'wf_shifts'/);
  assert.match(read('src/surfaces/StaffSurface.jsx'), /<option value="holiday">/);
  const payroll = read('src/backoffice/sections/workforce/WfPayroll.jsx');
  assert.match(payroll, /if \(usExport\) \{ exportUsCsv\(esc\); return; \}/);
  assert.match(payroll, /\['First name', 'Surname', 'NI number',/, 'the UK bank file keeps its columns');
});

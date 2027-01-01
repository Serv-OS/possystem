// 5.12.311 (release 2 of the UK and US words): what the team reads about work. Every UK line is pinned
// letter for letter; a US venue reads Schedule, Time off, Tip pool, New hire and Labor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

import { problemText, shiftWords, textDeclined, textNotPicked, textOpenShift, textShiftRemoved, claimProblem } from '../../supabase/functions/_shared/openShiftRules.js';
import { rotaGapFindings } from '../../supabase/functions/_shared/shiftManager.js';
import { weekProblem } from '../../supabase/functions/_shared/availabilityChoices.js';
import { answersEmail, exitSummary, reasonWords } from '../../supabase/functions/_shared/exitSurvey.js';
import { addressChangeProblem } from '../../supabase/functions/_shared/staffAddress.js';
import { aiEnglish, buildSystemPrompt } from '../../supabase/functions/_shared/aiAssistantCore.js';
import { briefForLevel, briefPrompt, parseBriefReply } from '../../supabase/functions/_shared/aiActions.js';
import { filterNav, NAV_IA } from './boSections.js';
import { clashWarnings } from '../staff/wfClash.js';
import { describeChange } from '../staff/timesheetHistory.js';
import { templatesForVenue } from '../staff/docTemplates.js';
import { systemFields } from './hq/systemDay.js';
import { setTabCurrency } from './currency.js';
import { activeTimezone, setTabTimezone } from './venueDates.js';
import { activeText } from './venueWords.js';
import { askAi } from './askAi.js';
import { approveErrorMessage } from './manager/approveError.js';
import { pinWords, rememberVenue } from './manager/pinWords.js';
import { regionOf, toE164 as toE164For, wfMoneyText } from '../../supabase/functions/_shared/regionPack.js';
import { getActiveCurrencyCode } from './currency.js';
import { venueWord } from '../../supabase/functions/_shared/venueWords.js';
import { distanceWords, feetOf, fenceMetres, fenceReason, fenceToSave, FENCE_MAX_FT, FENCE_MIN_FT, metresOf } from '../../supabase/functions/_shared/venueDistance.js';

// lib/regionPack.js is these three on the active currency (it imports without an extension, so node cannot load it)
const activeCountry = () => regionOf(getActiveCurrencyCode());
const venueMoney = (n, dp) => wfMoneyText(n, dp, getActiveCurrencyCode());
const toE164 = (raw) => toE164For(raw, getActiveCurrencyCode());

// judgeFence exactly as it was before this release (origin/develop, 16 Dec 2026)
const JUDGE = '8c77557395acce48744cda3e7abc45d052534c7ab0ec09f4cc7e72db44846853';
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
  assert.deepEqual(clashWarnings({ ...off, venue: 'USD' }), ['Jane is off that day']);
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
  // 5.12.357: the schedule text goes through the server's one a day rule (staff.notify), the same words and week.
  assert.match(rota, /smsItems\.push\(\{ staffId: sid, message: smsMsg, shift: \{ date: soonest\.date, start: soonest\.start \|\| '00:00' \}, topic: `week:\$\{wk\.startIso\}`, ref: wk\.startIso \}\)/);
  assert.match(rota, /action: 'rota\.publish', entity: 'wf_shifts'/);
  assert.match(read('src/surfaces/StaffSurface.jsx'), /<option value="holiday">/);
  const payroll = read('src/backoffice/sections/workforce/WfPayroll.jsx');
  assert.match(payroll, /if \(usExport\) \{ exportUsCsv\(esc\); return; \}/);
  assert.match(payroll, /\['First name', 'Surname', 'NI number',/, 'the UK bank file keeps its columns');
});

test('pay stays hidden however the AI marks or spells it: "labor": true on a line with no pay word in it', () => {
  const reply = (b) => parseBriefReply(JSON.stringify({ bullets: [b], actions: [] })).bullets[0];
  const text = 'The team cost more than planned on Friday.';
  assert.equal(reply({ text, labor: true }).labour, true, 'the US key');
  assert.equal(reply({ text, labour: true }).labour, true);
  assert.equal(reply({ text, labor: 'true' }).labour, true, 'a mark sent as a word');
  assert.equal(reply({ text, labour: false }).labour, false);
  assert.equal(reply({ text: 'Staffing costs were up.' }).labour, true);
  const body = { bullets: [reply({ text, labor: true }), { text: 'Sales were up.', labour: false }, { text, labor: true }], figures: { net_sales: 1, labour_cost: 2 } };
  assert.deepEqual(briefForLevel(body, 'view'), { bullets: [{ text: 'Sales were up.', labour: false }], figures: { net_sales: 1 } });
  assert.equal(briefForLevel(body, 'full').bullets.length, 3, 'someone who may see pay still does');
  assert.match(briefPrompt({ currency: 'USD' }).system, /The JSON names stay exactly as shown above, "labour" included/);
  assert.doesNotMatch(briefPrompt({ currency: 'GBP' }).system, /JSON names stay/);
});

test('two tabs, two countries: while Workforce is open this tab reads its own site, not the shared currency', () => {
  const store = { 'rpos-active-currency': 'GBP', 'rpos-active-timezone': 'Europe/London' };
  globalThis.localStorage = { getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } };
  try {
    setTabCurrency('GBP'); setTabTimezone('Europe/London');
    store['rpos-active-currency'] = 'USD'; store['rpos-active-timezone'] = 'America/Denver';   // the other tab opens a US site
    assert.equal(activeText('Hi Sam, your [[rota]] for w/c 14 Dec:'), 'Hi Sam, your rota for w/c 14 Dec:');
    assert.equal(activeCountry(), 'UK'); assert.equal(venueMoney(12.5, 2), '£12.50');
    assert.equal(toE164('07700 900123'), '+447700900123'); assert.equal(activeTimezone(), 'Europe/London');
    setTabCurrency(null); setTabTimezone(null);   // Workforce is closed: as every other screen reads it
    assert.equal(activeCountry(), 'US'); assert.equal(activeTimezone(), 'America/Denver');
    assert.equal(store['rpos-active-currency'], 'USD', 'nothing was written for the other tab');
  } finally { setTabCurrency(null); setTabTimezone(null); delete globalThis.localStorage; }
  const wf = read('src/backoffice/sections/Workforce.jsx');
  assert.match(wf, /setTabCurrency\(cfg\?\.currency\); setTabTimezone/);
  assert.match(wf, /return \(\) => \{ alive = false; setTabCurrency\(null\); setTabTimezone\(null\); \};/);
  const rota = read('src/backoffice/sections/workforce/WfRota.jsx');
  const publish = rota.slice(rota.indexOf('async function publish()'), rota.indexOf('showToast(`Published ${what}${tail}`'));
  assert.equal((publish.match(/activeCountry\(\)/g) || []).length, 1, 'the country is read once');
  assert.ok(publish.indexOf('activeCountry()') < publish.indexOf('await '), 'before the first wait');
  assert.doesNotMatch(publish.slice(publish.indexOf('const weekWords'), publish.indexOf('const any = ')), /activeText|activeWord/, 'nothing sent reads the shared currency');
  assert.match(read('src/staff/wfData.js'), /const phone = toE164\(to, siteCurrency\(locationId\) \|\| undefined\);/);
});

test('a wrong PIN: the check answers one spelling, the Manager app shows the venue\'s', async () => {
  const answer = () => approveErrorMessage({ context: { json: async () => ({ error: 'PIN not recognised' }) } });
  assert.equal(await answer(), 'PIN not recognised');
  rememberVenue('USD');
  assert.equal(await answer(), 'PIN not recognized');
  assert.equal(pinWords('not allowed to approve'), 'not allowed to approve');
  assert.match(await answer(), /pin|not allowed|approve/i, 'the apps still see it is the PIN');
  const r = await askAi(async () => ({ error: { context: { json: async () => ({ error: 'PIN not recognised' }) } } }), { messages: [] });
  assert.equal(r.error, 'PIN not recognized');
  rememberVenue('GBP');
  assert.equal(await answer(), 'PIN not recognised');
  assert.match(read('src/staff/chatSource.js'), /message: pinWords\(j\.message\)/);
});

test('the daily trading report: labor and schedule in the US note, every figure where it was', () => {
  const src = read('src/backoffice/sections/reports/DailyTrading.jsx');
  assert.match(src, /\[\[Labour\]\] shows actual \/ theoretical \(\[\[rota\]\]\): the \[\[rota\]\] on its shift date/);
  assert.match(src, /Labour shows actual \/ theoretical \(rota\): the rota on its shift date/, 'the UK note as it was');
  assert.match(src, /activeUsWords\(\) \? localeDateString\(.+\) : r\.date\.slice\(5\)/);
});

// ── The four picks of 16 Dec 2026 (one commit, so any of them can be taken out) ──────────────────
test('time off: the words in the US, leave as it was everywhere else; a PTO balance and parental leave keep theirs', () => {
  for (const v of ['GBP', 'EUR', null, undefined, '']) {
    for (const w of ['Leave requests', 'Request leave', 'approved leave', 'Unpaid leave', 'Leavers', 'a leaver', 'Zero hours']) assert.equal(venueWord(w, v), w);
  }
  assert.equal(venueWord('Leave requests', 'USD'), 'Time off requests');
  assert.equal(venueWord('Request leave', 'USD'), 'Request time off');
  assert.equal(venueWord('Unpaid leave', 'USD'), 'Unpaid time off');
  assert.equal(venueWord('Leavers', 'USD'), 'Former employees');
  assert.equal(venueWord('Zero hours', 'USD'), 'Variable hours');

  for (const c of ['UK', 'IE', undefined]) {
    assert.equal(problemText('leave', 'staff', c), 'You are booked off on leave that day.');
    assert.equal(problemText('leave', 'manager', c), 'They are booked off on leave that day.');
  }
  assert.equal(problemText('leave', 'staff', 'US'), 'You have approved time off that day.');
  assert.equal(problemText('leave', 'manager', 'US'), 'They have approved time off that day.');
  const claim = (country) => claimProblem({ country, todayIso: '2026-12-16', nowMin: 600, shift: { ...sh, id: 's', status: 'published', locationId: 'l' }, claimer: { id: 'p', status: 'active', locationId: 'l' }, leave: [{ status: 'approved', startDate: sh.date, endDate: sh.date }] });
  assert.deepEqual(claim('US'), { code: 'leave', text: 'You have approved time off that day.' });
  assert.deepEqual(claim('UK'), { code: 'leave', text: 'You are booked off on leave that day.' });

  const clash = (type, venue) => clashWarnings({ staffName: 'Sam Lee', staffId: 'p', dateIso: sh.date, venue, availability: [], timeOff: [{ staffId: 'p', status: 'approved', type, startDate: sh.date, endDate: sh.date }] })[0];
  assert.equal(clash('unpaid', 'USD'), 'Sam is on unpaid time off that day');
  assert.equal(clash('other', 'USD'), 'Sam is on approved time off that day');
  assert.equal(clash('parental', 'USD'), 'Sam is on parental leave that day');
  assert.equal(clash('unpaid', 'GBP'), 'Sam is on unpaid leave that day');
  assert.equal(clash('other', null), 'Sam is on approved leave that day');

  const leave = read('src/backoffice/sections/workforce/WfLeave.jsx');
  assert.match(leave, /\{ key: 'holiday', lbl: holidayWord\(pack\) \}/, 'the PTO leave type');
  assert.match(leave, /lbl: `\$\{holidayWord\(pack\)\} balances`/, 'the PTO balances tab');
  assert.match(read('src/surfaces/StaffSurface.jsx'), /<option value="unpaid">/, 'the saved leave type');
});

test('former employees: the exit survey email and turnover, the UK ones letter for letter', () => {
  const email = (name, venue) => answersEmail({ name, venueName: 'V', leftOn: '', answers: {}, boUrl: 'u', venue });
  assert.equal(email('', 'GBP').subject, 'Exit survey: a leaver (V)');
  assert.match(email('', 'GBP').text, /^A leaver answered the exit survey\.[\s\S]+Workforce, Staff, Leavers: u$/);
  assert.equal(email('', 'USD').subject, 'Exit survey: a former employee (V)');
  assert.match(email('', 'USD').text, /^A former employee answered the exit survey\.[\s\S]+Workforce, Staff, Former employees: u$/);
  assert.match(email('Sam', 'USD').html, /Workforce, Staff, Former employees\./);
  const staff = [{ start_date: '2025-01-01', status: 'active' }, { start_date: '2025-01-01', status: 'leaver', leaver_date: '2026-12-01' }];
  const turnover = (venue) => systemFields({ staff, ymd: '2026-12-15', venue }).turnover_pct;
  assert.match(turnover('GBP').words, /^Leavers over the last 90 days/);
  assert.match(turnover('USD').words, /^Former employees over the last 90 days/);
  assert.equal(turnover('USD').value, turnover('GBP').value);
  assert.match(read('src/staff/wfData.js'), /\.eq\('status', 'leaver'\)/, 'the saved status');
});

test('variable hours is a label: the saved contract type is zeroHours at every venue', () => {
  const data = read('src/staff/wfData.js');
  assert.match(data, /contract_type: member\.contractType \|\| 'partTime'/, 'saved as the key');
  assert.match(data, /contractWord = \(key\) => \(CONTRACT_LABEL\[key\] \? activeWord\(CONTRACT_LABEL\[key\]\) : key\)/);
  for (const f of ['src/backoffice/sections/Workforce.jsx', 'src/backoffice/sections/workforce/WfSettings.jsx']) assert.match(read(f), /<option value="zeroHours">\{activeWord\('Zero hours'\)\}<\/option>/);
});

test('the clock in distance: feet go in and come back the same, whole and unrounded', () => {
  // the sum alone, at any size
  for (const ft of [50, 100, 300, 500]) assert.equal(feetOf(metresOf(ft)), ft);
  for (let ft = 1; ft <= 7000; ft += 1) assert.equal(feetOf(metresOf(ft)), ft);
  // typed, saved, read back
  const round = (ft, saved = 150) => feetOf(fenceToSave(fenceMetres(ft, saved), 'USD'));
  assert.equal(round(300), 300); assert.equal(round(500), 500);
  for (let ft = FENCE_MIN_FT; ft <= FENCE_MAX_FT; ft += 1) assert.equal(round(ft), ft);
  assert.equal(fenceToSave(fenceMetres(300, 150), 'USD'), 91.44, 'metres, to the centimetre');
  // 50 and 100 feet are under the 50 metre floor the setting has always had: they become the smallest
  assert.equal(FENCE_MIN_FT, 164);
  assert.equal(round(50), 164); assert.equal(round(100), 164);
  assert.equal(fenceToSave(fenceMetres(50), 'USD'), 50);
  assert.equal(round(99999), FENCE_MAX_FT);
  assert.equal(fenceMetres('', 150), 150); assert.equal(fenceMetres('x', 120), 120);
});

test('the clock in distance: a setting nobody edited is saved as the very number it was', () => {
  for (let m = 50; m <= 2000; m += 1) {
    assert.equal(fenceToSave(m, 'USD'), m, 'opened and saved');
    assert.equal(fenceMetres(feetOf(m), m), m, 'the same number typed over itself');
  }
  assert.equal(fenceToSave(91.44, 'USD'), 91.44);
  // everywhere else: exactly the line it replaced
  const was = (v) => Math.min(2000, Math.max(50, parseInt(v, 10) || 150));
  for (const v of ['GBP', 'EUR', null, undefined]) for (const m of [0, 10, 50, 91.44, 150, 150.7, '200', 'x', null, undefined, 2000, 9999]) assert.equal(fenceToSave(m, v), was(m));
  const card = read('src/backoffice/sections/workforce/WfGeofenceCard.jsx');
  assert.match(card, /radius_m: radius,/, 'the page saves the metres it holds');
  assert.match(card, /<FeetBox metres=\{radius\} saved=\{g\.radius_m \?\? null\} onMetres=\{setRadius\} \/>/);
});

test('the clock in check is the one it was: metres in, metres compared; only the words of a refusal change', () => {
  const src = read('supabase/functions/staff-portal/index.ts');
  const judge = src.slice(src.indexOf('async function judgeFence'), src.indexOf('/** Durable evidence.'));
  assert.equal(createHash('sha256').update(judge).digest('hex'), JUDGE);
  const out = { verdict: 'outside', distance_m: 180, reason: 'You are about 180m from the venue. You can clock in once you arrive.' };
  for (const v of ['GBP', 'EUR', null]) assert.equal(fenceReason(out, v), out.reason);
  assert.equal(fenceReason(out, 'USD'), 'You are about 591 feet from the venue. You can clock in once you arrive.');
  assert.equal(fenceReason({ ...out, distance_m: 4000 }, 'USD'), 'You are about 2.5 miles from the venue. You can clock in once you arrive.');
  const vague = { verdict: 'no_fix', distance_m: null, reason: 'We could not check your location.' };
  assert.equal(fenceReason(vague, 'USD'), vague.reason);
  assert.equal(distanceWords(12, 'GBP'), '12m'); assert.equal(distanceWords(12, 'USD'), '39 feet'); assert.equal(distanceWords(0.3, 'USD'), '1 foot');
});

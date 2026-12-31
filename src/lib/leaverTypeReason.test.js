// 5.12.354 (Peter, 31 Dec 2026): when someone is archived as a leaver, the manager picks why they left
// (type and reason). Kept on wf_staff and sent to BambooHR with the leaver, matched to BambooHR's own
// termination options by name.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { groupPeople, leaverPlan, optionId, LEFT_NOTE } from '../../supabase/functions/_shared/bamboohrPlan.js';
import { leaverChoices, builtInLeaverTypes, BUILT_IN_LEAVER_REASONS, leaverWhyWords } from '../staff/leaverReasons.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const TYPES = [{ id: '1', name: 'Resignation (Voluntary)' }, { id: '2', name: 'Termination (Involuntary)' }, { id: '3', name: 'Death' }];
const REASONS = [{ id: '10', name: 'Relocation' }, { id: '11', name: 'Other Employment' }];
const ctx = { today: '2027-03-05', goLiveDate: '2027-01-01', statusOptions: ['Full-Time', 'Terminated'], typeOptions: TYPES, reasonOptions: REASONS };

test('optionId matches a BambooHR option by name, case and spaces ignored', () => {
  assert.equal(optionId(TYPES, 'resignation  (voluntary)'), '1');
  assert.equal(optionId(TYPES, ' Death '), '3');
  assert.equal(optionId(TYPES, 'Retirement'), null);
  assert.equal(optionId(TYPES, ''), null);
  assert.equal(optionId(null, 'Death'), null);
});

test('the leaver row carries the type and reason the manager picked', () => {
  const op = leaverPlan({ leaverDate: '2027-03-01', leaverType: 'Resignation (Voluntary)', leaverReason: 'Relocation' }, [], ctx);
  assert.deepEqual(op.row, { date: '2027-03-01', employmentStatus: 'Terminated', comment: LEFT_NOTE, terminationTypeId: '1', terminationReasonId: '10' });
  assert.match(op.summary, /Resignation \(Voluntary\), Relocation/);
});

test('no pick, or a word BambooHR does not have: the card\'s fixed choice, else nothing', () => {
  const card = { ...ctx, terminationType: '2', terminationReason: '11' };
  assert.deepEqual(leaverPlan({ leaverDate: '2027-03-01' }, [], card).row, { date: '2027-03-01', employmentStatus: 'Terminated', comment: LEFT_NOTE, terminationTypeId: '2', terminationReasonId: '11' });
  const odd = leaverPlan({ leaverDate: '2027-03-01', leaverType: 'Retirement', leaverReason: 'Relocation' }, [], card).row;
  assert.equal(odd.terminationTypeId, '2', 'not in BambooHR: the card choice');
  assert.equal(odd.terminationReasonId, '10', 'the reason still matched');
  const bare = leaverPlan({ leaverDate: '2027-03-01', leaverType: 'Retirement' }, [], ctx).row;
  assert.equal('terminationTypeId' in bare, false); assert.equal('terminationReasonId' in bare, false);
  assert.equal(leaverPlan({ leaverDate: '2027-03-01' }, [], ctx).summary, 'Ended in BambooHR: last day 2027-03-01');
});

test('groupPeople takes why they left from the record of their last day', () => {
  const [p] = groupPeople([
    { id: 'a', person_id: 'x', name: 'Jo', status: 'leaver', leaver_date: '2027-02-01', leaver_type: 'Termination (Involuntary)', leaver_reason: 'Attendance' },
    { id: 'b', person_id: 'x', name: 'Jo', status: 'leaver', leaver_date: '2027-03-01', leaver_type: 'Resignation (Voluntary)', leaver_reason: null },
  ]);
  assert.equal(p.leaverDate, '2027-03-01'); assert.equal(p.leaverType, 'Resignation (Voluntary)'); assert.equal(p.leaverReason, null);
  const [t] = groupPeople([
    { id: 'a', person_id: 'y', name: 'Mo', status: 'leaver', leaver_date: '2027-03-01' },
    { id: 'b', person_id: 'y', name: 'Mo', status: 'leaver', leaver_date: '2027-03-01', leaver_type: 'Death' },
  ]);
  assert.equal(t.leaverType, 'Death', 'same last day: the record with a type wins');
  const [q] = groupPeople([{ id: 'c', name: 'Al', status: 'leaver', leaver_date: '2027-03-01' }]);
  assert.equal(q.leaverType, null, 'no columns yet: none');
});

test('the dialog uses BambooHR\'s lists when connected, else the built in ones', () => {
  assert.deepEqual(leaverChoices({ connected: true, types: ['Death', ' Death', ''], reasons: ['Relocation'] }), { types: ['Death'], reasons: ['Relocation'], source: 'bamboohr' });
  assert.equal(leaverChoices({ connected: true, types: [], reasons: ['x'] }).source, 'builtin', 'no types read: built in');
  assert.equal(leaverChoices(null, 'US').types[1], 'Termination');
  assert.equal(leaverChoices({ connected: false }, 'GB').types[1], 'Dismissal');
  assert.deepEqual(builtInLeaverTypes('US').slice(0, 1), ['Resignation']);
  assert.ok(BUILT_IN_LEAVER_REASONS.includes('Other'));
  assert.equal(leaverWhyWords('Resignation', ''), 'Resignation');
  assert.equal(leaverWhyWords(null, null), '');
});

test('Workforce asks why before archiving and sends it with the leaver', () => {
  const wf = read('../backoffice/sections/Workforce.jsx');
  const i = wf.indexOf('const removeStaff = async');
  const body = wf.slice(i, wf.indexOf('const setAsPosUser', i));
  assert.ok(body.indexOf('setWhyFor({') > -1 && body.indexOf('setWhyFor({') < body.indexOf('offboardStaff(id, why)'), 'asked first, then archived');
  assert.match(body, /if \(!why\) return;/, 'Cancel archives nobody');
  assert.match(wf, /<LeaverWhyModal person=\{whyFor\.person\}/);
  assert.match(wf, /disabled=\{!opts \|\| !type\}/, 'a type must be picked');
  assert.match(wf, /setTimeout\(\(\) => resolve\(null\), 5000\)/, 'BambooHR slow: built in lists after 5 seconds');
  const data = read('../staff/wfData.js');
  assert.match(data, /action: 'offboard', staff_id: staffId, leaver_type: why\.type \|\| null, leaver_reason: why\.reason \|\| null/);
  assert.match(data, /leaver_date,leaver_type,leaver_reason/, 'the Leavers list reads them');
  assert.match(read('./bamboohr.js'), /action: 'leaver_options'/);
});

test('the server keeps why on archive, clears it on reinstate, and copes before the SQL has run', () => {
  const sp = read('../../supabase/functions/staff-portal/index.ts');
  const off = sp.slice(sp.indexOf("if (action === 'offboard')"), sp.indexOf('// 2. The till'));
  assert.match(off, /update\(\{ \.\.\.base, \.\.\.why \}\)/);
  assert.match(off, /missingLeaverCols\(hrErr\)\) \(\{ error: hrErr \} = await admin\.from\('wf_staff'\)\.update\(base\)/);
  assert.match(sp, /leaver_date: null, leaver_type: null, leaver_reason: null/);
  const bh = read('../../supabase/functions/bamboohr/index.ts');
  assert.ok(bh.indexOf("action === 'leaver_options'") < bh.indexOf('const who = await requireAccess(req, locationId)'), 'managers, not only the owner');
  assert.match(bh, /const m = await managerOf\(req, lid\);/);
  assert.match(bh, /\['owner', 'admin', 'manager'\]\.includes/);
  assert.match(bh, /typeOptions: st\.lists\.terminationTypes \|\| \[\], reasonOptions: st\.lists\.terminationReasons \|\| \[\]/);
  assert.match(bh, /if \(missingLeaverCols\(e\)\) return await read\(STAFF_SEL\)/);
});

test('the SQL adds both columns, readable, and regrants', () => {
  const sql = read('../../supabase/migrations/20270214a_OPS_wf_leaver_type_reason.sql');
  assert.match(sql, /add column if not exists leaver_type text/);
  assert.match(sql, /add column if not exists leaver_reason text/);
  assert.match(sql, /select public\.wf_staff_regrant_api\(\)/);
  assert.match(sql, /notify pgrst, 'reload schema'/);
  assert.match(read('../../supabase/migrations/20270214a_OPS_wf_leaver_type_reason_ROLLBACK.sql'), /drop column if exists leaver_type/);
});

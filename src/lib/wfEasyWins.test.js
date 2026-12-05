// 5.12.219: workforce easy wins (HR feedback, 5 Dec 2026).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { staffMatches, searchAndSort, noMatchWords } from '../staff/staffSearch.js';
import { dayTotals, weekTotals, personWeek, hoursWords } from '../staff/rotaTotals.js';
import { holidaySummary } from '../staff/holidaySummary.js';
import { regionPack, DOC_INFO, docFilePrefix, docLabel } from '../../supabase/functions/_shared/regionPack.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('staff search', () => {
  const people = [
    { id: 1, name: 'Zoe Ball', email: 'zoe@x.com', mobile: '07700 900123' },
    { id: 2, name: 'adam Émile Smith', email: 'adam@y.com', mobile: '' },
    { id: 3, name: 'Bella Jones', email: '', mobile: '07811 222333' },
  ];
  it('matches name parts in any order, ignoring case and accents', () => {
    assert.equal(staffMatches(people[1], 'smith emile'), true);
    assert.equal(staffMatches(people[1], 'ADAM'), true);
    assert.equal(staffMatches(people[0], 'jones'), false);
  });
  it('matches email and mobile digits', () => {
    assert.equal(staffMatches(people[0], 'zoe@x'), true);
    assert.equal(staffMatches(people[2], '222 333'), true);
    assert.equal(staffMatches(people[2], '07'), false); // under 3 digits never matches a phone
  });
  it('empty search keeps everyone in the given order; A to Z sorts without changing the input', () => {
    assert.deepEqual(searchAndSort(people).map((p) => p.id), [1, 2, 3]);
    const input = [...people];
    assert.deepEqual(searchAndSort(input, { aToZ: true }).map((p) => p.id), [2, 3, 1]);
    assert.deepEqual(input.map((p) => p.id), [1, 2, 3]);
  });
  it('works through personOf (onboarding cases)', () => {
    const cases = [{ staffId: 1 }, { staffId: 3 }];
    const byId = Object.fromEntries(people.map((p) => [p.id, p]));
    assert.deepEqual(searchAndSort(cases, { query: 'bella', personOf: (c) => byId[c.staffId] }), [{ staffId: 3 }]);
    assert.deepEqual(searchAndSort(cases, { query: 'x', personOf: () => undefined }), []);
  });
  it('has plain no match words', () => { assert.ok(noMatchWords(' Sam ').includes('"Sam"')); });
});

describe('rota totals', () => {
  const days = ['2026-12-07', '2026-12-08'];
  const shifts = [
    { staffId: 'a', date: '2026-12-07', computedHours: 8, computedCost: 96 },
    { staffId: 'a', date: '2026-12-07', computedHours: 3.5, computedCost: 42 },
    { staffId: 'b', date: '2026-12-07', computedHours: 6, computedCost: 66 },
    { staffId: 'b', date: '2026-12-08', computedHours: 5, computedCost: 55.5 },
    { staffId: 'c', date: '2026-12-14', computedHours: 9, computedCost: 99 }, // other week: ignored
  ];
  it('per day headcount counts a person once, hours and wages add up', () => {
    const t = dayTotals(shifts, days);
    assert.deepEqual(t['2026-12-07'], { headcount: 2, hours: 17.5, wage: 204 });
    assert.deepEqual(t['2026-12-08'], { headcount: 1, hours: 5, wage: 55.5 });
  });
  it('the week and each person agree with the days', () => {
    assert.deepEqual(weekTotals(shifts, days), { headcount: 2, hours: 22.5, wage: 259.5, shifts: 4 });
    assert.deepEqual(personWeek(shifts, 'a', days), { shifts: 2, hours: 11.5, wage: 138 });
    assert.deepEqual(personWeek(shifts, 'c', days), { shifts: 0, hours: 0, wage: 0 });
  });
  it('hours read cleanly', () => {
    assert.equal(hoursWords(8), '8h');
    assert.equal(hoursWords(11.5), '11.5h');
    assert.equal(hoursWords(7.25), '7.25h');
  });
});

describe('holiday summary for the export', () => {
  it('accrued includes adjustments, taken is positive, accrued minus taken = remaining', () => {
    const s = holidaySummary([
      { staffId: 'a', kind: 'accrual', accruedHours: 10 },
      { staffId: 'a', kind: 'adjustment', accruedHours: 4 },
      { staffId: 'a', kind: 'taken', accruedHours: -8 },
      { staffId: 'b', kind: 'accrual', accruedHours: 2.333 },
    ]);
    assert.deepEqual(s.a, { accrued: 14, taken: 8, remaining: 6 });
    assert.deepEqual(s.b, { accrued: 2.33, taken: 0, remaining: 2.33 });
  });
  it('the UK export carries the three columns', () => {
    const src = read('../backoffice/sections/workforce/WfPayroll.jsx');
    assert.ok(src.includes("'Holiday accrued (hours)', 'Holiday taken (hours)', 'Holiday remaining (hours)'"));
    assert.ok(src.includes('...holCells(r.staff_id)'));
  });
  it('the ledger read is paged past the 1000 row cap', () => {
    const src = read('../staff/wfData.js');
    assert.match(src, /wf_holiday_accrual[^\n]*\.range\(from, from \+ PAGE - 1\)/);
  });
});

describe('new compliance documents', () => {
  it('UK has Previous contract and P45; Ireland has Previous contract; US neither', () => {
    assert.ok(['prevContract', 'p45'].every((t) => regionPack('GBP').documentTypes.includes(t)));
    assert.ok(regionPack('EUR').documentTypes.includes('prevContract'));
    assert.ok(!regionPack('EUR').documentTypes.includes('p45'));
    assert.ok(!regionPack('USD').documentTypes.includes('p45'));
  });
  it('both are private identity papers (id- prefix) with clear labels', () => {
    assert.equal(docFilePrefix('prevContract'), 'id');
    assert.equal(docFilePrefix('p45'), 'id');
    assert.equal(docLabel('p45'), 'P45 from previous employer');
    assert.equal(DOC_INFO.prevContract.group, 'compliance');
  });
});

describe('wiring', () => {
  it('search box on Staff, Onboarding and Compliance', () => {
    const wf = read('../backoffice/sections/Workforce.jsx');
    assert.ok(wf.includes("['staff', 'onboarding', 'compliance'].includes(key)"));
    assert.ok(wf.includes('data-testid="wf-staff-search"'));
    assert.ok(read('../backoffice/sections/workforce/WfOnboarding.jsx').includes('searchAndSort('));
    assert.ok(read('../backoffice/sections/workforce/WfCompliance.jsx').includes('searchAndSort('));
  });
  it('clock in map has an address search that moves the pin', () => {
    const g = read('../backoffice/sections/workforce/WfGeofenceCard.jsx');
    assert.ok(g.includes('<AddressAutocomplete'));
    assert.ok(g.includes('onSelect={pinAtAddress}'));
  });
  it('rota has Headcount, Scheduled hours and a Week column', () => {
    const r = read('../backoffice/sections/workforce/WfRota.jsx');
    assert.ok(r.includes('label="Headcount"'));
    assert.ok(r.includes('label="Scheduled hours"'));
    assert.ok(r.includes('data-testid="rota-person-week"'));
    assert.doesNotMatch(r, /colSpan=\{8\}/);
  });
});

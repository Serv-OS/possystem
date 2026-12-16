// prepPlan.test.js: the shaping and the words behind the prep plan on the Prep list (v5.12.293).
// Synthetic names and amounts only. Run: npm test.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WEEK_DAYS, amountText, batchWords, boxToQty, boxUnit, boxValue, changedWords, dayHead, dayName, findRows, hasBatch, lastsWords,
  canChange, isAhead, leadDaysToSave, makeParts, onDay, planFromServer, prepDaysToSave, readyWords, ruleWords, shortDays, sortRows, todayRow, unitsWords, warnWords,
} from './prepPlan.js';

const DAYS = ['2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18']
  .map((day, k) => ({ k, day, dow: (6 + k) % 7, amount: 1000, source: 'saved' }));
const SERVER = {
  business_day: '2026-12-12', today_share: 1, days: [...DAYS].reverse(),
  rows: [
    { recipe_id: 'r-dough', output_item_id: 'i-dough', name: 'Dough ball', unit: 'each', on_hand: 60, batch: 144, lead_days: 2, keeps_days: 3, prep_days: [1, 4],
      need: [150, 160, 170, 120, 130, 180, 260], make: [0, 0, 432, 0, 0, 576, 0], suggested: [0, 0, 432, 0, 0, 432, 0], short: [90, 160, 170, 120, 0, 0, 0],
      changed: { 5: { qty: 576, by_name: 'Jane Tester', at: '2026-12-12T14:05:00Z' } }, runs_out_k: 0, runs_out: '2026-12-12', first_ready_k: 4, late: true, done_qty: 0, ticks: [] },
    { recipe_id: 'r-sauce', output_item_id: 'i-sauce', name: 'Tomato sauce', unit: 'fl oz', on_hand: 500, batch: 384, lead_days: 0, keeps_days: null, prep_days: null,
      need: [300, 310, 320, 200, 210, 380, 400], make: [0, 384, 384, 0, 384, 384, 384], suggested: [0, 384, 384, 0, 384, 384, 384], short: [0, 0, 0, 0, 0, 0, 0],
      changed: {}, runs_out_k: 1, runs_out: '2026-12-13', first_ready_k: 0, late: false, done_qty: 0, ticks: [] },
    { recipe_id: 'r-bread', output_item_id: 'i-bread', name: 'Cheese bread base', unit: 'each', on_hand: 0, batch: 1, lead_days: 0, keeps_days: 1, prep_days: null,
      need: [37, 0, 0, 0, 0, 0, 0], make: [37, 0, 0, 0, 0, 0, 0], suggested: [37, 0, 0, 0, 0, 0, 0], short: [0, 0, 0, 0, 0, 0, 0],
      changed: {}, runs_out_k: 0, runs_out: '2026-12-12', first_ready_k: 0, late: false, done_qty: 20, ticks: [{ id: 't1', qty: 20, by_name: 'Sam', at: '2026-12-12T09:00:00Z' }] },
  ],
};
const PLAN = planFromServer(SERVER);
const [DOUGH, SAUCE, BREAD] = PLAN.rows;

test('the answer comes out as numbers, days in order, changes by day', () => {
  assert.equal(PLAN.businessDay, '2026-12-12');
  assert.deepEqual(PLAN.days.map((d) => d.k), [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(DOUGH.batch, 144);
  assert.deepEqual(DOUGH.prepDays, [1, 4]);
  assert.equal(SAUCE.prepDays, null);
  assert.equal(SAUCE.keepsDays, null);
  assert.deepEqual(DOUGH.changed[5], { qty: 576, byName: 'Jane Tester', at: '2026-12-12T14:05:00Z' });
  assert.deepEqual(planFromServer(null), { businessDay: null, from: null, ahead: 0, days: [], rows: [], items: null, pageReady: false });
  assert.equal(planFromServer({ days: DAYS, rows: [{ name: 'x', need: [1] }] }).rows[0].need.length, 7);
});

test('an amount is said the way a kitchen says it: batches first, how many beside it', () => {
  assert.deepEqual(makeParts(432, DOUGH), { main: '3 batches', sub: '432 each' });
  assert.deepEqual(makeParts(144, DOUGH), { main: '1 batch', sub: '144 each' });
  assert.deepEqual(makeParts(360, DOUGH), { main: '2.5 batches', sub: '360 each' });
  assert.deepEqual(makeParts(37, BREAD), { main: '37 each', sub: '' });      // a batch of 1 is not a batch
  assert.deepEqual(makeParts(0, DOUGH), { main: '', sub: '' });
  assert.equal(hasBatch(BREAD), false);
  assert.equal(batchWords(10, BREAD), '');
  assert.equal(unitsWords(1297.3, SAUCE), '1,297 fl oz');
  assert.equal(unitsWords(60, DOUGH), '60 each');
  assert.equal(amountText(1.632), '1.6');
});

test('days are named the way people say them', () => {
  assert.equal(dayName(0, PLAN.days), 'today');
  assert.equal(dayName(1, PLAN.days), 'tomorrow');
  assert.equal(dayName(4, PLAN.days), 'Wed 16 Dec');
  assert.equal(dayName(9, PLAN.days), 'Mon 21 Dec');
  assert.equal(dayName(3, []), 'in 3 days');
  assert.equal(onDay(0, PLAN.days), 'today');
  assert.equal(onDay(4, PLAN.days), 'on Wed 16 Dec');
  assert.equal(dayHead(PLAN.days[6]), 'Fri 18 Dec');
  assert.equal(dayHead(null), '');
  assert.deepEqual(WEEK_DAYS.map((d) => d.label), ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
});

test('the red line says what runs out and why', () => {
  assert.deepEqual(shortDays(DOUGH), [0, 1, 2, 3]);
  assert.equal(warnWords(DOUGH, PLAN.days), 'Runs out today. A new batch cannot be ready until Wed 16 Dec.');
  assert.equal(warnWords(SAUCE, PLAN.days), '');
  const keeps = { ...SAUCE, keepsDays: 2, short: [0, 0, 0, 0, 12, 0, 0] };
  assert.equal(warnWords(keeps, PLAN.days), 'Short on Wed 16 Dec: it does not keep long enough between prep days.');
  const hand = { ...SAUCE, short: [0, 40, 0, 0, 0, 0, 0] };
  assert.equal(warnWords(hand, PLAN.days), 'Short tomorrow. Make more on an earlier day.');
  assert.equal(lastsWords(SAUCE, PLAN.days), 'Runs out tomorrow');
  assert.equal(lastsWords(BREAD, PLAN.days), 'Runs out today');
  assert.equal(lastsWords({ runsOutK: null }, PLAN.days), '');
});

test('how the site preps an item reads in one line', () => {
  assert.equal(ruleWords(DOUGH), 'Made 2 days ahead. Keeps 3 days. Prep days Mon, Thu.');
  assert.equal(ruleWords(SAUCE), 'Made the same day. Any day.');
  assert.equal(ruleWords(BREAD), 'Made the same day. Keeps 1 day. Any day.');
  assert.equal(readyWords(2, DOUGH, PLAN.days), 'for Wed 16 Dec');
  assert.equal(readyWords(5, DOUGH, PLAN.days), 'for Sat 19 Dec');
  assert.equal(readyWords(2, SAUCE, PLAN.days), '');
  assert.equal(changedWords(DOUGH, 5), 'Changed by Jane Tester');
  assert.equal(changedWords(DOUGH, 2), '');
  assert.equal(changedWords({ changed: { 1: { qty: 1, byName: '' } } }, 1), 'Changed by hand');
});

test('the change box is in batches for a batch item and in its unit otherwise', () => {
  assert.equal(boxUnit(DOUGH), 'batches');
  assert.equal(boxValue(432, DOUGH), '3');
  assert.equal(boxToQty('4', DOUGH), 576);
  assert.equal(boxToQty('2,5', DOUGH), 360);
  assert.equal(boxToQty('0', DOUGH), 0);
  assert.equal(boxUnit(BREAD), 'each');
  assert.equal(boxValue(37, BREAD), '37');
  assert.equal(boxToQty('40', BREAD), 40);
  for (const bad of ['', ' ', '-1', 'abc', '1e3', '1.2.3']) assert.equal(boxToQty(bad, DOUGH), null, bad);
});

test('trouble comes first, then the most batches today, then by name; search finds by every word', () => {
  assert.deepEqual(sortRows(PLAN.rows).map((r) => r.name), ['Dough ball', 'Cheese bread base', 'Tomato sauce']);
  assert.deepEqual(findRows(PLAN.rows, 'BREAD cheese').map((r) => r.name), ['Cheese bread base']);
  assert.equal(findRows(PLAN.rows, '').length, 3);
  assert.deepEqual(sortRows(null), []);
});

test('today\'s line fits the Done tick the Prep list already has', () => {
  assert.deepEqual(todayRow(BREAD), { recipe_id: 'r-bread', output_item_id: 'i-bread', name: 'Cheese bread base', unit: 'each', on_hand: 0, expected: 37, scheduled: 0, planned: 0, make: 37, done_qty: 20, ticks: BREAD.ticks, horizon: null });
});

test('the set up sheet sends clean values', () => {
  assert.equal(prepDaysToSave([]), null);
  assert.equal(prepDaysToSave([0, 1, 2, 3, 4, 5, 6]), null);
  assert.deepEqual(prepDaysToSave([4, 1, 1]), [1, 4]);
  assert.deepEqual(prepDaysToSave([9, 2]), [2]);
  assert.equal(leadDaysToSave(''), 0);
  assert.equal(leadDaysToSave('2'), 2);
  assert.equal(leadDaysToSave('14'), 14);
  for (const bad of ['15', '-1', '1.5', 'two']) assert.equal(leadDaysToSave(bad), null, bad);
});

test('a stored unit code reads the way a person says it', () => {
  const row = planFromServer({ days: DAYS, rows: [{ name: 'Sauce', unit: 'floz_us', batch: 384, make: [768] }] }).rows[0];
  assert.equal(row.unit, 'fl oz');
  assert.deepEqual(makeParts(768, row), { main: '2 batches', sub: '768 fl oz' });
  assert.equal(boxUnit({ ...row, batch: null }), 'fl oz');
});

test('a later week never says today or tomorrow, and only near days can be changed (5.12.294)', () => {
  const later = planFromServer({ business_day: '2026-12-12', from: '2027-01-18', ahead: 37,
    days: ['2027-01-18', '2027-01-19', '2027-01-20'].map((day, k) => ({ k, day, dow: (1 + k) % 7, amount: 3000, source: 'saved' })),
    rows: [{ recipe_id: 'r', name: 'Dough ball', unit: 'each', on_hand: 0, batch: 144, lead_days: 2, need: [160, 90, 95], make: [144, 144, 288], short: [160, 90, 0], runs_out_k: 0, first_ready_k: 2, late: true }] });
  assert.equal(isAhead(later), true);
  assert.equal(isAhead(PLAN), false);
  assert.deepEqual(later.days.map((d) => d.rel), [37, 38, 39]);
  assert.equal(dayName(0, later.days), 'Mon 18 Jan');
  assert.equal(dayName(1, later.days), 'Tue 19 Jan');
  assert.equal(onDay(0, later.days), 'on Mon 18 Jan');
  assert.equal(warnWords(later.rows[0], later.days), 'Runs out Mon 18 Jan. A new batch cannot be ready until Wed 20 Jan.');
  assert.equal(lastsWords(later.rows[0], later.days), 'Runs out Mon 18 Jan');
  assert.equal(readyWords(0, later.rows[0], later.days), 'for Wed 20 Jan');
  assert.equal(canChange(later.days[0]), false);
  assert.equal(canChange(PLAN.days[6]), true);
  const near = planFromServer({ business_day: '2026-12-12', from: '2026-12-13', ahead: 1, days: [{ k: 0, day: '2026-12-13', dow: 0 }, { k: 1, day: '2026-12-14', dow: 1 }], rows: [] });
  assert.equal(dayName(0, near.days), 'tomorrow');
  assert.equal(dayName(1, near.days), 'Mon 14 Dec');
  assert.equal(canChange(near.days[1]), true);
});

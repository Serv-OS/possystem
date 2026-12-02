import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanEverySale, isAlcoholItem, checkRow, withoutNewColumns } from './ageIdGate.js';
import { legalDrinkingAge } from './foodLaw.js';

const cfg = { enabled: true, triggerEvery: 1, alcoholCategoryIds: ['beer'] };

test('scan on every sale only when on, every 1 sale and alcohol categories picked', () => {
  assert.equal(scanEverySale(cfg), true);
  assert.equal(scanEverySale({ ...cfg, triggerEvery: 10 }), false);
  assert.equal(scanEverySale({ ...cfg, enabled: false }), false);
  assert.equal(scanEverySale({ ...cfg, alcoholCategoryIds: [] }), false);
});

test('alcohol by its own, extra or parent category; a size of a beer is alcohol', () => {
  assert.equal(isAlcoholItem({ id: 'a', cat: 'beer' }, cfg), true);
  assert.equal(isAlcoholItem({ id: 'b', cat: 'food', cats: ['beer'] }, cfg), true);
  assert.equal(isAlcoholItem({ id: 'p', cat: 'pints', parentId: 'ipa' }, cfg, [{ id: 'ipa', cat: 'beer' }]), true);
  assert.equal(isAlcoholItem({ id: 'c', cat: 'coffee' }, cfg), false);
});

test('the saved row keeps only the last 4 of the licence and the last initial', () => {
  const r = checkRow({ opsLocationId: 'L', staff: { id: 's', name: 'Sam' }, card: { firstName: 'Jane', lastName: 'Doe', licence: 'SAMPLE123456', expiry: '2029-06-30', state: 'UT' }, verdict: { age: 36, result: 'passed' } });
  assert.deepEqual([r.customer_first_name, r.customer_last_name_initial, r.id_document_number, r.age_years, r.result, r.method], ['Jane', 'D', '3456', 36, 'passed', 'scanned']);
  assert.equal('method' in withoutNewColumns(r), false);
  assert.equal(legalDrinkingAge('US'), 21);
  assert.equal(legalDrinkingAge('UK'), 18);
});

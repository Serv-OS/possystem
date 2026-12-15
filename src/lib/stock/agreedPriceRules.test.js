import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as R from './agreedPriceRules.js';

test('hasAgreedPrices: only a supplier with the box unticked; unknown is not agreed', () => {
  assert.equal(R.hasAgreedPrices({ accepts_price_changes: false }), true);
  assert.equal(R.hasAgreedPrices({ accepts_price_changes: true }), false);
  assert.equal(R.hasAgreedPrices({}), false);
  assert.equal(R.hasAgreedPrices(null), false);
});

test('agreedDraft: the two boxes as text', () => {
  assert.deepEqual(R.agreedDraft({ agreed_until: '2027-03-31', allowed_diff_pct: 2.5 }), { agreed_until: '2027-03-31', allowed_diff_pct: '2.5' });
  assert.deepEqual(R.agreedDraft({ agreed_until: '2027-03-31T00:00:00Z', allowed_diff_pct: '2.000' }), { agreed_until: '2027-03-31', allowed_diff_pct: '2' });
  assert.deepEqual(R.agreedDraft({ agreed_until: null, allowed_diff_pct: null }), { agreed_until: '', allowed_diff_pct: '' });
  assert.deepEqual(R.agreedDraft(null), { agreed_until: '', allowed_diff_pct: '' });
  assert.equal(R.agreedDraft({ allowed_diff_pct: 0 }).allowed_diff_pct, '0');
});

test('agreedPatch: nothing is sent for a supplier that accepts price changes', () => {
  assert.deepEqual(R.agreedPatch({ agreed_until: '2027-03-31', allowed_diff_pct: '5' }, false), { patch: {}, problem: null });
});

test('agreedPatch: empty boxes clear both (no end date, 0 allowed)', () => {
  assert.deepEqual(R.agreedPatch({ agreed_until: '', allowed_diff_pct: '' }, true), { patch: { agreed_until: null, allowed_diff_pct: null }, problem: null });
});

test('agreedPatch: a date and a percent go through as they are; 0 and 100 are allowed', () => {
  assert.deepEqual(R.agreedPatch({ agreed_until: '2027-03-31', allowed_diff_pct: '2.5' }, true).patch, { agreed_until: '2027-03-31', allowed_diff_pct: 2.5 });
  assert.equal(R.agreedPatch({ agreed_until: '', allowed_diff_pct: '0' }, true).patch.allowed_diff_pct, 0);
  assert.equal(R.agreedPatch({ agreed_until: '', allowed_diff_pct: '100' }, true).patch.allowed_diff_pct, 100);
});

test('agreedPatch: a percent outside 0 to 100, or not a number, or a bad date, is refused in words', () => {
  for (const pct of ['-1', '100.5', '101', 'abc']) {
    const r = R.agreedPatch({ agreed_until: '', allowed_diff_pct: pct }, true);
    assert.equal(r.patch, null);
    assert.equal(r.problem, 'Allowed difference must be a number from 0 to 100.');
  }
  const d = R.agreedPatch({ agreed_until: '31/03/2027', allowed_diff_pct: '' }, true);
  assert.equal(d.patch, null);
  assert.match(d.problem, /Agreed until/);
});

test('dayText and agreedWords: the list cell', () => {
  assert.equal(R.dayText('2027-03-31'), '31 Mar 2027');
  assert.equal(R.dayText(''), '');
  assert.equal(R.agreedWords({ agreed_until: '2027-03-31', allowed_diff_pct: 2 }), 'Until 31 Mar 2027, 2% allowed');
  assert.equal(R.agreedWords({}), 'No end date, 0% allowed');
});

const dir = new URL('../../backoffice/sections/stock/', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, dir), 'utf8');

test('the pack form and the supplier list: boxes only for agreed suppliers, saved through stock_save_supplier_item', () => {
  const it = read('items/ItemSuppliersTab.jsx');
  for (const w of ['label="Agreed until"', 'label="Allowed difference %"', '{agreedHere && (', 'agreedPatch(row, agreedHere)', '...agreed.patch,',
    "stockApi.supplierDetail(id)", 'accepts_price_changes === false', '{anyAgreed && <Th>Agreed price</Th>}', 'agreedWords(si)', "'Accepts price changes'",
    'pickedSupplier?.accepts_price_changes === false', '...agreedDraft(si),']) {
    assert.ok(it.includes(w), w);
  }
  assert.ok(it.indexOf('agreedPatch(row, agreedHere)') < it.indexOf('stockApi.saveSupplierItem(si'), 'checked before anything is saved');
  assert.ok(it.indexOf('agreedPatch(row, agreedHere)') < it.indexOf('stockApi.saveSupplier({'), 'a bad percent never leaves a half saved supplier');
  const sup = read('suppliers/SupplierItemsTab.jsx');
  for (const w of ['hasAgreedPrices(s)', '{agreed && <Th>Agreed price</Th>}', '{agreed && <Td>{agreedWords(row)}</Td>}']) assert.ok(sup.includes(w), w);
  for (const [f, src] of [['ItemSuppliersTab.jsx', it], ['SupplierItemsTab.jsx', sup]]) {
    assert.doesNotMatch(src, /[–—]/, `${f}: no em or en dash`);
  }
});

test('the database already writes both fields: no SQL needed (stock_save_supplier_item, stock_co__clean)', () => {
  const mig = fs.readFileSync(new URL('../../../supabase/migrations/20261025a_OPS_stock_native_2.sql', import.meta.url), 'utf8');
  const fn = mig.slice(mig.indexOf('create or replace function public.stock_save_supplier_item('));
  assert.ok(fn.slice(0, 20000).includes('paused, agreed_until, allowed_diff_pct'), 'the update writes both columns');
  assert.ok(mig.includes('"agreed_until":"date","allowed_diff_pct":"pct"'), 'both keys are in the field list the save accepts');
});

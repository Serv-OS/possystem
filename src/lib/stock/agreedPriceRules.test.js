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

test('dayText and agreedWords: the list cell, in the venue\'s date words', () => {
  assert.equal(R.dayText('2027-03-31', 'GBP'), '31 Mar 2027');
  assert.equal(R.dayText('2027-03-31', 'USD'), 'Mar 31, 2027', 'a US venue reads month first, like the Next price cell beside it');
  assert.equal(R.dayText(''), '');
  assert.equal(R.agreedWords({ agreed_until: '2027-03-31', allowed_diff_pct: 2 }, { venue: 'GBP' }), 'Until 31 Mar 2027, 2% allowed');
  assert.equal(R.agreedWords({ agreed_until: '2027-03-31', allowed_diff_pct: 2 }, { venue: 'USD' }), 'Until Mar 31, 2027, 2% allowed');
  assert.equal(R.agreedWords({}), 'No end date, 0% allowed');
});

test('an agreement whose day has passed says it has ended (invoices after it are not checked)', () => {
  const si = { agreed_until: '2026-01-01', allowed_diff_pct: 2.5 };
  assert.equal(R.agreedEnded(si, '2026-12-14'), true);
  assert.equal(R.agreedEnded(si, '2026-01-01'), false, 'the last day still counts (the invoice rule is on or before)');
  assert.equal(R.agreedEnded({ agreed_until: '' }, '2026-12-14'), false, 'no end date never ends');
  assert.equal(R.agreedEnded(si, null), false, 'today not known: nothing is said');
  assert.equal(R.agreedWords(si, { venue: 'GBP', today: '2026-12-14' }), 'Ended 1 Jan 2026, invoices after it are not checked');
  assert.equal(R.agreedWords(si, { venue: 'GBP', today: '2025-12-14' }), 'Until 1 Jan 2026, 2.5% allowed');
  assert.equal(R.agreedUntilHint('2026-01-01', { venue: 'GBP', today: '2026-12-14' }), 'This day has passed: invoices after 1 Jan 2026 are not checked.');
  assert.equal(R.agreedUntilHint('2027-03-31', { venue: 'USD', today: '2026-12-14' }), 'The agreed price holds to Mar 31, 2027.');
  assert.equal(R.agreedUntilHint(''), 'Empty: the agreed price has no end date.');
});

test('agreedFromRead: agreed, accepts, or not known (a refused or failed read is never "accepts")', () => {
  assert.equal(R.agreedFromRead({ data: { supplier: { accepts_price_changes: false } }, error: null }), true);
  assert.equal(R.agreedFromRead({ data: { supplier: { accepts_price_changes: true } }, error: null }), false);
  assert.equal(R.agreedFromRead({ data: null, error: { code: '42501', message: 'That record was not found, or this login cannot change it.' } }), null);
  assert.equal(R.agreedFromRead({ data: { supplier: {} }, error: null }), null);
  assert.equal(R.agreedFromRead(null), null);
});

test('agreedCopy: Clone and Make it a new item keep the terms; a pack with none sends nothing new', () => {
  assert.deepEqual(R.agreedCopy({ agreed_until: '2026-11-30', allowed_diff_pct: 5 }), { agreed_until: '2026-11-30', allowed_diff_pct: 5 });
  assert.deepEqual(R.agreedCopy({ agreed_until: '2026-11-30T00:00:00Z', allowed_diff_pct: null }), { agreed_until: '2026-11-30', allowed_diff_pct: null });
  assert.deepEqual(R.agreedCopy({ agreed_until: null, allowed_diff_pct: '2.500' }), { agreed_until: null, allowed_diff_pct: 2.5 });
  assert.deepEqual(R.agreedCopy({ agreed_until: null, allowed_diff_pct: null }), {});
  assert.deepEqual(R.agreedCopy(null), {});
});

test('Make it a new item: the copy under the new item keeps Agreed until and Allowed difference', async () => {
  const { makeNewItemPlan } = await import('./factsRules.js');
  const detail = { item: { id: 'i1', name: 'Milk', base_unit: 'l' } };
  const si = { id: 'si1', supplier_id: 'sup1', supplier_name: 'Brakes', pack_qty: 1, inner_qty: 2, inner_unit: 'l', pack_price: 40, agreed_until: '2026-11-30', allowed_diff_pct: 5 };
  const plan = makeNewItemPlan(detail, si, { siteIds: ['s1'] });
  assert.equal(plan.si.agreed_until, '2026-11-30');
  assert.equal(plan.si.allowed_diff_pct, 5);
  const none = makeNewItemPlan(detail, { ...si, agreed_until: null, allowed_diff_pct: null }, { siteIds: ['s1'] });
  assert.ok(!('agreed_until' in none.si) && !('allowed_diff_pct' in none.si), 'a pack with no terms copies exactly as before');
});

test('Set agreed terms: one save per ticked pack, only the two fields, its version and a site it is ordered at', () => {
  const rows = [
    { supplier_item_id: 'a', item_name: 'Milk', row_version: 4, sites: [{ location_id: 's9', on: true }, { location_id: 's2', on: true }] },
    { supplier_item_id: 'b', item_name: 'Eggs', row_version: 1, sites: [{ location_id: 's2', on: false }] },
    { item_name: 'no id' },
  ];
  const saves = R.agreedBulkSaves(rows, { agreed_until: '2027-03-31', allowed_diff_pct: 2 }, ['s2']);
  assert.deepEqual(saves, [
    { si: { id: 'a', location_id: 's2', agreed_until: '2027-03-31', allowed_diff_pct: 2 }, version: 4, name: 'Milk' },
    { si: { id: 'b', agreed_until: '2027-03-31', allowed_diff_pct: 2 }, version: 1, name: 'Eggs' },
  ]);
  assert.deepEqual(R.agreedBulkWords(2), { words: 'Agreed terms saved on 2 items.', tone: 'success' });
  assert.deepEqual(R.agreedBulkWords(1), { words: 'Agreed terms saved on 1 item.', tone: 'success' });
  assert.deepEqual(R.agreedBulkWords(3, [{ name: 'Eggs', message: 'This screen is out of date. Reload it, then save again.' }]),
    { words: 'Saved on 2 of 3 items. 1 did not save. Eggs: This screen is out of date. Reload it, then save again.', tone: 'warning' });
  assert.equal(R.agreedBulkWords(1, [{ name: 'Eggs', message: 'x' }]).tone, 'error');
});

const dir = new URL('../../backoffice/sections/stock/', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, dir), 'utf8');

test('every place a pack price is set offers the terms for an agreed supplier, and every list says them', () => {
  const it = read('items/ItemSuppliersTab.jsx');
  for (const w of ['<AgreedTermsFields value={row} onChange={upd} today={today} />', 'agreedPatch(row, agreedHere)', '...agreed.patch,',
    'stockApi.supplierDetail(id).then((r) => [id, agreedFromRead(r)]).catch(() => [id, null])', '{anyAgreed && <Th>Agreed price</Th>}', 'agreedWords(si, { today })',
    "agreedBy[si.supplier_id] === false ? 'Accepts price changes' : ''", 'pickedSupplier?.accepts_price_changes === false', '...agreedDraft(si),', 'ymdInZone(new Date(), tz)']) {
    assert.ok(it.includes(w), w);
  }
  assert.ok(it.indexOf('agreedPatch(row, agreedHere)') < it.indexOf('stockApi.saveSupplierItem(si'), 'checked before anything is saved');
  assert.ok(it.indexOf('agreedPatch(row, agreedHere)') < it.indexOf('stockApi.saveSupplier({'), 'a bad percent never leaves a half saved supplier');
  const fields = read('items/AgreedTermsFields.jsx');
  for (const w of ['label="Agreed until"', 'label="Allowed difference %"', 'agreedUntilHint(v.agreed_until, { venue, today })']) assert.ok(fields.includes(w), w);
  const add = read('items/AddItemModal.jsx');
  for (const w of ['agreed: s.accepts_price_changes === false', '{agreedHere && <AgreedTermsFields value={form} onChange={set} today={today} />}', 'agreedPatch(form, agreedHere && !!plan.si)', 'Object.assign(plan.si, agreed.patch)']) assert.ok(add.includes(w), w);
  assert.ok(add.indexOf('agreedPatch(form,') < add.indexOf('stockApi.saveItem('), '+ Add item: checked before the item saves');
  const clone = read('items/CloneItemModal.jsx');
  assert.match(clone, /price_includes_tax: si\.price_includes_tax === true,\n\s+\/\/ agreed prices[^\n]*\n\s+\.\.\.agreedCopy\(si\),\n\s+\}, null, 'inventory'\);/, 'Clone item copies the terms with the pack');
  const sup = read('suppliers/SupplierItemsTab.jsx');
  for (const w of ['hasAgreedPrices(s)', '{agreed && <Th>Agreed price</Th>}', 'agreedWords(row, { venue: cur, today })', "{editor && agreed && <Btn small onClick={() => setModal('agreed')}", '<SetAgreedTermsModal rows={tickedRows}']) assert.ok(sup.includes(w), w);
  const bulk = read('suppliers/SetAgreedTermsModal.jsx');
  for (const w of ['agreedPatch(draft, true)', 'agreedBulkSaves(rows, agreed.patch, siteIds)', "stockApi.saveSupplierItem(s.si, s.version, 'purchasing')", 'agreedBulkWords(saves.length, failed)']) assert.ok(bulk.includes(w), w);
  assert.ok(bulk.indexOf('agreedPatch(draft, true)') < bulk.indexOf('stockApi.saveSupplierItem('), 'a bad percent saves nothing');
  const imp = read('items/ImportModal.jsx');
  // 20270128b: a price list carries them too (importMappers), and the pop up says what became of them
  assert.ok(imp.includes('A price list may also carry Agreed until and Allowed difference %, for a supplier with agreed prices (Accept price changes unticked). An empty cell leaves the pack as it is.'));
  for (const w of ['setAgreedRows(agreedRowCount(rows));', 'useImportNotes(job, jobId, { needCounts: agreedRows > 0 })', 'agreedImportWords(agreedRows, notes.counts)', '{agreedFileWords(agreedRows)}']) assert.ok(imp.includes(w), w);
  assert.doesNotMatch(imp, /are not read from a file/, 'the old words are gone');
  for (const [f, src] of [['ItemSuppliersTab.jsx', it], ['SupplierItemsTab.jsx', sup], ['AgreedTermsFields.jsx', fields], ['SetAgreedTermsModal.jsx', bulk], ['AddItemModal.jsx', add]]) {
    assert.doesNotMatch(src, /[–—]/, `${f}: no em or en dash`);
    assert.doesNotMatch(src, /\btill\b/i, `${f}: POS, never till`);
  }
  assert.doesNotMatch(fs.readFileSync(new URL('./agreedPriceRules.js', import.meta.url), 'utf8'), /[–—]/);
});

test('the database already writes both fields: no SQL needed (stock_save_supplier_item, stock_co__clean)', () => {
  const mig = fs.readFileSync(new URL('../../../supabase/migrations/20261025a_OPS_stock_native_2.sql', import.meta.url), 'utf8');
  const fn = mig.slice(mig.indexOf('create or replace function public.stock_save_supplier_item('));
  assert.ok(fn.slice(0, 20000).includes('paused, agreed_until, allowed_diff_pct'), 'the update writes both columns');
  assert.ok(mig.includes('"agreed_until":"date","allowed_diff_pct":"pct"'), 'both keys are in the field list the save accepts');
});

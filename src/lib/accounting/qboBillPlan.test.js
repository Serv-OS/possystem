// D5 (5.12.141): supplier bills and credits to QuickBooks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { planBill, planVendorCredit, billGaps, docNumberFor, billMemo, vendorName, sameNumberVerdict } from '../../../supabase/functions/_shared/qboBillPlan.js';

const MAP = { bills: { purchases: '90', categories: { catFood: '91', catBeer: '92' } } };
const INV = { id: 'aaaaaaaa-1111-2222-3333-444444444444', status: 'POSTED', invoice_number: 'INV-1001', invoice_date: '2026-10-01', subtotal: 100, tax: 8.25, total: 108.25 };
const LINES = [
  { matched_item_id: 'i1', description: 'Mozzarella', qty: 10, unit: 'lb', line_total: 60, line_tax: 4.95 },
  { matched_item_id: 'i2', description: 'IPA keg', qty: 1, unit: 'keg', line_total: 30, line_tax: 2.48 },
  { matched_item_id: null, description: 'Delivery', line_total: 10, line_tax: 0.82 },
];
const CATS = { i1: 'catFood', i2: 'catBeer' };
const sum = (p) => Math.round(p.payload.Line.reduce((s, l) => s + l.Amount * 100, 0));

test('a bill: each line on its stock category account, the rest on Purchases, tax on Purchases, total to the cent', () => {
  const p = planBill({ inv: INV, lines: LINES, catOfItem: CATS, catNames: { catFood: 'Food', catBeer: 'Beer' }, mapping: MAP, qboLocationId: '7', dueDays: 14 });
  assert.deepEqual(p.blocked, []);
  assert.deepEqual(p.payload.Line.map((l) => [l.AccountBasedExpenseLineDetail.AccountRef.value, l.Amount]), [['91', 60], ['92', 30], ['90', 10], ['90', 8.25]]);
  assert.equal(sum(p), 10825);
  assert.equal(p.total, 108.25);
  assert.equal(p.payload.DocNumber, 'INV-1001');
  assert.equal(p.payload.DueDate, '2026-10-15');
  assert.equal(p.payload.DepartmentRef.value, '7');
  assert.match(p.payload.PrivateNote, /^ServOS invoice aaaaaaaa$/);
  assert.match(p.payload.Line[0].Description, /Mozzarella \(10 lb\)/);
});

test('a bill is never sent when its lines and tax do not make the supplier\'s total, or before Setup', () => {
  const off = planBill({ inv: { ...INV, total: 120 }, lines: LINES, catOfItem: CATS, mapping: MAP });
  assert.ok(off.blocked.some((b) => /do not make its total 120\.00/.test(b)));
  const over = planBill({ inv: { ...INV, total: 50 }, lines: LINES, catOfItem: CATS, mapping: MAP });
  assert.ok(over.blocked.some((b) => /more than the invoice total/.test(b)));
  assert.ok(planBill({ inv: INV, lines: LINES, mapping: {} }).blocked.some((b) => /Purchases account/.test(b)));
  assert.ok(planBill({ inv: { ...INV, status: 'REVIEW' }, lines: LINES, mapping: MAP }).blocked.some((b) => /not posted/.test(b)));
  assert.deepEqual(billGaps({}), ['Choose the Purchases account (Setup, Supplier bills).']);
  assert.deepEqual(billGaps(MAP), []);
});

test('a 1 cent rounding difference rides on the tax line; no lines = one line from the totals', () => {
  const p = planBill({ inv: { ...INV, total: 108.26 }, lines: LINES, catOfItem: CATS, mapping: MAP });
  assert.deepEqual(p.blocked, []);
  assert.equal(sum(p), 10826);
  assert.equal(p.payload.Line.at(-1).Description, 'Tax on this invoice (and rounding)');
  const q = planBill({ inv: INV, lines: [], mapping: MAP });
  assert.deepEqual(q.payload.Line.map((l) => l.Amount), [100, 8.25]);
});

test('a long supplier number is cut to 21 characters and kept whole in the memo; names made safe', () => {
  const n = 'SUPPLIER-INVOICE-2026-000123';
  assert.equal(docNumberFor(n).length, 21);
  assert.match(billMemo(INV.id, n), /supplier number SUPPLIER-INVOICE-2026-000123/);
  assert.equal(vendorName('Sysco: Utah'), 'Sysco Utah');
  assert.equal(sameNumberVerdict(null, 'x'), 'none');
  assert.equal(sameNumberVerdict({ PrivateNote: 'ServOS invoice aaaaaaaa' }, 'ServOS invoice aaaaaaaa'), 'ours');
  assert.equal(sameNumberVerdict({ PrivateNote: '' }, 'ServOS invoice aaaaaaaa'), 'theirs', 'keyed in by hand: never a second one');
});

test('a supplier credit: net and tax on Purchases, total = the note', () => {
  const p = planVendorCredit({ note: { id: 'bbbbbbbb-1', number: 'CN-9', note_date: '2026-10-05', amount: 21.65, tax: 1.65 }, mapping: MAP, reason: 'short delivery', invoiceNumber: 'INV-1001' });
  assert.deepEqual(p.blocked, []);
  assert.deepEqual(p.payload.Line.map((l) => l.Amount), [20, 1.65]);
  assert.match(p.payload.Line[0].Description, /Credit note CN-9, short delivery, against invoice INV-1001/);
  assert.ok(planVendorCredit({ note: { amount: 5, tax: 6 }, mapping: MAP }).blocked.some((b) => /tax is more/.test(b)));
});

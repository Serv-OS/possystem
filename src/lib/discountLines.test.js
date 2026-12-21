// 21 Dec 2026: check R74801 showed "On Shift: -£50.00" on a £3.70 latte. Every Back Office
// screen now reads a discount by lib/discountLines.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { discountMoney, itemDiscountMoney, discountLines, checkDiscountsTotal, allDiscountsTotal } from './discountLines.js';
import { computeSalesStats } from './salesStats.js';

// The real shape of R74801 (names and ids changed).
const r74801 = {
  id: 'chk-1', ref: 'R1', status: 'paid', subtotal: 3.7, total: 0, method: 'cash', taxAmount: 0,
  items: [{ uid: 'i1', name: 'Latte', qty: 1, price: 3.7, discount: { type: 'percent', value: 100, label: 'Staff Drinks' } }],
  discounts: [{ type: 'percent', value: 50, amount: 0, label: 'On Shift', scope: 'check' }],
};

test('a saved amount of 0 is 0, never the percent read as money', () => {
  assert.equal(discountMoney({ type: 'percent', value: 50, amount: 0 }), 0);
  assert.equal(discountMoney({ type: 'percent', value: 10, amount: 0.4 }), 0.4);
  assert.equal(discountMoney({ type: 'amount', value: 5, amount: 5 }), 5);
});

test('an old row with no amount: a fixed value is money, a percent is a rate (0)', () => {
  assert.equal(discountMoney({ type: 'fixed', value: 2 }), 2);
  assert.equal(discountMoney({ type: 'amount', value: 3 }), 3);
  assert.equal(discountMoney({ type: 'percent', value: 50 }), 0);
  assert.equal(discountMoney(null), 0);
  assert.equal(discountMoney({ amount: -1 }), 0);
  assert.equal(discountMoney({ type: 'amount', value: 5, amount: null }), 5);
  assert.equal(discountMoney({ type: 'amount', value: 5, amount: '' }), 5);
});

test('a Combo item discount is listed once, not again on each free pick', () => {
  const d = { type: 'percent', value: 50, label: 'Staff' };
  const c = { discounts: [], items: [
    { name: 'Meal deal', price: 8, qty: 1, comboRole: 'parent', discount: d },
    { name: 'Chips', price: 0, qty: 1, comboRole: 'pick', discount: d },
    { name: 'Drink', price: 0, qty: 1, comboRole: 'pick', discount: d },
  ] };
  assert.deepEqual(discountLines(c).map((l) => [l.item, l.amount]), [['Meal deal', 4]]);
});

test('an item discount is what came off its own line', () => {
  assert.equal(itemDiscountMoney(r74801.items[0]), 3.7);
  assert.equal(itemDiscountMoney({ price: 2, qty: 3, discount: { type: 'percent', value: 50 } }), 3);
  assert.equal(itemDiscountMoney({ price: 2, qty: 1, discount: { type: 'amount', value: 5 } }), 2);
  assert.equal(itemDiscountMoney({ price: 2, qty: 1, voided: true, discount: { type: 'percent', value: 50 } }), 0);
  assert.equal(itemDiscountMoney({ price: 20, qty: 1, kind: 'gift_card_sale', discount: { type: 'percent', value: 50 } }), 0);
  assert.equal(itemDiscountMoney({ price: 2, qty: 1 }), 0);
});

test('R74801 lists On Shift at 0 and Staff Drinks at 3.70, with its item', () => {
  const lines = discountLines(r74801);
  assert.deepEqual(lines.map((l) => [l.label, l.amount, l.scope, l.item, l.rate]), [
    ['On Shift', 0, 'check', null, 50],
    ['Staff Drinks', 3.7, 'item', 'Latte', 100],
  ]);
  assert.equal(checkDiscountsTotal(r74801), 0);
  assert.equal(allDiscountsTotal(r74801), 3.7);
});

test('the Z report figures: discounts 3.70 and net 0 for R74801 (not 50 and -46.30)', () => {
  const s = computeSalesStats([r74801]);
  assert.equal(s.discounts, 3.7);
  assert.equal(Math.round(s.net * 100), 0);
});

test('every discount screen reads by the one rule, never amount || value', () => {
  const files = [
    '../backoffice/sections/Transactions.jsx', '../backoffice/sections/reports/Exceptions.jsx',
    '../backoffice/sections/reports/Servers.jsx', '../backoffice/sections/reports/Shifts.jsx',
    '../backoffice/BackOfficeApp.jsx', './salesStats.js',
  ];
  for (const f of files) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\.amount\s*\|\|\s*[a-z]+\.value/, f);
    assert.match(src, /discountLines|allDiscountsTotal/, f);
  }
});

test('the day totals in the database use the same rule (20270207a), with an undo', () => {
  const sql = readFileSync(new URL('../../supabase/migrations/20270207a_OPS_discount_zero_amount.sql', import.meta.url), 'utf8');
  const undo = readFileSync(new URL('../../supabase/migrations/20270207a_OPS_discount_zero_amount_ROLLBACK.sql', import.meta.url), 'utf8');
  for (const sig of ['report_day_sums(text[],date,date,jsonb)', 'sales_day_sums_check(uuid,date)', 'sales_day_sums_rebuild(uuid,date,date)']) {
    assert.ok(sql.includes(sig) && undo.includes(sig), sig);
  }
  assert.match(sql, /when d ->> 'type' = 'percent' then 0 else greatest\(0, public\._rds_num\(d -> 'value'\)\)/);
  assert.match(sql, /pg_get_functiondef/);
  assert.match(sql, /sales_day_sums_rebuild\(r\.loc/);
});

test('the long range day totals take item discounts off too (20270208a), with an undo', () => {
  const sql = readFileSync(new URL('../../supabase/migrations/20270208a_OPS_day_sums_item_discounts.sql', import.meta.url), 'utf8');
  const undo = readFileSync(new URL('../../supabase/migrations/20270208a_OPS_day_sums_item_discounts_ROLLBACK.sql', import.meta.url), 'utf8');
  assert.match(sql, /create or replace function public\._rds_item_disc\(p_items jsonb\)/);
  assert.match(sql, /end \+ public\._rds_item_disc\(q\.items\) as disc,/);
  assert.match(sql, /v_d1 := round\(round\(v_s_disc \+ v_v_disc \+ v_i_disc, 6\), 2\);/);
  // report_day_sums runs as the signed in login, which may not call the stock helpers
  assert.doesNotMatch(sql.split('$function$')[1], /stock_js_/);
  assert.match(sql, /set local role authenticated/);
  assert.match(undo, /drop function if exists public\._rds_item_disc\(jsonb\)/);
});

test('item discounts are not rounded per line, so the screens and the database add up alike', () => {
  assert.equal(itemDiscountMoney({ price: 18.99, qty: 1, discount: { type: 'percent', value: 50 } }).toFixed(3), '9.495');
});

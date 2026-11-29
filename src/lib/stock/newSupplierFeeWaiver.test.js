// src/lib/stock/newSupplierFeeWaiver.test.js
//
// 5.12.146 (customer feedback): saving a new supplier failed with "null value in column
// fee_waived_over_min ... violates not-null constraint". stock_save_supplier makes a new supplier
// from a blank row, and 20261027a added a not null column it never named. The app cannot send it:
// stock_co__allowed('supplier') refused the field. 20261222a patches both functions on Ops from
// their live text; these tests pin that file and the screen that sends the waiver tick.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, rel), 'utf8');
const MIG = read('../../../supabase/migrations/20261222a_OPS_stock_new_supplier_fee_waiver.sql');
const UNDO = read('../../../supabase/migrations/20261222a_OPS_stock_new_supplier_fee_waiver_ROLLBACK.sql');
const NATIVE1 = read('../../../supabase/migrations/20261024a_OPS_stock_native_1.sql');
const count = (t, n) => t.split(n).length - 1;

const SAVE_OLD = "'accepts_price_changes', true, 'order_method', 'email', 'row_version', 1,";

test('the new supplier start the patch swaps is the one stock_save_supplier holds', () => {
  assert.equal(count(NATIVE1, SAVE_OLD), 1, 'stock_save_supplier (20261024a) starts a new supplier with this line, once');
  assert.ok(MIG.includes("v_save_old  constant text := '''accepts_price_changes'', true, ''order_method'', ''email'', ''row_version'', 1,';"));
  assert.ok(MIG.includes("''fee_waived_over_min'', false, ''order_method''"), 'a new supplier starts with no fee waiver, the column default');
});

test('the save takes the waiver tick as a yes or no', () => {
  assert.ok(MIG.includes('"delivery_fee":"money","fee_waived_over_min":"bool"}'));
});

test('the file is Ops only, stops on a surprise, and is safe twice; the undo swaps back', () => {
  assert.match(MIG, /must be run against the OPS DB/);
  assert.match(MIG, /1 was expected\. Nothing was changed\./);
  assert.match(MIG, /if position\(v_save_new in v_def\) = 0 then/);
  assert.match(UNDO, /execute replace\(v_def, v_save_new, v_save_old\);/);
  assert.match(UNDO, /execute replace\(v_def, v_allow_new, v_allow_old\);/);
  for (const t of [MIG, UNDO]) assert.ok(!/[–—]/.test(t), 'no em or en dash');
});

test('the Details tab sends the waiver tick through stock_save_supplier', () => {
  const tab = read('../../backoffice/sections/stock/suppliers/SupplierDetailsTab.jsx');
  assert.match(tab, /send\(\{ fee_waived_over_min: on === true \}, version\)/);
});

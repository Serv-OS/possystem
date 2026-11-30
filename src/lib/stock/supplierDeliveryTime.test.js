// 5.12.174 (Mozz feedback): a supplier's Delivery time, saved on its company row and shown on the
// Order pad ("· arrives 7:00 to 10:00"); the order by line shows on a single site pad too. The same
// SQL makes the "No delivery fee over the minimum" tick save on an existing supplier.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { detailsDraft, detailsPayload, companyValues, onTopPlan, DETAILS_FIELDS, SUPPLIER_FIELD_WORDS } from './supplierListRules.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('the Details form carries Delivery time, trimmed, empty is null', () => {
  assert.ok(DETAILS_FIELDS.some((f) => f.key === 'delivery_time' && f.label === 'Delivery time'));
  assert.equal(detailsDraft({ name: 'A', delivery_time: '7:00 to 10:00' }).delivery_time, '7:00 to 10:00');
  assert.equal(detailsDraft({ name: 'A' }).delivery_time, '');
  assert.equal(detailsPayload({ name: 'A', delivery_time: '  7:00   to 10:00 ' }).supplier.delivery_time, '7:00 to 10:00');
  assert.equal(detailsPayload({ name: 'A', delivery_time: '' }).supplier.delivery_time, null);
  assert.equal(SUPPLIER_FIELD_WORDS.delivery_time, 'Delivery time');
});

test('more than 40 letters is refused in words', () => {
  const r = detailsPayload({ name: 'A', delivery_time: 'x'.repeat(41) });
  assert.equal(r.ok, false);
  assert.match(r.error, /40 letters/);
});

test('someone saved first: their Delivery time change shows as a row', () => {
  const loaded = { name: 'A', delivery_time: null };
  const theirs = { name: 'A', delivery_time: '6:00 to 8:00' };
  const mine = detailsPayload({ ...detailsDraft(loaded), delivery_time: '9:00' }).supplier;
  const plan = onTopPlan(loaded, mine, theirs);
  assert.deepEqual(plan.rows.map((r) => [r.label, r.theirs, r.mine]), [['Delivery time', '6:00 to 8:00', '9:00']]);
  assert.equal(companyValues(theirs).delivery_time, '6:00 to 8:00');
});

test('the Details tab only sends the field once the database has it', () => {
  const tab = read('../../backoffice/sections/stock/suppliers/SupplierDetailsTab.jsx');
  assert.ok(tab.includes(`if (!('delivery_time' in s)) delete body.delivery_time;`));
  assert.ok(tab.includes(`{'delivery_time' in s && text('delivery_time'`));
});

test('the Order pad shows the line on a single site pad, with the arrival time', () => {
  const pad = read('../../backoffice/sections/OrderPad.jsx');
  assert.ok(pad.includes('<OrderPadHeaderLine next={headNext}'));
  assert.ok(!pad.includes('{multi && <OrderPadHeaderLine'));
  assert.ok(pad.includes(".from('stock_co_suppliers').select('id, delivery_time')"));
  const line = read('../../backoffice/sections/purchasing/OrderPadHeaderLine.jsx');
  assert.ok(line.includes('arrives <b>{next.arrives}</b>'));
});

test('the SQL adds the column, allows it, and writes it and the fee waiver on save', () => {
  const sql = read('../../../supabase/migrations/20261228a_OPS_supplier_delivery_time.sql');
  assert.ok(sql.includes('add column if not exists delivery_time text'));
  assert.ok(sql.includes('char_length(delivery_time) <= 40'));
  assert.ok(sql.includes(`"fee_waived_over_min":"bool","delivery_time":"text"}`));
  assert.ok(sql.includes('min_order_value, delivery_fee, fee_waived_over_min, delivery_time, row_version, updated_at)'));
  assert.ok(sql.includes('v_new.fee_waived_over_min, v_new.delivery_time,'));
  assert.ok(sql.includes('Nothing was changed'));
  assert.ok(sql.includes('This migration must be run against the OPS DB'));
});

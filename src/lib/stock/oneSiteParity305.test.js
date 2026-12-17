// src/lib/stock/oneSiteParity305.test.js
//
// 5.12.305 (Peter, 15 Dec 2026: "build all three"): a one site company gets what a many sites company
// had: batch labels, the waste manager PIN limit and waste reasons, and agreed prices. The phone's
// waste sheet follows the company's own reasons. The database already applied the PIN limit
// (stock_record_waste), the reasons (stock_waste_reasons) and the agreed price rule (stock_post_invoice,
// the import) to every company; these are the screens and the saves.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { phoneWasteReasons, WASTE_REASONS } from './wasteReasons.js';
import { supplierItemSaveArgs } from './saveRules.js';

const SRC = new URL('../../', import.meta.url);
const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, SRC)), 'utf8');

test('phone waste reasons: the company list when set, else the standard list (as Back Office and the POS)', () => {
  assert.deepEqual(phoneWasteReasons({ kitchen: { wasteReasons: ['Burnt', ' Dropped ', ''] } }), ['Burnt', 'Dropped']);
  assert.deepEqual(phoneWasteReasons({ kitchen: { wasteReasons: null } }), WASTE_REASONS);
  assert.deepEqual(phoneWasteReasons({ kitchen: { wasteReasons: [] } }), WASTE_REASONS);
  assert.deepEqual(phoneWasteReasons(null), WASTE_REASONS);
  const phone = read('surfaces/manager/ManagerStock.jsx');
  assert.doesNotMatch(phone, /Spilt or dropped/, 'the old fixed phone list is gone');
  assert.match(phone, /const REASONS = phoneWasteReasons\(ctx\?\.snap\);/);
  assert.match(phone, /reason: waste\.reason \|\| REASONS\[0\]/, 'a reason is always sent');
  const snap = read('../supabase/functions/manager-snapshot/index.ts');
  assert.match(snap, /from\('stock_co_settings'\)\.select\('waste_reasons'\)\.eq\('org_id', lo\.org_id\)/);
  assert.match(snap, /wasteReasons: kitchenWasteReasons \}/);
});

test('one site Overview: the full Stock settings card, every setting a many sites company has (5.12.318)', () => {
  const ov = read('backoffice/sections/StockOverview.jsx');
  assert.match(ov, /\{multi \? \(sc\.multi \? <SiteCostRuleCard siteId=\{locId\} \/> : <CompanySettingsCard orgId=\{sc\.orgId\} \/>\)/);
  const card = read('backoffice/sections/stock/CompanySettingsCard.jsx');
  assert.match(card, /<Drop3Settings orgId=\{company\} editable=\{editable\} one=\{one\} \/>/);
  // nothing is held back from one site: the order approval, the waste PIN, the second approval, the
  // invoice tolerance and the reasons are drawn with no condition in front of them
  const drop3 = card.slice(card.indexOf('function Drop3Settings('), card.indexOf('/** Overview, one site of a multi site company'));
  for (const words of ['Send at the order by time when nobody approves', 'Waste over this value needs a manager PIN', 'Counts over this value need a second approval', 'Invoice tolerance', 'Waste reasons']) {
    const i = drop3.indexOf(`${words}</`);
    assert.ok(i > 0, words);
    assert.doesNotMatch(drop3.slice(Math.max(0, i - 60), i), /\{!?one(Site)? &&/, `${words}: for every company`);
  }
  assert.doesNotMatch(card, /OneSiteStockSettingsCard/, 'the smaller card is gone: one card for every company');
});

test('one site Batches: Print labels opens the same labels screen as many sites', () => {
  const tools = read('backoffice/sections/produce/BatchSiteTools.jsx');
  const one = tools.slice(tools.indexOf('export default function BatchSiteTools'));   // 5.12.318: one layout for both
  assert.match(one, />Print labels<\/Btn>/);
  assert.match(one, /<BatchLabels siteId=\{siteId\}/);
});

test('one site agreed prices: the supplier box, the pack boxes, the save, the import', () => {
  const sup = read('backoffice/sections/stock/suppliers/SuppliersSplit.jsx');
  assert.match(sup, /Accept price changes from this supplier/);
  assert.match(sup, /fetchAgreedTerms\(\{ supplierRefs: \[draftRef\] \}\)/, 'the box reads the company row');
  const items = read('backoffice/sections/stock/items/StockItemsSplit.jsx');
  assert.match(items, /\{agreedSup\(row\.supplierId\) && \(\n\s*<AgreedTermsFields /, 'the two boxes only for a supplier with agreed prices');
  assert.match(items, /const termsKnown = !row\.id \|\| row\.agreedLoaded === true \|\| row\.agreedTouched === true;/, 'a pack opened before its terms loaded never clears them');
  assert.match(items, /const agreed = agreedPatch\(row\.agreed, agreedSup\(row\.supplierId\) && termsKnown\);/);
  // the pack save sends the terms only when given; else the company row keeps them
  const base = { inventoryItemId: 'i', supplierId: 's', packQty: 1, innerQty: 5, innerUnit: 'kg', packPrice: 10 };
  assert.equal('agreed_until' in supplierItemSaveArgs(base, 'L').p_si, false);
  const withTerms = supplierItemSaveArgs({ ...base, agreedPatch: { agreed_until: '2027-03-31', allowed_diff_pct: 5 } }, 'L').p_si;
  assert.deepEqual([withTerms.agreed_until, withTerms.allowed_diff_pct], ['2027-03-31', 5]);
  const cleared = supplierItemSaveArgs({ ...base, agreedPatch: { agreed_until: null, allowed_diff_pct: null } }, 'L').p_si;
  assert.deepEqual([cleared.agreed_until, cleared.allowed_diff_pct], [null, null]);
  // the read of the company rows
  const data = read('lib/stock/data.js');
  assert.match(data, /from\('stock_co_suppliers'\)\.select\('id, accepts_price_changes'\)\.in\('id', sIds\)/);
  assert.match(data, /from\('stock_co_supplier_items'\)\.select\('id, agreed_until, allowed_diff_pct'\)\.in\('id', pIds\)/);
  // the one site import no longer leaves the terms out
  assert.doesNotMatch(read('lib/stock/importOneSite.js'), /has no supplier with agreed prices/);
});

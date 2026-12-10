// src/lib/customerScan.test.js (5.12.275): a customer's QR code read by a scanner at the POS.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseCustomerScan, scanWelcome } from './customerScan.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

test('every code a customer can show is read', () => {
  assert.deepEqual(parseCustomerScan('SRV-22A8HG'), { memberCode: 'SRV-22A8HG' });
  assert.deepEqual(parseCustomerScan('srv-22a8hg'), { memberCode: 'SRV-22A8HG' });
  assert.deepEqual(parseCustomerScan('  loyalty:SRV-22A8HG '), { memberCode: 'SRV-22A8HG' });
  assert.deepEqual(parseCustomerScan('LOYALTY:SRV22A8HG'), { memberCode: 'SRV-22A8HG' });
  assert.deepEqual(parseCustomerScan('loyalty:C8310B2D-49D2-42A1-A8E4-17A34B10BF31'), { customerId: 'c8310b2d-49d2-42a1-a8e4-17a34b10bf31' });
  // A scanner on the wrong keyboard layout.
  assert.deepEqual(parseCustomerScan('loyalty;SRV_22A8HG'), { memberCode: 'SRV-22A8HG' });
});

test('anything else is left alone: staff cards, barcodes, ordinary typing', () => {
  for (const s of ['', null, undefined, '04A1B2C3D4', '5012345678900', 'Peter', '07931 129015', 'SRV-22A8H', 'SRV-22A8HGX',
    'c8310b2d-49d2-42a1-a8e4-17a34b10bf31',   // a bare id, no prefix: not taken
    'loyalty:', 'loyalty:hello', 'x'.repeat(80)]) {
    assert.equal(parseCustomerScan(s), null, String(s));
  }
});

test('the welcome says who, and their points only when points are on', () => {
  assert.equal(scanWelcome({ name: 'Maria Lopez', points_balance: 120, points_enabled: true }), 'Maria Lopez added to this order. 120 points');
  assert.equal(scanWelcome({ name: 'Maria Lopez', points_balance: 120, points_enabled: false }), 'Maria Lopez added to this order');
  assert.equal(scanWelcome({ name: '', points_balance: 0, points_enabled: true }), 'Customer added to this order');
});

test('the POS wiring: the scan reaches the customer check before the staff card check, and never mid payment', () => {
  const hook = read('src/lib/useCardScan.js');
  assert.match(hook, /fire\(normalizeCardId\(raw\), raw\)/, 'the hook hands on the text as scanned');
  const app = read('src/App.jsx');
  assert.match(app, /if \(parseCustomerScan\(raw\)\) \{ scanCustomerCode\(raw\); return; \}/);
  const store = read('src/store/index.js');
  assert.match(store, /scanCustomerCode: async \(raw\) => \{/);
  assert.match(store, /_signoutBlock > 0\) \{ get\(\)\.showToast\?\.\('Finish the current payment first'/);
  assert.match(store, /postLoyaltyWithDeviceLink\('loyalty-member-lookup'/);
  // Typed or scanned into the customer search box, the code finds the same person.
  assert.match(store, /const scanned = !phoneless \? parseCustomerScan\(q\) : null;/);
});

test('5.12.277: the scan says it was read at once, and a table keeps the guest', () => {
  const store = read('src/store/index.js');
  assert.match(store, /showToast\?\.\('Customer code read\. Finding them…', 'info'\);\n    const found = await get\(\)\.lookupScannedCustomer\(raw\);/);
  assert.match(store, /\?\.session\) st\.setSessionCustomer\(tblId, customer\);/);
});

test('5.12.277: the scan asks only who the customer is, and the server answers that without enrolling anybody', () => {
  assert.match(read('src/store/index.js'), /channel: 'pos', view: 'identity',/);
  const fn = read('supabase/functions/loyalty-member-lookup/index.ts');
  const i = fn.indexOf("if ((body as any).view === 'identity') {");
  const gate = fn.indexOf('if (!gate.allow) {');
  const enrol = fn.indexOf('await ensureMembership(');
  assert.ok(gate > 0 && i > gate, 'only after the authority check');
  assert.ok(enrol > i, 'and before anybody is enrolled');
});

test('5.12.279: a customer already scanned on this POS goes on the order at once; the server is quicker for the rest', () => {
  const store = read('src/store/index.js');
  assert.match(store, /const remembered = scannedCustomers\.get\(key\);\n    if \(remembered\) \{\n      put\(remembered\);/);
  assert.match(store, /if \(scannedCustomers\.size > 500\)/, 'memory only, bounded');
  assert.doesNotMatch(store, /localStorage\.setItem\([^)]*scannedCustomers/, 'never kept on the device');
  const fn = read('supabase/functions/loyalty-member-lookup/index.ts');
  const quick = fn.slice(fn.indexOf("// ── 5.12.279: the quick answer"), fn.indexOf('// ── Resolve company'));
  assert.match(quick, /await Promise\.all\(\[\n\s+opsAdmin\.from\('customers'\)[\s\S]*checkLoyaltyAuthority\(\{[\s\S]*modeOverride: 'enforce'/, 'the customer, the authority check and the settings are read together');
  assert.match(quick, /\.eq\('org_id', org\)/, 'the customer read stays fenced to the venue organisation');
  assert.match(quick, /if \(!gate\.allow\) \{/, 'a caller without authority still gets only the limited reply');
  assert.ok(quick.indexOf('if (!gate.allow)') < quick.indexOf("found: true, view: 'identity'"));
  assert.doesNotMatch(quick, /ensureMembership/, 'nobody is enrolled by a scan');
});

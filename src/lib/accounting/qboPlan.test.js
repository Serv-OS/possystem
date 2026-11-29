// QuickBooks slice 1 (5.12.131): the pure rules of Connect and Setup, and the token seal.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authorizeUrl, keysFor, mayConnect, safeReturnUrl, tokenTimes, accessFresh, faultWords, cleanMapping, fillFromMade,
  accountsToMake, setupGaps, suggestLocation, locationNameFor, validAccountName, publicConnection, sameCompany, companyClaim, apiBase,
  ACCOUNT_ROLES, makeableAccounts, dailyLines, jeLine, bankCsv,
  tenderDefault, resolverMapping, salesAccountFor, closeDateOf, mayPostDate, currencyGap, methodLabel, sandboxCurrencyNote,
} from '../../../supabase/functions/_shared/qboPlan.js';
import { tokenKey, sealToken, openToken } from '../../../supabase/functions/_shared/qboCrypto.js';

const acct = (id, name, type, active = true) => ({ id, name, fullName: name, type, sub: null, number: null, active });
const ACCOUNTS = [
  acct('1', 'ServOS Takings Clearing', 'Other Current Asset'),
  acct('2', 'ServOS Tips Payable', 'Other Current Liability'),
  acct('3', 'Checking', 'Bank'),
  acct('4', 'Sales', 'Income'),
  acct('5', 'Old clearing', 'Other Current Asset', false),
  acct('6', 'Card Fees', 'Expense'),
];

test('authorize URL: Intuit\'s parameters, spaces as %20, exact redirect', () => {
  const u = authorizeUrl('CID', 'https://x.supabase.co/functions/v1/qbo-connect', 's.t', 'com.intuit.quickbooks.accounting openid');
  assert.ok(u.startsWith('https://appcenter.intuit.com/connect/oauth2?'));
  assert.match(u, /client_id=CID/);
  assert.match(u, /response_type=code/);
  assert.match(u, /scope=com\.intuit\.quickbooks\.accounting%20openid/);
  assert.match(u, /redirect_uri=https%3A%2F%2Fx\.supabase\.co%2Ffunctions%2Fv1%2Fqbo-connect/);
  assert.ok(!u.includes('+'));
});

test('keys and who may connect: any account may connect a test company (5.12.133), nothing without the token key', () => {
  const env = (m) => (n) => m[n] || '';
  const both = keysFor(env({ QBO_CLIENT_ID: 'a', QBO_CLIENT_SECRET: 'b', QBO_SANDBOX_CLIENT_ID: 'c', QBO_SANDBOX_CLIENT_SECRET: 'd' }));
  assert.ok(both.production && both.sandbox);
  const half = keysFor(env({ QBO_CLIENT_ID: 'a' }));
  assert.equal(half.production, null, 'an id without its secret is not a key');
  assert.equal(mayConnect('sandbox', both, false, true).ok, true, 'an owner may connect a test company');
  assert.equal(mayConnect('sandbox', both, true, true).ok, true);
  assert.equal(mayConnect('production', both, false, true).ok, true);
  assert.equal(mayConnect('production', both, true, false).ok, false, 'no QBO_TOKEN_KEY: refused');
  assert.equal(mayConnect('production', half, true, true).ok, false);
  assert.equal(mayConnect('staging', both, true, true).ok, false);
});

test('return address: ServOS pages only', () => {
  const fb = 'https://app.serv-os.app/?mode=office';
  assert.equal(safeReturnUrl('https://dev.serv-os.app/?mode=office&s=quickbooks', fb), 'https://dev.serv-os.app/?mode=office&s=quickbooks');
  assert.equal(safeReturnUrl('https://evil.example/?x', fb), fb);
  assert.equal(safeReturnUrl('https://serv-os.app.evil.example/', fb), fb);
  assert.equal(safeReturnUrl('javascript:alert(1)', fb), fb);
  assert.equal(safeReturnUrl('http://localhost:5173/?mode=office', fb), 'http://localhost:5173/?mode=office');
  assert.equal(safeReturnUrl('', fb), fb);
});

test('token times from Intuit\'s reply; fresh means more than 5 minutes left', () => {
  const now = Date.parse('2026-11-28T12:00:00Z');
  const t = tokenTimes({ expires_in: 3600, x_refresh_token_expires_in: 8640000, x_refresh_token_hard_expires_in: 157680000 }, now);
  assert.equal(t.access_expires_at, '2026-11-28T13:00:00.000Z');
  assert.equal(t.refresh_expires_at, new Date(now + 8640000e3).toISOString());
  assert.ok(t.refresh_hard_expires_at);
  assert.equal(tokenTimes({}, now).refresh_expires_at, null);
  assert.equal(accessFresh('2026-11-28T12:06:00Z', now), true);
  assert.equal(accessFresh('2026-11-28T12:04:00Z', now), false);
  assert.equal(accessFresh(null, now), false);
});

test('Fault in plain words, even inside a 200', () => {
  assert.equal(faultWords({ Account: {} }), null);
  const dup = faultWords({ Fault: { type: 'ValidationFault', Error: [{ code: '6240', Message: 'Duplicate Name Exists Error', Detail: 'The name supplied already exists.' }] } });
  assert.equal(dup.code, '6240');
  assert.match(dup.message, /already has something with that name/);
  const other = faultWords({ Fault: { Error: [{ code: '999', Message: 'Odd', Detail: 'Thing' }] } });
  assert.equal(other.message, 'Odd: Thing');
  assert.ok(faultWords({ QueryResponse: { Fault: { Error: [{ code: '100', Message: 'x' }] } } }));
});

test('cleanMapping: ids only, active, the right account type; categories need Income', () => {
  const { mapping, errors } = cleanMapping({
    accounts: { takingsClearing: '1', tipsPayable: '4', cardFees: '6', discounts: '99', payoutBank: '3', otherSales: '4' },
    tenders: { card: '3', cash: '5', gift_card: '2' },
    categories: { cat_food: '4', cat_beer: '6', 'bad id!': '4' },
  }, ACCOUNTS, { cat_beer: 'Beer' });
  assert.deepEqual(mapping.accounts, { cardFees: '6', payoutBank: '3', otherSales: '4' }, 'an old role key (takings clearing) is dropped');
  assert.deepEqual(mapping.tenders, { card: '3', gift_card: '2' });
  assert.deepEqual(mapping.categories, { cat_food: '4' });
  assert.equal(errors.length, 5);
  assert.ok(errors.some((e) => /Tips owed to staff: Sales is an Income account/.test(e)));
  assert.ok(errors.some((e) => /Discounts: that account is not in QuickBooks/.test(e)));
  assert.ok(errors.some((e) => /Cash: Old clearing is inactive/.test(e)));
  assert.ok(errors.some((e) => /Beer: Card Fees is an Expense account; sales need an Income account/.test(e)));
  assert.ok(errors.some((e) => /sales category is not valid/.test(e)));
});

test('fillFromMade never changes a chosen row; payments land on their kind\'s account', () => {
  const made = { tipsPayable: '11', giftCards: '12', deposits: '13', cardFees: '14', discounts: '15', cardClearing: '16', cashClearing: '17', 'clear:doordash': '18' };
  const out = fillFromMade({ accounts: { tipsPayable: '1' }, tenders: { card: '3' }, categories: { c1: '9' } }, made,
    { card: 'card', cash: 'cash', gift_card: 'gift_card', deposit: 'deposit', unallocated: 'unallocated', doordash: 'other' });
  assert.equal(out.accounts.tipsPayable, '1', 'kept');
  assert.equal(out.accounts.giftCards, '12');
  assert.equal(out.accounts.payoutBank, undefined, 'the bank is chosen, never made');
  assert.equal(out.tenders.card, '3', 'kept');
  assert.equal(out.tenders.cash, '17');
  assert.equal(out.tenders.gift_card, '12', 'a gift card used is paid from the gift card liability');
  assert.equal(out.tenders.deposit, '13');
  assert.equal(out.tenders.unallocated, '16', 'older split bills: card clearing');
  assert.equal(out.tenders.doordash, '18', 'a delivery partner has its own clearing');
  assert.deepEqual(out.categories, { c1: '9' });
});

test('accounts ServOS makes: Intuit\'s type strings, safe names, card and cash clearing always, a clearing per partner', () => {
  const list = accountsToMake({ card: 'card', uber_eats: 'other', 'A: "odd"': 'other' });
  const keys = list.map((a) => a.key);
  for (const r of ACCOUNT_ROLES) assert.equal(keys.includes(r.key), r.make !== false, r.key);
  assert.ok(keys.includes('cardClearing') && keys.includes('cashClearing'));
  assert.equal(list.find((a) => a.key === 'clear:uber_eats').name, 'ServOS Uber Eats Clearing');
  assert.equal(tenderDefault('doordash', 'other').name, 'ServOS DoorDash Clearing');
  assert.equal(tenderDefault('visa', 'card').key, 'cardClearing');
  assert.equal(methodLabel('uber_eats'), 'Uber Eats');
  for (const a of list) {
    assert.ok(validAccountName(a.name), a.name);
    assert.ok(['Other Current Asset', 'Other Current Liability', 'Expense', 'Income', 'Cost of Goods Sold'].includes(a.type), a.type);
    assert.ok(a.sub, `${a.key} has a sub type`);
  }
  assert.equal(makeableAccounts().length, ACCOUNT_ROLES.filter((r) => r.make !== false).length + 4, 'the roles, Purchases, Stock on hand, card and cash clearing');
  assert.equal(validAccountName('A: B'), false);
  assert.equal(validAccountName('x'.repeat(101)), false);
  assert.equal(validAccountName('Say "hi"'), false);
});

test('setupGaps: connect first, the Location only when Track locations is on, every payment method', () => {
  assert.deepEqual(setupGaps(null, []), ['Connect this site to a QuickBooks company.']);
  const full = { accounts: Object.fromEntries(ACCOUNT_ROLES.map((r) => [r.key, '1'])), tenders: { card: '3', cash: '3' } };
  assert.deepEqual(setupGaps({ connection_id: 'c', mapping: full }, ['card', 'cash'], { trackLocations: false }), []);
  const g = setupGaps({ connection_id: 'c', mapping: full }, ['card', 'cash', 'gift_card'], { trackLocations: true });
  assert.deepEqual(g, ['Choose this site\'s QuickBooks Location.', 'Choose where gift card payments go.']);
  const noBank = { ...full, accounts: { ...full.accounts, payoutBank: '' } };
  assert.deepEqual(setupGaps({ connection_id: 'c', mapping: noBank }, ['card'], {}), ['Choose the bank account Adyen pays into.']);
});

test('D1: a GBP site never posts to a USD company (Provo on the test company, 29 Nov)', () => {
  const full = { accounts: Object.fromEntries(ACCOUNT_ROLES.map((r) => [r.key, '1'])), tenders: { card: '3' } };
  const g = setupGaps({ connection_id: 'c', mapping: full }, ['card'], {}, { siteCurrency: 'GBP', homeCurrency: 'USD' });
  assert.equal(g.length, 1);
  assert.match(g[0], /This site takes GBP, but this QuickBooks company keeps its books in USD/);
  assert.deepEqual(setupGaps({ connection_id: 'c', mapping: full }, ['card'], {}, { siteCurrency: 'GBP', homeCurrency: 'USD', sandbox: true }), [], 'a TEST company takes it (Peter, 29 Nov)');
  assert.match(sandboxCurrencyNote({ siteCurrency: 'GBP', homeCurrency: 'USD', sandbox: true }), /Test company only: this site takes GBP/);
  assert.equal(sandboxCurrencyNote({ siteCurrency: 'GBP', homeCurrency: 'USD', sandbox: false }), null);
  assert.equal(currencyGap('usd', 'USD'), null);
  assert.equal(currencyGap(null, 'USD'), null, 'unknown currency is not a refusal on its own');
});

test('D1: a second site on the company needs Track locations (QuickBooks will not let ServOS switch it on)', () => {
  const full = { accounts: Object.fromEntries(ACCOUNT_ROLES.map((r) => [r.key, '1'])), tenders: {} };
  assert.deepEqual(setupGaps({ connection_id: 'c', mapping: full }, [], { trackLocations: false }, { sharedSites: 0 }), []);
  const g = setupGaps({ connection_id: 'c', mapping: full }, [], { trackLocations: false }, { sharedSites: 1 });
  assert.equal(g.length, 1);
  assert.match(g[0], /gear icon, Account and settings, Advanced, Categories, switch on Track locations/);
});

test('D1: closed books are refused by ServOS (test 11: QuickBooks lets them through)', () => {
  assert.equal(closeDateOf({ bookCloseDate: '1900-01-01' }), null, 'Intuit\'s "no close date"');
  assert.equal(closeDateOf({}), null);
  assert.equal(closeDateOf({ bookCloseDate: '2026-11-22' }), '2026-11-22');
  assert.equal(mayPostDate('2026-11-22', { bookCloseDate: '2026-11-22' }).ok, false, 'the close date itself is closed');
  assert.match(mayPostDate('2026-10-30', { bookCloseDate: '2026-11-22' }).why, /closed up to 2026-11-22/);
  assert.equal(mayPostDate('2026-11-23', { bookCloseDate: '2026-11-22' }).ok, true);
  assert.equal(mayPostDate('2026-01-01', {}).ok, true);
});

test('D1: sales by category: a category\'s account becomes its group; anything else posts to Sales (everything else)', () => {
  const m = { accounts: { otherSales: '50' }, categories: { food: '41', beer: '42', bad: 'x1' } };
  assert.deepEqual(resolverMapping(m), { categoryGroups: { food: 'a41', beer: 'a42' } });
  assert.equal(salesAccountFor('a41', m), '41');
  assert.equal(salesAccountFor('other', m), '50');
  assert.equal(salesAccountFor('hot-drinks', m), '50', 'Menu Manager accounting group text with no account');
  assert.equal(salesAccountFor('a', m), '50');
});

test('Location: matched by name, else the site\'s name made safe', () => {
  const deps = [{ id: '1', name: 'Sandy', fullName: 'Sandy', active: true }, { id: '2', name: 'Provo', fullName: 'Utah:Provo', active: true }, { id: '3', name: 'SLC', fullName: 'SLC', active: false }];
  assert.equal(suggestLocation('sandy', deps).id, '1');
  assert.equal(suggestLocation('Provo', deps).id, '2');
  assert.equal(suggestLocation('SLC', deps), null, 'inactive never suggested');
  assert.equal(locationNameFor('Mozz: Daybreak "UT"'), 'Mozz Daybreak UT');
  assert.equal(locationNameFor(''), 'ServOS site');
});

test('publicConnection never carries a token; one QuickBooks company per ServOS customer', () => {
  const row = { id: 'c1', realm_id: '9341', environment: 'sandbox', company_name: 'Mozz test', access_token_enc: 'v1.x.y', refresh_token_enc: 'v1.x.z', created_at: '2026-11-28T00:00:00Z', refresh_expires_at: '2027-03-08T00:00:00Z' };
  const p = publicConnection(row, Date.parse('2026-11-28T00:00:00Z'));
  assert.equal(JSON.stringify(p).includes('v1.'), false);
  assert.equal(p.sandbox, true);
  assert.equal(p.signInDaysLeft, 100);
  assert.equal(p.openUrl, null);
  assert.equal(sameCompany('a', 'a'), true);
  assert.equal(sameCompany('a', 'b'), false);
  assert.equal(sameCompany(null, 'b'), true);
  assert.equal(companyClaim('sandbox', 'orgA', 'orgB'), 'move', 'a test company moves to the customer connecting it');
  assert.equal(companyClaim('production', 'orgA', 'orgB'), 'refuse', 'a live company is never shared');
  assert.equal(companyClaim('production', 'orgA', 'orgA'), 'same');
  assert.equal(companyClaim('sandbox', null, 'orgB'), 'same');
  assert.equal(apiBase('sandbox'), 'https://sandbox-quickbooks.api.intuit.com');
  assert.equal(apiBase('production'), 'https://quickbooks.api.intuit.com');
});

test('token seal: AES-GCM round trip, a new IV each time, the wrong key refused', async () => {
  const b64 = (u8) => btoa(String.fromCharCode(...u8));
  const raw = b64(new Uint8Array(32).map((_, i) => i));
  const key = await tokenKey(raw);
  assert.ok(key);
  const a = await sealToken(key, 'refresh-123');
  const b = await sealToken(key, 'refresh-123');
  assert.notEqual(a, b);
  assert.ok(!a.includes('refresh-123'));
  assert.equal(await openToken(key, a), 'refresh-123');
  const other = await tokenKey(b64(new Uint8Array(32).fill(7)));
  await assert.rejects(() => openToken(other, a), /could not be opened/);
  assert.equal(await tokenKey('short'), null);
  assert.equal(await tokenKey(''), null);
  await assert.rejects(() => sealToken(null, 'x'), /QBO_TOKEN_KEY/);
});

test('US model test day (5.12.134): balances to the cent, card clearing is the balancing debit; bank line file', () => {
  const d = dailyLines();
  const cr = d.credits.reduce((s, c) => s + c[1], 0);
  const dr = d.debits.reduce((s, c) => s + c[1], 0);
  assert.equal(Math.round((cr - dr) * 100), 0);
  assert.equal(d.card, 3040.15);
  assert.ok(d.debits.some((x) => x[0] === 'card' && x[1] === d.card));
  const l = jeLine(10.005, 'Debit', '7', 'x', '3');
  assert.equal(l.JournalEntryLineDetail.DepartmentRef.value, '3');
  assert.equal(jeLine(1, 'Credit', '7', 'x', null).JournalEntryLineDetail.DepartmentRef, undefined);
  assert.equal(bankCsv([{ date: '2026-11-28', desc: 'ADYEN, PAYOUT', amount: 2994.55 }]), 'Date,Description,Amount\n11/28/2026,ADYEN  PAYOUT,2994.55\n');
});

test('D5: Supplier bills choices survive Save and Make the ServOS accounts', () => {
  const accts = [acct('90', 'ServOS Purchases', 'Cost of Goods Sold'), acct('91', 'Food Cost', 'Cost of Goods Sold'), acct('92', 'Stock', 'Other Current Asset'), acct('4', 'Sales', 'Income')];
  const { mapping, errors } = cleanMapping({ bills: { purchases: '90', inventory: '92', categories: { 'c-food': '91', 'c-bad': '4' } } }, accts, { 'stock:c-bad': 'Beer' });
  assert.deepEqual(mapping.bills, { purchases: '90', inventory: '92', categories: { 'c-food': '91' } });
  assert.ok(errors.some((e) => /Beer: Sales is an Income account; costs need a Cost of Goods Sold or Expense account/.test(e)));
  const filled = fillFromMade({ bills: { categories: { 'c-food': '91' } } }, { purchases: '95', inventory: '96' }, {});
  assert.deepEqual(filled.bills, { categories: { 'c-food': '91' }, purchases: '95', inventory: '96' });
  const kept = fillFromMade({ bills: { purchases: '90', categories: {} } }, { purchases: '95' }, {});
  assert.equal(kept.bills.purchases, '90', 'a chosen Purchases account is never changed');
});

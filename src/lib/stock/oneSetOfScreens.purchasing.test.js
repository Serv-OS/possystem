// src/lib/stock/oneSetOfScreens.purchasing.test.js
//
// 5.12.318 (Peter, 16 Dec 2026: "we need all functions available across all companies even if it's a single
// site"): Suppliers and purchasing are ONE set of screens. This file holds the area to it:
//   1. nothing is hidden or refused because a company has one site, unless it truly needs a second one: every
//      place that asks is on the list below, with its reason, and a new one fails here;
//   2. everything the older one site screens could do is in the company screens (the lose nothing list);
//   3. the words and the saves for one site: the supplier's one row out of two, delivery days, the send step
//      and its approval, the lists of several statuses.
// Which screen opens, and that each one draws in words for one site: oneSiteIdentityPurchasing.test.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  supplierTabs, SUPPLIER_TABS, tabOrDefault, oneSiteRow, oneSiteDraft, oneSitePayload, oneSitePatch, newOneSiteSupplier,
  changeWhat, exportPriceRows, contactLine,
} from './supplierListRules.js';
import {
  ONE_SITE_WORDS, PAD_WORDS, oneSiteApprovalWords, oneSiteSaid, pageOfStatuses, byOrderedAt, OPEN_ORDER_STATUSES, linesWords,
} from './purchasingWords.js';

const BO = new URL('../../backoffice/sections/', import.meta.url);
const read = (f) => fs.readFileSync(new URL(f, BO), 'utf8');
const code = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').map((l) => l.replace(/(^|[^:'"`])\/\/.*$/, '$1')).join('\n');

// the older one site screens: only a scope that could not be read opens them whole
const OLD = new Set(['stock/suppliers/SuppliersSplit.jsx', 'purchasing/PriceChangesSite.jsx', 'purchasing/InvoicesSite.jsx', 'purchasing/PurchaseOrdersSite.jsx']);
const inDir = (d) => fs.readdirSync(new URL(d, BO)).filter((f) => /\.jsx?$/.test(f)).map((f) => `${d}${f}`);
const FILES = ['Suppliers.jsx', 'PurchaseOrders.jsx', 'Invoices.jsx', 'PriceChanges.jsx', 'OrderPad.jsx', ...inDir('purchasing/'), ...inDir('stock/suppliers/')];

// ── 1. what still asks for a second site, and why ───────────────────────────────────────────────

const SITE_NAME = 'a column, a label or a picker that names sites: with one there is nothing to tell apart';
const ALLOWED = [
  ['purchasing/Budgets.jsx', ['<Th>Site</Th>', '<Td strong>{sc.siteName'], SITE_NAME],
  ['purchasing/Budgets.jsx', ['<tr>'], 'the Company default row: with one site it is the same budget twice'],
  ['purchasing/DueToOrder.jsx', ['<Th>Site</Th>', '<Td strong>{r.site_name'], SITE_NAME],
  ['purchasing/Credits.jsx', ['<Th>Site</Th>', '<Td strong>{r.site_name'], SITE_NAME],
  ['purchasing/CreditRequestModal.jsx', ['<Field label="Site">'], 'the one site is chosen already'],
  ['purchasing/Forecast.jsx', ['editor && hist && Number(hist.own_days) < 28'], 'borrowing another site\'s sales needs another site'],
  ['purchasing/StockDeliveries.jsx', ['<Th>Site</Th>', '<Td strong>{r.site_name'], SITE_NAME],
  ['purchasing/StockDeliveries.jsx', ['!loading && board.rows.kitchen.length'], 'a central kitchen sends to another site'],
  ['purchasing/InvoiceInbox.jsx', ['<Th>Where</Th>', '<Th>Which site?</Th>', '<Td grey>{placedWords(r)}</Td>', '<Td>'], 'every file is for the one site: nothing to place'],
  ['purchasing/InvoicesCompany.jsx', ['<Th>Site</Th>', '<Td>{r.site_name || sc.siteName(r.location_id)}'], SITE_NAME],
  ['purchasing/InvoicesCompany.jsx', ['<Th> </Th>}</tr>', '<Td right>{editor && !locked'], 'splitting an invoice across sites needs a second site'],
  ['purchasing/OrdersCompany.jsx', ['<Th>Site</Th>', '<Td strong>{r.site_name'], SITE_NAME],
  ['purchasing/OrdersCompany.jsx', ["sc.canEditCompany('purchasing');"], 'Send anyway is head office passing over a site\'s manager; with one site Approve does the same at any time'],
  ['purchasing/OrderDetailPane.jsx', ["sc.canEditCompany('purchasing');"], 'Send anyway, as on the list'],
  ['purchasing/SupplierPricesTab.jsx', ['<Th>Site</Th>', '<Td>{r.site_name'], SITE_NAME],
  ['purchasing/SupplierPricesTab.jsx', ["sc.canEditCompany('purchasing');", '<Th> </Th>}</tr>', '<Td right>{editor && r.location_id'], 'Make this the company price: with one site there is one price'],
  ['stock/suppliers/SupplierList.jsx', ['<Th>Can order</Th>', '<Td>{canOrderText('], 'which sites can order: there is one (a supplier it cannot order from says so)'],
  ['stock/suppliers/SupplierList.jsx', ['('], 'the many sites Add supplier; one site has AddSupplierOneSite beside it'],
  ['stock/suppliers/SupplierPage.jsx', ['!!(detail?.local'], 'local to one of the sites: every supplier of a one site company is'],
  ['stock/suppliers/SupplierPage.jsx', ['<SupplierOrderRulesTab'], 'the grid of sites; one site has SupplierDeliveryDaysTab beside it, the same save'],
  ['stock/suppliers/SupplierItemsTab.jsx', ['<label', '<select'], 'Show prices for: the list is always the one site\'s'],
  ['stock/suppliers/SupplierItemsTab.jsx', ['<Pill tone="warn"', 'row.next_price'], 'the Paused column and the one next price say it'],
  ['stock/suppliers/DeliveryExceptionsPanel.jsx', ['('], 'a day off for one of the sites: with one it is a day off for every supplier'],
  ['stock/suppliers/StandingOrdersPanel.jsx', ['<Field label="Site">'], 'the one site is chosen already'],
  ['OrderPad.jsx', ['!siteId) return (<>'], 'Which site? and Order for many sites'],
  ['OrderPad.jsx', ['s?.approval_limit == null', 'supplierCount > 1'], 'words only'],
];

test('nothing is hidden or refused for a company with one site but what needs a second site', () => {
  const used = new Set();
  // the two shapes a thing is hidden with: !one && X, X && !one && Y, sc.multi && X (many is OrderPad's sc.multi)
  const HIDE = /(?:!one|!many|\bsc\.multi)\s*&&\s*/g;
  for (const f of FILES) {
    const src = code(read(f));
    for (const m of src.matchAll(HIDE)) {
      const after = src.slice(m.index + m[0].length, m.index + m[0].length + 160);
      const hit = ALLOWED.findIndex(([file, bits]) => file === f && bits.some((b) => (b === '(' ? after.startsWith('(') : after.split('\n')[0].startsWith(b) || (b.endsWith('</tr>') && after.startsWith(b)))));
      assert.ok(hit >= 0, `${f}: hidden with one site and not on the list: ${after.split('\n')[0].slice(0, 110)}`);
      used.add(hit);
    }
    // no early way out of a screen, and no greyed button, because there is one site
    if (f !== 'OrderPad.jsx') assert.doesNotMatch(src, /if \((?:!sc\.multi|one)\) return/, `${f}: a screen refuses one site`);
    assert.doesNotMatch(src, /disabled=\{[^}]*(?:\bone\b|sc\.multi)/, `${f}: a button greyed for one site`);
  }
  ALLOWED.forEach((a, i) => assert.ok(used.has(i) && a[2].length > 4, `no longer there, take it off the list: ${a[0]} ${a[1][0]}`));
  // Send to Xero is the one thing behind a connection, not a number of sites
  assert.match(read('purchasing/InvoicesCompany.jsx'), /\{\(!one \|\| xeroOn\) && <Btn [^\n]*onClick=\{sendXero\}>Send to Xero<\/Btn>\}/);
});

// ── 2. lose nothing: what each older screen could do, and where it is now ─────────────────────────

const HAS = {
  'Suppliers: the list, search, who to call, add everything about a supplier in one go': ['stock/suppliers/SupplierList.jsx', 'placeholder="Search suppliers…"', 'contactLine(row)', '<AddSupplierOneSite '],
  'Suppliers: the form (delivery days and order by time, account number, minimum, terms, comments, agreed prices)': ['stock/suppliers/AddSupplierOneSite.jsx',
    "box('name'", "box('contact_name'", "box('phone'", "box('email'", "box('account_number'", "box('payment_terms_days'", "box('min_order_value'", '<DayPicker', 'type="time"', 'form.notes', 'Accept price changes from this supplier', 'An invoice above it raises a credit request.'],
  'Suppliers: change it all on one page, archive and bring back': ['stock/suppliers/SupplierDetailsTab.jsx', "own('account_number'", "own('cc_emails'", "own('approval_limit'", 'Archive</Btn>', 'Bring it back</Btn>'],
  'Suppliers: delivery days with one order by time for all': ['stock/suppliers/SupplierDeliveryDaysTab.jsx', '<DayPicker', 'Use for every delivery day', 'stockApi.saveOrderRules('],
  'Orders: work queue first, search, new order, receive with no order, shop buy, lines': ['purchasing/OrdersCompany.jsx', "useState(one ? 'open' : 'all')", 'Search reference or supplier', '+ New order', '<ReceiveNoOrder />', 'linesWords(lineCounts[r.id])', '<PurchaseOrdersSite ', '<ReceivePanel '],
  'Orders: one order: change, send, mark sent, resend, date, accept, cancel, invoice, tax, pack, received': ['purchasing/OrderDetailPane.jsx', 'Change order</Btn>', 'Send to supplier</Btn>', 'Mark sent</Btn>', 'Resend to supplier</Btn>',
    'setPOExpectedDate(', 'Accept delivery</Btn>', 'Cancel order</Btn>', 'attachInvoiceToPO(', '{tw.Tax} {moneyWords(tax, symbol)}', 'l.pack_qty', 'Received into stock, costs updated.', 'It is still open.'],
  'Orders: the order form: every item of the supplier, filters, suggested packs, any item with its pack typed': ['purchasing/PurchaseOrdersSite.jsx', '<SupplierItemTable ', 'Below par only', 'On this order only', 'r.suggestedPacks', 'Show all items, not just', '<ItemPicker ', 'unlistedLineCheck(', 'relineForSupplier(', 'sendNow(false)'],
  'Invoices: scan and post, what is posted, the Xero mark and its link': ['purchasing/InvoicesCompany.jsx', '<InvoicesSite ', 'Scan or upload an invoice</Btn>', '>In Xero</a>', 'Not posted</span>', 'Retry Xero'],
  'Invoices: the review itself': ['purchasing/InvoicesSite.jsx', 'Match at least one line', 'findDuplicateInvoice(', 'receivedOrdersOverlapping(', 'Lands in', 'This invoice reads in'],
  'Price changes: the cost of each product, the report': ['purchasing/PriceChangesCompany.jsx', '<PriceChangesSite ', "label: 'Cost per unit'"],
  'Order pad: cover, busiest days, use, par, what is on order, the late orders, no supplier, fill, filters, one supplier or another': ['OrderPad.jsx', 'covers {r.effCover}d', 'busiest {', 'No delivery schedule: default', 'on order</div>', 'more than a week past due',
    'have no supplier. Add one', 'Fill from forecast', 'Only what needs ordering', 'setSupplierOverride(', 'minOf={(sid) => supById[sid]?.minOrderValue}'],
};
for (const [what, [f, ...bits]] of Object.entries(HAS)) {
  test(`kept: ${what}`, () => { const src = read(f); for (const b of bits) assert.ok(src.includes(b), `${f}: ${b}`); });
}

test('one way to send and one way to cancel: an order over its approval limit waits, whichever button is pressed', () => {
  const act = read('purchasing/orderActions.js');
  assert.ok(act.indexOf('stockApi.submitOrder(id)') < act.indexOf('sendOrderEmail(id, locationId)'), 'the database decides before the email');
  for (const f of ['purchasing/PurchaseOrdersSite.jsx', 'purchasing/OrderDetailPane.jsx']) {
    const src = code(read(f));
    assert.match(src, /submitAndSend\(\{/, f);
    assert.doesNotMatch(src, /setPOStatus|status: 'SENT'|save\('SENT'\)/, `${f}: never marked sent around the rules`);
    assert.match(src, /cancelOrder\(\{/, f);
  }
  // an order waiting for approval is cancelled through its approval, or the order by time would still send it
  assert.match(act, /held \? await stockApi\.decideOrder\(poId, 'cancel'\) : await setPOStatus\(poId, 'CANCELLED', locationId\)/);
});

// ── 3. the words and the saves for one site ───────────────────────────────────────────────────

const DETAIL = {
  row_version: 4,
  supplier: { id: 'c1', name: 'Fresh Dairy', email: 'old@example.com', notes: 'old note', min_order_value: null, delivery_fee: 5, order_method: 'email', accepts_price_changes: true },
  sites: [{ location_id: 'a', site_supplier_id: 's1', can_order: true, link_row_version: 2, account_number: 'AC1', email: 'orders@example.com', cc_emails: ['chef@example.com'], min_order_value: 50, delivery_fee: 5, approval_limit: null, notes: 'Ring the bell' }],
};

test('tabs: one site has no Sites tab; a link to it lands on Details', () => {
  assert.deepEqual(supplierTabs(false).map((t) => t.label), ['Details', 'Delivery days', 'Items', 'Changes']);
  assert.equal(supplierTabs(true), SUPPLIER_TABS);
  assert.deepEqual([tabOrDefault('sites', false), tabOrDefault('order rules', false), tabOrDefault(null, false)], ['details', 'rules', 'details']);
  assert.deepEqual([tabOrDefault('sites'), tabOrDefault(null)], ['sites', 'sites'], '2 or more sites as before');
});

test('one supplier out of two rows: the values orders use show, never the company\'s old copy', () => {
  const r = oneSiteRow(DETAIL, 'a');
  assert.deepEqual([r.email, r.notes, r.min_order_value, r.account_number, r.can_order], ['orders@example.com', 'Ring the bell', 50, 'AC1', true]);
  assert.equal(oneSiteRow({ ...DETAIL, sites: [{ ...DETAIL.sites[0], email: null }] }, 'a').email, null, 'a site with no email has none: the old copy is not where orders go');
  const none = oneSiteRow({ ...DETAIL, sites: [] }, 'a');
  assert.deepEqual([none.link, none.can_order, none.name], [null, false, 'Fresh Dairy'], 'switched off: the company fields still show');
});

test('a save writes both rows, and only what changed at the site', () => {
  const row = oneSiteRow(DETAIL, 'a');
  const form = oneSiteDraft(row);
  const same = oneSitePayload(form, row);
  assert.deepEqual([same.ok, same.site, same.approval], [true, {}, undefined], 'nothing typed: nothing for the site');
  assert.equal(same.supplier.email, 'orders@example.com', 'the company copy catches up');
  const p = oneSitePayload({ ...form, email: 'new@example.com', account_number: ' AC2 ', cc_emails: '', approval_limit: '250', min_order_value: '50.00', notes: 'ring the bell' }, row);
  assert.deepEqual(p.site, { email: 'new@example.com', notes: 'ring the bell', account_number: 'AC2', cc_emails: null });
  assert.equal(p.approval, 250);
  assert.equal(oneSitePayload({ ...oneSiteDraft({ ...row, approval_limit: 250 }), approval_limit: '' }, { ...row, approval_limit: 250 }).approval, null, 'emptied: no limit');
  assert.match(oneSitePayload({ ...form, cc_emails: 'nope' }, row).error, /is not an email/);
  assert.match(oneSitePayload({ ...form, approval_limit: 'lots' }, row).error, /^The approval limit must be an amount/);
  // comments nobody could read are never written over
  const unread = oneSiteRow({ ...DETAIL, sites: [DETAIL.sites[0]].map(({ notes, ...x }) => x) }, 'a'); // eslint-disable-line no-unused-vars
  assert.deepEqual(oneSitePayload(oneSiteDraft(unread), unread).site, {});
  assert.deepEqual(oneSitePatch({ email: 'A@example.com' }, { email: 'a@example.com' }), {}, 'the same address in capitals is no change');
});

test('a new supplier goes in one save with its site, its days and its order by time', () => {
  const d = { ...oneSiteDraft(null), name: 'Green Veg', account_number: 'V9', min_order_value: '40', delivery_days: ['tue', 'fri'], cutoff_time: '15:00' };
  const r = newOneSiteSupplier(d, 'a');
  assert.equal(r.ok, true);
  assert.equal(r.supplier.location_id, 'a');
  assert.deepEqual(r.supplier.site, { account_number: 'V9', email: null, min_order_value: 40, delivery_fee: null, notes: null, delivery_days: ['tue', 'fri'], cutoff_time: '15:00' });
  assert.ok(!('delivery_time' in r.supplier), 'only sent when typed (an older database has no such field)');
  assert.match(newOneSiteSupplier({ ...d, name: ' ' }, 'a').error, /name/);
  assert.match(newOneSiteSupplier({ ...d, cutoff_time: '4pm' }, 'a').error, /such as 16:00/);
  assert.match(newOneSiteSupplier({ ...d, delivery_days: [] }, 'a').error, /Pick the delivery days/);
});

test('one price: the Items tab shows and changes what the one site pays, never the company\'s old copy', () => {
  const src = read('stock/suppliers/SupplierItemsTab.jsx');
  assert.match(src, /sitePrice\(\{ \.\.\.row, pack_price: row\.company_price \}, site\.id\)/);
  assert.match(src, /stockApi\.saveSupplierItemSite\(row\.supplier_item_id, site\.id, \{ price_here: m\.value \}, here\?\.row_version \?\? null, 'purchasing'\)/);
  const out = exportPriceRows([{ item_name: 'Milk', company_price: 8, site_price: 9, sites_on: 1 }], { priceFor: 'a', siteName: () => 'Main St', one: true });
  assert.deepEqual(out.headers.map((h) => h.label).filter((l) => /price|site/i.test(l)), ['Price', 'Next price', 'Next price from']);
  assert.equal(out.rows[0].site_price, '9.00');
});

test('words: changes, the contact line, approvals, what the database says', () => {
  const at = () => 'Main St';
  assert.equal(changeWhat({ field: 'account_number', location_id: 'a' }, at, { one: true }), 'Account number/name');
  assert.equal(changeWhat({ field: 'price_here', location_id: 'a' }, at, { one: true }), 'Price');
  assert.equal(changeWhat({ field: 'pack_price' }, at), 'Company price', '2 or more sites as before');
  assert.deepEqual([contactLine({ contact_name: 'Alex', email: 'x' }), contactLine({ phone: '0100' }), contactLine({})], ['Alex', '0100', '']);
  assert.equal(oneSiteApprovalWords({ approvers: ['Jane', 'Tom'] }), 'Waiting for approval. Jane or Tom can approve it in Orders.');
  assert.match(oneSiteApprovalWords({ approvers: [], orderBy: 'Tue 14:00' }), /nobody else here can approve it\. It is sent at the order by time \(Tue 14:00\)\. To send it now, raise the approval limit/);
  assert.doesNotMatch(oneSiteApprovalWords({}), /order by time/, 'no order by time: never promised');
  assert.equal(oneSiteSaid('Over the maximum £500 for Fresh Dairy. Split the order or ask head office.'), 'Over the maximum £500 for Fresh Dairy. Split the order, or change the maximum on the supplier.');
  assert.match(oneSiteSaid('This standing order comes to £90, over the approval limit £50 for Fresh Dairy. Ask head office to set it, or order it by hand for approval.'), /Ask the owner to set it up/);
  assert.equal(oneSiteSaid('Anything else.'), 'Anything else.');
  for (const w of [...Object.values(ONE_SITE_WORDS), oneSiteApprovalWords({ approvers: ['A'] }), oneSiteApprovalWords({ orderBy: 'x' })]) {
    assert.doesNotMatch(w, /head office|area manager|\bsites?\b|[–—]|\btick|\btill\b/i, w);
  }
  assert.match(PAD_WORDS.approvalsNotice, /area manager/, '2 or more sites keep their words');
  assert.deepEqual([linesWords(1), linesWords(12), linesWords(null)], ['1 line', '12 lines', '']);
});

test('Awaiting is one list of drafts, sent and part received, page after page', async () => {
  const asked = [];
  const pages = {
    'DRAFT:null': { rows: [{ id: 'd1', ordered_at: null }], next: null },
    'SENT:null': { rows: [{ id: 's1', ordered_at: '2026-12-10' }], next: 'S2' }, 'SENT:S2': { rows: [{ id: 's2', ordered_at: '2026-12-01' }], next: null },
    'PARTIAL:null': { rows: [{ id: 'p1', ordered_at: '2026-12-12' }, { id: 'w', ordered_at: '2026-11-01', approval: { status: 'waiting' } }], next: null },
  };
  const one = async (st, after) => { asked.push(`${st}:${after}`); return { data: pages[`${st}:${after}`], error: null }; };
  const first = await pageOfStatuses(one, OPEN_ORDER_STATUSES, null, byOrderedAt);
  assert.deepEqual(first.data.rows.map((r) => r.id), ['w', 'd1', 'p1', 's1'], 'waiting first, then not sent yet, then the newest');
  assert.deepEqual(first.data.next, { SENT: 'S2' });
  const second = await pageOfStatuses(one, OPEN_ORDER_STATUSES, first.data.next, byOrderedAt);
  assert.deepEqual([second.data.rows.map((r) => r.id), second.data.next], [['s2'], null]);
  assert.equal(asked.length, 4, 'a finished status is not asked again');
  const bad = await pageOfStatuses(async (st) => (st === 'SENT' ? { error: new Error('no') } : { data: { rows: [], next: null } }), OPEN_ORDER_STATUSES);
  assert.equal(bad.error.message, 'no', 'one failed read fails the page: never a short list');
});

test('no em or en dash, and check not tick, in what this release wrote', () => {
  for (const f of ['purchasing/orderActions.js', 'purchasing/OrdersCompany.jsx', 'purchasing/OrderDetailPane.jsx', 'purchasing/InvoicesCompany.jsx', 'purchasing/InvoiceInbox.jsx',
    'stock/suppliers/AddSupplierOneSite.jsx', 'stock/suppliers/SupplierDeliveryDaysTab.jsx', 'stock/suppliers/DayPicker.jsx', 'stock/suppliers/SupplierDetailsTab.jsx']) {
    assert.doesNotMatch(read(f), /[–—]/, f);
    assert.doesNotMatch(code(read(f)), /\btick|\btill\b/i, f);
  }
});

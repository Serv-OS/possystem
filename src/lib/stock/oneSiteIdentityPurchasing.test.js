// src/lib/stock/oneSiteIdentityPurchasing.test.js
//
// Purchasing: which screen opens, and that each one draws.
//
// Until 5.12.317 this file proved that a ONE SITE company kept main's older Purchasing screens, line for line.
// 5.12.318 (Peter, 16 Dec 2026: "we need all functions available across all companies even if it's a single
// site") ended that: every company gets the company screens, and the Order pad has one path. So it now proves
// the new rule: the routers open the company screens for one site and for many, the older screens stand only
// for a scope that could not be read, the Order pad has no half of its own for one site, and every Purchasing
// screen draws its first frame for a company with one site as it does for one with many, in words for one
// site. What each older screen had, and where it is now, is in oneSetOfScreens.purchasing.test.js.
// (JSX is compiled with rolldown; the database and the store are replaced by quiet stand ins.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const SRC = new URL('../../', import.meta.url);
const at = (p) => new URL(p, SRC);
const read = (u) => fs.readFileSync(u, 'utf8');
const count = (text, part) => text.split(part).length - 1;
const fromFirstImport = (text) => { const i = text.search(/^import /m); assert.ok(i >= 0, 'the file has an import line'); return text.slice(i); };

const PAD = at('backoffice/sections/OrderPad.jsx');
const PO_SITE = at('backoffice/sections/purchasing/PurchaseOrdersSite.jsx');
const INV_SITE = at('backoffice/sections/purchasing/InvoicesSite.jsx');
const PC_SITE = at('backoffice/sections/purchasing/PriceChangesSite.jsx');
const PO_ROUTER = at('backoffice/sections/PurchaseOrders.jsx');
const INV_ROUTER = at('backoffice/sections/Invoices.jsx');
const PC_ROUTER = at('backoffice/sections/PriceChanges.jsx');

test('OrderPad: one path for every company: the number of sites only picks words and the Which site card', () => {
  const body = fromFirstImport(read(PAD));
  // the whole pad is one path: the context, the pauses, the lists, the basket rules and the submit are behind
  // no condition on the kind of company
  assert.match(body, /const \{ multi: many, siteName \} = useStockScope\(\);/);
  assert.equal(count(body, 'orderPadContext('), 1, 'one read of the context');
  assert.match(body, /if \(loc && !isMock\) \{\n {6}const pr = await stockApi\.pausedItems\(loc\);/);
  assert.equal(count(body, '<BudgetBar '), 1, 'one budget bar');
  assert.equal(count(body, 'await stockApi.submitOrder('), 1, 'one send, through the database\'s submit');
  assert.equal(count(body, 'onClick={createOrders}'), 1, 'one send button');
  for (const gone of ['sendMulti', 'oneSug', 'multiSug', 'dayPars', 'oneBudget', 'headersOne', 'minWarnings', 'd3 multi']) assert.ok(!body.includes(gone), `${gone}: the half for one site is gone`);
  // every use of `many` is a choice of words, the approval notice or the name of a site
  const uses = body.split('\n').filter((l) => /\bmany\b/.test(l.replace(/\/\/.*$/, '')) && !/setMany|const \[many|many && <OrderManySites/.test(l)).map((l) => l.trim());
  const okay = [/^const \{ multi: many/, /^function MultiBasket/, /^const rules = !many && s\?\.approval_limit == null/, /const pauseHere = \(p\) => \(many \? p/, /showToast\?\.\(/, /oneSiteSaid\(/, /^const waitWords = many/,
    /title=\{many \? `Order pad/, /pauseWords\(/, /ONE_SITE_WORDS\.approvalsNoticeBold/, /<MultiBasket /, /PAD_WORDS\.sendOrder/];
  for (const l of uses) assert.ok(okay.some((re) => re.test(l)), `only words may ask how many sites: ${l.slice(0, 120)}`);
  assert.match(body, /if \(sc\.multi && !siteId\) return \(<>/, 'only 2 or more sites have a site to pick');
  // a supplier with only delivery days and an order by time still has its next delivery and its cover
  assert.match(body, /return padNext\(sup, now, tz\) \|\| \(sup\?\.rules\?\.length \? null : nextDelivery\(\{ rules: daysRules\(sid\), nowVenue: now, tz \}\)\);/);
  assert.match(body, /coverFromRules\(\{ rules: daysRules\(sp\.supplierId\), nowVenue: buildScheduleCtx\(venueTz\), \.\.\.ctxRules\(sp\.supplierId\) \}\)/);
  assert.doesNotMatch(body, /\bnextDeliveryYmd\(|\bcoverDaysFromSchedule\(/, 'no old rule call');
  assert.doesNotMatch(body, /window\.confirm/);
});

test('the older screens import nothing from a place of their own', () => {
  for (const f of [PO_SITE, INV_SITE, PC_SITE]) {
    const t = read(f);
    const head = t.slice(0, t.search(/^import /m));
    assert.doesNotMatch(head, /[\u2013\u2014]/, `${f.pathname} comment`);
    for (const m of fromFirstImport(t).matchAll(/from '([^']+)'/g)) {
      const p = m[1];
      // the one receive panel, the two no order buttons, the basket rules and the one send step
      const sibling = f === PO_SITE && ['./ReceivePanel', './ReceiveNoOrder', './BasketRulesLine', './orderActions'].includes(p);
      assert.ok(sibling || p === 'react' || p.startsWith('../../../') || p === '../../StockScope' || /^\.\.\/[A-Za-z]/.test(p), `${f.pathname}: ${p}`);
    }
  }
});

test('the three routers: Loading, the company screen for every company, the older screen only when the scope could not be read', () => {
  for (const [u, name, site, company] of [[PO_ROUTER, 'PurchaseOrders', 'PurchaseOrdersSite', 'OrdersCompany'], [INV_ROUTER, 'Invoices', 'InvoicesSite', 'InvoicesCompany'], [PC_ROUTER, 'PriceChanges', 'PriceChangesSite', 'PriceChangesCompany']]) {
    const src = read(u);
    const body = src.slice(src.indexOf(`export default function ${name}(`));
    assert.deepEqual(body.split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('//')), [
      `export default function ${name}({ orgCtx = null, siteId = null } = {}) {`,
      'const sc = useStockScope();',
      "if (!sc.ready) return <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>;",
      'if (sc.failed) return <CompanyNotRead />;',
      `if (!sc.company) return <${site} siteId={siteId} />;`,
      `return <${company} orgCtx={orgCtx} />;`,
      '}',
    ], `${name}`);
    assert.match(src, new RegExp(`import ${site} from '\\./purchasing/${site}';`));
    assert.doesNotMatch(src, /sc\.multi|[\u2013\u2014]|nextDeliveryYmd|coverDaysFromSchedule/);
  }
});

// ── the render proof ────────────────────────────────────────────────────────────────────────────────
const require = createRequire(import.meta.url);
let transformSync = null;
try { ({ transformSync } = require('rolldown/experimental')); } catch { transformSync = null; }

const HOME = 'site-home';
const STUBBED = ['store/index.js', 'lib/supabase.js', 'lib/saveHealth.js', 'lib/db.js', 'lib/xero.js', 'lib/cameraCapture.js'];
const STORE_STATE = `const STATE = { showToast: () => {}, locationConfig: null, menuItems: [],
  taxRates: [{ id: 't1', name: 'VAT 20%', rate: 0.2, type: 'percent', active: true, isDefault: true }] };`;
const SPECIAL = {
  getActiveLocationSync: `() => '${HOME}'`, getLocationId: `async () => '${HOME}'`, getResolvedLocationIdSync: `() => '${HOME}'`,
  isBackOfficeMode: '() => true', isMock: 'false', supabase: 'null', staffSupabase: 'null', platformSupabase: 'null', LOCATION_ID: "'loc-demo'",
  useStore: '(sel) => (typeof sel === "function" ? sel(STATE) : STATE)',
};
function exportNames(text) {
  const names = new Set();
  for (const m of text.matchAll(/^export\s+(?:async\s+)?(?:const|let|var|function\*?|class)\s+([A-Za-z_$][\w$]*)/gm)) names.add(m[1]);
  for (const m of text.matchAll(/^export\s*\{([^}]*)\}/gm)) for (const part of m[1].split(',')) { const n = part.trim().split(/\s+as\s+/).pop().trim(); if (n) names.add(n); }
  return [...names];
}
function stubSource(path) {
  const body = exportNames(fs.readFileSync(path, 'utf8')).map((n) => `export const ${n} = ${SPECIAL[n] || '(...a) => Promise.resolve({ data: [], error: null })'};`).join('\n');
  return `${STORE_STATE}\n${body}\nexport default {};\n`;
}
const MARKERS = {
  'stub:scope-one': "export const useStockScope = () => ({ ready: true, multi: false, siteName: () => '', sites: [], canEditCompany: () => false, setChoice: () => {} }); export const StockSiteGate = ({ children }) => children(null);",
  'stub:scope-loading': 'export const useStockScope = () => ({ ready: false, multi: false });',
  'stub:scope-multi': "export const useStockScope = () => ({ ready: true, multi: true, siteName: () => 'Site A', sites: [{ id: 'a', name: 'Site A' }, { id: 'k', name: 'Kitchen', kind: 'central_kitchen' }], canEditCompany: () => true, setChoice: () => {} });",
  'stub:company': "export default function Company(p) { return globalThis.__h('company-screen', { 'data-props': JSON.stringify(p) }); }",
};
const inSrc = (url) => typeof url === 'string' && url.startsWith(SRC.href);
const isFile = (u) => { try { return fs.statSync(fileURLToPath(u)).isFile(); } catch { return false; } };
const compile = (url, text) => {
  const t = text.replace(/import\.meta\.env/g, '({})');
  const clean = url.split('?')[0];
  if (!clean.endsWith('.jsx')) return t;
  const out = transformSync(fileURLToPath(clean), t, { jsx: { runtime: 'automatic' } });
  if (out.errors?.length) throw new Error(`${url}: ${out.errors.map((e) => e.message).join('; ')}`);
  return out.code;
};
if (transformSync) {
  registerHooks({
    resolve(specifier, context, next) {
      if (MARKERS[specifier]) return { url: specifier, shortCircuit: true };
      const parent = context.parentURL;
      if ((specifier.startsWith('./') || specifier.startsWith('../')) && inSrc(parent)) {
        const variant = parent.includes('?scope=') ? parent.slice(parent.indexOf('?scope=') + 7) : 'one';
        const base = new URL(specifier, parent.split('?')[0]);
        const rel = base.href.slice(SRC.href.length);
        if (rel === 'backoffice/StockScope') return { url: `stub:scope-${variant}`, shortCircuit: true };
        if (/^backoffice\/sections\/purchasing\/(OrdersCompany|InvoicesCompany|PriceChangesCompany)$/.test(rel)) return { url: 'stub:company', shortCircuit: true };
        for (const ext of ['', '.js', '.jsx', '/index.js', '/index.jsx']) {
          const u = new URL(base.href + ext);
          if (isFile(u)) return { url: variant !== 'one' && u.href.endsWith('.jsx') ? `${u.href}?scope=${variant}` : u.href, shortCircuit: true };
        }
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (MARKERS[url]) return { format: 'module', source: MARKERS[url], shortCircuit: true };
      if (inSrc(url)) {
        const path = fileURLToPath(url.split('?')[0]);
        const rel = url.split('?')[0].slice(SRC.href.length);
        if (STUBBED.includes(rel)) return { format: 'module', source: stubSource(path), shortCircuit: true };
        if (path.endsWith('.jsx') || path.endsWith('.js')) return { format: 'module', source: compile(url, fs.readFileSync(path, 'utf8')), shortCircuit: true };
      }
      return next(url, context);
    },
  });
}
const html = (Comp, props) => renderToStaticMarkup(createElement(Comp, props));
// Every new multi site Purchasing screen draws its first frame (before any answer) without throwing.
const SKIP = transformSync ? false : 'rolldown is not installed here';
test('rendered: the routers: the company screen for one site and for many, the older one when the scope failed', { skip: SKIP }, async () => {
  globalThis.__h = createElement;
  MARKERS['stub:scope-single'] = "export const useStockScope = () => ({ ready: true, company: true, multi: false, siteName: () => 'Site A', oneSite: { id: 'a', name: 'Site A' }, sites: [{ id: 'a', name: 'Site A' }], canEditCompany: () => true, setChoice: () => {} });";
  MARKERS['stub:scope-several'] = "export const useStockScope = () => ({ ready: true, company: true, multi: true, siteName: () => 'Site A', sites: [{ id: 'a', name: 'Site A' }, { id: 'k', name: 'Kitchen', kind: 'central_kitchen' }], canEditCompany: () => true, setChoice: () => {} });";
  for (const [name, u] of [['Orders', PO_ROUTER], ['Invoices', INV_ROUTER], ['Price changes', PC_ROUTER]]) {
    for (const scope of ['single', 'several']) assert.match(html((await import(`${u.href}?scope=${scope}`)).default, { siteId: HOME }), /^<company-screen /, `${name}: ${scope}`);
    assert.doesNotMatch(html((await import(u.href)).default, { siteId: HOME }), /company-screen/, `${name}: a scope that could not be read`);
    assert.equal(html((await import(`${u.href}?scope=loading`)).default, {}), '<div style="padding:16px;color:var(--t3);font-size:16px">Loading…</div>');
  }
  const which = html((await import(`${PAD.href}?scope=several`)).default, { siteId: null, orgCtx: null });
  assert.match(which, /Which site\?/, '2 or more sites on All sites: the Which site card');
  assert.match(which, /Site A/);
  assert.doesNotMatch(which, /Kitchen/, 'kitchens are left out');
  assert.match(which, /Order for many sites/);
  assert.doesNotMatch(html((await import(`${PAD.href}?scope=single`)).default, { siteId: 'a' }), /Which site/, 'one site: straight to the pad');
});

test('rendered: each Purchasing screen draws its first frame, many sites', { skip: SKIP }, async () => {
  globalThis.__h = createElement;
  MARKERS['stub:scope-wide'] = "export const useStockScope = () => ({ ready: true, multi: true, isAll: true, orgId: 'org-1', scopeSites: [], groups: [], oneSite: null, sites: [{ id: 'a', name: 'Site A' }, { id: 'b', name: 'Site B' }], siteName: (id) => ({ a: 'Site A', b: 'Site B' })[id] || '', canEditCompany: () => true, setChoice: () => {}, go: () => {}, peekOpen: () => null, takeOpen: () => null });";
  const dir = 'backoffice/sections/purchasing/';
  const order = { id: 'po1', location_id: 'a', site_name: 'Site A', supplier_name: 'Fresh Co', reference: 'PO-1', status: 'SENT', subtotal: 100, delivery_fee: 10, approval: { status: 'waiting', step: 2, can_decide: true, raised_by_name: 'Sam' } };
  const screens = [
    ['DueToOrder.jsx', {}, /Due to order/], ['Forecast.jsx', { siteId: 'a' }, /Forecast/], ['OrdersCompany.jsx', {}, /Orders/],
    ['StockDeliveries.jsx', {}, /Deliveries/], ['InvoicesCompany.jsx', {}, /Invoices/], ['Credits.jsx', {}, /Credits/],
    ['PriceChangesCompany.jsx', {}, /Price changes/], ['Budgets.jsx', {}, /Budgets/], ['OrderManySites.jsx', { onClose: () => {} }, /Order for many sites/],
    ['OrderPadWhichSite.jsx', { sites: [{ id: 'a', name: 'Site A' }], onPick: () => {}, onMany: () => {} }, /Which site\?/],
    ['BudgetBar.jsx', { budget: { budget: 2600, spent: 2140, rule: 'fixed' }, basketTotal: 320 }, /£2,140 spent \+ £320 basket of £2,600/],
    ['BasketRulesLine.jsx', { rules: { words: [{ tone: 'amber', text: 'Minimum order £150: add £22 more' }], approval: { text: 'No approval limit at this site' } } }, /Minimum order £150/],
    ['SavedListsMenu.jsx', { lists: [] }, /Saved lists/],
    ['OrderPadHeaderLine.jsx', { next: { deliveryYmd: '2026-10-22', orderByYmd: '2026-10-21', orderByHm: '14:00', minutesLeft: 200 } }, /Next delivery <b>Thu 22 Oct<\/b> · order by <b>Wed 14:00<\/b> \(in 3 h 20 m\)/],
    ['ForecastDayModal.jsx', { day: '2026-10-22', suggested: 1200 }, /Forecast for Thu 22 Oct/],
    ['InvoiceSplit.jsx', { invoice: { id: 'i1', location_id: 'a', total: 100, invoice_number: '12' } }, /Split by site/],
    ['CreditRequestModal.jsx', {}, /New credit request/], ['CreditNoteModal.jsx', { request: { id: 'r1', location_id: 'a', amount: 20 } }, /Add credit note/],
    ['ReceivePanel.jsx', { po: { po_id: 'po1', location_id: 'a', reference: 'PO-1', supplier_name: 'Fresh Co', site_name: 'Site A' } }, /Receive PO-1/],
    ['ReceiveNoOrder.jsx', {}, /Receive with no order<\/button>.*Shop buy<\/button>/], // 14 Dec 2026: on Deliveries and Orders
    ['OrderDetailPane.jsx', { order }, /Send anyway/],
  ];
  for (const [file, props, want] of screens) {
    const C = (await import(`${at(dir + file).href}?scope=wide`)).default;
    assert.match(html(C, props), want, file);
  }
  const extra = [
    ['backoffice/sections/stock/suppliers/StandingOrdersPanel.jsx', { detail: { supplier: { id: 's1', name: 'Fresh Co' }, sites: [] } }, /Standing orders/],
    ['backoffice/sections/stock/suppliers/DeliveryExceptionsPanel.jsx', { orgId: 'org-1', supplier: { id: 's1', name: 'Fresh Co' } }, /Exceptions and holidays/],
    ['backoffice/sections/stock/items/ParByWeekdayPopover.jsx', { item: { name: 'Milk' }, site: { siteId: 'a', name: 'Site A' } }, /Par by day: Milk/],
  ];
  for (const [file, props, want] of extra) {
    const C = (await import(`${at(file).href}?scope=wide`)).default;
    assert.match(html(C, props), want, file);
  }
});

// The same screens for a company with one site: every one draws, and none of them talks about other sites.
test('rendered: each Purchasing screen draws its first frame for one site, in words for one site', { skip: SKIP }, async () => {
  globalThis.__h = createElement;
  MARKERS['stub:scope-narrow'] = "export const useStockScope = () => ({ ready: true, company: true, multi: false, isAll: false, isGroup: false, level: 'all', orgId: 'org-1', homeSite: 'a', scopeSites: [{ id: 'a', name: 'Site A' }], groups: [], oneSite: { id: 'a', name: 'Site A' }, sites: [{ id: 'a', name: 'Site A' }], siteName: () => 'Site A', canEditCompany: () => true, canEditSite: () => true, setChoice: () => {}, go: () => {}, peekOpen: () => null, takeOpen: () => null, canOpen: () => true });";
  const NOT_HERE = /head office|area manager|all sites|every site|other sites|company price|company supplier|which site|pick a site|local to|local supplier|at this site|these sites|Site A|>Sites?<|\bsites\b|[\u2013\u2014]|\btick(s|ed)?\b|\btill\b/i;
  const P = 'backoffice/sections/purchasing/';
  const S = 'backoffice/sections/stock/suppliers/';
  const order = (status, approval) => ({ id: 'po1', location_id: 'a', site_name: 'Site A', supplier_name: 'Fresh Co', reference: 'PO-1', status, subtotal: 100, delivery_fee: 10, approval });
  const waiting = { status: 'waiting', step: 2, can_decide: true, raised_by_name: 'Sam' };
  const detail = { row_version: 1, supplier: { id: 's1', name: 'Fresh Co', email: 'old@example.com', order_method: 'email', accepts_price_changes: false, delivery_time: null },
    sites: [{ location_id: 'a', name: 'Site A', site_supplier_id: 'ss1', can_order: true, link_row_version: 1, account_number: 'AC9', email: 'orders@example.com', cc_emails: ['chef@example.com'], min_order_value: 50, delivery_fee: 5, approval_limit: 250, notes: 'Ring the bell', rules: [{ delivery_dow: 1, order_by_dow: 0, order_by_time: '16:00' }] }] };
  const screens = [
    [`${P}DueToOrder.jsx`, {}, /Due to order/], [`${P}OrdersCompany.jsx`, {}, /\+ New order.*Awaiting/], [`${P}StockDeliveries.jsx`, {}, /Deliveries/],
    [`${P}InvoicesCompany.jsx`, {}, /Scan or upload an invoice/], [`${P}InvoiceInbox.jsx`, {}, /Waiting<.*Posted<.*Ignored</], [`${P}Credits.jsx`, {}, /Credits/],
    [`${P}PriceChangesCompany.jsx`, {}, /Supplier prices.*Cost per unit/], [`${P}CreditRequestModal.jsx`, {}, /New credit request/],
    [`${P}ReceivePanel.jsx`, { po: { po_id: 'po1', location_id: 'a', reference: 'PO-1', supplier_name: 'Fresh Co' } }, /Receive PO-1/],
    [`${P}OrderDetailPane.jsx`, { order: order('DRAFT', waiting), onChange: () => {}, onReceive: () => {} }, /The people who can approve it were reminded.*Approve<.*Send back<.*Change order</],
    [`${P}OrderDetailPane.jsx`, { order: order('DRAFT', { ...waiting, can_decide: false }), onChange: () => {} }, /Nobody can approve their own order.*Change order<.*Cancel order</],
    [`${P}OrderDetailPane.jsx`, { order: order('DRAFT', null), onChange: () => {} }, /Send to supplier<.*Mark sent<.*Change order<.*Cancel order</],
    [`${P}OrderDetailPane.jsx`, { order: order('SENT', null), onReceive: () => {} }, /aria-label="Expected date".*Accept delivery<.*Resend to supplier<.*Cancel order</],
    [`${P}OrderDetailPane.jsx`, { order: order('RECEIVED', null) }, /Attach the supplier&#x27;s invoice/],
    [`${P}PurchaseOrdersSite.jsx`, { siteId: 'a', start: {} }, /‹ Orders/],
    [`${P}InvoicesSite.jsx`, { siteId: 'a', inTab: true }, /Scan \/ upload invoice/],
    [`${P}PriceChangesSite.jsx`, { siteId: 'a', inTab: true }, /Rises only/],
    [`${S}SupplierList.jsx`, {}, /\+ Add supplier/], [`${S}AddSupplierOneSite.jsx`, { siteId: 'a' }, /Account number\/name.*Delivery days.*Order by, the day before.*Accept price changes/],
    [`${S}SupplierDetailsTab.jsx`, { detail, editable: true, reload: () => {} }, /value="orders@example.com".*CC emails.*value="chef@example.com".*value="AC9".*Approval limit.*value="250".*Ring the bell/],
    [`${S}SupplierDeliveryDaysTab.jsx`, { detail, siteId: 'a', reload: () => {} }, /Use for every delivery day.*Monday.*order by.*value="16:00".*Standing orders/],
    [`${S}SupplierItemsTab.jsx`, { detail, reload: () => {} }, /Change prices<.*Import price list<.*>Pause<.*Set agreed terms<.*Export</],
    [`${S}DeliveryExceptionsPanel.jsx`, { orgId: 'org-1', supplier: { id: 's1', name: 'Fresh Co' } }, /days off.*Add a day off/],
    [`${S}StandingOrdersPanel.jsx`, { detail }, /Add a standing order/], [`${S}SupplierChangesTab.jsx`, { supplierId: 's1' }, /Every change to this supplier/],
  ];
  for (const [file, props, want] of screens) {
    const C = (await import(`${at(file).href}?scope=narrow`)).default;
    const out = html(C, props);
    assert.match(out, want, file);
    const said = out.replace(/<style[\s\S]*?<\/style>/g, '').replace(/ style="[^"]*"/g, '');
    assert.doesNotMatch(said, NOT_HERE, `${file}: words for one site`);
  }
  // the old email on the company's own row never shows in place of the one orders go to
  const D = (await import(`${at(`${S}SupplierDetailsTab.jsx`).href}?scope=narrow`)).default;
  assert.doesNotMatch(html(D, { detail, editable: true, reload: () => {} }), /old@example\.com/);
});

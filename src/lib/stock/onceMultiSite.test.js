// src/lib/stock/onceMultiSite.test.js
//
// 14 Dec 2026: a company that once had two or more sites and now has ONE open site. The database counts it
// as a multi site company for good (stock_co_settings.multi_since is set once and never cleared), so
// stock_co__guard holds a login whose Stock control level is not 'all' back from company changes there
// ("Not allowed: this is set by head office."). This proves the screens this branch touches see it the same
// way, so nobody is offered a change the database then refuses:
//   1. the database: stock_co__guard, stock_co__multi and stock_site_scope use one rule (2 or more open
//      sites, or multi_since);
//   2. the browser: the scope answer follows that rule (siteScope.isMultiCompany), so the company gets the
//      many sites screens (with its one open site), never the one site ones;
//   3. every change those screens offer is offered exactly when the guard allows it, for this company, a
//      one site company and a many sites company;
//   4. when the scope cannot be read (the one site fallback) the screens offer nothing the guard refuses
//      for being multi site.
// The rules are run; the SQL and the screens are pinned by their text.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMultiCompany, scopeFromRpc, scopeAnswer, oneSiteScope, canEditCompany, canEditSite } from './siteScope.js';
import { stockAccessOf, canOpenRoute } from '../boSections.js';

const SRC = fileURLToPath(new URL('../../', import.meta.url));
const MIG = path.join(SRC, '../supabase/migrations');
const read = (rel) => fs.readFileSync(path.join(SRC, rel), 'utf8');

/** The newest body of a database function: the last migration (not a rollback) that defines it. */
function newestBody(fn) {
  const files = fs.readdirSync(MIG).filter((f) => f.endsWith('.sql') && !/_ROLLBACK\.sql$/.test(f)).sort();
  let body = null;
  let file = null;
  for (const f of files) {
    const sql = fs.readFileSync(path.join(MIG, f), 'utf8');
    const at = sql.lastIndexOf(`create or replace function public.${fn}(`);
    if (at < 0) continue;
    const tag = /\bas\s+(\$[A-Za-z_]*\$)/.exec(sql.slice(at)); // the body's quote: $fn$, $$ ...
    assert.ok(tag, `${fn} in ${f}: its body`);
    const start = at + tag.index + tag[0].length;
    const end = sql.indexOf(tag[1], start);
    body = sql.slice(at, end + tag[1].length);
    file = f;
  }
  assert.ok(body, `${fn} is defined in a migration`);
  return { body, file };
}

// the once multi site company: one open site, a closed one, multi_since set (as stock_site_scope answers)
const ORG = 'org-1';
const OPEN = 'site-open';
const ONCE = {
  org_id: ORG, home_site: OPEN, open_count: 1, multi_since: '2026-10-21T08:00:00Z', multi: true, level: 'sites', sections: ['inventory', 'purchasing'],
  sites: [{ id: OPEN, name: 'High Street', status: 'active' }], closed_sites: [{ id: 'site-shut', name: 'Old Bakery', status: 'closed' }],
  groups: [], kitchens: [], editors: ['Jane Smith'],
};
const MANAGER = { role: 'manager', sections: ['inventory', 'purchasing'] };
const OWNER = { role: 'owner', sections: null };

// ── 1. the database: one rule ──────────────────────────────────────────────────────────────────────

test('the database: stock_co__guard, stock_co__multi and stock_site_scope count a company as multi site by one rule', () => {
  const guard = newestBody('stock_co__guard').body;
  assert.match(guard, /select count\(\*\) filter \(where coalesce\(l\.status, 'active'\) = 'active'\) into v_open from locations l where l\.org_id = p_org;/);
  assert.match(guard, /select s\.multi_since into v_since from stock_co_settings s where s\.org_id = p_org;/);
  assert.match(guard, /v_multi := \(coalesce\(v_open, 0\) >= 2 or v_since is not null\);/);
  // step 4: the levels hold a login back in a multi site company only
  assert.match(guard, /if v_multi and p_need = 'company' and v_level is distinct from 'all' then\s+raise exception 'Not allowed: this is set by head office\.'/);
  assert.match(guard, /if v_multi and p_need = 'site_price' and coalesce\(v_level, 'sites'\) not in \('sites_full', 'all'\) then/);
  assert.match(newestBody('stock_site_scope').body, /'multi', \(coalesce\(v_open, 0\) >= 2 or v_since is not null\),/);
  assert.match(newestBody('stock_co__multi').body, />= 2\s+or exists \(select 1 from stock_co_settings s where s\.org_id = p_org and s\.multi_since is not null\);/);
});

// ── 2. the browser: the same rule ──────────────────────────────────────────────────────────────────

test('the browser follows the guard\'s rule: a once multi site company is multi site, with or without the multi flag', () => {
  assert.equal(isMultiCompany({ multi: true }), true);
  assert.equal(isMultiCompany({ open_count: 2 }), true, '2 open sites');
  assert.equal(isMultiCompany({ open_count: 1, multi_since: '2026-10-21T08:00:00Z' }), true, 'once had 2, now 1 open');
  assert.equal(isMultiCompany({ open_count: 1, multi_since: null, multi: false }), false, 'a one site company');
  assert.equal(isMultiCompany({ open_count: 0 }), false);
  for (const bad of [null, undefined, 'x', 7]) assert.equal(isMultiCompany(bad), false);
  const s = scopeFromRpc(ONCE, OPEN);
  assert.equal(s.multi, true);
  assert.equal(s.openCount, 1);
  assert.equal(s.multiSince, ONCE.multi_since);
  const { multi, ...noFlag } = ONCE;
  assert.equal(multi, true);
  assert.equal(scopeFromRpc(noFlag, OPEN).multi, true, 'multi_since alone is enough: the screens can never be one site while the guard is multi');
  assert.equal(scopeFromRpc({ ...ONCE, multi: false, multi_since: null, open_count: 1 }, OPEN).multi, false, 'a real one site company');
  assert.match(read('lib/stock/siteScope.js'), /multi: isMultiCompany\(data\),/);
});

test('what it sees: the many sites screens on the one open site, never the one site ones', () => {
  const scope = scopeFromRpc(ONCE, OPEN);
  const access = stockAccessOf(scope);
  assert.deepEqual([access.ready, access.multi, access.companyKnown], [true, true, true]);
  for (const id of ['due-to-order', 'stock-deliveries', 'credits', 'budgets', 'forecast']) assert.equal(canOpenRoute(id, { ...OWNER, stock: access }), true, id);
  assert.equal(canOpenRoute('central-kitchen', { ...OWNER, stock: access }), false, 'no kitchen');
  const sc = scopeAnswer({ scope, homeId: OPEN, access: MANAGER });
  assert.equal(sc.multi, true);
  assert.deepEqual(sc.scopeSites.map((x) => x.id), [OPEN], 'the one open site');
  assert.equal(sc.oneSite.id, OPEN);
  // every screen this branch touches picks its one site or many sites shape by sc.multi alone, never by a count of sites
  const ROUTED = {
    'backoffice/sections/StockItems.jsx': /if \(!sc\.company\) return <OneSiteStockItems /,   // 5.12.318: the same screens, one site or many
    'backoffice/sections/PurchaseOrders.jsx': /if \(!sc\.company\) return <PurchaseOrdersSite /,
    'backoffice/sections/Invoices.jsx': /if \(!sc\.company\) return <InvoicesSite /,
    'backoffice/sections/purchasing/DueToOrder.jsx': /const one = !sc\.multi;/,
    'backoffice/sections/purchasing/StockDeliveries.jsx': /const one = !sc\.multi;/,
    'backoffice/sections/purchasing/Credits.jsx': /const one = !sc\.multi;/,
    'backoffice/sections/purchasing/Budgets.jsx': /const one = !sc\.multi;/,
    'backoffice/sections/purchasing/CreditRequestModal.jsx': /\{sc\.multi && <Field label="Site">/,
    'backoffice/sections/OrderPad.jsx': /const \{ multi: many, siteName \} = useStockScope\(\);/,
  };
  for (const [rel, re] of Object.entries(ROUTED)) {
    const src = read(rel);
    assert.match(src, re, rel);
    assert.doesNotMatch(src, /openCount|open_count|multiSince|\bsites\.length\s*(===|<|<=|>|>=)\s*[12]\b|scopeSites\.length/, `${rel}: no count of sites decides one site or many`);
  }
  // the import pop up hides the Sites choice only for a one site company (or a screen that asks), never by a count alone
  assert.match(read('backoffice/sections/stock/items/ImportModal.jsx'), /const oneSite = \(hideSites \|\| !sc\.multi\) && \(sites \|\| \[\]\)\.length === 1 \? sites\[0\] : null;/);
  assert.doesNotMatch(read('backoffice/sections/stock/items/CompanyItemList.jsx'), /hideSites/);
});

// ── 3. what it can save: the screen offers it exactly when the guard allows it ──────────────────────

/** stock_co__guard step 4 (pinned above): may this level make a change of this need here? */
const guardAllows = ({ multi, level, need }) => {
  if (multi && need === 'company') return level === 'all';
  if (multi && need === 'site_price') return level === 'sites_full' || level === 'all';
  return true;
};

// each change the touched screens offer: its database need (pinned in the newest SQL) and the screen's gate
const CHANGES = [
  { what: 'Budgets: save a budget', fn: 'stock_save_budget', sql: /public\.stock_co__guard\(v_org, 'purchasing', 'company', /, need: 'company',
    screen: ['backoffice/sections/purchasing/Budgets.jsx', /const editor = sc\.canEditCompany\('purchasing'\);[\s\S]*disabled=\{!editor\} onSave=\{\(x\) => save\(b\.location_id/], offered: (sc) => sc.canEditCompany('purchasing') },
  { what: 'Credits: write off', fn: 'stock_credit_set_status', sql: /case when p_status = 'written_off' then 'company' else 'site_facts' end/, need: 'company',
    screen: ['backoffice/sections/purchasing/Credits.jsx', /\{r\.status === 'asked' && editor && <Btn small kind="danger" disabled=\{busy === r\.id\} onClick=\{\(\) => setStatus\(r, 'written_off'\)\}>Write off<\/Btn>\}/], offered: (sc) => sc.canEditCompany('purchasing') },
  { what: 'Credits: ask again', fn: 'stock_credit_set_status', sql: /case when p_status = 'written_off' then 'company' else 'site_facts' end/, need: 'site_facts',
    screen: ['backoffice/sections/purchasing/Credits.jsx', /\{r\.status === 'written_off' && <Btn small disabled=\{busy === r\.id\} onClick=\{\(\) => setStatus\(r, 'asked'\)\}>Ask again<\/Btn>\}/], offered: () => true },
  { what: 'Credits: a new credit request, and Not coming on a delivery', fn: 'stock_save_credit_request', sql: /public\.stock_co__guard\(v_org, 'purchasing', 'site_facts', array\[v_loc\]\)/, need: 'site_facts',
    screen: ['backoffice/sections/purchasing/Credits.jsx', /<Btn kind="primary" onClick=\{\(\) => setEditing\(\{\}\)\}>New credit request<\/Btn>/], offered: () => true },
  { what: 'Credits: a credit note', fn: 'stock_save_credit_note', sql: /public\.stock_co__guard\(v_org, 'purchasing', 'site_facts', array\[v_loc\]\)/, need: 'site_facts',
    screen: ['backoffice/sections/purchasing/Credits.jsx', /\{r\.status === 'asked' && <Btn small onClick=\{\(\) => setNoting\(r\)\}>Add credit note<\/Btn>\}/], offered: () => true },
  { what: 'Stock items: Import (many sites list)', fn: 'stock_import_commit', sql: /public\.stock_co__guard\(v_j\.org_id, 'inventory', 'company',/, need: 'company',
    screen: ['backoffice/sections/stock/items/CompanyItemList.jsx', /const editor = !!sc\.canEditCompany\('inventory'\);[\s\S]*\{editor && <MenuButton label="Import"/], offered: (sc) => sc.canEditCompany('inventory') },
  { what: 'Stock items: Import (one site screen)', fn: 'stock_import_stage', sql: /public\.stock_co__guard\(v_org, 'inventory', 'company',/, need: 'company',
    screen: ['backoffice/sections/stock/items/OneSiteStockItems.jsx', /const editor = !!sc\.canEditCompany\?\.\('inventory'\);[\s\S]*const canImport = editor && !!orgId && sites\.length > 0;/], offered: (sc) => sc.canEditCompany('inventory') },
];

test('what it can save: every change the touched screens offer, offered exactly when the guard allows it', () => {
  for (const c of CHANGES) {
    const { body, file } = newestBody(c.fn);
    assert.match(body, c.sql, `${c.what}: ${c.fn} (${file})`);
    assert.match(read(c.screen[0]), c.screen[1], `${c.what}: the screen's gate`);
  }
  const people = [
    ['once multi site, a manager (Stock control: sites)', ONCE, MANAGER],
    ['once multi site, a manager with Stock control all', { ...ONCE, level: 'all' }, MANAGER],
    ['once multi site, the owner', { ...ONCE, level: 'all', sections: null }, OWNER],
    ['many sites, a manager', { ...ONCE, open_count: 2, sites: [...ONCE.sites, { id: 'b', name: 'B' }] }, MANAGER],
    ['one site, a manager', { ...ONCE, open_count: 1, multi_since: null, multi: false }, MANAGER],
    ['one site, the owner', { ...ONCE, open_count: 1, multi_since: null, multi: false, level: 'all', sections: null }, OWNER],
  ];
  for (const [who, answer, access] of people) {
    const scope = scopeFromRpc(answer, OPEN);
    const sc = scopeAnswer({ scope, homeId: OPEN, access });
    for (const c of CHANGES) {
      // the guard reads the level in this company; the screen reads the same answer
      assert.equal(c.offered(sc), guardAllows({ multi: scope.multi, level: scope.level, need: c.need }), `${who}: ${c.what}`);
    }
  }
  // the screens' own rule, run: a once multi site manager is held back from company changes, as the guard holds them back
  const once = scopeFromRpc(ONCE, OPEN);
  assert.equal(canEditCompany(once, 'purchasing', MANAGER), false);
  assert.equal(canEditSite(once, OPEN, 'site_facts'), true);
  assert.equal(canEditSite(once, OPEN, 'site_price'), false);
  assert.equal(canEditSite({ ...once, level: 'sites_full' }, OPEN, 'site_price'), true);
});

test('receiving asks nothing of the levels, so one site, many sites and once multi site receive alike', () => {
  // stock_receive checks the login reaches the site; it never calls the guard
  const receive = newestBody('stock_receive').body;
  assert.match(receive, /public\.stock_office_reaches\(p_location_id\)/);
  assert.doesNotMatch(receive, /stock_co__guard|multi/);
  // Not coming raises a credit request: need site_facts (any level, above)
  assert.match(read('backoffice/sections/purchasing/ReceivePanel.jsx'), /stockApi\.saveCreditRequest\(\{ location_id: loc, /);
});

// ── 4. the scope cannot be read: the one site fallback offers nothing the guard refuses ─────────────

test('a failed scope read (one site screens, no company) offers no company change, so a multi site guard has nothing to refuse', () => {
  const failed = oneSiteScope(OPEN); // what siteScopeLoad answers on an error or a timeout
  const access = stockAccessOf(failed);
  assert.deepEqual([access.ready, access.multi, access.companyKnown], [true, false, false]);
  for (const id of ['due-to-order', 'stock-deliveries', 'credits', 'budgets']) assert.equal(canOpenRoute(id, { ...OWNER, stock: access }), false, `${id} stays shut`);
  const sc = scopeAnswer({ scope: failed, homeId: OPEN, access: MANAGER });
  assert.equal(sc.orgId, null, 'no company named');
  // Stock items: no Import with no company (the only company change the one site screen offers)
  assert.match(read('backoffice/sections/stock/items/OneSiteStockItems.jsx'), /const canImport = editor && !!orgId && sites\.length > 0;\n\s+if \(!canImport\) return <StockItemsSplit /);
  // Orders: the receive panel's changes are reach (stock_receive) and site_facts (Not coming) only
  const panel = read('backoffice/sections/purchasing/ReceivePanel.jsx');
  for (const re of [/saveBudget|setCreditStatus|importCommit|importStage|canEditCompany/]) assert.doesNotMatch(panel, re);
});

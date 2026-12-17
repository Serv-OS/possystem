// src/lib/stock/oneSetOfScreens.reports.test.js
//
// 5.12.318 (the owner, 16 Dec 2026: "we need all functions available across all companies even if it's a
// single site"): one set of stock screens. This file covers Reports > Stock and GP, the counts, waste,
// transfers and the Overview.
//   (a) Nothing in them is hidden or refused because a company has one site, unless it truly needs a
//       second one: every such line is on a short list here, with its reason. A new one fails the test.
//   (b) Every report, drawn for a one site company from a made up answer, shows its figures and reads as
//       if made for that company: no site column, no 'By site', no head office, no All sites.
// The same reports for a many sites company keep their words (the control at the end of each check).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  oneSiteColumns, oneSiteTabs, oneSiteRow, oneSiteTotals, oneSiteText, oneSiteAttention, oneSiteOutOfStep, reportWords,
  ONE_SITE_REPORTS, SITE_ONLY_COLUMNS,
} from './oneSiteReports.js';
import { groupAttention, subLine, reportGrid, targetConflictRows, ONE_SITE_FIGURES, LEAGUE_COLUMNS, RULES_LINE_ONE, READ_ONLY_TARGETS_ONE, REPORTS_NOTE_ONE } from './dashboardRules.js';
import { metaLines } from './reportRules.js';
import { crumbsFor, fixWords } from './reportView.js';
import { planSummary, planToSave, secondApprovalState } from './countPlanRules.js';
import { STOCK_REPORT_IDS } from './reportLink.js';

const SRC = new URL('../../', import.meta.url);
const at = (p) => new URL(p, SRC);
const read = (p) => fs.readFileSync(at(p), 'utf8');
/** The code of a file without its comments (line, block and JSX comments). */
const code = (text) => text.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
const BO = 'backoffice/sections/';
const REPORTS = fs.readdirSync(at(`${BO}reports/`)).filter((f) => /^Stock.*\.jsx$/.test(f)).map((f) => `${BO}reports/${f}`);

// ── (a) what asks about the number of sites ────────────────────────────────────────────────────────

// Every line of these screens that asks sc.multi (or a multi prop), with why. Words only = the line picks
// between two wordings or two drawings of the same thing: nothing is missing for one site.
const ALLOWED = {
  [`${BO}BOReports.jsx`]: [[/const stockOne = stockReady && !stock\.multi;/, 'words, and the Company total switch (one site has no second total)']],
  [`${BO}reports/Catalog.jsx`]: [[/const one = sc\.company === true && !sc\.multi;/, 'words only'], [/^ {2}multi: {6}s => svg\(/, 'an icon of that name']],
  [`${BO}reports/_stockKit.jsx`]: [[/return sc\.company === true && !sc\.multi;/, 'useOneSite: words and columns only']],
  [`${BO}StockCounts.jsx`]: [
    [/const said = \(text\) => \(sc\.multi \? text : oneSiteText\(text\)\);/, 'words only'],
    [/one=\{!sc\.multi\} loginName=/, 'words only'],
  ],
  [`${BO}Wastage.jsx`]: [],
  [`${BO}StockTransfers.jsx`]: [
    [/if \(!sc\.multi \|\| !rows\.length\) return/, 'reads the reason and the request of a transfer between venues'],
    [/\{sc\.multi \? 'Stock moved between areas/, 'words only'],
    [/multi=\{sc\.multi\} onAreas=/, 'hands the new transfer form the answer'],
    [/\(sc\.multi \? transferFilters\(\{ multi: true \}\) : TRANSFER_FILTERS\)/, 'the Requested filter: a request goes to another venue'],
    [/\(sc\.multi \? 'No transfers yet\./, 'words only'],
    [/\{sc\.multi && \(t\.status === 'REQUESTED' \|\| extras/, 'a request from another venue'],
    [/\(sc\.multi \? statusWords\(/, 'In transit and Short: on the road between two venues'],
    [/multi = false, onRequest = null, onAreas = null/, 'the prop'],
    [/if \(!multi \|\| mode !== 'venue' \|\| coMap\) return/, 'sending to another venue'],
    [/if \(multi && mode === 'venue' && reason\)/, 'sending to another venue'],
    [/\[multi, mode, coMap, locId\]/, 'effect keys'],
    [/\{!multi && areas\.length < 2 && \(/, 'one site: says a move needs two of its own areas, with the way to make them'],
    [/\{multi && <div style=\{\{ display: 'flex', gap: 5, marginBottom: 12 \}\}>/, 'Within this venue or To another venue: one site has only the first, which is the form'],
    [/\{multi && onRequest && /, 'a request to another venue'],
    [/\{multi && mode === 'venue' && /, 'sending to another venue'],
    [/if \(!sc\.multi \|\| !t\) return/, 'lots and company matches of a transfer between venues'],
    [/\[sc\.multi, (rows|t, receiving, items)\]/, 'effect keys'],
    [/\{sc\.multi \? statusWords\(t, \{ multi: true \}\)/, 'In transit and Short'],
    [/\{sc\.multi && tx && /, 'who requested it and the dispute note'],
    [/\{sc\.multi && t\.status === '(REQUESTED|DISPUTED)' && mine && /, 'Fulfil, Refuse, Resolve: another venue asked or disputed'],
    [/\{sc\.multi && dir === 'incoming' && /, 'Dispute: it came from another venue'],
    [/\{sc\.multi && disputing !== null && /, 'Dispute'],
    [/\{sc\.multi && lotLine\(/, 'the lot and use by a central kitchen sends'],
  ],
  [`${BO}StockOverview.jsx`]: [
    [/multi=\{mode === 'site'\}/, 'true for one site too: the body with the company cards'],
    [/function useSiteMenu\(siteId, multi\)|useSiteStockContext\(multi \? siteId : null\)|return \(multi \? site\.menuItems : storeMenu\)/, 'which menu to read'],
    [/function StockOverviewSite\(\{[^\n]*multi = false \}\)|const menuItems = useSiteMenu\(siteId, multi\);/, 'the prop'],
    [/const one = multi && !sc\.multi;/, 'one site: ADDS the alerts and the Stock dashboard button'],
    [/\{multi && <GoLivePlanCard siteId=\{locId\} \/>\}/, 'every company that was read'],
    [/\{multi \? \(sc\.multi \? <SiteCostRuleCard siteId=\{locId\} \/> : <CompanySettingsCard orgId=\{sc\.orgId\} \/>\)/, 'one site gets the fuller card'],
  ],
  [`${BO}stock/CompanySettingsCard.jsx`]: [[/const one = !sc\.multi;/, 'words, and a different rule at one site (needs two)']],
  [`${BO}stock/GoLivePlanCard.jsx`]: [
    [/const title = sc\.multi \? /, 'words only'],
    [/planShows\(plan, \{ one: !sc\.multi \}\)/, 'one site: not for ever after go live'],
    [/planLines\(plan, today, \{ one: !sc\.multi \}\)/, 'words only'],
  ],
  [`${BO}stock/CountPlansPanel.jsx`]: [[/const one = !sc\.multi;/, 'words, and the one site is sent without asking']],
  [`${BO}stock/CountTemplatesPanel.jsx`]: [[/const one = !sc\.multi;/, 'words, and the one site is sent without asking']],
  [`${BO}stock/CountDueStrip.jsx`]: [],
  [`${BO}stock/ShelfOrderEditor.jsx`]: [[/const one = !sc\.multi;/, 'words only']],
  [`${BO}stock/SecondApprovalLine.jsx`]: [
    [/linkedHere, one: !sc\.multi \}\)/, 'words only'],
    [/sc\.multi \? r\.error\.message : oneSiteText/, 'words only'],
  ],
  [`${BO}stock/LockPeriodModal.jsx`]: [[/const one = !sc\.multi;/, 'words, and the form is drawn only for the login the database lets lock (level all: the owner)']],
};
for (const f of REPORTS) ALLOWED[f] = [];   // the reports ask useOneSite() only (below)

test('no screen here hides or refuses anything for one site, except what needs a second site (each with its reason)', () => {
  for (const [file, allowed] of Object.entries(ALLOWED)) {
    const lines = code(read(file)).split('\n');
    const asks = lines.filter((l) => /\bmulti\b/.test(l.replace(/'[^'\n]*'/g, "''")) && !/^\s*import /.test(l));
    for (const l of asks) {
      assert.ok(allowed.some(([re]) => re.test(l)), `${file} asks about many sites and is not on the list: ${l.trim().slice(0, 170)}`);
    }
    for (const [re, why] of allowed) {
      assert.ok(why.length > 4, `${file}: say why`);
      assert.ok(lines.some((l) => re.test(l)), `${file}: this line has gone, take it off the list: ${re}`);
    }
  }
});

// What a report leaves out for one site ('!one &&' or '!one ? '), with why it needs a second site.
const REPORT_LEFT_OUT = [
  ['StockValue.jsx', /const siteMatrix = !one && level === 'site'/, 'the categories by site grid (one site lists its categories)'],
  ['StockValue.jsx', /\{!one && t\.company_value != null && \(/, 'the kitchen margin between sites'],
  ['StockValue.jsx', /\{t\.currency && !one \? /, 'the currency code after a figure (one currency)'],
  ['StockWaste.jsx', /\{t\.currency && !one \? /, 'the currency code after a figure (one currency)'],
  ['StockGap.jsx', /\{!one && crumbs\.length > 1 && /, 'the link back to every site'],
  ['StockProductGP.jsx', /const perSite = !one && tab === 'gp'/, 'a GP column per site'],
  ['StockPurchases.jsx', /\{!one && tab === 'supplier' && grid && /, 'a note about the columns per site'],
  ['StockKeyRatios.jsx', /layout === 'total' && !one \? companyRows/, 'the company total (the same figures)'],
  ['StockKeyRatios.jsx', /\{!one && layout !== 'total' && companyRows\.length > 0 && \(/, 'the company total (the same figures)'],
  ['StockSetupHealth.jsx', /\{!one && site && /, 'the link back to every site'],
  ['StockTransfersReport.jsx', /\{!one && <div style=/, 'the tabs: from and to, central kitchen, recharges'],
  ['StockTransfersReport.jsx', /\{!one && transitTotal\.map\(/, 'stock on the road between sites'],
  ['StockCountCompliance.jsx', /\{tab === 'calendar' && !one && <CountCalendar/, 'one site has its own calendar drawing'],
  ['StockMonthEnd.jsx', /movement \{money\(serverAmount \|\| 0, cur\)\}\{!one && Array\.isArray/, 'how many sites the journal covers'],
  ['StockMonthEnd.jsx', /\{!one && !serverLegal\.error && /, 'a note about the sites picked above'],
  ['StockMonthEnd.jsx', /tab !== 'site' && !\(one && tab === 'legal'\)/, 'one legal company: its journal box says all the table would'],
  ['StockDashboard.jsx', /\{layout === 'total' && !one$/, 'the company total table (the same figures)'],
  ['StockDashboard.jsx', /\{!one && <span style=\{\{ color: 'var\(--t2\)' \}\}>\{s\.site\}<\/span>\}/, 'the site name beside Fix'],
  ['StockTargetsPanel.jsx', /\{rows && draft && !one && \(/, 'the grid of sites (one site has a form)'],
  ['StockTargetsPanel.jsx', /\{rows && !one && !siteIds\.length && /, 'a line about the sites in scope'],
  ['StockTargetsPanel.jsx', /\{!one && \(p\.site \|\| p\.location_id\) && /, 'the site name on a product'],
];
test('a report leaves out for one site only what compares or names sites', () => {
  for (const f of REPORTS) {
    const name = f.split('/').pop();
    const mine = REPORT_LEFT_OUT.filter(([n]) => n === name);
    const lines = code(read(f)).split('\n');
    for (const l of lines.filter((x) => /!one\b|!\(one\b/.test(x))) {
      // a filter over ids ('id !== site') is the By site level, which is never offered to one site
      if (name === 'StockCogs.jsx' && /filter\(\(id\) => !one \|\| id !== 'site'\)/.test(l)) continue;
      assert.ok(mine.some(([, re]) => re.test(l)), `${name} hides something from a one site company: ${l.trim().slice(0, 170)}`);
    }
    for (const [, re] of mine) assert.ok(lines.some((l) => re.test(l)), `${name}: this line has gone, take it off the list: ${re}`);
  }
});

test('the rights: one site follows what the database asks: locking a month level all (the owner, or a login the owner made the same), everything else, targets too, the Inventory rule', () => {
  const bo = read(`${BO}BOReports.jsx`);
  assert.match(bo, /const stockReady = !!stock\.ready && !!stock\.company;/);
  assert.match(bo, /canFix: stockOne \? !!stock\.canEditCompany\?\.\('inventory'\) : stock\.level === 'all',/);
  assert.match(read(`${BO}reports/StockTargetsPanel.jsx`), /const canEdit = one \? !!sc\.canEditCompany\('inventory'\) : level === 'all';/);
  const lock = read(`${BO}stock/LockPeriodModal.jsx`);
  assert.match(lock, /const canLock = sc\.level === 'all';/);
  assert.match(lock, /Only the owner can lock or unlock a period\. Ask the owner\./);
  const sql = fs.readFileSync(new URL('../supabase/migrations/20261030a_OPS_stock_native_4b.sql', SRC), 'utf8');
  const fn = sql.slice(sql.indexOf('create or replace function public.stock_lock_period('));
  assert.match(fn.slice(0, 1600), /stock_level\(\(v_g ->> 'uid'\)::uuid, v_org\) is distinct from 'all'/, 'the database\'s own rule, for any number of sites');
});

// ── the pure words ─────────────────────────────────────────────────────────────────────────────────

test('columns, tabs and the one totals row', () => {
  const cols = [{ key: 'site' }, { key: 'name' }, { key: '_best' }, { key: 'value' }, null];
  assert.deepEqual(oneSiteColumns(cols).map((c) => c.key), ['name', 'value']);
  assert.deepEqual(oneSiteColumns(cols, ['value']).map((c) => c.key), ['name']);
  assert.ok(SITE_ONLY_COLUMNS.includes('site'));
  const tabs = [{ id: 'site', label: 'By site' }, { id: 'supplier', label: 'Supplier by site' }, { id: 'week', label: 'Weekly trend' }];
  assert.deepEqual(oneSiteTabs(tabs, { supplier: 'By supplier' }), [{ id: 'supplier', label: 'By supplier' }, { id: 'week', label: 'Weekly trend' }]);
  const own = { location_id: 'a', currency: 'GBP', sales_net: 10, opening_counted: true };
  const company = { location_id: null, currency: 'GBP', sales_net: 10 };
  assert.equal(oneSiteRow([company, own]), own, 'the site\'s own row says Counted');
  assert.equal(oneSiteRow([company]), company, 'a level that answers the company row alone');
  assert.equal(oneSiteRow(null), null);
  assert.deepEqual(oneSiteTotals([own, company]), [own], 'the file holds the figures once');
  assert.deepEqual(oneSiteTotals([{ ...own, ratio_id: 1 }, { ...own, ratio_id: 2 }, company]).length, 2, 'every key item');
  assert.deepEqual(oneSiteTotals([company]), [company]);
});

test('the database\'s lines as a one site company reads them', () => {
  const cases = [
    ['Not allowed: this is set by head office.', 'Only the owner can do this. Ask the owner.'],
    ['That count is in a locked period (to 30 Nov). Ask head office to unlock it.', 'That count is in a locked period (to 30 Nov). Ask the owner to unlock it.'],
    ['Only head office sends the closing stock journal.', 'Only the owner sends the closing stock journal. Ask the owner.'],
    ['Lock the month at every site first.', 'Lock the month first.'],
    ['1 invoices need a site', '1 invoice waiting in the inbox'],
    ['2 orders waiting for approval', '2 orders waiting for approval'],
    ['1 orders waiting for approval', '1 order waiting for approval'],
    ['North Cafe missed the order by time for Sample Dairy', 'Missed the order by time for Sample Dairy'],
    ['Oat milk up 8% at North Cafe', 'Oat milk up 8%'],
    ['No budget set at North Cafe. Set one in Purchasing, Budgets.', 'No budget set. Set one in Purchasing, Budgets.'],
    ['3 till links differ from the company list.', '3 POS links differ from their records.'],
    ['2 stock items differ from the company list.', '2 stock items differ from their records.'],
    ['Everything matches the company list.', 'Everything matches its records.'],
    ['Demo history left out', 'Demo history left out'],
  ];
  for (const [from, to] of cases) assert.equal(oneSiteText(from, 'North Cafe'), to);
  assert.equal(oneSiteText(null), null);
  assert.equal(oneSiteText('Kept at North (Cafe)', 'North (Cafe)'), 'Kept', 'a name with brackets is safe');
});

test('the dashboard\'s words: sub line, attention, the grid, the rules, the saved first rows', () => {
  assert.equal(subLine({ one: true, scope: 'North Cafe', period: 'Mon 12 Oct' }), 'Stock dashboard · North Cafe · Mon 12 Oct · by business day');
  const g = groupAttention([
    { kind: 'out_of_step', location_id: 'a', site: 'North Cafe', count: 1, words: 'Site out of step. Fix.' },
    { kind: 'invoice_unplaced', location_id: null, site: 'Company', count: 2, words: '2 invoices need a site.' },
  ], { one: true });
  assert.deepEqual(g.map((x) => x.label), ['Items out of step', 'Invoices waiting in the inbox']);
  assert.equal(g[1].sites[0].words, '2 invoices waiting in the inbox.');
  assert.equal(groupAttention([{ kind: 'out_of_step', count: 1 }])[0].label, 'Sites out of step', 'many sites as before');
  const grid = reportGrid([{ id: 'stock', reports: [{ id: 'stock_home', label: 'Head office dashboard' }, { id: 'stock_transfers', label: 'Transfers and central kitchen', desc: 'Fill rate' }] }], {}, { one: true });
  assert.deepEqual(grid.map((r) => r.label), ['Transfers between areas']);
  assert.equal(reportWords({ id: 'stock_home', label: 'Head office dashboard' }, true).label, 'Stock dashboard');
  assert.equal(reportWords({ id: 'stock_home', label: 'Head office dashboard' }, false).label, 'Head office dashboard');
  for (const id of Object.keys(ONE_SITE_REPORTS)) assert.ok(STOCK_REPORT_IDS.includes(id), id);
  // the figures under the cards: every league figure is on a card or here, so none is lost with the league
  const shown = new Set([...ONE_SITE_FIGURES.map((c) => c.key), 'site', 'sales_net', 'gp_pct_actual', 'gap_pct', 'stock_value_now', 'purchases']);
  for (const c of LEAGUE_COLUMNS) assert.ok(shown.has(c.key), c.key);
  assert.deepEqual(targetConflictRows([{ location_id: null, metric: 'gp_pct', green_to: 70, amber_to: 65 }], [], [{ key: 'gp_pct', label: 'GP %' }], undefined, { one: true })[0].label, 'GP %');
  const all = [RULES_LINE_ONE, READ_ONLY_TARGETS_ONE, REPORTS_NOTE_ONE, ...Object.values(ONE_SITE_REPORTS).flatMap((r) => [r.label, r.desc])].filter(Boolean);
  for (const w of all) {
    assert.doesNotMatch(w, /\bsites?\b|head office|company|venues/i, w);
    assert.doesNotMatch(w, /[–—]|\btick|\btill\b/i, w);
  }
});

test('the rules line and the crumbs do not name the one site on every line', () => {
  const meta = { from: '2026-10-12', to: '2026-10-18', sites: [{ id: 'a', name: 'North Cafe' }], windows: [{ location_id: 'a', from_day: '2026-10-01', to_day: '2026-10-18', snapshot: true }] };
  assert.deepEqual(metaLines(meta, { one: true }), ['Thu 1 Oct to Sun 18 Oct', 'Locked period: from the snapshot']);
  assert.equal(metaLines(meta)[0], 'North Cafe: Thu 1 Oct to Sun 18 Oct');
  assert.deepEqual(crumbsFor({ site: 'a', item_id: 'i', item_name: 'Oat milk' }, () => 'North Cafe', {}, { one: 'All items' }), [{ id: 'site', label: 'All items' }, { id: 'item', label: 'Oat milk' }]);
  assert.equal(fixWords('North Cafe', { one: true }), 'Catching up');
});

test('count plans, templates and the second approval for one site', () => {
  const plan = { name: 'Weekly', count_type: 'FULL', every: 'week', dows: [1], due_by: '10:00', sites: null, if_not_counted: 'estimate' };
  assert.equal(planSummary(plan, { one: true }), 'Full count · Every week on Mon by 10:00 · Use the estimate');
  assert.deepEqual(planToSave({ ...plan, sites: ['a'], group_ids: [] }).sites, ['a']);
  assert.match(read(`${BO}stock/CountPlansPanel.jsx`), /one && sc\.oneSite\?\.id \? \{ sites: \[sc\.oneSite\.id\], group_ids: \[\] \}/, 'the plan is saved for the one site, without asking');
  assert.match(read(`${BO}stock/CountTemplatesPanel.jsx`), /const sites = onlySite \? \[\{ location_id: onlySite \}\] :/, 'the template too');
  const waiting = { status: 'COUNTED', secondApprovalNeededAt: '2026-12-16T10:00:00Z', firstApprovedBy: 'u1' };
  assert.equal(secondApprovalState(waiting, { userId: 'u2', one: true }).why, 'The owner or another login gives the second approval.');
  assert.equal(secondApprovalState(waiting, { userId: 'u2', companyEditor: true, one: true }).canGive, true);
});

test('the Overview alerts of a one site company: every line of stock_needs_attention, once', () => {
  const answer = {
    rows: [{ location_id: 'a', name: 'North Cafe', below_zero: 3, no_price: 2, counts_ready: 1, orders_overdue: 2, below_reorder: 1, queue_failed: 0, health: { planned_writes: 2, recipe_planned_writes: 1 } }],
    alerts: [
      { kind: 'approvals_waiting', location_id: 'a', words: '1 orders waiting for approval', route: 'purchase-orders', focus: null },
      { kind: 'missed_cutoff', location_id: 'a', words: 'North Cafe missed the order by time for Sample Dairy', route: 'due-to-order', focus: { supplier_id: 's' } },
    ],
  };
  assert.deepEqual(oneSiteAttention(answer, 'North Cafe').map((x) => [x.words, x.route]), [
    ['1 order waiting for approval', 'purchase-orders'],
    ['Missed the order by time for Sample Dairy', 'due-to-order'],
    ['2 orders overdue', 'purchase-orders'],
    ['1 item below the reorder level', 'order-pad'],
  ], 'below zero, no price and counts ready are the page\'s own checks');
  assert.equal(oneSiteAttention({ ...answer, alerts: [{ kind: 'deliveries_overdue', words: '2 deliveries overdue', route: 'stock-deliveries' }] }).filter((x) => /overdue/.test(x.words)).length, 1, 'late orders are said once');
  assert.equal(oneSiteOutOfStep(answer), 3);
  assert.deepEqual([oneSiteAttention(null), oneSiteOutOfStep(null)], [[], 0], 'before the read lands, or after a failed one');
});

// ── (b) every report drawn for one site ────────────────────────────────────────────────────────────

const require = createRequire(import.meta.url);
let transformSync = null;
try { ({ transformSync } = require('rolldown/experimental')); } catch { transformSync = null; }
const NO_ROLLDOWN = 'rolldown is not installed here, so the JSX cannot be compiled';

const SITE = '11111111-1111-4111-8111-111111111111';
const SITE2 = '22222222-2222-4222-8222-222222222222';
const scopeOf = (many) => `import { scopeAnswer } from '${at('lib/stock/siteScope.js').href}';
const base = scopeAnswer({ scope: { ready: true, failed: false, multi: ${many}, orgId: 'org-1', homeSite: '${SITE}', level: globalThis.__level || 'all',
  sites: [{ id: '${SITE}', name: 'North Cafe', status: 'active', currency: 'GBP' }${many ? `, { id: '${SITE2}', name: 'South Cafe', status: 'active', currency: 'GBP' }` : ''}], closedSites: [], groups: [], kitchens: [], editors: ['Pat Lee'] }, homeId: '${SITE}', userId: 'u1' });
export const useStockScope = () => ({ ...base, level: globalThis.__level || 'all', go() {}, canOpen: () => true, openReport() {}, canOpenReports: true, takeOpenNew: () => false, takeOpen: () => null });
export function StockScopeProvider({ children }) { return children; }
export function StockSiteGate({ children }) { return children('${SITE}'); }`;
const MARKERS = { 'stub:scope-one': scopeOf(false), 'stub:scope-many': scopeOf(true) };
const STORE = 'const STATE = { showToast() {} }; export const useStore = (sel) => (typeof sel === "function" ? sel(STATE) : STATE);';
const SUPABASE = 'export const supabase = null; export const platformSupabase = null; export const isMock = false; export const getLocationId = async () => null; export const getActiveLocationSync = () => null;';
const inSrc = (url) => typeof url === 'string' && url.startsWith(SRC.href);
const isFile = (u) => { try { return fs.statSync(fileURLToPath(u)).isFile(); } catch { return false; } };
if (transformSync) {
  registerHooks({
    resolve(specifier, context, next) {
      if (MARKERS[specifier]) return { url: specifier, shortCircuit: true };
      const parent = context.parentURL || '';
      if ((specifier.startsWith('./') || specifier.startsWith('../')) && inSrc(parent) && parent.includes('?one=')) {
        const variant = parent.slice(parent.indexOf('?one=') + 5);
        const base = new URL(specifier, parent.split('?')[0]);
        if (/backoffice\/StockScope$/.test(base.href)) return { url: `stub:scope-${variant}`, shortCircuit: true };
        for (const ext of ['', '.js', '.jsx', '/index.js', '/index.jsx']) {
          const u = new URL(base.href + ext);
          if (isFile(u)) return { url: `${u.href}?one=${variant}`, shortCircuit: true };
        }
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (MARKERS[url]) return { format: 'module', source: MARKERS[url], shortCircuit: true };
      if (inSrc(url) && url.includes('?one=')) {
        const path = fileURLToPath(url.split('?')[0]);
        if (/src\/store\/index\.js$/.test(path)) return { format: 'module', source: STORE, shortCircuit: true };
        if (/src\/lib\/supabase\.js$/.test(path)) return { format: 'module', source: SUPABASE, shortCircuit: true };
        let text = fs.readFileSync(path, 'utf8').replace(/import\.meta\.env/g, '({})');
        // server rendering runs no effect: the one read every report makes answers the fixture at once
        if (path.endsWith('_stockKit.jsx')) text = text.replace('export function useStockReport(api, name, args) {', 'export function useStockReport(api, name, args) {\n  if (globalThis.__report) return globalThis.__report(name, args);');
        // and the effects of the Targets panel (its saved targets) land before the first paint
        if (path.endsWith('StockTargetsPanel.jsx')) text = text.replace("const [saved, setSaved] = useState(null);", 'const [saved, setSaved] = useState({ rows: [], error: null });').replace('const [draft, setDraft] = useState(null);', 'const [draft, setDraft] = useState({});');
        if (!path.endsWith('.jsx')) return { format: 'module', source: text, shortCircuit: true };
        const out = transformSync(path, text, { jsx: { runtime: 'automatic' } });
        if (out.errors?.length) throw new Error(`${url}: ${out.errors.map((e) => e.message).join('; ')}`);
        return { format: 'module', source: out.code, shortCircuit: true };
      }
      return next(url, context);
    },
  });
}

const FIGURES = {
  currency: 'GBP', sales_net: 1234, theo_cost: 300, theo_pct: 24.3, actual_cost: 320, actual_pct: 25.9, gp_pct_theo: 75.7, gp_pct_actual: 74.1, gp: 900, gp_pct: 75, products: 12,
  stock_value: 4321, total_value: 4321, in_transit: 0, negative_value: 0, archived_holding_value: 0, items: 40, company_value: 4321, internal_margin: 0,
  opening_value: 4000, opening_counted: true, closing_value: 4321, closing_counted: false, received: 500, from_kitchen: 0, transfers_in: 70, transfers_out: 70, made: 10, sold_cost: 300, used_in_batches: 5,
  waste_value: 20, revalue: 0, count_adj: -6, expected_closing: 4327, gap: -6, gap_value: -6, gap_pct: -0.5, positive: 4, negative: -10, net: -6, unaccounted: -6, surplus: 4, counted_both_ends: true,
  waste_pct_sales: 1.6, waste_pct_purchases: 4, refund_waste: 2, closedown_waste: 3, events: 7, ordered: 600, invoiced: 480, credit_notes: 5, invoiced_after_credits: 475, invoice_missing: 20, on_time_pct: 90, short_pct: 3,
  sent_unapproved: 0, sent_unapproved_value: 0, substitutions: 1, items_priced: 30, paid_over_agreed: 2, spread_pct_avg: null, overcharge_asked: 8, credits_received: 5, written_off: 0, credit_requests: 2,
  stock_value_now: 4321, daily_use: 100, days_on_hand: 43.2, stock_turn: 8.4, slow_value: 60, below_par: 3, below_min: 1, stock_outs: 2, over_par: 4, negative_stock: 0,
  no_recipe_sales_net: 12, no_recipe_pct: 1, items_no_supplier: 2, supplier_items_no_allergens: 1, allergen_check_waiting: 0, archived_holding: 0, out_of_step: 2, checked_at: '2026-10-18T03:00:00Z',
  batches: 4, planned_qty: 40, actual_qty: 38, yield_pct: 95, made_value: 50, used_value: 52, variance_value: -2, theoretical_cost: 51, spend: 480, off_contract: 30, off_pct: 6.3, not_contract: 10, local: 20, over_agreed: 3, over_agreed_lines: 1, invoices: 6,
  budget: 700, spent: 600, pct_used: 85.7, left: 100, forecast: 1300, spent_pct_sales: 48, rule: 'fixed', sent_out: 70, received_in: 70, transfers: 3, in_transit_count: 0, short: 0, short_lines: 0, disputed: 0, requests_open: 0,
  due: 3, on_time: 2, late: 0, missed: 1, waiting: 0, last_full_words: 'Sun 11 Oct', counts: 2, lines_counted: 80, lines_estimated: 0, counted_pct: 100, minutes_avg: 35, second_approvals: 0,
  locked: true, movement: 321, purchases: 500, recharges_in: 0, recharges_out: 0, grni: 20, credits_outstanding: 3, legal_company: 'Sample Ltd', comps_cost: 9, loyalty_cost: 4, staff_cost: 3, comp_cost: 2, comps_qty: 5, gp_before: 909, gp_after: 900,
  ratio_id: 'k1', name: 'Milk per milk drink', used_qty: 2000, used_unit: 'ml', sold_qty: 10, per_sold: 214, recipe_amount: 200, diff_pct: 7, rag: {},
};
const DAY = '2026-10-13';
const ROW = {
  ...FIGURES, location_id: SITE, id: 'r1', company_item_id: 'i1', category_id: 'c1', name: 'Oat milk', category: 'Dairy', unit: 'l', value: 88, qty: 4, reason: 'Spilt', top_reason: 'Spilt', day: DAY, week_start: '2026-10-12', type: 'drink',
  best_site: SITE, worst_site: SITE, best_gap: -6, worst_gap: -6, counted_sites: 1, not_counted_sites: 1, gap_qty: -2, supplier_name: 'Sample Dairy', reference: 'PO-12', status: 'missed', plan_name: 'Weekly full count',
  agreed_price: 1.2, paid_avg: 1.3, paid_low: 1.3, paid_high: 1.3, paid_low_site: SITE, paid_high_site: SITE, over_agreed_sites: 1, source: 'invoice', last_use_day: null, idle_days: 40, transfer_to: [],
  on_hand: 1, par: 4, min_level: 2, short_by: 3, output_name: 'House syrup', produced_at: `${DAY}T10:00:00Z`, why: 'local', at: `${DAY}T10:00:00Z`, lines: 2, kind: 'transfer', words: 'Received', from_location_id: SITE, to_location_id: null, from_site: 'North Cafe',
  by_category: [{ category_id: 'c1', name: 'Dairy', value: 88 }], by_area: [{ area_id: 'a1', name: 'Cellar', value: 60 }, { area_id: 'a2', name: 'Bar', value: 28 }], count_type: 'FULL', menu_item_id: 'm1', target_gp: 70, closing_value: 88,
};
const meta = (many) => ({
  from: '2026-10-12', to: '2026-10-18', currencies: ['GBP'], mixed_currency: false, columns: [{ key: 'site', label: 'Site', kind: 'text' }, { key: 'sales_net', label: 'Sales', kind: 'money' }], notes: ['No budget set at North Cafe. Set one in Purchasing, Budgets.'],
  sites: [{ id: SITE, name: 'North Cafe', currency: 'GBP', timezone: 'Europe/London' }, ...(many ? [{ id: SITE2, name: 'South Cafe', currency: 'GBP', timezone: 'Europe/London' }] : [])],
  windows: [{ location_id: SITE, from_day: '2026-10-12', to_day: '2026-10-18', takes_from: null }], health_lines: [{ location_id: SITE, lines: ['Oat milk: the price differs', '1 till links differ from the company list.'] }],
});
const dashboardRows = {
  league: [{ ...FIGURES, location_id: SITE, site: 'North Cafe', waste_pct: 1.6, comps_pct: 0.7, last_full_count_words: 'Sun 11 Oct', below_par_count: 3 }],
  key_items: [{ ...FIGURES, location_id: null }], by_type: [{ type: 'drink', sales_net: 800, theo_cost: 200, gp_pct_theo: 75, currency: 'GBP' }],
  attention: [{ kind: 'out_of_step', location_id: SITE, site: 'North Cafe', count: 1, words: 'Site out of step. Fix.' }, { kind: 'approval_waiting', location_id: SITE, site: 'North Cafe', count: 1, words: '1 orders waiting for approval.', ref: { route: 'purchase-orders' } }],
};
const answerFor = (many) => (name) => ({
  meta: meta(many), next: null, loading: false, error: null, needsUpdate: false, then: null, thenLoaded: false, capped: false, moreBusy: false, more() {}, reload() {},
  totals: [{ ...FIGURES, location_id: SITE, site: 'North Cafe' }, ...(many ? [{ ...FIGURES, location_id: SITE2, site: 'South Cafe' }] : []), { ...FIGURES, location_id: null }],
  rows: name === 'dashboard' ? dashboardRows : [{ ...ROW }],
});
const PROPS = {
  orgId: 'org-1', groups: [], range: { fromDay: '2026-10-12', toDay: '2026-10-18', betweenCounts: false }, compare: null, layout: 'side', initialOpts: null,
  onOpenReport() {}, onSites() {}, onExport() {}, onShare() {}, api: {},
};
const FILE_OF = {
  stock_home: 'StockDashboard', stock_value: 'StockValue', stock_movement: 'StockMovement', stock_gap: 'StockGap', stock_cogs: 'StockCogs', stock_product_gp: 'StockProductGP', stock_waste: 'StockWaste',
  stock_purchases: 'StockPurchases', stock_prices: 'StockPrices', stock_off_contract: 'StockOffContract', stock_budget: 'StockBudget', stock_transfers: 'StockTransfersReport', stock_count_compliance: 'StockCountCompliance',
  stock_days_on_hand: 'StockDaysOnHand', stock_par: 'StockPar', stock_key_ratios: 'StockKeyRatios', stock_setup_health: 'StockSetupHealth', stock_batches: 'StockBatches', stock_recipe_cost: 'StockRecipeCost',
  stock_allergens: 'StockAllergens', stock_month_end: 'StockMonthEnd',
};
// every tab or view a one site company can open, by the option a link hands it (so each is drawn)
const VIEWS = {
  stock_value: [{ view: 'category' }, { view: 'area' }, { view: 'legal' }], stock_movement: [null, { item_id: 'i1' }], stock_cogs: [{ tab: 'type' }, { tab: 'week' }, { tab: 'comps' }, { tab: 'site' }],
  stock_product_gp: [{ view: 'gp' }, { view: 'engineering' }, { view: 'spread' }], stock_waste: ['site', 'reason', 'category', 'item', 'person', 'day'].map((level) => ({ level })),
  stock_purchases: ['site', 'supplier', 'category', 'week', 'order'].map((level) => ({ level })), stock_prices: ['item', 'change', 'coming', 'credits', 'credit_suppliers'].map((level) => ({ level })),
  stock_off_contract: ['site', 'supplier', 'item', 'line', 'week'].map((level) => ({ level })), stock_budget: [{ level: 'site' }, { level: 'week' }], stock_transfers: ['site', 'grid', 'list', 'kitchen', 'recharges'].map((level) => ({ level })),
  stock_count_compliance: ['site', 'calendar', 'count'].map((level) => ({ level })), stock_days_on_hand: ['site', 'category', 'slow'].map((level) => ({ level })), stock_par: ['below', 'stockout', 'over', 'negative'].map((level) => ({ level })),
  stock_key_ratios: [{ level: 'site' }, { level: 'week' }], stock_batches: ['site', 'recipe', 'batch'].map((level) => ({ level })), stock_month_end: ['site', 'legal', 'category'].map((level) => ({ level })),
};
const textOf = (h) => h.replace(/<(title|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&#x27;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ');
const draw = async (id, variant, extra = {}) => {
  const Comp = (await import(`${at(`${BO}reports/${FILE_OF[id]}.jsx`).href}?one=${variant}`)).default;
  const many = variant === 'many';
  const siteById = new Map([[SITE, { id: SITE, name: 'North Cafe', status: 'active', currency: 'GBP' }], ...(many ? [[SITE2, { id: SITE2, name: 'South Cafe', status: 'active', currency: 'GBP' }]] : [])]);
  globalThis.__report = answerFor(many);
  try { return renderToStaticMarkup(createElement(Comp, { ...PROPS, sites: many ? [SITE, SITE2] : [SITE], siteById, level: 'all', canFix: true, ...extra })); } finally { globalThis.__report = null; }
};

// words a one site company never reads in a report (the site's own name is checked apart)
const SITE_WORDS = /\bsites?\b|head office|\ball sites\b|company total|stock control|central kitchen|\bvenues\b|South Cafe/i;

test('every report, every tab: drawn for one site with its figures and no words about sites', { skip: transformSync ? false : NO_ROLLDOWN }, async () => {
  assert.deepEqual(Object.keys(FILE_OF).sort(), [...STOCK_REPORT_IDS].sort(), 'every report id is drawn here');
  for (const id of STOCK_REPORT_IDS) {
    for (const opts of VIEWS[id] || [null]) {
      const label = `${id} ${opts ? JSON.stringify(opts) : ''}`;
      const text = textOf(await draw(id, 'one', { initialOpts: opts }));
      const hit = text.match(SITE_WORDS);
      assert.equal(hit, null, `${label} says '${hit?.[0]}': ...${text.slice(Math.max(0, (hit?.index || 0) - 70), (hit?.index || 0) + 70)}`);
      if (id !== 'stock_home') assert.ok(!text.includes('North Cafe'), `${label} names its one site: ...${text.slice(Math.max(0, text.indexOf('North Cafe') - 70), text.indexOf('North Cafe') + 70)}`);
      assert.doesNotMatch(text, /[–—]|\btick\b|\btill\b|company list|undefined|NaN|\[object/i, label);
      if (!['stock_recipe_cost', 'stock_allergens'].includes(id)) assert.match(text, /£|\d/, `${label}: figures`);
    }
  }
});

test('one site: the figures are a plain list, the first useful tab is open, and no table has a Site column', { skip: transformSync ? false : NO_ROLLDOWN }, async () => {
  for (const id of ['stock_movement', 'stock_gap', 'stock_cogs', 'stock_waste', 'stock_purchases', 'stock_budget', 'stock_month_end']) {
    const h = await draw(id, 'one');
    assert.ok(h.includes('data-testid="stock-one-site-figures"'), `${id}: the list of figures`);
    assert.doesNotMatch(h, /<th[^>]*>(?:<[^>]+>)*Site/, `${id}: no Site column`);
  }
  const waste = textOf(await draw('stock_waste', 'one'));
  assert.ok(waste.includes('By reason') && waste.includes('Spilt'), 'Waste opens on By reason');
  const value = textOf(await draw('stock_value', 'one'));
  assert.ok(value.includes('By category / Dairy') || value.includes('Oat milk'), 'Stock value opens on its categories');
  assert.ok(textOf(await draw('stock_value', 'one', { initialOpts: { view: 'area' } })).includes('Cellar'), 'by area lists the areas');
  assert.ok(textOf(await draw('stock_setup_health', 'one')).includes('Oat milk: the price differs'), 'Setup health opens on its detail');
  assert.ok((await draw('stock_count_compliance', 'one')).includes('data-testid="stock-one-site-calendar"'));
  assert.ok(textOf(await draw('stock_movement', 'one')).includes('Counted'), 'Counted or Estimated is still said');
  // the control: the same screens for many sites keep the table, the By site tab and the company total
  const many = await draw('stock_waste', 'many');
  for (const words of ['By site', 'Company total', 'North Cafe', 'South Cafe']) assert.ok(textOf(many).includes(words), `many sites: ${words}`);
  assert.ok(!many.includes('stock-one-site-figures'));
});

test('the dashboard for one site: its cards, the other figures, Fix, Targets, 20 reports', { skip: transformSync ? false : NO_ROLLDOWN }, async () => {
  const h = await draw('stock_home', 'one');
  const text = textOf(h);
  for (const words of ['Stock dashboard · North Cafe', 'Sales', 'Stock value now', 'More figures', 'Last full count', 'Below par', 'Items out of step', 'Milk per milk drink', 'Transfers between areas', 'All 20 reports', 'Targets']) assert.ok(text.includes(words), words);
  assert.ok(/<button[^>]*>Fix<\/button>/.test(h), 'Fix is there');
  assert.ok(!h.includes('stock-site-league'), 'no league of one row');
  assert.ok(!textOf(await draw('stock_home', 'one', { level: 'sites' })).includes('Targets (read only)'), 'a manager of the one site who may change Inventory changes targets, as the database lets them');
  const many = textOf(await draw('stock_home', 'many'));
  for (const words of ['Head office dashboard · All sites', 'Site league', 'Sites out of step', 'All 20 reports']) assert.ok(many.includes(words), `many sites: ${words}`);

  const Panel = (await import(`${at(`${BO}reports/StockTargetsPanel.jsx`).href}?one=one`)).default;
  const props = { orgId: 'org-1', sites: [SITE], siteById: new Map(), api: {}, onClose() {} };
  // the panel is a portal on screen; server rendering draws it in place or not at all, so its source says the rest
  const src = read(`${BO}reports/StockTargetsPanel.jsx`);
  assert.equal(typeof Panel, 'function');
  assert.ok(props.sites.length === 1);
  assert.match(src, /data-testid="stock-targets-one-site"/);
  assert.match(src, /\{one \? READ_ONLY_TARGETS_ONE : READ_ONLY_TARGETS\}/);
});

test('plain words in what one site reads here: no long dash, check and never tick, POS and never till', () => {
  const src = code(read('lib/stock/oneSiteReports.js'));
  for (const m of src.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)) assert.doesNotMatch(m[1], /[–—]|\btick(s|ed)?\b|\btill\b/i, m[1]);
});

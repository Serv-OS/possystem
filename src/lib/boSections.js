// Back Office section access: which parts of Back Office a login is shown (8 Oct 2026).
//
// Peter: "from the back office when we can invite someone to the back office we need to be able
// to limit what they can see via each tab. MO is a franchisee, we want him to be able to login to
// the back office. But he cannot mess with menus, inventory, produce etc. We only want to give
// him access to workforce, reports, team and customers, nothing else."
//
// THIS IS A SCREEN LOCK, NOT A DATABASE LOCK. A section a login may not open is gone from the
// sidebar and can never render, by any route. What the DATABASE lets that login read and write
// is unchanged: it is still decided by which venues the login is linked to. Never describe this
// as more than hiding screens.
//
// The rules:
//   * 15 top level sections, one stable key each (the list is in
//     supabase/functions/_shared/boSectionRules.js, shared with the create-user function).
//   * user_profiles.bo_sections: null = everything (every login before today, and the default).
//     A list = ONLY those sections.
//   * Owners and ServOS staff always open everything.
//   * A route that is in NO section (the in-app Company Admin, an unknown wf- route) is open
//     only to a login that opens everything.
//   * One function decides, canOpenRoute(). The sidebar, the route setter and the render all ask
//     it (src/backoffice/BackOfficeApp.jsx).
//
// Pure: no React, no Supabase. The sidebar list lives HERE so the app and these rules read one
// list. Tests that used to read it out of BackOfficeApp.jsx read this file now.

import {
  BO_SECTION_KEYS, EVERYTHING_ROLES, isEverythingRole, checkSections, storedSections,
  allowedKeys, capSections, withinSections, sameSections, isSectionsColumnMissing, sectionsFromAnswer,
} from '../../supabase/functions/_shared/boSectionRules.js';
// One reading of "that column is not there yet" for the whole app (PGRST204, 42703, the wording).
import { isMissingColumnError } from './kds/kdsSettings.js';
// 5.12.57: the Workforce menu names the tip pool for the venue's country (the region follows the
// venue's currency, as everywhere).
import { regionOf } from '../../supabase/functions/_shared/regionPack.js';
import { getActiveCurrencyCode } from './currency.js';

export {
  BO_SECTION_KEYS, EVERYTHING_ROLES, isEverythingRole, checkSections, storedSections,
  allowedKeys, capSections, withinSections, sameSections, isSectionsColumnMissing, sectionsFromAnswer,
};

// ── The sidebar ─────────────────────────────────────────────────────────────
// Moved here from BackOfficeApp.jsx on 8 Oct 2026, unchanged. Keep each row's shape exactly
// (label, icon, then single or children): src/lib/boSidebar.test.js and
// src/lib/ops/documentsFormsWiring.test.js read the rows as text.
//
// v5.5.367 ServOS: intent-based sidebar IA. Every child keeps the existing section id (route)
// from NAV in BackOfficeApp.jsx: this regroups, never re-wires.
// `single` = the header navigates straight to that route; `children` = a
// collapsible accordion of existing routes.
export const NAV_IA = [
  { label:'Overview',   icon:'home',      single:'overview' },
  // 5.12.233: the AI Manager, its own row under Overview. Same section key as Overview
  // (SECTION_ALIAS_LABELS): whoever may open the dashboard may open the AI Manager.
  { label:'AI Manager', icon:'ai',        single:'ai-manager' },
  // 16 Nov 2026, Head office hub (Mozz Pizza's leadership app). No section key of its own: a row with
  // no key fails closed, so only a login that opens everything (owners, ServOS, an unlimited login)
  // is shown it. A franchisee with a list never sees it. Adding a 16th key needs the shared rules
  // and the user_profiles CHECK changed together (boSectionRules.js, 20261008a), not done here.
  { label:'Head office', icon:'home',     beta:true, children:[['hq-scorecard','Scorecard'],['hq-departments','Departments'],['hq-projects','Internal projects'],['hq-checkin','Weekly check in'],['hq-numbers','Daily numbers'],['hq-safe','Safe and banking'],['hq-targets','Targets']] },
  { label:'Menu',       icon:'list',      children:[['menu','Items & modifiers'],['multi-site-menu','Multi site menu'],['discounts','Discounts'],['tax','Tax & VAT'],['challenge21','Challenge ID']] },   // uk only: a US venue reads TAX_LABEL_WHEN_US (Tax)
  { label:'Floor plan', icon:'floor',     single:'floorplan' },
  { label:'Inventory',  icon:'inventory', children:[['stock-overview','Overview'],['stock-items','Stock items'],['stock-areas','Stock areas'],['stock-transfers','Transfers'],['stock-counts','Stock counts'],['wastage','Wastage'],['inventory','Daily counts'],['stock-reports','Reports']] },
  { label:'Produce',    icon:'inventory', children:[['recipes','Recipes'],['prep','Prep'],['batches','Batches'],['central-kitchen','Central kitchen']] },
  { label:'Purchasing', icon:'channels',  children:[['order-pad','Order pad'],['due-to-order','Due to order'],['forecast','Forecast'],['suppliers','Suppliers'],['purchase-orders','Orders'],['stock-deliveries','Deliveries'],['invoices','Invoices'],['credits','Credits'],['price-changes','Price changes'],['budgets','Budgets']] },
  { label:'Operations', icon:'inventory', children:[['ops-overview','Compliance'],['ops-temperature','Temperature'],['ops-checklists','Checklists'],['ops-prep','Prep schedule'],['ops-maintenance','Maintenance'],['ops-notifications','Alert rules'],['ops-compliance','Calendar'],['ops-documents','Documents'],['ops-forms','Forms'],['ops-devices','Devices']] },
  { label:'Team',       icon:'user',      single:'staff' },
  { label:'Workforce',  icon:'team',      children:[['wf-dashboard','Dashboard'],['wf-rota','Rota'],['wf-timesheets','Timesheets'],['wf-payroll','Payroll'],['wf-timeoff','Time off & availability'],['wf-staff','Staff'],['wf-onboarding','Onboarding'],['wf-compliance','Compliance'],['wf-training','Training'],['wf-pay','Positions & rates'],['wf-tronc','Tronc / tips'],['wf-announce','Announcements'],['wf-chat','Team chat'],['wf-settings','Workforce settings']] },
  { label:'Customers',  icon:'customers', children:[['customers','Customers'],['promotions','Promotions'],['segments','Segments'],['campaigns','Campaigns'],['quicksend','Quick send'],['marketing-forms','Forms'],['workflows','Automations'],['marketing-reports','Marketing report'],['website-report','Website report'],['compliance','Marketing compliance'],['wifi','WiFi'],['reviews','Reviews'],['loyalty','Loyalty'],['giftcards','Gift cards'],['messages','Messages']] },
  { label:'Channels',   icon:'channels',  children:[['online','Online ordering'],['catering','Catering ordering'],['catering-orders','Advance orders'],['hubrise','3rd Party orders'],['uber-direct','Delivery'],['deliveries-live','Deliveries (live)'],['waitlist','Tables Ready'],['table-bookings','Table bookings'],['packages','Packages & events'],['menu-appearance','Appearance'],['kiosks','Kiosks'],['menuboards','Menu boards'],['order-screens','Order screens'],['print-menu','Print menu']] },
  { label:'Hardware',   icon:'hardware',  children:[['devices','Terminals'],['profiles','Device profiles'],['printers','Printers'],['printing','Production printing'],['cardreaders','Card readers'],['cashdrawers','Cash drawers'],['network','Network & sync']] },
  { label:'Reports',    icon:'reports',   children:[['reports','All reports'],['stock-gp','Stock and GP'],['shift','Shifts'],['eod','Close day'],['pettycash','Petty cash'],['waitlist-insights','Tables Ready'],['food-hall-rent','Food hall rent']] },
  { label:'Card payments', icon:'card',   single:'card-payments' },
  { label:'Settings',   icon:'settings',  children:[['location','Location settings'],['security','Sign in security'],['servos-messages','Messages from ServOS'],['billing','Billing'],['receipt','Receipt'],['sending-domain','Email domain'],['xero','Xero (accounting)'],['quickbooks','QuickBooks (accounting)'],['ai','AI assistant']] },
];

// ── Section keys ────────────────────────────────────────────────────────────
// Sidebar label to stable key. Kept beside the rows, not inside them, so the row shape the
// sidebar tests read stays as it is. A row whose label is NOT here has no key: it shows only
// for a login that opens everything (fail closed), and boSections.test.js fails until it is added.
export const SECTION_KEY_BY_LABEL = Object.freeze({
  'Overview': 'overview',
  'Menu': 'menu',
  'Floor plan': 'floorplan',
  'Inventory': 'inventory',
  'Produce': 'produce',
  'Purchasing': 'purchasing',
  'Operations': 'operations',
  'Team': 'team',
  'Workforce': 'workforce',
  'Customers': 'customers',
  'Channels': 'channels',
  'Hardware': 'hardware',
  'Reports': 'reports',
  'Card payments': 'card-payments',
  'Settings': 'settings',
});

// 5.12.233: rows that share another row's key (no 16th key, no database change). Never a tick box
// of their own: SECTIONS lists each key once.
export const SECTION_ALIAS_LABELS = Object.freeze({ 'AI Manager': 'overview' });

/** The key of a sidebar row, or null when the row has none. */
export function sectionKeyOfRow(row) {
  const own = (o) => row && Object.prototype.hasOwnProperty.call(o, row.label);
  const key = own(SECTION_KEY_BY_LABEL) ? SECTION_KEY_BY_LABEL[row.label] : own(SECTION_ALIAS_LABELS) ? SECTION_ALIAS_LABELS[row.label] : null;
  return key && BO_SECTION_KEYS.includes(key) ? key : null;
}

/** Every route id a sidebar row leads to. */
export function routesOfRow(row) {
  if (!row) return [];
  if (row.single) return [row.single];
  return (row.children || []).map((c) => c[0]);
}

/** [{ key, label }] for the 15 sections, in sidebar order. For tick boxes and plain wording. */
export const SECTIONS = Object.freeze(
  NAV_IA.filter((row) => !Object.prototype.hasOwnProperty.call(SECTION_ALIAS_LABELS, row.label))
    .map((row) => ({ key: sectionKeyOfRow(row), label: row.label })).filter((s) => s.key),
);

/**
 * Route id to section key, built FROM the sidebar (never typed out a second time).
 * Route ids and section keys are different things that share some spellings ('menu',
 * 'inventory', 'customers', 'reports'): never test a route id against the key list.
 */
export function buildRouteSections(nav = NAV_IA) {
  const map = new Map();
  for (const row of nav) {
    const key = sectionKeyOfRow(row);
    if (!key) continue;
    for (const id of routesOfRow(row)) if (!map.has(id)) map.set(id, key);
  }
  return map;
}
const ROUTE_SECTIONS = buildRouteSections(NAV_IA);

/** The section a route belongs to, or null when it belongs to none. */
export function sectionKeyOfRoute(routeId) {
  return typeof routeId === 'string' && ROUTE_SECTIONS.has(routeId) ? ROUTE_SECTIONS.get(routeId) : null;
}

// ── Routes with a gate of their own (17 Oct 2026, v5.11.75) ────────────────
// Peter: "I only want people to be able to access it if we add them from the admin area."
// The Multi site menu sits under Menu (so a login limited away from Menu never sees it either),
// and on top it opens ONLY for a login ServOS added by name while the company is switched on:
// profile.multiSiteMenu.canOpen, read with msm_my_access (src/lib/msm/msmData.js readAccess,
// which fails closed). Owners and ServOS staff are NOT let in automatically. Anything else
// (not read yet, not installed, a failed read, switched off) is no.
export const MSM_ROUTE = 'multi-site-menu';
export const FOOD_HALL_RENT_ROUTE = 'food-hall-rent';

// ── Stock and GP (v5.11.92, multi site stock Drop 4a, contract 2.2) ────────────────────────
// Reports > Stock and GP is the head office reports home for a MULTI SITE company: it opens once
// the stock site scope has loaded (profile.stock.ready) and says the company has two or more open
// sites (profile.stock.multi), for a login whose Back Office sections include one of Inventory,
// Produce or Purchasing (or every section). Inventory > Reports (stock-reports) forwards there for
// that company (STOCK_REPORTS_ALIAS in setSection) and its own gate closes, so one route holds the
// stock reports. While the scope is still loading both gates keep today's answer: stock-reports
// open, stock-gp hidden, so nothing a one site company has disappears for a moment.
export const STOCK_GP_ROUTE = 'stock-gp';
export const STOCK_REPORTS_ROUTE = 'stock-reports';
// Multi site stock Drop 3 (v5.11.96, map 2.2): the new Purchasing screens and Central kitchen open
// only for a company with 2 or more open sites once the stock scope has loaded (Peter: one site
// companies keep exactly today's screens). While the scope loads every one of these answers no.
// Since then (v5.12.299, 14 Dec 2026, below) every one of them but Central kitchen opens for a one site
// company too.
const stockMulti = (profile) => !!profile && typeof profile === 'object' && profile.stock?.multi === true;
const stockReady = (p) => stockMulti(p) && p.stock?.ready === true;
// 5.12.318 (Peter, 16 Dec 2026: every function for every company, one site too): Stock and GP opens once the
// company was read, whatever the number of sites. A one site company keeps Inventory > Reports as well (its
// Movements ledger and Recipe GP), so nothing it uses goes; 2 or more sites are forwarded to Stock and GP as before.
const stockReportsOpen = (p) => !!p && typeof p === 'object' && p.stock?.ready === true && (p.stock.company === true || p.stock.multi === true);
const stockReadyMulti = stockReady;
const sectionsAllowStock = (p) => { const a = allowedKeys(p); return a === null || ['inventory', 'produce', 'purchasing'].some((k) => a.includes(k)); };
// v5.12.299 (Peter, 12 Dec 2026: "build so it works for anyone, so why exclude"): the sales forecast
// flow is for EVERY company, one site or many. Purchasing > Forecast opens once the stock scope has
// loaded, whatever the number of sites.
const stockScopeLoaded = (p) => !!p && typeof p === 'object' && p.stock?.ready === true;
// 14 Dec 2026 (owner's rule: no feature only for many sites): Due to order, Deliveries, Credits and Budgets
// open for a one site company too. They read by company (sc.orgId), so a one site company needs its scope
// READ from the database (companyKnown). A failed or timed out read falls back to the one site answer with
// no company: these four then stay closed, as they were before, for one site and many sites alike (the
// fallback says multi false). A multi site company keeps exactly its old gate. Central kitchen stays multi
// site: one site has no kitchen of its own to send from.
const stockCompanyScreen = (p) => stockReady(p) || (stockScopeLoaded(p) && p.stock?.companyKnown === true);

// v5.12.180 (1 Dec 2026): Settings > Billing shows the venue's ServOS invoices and card. Owners and
// managers only (and ServOS staff); the bo-billing function checks the same on the server.
export const BILLING_ROUTE = 'billing';
const billingRole = (p) => !!p && typeof p === 'object' && ['owner', 'manager', 'super_admin'].includes(String(p.role || '').toLowerCase());

// Operations > Prep schedule shows only for a login that cannot open Produce > Prep (where it now lives).
const produceOpen = (p) => { const a = allowedKeys(p); return a === null || a.includes('produce'); };

const ROUTE_GATES = Object.freeze({
  'ops-prep': (p) => !produceOpen(p),
  [BILLING_ROUTE]: billingRole,
  [MSM_ROUTE]: (profile) => !!profile && typeof profile === 'object' && profile.multiSiteMenu?.canOpen === true,
  // 20 Dec 2026: the basic food hall rent report shows only for a company that is a food hall
  // (food_hall_rent_rules found it); until that answers, and on any failure, it stays hidden.
  [FOOD_HALL_RENT_ROUTE]: (p) => !!p && typeof p === 'object' && p.foodHall?.isHall === true,
  [STOCK_GP_ROUTE]: (p) => stockReportsOpen(p) && sectionsAllowStock(p),
  [STOCK_REPORTS_ROUTE]: (p) => !stockReadyMulti(p),
  'central-kitchen': (p) => stockReady(p) && p.stock.hasKitchen === true && (p.stock.level === 'all' || p.stock.reachesKitchen === true),
  'due-to-order': stockCompanyScreen, // 14 Dec 2026 (owner's rule: no feature only for many sites)
  forecast: stockScopeLoaded,
  'stock-deliveries': stockCompanyScreen,
  credits: stockCompanyScreen,
  budgets: stockCompanyScreen,
});

/**
 * The route to open for the one asked: Inventory > Reports (stock-reports) becomes Reports > Stock
 * and GP (stock-gp) for a multi site company once its scope is ready; every other route, and a
 * one site company, is left exactly as asked. canOpenRoute still decides after this.
 */
// 5.12.308: Operations > Prep schedule moved into Produce > Prep (its list sits there as Schedule and times).
// The old route opens Prep for a login that may open Prep. A login with Operations but not Produce keeps
// Operations > Prep schedule (review, 16 Dec 2026): it stays in the sidebar for them alone (its gate).
export const OLD_ROUTES = Object.freeze({ 'ops-prep': 'prep' });
export const newRouteOf = (r, profile) => (typeof r === 'string' && Object.prototype.hasOwnProperty.call(OLD_ROUTES, r)
  && canOpenRoute(OLD_ROUTES[r], profile) ? OLD_ROUTES[r] : r);

export const STOCK_REPORTS_ALIAS = (asked, profile) => { const next = newRouteOf(asked, profile); return (next === STOCK_REPORTS_ROUTE && stockReadyMulti(profile) ? STOCK_GP_ROUTE : next); };

// ── Beta features (18 Oct 2026, Peter: a small BETA tag next to the feature's name) ────────
// The routes whose sidebar row, top bar title and page heading carry the BETA tag. The tag is
// src/components/BetaTag.js; the screens ask isBetaRoute() and render it for these routes only.
// 23 Nov 2026 (Peter, releasing the head office hub: "mark as beta"): every hub route, and the
// sidebar group itself (NAV row `beta: true`) and the Owner app card, carry the tag.
export const HQ_ROUTES = Object.freeze(['hq-scorecard', 'hq-departments', 'hq-projects', 'hq-checkin', 'hq-numbers', 'hq-safe', 'hq-targets']);
export const BETA_ROUTES = new Set([MSM_ROUTE, ...HQ_ROUTES]);
export function isBetaRoute(routeId) {
  return typeof routeId === 'string' && BETA_ROUTES.has(routeId);
}

/** Does a route's own gate (if it has one) let this login in? Routes with no gate: yes. */
export function routeGateOk(routeId, profile) {
  const gate = typeof routeId === 'string' && Object.prototype.hasOwnProperty.call(ROUTE_GATES, routeId) ? ROUTE_GATES[routeId] : null;
  return gate ? gate(profile) : true;
}

// The rows with every gated child this login may not open taken out (a group left with no child
// goes too). The same array comes back when nothing was taken out.
function withoutGatedChildren(rows, profile) {
  let changed = false;
  const out = [];
  for (const row of rows) {
    if (!row.children) { out.push(row); continue; }
    const kids = row.children.filter((c) => routeGateOk(c[0], profile));
    if (kids.length === row.children.length) { out.push(row); continue; }
    changed = true;
    if (kids.length) out.push({ ...row, children: kids });
  }
  return changed ? out : rows;
}

/** A login that opens everything (mock mode has no login at all: it is the demo owner). */
export const EVERYTHING = Object.freeze({ role: 'owner', sections: null });

/**
 * THE rule. May this login open this route?
 *   everything (null list, owner, ServOS): yes, any route, as before 8 Oct 2026;
 *   a list: only a route whose section is on it. A route in no section is refused.
 * This hides screens. It is not a database lock (see the top of this file).
 */
export function canOpenRoute(routeId, profile) {
  if (!routeGateOk(routeId, profile)) return false;
  const allowed = allowedKeys(profile);
  if (allowed === null) return true;
  const key = sectionKeyOfRoute(routeId);
  return !!key && allowed.includes(key);
}

// ── Labels for multi site companies (v5.11.89, multi site stock Drop 1, map 2.2) ────────────
// The approved mockup calls Batches "Batch and prep" for a multi site company; a one site company
// keeps "Batches" (Rule 2: one site companies see exactly today's sidebar). Applied by filterNav and
// by the top bar title (routeLabel). The rows in NAV_IA keep today's labels.
export const LABEL_WHEN_MULTI = Object.freeze({ batches: 'Batch and prep' });

// The rows with every child in LABEL_WHEN_MULTI relabelled (a new row only where one changed).
function withMultiLabels(rows) {
  let changed = false;
  const out = rows.map((row) => {
    if (!row.children || !row.children.some((c) => Object.prototype.hasOwnProperty.call(LABEL_WHEN_MULTI, c[0]))) return row;
    changed = true;
    return { ...row, children: row.children.map((c) => (Object.prototype.hasOwnProperty.call(LABEL_WHEN_MULTI, c[0]) ? [c[0], LABEL_WHEN_MULTI[c[0]]] : c)) };
  });
  return changed ? out : rows;
}

// 5.12.57 (US basics, batch 6: tax): a US venue has no VAT, so its Menu row says "Tax".
export const TAX_LABEL_WHEN_US = Object.freeze({ tax: 'Tax' });
/**
 * The name a route shows in the top bar: its multi site label for a multi site company, else the
 * caller's own label (today's NAV title), unchanged.
 */
export function routeLabel(routeId, fallback, profile) {
  if (stockMulti(profile) && typeof routeId === 'string' && Object.prototype.hasOwnProperty.call(LABEL_WHEN_MULTI, routeId)) return LABEL_WHEN_MULTI[routeId];
  // 5.12.57 (batch 6, tax): the top bar title of the Tax page says Tax at a US venue (it has no VAT).
  if (typeof routeId === 'string' && Object.prototype.hasOwnProperty.call(TAX_LABEL_WHEN_US, routeId) && regionOf(getActiveCurrencyCode()) === 'US') return TAX_LABEL_WHEN_US[routeId];
  if (routeId === 'wastage' && regionOf(getActiveCurrencyCode()) === 'US') return LABEL_WHEN_US.wastage;   // 5.12.313
  return fallback;
}

/**
 * profile.stock (map 2.2) from the stock site scope (src/lib/stock/siteScope.js): null while it
 * loads, so ready is false and multi is false, and nothing a one site company has today changes.
 * companyKnown (14 Dec 2026): the scope was read from the database and names the company. A failed
 * or timed out read (oneSiteScope, failed true, orgId null) is ready but not companyKnown.
 */
export function stockAccessOf(scope) {
  return {
    ready: !!scope,
    companyKnown: !!scope && !scope.failed && !!scope.orgId,
    multi: !!scope?.multi,
    company: !!scope && !scope.failed && !!scope.orgId,   // 5.12.318: which screens (siteScope.js companyScreens)
    level: scope?.level || 'sites',
    hasKitchen: (scope?.kitchens || []).length > 0,
    reachesKitchen: (scope?.kitchens || []).some((id) => (scope?.sites || []).some((s) => s.id === id)),
    sections: scope?.sections ?? null,
  };
}

/**
 * The sidebar rows this login is shown. Everything = the list as it is. A multi site company
 * (profile.stock.multi) sees the LABEL_WHEN_MULTI names; anyone else gets the same rows back.
 */
export function filterNav(nav, profile) {
  const allowed = allowedKeys(profile);
  const rows = allowed === null ? nav : nav.filter((row) => { const key = sectionKeyOfRow(row); return !!key && allowed.includes(key); });
  const shown = withoutGatedChildren(rows, profile);
  return withCountryLabels(stockMulti(profile) ? withMultiLabels(shown) : shown);
}

// 5.12.57 (US basics, pay law): a US venue's Workforce menu says "Tip pool"; "Tronc" is a UK word.
// 5.12.311: and "Schedule", not "Rota".
// A UK venue's rows are returned untouched (the same array).
// 5.12.313: and "Waste", as the POS button says.
export const LABEL_WHEN_US = Object.freeze({ 'wf-tronc': 'Tip pool', 'wf-rota': 'Schedule', wastage: 'Waste' });
const US_LABELS = Object.freeze({ ...LABEL_WHEN_US, ...TAX_LABEL_WHEN_US });
function withCountryLabels(rows, country = regionOf(getActiveCurrencyCode())) {
  if (country !== 'US') return rows;
  return rows.map((row) => (row.children && row.children.some((c) => Object.prototype.hasOwnProperty.call(US_LABELS, c[0]))
    ? { ...row, children: row.children.map((c) => (Object.prototype.hasOwnProperty.call(US_LABELS, c[0]) ? [c[0], US_LABELS[c[0]]] : c)) }
    : row));
}

/** Where a login lands: the first route of its first section in sidebar order, or null for none. */
export function firstAllowedRoute(profile, nav = NAV_IA) {
  for (const row of filterNav(nav, profile)) {
    const first = routesOfRow(row)[0];
    if (first) return first;
  }
  return null;
}

/**
 * The route to show for a route that was asked for: itself when the login may open it, else
 * where the login lands (null when it may open nothing at all). Every way in goes through here.
 */
export function guardRoute(routeId, profile) {
  return canOpenRoute(routeId, profile) ? routeId : firstAllowedRoute(profile);
}

// Push to POS sits in the top bar on every screen and belongs to no section. It sends the menu
// (with discounts and tax), the floor plan and the device profiles to the tills, so it is shown
// only to a login that may open one of the sections it sends. A franchisee with Team, Workforce,
// Customers and Reports never sees it, so he cannot put somebody's half finished menu live.
export const PUSH_TO_POS_SECTIONS = Object.freeze(['menu', 'floorplan', 'hardware']);
export function canPushToPos(profile) {
  const allowed = allowedKeys(profile);
  return allowed === null || PUSH_TO_POS_SECTIONS.some((k) => allowed.includes(k));
}

// ── The Team screen ─────────────────────────────────────────────────────────

/** The shortcut Peter asked for by name: "workforce, reports, team and customers, nothing else". */
export const FRANCHISEE_SECTIONS = Object.freeze(['workforce', 'reports', 'team', 'customers']);

/** Ticked boxes to what is stored: every box ticked is "everything", kept as null. */
export function sectionsToStore(ticked) {
  const list = storedSections(Array.isArray(ticked) ? ticked : []);
  return list.length === BO_SECTION_KEYS.length ? null : list;
}

/** What is stored to ticked boxes: null ticks all 15. */
export function sectionsToTicks(stored) {
  return stored === null ? [...BO_SECTION_KEYS] : storedSections(stored);
}

/** Plain words for what a login can open: "Everything", "Nothing", or the section names. */
export function describeSections(stored) {
  if (stored === null) return 'Everything';
  const list = storedSections(stored);
  if (!list.length) return 'Nothing';
  return SECTIONS.filter((s) => list.includes(s.key)).map((s) => s.label).join(', ');
}

/**
 * Who is offered the tick boxes for a login (the database decides again in set_bo_sections):
 * an owner or ServOS staff, never for their own login, never for an owner's or ServOS's login.
 */
export function canEditSectionsFor({ callerRole, callerId, targetId, targetRole } = {}) {
  if (!isEverythingRole(callerRole)) return false;
  if (!targetId || !callerId || targetId === callerId) return false;
  if (isEverythingRole(targetRole)) return false;
  return true;
}

/**
 * May this person switch a login's Back Office access ON? Off is always allowed (it only takes
 * away). On is allowed when the login opens nothing this person cannot: a person who opens
 * everything (mySections null) may switch on any login; a limited person may not switch on an
 * unlimited login, one whose list is not known (undefined), or one with a wider list.
 * Review, 8 Oct 2026: without this a limited login could undo the switch off that grantBOAccess
 * does when a new login's limit did not land, or switch an unlimited teammate login back on
 * after the owner turned it off. The database says the same (user_profiles_bo_sections_guard in
 * supabase/migrations/20261008a_OPS_bo_sections.sql); this is the plain word on the screen.
 */
export function canSwitchLoginOn(targetSections, mySections) {
  if (mySections === null) return true;
  return withinSections(targetSections, mySections);
}

// ── Reading the signed in login's own profile (decision 8) ──────────────────
// Only "that column does not exist" means a feature is not installed. bo_sections missing =
// section access is not installed, and everyone opens everything, exactly as before 8 Oct 2026.
// ANY other failure (the network, a refusal, no row) must never widen access: the caller shows
// "Could not load your access. Try again." and no sidebar at all.
// v5.11.84 (multi site stock Drop 0): stock_control is read too (the login's Stock control setting,
// decision 1), and it is OPTIONAL: a web build that reaches a database before Drop 0a, or after its
// rollback drops the column, must never lock anyone out of Back Office. Missing reads as null.
export const PROFILE_COLUMNS = Object.freeze(['role', 'org_id', 'location_id', 'bo_access', 'bo_sections', 'stock_control']);
/** The columns the read may go without, and only when the database names that very column. */
export const OPTIONAL_PROFILE_COLUMNS = Object.freeze(['bo_sections', 'bo_access', 'stock_control']);

/** The optional column this error says is missing, or null for any other error. */
export function missingProfileColumn(error, alreadyDropped = []) {
  if (!error) return null;
  return OPTIONAL_PROFILE_COLUMNS.find((c) => !alreadyDropped.includes(c) && isMissingColumnError(error, c)) || null;
}

/**
 * Read the profile through `readColumns(columnList)` (the caller's own Supabase read, which
 * answers { data, error }). At most four reads (one more per optional column the database lacks).
 *   { ok: true, row, sectionsInstalled }   sectionsInstalled false = the column is not there yet
 *   { ok: false, error }                   stop: nothing is known about this login
 */
export async function readProfileRow(readColumns) {
  const dropped = [];
  for (;;) {
    let res;
    try { res = await readColumns(PROFILE_COLUMNS.filter((c) => !dropped.includes(c)).join(', ')); }
    catch (e) { return { ok: false, error: e }; }
    const gone = missingProfileColumn(res?.error, dropped);
    if (gone) { dropped.push(gone); continue; }
    if (res?.error || !res?.data) return { ok: false, error: res?.error || null };
    return { ok: true, row: res.data, sectionsInstalled: !dropped.includes('bo_sections') };
  }
}

/**
 * Who is signed in, for the rules above, from the profile row. Not installed = everything.
 * Installed = what is stored, read strictly (anything that is not null or a list is nothing).
 */
export function sectionsFromProfileRow(row, sectionsInstalled) {
  if (!sectionsInstalled) return null;
  return storedSections(row ? row.bo_sections : undefined);
}

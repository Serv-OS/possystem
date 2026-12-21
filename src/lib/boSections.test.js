// 8 Oct 2026: Back Office section access. Peter: "from the back office when we can invite someone
// to the back office we need to be able to limit what they can see via each tab. MO is a
// franchisee ... he cannot mess with menus, inventory, produce etc. We only want to give him
// access to workforce, reports, team and customers, nothing else."
//
// The rules are pure (lib/boSections.js and supabase/functions/_shared/boSectionRules.js). The
// rest of this file pins the wiring: one list of keys in three places, the render guard and the
// setter guard in the screen, the fail closed profile read, and create-user holding the
// "never more than its creator" rule.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  NAV_IA, SECTIONS, SECTION_KEY_BY_LABEL, BO_SECTION_KEYS, EVERYTHING, FRANCHISEE_SECTIONS, PUSH_TO_POS_SECTIONS,
  allowedKeys, canOpenRoute, firstAllowedRoute, filterNav, guardRoute, capSections, canPushToPos,
  sectionKeyOfRoute, sectionKeyOfRow, routesOfRow, buildRouteSections,
  sectionsToStore, sectionsToTicks, describeSections, canEditSectionsFor,
  checkSections, storedSections, withinSections, sameSections, sectionsFromAnswer, isEverythingRole,
  isSectionsColumnMissing, missingProfileColumn, readProfileRow, sectionsFromProfileRow, PROFILE_COLUMNS, OPTIONAL_PROFILE_COLUMNS,
  canSwitchLoginOn, MSM_ROUTE, FOOD_HALL_RENT_ROUTE, routeGateOk, STOCK_GP_ROUTE, STOCK_REPORTS_ROUTE, STOCK_REPORTS_ALIAS, LABEL_WHEN_MULTI,
} from './boSections.js';
import { planLoginSections } from '../../supabase/functions/_shared/boSectionRules.js';
import { oneSiteScope } from './stock/siteScope.js';

const read = (rel) => fs.readFileSync(new URL(rel, import.meta.url), 'utf8');
// Source without comments, so "the code never does X" reads statements only.
const code = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').filter((l) => !l.trim().startsWith('//')).join('\n');
const sqlCode = (src) => src.split('\n').filter((l) => !/^\s*--/.test(l)).map((l) => l.replace(/\s--.*$/, '')).join('\n');

const KEYS = ['overview', 'menu', 'floorplan', 'inventory', 'produce', 'purchasing', 'operations', 'team',
  'workforce', 'customers', 'channels', 'hardware', 'reports', 'card-payments', 'settings'];
const allRoutes = NAV_IA.flatMap(routesOfRow);
// 17 Oct 2026: the Multi site menu has a gate of its own on top of its section (only people
// ServOS added by name). Every rule below about "a section, all of it" means every route but that one.
// v5.11.96 (multi site stock Drop 3, map 2.2 and 2.4): six more routes carry a gate of their own,
// open only to a company with 2 or more open sites once its stock scope is read. A login with no
// stock scope (every profile below) is not shown them; boSections.stock.test.js covers the rest.
// v5.11.92 (multi site stock Drop 4a): Reports > Stock and GP has a gate too (a multi site company
// whose stock scope has loaded, in a login with Inventory, Produce or Purchasing). A profile with no
// stock scope at all, like every person below, never sees it either.
const STOCK_GATED = ['central-kitchen', 'due-to-order', 'forecast', 'stock-deliveries', 'credits', 'budgets'];
// 5.12.308: Operations > Prep schedule shows only for a login that cannot open Produce > Prep.
const GATED = [MSM_ROUTE, ...STOCK_GATED, STOCK_GP_ROUTE, 'ops-prep', FOOD_HALL_RENT_ROUTE];
const ungated = allRoutes.filter((id) => !GATED.includes(id));
const without = (nav, ids) => nav.map((r) => (r.children ? { ...r, children: r.children.filter((c) => !ids.includes(c[0])) } : r));
const NAV_NO_MSM = without(NAV_IA, GATED);
const NAV_NO_STOCK3 = without(NAV_IA, [...STOCK_GATED, STOCK_GP_ROUTE, 'ops-prep', FOOD_HALL_RENT_ROUTE]);
const MULTI_STOCK = { ready: true, multi: true, level: 'all', hasKitchen: false, reachesKitchen: false, sections: null };

// The people in the story.
const OWNER = { role: 'owner', sections: null };
const SERVOS = { role: 'super_admin', sections: null };
const MANAGER = { role: 'manager', sections: null };                                   // a manager nobody has limited
const MO = { role: 'manager', sections: ['workforce', 'reports', 'team', 'customers'] }; // the franchisee
const NOTHING = { role: 'manager', sections: [] };

// ── the list ────────────────────────────────────────────────────────────────

// 16 Nov 2026: the Head office hub is a 16th sidebar row with NO key of its own (a new key needs the
// shared rules and the user_profiles CHECK changed together). A row with no key fails closed: only a
// login that opens everything is shown it, and a login with a list never is (the test below).
const KEYLESS_ROWS = ['Head office'];
// 5.12.233: rows that share another row's key (AI Manager opens with Overview).
const ALIAS_ROWS = ['AI Manager'];
const keyed = (rows) => rows.filter((r) => !KEYLESS_ROWS.includes(r.label) && !ALIAS_ROWS.includes(r.label));

test('15 sections, the decided keys, in sidebar order', () => {
  assert.deepEqual([...BO_SECTION_KEYS], KEYS);
  assert.equal(NAV_IA.length, 17);
  assert.equal(sectionKeyOfRow(NAV_IA.find((r) => r.label === 'AI Manager')), 'overview', '5.12.233: AI Manager opens with Overview');
  assert.deepEqual(keyed(NAV_IA).map(sectionKeyOfRow), KEYS, 'every keyed sidebar row has its key, in order');
  assert.deepEqual(NAV_IA.filter((r) => KEYLESS_ROWS.includes(r.label)).map(sectionKeyOfRow), [null], 'Head office has no key');
  assert.equal(NAV_IA[1].label, 'AI Manager', 'right after Overview');
  assert.equal(NAV_IA[2].label, 'Head office', 'then Head office');
  assert.deepEqual(SECTIONS.map((s) => s.key), KEYS);
  assert.deepEqual(SECTIONS.map((s) => s.label), keyed(NAV_IA).map((r) => r.label));
  assert.equal(Object.keys(SECTION_KEY_BY_LABEL).length, 15, 'no label without a row');
  assert.ok(Object.isFrozen(BO_SECTION_KEYS) && Object.isFrozen(SECTIONS));
});

test('the route map is built from the sidebar: every route in exactly one section', () => {
  assert.equal(allRoutes.length, 103 + 7 + 1 + 1 + 1 + 1 + 1)   // 20 Dec 2026: food-hall-rent (Food hall rent) under Reports; 5.12.308: prep (Produce > Prep);   // 5.12.233: ai-manager (AI Manager)   // 5.12.180: billing (Billing) under Settings; 5.12.131: quickbooks (QuickBooks (accounting)) under Settings; 16 Nov 2026: the 7 hq- routes under Head office (no key, so they are in NO section); 5.12.67: website-report (Website report) under Customers; 5.12.40: marketing-forms (Forms) under Customers; 5.11.102: wf-chat (Team chat) under Workforce; 16 Oct 2026: stock-areas and stock-transfers under Inventory; 17 Oct: multi-site-menu under Menu; v5.11.96: the 6 Drop 3 stock routes; v5.11.92 (Drop 4a): stock-gp under Reports
  assert.equal(new Set(allRoutes).size, allRoutes.length, 'no route listed twice');
  const map = buildRouteSections(NAV_IA);
  assert.equal(map.size, allRoutes.length - 7, 'the 7 Head office routes are in no section');
  for (const row of NAV_IA) for (const id of routesOfRow(row)) assert.equal(sectionKeyOfRoute(id), sectionKeyOfRow(row), id);
  for (const id of ['hq-scorecard', 'hq-departments', 'hq-projects', 'hq-checkin', 'hq-numbers', 'hq-safe', 'hq-targets']) assert.equal(sectionKeyOfRoute(id), null, `${id} fails closed`);
  // Route ids and section keys share some spellings but are different things.
  assert.equal(sectionKeyOfRoute('staff'), 'team');
  assert.equal(sectionKeyOfRoute('inventory'), 'inventory');
  assert.equal(sectionKeyOfRoute('stock-reports'), 'inventory');
  assert.equal(sectionKeyOfRoute('stock-areas'), 'inventory', '16 Oct 2026: a Coffee Boy manager with Inventory reaches Stock areas');
  assert.equal(sectionKeyOfRoute('stock-transfers'), 'inventory');
  assert.equal(sectionKeyOfRoute('marketing-reports'), 'customers');
  assert.equal(sectionKeyOfRoute('security'), 'settings');
  assert.equal(sectionKeyOfRoute('team'), null, 'a section key is not a route');
  assert.equal(sectionKeyOfRoute('floor plan'), null);
  assert.equal(sectionKeyOfRoute('admin'), null, 'the in-app Company Admin is in no section');
  assert.equal(sectionKeyOfRoute('wf-anything'), null, 'an unknown wf- route is in no section');
  assert.equal(sectionKeyOfRoute(undefined), null);
  assert.equal(sectionKeyOfRoute(null), null);
  assert.equal(sectionKeyOfRoute('__proto__'), null);
});

test('a sidebar row with no key fails closed: only a login that opens everything is shown it', () => {
  const nav = [...NAV_IA, { label: 'Brand new', icon: 'home', single: 'brand-new' }];
  assert.equal(sectionKeyOfRow(nav[17]), null);
  assert.equal(buildRouteSections(nav).has('brand-new'), false);
  assert.equal(filterNav(nav, OWNER).length, 18);
  assert.equal(filterNav(nav, MANAGER).length, 18);
  assert.equal(filterNav(nav, MO).some((r) => r.label === 'Brand new'), false);
  // Even a list holding all 15 keys is a LIST: a new part is not on it.
  assert.equal(filterNav(nav, { role: 'manager', sections: [...KEYS] }).some((r) => r.label === 'Brand new'), false);
});

// ── who opens what ──────────────────────────────────────────────────────────

test('null is everything; owners and ServOS staff ignore any list', () => {
  assert.equal(allowedKeys(MANAGER), null);
  assert.equal(allowedKeys(OWNER), null);
  assert.equal(allowedKeys(SERVOS), null);
  assert.equal(allowedKeys({ role: 'owner', sections: ['team'] }), null, 'a list on an owner is ignored');
  assert.equal(allowedKeys({ role: 'super_admin', sections: [] }), null);
  assert.equal(allowedKeys({ role: 'Owner', sections: ['team'] }), null);
  assert.equal(allowedKeys(EVERYTHING), null);
  assert.equal(isEverythingRole('manager'), false);
  assert.equal(isEverythingRole(null), false);
  for (const who of [OWNER, SERVOS, MANAGER]) {
    for (const id of ungated) assert.equal(canOpenRoute(id, who), true, id);
    assert.equal(canOpenRoute(MSM_ROUTE, who), false, 'owners and ServOS are not let into the Multi site menu automatically');
    assert.equal(canOpenRoute('admin', who), true, 'a route in no section stays open to an unlimited login');
    assert.equal(canOpenRoute('wf-anything', who), true);
    assert.equal(firstAllowedRoute(who), 'overview');
    assert.deepEqual(filterNav(NAV_IA, who), NAV_NO_MSM, 'the sidebar as it is, less the Multi site menu, the gated stock routes and Stock and GP (no stock scope)');
    const named = { ...who, multiSiteMenu: { canOpen: true } };
    assert.deepEqual(filterNav(NAV_IA, named), NAV_NO_STOCK3, 'added by name: the sidebar as it is, less the gated stock routes and Stock and GP');
    assert.equal(guardRoute('menu', who), 'menu');
    // v5.11.92: a multi site company whose stock scope has loaded sees Stock and GP, and Inventory >
    // Reports is gone from its sidebar (the route forwards to Stock and GP: STOCK_REPORTS_ALIAS).
    const multi = { ...who, stock: MULTI_STOCK };
    assert.equal(canOpenRoute(STOCK_GP_ROUTE, multi), true);
    assert.equal(canOpenRoute(STOCK_REPORTS_ROUTE, multi), false);
    // (a multi site company also reads "Batch and prep": LABEL_WHEN_MULTI, pinned in boSections.stock.test.js)
    // (no kitchen in MULTI_STOCK, so the Drop 3 Central kitchen stays hidden; its other five routes show)
    const relabelled = without(NAV_IA, [MSM_ROUTE, STOCK_REPORTS_ROUTE, 'central-kitchen', 'ops-prep', FOOD_HALL_RENT_ROUTE]).map((r) => (r.children ? { ...r, children: r.children.map(([id, label]) => [id, LABEL_WHEN_MULTI[id] || label]) } : r));
    assert.deepEqual(filterNav(NAV_IA, multi), relabelled);
    assert.equal(STOCK_REPORTS_ALIAS(STOCK_REPORTS_ROUTE, multi), STOCK_GP_ROUTE);
    assert.equal(STOCK_REPORTS_ALIAS(STOCK_REPORTS_ROUTE, who), STOCK_REPORTS_ROUTE, 'no stock scope: as asked');
    assert.equal(STOCK_REPORTS_ALIAS('menu', multi), 'menu');
    assert.equal(canOpenRoute(STOCK_GP_ROUTE, who), false, 'no stock scope: hidden');
    assert.equal(canOpenRoute(STOCK_REPORTS_ROUTE, who), true, 'no stock scope: Inventory > Reports as today');
  }
});

test('Mo: exactly Team, Workforce, Customers and Reports, every screen in them, nothing else', () => {
  assert.deepEqual(allowedKeys(MO), ['team', 'workforce', 'customers', 'reports'], 'sidebar order');
  const rows = filterNav(NAV_IA, MO);
  assert.deepEqual(rows.map((r) => r.label), ['Team', 'Workforce', 'Customers', 'Reports']);
  const mine = rows.flatMap(routesOfRow);
  assert.equal(mine.length, 1 + 14 + 15 + 5);   // 5.11.102: Workforce has Team chat; 5.12.40: Customers has Forms; 5.12.67: Customers has Website report
  for (const id of mine) assert.equal(canOpenRoute(id, MO), true, `Mo opens ${id}`);
  // v5.11.92: Reports only, even in a multi site company, never shows Stock and GP (it needs
  // Inventory, Produce or Purchasing), and the count above stays.
  const moMulti = { ...MO, stock: MULTI_STOCK };
  assert.equal(canOpenRoute(STOCK_GP_ROUTE, moMulti), false);
  assert.equal(filterNav(NAV_IA, moMulti).flatMap(routesOfRow).length, 1 + 14 + 15 + 5);
  assert.equal(STOCK_REPORTS_ALIAS(STOCK_REPORTS_ROUTE, moMulti), STOCK_GP_ROUTE, 'the alias is just a name; canOpenRoute refuses it next');
  assert.equal(canOpenRoute(STOCK_GP_ROUTE, { role: 'manager', sections: ['inventory'], stock: MULTI_STOCK }), false, 'Inventory alone: no Reports section');
  assert.equal(canOpenRoute(STOCK_GP_ROUTE, { role: 'manager', sections: ['inventory', 'reports'], stock: MULTI_STOCK }), true);
  assert.equal(canOpenRoute(STOCK_GP_ROUTE, { role: 'manager', sections: ['purchasing', 'reports'], stock: MULTI_STOCK }), true);
  assert.equal(canOpenRoute(STOCK_GP_ROUTE, { role: 'owner', sections: null, stock: { ...MULTI_STOCK, ready: false } }), false, 'while the scope loads: hidden');
  assert.equal(canOpenRoute(STOCK_REPORTS_ROUTE, { role: 'owner', sections: null, stock: { ...MULTI_STOCK, ready: false } }), true, 'while the scope loads: today\'s route stays');
  assert.equal(canOpenRoute(STOCK_GP_ROUTE, { role: 'owner', sections: null, stock: { ...MULTI_STOCK, multi: false } }), false, 'one site company: never');
  for (const id of allRoutes.filter((r) => !mine.includes(r))) {
    assert.equal(canOpenRoute(id, MO), false, `Mo must not open ${id}`);
    assert.equal(guardRoute(id, MO), 'staff', `${id} lands on Team`);
  }
  // By name, the things Peter said he must not touch, and the ones nobody mentioned.
  for (const id of ['overview', 'menu', 'discounts', 'tax', 'floorplan', 'stock-items', 'inventory', 'stock-reports', 'recipes', 'batches',
    'order-pad', 'suppliers', 'ops-overview', 'online', 'kiosks', 'devices', 'profiles', 'printers', 'card-payments',
    'location', 'security', 'xero', 'quickbooks', 'ai']) assert.equal(canOpenRoute(id, MO), false, id);
  for (const id of ['staff', 'wf-rota', 'wf-payroll', 'customers', 'loyalty', 'giftcards', 'marketing-reports', 'reports', 'shift', 'eod'])
    assert.equal(canOpenRoute(id, MO), true, id);
  assert.equal(firstAllowedRoute(MO), 'staff', 'he lands on Team, the first of his four in the sidebar');
  assert.equal(guardRoute('overview', MO), 'staff', 'the page Back Office starts on is not his');
  assert.equal(guardRoute('wf-rota', MO), 'wf-rota');
  assert.equal(canPushToPos(MO), false, 'no Push to POS: it sends the menu to the tills');
});

test('fail closed: a route in no section, an unknown route, an unknown key, no profile', () => {
  assert.equal(canOpenRoute('admin', MO), false);
  assert.equal(canOpenRoute('wf-anything', MO), false, 'Workforce renders any wf- id, so an unknown one is refused');
  assert.equal(canOpenRoute('wf-', MO), false);
  for (const bad of ['', 'nope', 'team', 'workforce', 'Staff', 'STAFF', ' staff', null, undefined, 0, {}, [], ['staff']])
    assert.equal(canOpenRoute(bad, MO), false, String(bad));
  // A list holding something this build does not know opens nothing extra.
  const odd = { role: 'manager', sections: ['team', 'payroll-admin', 'admin', null, 7] };
  assert.deepEqual(allowedKeys(odd), ['team']);
  assert.equal(canOpenRoute('admin', odd), false);
  // No profile, or a broken value where the list should be, is NOTHING, never everything.
  for (const who of [null, undefined, {}, { role: 'manager' }, { role: 'manager', sections: undefined },
    { role: 'manager', sections: 'team' }, { role: 'manager', sections: { 0: 'team' } }, { role: null, sections: undefined }, 'owner', 7]) {
    assert.deepEqual(allowedKeys(who), [], JSON.stringify(who));
    assert.equal(canOpenRoute('overview', who), false);
    assert.equal(firstAllowedRoute(who), null);
    assert.equal(guardRoute('staff', who), null);
    assert.deepEqual(filterNav(NAV_IA, who), []);
    assert.equal(canPushToPos(who), false);
  }
});

test('an empty list opens nothing at all', () => {
  assert.deepEqual(allowedKeys(NOTHING), []);
  assert.deepEqual(filterNav(NAV_IA, NOTHING), []);
  assert.equal(firstAllowedRoute(NOTHING), null);
  for (const id of [...allRoutes, 'admin']) {
    assert.equal(canOpenRoute(id, NOTHING), false);
    assert.equal(guardRoute(id, NOTHING), null, 'null is the "no part of Back Office" screen');
  }
});

test('Head office: shown to a login that opens everything, never to a login with a list', () => {
  for (const who of [OWNER, SERVOS, MANAGER]) {
    assert.ok(filterNav(NAV_IA, who).some((r) => r.label === 'Head office'), `${who.role} sees it`);
    for (const id of ['hq-scorecard', 'hq-departments', 'hq-projects', 'hq-checkin', 'hq-numbers', 'hq-safe', 'hq-targets']) assert.equal(canOpenRoute(id, who), true);
  }
  for (const who of [MO, NOTHING, { role: 'manager', sections: [...KEYS] }]) {
    assert.equal(filterNav(NAV_IA, who).some((r) => r.label === 'Head office'), false);
    for (const id of ['hq-scorecard', 'hq-departments', 'hq-projects', 'hq-checkin', 'hq-numbers', 'hq-safe', 'hq-targets']) assert.equal(canOpenRoute(id, who), false, `${id} refused`);
  }
});

test('one section each: that section, all of it, and no other', () => {
  for (const row of keyed(NAV_IA)) {
    const key = sectionKeyOfRow(row);
    const who = { role: 'manager', sections: [key] };
    const same = NAV_IA.filter((r) => sectionKeyOfRow(r) === key);
    assert.deepEqual(filterNav(NAV_IA, who).map((r) => r.label), same.map((r) => r.label));
    assert.equal(firstAllowedRoute(who), routesOfRow(row)[0]);
    const routes = same.flatMap(routesOfRow);
    // 5.12.308: an Operations only login keeps Operations > Prep schedule (it cannot open Produce > Prep)
    for (const id of allRoutes) assert.equal(canOpenRoute(id, who), routes.includes(id) && (!GATED.includes(id) || (id === 'ops-prep' && key !== 'produce')), `${key} / ${id}`);
  }
});

test('Push to POS: only a login that may open what a push sends', () => {
  assert.deepEqual([...PUSH_TO_POS_SECTIONS], ['menu', 'floorplan', 'hardware']);
  for (const who of [OWNER, SERVOS, MANAGER]) assert.equal(canPushToPos(who), true);
  assert.equal(canPushToPos({ role: 'manager', sections: ['menu', 'reports'] }), true, 'a menu editor must be able to send it');
  assert.equal(canPushToPos({ role: 'manager', sections: ['floorplan'] }), true);
  assert.equal(canPushToPos({ role: 'manager', sections: ['hardware'] }), true);
  assert.equal(canPushToPos({ role: 'manager', sections: ['reports', 'team', 'inventory', 'settings'] }), false);
  assert.equal(canPushToPos(NOTHING), false);
});

// ── lists ───────────────────────────────────────────────────────────────────

test('checkSections: a wrong key is an error, never dropped quietly', () => {
  assert.deepEqual(checkSections(null), { ok: true, sections: null });
  assert.deepEqual(checkSections(undefined), { ok: true, sections: null });
  assert.deepEqual(checkSections([]), { ok: true, sections: [] });
  assert.deepEqual(checkSections(['reports', 'team', 'reports']), { ok: true, sections: ['team', 'reports'] });
  assert.deepEqual(checkSections(['team', 'menus']), { ok: false, unknown: ['menus'] });
  assert.equal(checkSections(['Team']).ok, false, 'keys are exact');
  assert.equal(checkSections([null]).ok, false);
  assert.equal(checkSections('team').ok, false);
  assert.equal(checkSections({ team: true }).ok, false);
  assert.equal(checkSections([['team']]).ok, false);
});

test('storedSections and sectionsFromAnswer: null is everything, a broken value is never everything', () => {
  assert.equal(storedSections(null), null);
  assert.deepEqual(storedSections(['reports', 'x', 'team', 'team']), ['team', 'reports']);
  for (const bad of [undefined, 'team', 7, {}, true]) assert.deepEqual(storedSections(bad), []);
  assert.equal(sectionsFromAnswer(null), null);
  assert.deepEqual(sectionsFromAnswer(['reports', 'team']), ['team', 'reports']);
  for (const bad of [undefined, 'team', 7, {}, true]) assert.equal(sectionsFromAnswer(bad), undefined, 'unknown stays unknown');
});

test('capSections (decision 7): never more than whoever made the login', () => {
  const mo = MO.sections;
  // The creator opens everything: the new login gets what was asked for.
  assert.equal(capSections(null, null), null);
  assert.equal(capSections(undefined, null), null);
  assert.deepEqual(capSections(['reports', 'team'], null), ['team', 'reports']);
  assert.deepEqual(capSections([], null), []);
  // A limited creator who asks for nothing in particular passes on exactly their own list.
  assert.deepEqual(capSections(null, mo), ['team', 'workforce', 'customers', 'reports']);
  assert.deepEqual(capSections(undefined, mo), ['team', 'workforce', 'customers', 'reports']);
  assert.notEqual(capSections(null, mo), mo, 'a copy, not the same array');
  // Asking for more is cut down to what the creator has.
  assert.deepEqual(capSections(['menu', 'team', 'settings', 'reports'], mo), ['team', 'reports']);
  assert.deepEqual(capSections([...KEYS], mo), ['team', 'workforce', 'customers', 'reports']);
  assert.deepEqual(capSections(['menu', 'inventory'], mo), []);
  assert.deepEqual(capSections(['team'], []), []);
  assert.deepEqual(capSections(null, []), []);
  // Only null means "everything" for the creator. A missing or broken value there is nothing.
  for (const broken of [undefined, 'everything', 7, {}]) {
    assert.deepEqual(capSections(null, broken), []);
    assert.deepEqual(capSections(['team'], broken), []);
  }
  // Whatever goes in, the result never opens more than the cap.
  const samples = [null, undefined, [], ['team'], ['menu'], [...KEYS], ['x'], 'team'];
  for (const cap of [mo, ['menu'], []]) for (const req of samples) {
    const out = capSections(req, cap);
    assert.ok(Array.isArray(out) && out.every((k) => cap.includes(k)), `${JSON.stringify(req)} under ${JSON.stringify(cap)}`);
    assert.equal(withinSections(out, cap), true);
  }
});

test('withinSections and sameSections: an unknown value is never "fine"', () => {
  assert.equal(withinSections(null, null), true);
  assert.equal(withinSections(['team'], null), true);
  assert.equal(withinSections(null, ['team']), false, 'everything is not within a list');
  assert.equal(withinSections(['team'], ['team', 'reports']), true);
  assert.equal(withinSections(['team', 'menu'], ['team', 'reports']), false);
  assert.equal(withinSections([], ['team']), true);
  assert.equal(withinSections(undefined, ['team']), false, 'no answer is not "limited"');
  assert.equal(withinSections(undefined, null), false);
  assert.equal(withinSections('team', ['team']), false);
  assert.equal(sameSections(null, null), true);
  assert.equal(sameSections(['reports', 'team'], ['team', 'reports']), true);
  assert.equal(sameSections(['team'], null), false);
  assert.equal(sameSections([], null), false, 'nothing is not everything');
  assert.equal(sameSections(undefined, null), false);
  assert.equal(sameSections(undefined, undefined), false);
});

test('the tick boxes: all ticked is everything (null), and the Franchisee shortcut is his four', () => {
  assert.equal(sectionsToStore([...KEYS]), null);
  assert.equal(sectionsToStore([...KEYS].reverse()), null);
  assert.deepEqual(sectionsToStore(['reports', 'team']), ['team', 'reports']);
  assert.deepEqual(sectionsToStore([]), []);
  assert.deepEqual(sectionsToStore(undefined), []);
  assert.deepEqual(sectionsToTicks(null), KEYS);
  assert.deepEqual(sectionsToTicks(['reports', 'team']), ['team', 'reports']);
  assert.deepEqual([...FRANCHISEE_SECTIONS].sort(), ['customers', 'reports', 'team', 'workforce']);
  assert.deepEqual(sectionsToStore([...FRANCHISEE_SECTIONS]), ['team', 'workforce', 'customers', 'reports']);
  assert.equal(describeSections(null), 'Everything');
  assert.equal(describeSections([...FRANCHISEE_SECTIONS]), 'Team, Workforce, Customers, Reports');
  assert.equal(describeSections(['card-payments', 'floorplan']), 'Floor plan, Card payments');
  assert.equal(describeSections([]), 'Nothing');
});

test('who is offered the tick boxes: an owner or ServOS, never for their own login or an owner', () => {
  const ask = (callerRole, targetRole, same = false) => canEditSectionsFor({ callerRole, callerId: 'a', targetId: same ? 'a' : 'b', targetRole });
  assert.equal(ask('owner', 'manager'), true);
  assert.equal(ask('super_admin', 'manager'), true);
  assert.equal(ask('owner', null), true, 'a login with no role on record is not an owner');
  assert.equal(ask('manager', 'manager'), false, 'a manager sees, never changes');
  assert.equal(ask(null, 'manager'), false);
  assert.equal(ask('owner', 'owner'), false);
  assert.equal(ask('owner', 'super_admin'), false);
  assert.equal(ask('super_admin', 'owner'), false);
  assert.equal(ask('owner', 'manager', true), false, 'never your own');
  assert.equal(ask('super_admin', 'manager', true), false);
  assert.equal(canEditSectionsFor({ callerRole: 'owner', callerId: null, targetId: 'b', targetRole: 'manager' }), false, 'who is asking must be known');
  assert.equal(canEditSectionsFor({ callerRole: 'owner', callerId: 'a', targetId: null, targetRole: 'manager' }), false);
  assert.equal(canEditSectionsFor(), false);
});

// ── the profile read (decision 8) ───────────────────────────────────────────

const missing = (col) => ({ code: '42703', message: `column user_profiles.${col} does not exist` });

test('only "the column does not exist" means not installed', () => {
  assert.equal(isSectionsColumnMissing(missing('bo_sections')), true);
  assert.equal(isSectionsColumnMissing({ code: 'PGRST204', message: "Could not find the 'bo_sections' column of 'user_profiles' in the schema cache" }), true);
  assert.equal(isSectionsColumnMissing(missing('bo_access')), false, 'another column is another problem');
  assert.equal(isSectionsColumnMissing({ code: '42501', message: 'permission denied for table user_profiles' }), false);
  assert.equal(isSectionsColumnMissing({ message: 'TypeError: Failed to fetch' }), false);
  assert.equal(isSectionsColumnMissing({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }), false);
  assert.equal(isSectionsColumnMissing({ code: '42501', message: 'second_step_required', details: 'bo_sections' }), false);
  assert.equal(isSectionsColumnMissing(null), false);
  assert.equal(missingProfileColumn(missing('bo_sections')), 'bo_sections');
  assert.equal(missingProfileColumn(missing('bo_access')), 'bo_access');
  assert.equal(missingProfileColumn(missing('bo_sections'), ['bo_sections']), null, 'not dropped twice');
  assert.equal(missingProfileColumn(missing('role')), null, 'a column the read cannot go without');
  assert.equal(missingProfileColumn({ message: 'Failed to fetch' }), null);
});

test('readProfileRow: reads the list; not installed = everyone opens everything', async () => {
  const asked = [];
  const ok = await readProfileRow(async (cols) => { asked.push(cols); return { data: { role: 'manager', org_id: 'o', location_id: 'l', bo_access: true, bo_sections: ['team'] }, error: null }; });
  assert.deepEqual(asked, [PROFILE_COLUMNS.join(', ')]);
  assert.equal(asked[0], 'role, org_id, location_id, bo_access, bo_sections, stock_control');
  assert.equal(ok.ok, true);
  assert.equal(ok.sectionsInstalled, true);
  assert.deepEqual(sectionsFromProfileRow(ok.row, ok.sectionsInstalled), ['team']);

  // The column is not there yet: one more read without it, and nobody is limited.
  const asked2 = [];
  const old = await readProfileRow(async (cols) => {
    asked2.push(cols);
    return cols.includes('bo_sections') ? { data: null, error: missing('bo_sections') } : { data: { role: 'manager', org_id: 'o', location_id: 'l', bo_access: true }, error: null };
  });
  assert.deepEqual(asked2, ['role, org_id, location_id, bo_access, bo_sections, stock_control', 'role, org_id, location_id, bo_access, stock_control']);
  assert.equal(old.ok, true);
  assert.equal(old.sectionsInstalled, false);
  assert.equal(sectionsFromProfileRow(old.row, old.sectionsInstalled), null, 'everything, as before 8 Oct 2026');

  // An older database still: both optional columns missing, three reads, then it stops.
  const asked3 = [];
  const older = await readProfileRow(async (cols) => {
    asked3.push(cols);
    if (cols.includes('bo_access')) return { data: null, error: missing('bo_access') };
    if (cols.includes('bo_sections')) return { data: null, error: missing('bo_sections') };
    return { data: { role: 'owner', org_id: 'o', location_id: 'l' }, error: null };
  });
  assert.equal(asked3.length, 3);
  assert.equal(asked3[2], 'role, org_id, location_id, stock_control');
  assert.equal(older.ok, true);
  assert.equal(older.sectionsInstalled, false);
});

test('readProfileRow: a database without stock_control (before Drop 0a, or after its rollback) never locks Back Office (v5.11.84)', async () => {
  assert.ok(PROFILE_COLUMNS.includes('stock_control'), 'the Stock control setting is read with the profile');
  assert.ok(OPTIONAL_PROFILE_COLUMNS.includes('stock_control'), 'and the read may go without it');
  assert.equal(missingProfileColumn(missing('stock_control')), 'stock_control');
  assert.equal(missingProfileColumn({ code: 'PGRST204', message: "Could not find the 'stock_control' column of 'user_profiles' in the schema cache" }), 'stock_control');
  const asked = [];
  const res = await readProfileRow(async (cols) => {
    asked.push(cols);
    return cols.includes('stock_control')
      ? { data: null, error: missing('stock_control') }
      : { data: { role: 'manager', org_id: 'o', location_id: 'l', bo_access: true, bo_sections: ['inventory'] }, error: null };
  });
  assert.equal(res.ok, true, 'the login opens Back Office as before');
  assert.equal(res.row.stock_control, undefined, 'no setting: the database answers the level itself');
  assert.equal(res.sectionsInstalled, true, 'section access is still read and applied');
  assert.deepEqual(sectionsFromProfileRow(res.row, res.sectionsInstalled), ['inventory']);
  assert.deepEqual(asked, ['role, org_id, location_id, bo_access, bo_sections, stock_control', 'role, org_id, location_id, bo_access, bo_sections']);
  // every optional column missing at once: four reads, then the profile, never "could not load"
  let n = 0;
  const oldest = await readProfileRow(async (cols) => {
    n += 1;
    for (const c of ['stock_control', 'bo_access', 'bo_sections']) if (cols.includes(c)) return { data: null, error: missing(c) };
    return { data: { role: 'owner', org_id: 'o', location_id: 'l' }, error: null };
  });
  assert.equal(oldest.ok, true);
  assert.equal(n, 4);
  // the same missing column twice is still a failure (no loop), as for bo_sections
  let m = 0;
  const loop = await readProfileRow(async () => { m += 1; return { data: null, error: missing('stock_control') }; });
  assert.equal(loop.ok, false);
  assert.equal(m, 2);
  // the Back Office keeps the setting on orgCtx with the venue's company (null when missing)
  const bo = read('../backoffice/BackOfficeApp.jsx');
  assert.match(bo, /stockControl: profile\.stock_control \?\? null,/);
  assert.match(bo, /supabase\.from\('locations'\)\.select\('name, org_id, status'\)/);
  assert.match(bo, /venueOrgId = locRes\.data\?\.org_id \|\| null;/);
  assert.match(bo, /venueOrgId: null, stockControl: null,/, 'a failed profile read carries neither');
});

test('readProfileRow fails closed: any other failure is "could not load", never a retry that widens', async () => {
  const failures = [
    { data: null, error: { message: 'TypeError: Failed to fetch' } },
    { data: null, error: { code: '42501', message: 'permission denied for table user_profiles' } },
    { data: null, error: { code: '42501', message: 'second_step_required' } },
    { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } },   // no profile row
    { data: null, error: { code: '42703', message: 'column user_profiles.role does not exist' } },
    { data: null, error: null },                                                                                     // no row, no error
    undefined,
  ];
  for (const answer of failures) {
    let reads = 0;
    const res = await readProfileRow(async () => { reads += 1; return answer; });
    assert.equal(res.ok, false, JSON.stringify(answer));
    assert.equal(reads, 1, 'no second read with fewer columns');
    assert.equal(res.row, undefined);
  }
  const thrown = await readProfileRow(async () => { throw new Error('offline'); });
  assert.equal(thrown.ok, false);
  // A missing column THEN a real failure is still a failure.
  let n = 0;
  const later = await readProfileRow(async () => { n += 1; return n === 1 ? { data: null, error: missing('bo_sections') } : { data: null, error: { message: 'Failed to fetch' } }; });
  assert.equal(later.ok, false);
  assert.equal(n, 2);
  // It can never loop: the same missing column twice ends as a failure.
  let m = 0;
  const loop = await readProfileRow(async () => { m += 1; return { data: null, error: missing('bo_sections') }; });
  assert.equal(loop.ok, false);
  assert.equal(m, 2);
});

test('sectionsFromProfileRow: installed is read strictly', () => {
  assert.equal(sectionsFromProfileRow({ bo_sections: null }, true), null);
  assert.deepEqual(sectionsFromProfileRow({ bo_sections: ['reports', 'team'] }, true), ['team', 'reports']);
  assert.deepEqual(sectionsFromProfileRow({ bo_sections: [] }, true), []);
  assert.deepEqual(sectionsFromProfileRow({}, true), [], 'installed but the value is not there: nothing, never everything');
  assert.deepEqual(sectionsFromProfileRow(null, true), []);
  assert.deepEqual(sectionsFromProfileRow({ bo_sections: 'team' }, true), []);
  assert.equal(sectionsFromProfileRow({ bo_sections: ['team'] }, false), null, 'not installed: everything');
});

// ── create-user's plan (decision 7 on the server) ───────────────────────────

test('planLoginSections: what a new login gets', () => {
  const mo = MO.sections;
  // An owner making a login: what was ticked, or everything.
  assert.deepEqual(planLoginSections({ asked: undefined, callerSections: null, role: 'manager' }), { ok: true, sections: null });
  assert.deepEqual(planLoginSections({ asked: null, callerSections: null, role: 'manager' }), { ok: true, sections: null });
  assert.deepEqual(planLoginSections({ asked: ['workforce', 'reports', 'team', 'customers'], callerSections: null, role: 'manager' }),
    { ok: true, sections: ['team', 'workforce', 'customers', 'reports'] });
  // Mo making a login: never more than Mo.
  assert.deepEqual(planLoginSections({ asked: undefined, callerSections: mo, role: 'manager' }), { ok: true, sections: ['team', 'workforce', 'customers', 'reports'] });
  assert.deepEqual(planLoginSections({ asked: null, callerSections: mo, role: 'manager' }), { ok: true, sections: ['team', 'workforce', 'customers', 'reports'] }, 'asking for everything gets his own list');
  assert.deepEqual(planLoginSections({ asked: [...KEYS], callerSections: mo, role: 'manager' }), { ok: true, sections: ['team', 'workforce', 'customers', 'reports'] });
  assert.deepEqual(planLoginSections({ asked: ['team', 'menu'], callerSections: mo, role: 'manager' }), { ok: true, sections: ['team'] });
  const refused = planLoginSections({ asked: ['menu', 'settings'], callerSections: mo, role: 'manager' });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 403);
  // A wrong key is refused whoever asks, before anything is made.
  const bad = planLoginSections({ asked: ['team', 'menus'], callerSections: null, role: 'manager' });
  assert.deepEqual(bad, { ok: false, status: 400, error: 'Unknown part of Back Office: menus' });
  assert.equal(planLoginSections({ asked: 'team', callerSections: null, role: 'manager' }).ok, false);
  // An owner always opens everything: a list is never put on one.
  assert.deepEqual(planLoginSections({ asked: ['team'], callerSections: null, role: 'owner' }), { ok: true, sections: null });
  assert.deepEqual(planLoginSections({ asked: ['team'], callerSections: null, role: 'super_admin' }), { ok: true, sections: null });
});

// ── one list of keys, three places ──────────────────────────────────────────

const sql = read('../../supabase/migrations/20261008a_OPS_bo_sections.sql');
const rollback = read('../../supabase/migrations/20261008a_OPS_bo_sections_ROLLBACK.sql');
const stmts = sqlCode(sql);
const keyList = (text) => [...text.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);

test('the keys in the database CHECK, in set_bo_sections and in the shared rules are one list', () => {
  const check = stmts.match(/add constraint user_profiles_bo_sections_known\s+check \(bo_sections is null\s+or \(bo_sections <@ array\[([^\]]+)\]::text\[\]/);
  assert.ok(check, 'the CHECK on user_profiles.bo_sections');
  assert.deepEqual(keyList(check[1]), KEYS, 'CHECK list');
  const fn = stmts.match(/v_keys\s+constant text\[\] := array\[([^\]]+)\];/);
  assert.ok(fn, 'the list inside set_bo_sections');
  assert.deepEqual(keyList(fn[1]), KEYS, 'function list');
  assert.deepEqual(keyList(check[1]), [...BO_SECTION_KEYS]);
  // The header lists them for the person running the file, too.
  const said = sql.match(/-- THE 15 KEYS[\s\S]*?\n--\s+(overview,[\s\S]*?settings)\n/);
  assert.ok(said, 'the header names the keys');
  assert.deepEqual(said[1].replace(/--/g, '').split(',').map((k) => k.trim()), KEYS);
  // create-user has NO list of its own: it reads the shared file, the same one this lib does.
  const fnSrc = read('../../supabase/functions/create-user/index.ts');
  assert.match(fnSrc, /import \{[^}]*planLoginSections[^}]*\} from '\.\.\/_shared\/boSectionRules\.js';/);
  assert.doesNotMatch(code(fnSrc), /'card-payments'|'floorplan'/, 'no second copy of the keys in the function');
  const lib = read('./boSections.js');
  assert.match(lib, /from '\.\.\/\.\.\/supabase\/functions\/_shared\/boSectionRules\.js';/);
  assert.doesNotMatch(code(lib).replace(/export const SECTION_KEY_BY_LABEL[\s\S]*?\}\);/, '').replace(/export const (FRANCHISEE_SECTIONS|PUSH_TO_POS_SECTIONS)[^\n]*\n/g, ''),
    /\['overview', 'menu'/, 'the lib does not type the key list out again');
});

test('the migration: null by default, no browser write, the function is the only way', () => {
  assert.match(stmts, /alter table public\.user_profiles add column if not exists bo_sections text\[\];/, 'null by default, no rewrite');
  assert.doesNotMatch(stmts, /grant\s+update[^;]*bo_sections/i, 'no update grant on the column, ever');
  assert.doesNotMatch(stmts, /grant\s+(all|update)\s+on\s+(table\s+)?public\.user_profiles/i);
  assert.match(stmts, /revoke update \(bo_sections\) on table public\.user_profiles from public, anon, authenticated;/);
  assert.match(stmts, /create or replace function public\.set_bo_sections\(p_user uuid, p_sections text\[\]\)\s+returns jsonb\s+language plpgsql\s+security definer\s+set search_path = public, pg_temp/);
  assert.match(stmts, /if v_uid is null or public\.is_anon_session\(\) then/, 'nobody, and no anonymous session');
  assert.match(stmts, /if p_user = v_uid then/, 'never your own');
  assert.match(stmts, /if not v_super and \(v_me_role is distinct from 'owner' or v_me_org is null\) then/, 'an owner');
  assert.match(stmts, /if not found or \(not v_super and v_org is distinct from v_me_org\) then/, 'of the same company');
  assert.match(stmts, /if lower\(coalesce\(v_role, ''\)\) in \('owner', 'super_admin'\) then/, 'never on an owner');
  assert.match(stmts, /revoke all on function public\.set_bo_sections\(uuid, text\[\]\) from public, anon, service_role;\s+grant execute on function public\.set_bo_sections\(uuid, text\[\]\) to authenticated;/);
  // The second lock, and the pass that only the function holds.
  assert.match(stmts, /create trigger user_profiles_bo_sections_guard\s+before insert or update on public\.user_profiles/);
  assert.match(stmts, /if new\.bo_sections is distinct from old\.bo_sections\s+and coalesce\(current_setting\('servos\.bo_sections_write', true\), ''\) <> 'on' then/);
  const body = stmts.slice(stmts.indexOf('create or replace function public.set_bo_sections'));
  const on = body.indexOf("set_config('servos.bo_sections_write', 'on', true)");
  const upd = body.indexOf('update public.user_profiles set bo_sections = v_clean where id = p_user;');
  const off = body.indexOf("set_config('servos.bo_sections_write', 'off', true)");
  assert.ok(on > 0 && on < upd && upd < off, 'the pass opens for the one update and shuts straight after');
  // The older guards and the read and update rules are not touched by this file.
  assert.doesNotMatch(stmts, /user_profiles_fence_guard|user_profiles_role_guard|up_update_scoped|up_select_scoped|fence_bypass/);
  assert.doesNotMatch(stmts, /\bdrop policy\b|\bcreate policy\b|disable row level security/i);
  assert.match(stmts, /notify pgrst, 'reload schema';/);
  // It says what it is.
  assert.match(sql, /THIS IS A SCREEN LOCK, NOT A DATABASE LOCK/);
  assert.match(sql, /OPS DB ONLY\s+project ref\s+tbetcegmszzotrwdtqhi/);
  // The rollback takes out exactly what went in, in an order that works.
  const rb = sqlCode(rollback);
  for (const line of ['drop function if exists public.set_bo_sections(uuid, text[]);',
    'drop trigger if exists user_profiles_bo_sections_guard on public.user_profiles;',
    'drop function if exists public.user_profiles_bo_sections_guard();',
    'alter table public.user_profiles drop constraint if exists user_profiles_bo_sections_known;',
    'alter table public.user_profiles drop column if exists bo_sections;']) assert.ok(rb.includes(line), line);
  assert.ok(rb.indexOf('drop trigger if exists user_profiles_bo_sections_guard') < rb.indexOf('drop function if exists public.user_profiles_bo_sections_guard'));
  assert.doesNotMatch(rb, /user_profiles_fence_guard|user_profiles_role_guard|drop policy/);
});

// ── the screen: the render guard and the setter guard ───────────────────────

const bo = read('../backoffice/BackOfficeApp.jsx');
const boCode = code(bo);

test('BackOfficeApp: one list, and every way in goes through the guard', () => {
  // v5.11.89 (multi site stock Drop 1): the stock helpers ride on the same line (map 2.4).
  // v5.11.92 (Drop 4a): and the Inventory > Reports alias (STOCK_REPORTS_ALIAS) with them.
  assert.match(bo, /import \{ NAV_IA, EVERYTHING, canOpenRoute, guardRoute, filterNav, canPushToPos, readProfileRow, sectionsFromProfileRow, sectionKeyOfRoute, routeLabel, stockAccessOf, STOCK_REPORTS_ALIAS, newRouteOf \} from '\.\.\/lib\/boSections';/);
  assert.match(bo, /import \{ readShareLink \} from '\.\.\/lib\/stock\/reportLink';/);
  assert.match(bo, /import \{ StockScopeProvider, StockSiteGate \} from '\.\/StockScope';/);
  assert.match(bo, /import StockSitePicker from '\.\/components\/StockSitePicker';/);
  assert.match(bo, /import \{ fetchStockSiteScope \} from '\.\.\/lib\/stock\/siteScopeLoad';/);
  assert.match(bo, /import \{ oneSiteOf, resolveChoice, readChoice, writeChoice \} from '\.\.\/lib\/stock\/siteScope';/);
  assert.doesNotMatch(boCode, /const NAV_IA\s*=/, 'the sidebar list is not copied into the screen');
  // RENDER GUARD: what shows is `section`, and `section` is only ever a route the login may open.
  assert.match(boCode, /const \[askedSection, setAskedSection\] = useState\('overview'\);/);
  assert.match(boCode, /const section = guardRoute\(newRouteOf\(askedSection, access\), access\);/);
  assert.equal((boCode.match(/askedSection/g) || []).length, 2, 'the asked route is read in ONE place: the guard');
  // SETTER GUARD: the raw setter is called in TWO places only: behind canOpenRoute, and the
  // SIGNED_OUT reset to the fixed 'overview' (never a route somebody asked for).
  // v5.11.92 (Drop 4a): Inventory > Reports is routed to Stock and GP for a multi site company
  // (STOCK_REPORTS_ALIAS) BEFORE the one guard decides; the raw setter still gets the guarded route.
  assert.deepEqual([...boCode.matchAll(/setAskedSection\(([^)]*)\)/g)].map((m) => m[1]), ['routed', "'overview'"], 'the raw setter');
  assert.match(boCode, /const setSection = \(next\) => \{\s+const routed = STOCK_REPORTS_ALIAS\(next, access\);\s+if \(!canOpenRoute\(routed, access\)\) \{[\s\S]{0,220}?return;\s+\}\s+setAskedSection\(routed\);\s+\};/);
  // Who is signed in: nobody until the profile has loaded, and nobody when it failed to load.
  // 17 Oct 2026: plus the Multi site menu answer (null until msm_my_access says otherwise).
  // v5.11.89 (Drop 1): plus the stock site scope's facts (stockAccessOf: not ready, not multi while it loads).
  // 20 Dec 2026: plus the food hall answer (null until food_hall_rent_rules says otherwise).
  assert.match(boCode, /\(\) => \(isMock \? \{ \.\.\.EVERYTHING, multiSiteMenu: msmAccess, stock: stockAccess, foodHall \} : \(orgCtx && !orgCtx\.loadFailed \? \{ role: orgCtx\.role, sections: orgCtx\.boSections, multiSiteMenu: msmAccess, stock: stockAccess, foodHall \} : null\)\),\s+\[orgCtx, msmAccess, stockAccess, foodHall\],/);
  assert.match(boCode, /const stockAccess = useMemo\(\(\) => stockAccessOf\(stockScope\), \[stockScope\]\);/);
  assert.match(boCode, /const \[stockScope, setStockScope\] = useState\(isMock \? MOCK_STOCK_SCOPE : null\);/);
  // demo mode is a one site company: the literal is exactly oneSiteScope(null, { failed: false })
  const mock = boCode.match(/const MOCK_STOCK_SCOPE = Object\.freeze\((\{[^\n]*\})\);/);
  assert.ok(mock, 'MOCK_STOCK_SCOPE is one frozen literal');
  assert.deepEqual(new Function(`return (${mock[1]});`)(), oneSiteScope(null, { failed: false }), 'demo mode is a one site company');
  // Every screen in the page is chosen by `section` (never by the asked route, never unguarded).
  const shell = boCode.slice(boCode.indexOf('<div className="bo-page-shell">'), boCode.indexOf('{showLocationSwitcher &&'));
  const lines = shell.split('\n').filter((l) => /&& </.test(l));
  assert.ok(lines.length >= 78, `found ${lines.length} screens`);
  for (const l of lines) assert.match(l, /^\s*\{section(\?\.startsWith\('(wf|hq)-'\)| === '[a-z0-9-]+')\s*&& </, l.trim());
  // Every route the page can render is one the rules know, except the in-app Company Admin,
  // which is in no section on purpose (decision 4).
  const rendered = [...shell.matchAll(/section === '([a-z0-9-]+)'/g)].map((m) => m[1]);
  const unknown = rendered.filter((id) => sectionKeyOfRoute(id) === null);
  assert.deepEqual(unknown, ['admin'], 'a screen that is in no sidebar section');
  // And every sidebar route that is not a wf- or hq- route (their groups render on one line) has a screen.
  for (const id of allRoutes.filter((r) => !r.startsWith('wf-') && !r.startsWith('hq-'))) assert.ok(rendered.includes(id), `no screen for ${id}`);
  assert.match(shell, /\{section\?\.startsWith\('hq-'\) && <HeadOffice section=\{section\} orgCtx=\{orgCtx\} setSection=\{setSection\} \/>\}/, 'the Head office group');
  // The sidebar lists only what the login may open.
  assert.match(boCode, /const navRows = filterNav\(NAV_IA, access\);/);
  assert.match(boCode, /\{navRows\.map\(sec => \{/);
  assert.doesNotMatch(boCode, /\{NAV_IA\.map\(/);
  // Nothing in this file remembers a route or takes one from the address bar: the one read of the
  // address bar is the Stock and GP share link (v5.11.92), read once after the stock scope is in,
  // and its route reaches the screen only through the guarded setSection.
  assert.doesNotMatch(boCode, /localStorage\.(get|set)Item\('rpos-bo-section/);
  assert.doesNotMatch(boCode, /searchParams\.get\('section'\)|location\.hash/);
  // 5.12.154: and ?qbo= after a QuickBooks sign in, which opens QuickBooks through the same guard.
  assert.match(boCode, /const qs = window\.location\.search;\s+const link = readShareLink\(qs\);\s+if \(link\) openStockReport\(link\);/);
  assert.match(boCode, /else if \(new URLSearchParams\(qs\)\.get\('qbo'\)\) setSection\('quickbooks'\);/);
  assert.equal((boCode.match(/window\.location\.search|location\.search/g) || []).length, 1, 'the address bar is read in one place');
  assert.match(boCode, /const openStockReport = \(link\) => \{ setStockReportLink\(link\); setSection\('stock-gp'\); \};/);
  assert.match(boCode, /\}, \[stockAccess\.ready\]\);/, 'read once the stock scope is ready');
});

test('BackOfficeApp: the two things in the top bar that belong to no section', () => {
  assert.match(boCode, /\{canPushToPos\(access\) && \(\s+<PushToPOSButton nameCandidates=/, 'Push to POS only for a login that may open what it sends');
  assert.match(boCode, /<WeakPasswordBanner onFix=\{canOpen\('security'\) \? \(\) => setSection\('security'\) : null\} \/>/, 'no dead button to Sign in security');
  assert.match(boCode, /\{onFix && \(\s+<button onClick=\{onFix\}/);
});

test('BackOfficeApp: the profile read fails closed, and the two plain screens', () => {
  // The read has a time limit, and out of time is "could not load" (never a guess, never a hang).
  assert.match(boCode, /const PROFILE_READ_MS = 15000;/);
  assert.match(boCode, /let read;\s+try \{\s+read = await withTimeout\(readProfileRow\(\(columns\) => supabase\s+\.from\('user_profiles'\)\s+\.select\(columns\)\s+\.eq\('id', authUser\.id\)\s+\.single\(\)\), PROFILE_READ_MS, 'reading your access'\);\s+\} catch \(e\) \{ read = \{ ok: false, error: e \}; \}/);
  assert.match(boCode, /if \(!read\.ok\) \{[\s\S]{0,200}?setOrgCtx\(\{ loadFailed: true, role: null, boAccess: false, boSections: \[\], sectionsInstalled: false,/);
  assert.doesNotMatch(boCode, /boAccess: true/, 'the old "carry on with everything" fallback is gone');
  assert.doesNotMatch(boCode, /retrying without bo_access/);
  assert.match(boCode, /boSections: sectionsFromProfileRow\(profile, read\.sectionsInstalled\),\s+sectionsInstalled: read\.sectionsInstalled,/);
  // Could not load: before the "no access" screen, with a retry that reads again.
  const failed = boCode.indexOf('orgCtx && orgCtx.loadFailed) return (');
  const denied = boCode.indexOf('orgCtx && !orgCtx.boAccess) return (');
  const none = boCode.indexOf('if (!isMock && section === null) return (');
  const page = boCode.indexOf('const navRows = filterNav(NAV_IA, access);');
  assert.ok(failed > 0 && failed < denied && denied < none && none < page, 'load failed, then switched off, then nothing to open, then the page');
  assert.ok(bo.includes('Could not load your access. Try again.'));
  assert.match(boCode, /onClick=\{\(\) => \{ setOrgCtx\(null\); setProfileTry\(n => n \+ 1\); \}\}/);
  assert.match(boCode, /\}, \[authUser, secondStepOk, profileTry\]\);/, 'the retry runs the read again');
  assert.ok(bo.includes('You do not have access to any part of Back Office. Ask the owner.'));
});

test('BackOfficeApp: links on Overview and in Reports to a part the login is not shown are left out', () => {
  assert.match(boCode, /\{section === 'overview'\s+&& <BOOverview setSection=\{setSection\} canOpen=\{canOpen\} orgCtx=\{orgCtx\} aiItems=\{[^}]*\}[^>]*\/>\}/);
  assert.match(boCode, /\]\.filter\(a => canOpen\(a\.target\)\);/, 'quick actions');
  assert.match(boCode, /const toReports = canOpen\('reports'\) \? \(\) => setSection\('reports'\) : undefined;/);
  assert.doesNotMatch(boCode, /onClick=\{\(\) => setSection\('reports'\)\}/);
  // 5.12.239: the new Overview shows an Open Company Admin button, only to a login that may open it.
  assert.match(boCode, /\{canOpen\('admin'\)\s+\? <button type="button" className="ov-b" onClick=\{\(\) => setSection\('admin'\)\}>Open Company Admin<\/button>/);
  assert.match(boCode, /\{section === 'reports'\s+&& <InventoryLook where="Reports"><BOReports setSection=\{setSection\} canOpen=\{canOpen\} \/><\/InventoryLook>\}/);
  const catalog = code(read('../backoffice/sections/reports/Catalog.jsx'));
  // v5.11.92 (Drop 4a): a tile may also carry a gate (the Stock and GP category: stock-gp), checked
  // with the same canOpen; a gate with no canOpen to ask fails closed. The Inventory reports tile
  // opens Inventory > Reports while that is open (5.12.318: a one site company has both screens), and Stock
  // and GP where it forwards there (two or more sites): sectionOf.
  assert.match(catalog, /const shown = \(r\) => \{\s+const s = sectionOf\(r, canOpen\);\s+return \(!s \|\| !canOpen \|\| canOpen\(s\)\) && \(!r\.gate \|\| \(!!canOpen && canOpen\(r\.gate\)\)\);\s+\};/);
  assert.match(catalog, /function sectionOf\(r, canOpen\) \{\s+return r\?\.multiSection && typeof canOpen === 'function' && !canOpen\(r\.section\) && canOpen\(r\.multiSection\) \? r\.multiSection : \(r\?\.section \|\| null\);\s+\}/);
  assert.match(catalog, /id:'stock_reports', label:'Inventory reports', section:'stock-reports', multiSection:'stock-gp',/);
  const inside = catalog.slice(catalog.indexOf('export default function Catalog('));
  const afterMemo = inside.slice(inside.indexOf('}, [canOpen, one]);'));
  assert.doesNotMatch(afterMemo, /\bALL_REPORTS\b|\bCATEGORIES\.|\bREPORT_BY_ID\b/, 'the catalog renders the filtered lists only');
  // The screens handed the setter get the guarded one (the only setSection in BackOfficeApp's scope).
  const shell = boCode.slice(boCode.indexOf('<div className="bo-page-shell">'), boCode.indexOf('{showLocationSwitcher &&'));
  // 17 Oct 2026 (Multi site menu round 2): Menu Manager gets it too, for "Open the Multi site menu"
  // on a lock note, shown only when canOpen('multi-site-menu').
  assert.match(boCode, /\{section === 'menu'\s+&& <MenuManager setSection=\{setSection\} canOpen=\{canOpen\} \/>\}/);
  // v5.11.92 (Drop 4a): Reports > Stock and GP is the same reports shell, opened on the head office
  // dashboard, handed the share link once (stockLink) and keyed apart from All reports.
  assert.match(boCode, /\{section === 'stock-gp' && <InventoryLook where="Reports"><BOReports setSection=\{setSection\} canOpen=\{canOpen\} initialView="stock_home" stockLink=\{stockReportLink\} onLinkUsed=\{\(\) => setStockReportLink\(null\)\} key="stock-gp" \/><\/InventoryLook>\}/);
  assert.equal((shell.match(/setSection=\{setSection\}/g) || []).length, 10);   // 16 Nov 2026: Head office moves between its own screens; 5.12.233: AI Manager
});

// ── the Team screen ─────────────────────────────────────────────────────────

const team = read('../backoffice/sections/StaffManager.jsx');
const teamCode = code(team);

test('Team: tick boxes for an owner, plain words for everybody, the database function to save', () => {
  assert.match(boCode, /\{section === 'staff'\s+&& <InventoryLook where="Team"><StaffManager orgCtx=\{orgCtx\} \/><\/InventoryLook>\}/);
  assert.ok(team.includes('What can they open?'));
  assert.match(teamCode, /SECTIONS\.map\(\(\{ key, label \}\) =>/, 'one tick box per section, from the one list');
  assert.match(teamCode, /onClick=\{\(\) => onChange\(\[\.\.\.BO_SECTION_KEYS\]\)\}[^>]*>Everything<\/button>/);
  assert.match(teamCode, /onClick=\{\(\) => onChange\(\[\.\.\.FRANCHISEE_SECTIONS\]\)\}[^>]*>Franchisee<\/button>/);
  // Saving an existing login: the function, and the screen believes its answer.
  assert.match(teamCode, /supabase\.rpc\('set_bo_sections', \{ p_user: link\.authUserId, p_sections: toStore \}\)/);
  assert.match(teamCode, /if \(!sameSections\(landed, toStore\)\) \{ showToast\('Not saved\./);
  assert.doesNotMatch(teamCode, /\.update\(\{[^}]*bo_sections/, 'never a direct write of the column from the browser');
  // Who is offered it: decided by the one rule, and never without knowing what is stored.
  assert.match(teamCode, /const editable = sectionsInstalled && link\.sections !== undefined\s+&& canEditSectionsFor\(\{ callerRole: myRole, callerId: myId, targetId: link\.authUserId, targetRole: link\.role \}\);/);
  for (const line of ['An owner always opens everything.', 'This is your own login. You cannot change it.', 'Only the owner can change this.',
    'Choosing what a login can open needs a database update.']) assert.ok(team.includes(line), line);
  // The teammate read: bo_sections has its own fallback step, so it never takes bo_access with it.
  assert.match(teamCode, /let \{ data, error \} = await read\('id, email, role, bo_access, bo_sections'\);\s+if \(error && isSectionsColumnMissing\(error\)\) \{\s+hasSections = false;\s+\(\{ data, error \} = await read\('id, email, role, bo_access'\)\);/);
  assert.match(teamCode, /sections: hasSections \? sectionsFromAnswer\(p\.bo_sections\) : null,/);
  // No screen text with a long dash in what this change added.
  for (const line of team.split('\n').filter((l) => /What can they open|Franchisee is|limit was NOT saved|Back Office login made|It applies the next time/.test(l)))
    assert.doesNotMatch(line.replace(/\/\/.*$/, ''), /[–—]/, line.trim());
});

test('Team: a new login passes its list to create-user, and a limit that did not land fails closed', () => {
  assert.match(teamCode, /const wanted = \(iSetSections && sectionsInstalled\) \? sectionsToStore\(grantTicks\) : undefined;/);
  assert.match(teamCode, /\.\.\.\(wanted !== undefined \? \{ sections: wanted \} : \{\}\),/);
  // What must hold: the ticked list, or a limited person's own list.
  assert.match(teamCode, /const expected = wanted !== undefined \? wanted : mySections;/);
  assert.match(teamCode, /let landed = sectionsFromAnswer\(result\.sections\);\s+let limitSaved = expected === null \|\| withinSections\(landed, expected\);/,
    'an answer without sections (the older function) is never treated as limited');
  // Not saved: the owner's own route, then the new login is switched off. Never an existing one
  // that holds something. 5.12.286: an existing login that held NOTHING (wasEmpty, a staff app
  // login set up here like a new one) is switched off too: nobody loses anything.
  assert.match(teamCode, /if \(!limitSaved && iSetSections\) \{[\s\S]{0,260}?supabase\.rpc\('set_bo_sections', \{ p_user: newUserId, p_sections: expected \}\)/);
  assert.match(teamCode, /if \(!limitSaved && \(!result\.alreadyExisted \|\| result\.wasEmpty === true\)\) \{\s+const \{ data: off, error: offErr \} = await supabase\.from\('user_profiles'\)\.update\(\{ bo_access: false \}\)\.eq\('id', newUserId\)\.select\('id'\);/);
  assert.ok(team.includes('This login can open EVERYTHING in Back Office.'), 'and it is said plainly when it could not be switched off');
});

// ── create-user ─────────────────────────────────────────────────────────────

test('create-user: the caller\'s own list is read by the server, and a limited caller is held to it', () => {
  const fn = read('../../supabase/functions/create-user/index.ts');
  const fnCode = code(fn);
  // Read with the service role, tolerant of a database without the column, closed on anything else.
  assert.match(fnCode, /let callerRead: any = await supabaseAdmin\.from\('user_profiles'\)\.select\('role, org_id, bo_sections'\)\.eq\('id', caller\.id\)\.single\(\);\s+if \(callerRead\.error && isSectionsColumnMissing\(callerRead\.error\)\) \{\s+sectionsInstalled = false;/);
  assert.match(fnCode, /if \(callerRead\.error \|\| !callerRead\.data\) \{\s+return new Response\(JSON\.stringify\(\{ error: 'Could not check your access\. Try again\.' \}\), \{ status: 403/);
  assert.match(fnCode, /const callerSections = sectionsInstalled \? allowedKeys\(\{ role: profile\.role, sections: profile\.bo_sections \}\) : null;/);
  assert.doesNotMatch(fnCode, /callerSections\s*=\s*[^;]*\b(body|req)\b/, 'never from the request');
  // A limited caller only ever makes a manager.
  assert.match(fnCode, /if \(callerLimited\) role = 'manager';/);
  // The plan (validation and the cap) is decided before the login is created.
  const plan = fnCode.indexOf('const plan = planLoginSections({ asked: askedSections, callerSections, role: loginRole });');
  const create = fnCode.indexOf('supabaseAdmin.auth.admin.createUser(');
  assert.ok(plan > 0 && plan < create, 'a wrong key stops before anything is made');
  assert.match(fnCode, /if \(!plan\.ok\) return new Response\(JSON\.stringify\(\{ error: plan\.error \}\), \{ status: plan\.status/);
  // An email that already has a login: never linked by a limited caller, and never linked
  // "limited" unless the limit was really written first.
  const existing = fnCode.slice(fnCode.indexOf('if (alreadyExisted && !isSuper) {'), fnCode.indexOf('const { data: savedProfile, error: profileErr }'));
  assert.match(existing, /if \(callerLimited\) \{\s+return new Response\(JSON\.stringify\(\{ error: 'That email already has a login\. Ask the owner to add it to this venue\.' \}\), \{ status: 403/);
  const limited = existing.indexOf('if (wantSections !== null) {');
  const link = existing.indexOf("await supabaseAdmin.from('user_locations')");
  assert.ok(existing.indexOf('if (callerLimited)') < link && limited > 0 && limited < link, 'both checks come before the venue link');
  assert.match(existing, /const canLimit = sectionsInstalled && callerIsOwner && !!target && target\.org_id === orgId && !isEverythingRole\(target\.role\);\s+if \(!canLimit\) \{\s+return new Response/);
  // A new login: the role write is checked (a new profile starts as 'owner', who opens everything).
  // 30 Oct 2026: an UPSERT on id, so an existing login with no profile row gets one.
  assert.match(fnCode, /\}, \{ onConflict: 'id' \}\)\.select\('id, role'\);\s+if \(profileErr \|\| !savedProfile\?\.length \|\| savedProfile\[0\]\.role !== loginRole\) \{\s+return new Response/);
  // The list has its own write; a missing column does not stop the login, any other failure does,
  // and both come before the venue link.
  const tail = fnCode.slice(fnCode.indexOf('const { data: savedProfile, error: profileErr }'));
  assert.match(tail, /update\(\{ bo_sections: wantSections \}\)\.eq\('id', userId\);\s+if \(sectionsErr && isSectionsColumnMissing\(sectionsErr\)\) \{\s+sectionsInstalled = false;\s+\} else if \(sectionsErr\) \{\s+return new Response/);
  assert.match(tail, /if \(sectionsInstalled && wantSections !== null && !sameSections\(nowSections, wantSections\)\) \{\s+return new Response/);
  assert.ok(tail.indexOf('update({ bo_sections: wantSections })') < tail.indexOf("from('user_locations')"), 'the list is saved before the venue link');
  // The answer says what is stored, so an old function (no such field) can be told apart.
  assert.equal((fnCode.match(/sectionsApplied: sameSections\(nowSections, wantSections\), sections: nowSections, sectionsInstalled/g) || []).length, 2);
  // Still the first thing after CORS (secondStepWiring.test.js pins the exact lines).
  assert.match(fn, /import \{ secondStepRefusal \} from '\.\.\/_shared\/second-step\.ts';/);
});

test('it is described as a screen lock wherever the rule lives', () => {
  for (const f of ['./boSections.js', '../../supabase/functions/_shared/boSectionRules.js', '../../supabase/migrations/20261008a_OPS_bo_sections.sql'])
    assert.match(read(f), /SCREEN LOCK, NOT A DATABASE LOCK/, f);
  assert.match(bo, /A SCREEN lock, not a database lock/);
});

test('Inventory overview and Online ordering: a button to another part the login is not shown is left out', () => {
  // v5.11.89 (Drop 1): plus the picker's one site and a key, so a picker change remounts the screen.
  // v5.12.248: inside the Inventory new look wrapper.
  assert.match(boCode, /\{section === 'stock-overview' && <InventoryLook><StockOverview setSection=\{setSection\} canOpen=\{canOpen\} siteId=\{stockSiteId\} key=\{stockSiteKey\} \/><\/InventoryLook>\}/);
  assert.match(boCode, /\{section === 'online'\s+&& <OnlineOrdering setSection=\{setSection\} canOpen=\{canOpen\} \/>\}/);
  const stock = code(read('../backoffice/sections/StockOverview.jsx'));
  assert.match(stock, /export default function StockOverview\(\{ setSection, canOpen = \(\) => true, siteId = null \}\)/);
  assert.match(stock, /const can = \(s\) => !!setSection && canOpen\(s\);/);
  // Produce and Purchasing are other sections: every button to them asks first.
  for (const l of stock.split('\n').filter((l) => /go\('recipes'\)|go\('suppliers'\)/.test(l))) assert.match(l, /can\('(recipes|suppliers)'\) \? \(\) => go\('(recipes|suppliers)'\) : null/, l.trim());
  assert.match(stock, /\{can\(s\.to\) && <button onClick=\{\(\) => go\(s\.to\)\}/, 'the setup checklist');
  assert.match(stock, /\{onClick && <button onClick=\{onClick\}/, 'Attn draws no button when there is nowhere to go');
  const online = code(read('../backoffice/sections/OnlineOrdering.jsx'));
  assert.match(online, /export default function OnlineOrdering\(\{ setSection, canOpen = \(\) => true \}\)/);
  assert.match(online, /const can = \(s\) => !!setSection && canOpen\(s\);/);
  // Settings and Menu are other sections: a link to them is plain words for a login not shown them.
  for (const l of online.split('\n').filter((l) => /setSection\('location'\)/.test(l))) assert.match(l, /can\('location'\)/, l.trim());
  for (const l of online.split('\n').filter((l) => /setSection\('menu'\)/.test(l))) assert.match(l, /can\('menu'\)/, l.trim());
  assert.ok(online.includes('Ask the owner to check Location settings.'));
  assert.ok(online.includes('Ask the owner to define menus first.'));
});

// ── Review round, 8 Oct 2026 ────────────────────────────────────────────────

test('BackOfficeApp: a new sign in on the same tab is never shown the previous person\'s Back Office', () => {
  // SIGNED_OUT (another tab, the token expiring): forget who was signed in, and where they were.
  assert.match(boCode, /if \(event === 'SIGNED_OUT'\) \{\s+localStorage\.removeItem\('rpos-bo-location'\);\s+clearResolvedLocationId\(\);\s+setSecondStepOk\(false\);\s+setOrgCtx\(null\);\s+setAskedSection\('overview'\);\s+\}/);
  // The profile effect: nobody is known until its read lands (the Loading screen shows), and a
  // read started for a sign in that has since changed is thrown away before it can set anything.
  const effect = boCode.slice(boCode.indexOf("if (!authUser || isMock || !secondStepOk) return;"), boCode.indexOf('}, [authUser, secondStepOk, profileTry]);'));
  assert.match(effect, /^if \(!authUser \|\| isMock \|\| !secondStepOk\) return;\s+setOrgCtx\(null\);\s+let stale = false;\s+\(async \(\) => \{/);
  assert.match(effect, /return \(\) => \{ stale = true; \};\s*$/);
  assert.match(effect, /if \(stale\) return;\s+if \(!read\.ok\) \{/, 'thrown away before "could not load"');
  assert.match(effect, /if \(stale\) return;\s+setOrgCtx\(\{\s+role: profile\.role,/, 'thrown away before the profile lands');
  assert.match(effect, /accessible locations check failed[^\n]*\n\s+if \(stale\) return;/, 'thrown away before the stored venue is rewritten');
  // Every write of orgCtx inside the effect is behind the stale check.
  const writes = [...effect.matchAll(/setOrgCtx\(\{/g)].length;
  assert.equal(writes, 2);
  assert.equal((effect.match(/if \(stale\) return;/g) || []).length, 3);
  // Only null shows Loading, so the reset above is what keeps the previous person's page off screen.
  assert.match(boCode, /if \(!isMock && authUser && orgCtx === null\) return \(/);
});

test('canSwitchLoginOn: off is anybody\'s, on is only for a person who opens everything the login can', () => {
  const four = [...FRANCHISEE_SECTIONS];
  // A person who opens everything switches on any login: unlimited, limited, or one whose list could not be read.
  assert.equal(canSwitchLoginOn(null, null), true);
  assert.equal(canSwitchLoginOn(['menu'], null), true);
  assert.equal(canSwitchLoginOn(undefined, null), true);
  // Mo (the four) may switch on a login inside his four, the same four, or one that opens nothing.
  assert.equal(canSwitchLoginOn(['team'], four), true);
  assert.equal(canSwitchLoginOn([...four], four), true);
  assert.equal(canSwitchLoginOn([], four), true);
  // Never an unlimited login, one with a part he has not, or one whose list is not known.
  assert.equal(canSwitchLoginOn(null, four), false);
  assert.equal(canSwitchLoginOn(['team', 'menu'], four), false);
  assert.equal(canSwitchLoginOn(undefined, four), false);
  assert.equal(canSwitchLoginOn('team', four), false);
  // Nothing known about the person asking (no profile yet) is a person who opens nothing.
  assert.equal(canSwitchLoginOn(null, []), false);
  assert.equal(canSwitchLoginOn(['team'], []), false);
  assert.equal(canSwitchLoginOn([], []), true);
});

test('Team: switching a login ON is refused, and the button is not drawn, when it opens more than this person', () => {
  // Before the request: the rule, with the plain word. Off goes through as before.
  // 11 Dec 2026: the site link is restored between the rule and the flag (siteLinkRules.test.js).
  assert.match(teamCode, /const next = !link\.boAccess;\s+if \(next && !canSwitchLoginOn\(link\.sections, mySections\)\) \{\s+showToast\('Only the owner can switch this login on\.', 'error'\);\s+return;\s+\}[\s\S]*?const \{ error \} = await supabase\s+\.from\('user_profiles'\)\s+\.update\(\{ bo_access: next \}\)/);
  // The card: the button only when it could work; otherwise plain words, no dead tap.
  assert.match(teamCode, /\{link\.boAccess \|\| canSwitchLoginOn\(link\.sections, mySections\) \? \(\s+<button\s+onClick=\{\(\)=>toggleBOAccess\(sel\.id\)\}/);
  assert.match(teamCode, /\) : \(\s+<div data-testid="bo-switch-on-owner-only"[^\n]*>\s+Switched off\.<br\/>Only the owner can switch this login on\.\s+<\/div>\s+\)\}/);
  // mySections is the one reading of what this person opens (null = everything, [] = nothing known).
  assert.match(teamCode, /const mySections = isMock \? null : allowedKeys\(\{ role: myRole, sections: orgCtx\?\.boSections \}\);/);
  for (const line of team.split('\n').filter((l) => /Only the owner can switch this login on|Switched off\./.test(l)))
    assert.doesNotMatch(line.replace(/\/\/.*$/, ''), /[–—]/, line.trim());
});

test('the migration: the guard refuses a limited person switching ON a login that opens more than they do', () => {
  const guard = stmts.slice(stmts.indexOf('create or replace function public.user_profiles_bo_sections_guard()'), stmts.indexOf('create or replace function public.set_bo_sections'));
  assert.ok(guard.length > 0, 'the rule lives in the guard on user_profiles, not in a new place');
  // Off to on only (a null bo_access is on, so writing null is switching on too, and old null is not off).
  assert.match(guard, /if old\.bo_access is false and new\.bo_access is distinct from false then/);
  // The person asking, from their own row; no row = a person who opens nothing (fail closed).
  assert.match(guard, /select p\.role, p\.bo_sections into v_me_role, v_me_sections\s+from public\.user_profiles p where p\.id = auth\.uid\(\);\s+if not found then\s+v_me_role := null;\s+v_me_sections := '\{\}'::text\[\];\s+end if;/);
  // Owners and ServOS are never limited; a limited person needs the login's list inside theirs (never null).
  assert.match(guard, /if lower\(coalesce\(v_me_role, ''\)\) not in \('owner', 'super_admin'\)\s+and v_me_sections is not null\s+and \(new\.bo_sections is null or not \(new\.bo_sections <@ v_me_sections\)\) then\s+raise exception 'Only the owner can switch this login on\.' using errcode = '42501';/);
  // Only API requests are checked (the service role and this editor pass), as for the column itself.
  assert.ok(guard.indexOf("if v_api_role not in ('authenticated', 'anon') then") < guard.indexOf('if old.bo_access is false'));
  // The same words on the screen and in the database.
  assert.ok(team.includes('Only the owner can switch this login on.'));
});

// ── the Multi site menu gate (17 Oct 2026) ──────────────────────────────────
// Peter: "I only want people to be able to access it if we add them from the admin area."

test('Multi site menu: under Menu, and only for a login added by name', () => {
  const menu = NAV_IA.find((r) => r.label === 'Menu');
  assert.deepEqual(menu.children[1], [MSM_ROUTE, 'Multi site menu'], 'second under Menu, after Items & modifiers');
  assert.equal(sectionKeyOfRoute(MSM_ROUTE), 'menu', 'the Menu section lock still applies on top');
  const yes = { canOpen: true };
  for (const who of [OWNER, SERVOS, MANAGER]) {
    assert.equal(canOpenRoute(MSM_ROUTE, { ...who, multiSiteMenu: yes }), true);
    assert.equal(guardRoute(MSM_ROUTE, who), 'overview', 'not added: the route lands on the first allowed screen');
  }
  // Limited away from Menu: never, even when added by name.
  assert.equal(canOpenRoute(MSM_ROUTE, { ...MO, multiSiteMenu: yes }), false);
  assert.equal(filterNav(NAV_IA, { ...MO, multiSiteMenu: yes }).some((r) => r.label === 'Menu'), false);
  // Menu only and added: Menu shows with the entry.
  const menuOnly = { role: 'manager', sections: ['menu'], multiSiteMenu: yes };
  assert.equal(canOpenRoute(MSM_ROUTE, menuOnly), true);
  assert.deepEqual(filterNav(NAV_IA, menuOnly)[0].children.map((c) => c[0]), routesOfRow(menu));
  // Anything that is not exactly canOpen true is no (not read yet, not installed, switched off, a failed read).
  for (const v of [undefined, null, {}, { canOpen: 'yes' }, { canOpen: 1 }, { canOpen: false, canEdit: true }, true, 'on'])
    assert.equal(routeGateOk(MSM_ROUTE, { ...OWNER, multiSiteMenu: v }), false, JSON.stringify(v));
  assert.equal(routeGateOk(MSM_ROUTE, null), false);
  assert.equal(routeGateOk('menu', null), true, 'routes with no gate of their own are untouched by it');
});

test('Multi site menu: the screen reads the gate from the one access object, loaded lazily', () => {
  const bo = read('../backoffice/BackOfficeApp.jsx');
  assert.match(bo, /multiSiteMenu: msmAccess/, 'the access object carries the Multi site menu answer');
  assert.match(bo, /lazy\(\(\) => import\('\.\/sections\/msm\/MultiSiteMenu'\)\)/, 'the screen is its own chunk');
  assert.match(bo, /section === 'multi-site-menu'/, 'rendered only through the guarded section');
});

// ── the stock site scope in the shell (v5.11.89, multi site stock Drop 1, map 3 and 8.2) ─────────

test('BackOfficeApp: the stock screens get the picker\'s one site; one site companies get the signed in venue', () => {
  const shell = boCode.slice(boCode.indexOf('<div className="bo-page-shell">'), boCode.indexOf('{showLocationSwitcher &&'));
  const want = [
    "{section === 'stock-overview' && <InventoryLook><StockOverview setSection={setSection} canOpen={canOpen} siteId={stockSiteId} key={stockSiteKey} /></InventoryLook>}",
    "{section === 'stock-reports' && <InventoryLook><StockSiteGate oneSiteId={stockSiteId}>{(id) => <StockReports siteId={id} />}</StockSiteGate></InventoryLook>}",
    "{section === 'stock-counts' && <InventoryLook><StockSiteGate oneSiteId={stockSiteId}>{(id) => <StockCounts orgCtx={orgCtx} siteId={id} />}</StockSiteGate></InventoryLook>}",
    "{section === 'stock-areas' && <InventoryLook><StockSiteGate oneSiteId={stockSiteId}>{(id) => <StockAreas orgCtx={orgCtx} siteId={id} />}</StockSiteGate></InventoryLook>}",
    "{section === 'stock-transfers' && <InventoryLook><StockSiteGate oneSiteId={stockSiteId}>{(id) => <StockTransfers orgCtx={orgCtx} siteId={id} />}</StockSiteGate></InventoryLook>}",
    "{section === 'wastage'    && <InventoryLook><StockSiteGate oneSiteId={stockSiteId}>{(id) => <Wastage siteId={id} />}</StockSiteGate></InventoryLook>}",
    "{section === 'stock-items' && <InventoryLook><StockItems orgCtx={orgCtx} siteId={stockSiteId} /></InventoryLook>}",
    // v5.11.93 (Drop 2): no gate on Recipes and Batches: their routers show the company view on All sites
    // v5.12.249: inside the Produce new look wrapper.
    "{section === 'recipes'    && <InventoryLook where=\"Produce\"><Recipes orgCtx={orgCtx} siteId={stockSiteId} /></InventoryLook>}",
    "{section === 'batches'    && <InventoryLook where=\"Produce\"><Batches orgCtx={orgCtx} siteId={stockSiteId} /></InventoryLook>}",
    "{section === 'suppliers'  && <InventoryLook where=\"Purchasing\"><Suppliers siteId={stockSiteId} /></InventoryLook>}",
    // v5.11.96 (Drop 3, contract 3.1): the Purchasing routers pick the site view or the company view
    // themselves; Order pad leaves StockSiteGate for the Which site card on All sites (decision 19)
    "{section === 'purchase-orders' && <InventoryLook where=\"Purchasing\"><PurchaseOrders orgCtx={orgCtx} siteId={stockSiteId} /></InventoryLook>}",
    "{section === 'price-changes' && <InventoryLook where=\"Purchasing\"><PriceChanges orgCtx={orgCtx} siteId={stockSiteId} /></InventoryLook>}",
    "{section === 'invoices'   && <InventoryLook where=\"Purchasing\"><Invoices orgCtx={orgCtx} siteId={stockSiteId} /></InventoryLook>}",
    "{section === 'order-pad'  && <InventoryLook where=\"Purchasing\"><OrderPad siteId={stockSiteId} orgCtx={orgCtx} /></InventoryLook>}",
    "{section === 'due-to-order' && <InventoryLook where=\"Purchasing\"><DueToOrder orgCtx={orgCtx} /></InventoryLook>}",
    "{section === 'forecast'   && <InventoryLook where=\"Purchasing\"><StockSiteGate oneSiteId={stockSiteId}>{(id) => <Forecast orgCtx={orgCtx} siteId={id} />}</StockSiteGate></InventoryLook>}",
    "{section === 'stock-deliveries' && <InventoryLook where=\"Purchasing\"><StockDeliveries orgCtx={orgCtx} /></InventoryLook>}",
    "{section === 'credits'    && <InventoryLook where=\"Purchasing\"><Credits orgCtx={orgCtx} /></InventoryLook>}",
    "{section === 'budgets'    && <InventoryLook where=\"Purchasing\"><Budgets orgCtx={orgCtx} /></InventoryLook>}",
    "{section === 'central-kitchen' && <InventoryLook where=\"Produce\"><CentralKitchen orgCtx={orgCtx} /></InventoryLook>}",
  ];
  for (const line of want) assert.ok(shell.includes(line), line);
  assert.ok(shell.includes("{section === 'inventory'  && <InventoryLook><Inventory /></InventoryLook>}"), 'Daily counts stays the signed in venue\'s, unchanged');
  assert.doesNotMatch(boCode, /section === 'multi-site-stock'/, 'Menu > Multi site stock never comes back (v5.11.92 adds stock-gp under Reports instead)');
  // the one site: the signed in venue for a one site company and while loading (siteScope.oneSiteOf, tested)
  assert.match(boCode, /const stockOneSite = oneSiteOf\(stockScope, stockChoice, orgCtx\?\.locationId \|\| null\);\s+const stockSiteId = stockOneSite\?\.id \?\? null;\s+const stockSiteKey = stockSiteId \|\| 'all';/);
  assert.match(boCode, /const chooseStockSite = \(c\) => \{ setStockChoice\(c\); writeChoice\(orgCtx\?\.userId, stockScope\?\.orgId, c\); \};/);
  // the scope is read once per login and venue, stale guarded, and the choice resolved against it
  assert.match(boCode, /fetchStockSiteScope\(stockLocationId\)/);
  assert.match(boCode, /if \(!live \|\| !scope\) return;\s+setStockScope\(scope\);\s+setStockChoice\(\(cur\) => resolveChoice\(scope, cur \|\| readChoice\(stockUserId, scope\.orgId\), stockLocationId\)\);/);
  assert.match(boCode, /\}, \[stockUserId, stockLocationId, stockScopeTry\]\);/);
  // the provider wraps the main column (top bar and page), keyed on the login and the venue
  // v5.11.92 (Drop 4a): plus openReport, the "See the report" links' way into Stock and GP.
  assert.match(boCode, /<StockScopeProvider value=\{\{ scope: stockScope, choice: stockChoice, setChoice: chooseStockSite, access, userId: orgCtx\?\.userId \|\| null, go: setSection, reload: \(\) => setStockScopeTry\(\(n\) => n \+ 1\), openReport: openStockReport \}\} key=\{`\$\{orgCtx\?\.userId \|\| ''\}:\$\{orgCtx\?\.locationId \|\| ''\}`\}>/);
  const top = bo.indexOf('<StockScopeProvider'), bar = bo.indexOf('{/* Top bar */}'), page = bo.indexOf('<div className="bo-page-shell">'), end = bo.indexOf('</StockScopeProvider>');
  assert.ok(top > 0 && top < bar && bar < page && page < end && end < bo.indexOf('{showLocationSwitcher &&'), 'the top bar and the page are inside it');
});

test('BackOfficeApp: the site picker shows only for a multi site company, on Inventory, Produce and Purchasing, never Daily counts', () => {
  assert.match(boCode, /const showStockPicker = !!stockAccess\.multi && \(\(\['inventory', 'produce', 'purchasing'\]\.includes\(sectionKeyOfRoute\(section\)\) && section !== 'inventory'\) \|\| section === 'ops-prep'\);/);
  assert.equal((boCode.match(/<StockSitePicker \/>/g) || []).length, 1, 'one picker');
  assert.match(boCode, /\{showStockPicker && <StockSitePicker \/>\}\s+\{routeLabel\(section, NAV\.find\(n => n\.id === section\)\?\.label \|\| \(section\?\.startsWith\('wf-'\) \? 'Workforce' : ''\), access\)\}\s+\{isBetaRoute\(section\) && <BetaTag \/>\}/);
  // the picker never switches venue: no venue writes, no reload
  const picker = read('../backoffice/components/StockSitePicker.jsx');
  const pickerCode = code(picker);
  assert.doesNotMatch(pickerCode, /rpos-bo-location|setResolvedLocationId|location\.reload|localStorage/);
  for (const words of ['>Sites</label>', '`All sites (${allCount})`', 'label="Site groups"', 'label="Sites"', "'Show closed sites'", "'Hide closed sites'", 'Your site only']) assert.ok(picker.includes(words), words);
  // a one site company: no picker at all (it renders nothing when not multi)
  assert.match(pickerCode, /if \(!sc\.ready \|\| !sc\.multi\) return null;/);
});

test('Food hall rent: only for a company the database says is a food hall', () => {
  for (const who of [OWNER, SERVOS, MANAGER]) {
    assert.equal(canOpenRoute(FOOD_HALL_RENT_ROUTE, who), false, 'not until food_hall_rent_rules answers');
    assert.equal(canOpenRoute(FOOD_HALL_RENT_ROUTE, { ...who, foodHall: { isHall: false } }), false);
    assert.equal(canOpenRoute(FOOD_HALL_RENT_ROUTE, { ...who, foodHall: { isHall: true } }), true);
  }
  assert.equal(canOpenRoute(FOOD_HALL_RENT_ROUTE, { role: 'manager', sections: ['team'], foodHall: { isHall: true } }), false, 'a login without Reports never sees it');
  assert.equal(canOpenRoute(FOOD_HALL_RENT_ROUTE, { role: 'manager', sections: ['reports'], foodHall: { isHall: true } }), true);
});

// src/lib/stock/oneSiteForecastFlow.test.js
//
// v5.12.299 (Peter, 12 Dec 2026: "I told you to build so it works for anyone so why exclude"): the
// sales forecast flow is for a ONE SITE company too. Before this, Forecast, the Prep list and Par by
// day sat behind the multi site gate. These tests hold the door open:
//   1. Purchasing > Forecast opens for one site once the stock scope has loaded;
//   2. the one site Batches screen has the Prep list button;
//   3. the one site item screen has Par by day, and the one site Order pad uses it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { canOpenRoute, filterNav, NAV_IA, stockAccessOf } from '../boSections.js';
import { oneSiteScope } from './siteScope.js';
import { suggestPacks, oneSiteParExtras, parForDay } from './purchasingRules.js';
import { siteRowOf, parByDayTyped, parByDayValue } from './itemPageRules.js';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const ONE = stockAccessOf({ ...oneSiteScope('a', { failed: false }), level: 'all' });
const owner = { role: 'owner', sections: null };

test('Forecast: a one site company opens it once the scope has loaded; the buyer too, the kitchen login not', () => {
  assert.equal(canOpenRoute('forecast', { ...owner, stock: ONE }), true);
  assert.equal(canOpenRoute('forecast', { ...owner, stock: stockAccessOf(null) }), false, 'still loading: not yet');
  assert.equal(canOpenRoute('forecast', owner), false, 'no scope: no');
  assert.equal(canOpenRoute('forecast', { role: 'manager', sections: ['purchasing'], stock: ONE }), true);
  assert.equal(canOpenRoute('forecast', { role: 'manager', sections: ['produce'], stock: ONE }), false, 'Forecast is a Purchasing screen');
  const purchasing = filterNav(NAV_IA, { ...owner, stock: ONE }).find((r) => r.label === 'Purchasing');
  assert.ok(purchasing.children.some((c) => c[0] === 'forecast' && c[1] === 'Forecast'), 'Forecast is in the one site sidebar');
  // 14 Dec 2026 (owner's rule: no feature only for many sites): Due to order, Deliveries, Credits and Budgets
  // open too, once the scope was READ (they read by company); a failed read keeps them closed, Forecast not
  const READ = stockAccessOf({ ...oneSiteScope('a', { failed: false }), orgId: 'org-1', level: 'all' });
  const FAILED = stockAccessOf(oneSiteScope('a'));
  assert.equal(canOpenRoute('forecast', { ...owner, stock: FAILED }), true, 'Forecast reads by site: a failed read still opens it');
  for (const id of ['due-to-order', 'stock-deliveries', 'credits', 'budgets']) {
    assert.equal(canOpenRoute(id, { ...owner, stock: READ }), true, id);
    assert.equal(canOpenRoute(id, { ...owner, stock: FAILED }), false, `${id}: a failed read names no company`);
    assert.equal(canOpenRoute(id, { ...owner, stock: stockAccessOf(null) }), false, `${id} while loading`);
    assert.equal(canOpenRoute(id, owner), false, `${id} with no scope`);
    assert.equal(canOpenRoute(id, { role: 'manager', sections: ['produce'], stock: READ }), false, `${id} is a Purchasing screen`);
  }
  // Central kitchen keeps its multi site gate (one site has no kitchen to send from)
  assert.equal(canOpenRoute('central-kitchen', { ...owner, stock: READ }), false, 'central-kitchen');
});

test('Forecast screen: borrowing another site\'s sales needs a second site, so that card is multi site only', () => {
  const src = read('backoffice/sections/purchasing/Forecast.jsx');
  assert.match(src, /view === 'sales' && sc\.multi && editor && hist && Number\(hist\.own_days\) < 28 && <ForecastSourceCard/);
  assert.doesNotMatch(src, /if \(!sc\.multi\) return/, 'nothing sends a one site company away');
});

test('Batches: one strip for one site and for a picked site, with Prep list, Print labels and How each is made (5.12.318)', () => {
  const router = read('backoffice/sections/Batches.jsx');
  // gap C: through BatchesSiteHow (the How line and Set to Made here), the same screen under the strip
  assert.match(router, /const id = sc\.multi \? sc\.oneSite\.id : siteId \|\| sc\.oneSite\?\.id \|\| null;\n  return <BatchSiteTools siteId=\{id\} orgCtx=\{orgCtx\}><BatchesSiteHow key=\{id\} siteId=\{id\} \/><\/BatchSiteTools>;/);
  const tools = read('backoffice/sections/produce/BatchSiteTools.jsx');
  assert.doesNotMatch(tools, /if \(!sc\.multi\)/, 'one layout: no branch of its own for a one site company to fall behind in');
  const one = tools.slice(tools.indexOf('export default function BatchSiteTools'));
  assert.match(one, /\{how \? 'Back to batches' : 'How each is made'\}<\/Btn>/);
  assert.match(one, /display: how \? 'none' : undefined \}\}>\{children\}<\/div>/, 'what is typed in New batch is kept under it');
  assert.match(one, /\{how && <div[^\n]*<BatchHowGrid orgCtx=\{orgCtx\} oneSite \/><\/div>\}/);
  // 5.12.308: Prep list opens Produce > Prep
  assert.match(one, /<Btn small kind="soft" onClick=\{\(\) => sc\.go\('prep'\)\}>Prep list<\/Btn>/);
  // 5.12.305 (Peter, 15 Dec 2026): a one site kitchen prints batch labels too, the same labels screen
  assert.match(one, /\{siteId && <Btn small kind="soft" onClick=\{\(\) => setLabelsOpen\(true\)\}>Print labels<\/Btn>\}/);
  assert.match(one, /\{labelsOpen && siteId && <BatchLabels siteId=\{siteId\} madeBy=\{orgCtx\?\.userName \|\| null\} onClose=\{\(\) => setLabelsOpen\(false\)\} \/>\}/);
  assert.doesNotMatch(one, /[–—]/, 'no long dash');
  // the Prep page sends no company away: it works on the site picked, one site or many
  assert.doesNotMatch(read('backoffice/sections/produce/PrepPage.jsx'), /if \(!sc\.multi\) return/);
});

test('siteRowOf: this site\'s row out of the item detail answer, {} when there is none', () => {
  const detail = { sites: [{ location_id: 'a', par_by_weekday: { 1: 10 }, cover_days: null }, { location_id: 'b', par_by_weekday: null, cover_days: 3 }] };
  assert.deepEqual(siteRowOf(detail, 'a'), detail.sites[0]);
  assert.deepEqual(siteRowOf(detail, 'b'), detail.sites[1]);
  assert.deepEqual(siteRowOf(detail, 'z'), {});
  assert.deepEqual(siteRowOf(detail, null), {});
  assert.deepEqual(siteRowOf(null, 'a'), {});
  assert.deepEqual(siteRowOf({ sites: 'x' }, 'a'), {});
});

test('one site item screen: Par by day sits beside the par, typed in the unit the Stock tab counts in', () => {
  const split = read('backoffice/sections/stock/items/StockItemsSplit.jsx');
  assert.match(split, /import OneSiteParByDay from '\.\/OneSiteParByDay';/);
  assert.match(split, /\{draft\.kind !== 'MADE' && <OneSiteParByDay item=\{\{ id: draft\.id, name: draft\.name \}\} locId=\{locId\} packQty=\{parPackQty\} unit=\{parUnitLabel\} showToast=\{showToast\} \/>\}/);
  assert.match(split, /const one = toBase\(1, countUnit, uomItem\); parPackQty = Number\.isFinite\(one\) && one > 0 \? one : null;/);
  const one = read('backoffice/sections/stock/items/OneSiteParByDay.jsx');
  assert.match(one, /stockApi\.itemDetail\(item\.id\)/, 'read through the same function as the multi site item page');
  assert.match(one, /stockApi\.saveItemSite\(item\.id, locId, patch\)/, 'saved through the same function');
  assert.match(one, /onSuggest=\{\(\) => stockApi\.parSuggest\(locId, item\.id\)\}/, 'Suggest from the forecast is there for one site');
  assert.match(one, /'Par by day'/);
  assert.doesNotMatch(one, /[–—]/, 'no long dash');
  // a case of 12: 2 cases typed is 24 stored, and 24 stored reads back as 2
  const pack = { qty_in_base: 12 };
  assert.deepEqual(parByDayValue({ 5: '2' }, pack), { value: { 5: 24 } });
  assert.equal(parByDayTyped({ 5: 24 }, pack)[5], '2');
});

test('oneSiteParExtras: only an item with a par for the delivery day, or days of cover, adds anything', () => {
  assert.deepEqual(oneSiteParExtras(null, { deliveryDow: 5 }), {});
  assert.deepEqual(oneSiteParExtras({ par_by_weekday: null, cover_days: null }, { deliveryDow: 5 }), {});
  const row = { par_by_weekday: { 5: 40, 2: 15 }, cover_days: null };
  assert.deepEqual(oneSiteParExtras(row, { deliveryDow: 5 }), { parByWeekday: row.par_by_weekday, deliveryDow: 5 });
  assert.deepEqual(oneSiteParExtras(row, { deliveryDow: 3 }), {}, 'no par for Wednesday: nothing changes');
  // no delivery days on the supplier: the pad dates the order for tomorrow, so tomorrow's par
  assert.deepEqual(oneSiteParExtras(row, { deliveryDow: null, todayDow: 4 }), { parByWeekday: row.par_by_weekday, deliveryDow: 5 });
  assert.deepEqual(oneSiteParExtras(row, { deliveryDow: null, todayDow: 6 }), {}, 'Saturday: tomorrow is Sunday (0), no par');
  assert.deepEqual(oneSiteParExtras({ par_by_weekday: { 0: 7 } }, { todayDow: 6 }), { parByWeekday: { 0: 7 }, deliveryDow: 0 });
  assert.deepEqual(oneSiteParExtras({ par_by_weekday: null, cover_days: 3 }, { deliveryDow: 5 }), { coverDaysPar: 3 });
  assert.deepEqual(oneSiteParExtras({ par_by_weekday: { 5: 0 }, cover_days: 0 }, { deliveryDow: 5 }), { parByWeekday: { 5: 0 }, deliveryDow: 5 }, 'a par of 0 is a par');
  assert.equal(parForDay(row.par_by_weekday, '5'), 40);
});

test('one site Order pad: the delivery day\'s par tops the order up; an item with none keeps its sum', () => {
  const base = { onHand: 10, onOrder: 0, avgDaily: 4, profile: null, todayDow: 4, coverDays: 2, safetyDays: 1, par: 20, perPack: 6 };
  const before = suggestPacks(base);
  // no par by day: the answer is the same object, key for key
  assert.deepEqual(suggestPacks({ ...base, ...oneSiteParExtras(null, { deliveryDow: 5 }) }), before);
  assert.deepEqual(suggestPacks({ ...base, ...oneSiteParExtras({ par_by_weekday: { 2: 99 } }, { deliveryDow: 5 }) }), before, 'a par on another day changes nothing');
  // Friday's par of 60: use over the cover is 12, the par is higher, so order up to 60: 50 to buy, 9 packs
  const fri = suggestPacks({ ...base, ...oneSiteParExtras({ par_by_weekday: { 5: 60 } }, { deliveryDow: 5 }) });
  assert.equal(fri.needBase, 50);
  assert.equal(fri.suggestedPacks, 9);
  assert.equal(fri.parUsed, 60);
  // the forecast need wins when it is higher than the day's par
  const need = suggestPacks({ ...base, needByDay: [30, 30, 30, 30], ...oneSiteParExtras({ par_by_weekday: { 5: 60 } }, { deliveryDow: 5 }) });
  assert.equal(need.fromForecast, true);
  assert.ok(need.needBase >= 50, 'never less than the par asks for');
});

test('the Order pad, every company: the pars by day, for tomorrow when the supplier has no delivery days (5.12.318)', () => {
  const pad = read('backoffice/sections/OrderPad.jsx');
  assert.match(pad, /const cx = await stockApi\.orderPadContext\(loc\);/, 'one read, one site or many');
  assert.match(pad, /setCtx\(cx\.error \? null : \(cx\.data \|\| null\)\);/, 'a failed read leaves the pad on the par and past use');
  assert.match(pad, /\.\.\.oneSiteParExtras\(ctxItems\.get\(it\.id\), \{ deliveryDow: nx\?\.deliveryDow \?\? null, todayDow: buildScheduleCtx\(venueTz\)\.isoDay % 7 \}\)/);
  assert.match(pad, /needByDay: planNeed\[it\.id\] \|\| null, \.\.\.parSug\(it, sp\) \}\);/);
  assert.match(pad, /parForDay\(x\?\.par_by_weekday, nx\?\.deliveryDow \?\? \(buildScheduleCtx\(venueTz\)\.isoDay \+ 1\) % 7\)/, 'the Par column shows the same day');
});

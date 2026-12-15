// forecastPlan.js: the Forecast screen's Items by day and Stock needed by day (v5.12.291, the stock
// forecast flow steps 2 and 3). Pure shaping of stock_forecast_plan's answer; no data calls.
//   plan = { days: [{ k, day, dow, amount, source }],
//            basis: { own_days, window_days, seed, own_weight, add_ons, add_on_days },
//            menu: [{ menu_item_id, name, has_recipe, add_on, total, by_day: { k: qty } }],
//            stock: [{ inventory_item_id, name, unit, category, on_hand, made, how, count_pack,
//                      direct: { k: base }, via: { k: base }, add_ons: { k: base }, total }], no_recipe: [...] }
// 20270127a: add ons (extra cheese) are counted. They are rows of their own in menu (add_on true), and
// their stock is part of direct (and of via through made items); add_ons says how much of direct and via
// they take (below 0 where an option swaps the item out). Before that SQL runs, basis.add_ons is false and
// neither key is there.
import { packQtyWords } from './packPrice.js';

const n0 = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/**
 * A stored unit code the way a person says it: 'floz_us' is 'fl oz', 'pt_uk' is 'pt' (v5.12.293).
 * A pack name ('Case (6 x 5 LB)') or a plain unit ('each', 'oz') comes back as it is.
 */
export function unitWord(u) {
  const t = String(u || '').trim();
  if (!/^[a-z]+_(us|uk|imp)$/i.test(t)) return t;
  const base = t.toLowerCase().replace(/_(us|uk|imp)$/, '');
  return base === 'floz' ? 'fl oz' : base;
}

/** The days of the plan in order: [{ k, day, dow, amount, source }]. */
export function planDays(plan) {
  return [...(plan?.days || [])].map((d) => ({ k: Number(d.k), day: String(d.day).slice(0, 10), dow: Number(d.dow), amount: n0(d.amount), source: d.source || 'none' }))
    .sort((a, b) => a.k - b.k);
}

/** A whole number where it is one, else one decimal under 100 and none over: 237, 1.6, 0.4, 1,297. */
export function qtyText(q) {
  const v = n0(q);
  if (v === 0) return '';
  const r = Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10;
  if (r === 0) return 'under 0.1';
  return r.toLocaleString('en-GB', { maximumFractionDigits: 1 });
}

/**
 * Items by day: [{ id, name, hasRecipe, addOn, perDay: [qty per plan day], total }], the most sold first.
 * addOn: an add on picked with an item (extra cheese), counted apart from the same item sold on its own.
 */
export function menuRows(plan) {
  const days = planDays(plan);
  return (plan?.menu || []).map((m) => ({
    id: m.menu_item_id, name: m.name || m.menu_item_id, hasRecipe: m.has_recipe !== false, addOn: m.add_on === true,
    perDay: days.map((d) => n0(m.by_day?.[d.k] ?? m.by_day?.[String(d.k)])), total: n0(m.total),
  }));
}

/** What an Items by day row is, after its name: '(add on)', '(add on, no recipe)', '(no recipe)' or nothing. */
export function itemNote(row) {
  if (row?.addOn) return row.hasRecipe ? '(add on)' : '(add on, no recipe)';
  return row && !row.hasRecipe ? '(no recipe)' : '';
}

const isEachUnit = (u) => ['each', 'ea', 'pc', 'pcs', 'piece', 'pieces', 'unit', 'units'].includes(String(u || '').trim().toLowerCase());

/**
 * Stock needed by day: [{ id, name, category, made, how, unitWord, perDay, viaPerDay, addOnPerDay, total,
 * viaTotal, addOnTotal, onHand }]. addOnPerDay is the part of perDay the add ons take, straight or through
 * a made item (below 0 where an option swaps the item out).
 * An item kept as single things (dough balls, buns: its unit is each) shows as that many of them,
 * never as its pack (v5.12.292: 95.4 dozen dough balls read as 95 dough balls). Anything kept by
 * weight or volume shows in the pack people count in (bags, cases, lb) when it has one.
 * show: 'all', 'made' (made in house) or 'bought'.
 */
export function stockRows(plan, show = 'all') {
  const days = planDays(plan);
  const out = [];
  for (const s of plan?.stock || []) {
    const made = !!s.made;
    if ((show === 'made' && !made) || (show === 'bought' && made)) continue;
    const per = !isEachUnit(s.unit) && Number(s.count_pack?.qty_in_base) > 0 ? Number(s.count_pack.qty_in_base) : 1;
    const pack = per !== 1 ? s.count_pack : null;
    const at = (obj, k) => n0(obj?.[k] ?? obj?.[String(k)]) / per;
    const direct = days.map((d) => at(s.direct, d.k));
    const via = days.map((d) => at(s.via, d.k));
    const addOn = days.map((d) => at(s.add_ons, d.k));
    const perDay = direct.map((v, i) => v + via[i]);
    const total = perDay.reduce((a, b) => a + b, 0);
    out.push({
      id: s.inventory_item_id, name: s.name, category: s.category || '', made, how: s.how || null,
      unitWord: unitWord(packQtyWords(2, pack, s.unit).replace(/^2\s*/, '')),
      perDay, viaPerDay: via, addOnPerDay: addOn, total, viaTotal: via.reduce((a, b) => a + b, 0),
      addOnTotal: addOn.reduce((a, b) => a + b, 0),
      onHand: s.on_hand == null ? null : n0(s.on_hand) / per,
    });
  }
  return out;
}

/** A week figure with what it is counted in: '1,145 each', '394 lb', '0.7 cases'. */
export function weekWords(total, unitWord) {
  const q = qtyText(total);
  return q && unitWord ? `${q} ${unitWord}` : q;
}

/** What add ons change in a week figure: '60 oz' more, or '80 oz less' where an option swaps the item out. */
export function addOnWords(total, unitWord) {
  const v = n0(total);
  if (v >= 0) return weekWords(v, unitWord);
  const w = weekWords(-v, unitWord);
  return w ? `${w} less` : '';
}

/** The rows whose name holds every word typed, in any order and any case. All of them when nothing is typed. */
export function findRows(rows, typed) {
  const words = String(typed || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return rows || [];
  return (rows || []).filter((r) => { const n = String(r.name || '').toLowerCase(); return words.every((w) => n.includes(w)); });
}

/**
 * What the forecast needs of each stock item on each day of the plan, in the item's base unit
 * (v5.12.295, for the Order pad): { [inventory_item_id]: [day 0, day 1, ...] }, what the items sold
 * take plus what the made items take. Items the forecast needs none of are left out.
 */
export function needByItem(plan) {
  const days = planDays(plan);
  const out = {};
  for (const s of plan?.stock || []) {
    const at = (obj, k) => n0(obj?.[k] ?? obj?.[String(k)]);
    const v = days.map((d) => at(s.direct, d.k) + at(s.via, d.k));
    if (s.inventory_item_id && v.some((x) => x > 0)) out[s.inventory_item_id] = v;
  }
  return out;
}

/**
 * What the forecast is worked out from, in plain sentences. A site with items to plan also hears about
 * add ons: counted, not counted yet (the hourly count has not reached it), not in these numbers until it
 * has sales of its own (a new site on its starting mix alone: add ons are learned from its own sales), or
 * not in these numbers at all (the database update that counts them has not been run).
 */
export function basisWords(plan) {
  const b = plan?.basis || {};
  const own = Number(b.own_days) || 0;
  const pct = Math.round((Number(b.own_weight) || 0) * 100);
  if (!b.seed && own === 0) return 'This site has no sales yet and no starting mix, so there is nothing to work the items out from.';
  if (b.seed && own === 0) return `A new site: the items come from its starting mix. Its own sales take over as it trades. ${addOnBasis(b)}`;
  const main = b.seed && pct < 100
    ? `A new site: ${pct}% from its own sales so far, the rest from its starting mix. All its own after 4 weeks of trading.`
    : 'Worked out from this site\'s own sales over the last 8 weeks, by day of the week.';
  return `${main} ${addOnBasis(b)}`;
}

function addOnBasis(b) {
  if (b.add_ons !== true) return 'Add ons such as extra cheese are not counted in these numbers yet.';
  // the starting mix holds items only: a site with no sales of its own has no add ons to count yet
  if (!(Number(b.own_days) > 0)) return 'Add ons such as extra cheese are not in these numbers until the site has sales of its own.';
  if (!(Number(b.add_on_days) > 0)) return 'Add ons such as extra cheese show here once past sales are counted. That runs every hour for sites with recipes.';
  return 'Add ons such as extra cheese are counted at the rate each was picked with its item.';
}

/** True when any day of the plan has no sales forecast and no usual sales to stand in. */
export const planHasEmptyDay = (plan) => planDays(plan).some((d) => d.source === 'none');

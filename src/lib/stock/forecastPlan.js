// forecastPlan.js: the Forecast screen's Items by day and Stock needed by day (v5.12.291, the stock
// forecast flow steps 2 and 3). Pure shaping of stock_forecast_plan's answer; no data calls.
//   plan = { days: [{ k, day, dow, amount, source }], basis: { own_days, window_days, seed, own_weight },
//            menu: [{ menu_item_id, name, has_recipe, total, by_day: { k: qty } }],
//            stock: [{ inventory_item_id, name, unit, category, on_hand, made, how, count_pack,
//                      direct: { k: base }, via: { k: base }, total }], no_recipe: [...] }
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

/** Items by day: [{ id, name, hasRecipe, perDay: [qty per plan day], total }], the most sold first. */
export function menuRows(plan) {
  const days = planDays(plan);
  return (plan?.menu || []).map((m) => ({
    id: m.menu_item_id, name: m.name || m.menu_item_id, hasRecipe: m.has_recipe !== false,
    perDay: days.map((d) => n0(m.by_day?.[d.k] ?? m.by_day?.[String(d.k)])), total: n0(m.total),
  }));
}

const isEachUnit = (u) => ['each', 'ea', 'pc', 'pcs', 'piece', 'pieces', 'unit', 'units'].includes(String(u || '').trim().toLowerCase());

/**
 * Stock needed by day: [{ id, name, category, made, how, unitWord, perDay, viaPerDay, total, viaTotal, onHand }].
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
    const perDay = direct.map((v, i) => v + via[i]);
    const total = perDay.reduce((a, b) => a + b, 0);
    out.push({
      id: s.inventory_item_id, name: s.name, category: s.category || '', made, how: s.how || null,
      unitWord: unitWord(packQtyWords(2, pack, s.unit).replace(/^2\s*/, '')),
      perDay, viaPerDay: via, total, viaTotal: via.reduce((a, b) => a + b, 0),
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

/** What the forecast is worked out from, in one plain sentence. */
export function basisWords(plan) {
  const b = plan?.basis || {};
  const own = Number(b.own_days) || 0;
  const pct = Math.round((Number(b.own_weight) || 0) * 100);
  if (!b.seed && own === 0) return 'This site has no sales yet and no starting mix, so there is nothing to work the items out from.';
  if (b.seed && own === 0) return 'A new site: the items come from its starting mix. Its own sales take over as it trades.';
  if (b.seed && pct < 100) return `A new site: ${pct}% from its own sales so far, the rest from its starting mix. All its own after 4 weeks of trading.`;
  return 'Worked out from this site\'s own sales over the last 8 weeks, by day of the week.';
}

/** True when any day of the plan has no sales forecast and no usual sales to stand in. */
export const planHasEmptyDay = (plan) => planDays(plan).some((d) => d.source === 'none');

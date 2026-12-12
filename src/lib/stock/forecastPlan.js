// forecastPlan.js: the Forecast screen's Items by day and Stock needed by day (v5.12.291, the stock
// forecast flow steps 2 and 3). Pure shaping of stock_forecast_plan's answer; no data calls.
//   plan = { days: [{ k, day, dow, amount, source }], basis: { own_days, window_days, seed, own_weight },
//            menu: [{ menu_item_id, name, has_recipe, total, by_day: { k: qty } }],
//            stock: [{ inventory_item_id, name, unit, category, on_hand, made, how, count_pack,
//                      direct: { k: base }, via: { k: base }, total }], no_recipe: [...] }
import { packQtyWords } from './packPrice.js';

const n0 = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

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

/**
 * Stock needed by day, in the pack people count in (bags, cases) when the item has one:
 * [{ id, name, category, made, how, unitWord, perDay, viaPerDay, total, viaTotal, onHand }].
 * show: 'all', 'made' (made in house) or 'bought'.
 */
export function stockRows(plan, show = 'all') {
  const days = planDays(plan);
  const out = [];
  for (const s of plan?.stock || []) {
    const made = !!s.made;
    if ((show === 'made' && !made) || (show === 'bought' && made)) continue;
    const per = Number(s.count_pack?.qty_in_base) > 0 ? Number(s.count_pack.qty_in_base) : 1;
    const pack = per !== 1 ? s.count_pack : null;
    const at = (obj, k) => n0(obj?.[k] ?? obj?.[String(k)]) / per;
    const direct = days.map((d) => at(s.direct, d.k));
    const via = days.map((d) => at(s.via, d.k));
    const perDay = direct.map((v, i) => v + via[i]);
    const total = perDay.reduce((a, b) => a + b, 0);
    out.push({
      id: s.inventory_item_id, name: s.name, category: s.category || '', made, how: s.how || null,
      unitWord: packQtyWords(2, pack, s.unit).replace(/^2\s*/, ''),
      perDay, viaPerDay: via, total, viaTotal: via.reduce((a, b) => a + b, 0),
      onHand: s.on_hand == null ? null : n0(s.on_hand) / per,
    });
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

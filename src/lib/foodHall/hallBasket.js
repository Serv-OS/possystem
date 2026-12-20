// src/lib/foodHall/hallBasket.js
// FOOD HALL release 1: the hall basket across venues, from what each venue's menu reported. PURE.

import { isComboPick } from '../combo.js';

const unitOf = (l) => (Number(l.price) || 0) + (l.mods || []).reduce((m, x) => m + (Number(x.price) || 0), 0);

/** Counts and menu price totals per venue and for the hall (goods only, before offers and added on tax). */
export function hallBasketSummary(venues, parts) {
  const byVenue = {};
  let count = 0; let goodsMinor = 0; let venueCount = 0;
  for (const v of venues || []) {
    const cart = (parts?.[v.opsId]?.cart || []).filter((l) => !isComboPick(l));
    const all = parts?.[v.opsId]?.cart || [];
    const n = cart.reduce((s, l) => s + (l.qty || 1), 0);
    const g = Math.round(all.reduce((s, l) => s + unitOf(l) * (l.qty || 1), 0) * 100);
    byVenue[v.opsId] = { count: n, goodsMinor: g };
    if (n > 0) venueCount += 1;
    count += n; goodsMinor += g;
  }
  return { byVenue, count, goodsMinor, venueCount };
}

/** The venues with something in the basket, in the hall's order. */
export function venuesInBasket(venues, parts) {
  return (venues || []).filter((v) => (parts?.[v.opsId]?.cart || []).length > 0);
}

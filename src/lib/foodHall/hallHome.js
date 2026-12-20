// src/lib/foodHall/hallHome.js
//
// FOOD HALL screens (5.12.330, the mockup Peter approved 19 Dec 2026). PURE, tested in
// hallHome.test.js. What the hall home shows: the kitchen tiles after search and the chips
// (All, Open now, each food type), the food type chips, and the hall search across every
// kitchen's dishes. A venue here is { opsId, name, tagline, cuisine, closedInfo }.

import { normaliseQuery, searchMenuRows } from '../online/menuSearch.js';

const low = (s) => String(s || '').trim().toLowerCase();

/** The food type chips, in the hall's own order, each once (first spelling wins). */
export function hallCuisines(venues) {
  const seen = new Set();
  const out = [];
  for (const v of venues || []) {
    const c = String(v?.cuisine || '').trim();
    if (!c || seen.has(low(c))) continue;
    seen.add(low(c));
    out.push(c);
  }
  return out;
}

/** Does the kitchen's name, description or food type match what was typed? */
export function kitchenMatches(v, query) {
  const q = normaliseQuery(query);
  if (!q) return true;
  return [v?.name, v?.tagline, v?.cuisine].some((t) => normaliseQuery(t).includes(q));
}

/**
 * The tiles to show. chip: 'all' | 'open' | a food type. Closed kitchens are left out when the
 * hall hides them; otherwise they come after the open ones (each group keeps the hall's order).
 */
export function hallTiles(venues, { chip = 'all', query = '', showClosed = true } = {}) {
  const list = (venues || []).filter((v) => {
    if (v.closedInfo && (!showClosed || chip === 'open')) return false;
    if (chip !== 'all' && chip !== 'open' && low(v.cuisine) !== low(chip)) return false;
    return kitchenMatches(v, query);
  });
  return [...list.filter((v) => !v.closedInfo), ...list.filter((v) => v.closedInfo)];
}

/**
 * The hall search: matching kitchens, then matching dishes from every kitchen whose menu has
 * reported its dishes (rowsByVenue[opsId] = [{ id, name, description, price, from, soldOut }]).
 * Hidden kitchens (closed, when the hall hides them) are never searched. At most `limit` dishes.
 */
export function hallSearch(venues, rowsByVenue, query, { showClosed = true, limit = 40 } = {}) {
  const q = normaliseQuery(query);
  if (!q) return { kitchens: [], dishes: [] };
  const shown = (venues || []).filter((v) => showClosed || !v.closedInfo);
  const kitchens = shown.filter((v) => kitchenMatches(v, query));
  const dishes = [];
  for (const v of shown) {
    const rows = rowsByVenue?.[v.opsId] || [];
    const hits = searchMenuRows(rows, query, { name: (r) => r.name, description: (r) => r.description, section: () => [] });
    for (const r of hits) dishes.push({ venue: v, row: r });
  }
  // Dishes that can be ordered first.
  dishes.sort((a, b) => Number(!!a.venue.closedInfo || !!a.row.soldOut) - Number(!!b.venue.closedInfo || !!b.row.soldOut));
  return { kitchens, dishes: dishes.slice(0, limit), more: Math.max(0, dishes.length - limit) };
}

/** Up to two letters for a kitchen with no logo: "Pizza Pilgrims" -> "PP", "Bao" -> "BA". */
export function kitchenInitials(name) {
  const words = String(name || '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

/** "8 kitchens, 7 open now" (or "8 kitchens, all open" / "none open right now"). */
export function hallCountWords(venues) {
  const n = (venues || []).length;
  const open = (venues || []).filter((v) => !v.closedInfo).length;
  const k = `${n} ${n === 1 ? 'kitchen' : 'kitchens'}`;
  if (n === 0) return '';
  if (open === n) return n === 1 ? `${k}, open now` : `${k}, all open now`;
  if (open === 0) return `${k}, none open right now`;
  return `${k}, ${open} open now`;
}

/** A readable text colour (dark or white) on a brand colour like "#c0392b". */
export function inkOn(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return '#fff';
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 0.4 ? '#15181b' : '#fff';
}

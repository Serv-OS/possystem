/**
 * stock/oneSiteItem.js (5.12.318, owner's rule 16 Dec 2026: every function for every company, one site
 * too): the rules the company Stock items screens follow for a ONE SITE company, and the small jobs the
 * old one site screen did that every company now has. Pure: no React, no database. The save calls take
 * the api (stockApi) as their first argument, so node --test drives them (oneSetOfScreens.items.test.js).
 *
 * ONE PRICE. The database keeps a company price and, where a site pays something else, a price at that
 * site. A posted invoice, an import and Change prices write the price AT THE SITE. A company with one
 * site has one price, the one it pays: sitePrice() is the only price its screens show, and savePrice()
 * lands where that price lives (stock_save_supplier_item writes the site's own price when there is one,
 * else the company price, which the site follows).
 *
 * ONE MAIN SUPPLIER. The pack a site orders from sets its cost (the preferred pack). With one site the
 * main supplier IS that pack: orderFromPack() sets both in one save (site.is_preferred; the database
 * moves main_supplier_item_id with it for a company with one site).
 */

import { toBase } from './uom.js';
import { purchaseNet } from '../tax.js';
import { uomItemOf } from './itemPageRules.js';

const num = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));
const round = (v, places = 4) => { const f = 10 ** places; return Math.round(Number(v) * f) / f; };

// ── the one site's row, supplier and price ───────────────────────────────────

/** The item's row at the one site out of a stock_item_detail answer, or null. */
export const siteRow = (detail, siteId) => (detail?.sites || []).find((s) => s && siteId && s.location_id === siteId) || null;

/** The supplier pack the site orders from: its own pick, else the main one, else none. */
export function usedPackId(detail, siteId) {
  const here = siteRow(detail, siteId)?.supplier_here?.supplier_item_id || null;
  if (here) return here;
  const main = detail?.item?.main_supplier_item_id || null;
  return main && (detail?.supplier_items || []).some((s) => s && s.id === main && !s.archived_at) ? main : null;
}

/**
 * What the one site pays for a supplier's pack: { price, unitPrice, next }. Its own price when it has
 * one, else the company price. next is the next waiting dated price that will move it: the site's own,
 * or the company's while the site follows it, whichever starts first.
 */
export function sitePrice(si, siteId) {
  const at = (si?.sites || []).find((x) => x && x.location_id === siteId) || null;
  const own = num(at?.price_here);
  const waiting = [at?.next_price, own == null ? si?.next_price : null].filter((x) => x && num(x.price) != null)
    .sort((a, b) => String(a.from_day || '').localeCompare(String(b.from_day || '')));
  return {
    price: own != null ? own : num(si?.pack_price),
    unitPrice: own != null ? (num(at?.unit_price) ?? null) : (num(si?.unit_price) ?? num(at?.unit_price)),
    next: waiting[0] || null,
  };
}

/** A typed price against the price now: { skip }, { error } in words, or { price }. */
export function typedPrice(typed, now) {
  if (typed == null || String(typed).trim() === '') return { error: 'Type the price you pay, such as 8.70.' };
  const n = Number(typed);
  if (!Number.isFinite(n)) return { error: 'Type a price, such as 8.70.' };
  if (n < 0) return { error: 'A price cannot be below 0.' };
  const v = round(n, 4);
  return num(now) != null && Math.abs(num(now) - v) < 0.00005 ? { skip: true } : { price: v };
}

// ── the saves ────────────────────────────────────────────────────────────────

/** The price of the pack the site orders, saved where that price lives. */
export const savePrice = (api, { si, siteId, price }) =>
  api.saveSupplierItem({ id: si.id, location_id: siteId, pack_price: price }, si.row_version ?? null, 'inventory');

/** Order from this pack: it sets the cost, and it is the main supplier. */
export const orderFromPack = (api, { si, siteId }) =>
  api.saveSupplierItem({ id: si.id, location_id: siteId, site: { is_preferred: true } }, si.row_version ?? null, 'inventory');

/**
 * Pause or unpause at the one site. An item can also be paused for the whole company (a pause made
 * before, or on another screen), so unpausing clears both; `everywhere` false says there is none.
 */
export async function pauseOneSite(api, { items, siteId, from = null, until = null, paused = true, everywhere = null, section = 'inventory' }) {
  const first = await api.pauseItems({ items, sites: [siteId], from: paused ? from : null, until: paused ? until : null, paused: !!paused, section });
  if (first?.error) return first;
  if (paused ? everywhere !== true : everywhere === false) return first;
  const second = await api.pauseItems({ items, sites: null, from: null, until: null, paused: false, section });
  return second?.error ? second : first;
}

/**
 * Bring an item back: off the archive, and in use at the site again (an item that ran out, or was taken
 * off, is off at the site as well as archived, and would archive itself again).
 */
export async function bringBack(api, { id, version = null, archived = false, on = true, siteId }) {
  if (archived) {
    const r = await api.archiveItem(id, version, false);
    if (r?.error) return r;
    if (on) return r;
  }
  const r = await api.setItemSites({ items: [id], add: [siteId] });
  if (r?.error) return r;
  const refused = (r?.data?.refused || [])[0];
  return refused ? { ...r, error: new Error(refused.error) } : r;
}

// ── how you buy it: the packs people use, and what the price works out at ────

const trim = (v) => String(round(v, 3));

/** 'Case', '2 Case' for a number of one pack. */
export const buyWords = (qty, name) => `${num(qty) != null && num(qty) !== 1 ? `${trim(qty)} ` : ''}${name || ''}`.trim();

/**
 * Buying in one of the item's own packs ('1 Keg', '2 Case'): the supplier pack's size fields, in base
 * units. packs is itemPageRules.packsOf. Null when the pack is not there or the number is not above 0.
 */
export function buyInPack(packs, packId, qty, baseUnit) {
  const p = (packs || []).find((x) => x && x.id === packId);
  const n = num(qty);
  if (!p || !(n > 0) || !(num(p.qtyInBase) > 0)) return null;
  return { pack_qty: '1', inner_qty: String(round(n * num(p.qtyInBase), 6)), inner_unit: baseUnit, pack_description: buyWords(n, p.name) };
}

/**
 * The item's own pack a supplier pack is made of, so it opens as it was typed ('1 Keg'): the biggest
 * pack that goes into it a whole number of times. Only a pack sized in the base unit with one in the
 * case (how a named pack is saved); anything else ('6 x 2 l') opens with its sizes. Null for none.
 */
export function buyPackOf(row, packs, baseUnit) {
  if (num(row?.pack_qty) !== 1 || row?.inner_unit !== baseUnit || !(num(row?.inner_qty) > 0)) return null;
  for (const p of [...(packs || [])].sort((a, b) => Number(b.qtyInBase) - Number(a.qtyInBase))) {
    const q = num(p.qtyInBase);
    if (!(q > 0)) continue;
    const n = num(row.inner_qty) / q;
    if (Math.abs(n - Math.round(n)) < 1e-9 && Math.round(n) >= 1) return { id: p.id, qty: String(Math.round(n)) };
  }
  return null;
}

/**
 * What a supplier pack's price works out at, as it is typed: { base, net, unit, rate, badUnit }. base is
 * what the pack holds in base units, net the price with the VAT off (nothing comes off at a US site), unit the
 * cost of one base unit. badUnit: the pack's unit cannot be turned into the item's base unit yet.
 */
export function worksOut(row, detail, { us = false } = {}) {
  const size = (num(row?.pack_qty) || 0) * (num(row?.inner_qty) || 0);
  let base = null;
  try { base = size > 0 ? toBase(size, row.inner_unit, uomItemOf(detail)) : null; } catch { base = null; }
  const rate = us ? 0 : (num(row?.purchase_vat_rate) ?? num(detail?.item?.purchase_vat_rate) ?? 0);
  const price = num(row?.pack_price);
  const net = price == null ? null : purchaseNet(price, row?.price_includes_tax === true, rate);
  const good = Number.isFinite(base) && base > 0;
  return { base: good ? base : null, net, rate, unit: good && net != null ? net / base : null, badUnit: size > 0 && !good };
}

// ── the list: filters the server has no word for ─────────────────────────────

/** True when a filter box is set that only the browser can answer (bought or made, the area). */
export const needsEveryRow = (filt) => !!(filt?.how || filt?.area);

/**
 * The rows that fit the Bought or made and Area boxes at one site. facts: { kinds: { siteItemId: 'MADE' },
 * areas: { siteItemId: areaId } }.
 */
export function siteFilterRows(rows, filt, facts, siteId) {
  if (!needsEveryRow(filt)) return rows || [];
  return (rows || []).filter((row) => {
    const id = (row?.sites || []).find((s) => s?.location_id === siteId)?.site_item_id || null;
    if (filt.how && ((facts?.kinds || {})[id] === 'MADE' ? 'MADE' : 'PURCHASED') !== filt.how) return false;
    const area = (facts?.areas || {})[id] || null;
    if (filt.area && (filt.area === 'none' ? !!area : area !== filt.area)) return false;
    return true;
  });
}

/**
 * What a search finds that the server's search (name, SKU, barcode) does not: items a supplier knows by
 * that code, and items in a category with that name. Answers rows not in `have`, never an error (the
 * server's own answer is on screen already). byCode(orgId, words) answers company item ids.
 */
export async function searchMore(api, { orgId, sites = null, q = '', filters = null, cats = [], byCode = null, have = [], pages = 10 }) {
  const words = String(q || '').trim().toLowerCase();
  if (words.length < 3) return [];
  const seen = new Set(have);
  const out = [];
  const take = (rows) => { for (const r of rows || []) if (r?.id && !seen.has(r.id)) { seen.add(r.id); out.push(r); } };
  const read = async (extra) => {
    let after = null;
    for (let i = 0; i < pages; i++) {
      const r = await api.itemsPage({ orgId, sites, search: null, filters: { ...(filters || {}), ...extra }, after, limit: 100 });
      if (r?.error) return;
      take(r?.data?.rows);
      after = r?.data?.next || null;
      if (!after) return;
    }
  };
  let ids = [];
  try { ids = typeof byCode === 'function' ? (await byCode(orgId, words)) || [] : []; } catch { ids = []; }
  ids = ids.filter((id) => id && !seen.has(id)).slice(0, 100);
  if (ids.length) await read({ ids });
  if (!filters?.category_id && !filters?.no_category) {
    for (const c of (cats || []).filter((x) => x && !x.archived_at && String(x.name || '').toLowerCase().includes(words)).slice(0, 5)) await read({ category_id: c.id });
  }
  return out;
}

// ── words ────────────────────────────────────────────────────────────────────

/** What saves say after "Saved." when the save queue finishes the rest: one site, so no count of sites. */
export const catchUpWords = (queued) => ((Array.isArray(queued) ? queued : []).length ? 'It catches up within a minute.' : '');

/** The allergen rule's words (factsRules.differRule) for a company with one site. */
export const differWordsOne = (words) => String(words || '').replace(' so each site buys what it says.', ' so each one says what is in it.');

/** 'Fridge', and its text from before stock areas when it is not one of the areas: '' when there is nothing to say. */
export function oldPlaceWords(storage, areas) {
  const t = String(storage || '').trim();
  if (!t || (areas || []).some((a) => String(a?.name || '').trim().toLowerCase() === t.toLowerCase())) return '';
  return `Written before stock areas: ${t}`;
}

/** The change prices line above the table: '5 prices change from today'. */
export const priceChangeWords = (total, day) => `${Number(total) || 0} ${Number(total) === 1 ? 'price changes' : 'prices change'} from ${day || 'today'}`;

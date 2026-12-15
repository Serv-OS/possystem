// src/lib/stock/wasteUnits.js
//
// Waste by batch (14 Dec 2026). The Unit choice on EVERY screen that logs waste of a stock item: Back
// Office Wastage, the End of day fresh close down, the POS waste pop up (stock item path) and the
// Manager app (waste and the phone close down). Peter: "there are examples where the team will need
// to waste something that's made in store like a whole tub or something made in house, and in that
// situation you should be asking for the quantity like a drop down and then waste 1 x whatever the
// batch is".
//
// The rules:
//   * The list holds ONLY units that work for the picked item: a batch (made in house items: what one
//     batch or prep recipe makes, the recipe yield in the item's own unit), its packs ("Bag (5 lb)"),
//     its base unit, the units of the same kind people say at that site (lb and oz at a US site, kg and
//     g at a UK one), and its unit bridges ("each (110 g)"). Each choice is proved by working out what
//     1 of it is; a unit that cannot convert for the item is never offered.
//   * The best choice comes first: Batch for an item made in house, the pack people count in for a
//     bought item (the count default pack, else its first pack), else the base unit.
//   * A pack, a batch and a bridge say what 1 of it is, in spoken units with the unit beside the
//     number: "Batch (384 fl oz)", "Bag (5 lb)", "each (110 g)". A plain unit (lb, oz, fl oz) is its
//     own size.
//   * 1 Batch takes exactly one batch's yield off stock, 0.5 Batch half of it. Every other unit goes
//     through uom.toBase exactly as before, so a quantity typed in the base unit is stored exactly as
//     it was (qty, unit code and qty_base unchanged).
//
//   BATCH_TOKEN                                 the token of the Batch choice ('#batch')
//   wasteUnitChoices(item, { currency })        [{ token, kind, label, oneBase, oneWords }] best first
//   bestWasteToken(choices)                     the first choice's token (null for none)
//   wasteQtyBase(qty, token, item)              base units for qty of the token; throws when it cannot
//   wasteUnitLabel(token, item)                 the unit words stored on the waste row
//   batchBase(item)                             one batch in base units, or null (bought or no yield)
//   amountWords(qtyBase, baseUnit)              '384 fl oz', '2.27 kg', '5 lb', '24 each'
//   spokenUnit(code)                            'fl oz' for floz_us, 'qt' for qt_us; a code as it is
//   closeDownWasteLines(rows, typed, unitFor)   the End of day lines to book, each turned into base units
//   unitItemFromStock(item, batchByItem)        a Back Office stock item (data.js shape) as a unit item
//   unitItemFromPhone(row)                      a Manager app item row (stock.items) as a unit item
//   batchYieldByItem(recipeRows)                which recipe is the item's batch (shared with Deno)
//
// A unit item: { baseUnit, kind, formats: [{ id, name, qtyInBase, isCountDefault }],
//                itemConversions: [{ fromQty, fromUnit, toQty, toUnit }], batch: { yieldQty, yieldUnit } | null }
// (uom.js reads the same shape, so toBase works on it directly).
//
// PURE: no browser imports, so node --test drives it (wasteUnits.test.js).

import { toBase, isFormatToken, tokenToFormatId } from './uom.js';
import { ALL_UNITS, US_UNITS, normUnit, unitDimension } from './units.js';
import { isUsSite } from './stockRegion.js';
export { batchYieldByItem, BATCH_RECIPE_TYPES } from '../../../supabase/functions/_shared/stockBatchYield.js';

export const BATCH_TOKEN = '#batch';
export const BATCH_WORD = 'Batch';

// The units of the same kind people say out loud, per country. The base unit is always offered too.
const SAME_KIND = Object.freeze({
  UK: { COUNT: ['each', 'dozen'], WEIGHT: ['g', 'kg'], VOLUME: ['ml', 'l', 'pt'] },
  US: { COUNT: ['each', 'dozen'], WEIGHT: ['oz', 'lb'], VOLUME: ['floz_us', 'cup_us', 'pt_us', 'qt_us', 'gal_us'] },
});

// A stored unit code the way a person says it. A pack name or a plain code comes back as it is.
const SPOKEN = Object.freeze({ floz_us: 'fl oz', floz: 'fl oz', cup_us: 'cup', pt_us: 'pt', qt_us: 'qt', gal_us: 'gal' });
export const spokenUnit = (code) => SPOKEN[normUnit(code)] || String(code ?? '').trim();

/** 'US' for a USD site; with no currency known, a US base unit says US; else 'UK'. */
export function wasteRegion(currency, baseUnit) {
  if (currency) return isUsSite(currency) ? 'US' : 'UK';
  return US_UNITS[normUnit(baseUnit)] ? 'US' : 'UK';
}

/** A number as people say it: 384, 2.27, 0.5, 1,000 (2 places, more only for a very small amount). */
export function numWords(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '';
  const abs = Math.abs(v);
  const places = abs >= 1 ? 2 : abs >= 0.01 ? 3 : 4;
  const r = Math.round(v * 10 ** places) / 10 ** places;
  return r.toLocaleString('en-GB', { maximumFractionDigits: places });
}

/**
 * A base quantity in spoken units with the unit beside the number. Grams over 1,000 read as kg,
 * millilitres over 1,000 as l, ounces of 16 or more as lb ('Bag (5 lb)'); fl oz stays fl oz
 * ('Batch (384 fl oz)', Peter's own words).
 */
export function amountWords(qtyBase, baseUnit) {
  const n = Number(qtyBase);
  if (!Number.isFinite(n)) return '';
  const b = normUnit(baseUnit);
  if (b === 'g' && Math.abs(n) >= 1000) return `${numWords(n / 1000)} kg`;
  if (b === 'ml' && Math.abs(n) >= 1000) return `${numWords(n / 1000)} l`;
  if (b === 'oz' && Math.abs(n) >= 16) return `${numWords(n / 16)} lb`;
  const word = spokenUnit(baseUnit);
  return word ? `${numWords(n)} ${word}` : numWords(n);
}

/** One batch of a made in house item in its base unit, or null (a bought item, no recipe, a yield that cannot convert). */
export function batchBase(item) {
  const b = item?.batch;
  if (!b || !item?.baseUnit) return null;
  if (String(item.kind || '').toUpperCase() === 'PURCHASED') return null;
  const q = Number(b.yieldQty);
  if (!Number.isFinite(q) || q <= 0) return null;
  let v;
  try { v = toBase(q, b.yieldUnit || item.baseUnit, item); } catch { return null; }
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Base units for `qty` of `token`. Throws when the unit does not work for the item (never a guess). */
export function wasteQtyBase(qty, token, item) {
  const n = Number(qty);
  if (!Number.isFinite(n)) throw new Error('quantity must be a number');
  if (token === BATCH_TOKEN) {
    const b = batchBase(item);
    if (!b) throw new Error('This item has no batch recipe with a size.');
    return Math.round(n * b * 10000) / 10000;
  }
  return toBase(n, token || item?.baseUnit, item);
}

const livePacks = (item) => (item?.formats || []).filter((f) => f && f.id != null && String(f.name || '').trim() && Number(f.qtyInBase) > 0);

/** 'Bag (5 lb)'; a name that already says its size stays as it is; 'Case (6 x 2 l)' reads 'Case (6 x 2 l), 12 l'. */
function packLabel(name, size) {
  const n = String(name || '').trim();
  if (!size || n.toLowerCase().includes(size.toLowerCase())) return n;
  return /\)$/.test(n) ? `${n}, ${size}` : `${n} (${size})`;
}

/** The unit words stored on the waste row: 'Batch (384 fl oz)', 'Bag (5 lb)', or the unit code as today. */
export function wasteUnitLabel(token, item) {
  if (token === BATCH_TOKEN) {
    const b = batchBase(item);
    return b ? `${BATCH_WORD} (${amountWords(b, item.baseUnit)})` : BATCH_WORD;
  }
  if (isFormatToken(token)) {
    const f = livePacks(item).find((x) => String(x.id) === tokenToFormatId(token));
    return f ? packLabel(f.name, amountWords(f.qtyInBase, item.baseUnit)) : '?';
  }
  return token || item?.baseUnit || '';
}

/**
 * The Unit choices for one item, best first: [{ token, kind, label, oneBase, oneWords }].
 * kind: 'batch' | 'pack' | 'base' | 'unit' | 'bridge'. Only choices that convert are in it.
 */
export function wasteUnitChoices(item, { currency = null } = {}) {
  if (!item || !item.baseUnit) return [];
  const base = String(item.baseUnit);
  const baseKey = normUnit(base);
  const out = [];
  const keys = new Set();
  const push = (token, kind, labelOf) => {
    const key = token === BATCH_TOKEN || isFormatToken(token) ? token : normUnit(token);
    if (!key || keys.has(key)) return;
    let one;
    try { one = wasteQtyBase(1, token, item); } catch { return; }
    if (!Number.isFinite(one) || one <= 0) return;
    keys.add(key);
    out.push({ token, kind, label: labelOf(one), oneBase: one, oneWords: amountWords(one, base) });
  };

  // 1. a whole batch of a made in house item
  if (batchBase(item)) push(BATCH_TOKEN, 'batch', (one) => `${BATCH_WORD} (${amountWords(one, base)})`);
  // 2. its packs: the one people count in first, then the biggest
  const packs = livePacks(item);
  const counted = packs.find((f) => f.isCountDefault) || packs[0] || null;
  const rest = packs.filter((f) => f !== counted).sort((a, b) => Number(b.qtyInBase) - Number(a.qtyInBase));
  for (const f of [counted, ...rest].filter(Boolean)) push(`@${f.id}`, 'pack', (one) => packLabel(f.name, amountWords(one, base)));
  // 3. the base unit, exactly as typed today
  push(base, 'base', () => spokenUnit(base));
  // 4. the units of the same kind people say at this site
  const dim = unitDimension(base);
  if (dim) for (const code of SAME_KIND[wasteRegion(currency, base)][dim] || []) push(code, 'unit', () => spokenUnit(code));
  // 5. the item's unit bridges ('each (110 g)')
  for (const c of item.itemConversions || []) {
    for (const u of [c?.fromUnit, c?.toUnit]) {
      const t = String(u ?? '').trim();
      if (!t || normUnit(t) === baseKey) continue;
      push(t, 'bridge', (one) => `${spokenUnit(t)} (${amountWords(one, base)})`);
    }
  }
  // two choices that read the same (a UK and a US pint) say which is which
  const seen = {};
  for (const c of out) seen[c.label] = (seen[c.label] || 0) + 1;
  for (const c of out) {
    if (seen[c.label] > 1 && c.kind !== 'batch' && c.kind !== 'pack') c.label = ALL_UNITS[normUnit(c.token)]?.label || c.label;
  }
  return out;
}

/** The choice picked first. */
export const bestWasteToken = (choices) => (Array.isArray(choices) && choices[0] ? choices[0].token : null);

/** The choice of a token in a list (null when the list does not hold it). */
export const wasteChoiceOf = (choices, token) => (Array.isArray(choices) ? choices.find((c) => c.token === token) || null : null);

/**
 * The End of day fresh close down lines to book (Back Office and the Manager app):
 * [{ inventoryItemId, name, unit, unitToken, qty, qtyBase }] for every row with a figure above 0 that
 * converts. rows: stock_fresh_closedown_list rows ({ inventory_item_id, name, unit: the base unit });
 * typed: { [itemId]: text }; unitFor(id) -> { item: a unit item, token } (none: the base unit). A figure
 * typed in the base unit books exactly that figure, as before.
 */
export function closeDownWasteLines(rows, typed = {}, unitFor = null) {
  const out = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const id = r?.inventory_item_id;
    if (!id) continue;
    const n = Number(typed?.[id]) || 0;
    if (!(n > 0)) continue;
    const u = unitFor ? unitFor(id) : null;
    const item = u?.item || { baseUnit: r.unit || 'each', formats: [], itemConversions: [], batch: null };
    const token = u?.token || item.baseUnit;
    let qtyBase;
    try { qtyBase = wasteQtyBase(n, token, item); } catch { continue; }
    if (!(qtyBase > 0)) continue;
    out.push({ inventoryItemId: id, name: r.name, unit: r.unit, unitToken: token, qty: n, qtyBase });
  }
  return out;
}

/** A Back Office stock item (lib/stock/data.js fetchInventoryItems) with its batch from batchYieldByItem. */
export function unitItemFromStock(it, batchByItem = {}) {
  if (!it) return null;
  return {
    baseUnit: it.baseUnit || 'each',
    kind: it.kind || null,
    formats: (it.packaging || it.formats || []).filter((p) => p && !p.archivedAt).map((p) => ({ id: p.id, name: p.name, qtyInBase: Number(p.qtyInBase), isCountDefault: p.isCountDefault === true })),
    itemConversions: (it.conversions || it.itemConversions || []).filter((c) => c && !c.archivedAt).map((c) => ({ fromQty: Number(c.fromQty), fromUnit: c.fromUnit, toQty: Number(c.toQty), toUnit: c.toUnit })),
    batch: (batchByItem && batchByItem[it.id]) || null,
  };
}

/**
 * A Manager app item row (stock.items, or a close down row): { base_unit, kind, count_pack, packs,
 * bridges, batch }. A server before waste by batch sends count_pack only: the choices are then that
 * pack and the base unit, as the phone offered before (plus the same kind units, worked out here).
 */
export function unitItemFromPhone(row) {
  if (!row) return null;
  const packs = Array.isArray(row.packs)
    ? row.packs.map((p) => ({ id: p.id, name: p.name, qtyInBase: Number(p.qty ?? p.qty_in_base), isCountDefault: p.is_count_default === true }))
    : row.count_pack && Number(row.count_pack.qty) > 0
      ? [{ id: 'count', name: row.count_pack.name, qtyInBase: Number(row.count_pack.qty), isCountDefault: true }]
      : [];
  return {
    baseUnit: row.base_unit || row.unit || 'each',
    kind: row.kind || null,
    formats: packs,
    itemConversions: (Array.isArray(row.bridges) ? row.bridges : []).map((b) => ({ fromQty: Number(b.from_qty), fromUnit: b.from_unit, toQty: Number(b.to_qty), toUnit: b.to_unit })),
    batch: row.batch && Number(row.batch.yield_qty) > 0 ? { yieldQty: Number(row.batch.yield_qty), yieldUnit: row.batch.yield_unit || null } : null,
  };
}

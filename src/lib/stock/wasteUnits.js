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
//     its base unit, every unit of the same kind the site's unit pickers list (the ones people say
//     there first: lb and oz at a US site, kg and g at a UK one; then the rest, as Wastage offered
//     before), and its unit bridges with every unit of the bridged kind ("each (110 g)", and for a
//     lemon kept in each with 1 each = 100 g: "g (100 g each)", "kg (10 each)", "lb (4.54 each)").
//     Each choice is proved by working out what 1 of it is; a unit that cannot convert is never offered.
//   * The best choice comes first in the list: Batch for an item made in house, the pack people count
//     in for a bought item, else the base unit. The pack people count in is the count default pack,
//     else the purchase default, else the smallest pack (then by name): the same pack on every screen,
//     whatever order a screen read the packs in.
//   * The Unit a screen STARTS on (startToken, through lineToken; Peter's decision, 15 Dec 2026: "A is
//     better they might not know what the batch size is"): an item made in house opens on Batch on every
//     screen (Back Office Wastage, both End of day sheets, the POS Stock item path, the phone waste
//     sheet), so 1 typed wastes one whole tub. A bought item opens where it always did: the base unit,
//     and on the phone waste sheet its count pack (phoneCountToken). Round 4 had every screen open on
//     the base unit; what makes Batch first safe is the main button, which always says what comes off
//     stock ('Log 1 Batch, 384 fl oz': wasteButtonWords, closeDownButtonWords), and the over on hand
//     hold below. A Unit picked, or fixed when a figure was typed, always stays.
//   * The main button of every waste screen says what comes off stock in that screen's own verb: 'Log
//     1 Batch, 384 fl oz' (Wastage, the phone), 'Record 2 x Bag, 10 lb' (the POS), 'Book 1 Batch, 384 fl
//     oz of Tomato sauce' (End of day, one line; more lines name every line not in its base unit, 'Book 2
//     lines: 3 Batches, 360 each of Dough ball; and 1 more line', else '3 lines as waste').
//   * Every unit is said by the name the Unit list shows ('2 pints (UK)' at a US site, never '2 pt'), and
//     Batch says Batches for more than one, on the buttons and in the logged words alike (round 6).
//     A held waste says it too: 'Log anyway: 200 Batches, 76,800 fl oz'. With no figure: as before.
//   * A pack, a batch and a bridge say what 1 of it is, in spoken units with the unit beside the
//     number: "Batch (384 fl oz)", "Bag (5 lb)", "each (110 g)". A weight or volume reached through a
//     bridge that is smaller than the base unit says it the way people do: "g (250 g each)", never
//     "g (0.004 each)". A plain unit (lb, oz, fl oz) is its own size.
//   * 1 Batch takes exactly one batch's yield off stock, 0.5 Batch half of it. Every other unit goes
//     through uom.toBase exactly as before, so a quantity typed in the base unit is stored exactly as
//     it was (qty, unit code and qty_base unchanged).
//   * Too much is held, never booked by mistake: a waste in a unit other than the base unit that takes
//     off more than is there (on hand; at End of day, on hand or what came in today) gives words that
//     the screen shows, and the screen books it only when the person presses again. A quantity in the
//     base unit is never held: it books exactly as it always did.
//   * With none there (on hand 0 or below: sales take a made item's on hand down wherever the batches
//     made are not booked), on hand cannot tell a right figure from a wrong one. Only a figure that
//     reads like one typed in the base unit is held then: more than 2 of a unit bigger than the base
//     unit ('200' with Batch picked). 1 Batch, or 500 g of a kg item, logs at once. The words never
//     blame a Unit that may be right: 'On hand shows none, so check the figure.'
//   * The press that books a held waste must come at least 1.5 seconds after the press that held it
//     (holdStep): a double tap or a double click never books it. A press inside that gap says why
//     nothing happened (holdWaitWords), never a dead button.
//   * The figures beside an End of day box are in the box's Unit. On the base unit they are said in the
//     base unit itself ('2,500 g', never '2.5 kg'), so '1' typed beside them is never read as 1 kg.
//   * A logged message says an amount once: '1 Batch (384 fl oz) of Tomato sauce', never '..., 384 fl oz
//     off stock' as well. The amount off stock is said only when it adds something ('0.5 Batch (384 fl
//     oz), 192 fl oz off stock').
//   * A pack in a logged message or the Wastage log is said with ' x ', the End of day way: '1 x Bag (5 lb)',
//     '1 x 5 lb Bag' (never '1 5 lb Bag', which reads as 15 lb), '2 x Case (6 x 5 LB), 60 lb off stock'
//     (one weight per waste; review fix, round 5).
//
//   BATCH_TOKEN                                 the token of the Batch choice ('#batch')
//   wasteUnitChoices(item, { currency })        [{ token, kind, name, label, oneBase, oneWords }] best first
//   packsInOrder(item)                          its packs, the one people count in first (same on every screen)
//   bestWasteToken(choices)                     the first choice's token (null for none)
//   startToken(choices, baseUnit, usual)        the Unit an item opens on: Batch for made in house, else usual (the
//                                               phone's count pack) when the list holds it, else the base unit
//   lineToken(choices, fixed, baseUnit, usual)  the Unit a line or form is on: the one picked or fixed, kept while
//                                               the list holds it (one that left falls back to the base unit);
//                                               nothing fixed: startToken
//   phoneCountToken(row)                        the phone waste sheet's usual Unit for a bought item: its count pack token
//   wasteAmountWords(qty, token, item, { currency, choices })  what a figure takes off stock: '1 Batch, 384 fl oz',
//                                               '2 x Bag, 10 lb', '5 each', '2 pints (UK), 38.43 fl oz' (the list's names)
//   wasteButtonWords({ verb, qty, token, item, confirming, name, currency, choices })  a main button: 'Log 1 Batch, 384 fl oz'
//   closeDownButtonWords(lines, confirming)     End of day's button: 'Book 1 Batch, 384 fl oz of Tomato sauce', 'Book 3 lines
//                                               as waste', 'Book 2 lines: 3 Batches, 360 each of Dough ball; and 1 more line'
//   unitNameAt(code, region)                    the name a unit goes by at a site: 'pt'; 'pint (UK)' at a US site
//   wasteQtyBase(qty, token, item)              base units for qty of the token; throws when it cannot
//   wasteUnitLabel(token, item)                 the unit words stored on the waste row
//   batchBase(item)                             one batch in base units, or null (bought or no yield)
//   amountWords(qtyBase, baseUnit)              '384 fl oz', '2.27 kg', '5 lb', '24 each', '20 portions'
//   amountInUnit(qtyBase, token, item)          a base amount in the box's unit: '2 batches, 768 fl oz', '2,500 g'
//   spokenUnit(code)                            'fl oz' for floz_us, 'qt' for qt_us; a code as it is
//   unitWord(word, n)                           the word for n of it: 'cups' for 2, 'cup' for 1; 'kg' stays
//   wasteQtyWords(row, baseUnit, { currency }) a waste log quantity: '2 kg', '1 Batch (384 fl oz)', '0.5 kg, 500 g off stock',
//                                               '2 x Bag (5 lb), 10 lb off stock'
//   wasteLoggedWords(row, baseUnit, name, { currency })  the logged message: '2 kg of Flour', '1 Batch (384 fl oz) of Tomato sauce'
//   wasteOverWords({ name, qty, qtyBase, onHand, token, baseUnit })  words when a waste takes off more than is on hand
//   closeDownWasteLines(rows, typed, unitFor)   the End of day lines to book, each turned into base units
//   closeDownOverWords(row, token, qtyBase, qty) words when an End of day line takes off more than is there
//   closeDownHold(rows, lineOf)                 the End of day lines held for a second press, and their key
//   holdStep(armed, key, now)                   a held waste's button: 'arm' | 'wait' (a double tap) | 'go'
//   holdWaitWords(verb)                         what a press in the 'wait' gap says: 'Not logged yet. ...'
//   closeDownHeldWords(count)                   End of day once lines are held: '1 line takes off more ... Check the red lines, ...'
//   armedFor(armed, key)                        the held waste now is the one pressed on once
//   unitItemFromStock(item, batchByItem)        a Back Office stock item (data.js shape) as a unit item
//   unitItemFromPhone(row)                      a Manager app item row (stock.items) as a unit item
//   batchYieldByItem(recipeRows)                which recipe is the item's batch (shared with Deno)
//
// A unit item: { baseUnit, kind, formats: [{ id, name, qtyInBase, isCountDefault, isPurchaseDefault }],
//                itemConversions: [{ fromQty, fromUnit, toQty, toUnit }], batch: { yieldQty, yieldUnit } | null }
// (uom.js reads the same shape, so toBase works on it directly).
//
// PURE: no browser imports, so node --test drives it (wasteUnits.test.js).

import { toBase, isFormatToken, tokenToFormatId } from './uom.js';
import { ALL_UNITS, UNITS, US_UNITS, normUnit, unitDimension } from './units.js';
import { isUsSite, unitPickList } from './stockRegion.js';
export { batchYieldByItem, BATCH_RECIPE_TYPES } from '../../../supabase/functions/_shared/stockBatchYield.js';

export const BATCH_TOKEN = '#batch';
export const BATCH_WORD = 'Batch';

// The units of the same kind people say out loud, per country: offered first, after the base unit.
const SAME_KIND = Object.freeze({
  UK: { COUNT: ['each', 'dozen'], WEIGHT: ['g', 'kg'], VOLUME: ['ml', 'l', 'pt'] },
  US: { COUNT: ['each', 'dozen'], WEIGHT: ['oz', 'lb'], VOLUME: ['floz_us', 'cup_us', 'pt_us', 'qt_us', 'gal_us'] },
});

// Then every other unit of that kind the site's unit pickers list (stockRegion.js unitPickList), in
// their order: what Back Office Wastage offered before waste by batch (mg, oz and lb at a UK site;
// mg, g, kg and the UK pint at a US one). A unit that does not convert for the item is still left out.
const ALL_CODES = new Set(Object.keys(ALL_UNITS));
const siteUnits = (region, dim) => unitPickList(region === 'US' ? 'USD' : 'GBP', ALL_CODES).list.filter((u) => u.dimension === dim).map((u) => u.code);
// The site's own country's unit, when a UK and a US unit share a spoken name ('fl oz', 'pt', 'gal').
const ofRegion = (code, region) => !!(region === 'US' ? US_UNITS : UNITS)[normUnit(code)];

// A stored unit code the way a person says it. A pack name or a plain code comes back as it is.
const SPOKEN = Object.freeze({ floz_us: 'fl oz', floz: 'fl oz', cup_us: 'cup', pt_us: 'pt', qt_us: 'qt', gal_us: 'gal' });
export const spokenUnit = (code) => SPOKEN[normUnit(code)] || String(code ?? '').trim();

/**
 * The name a unit code goes by at a site, the same name the Unit list shows (review fix, round 6, 15 Dec
 * 2026): its short name ('fl oz', 'pt', 'g'), or its full name when it is the other country's unit and
 * this site has its own unit of that short name ('fl oz (UK)', 'pint (UK)', 'gallon (UK)' at a US site;
 * 'fl oz (US)', 'pint (US)' at a UK one). So a button or a logged message never says '2 pt' for a UK pint
 * at a US site, where 2 pt reads as 32 fl oz. A word that is not a unit code comes back as it is.
 * region: 'UK' | 'US' (wasteRegion).
 */
export function unitNameAt(code, region) {
  const k = normUnit(code);
  const short = spokenUnit(code);
  if (!ALL_UNITS[k] || ofRegion(k, region)) return short;
  const clash = Object.keys(ALL_UNITS).some((o) => o !== k && ofRegion(o, region) && spokenUnit(o) === short);
  return clash ? ALL_UNITS[k].label : short;
}

// Words that read the same for one or many: unit codes and short forms, and each and dozen.
const SAME_FOR_MANY = new Set([...Object.keys(ALL_UNITS), ...Object.values(SPOKEN), 'ea', 'pc', 'pcs', 'ct', 'pk', 'doz', 'tsp', 'tbsp', 'tbs', 'gm', 'gms', 'ltr', 'lt']);
SAME_FOR_MANY.delete('cup');

/**
 * The word for n of a unit: '2 cups', '20 portions', '2 batches'; a unit code or short form stays as it
 * is ('2 kg', '3 fl oz', '24 each', '2 dozen'), and so do a pack name and anything that is not one
 * plain word ('Bag (5 lb)').
 */
export function unitWord(word, n) {
  const w = String(word ?? '').trim();
  const v = Number(n);
  if (!w || !Number.isFinite(v) || Math.abs(v) === 1 || !/^[a-z]+$/i.test(w) || w.length < 3 || SAME_FOR_MANY.has(w.toLowerCase())) return w;
  const lw = w.toLowerCase();
  if (lw === 'loaf') return `${w.slice(0, -1)}ves`;
  if (/(ss|x|z|ch|sh)$/.test(lw)) return `${w}es`;
  if (/s$/.test(lw)) return w;
  if (/[^aeiou]y$/.test(lw)) return `${w.slice(0, -1)}ies`;
  return `${w}s`;
}

/** A number and its unit as people say it: '2 cups', '1 cup', '0.5 kg'. */
const withUnit = (n, word) => {
  const shown = numWords(n);
  const w = unitWord(word, shown === '1' || shown === '-1' ? 1 : 2);
  return w ? `${shown} ${w}` : shown;
};

/**
 * A number and a unit name as people say it, the words in brackets kept: '2 pints (UK)', '1 pint (UK)',
 * '2 fl oz (UK)', '2 cups'. A name with no brackets reads as withUnit.
 */
const withName = (n, name) => {
  const m = String(name ?? '').trim().match(/^(.+?) (\(.+\))$/);
  if (!m) return withUnit(n, name);
  const shown = numWords(n);
  return `${shown} ${unitWord(m[1], shown === '1' || shown === '-1' ? 1 : 2)} ${m[2]}`;
};

/** 'Batch' for up to one ('1 Batch', '0.5 Batch'), 'Batches' for more: the button and the logged words alike. */
const batchWord = (n) => (Number(n) > 1 ? unitWord(BATCH_WORD, 2) : BATCH_WORD);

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
  return withUnit(n, spokenUnit(baseUnit));
}

/** A base amount said by the base unit's name in the Unit list: amountWords, unless that name was made
 *  longer to tell it from the site's own unit ('38.43 fl oz (UK)' for a UK fl oz item at a US site). */
const baseAmountWords = (qtyBase, baseUnit, name) => (name && name !== spokenUnit(baseUnit) ? withName(qtyBase, name) : amountWords(qtyBase, baseUnit));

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
 * The packs in the order every screen lists them: the one people count in first (the count default,
 * else the purchase default, else the smallest), then the rest biggest first. Ties go by name, then
 * id, so a screen that read the packs in another order still lists (and picks) the same pack.
 */
export function packsInOrder(item) {
  const bySize = (a, b) => (Number(a.qtyInBase) - Number(b.qtyInBase))
    || String(a.name || '').localeCompare(String(b.name || '')) || String(a.id).localeCompare(String(b.id));
  const small = [...livePacks(item)].sort(bySize);
  const counted = small.find((f) => f.isCountDefault) || small.find((f) => f.isPurchaseDefault) || small[0] || null;
  const rest = small.filter((f) => f !== counted).sort((a, b) => (Number(b.qtyInBase) - Number(a.qtyInBase)) || bySize(a, b));
  return counted ? [counted, ...rest] : rest;
}

/** A unit reached through a bridge: what 1 of it is, said the way people say it. */
function bridgeSize(t, one, base) {
  const dim = unitDimension(t);
  // a weight or volume smaller than the base unit: how much of it makes one ('g (250 g each)'),
  // never a tiny fraction ('g (0.004 each)')
  if ((dim === 'WEIGHT' || dim === 'VOLUME') && one < 1) {
    const per = withUnit(1 / one, spokenUnit(t));
    return normUnit(base) === 'each' ? `${per} each` : `${per} per ${unitWord(spokenUnit(base), 1)}`;
  }
  return amountWords(one, base);
}

/** 'fl oz (UK)' with a size: 'fl oz (UK), 30 g'; a plain name: 'each (110 g)'. */
const sized = (name, size) => (/\)$/.test(name) ? `${name}, ${size}` : `${name} (${size})`);

/**
 * The Unit choices for one item, best first: [{ token, kind, label, oneBase, oneWords }].
 * kind: 'batch' | 'pack' | 'base' | 'unit' | 'bridge'. Only choices that convert are in it.
 */
export function wasteUnitChoices(item, { currency = null } = {}) {
  if (!item || !item.baseUnit) return [];
  const base = String(item.baseUnit);
  const baseKey = normUnit(base);
  const region = wasteRegion(currency, base);
  const out = [];
  const keys = new Set();
  // name: what the unit is called; size(one): what 1 of it is, or '' for a plain unit
  const push = (token, kind, name, size = () => '') => {
    const key = token === BATCH_TOKEN || isFormatToken(token) ? token : normUnit(token);
    if (!key || keys.has(key)) return;
    let one;
    try { one = wasteQtyBase(1, token, item); } catch { return; }
    if (!Number.isFinite(one) || one <= 0) return;
    keys.add(key);
    out.push({ token, kind, name, size: size(one), oneBase: one, oneWords: amountWords(one, base) });
  };

  // 1. a whole batch of a made in house item
  if (batchBase(item)) push(BATCH_TOKEN, 'batch', BATCH_WORD, (one) => amountWords(one, base));
  // 2. its packs: the one people count in first, then the biggest
  for (const f of packsInOrder(item)) push(`@${f.id}`, 'pack', String(f.name || '').trim(), (one) => amountWords(one, base));
  // 3. the base unit, exactly as typed today
  push(base, 'base', spokenUnit(base));
  // 4. every unit of the same kind: the ones said at this site first, then the rest the site lists
  const dim = unitDimension(base);
  if (dim) for (const code of [...SAME_KIND[region][dim], ...siteUnits(region, dim)]) push(code, 'unit', spokenUnit(code));
  // 5. the item's unit bridges, and every unit of the kind a bridge leads to ('each (110 g)', 'kg (10 each)')
  for (const c of item.itemConversions || []) {
    for (const u of [c?.fromUnit, c?.toUnit]) {
      const t = String(u ?? '').trim();
      if (!t || normUnit(t) === baseKey) continue;
      const bdim = unitDimension(t);
      const own = [...SAME_KIND[region][bdim] || [], ...(bdim ? siteUnits(region, bdim) : [])];
      // a unit of another country that reads like one of this site's is left out here ('fl oz (UK)' at a US site)
      const spokenHere = new Set(own.filter((x) => ofRegion(x, region)).map((x) => spokenUnit(x)));
      const others = own.filter((x) => ofRegion(x, region) || !spokenHere.has(spokenUnit(x)));
      for (const code of [t, ...(bdim && bdim !== dim ? others : [])]) push(code, 'bridge', spokenUnit(code), (one) => bridgeSize(code, one, base));
    }
  }
  // two plain units that read the same (a UK and a US pint): the site's own keeps its short name, the
  // other says which it is ('pint (UK)'); with neither the site's own, both say
  const byName = {};
  for (const c of out) if (c.kind !== 'batch' && c.kind !== 'pack') (byName[c.name] ??= []).push(c);
  for (const list of Object.values(byName)) {
    if (list.length < 2) continue;
    const keep = list.filter((c) => ofRegion(c.token, region));
    for (const c of list) if (keep.length !== 1 || c !== keep[0]) c.name = ALL_UNITS[normUnit(c.token)]?.label || c.name;
  }
  // name: what the unit is called in the list, without its size ('fl oz (UK)', 'each', 'Bag'); the
  // button words say the unit by it (wasteAmountWords)
  return out.map(({ size, ...c }) => ({
    ...c,
    label: c.kind === 'pack' ? packLabel(c.name, size) : size ? sized(c.name, size) : c.name,
  }));
}

/**
 * A base amount said in the Unit an End of day box is set to, then in the base unit when that reads
 * differently: '2 batches, 768 fl oz', '2 x Bag, 10 lb', '0.77 kg, 768 g'. What the End of day lines
 * show beside the box ('Made or delivered today', 'On hand').
 * On the base unit (or none) it is said in the base unit itself, never scaled: '2,500 g' beside a box
 * set to g, never '2.5 kg'; '160 oz', never '10 lb'; '4,000 ml', never '4 l' (review fix, round 4,
 * 14 Dec 2026). A cook who reads '2.5 kg' beside a g box and types 1 meaning 1 kg books 1 g.
 */
export function amountInUnit(qtyBase, token, item) {
  const base = item?.baseUnit;
  const n = Number(qtyBase);
  const inBase = Number.isFinite(n) ? withUnit(n, spokenUnit(base)) : '';
  if (!token || normUnit(token) === normUnit(base)) return inBase;
  const baseWords = amountWords(qtyBase, base);
  let one;
  try { one = wasteQtyBase(1, token, item); } catch { return inBase; }
  if (!(one > 0)) return inBase;
  const per = Number(qtyBase) / one;
  let head;
  if (token === BATCH_TOKEN) head = withUnit(per, 'batch');
  else if (isFormatToken(token)) {
    const f = livePacks(item).find((x) => String(x.id) === tokenToFormatId(token));
    head = `${numWords(per)} x ${String(f?.name || '').trim()}`;
  } else head = withUnit(per, spokenUnit(token));
  return head === baseWords ? head : `${head}, ${baseWords}`;
}

/**
 * The waste log's quantity: as typed, then what came off stock only when that adds something.
 * row: { qty, unit (the stored unit words), qtyBase }. '2 kg' (never '2 kg, 2 kg off stock'),
 * '1 Batch (384 fl oz)' (never '1 Batch (384 fl oz), 384 fl oz off stock'), '0.5 kg, 500 g off stock',
 * '0.5 Batch (384 fl oz), 192 fl oz off stock'. No base unit known: as typed.
 */
export function wasteQtyWords(row, baseUnit, { currency = null } = {}) {
  const { typed, off } = wasteQtyParts(row, baseUnit, currency);
  return off ? `${typed}, ${off} off stock` : typed;
}

/**
 * Do these unit words say this size as a whole amount ('Batch (384 fl oz)' says '384 fl oz';
 * 'Case (6 x 2 l), 12 l' says '12 l'; 'Box (11 kg)' does not say '1 kg')?
 */
function saysSize(words, size) {
  const w = String(words ?? '').toLowerCase();
  const s = String(size ?? '').toLowerCase().trim();
  if (!s) return false;
  for (let at = w.indexOf(s); at >= 0; at = w.indexOf(s, at + 1)) {
    const before = at === 0 ? '' : w[at - 1];
    const after = w[at + s.length] ?? '';
    if ((!before || /[\s(,]/.test(before)) && (!after || /[\s),]/.test(after))) return true;
  }
  return false;
}

/**
 * Are these stored unit words a pack's ('Bag (5 lb)', '5 lb Bag', 'Case (6 x 5 LB), 30 lb', a pack name
 * the phone stored before waste by batch)? Not a unit code, not a unit said as it is ('fl oz'), not one
 * plain word ('slice', 'Bag': '2 slices') and not the Batch words ('Batch (384 fl oz)').
 */
function isPackWords(words) {
  const w = String(words ?? '').trim();
  if (!w || w === BATCH_WORD || w.startsWith(`${BATCH_WORD} (`)) return false;
  if (ALL_UNITS[normUnit(w)] || SAME_FOR_MANY.has(w.toLowerCase())) return false;
  return !/^[a-z]+$/i.test(w);
}

// packLabel's size after a name that ends in a bracket: 'Case (6 x 5 LB), 30 lb' is 'Case (6 x 5 LB)' and '30 lb'
const PACK_SIZE_TAIL = /^(.+\)), (-?[\d.,]+ [^(),]+)$/;

/**
 * The amount as typed, and what came off stock only when it adds something (else off is null): not
 * when it reads the same ('2 kg' for 2 kg typed as kg of a g item), and not for 1 Batch or 1 pack, whose
 * words already say the size ('1 Batch (384 fl oz)', '1 x Tub (64 fl oz)'). Review fix, round 4.
 * Review fix, round 5 (15 Dec 2026): a pack is said with ' x ', the End of day way ('2 x Bag, 10 lb'), so
 * a figure never runs into a pack name that starts with its size ('1 x 5 lb Bag', never '1 5 lb Bag',
 * which reads as 15 lb). When what came off stock is said, a pack's own size after its name goes
 * ('2 x Case (6 x 5 LB), 60 lb off stock', never '2 Case (6 x 5 LB), 30 lb, 60 lb off stock'), so one
 * waste never shows two weights. Unit codes and Batch read as before ('0.5 kg, 500 g off stock').
 */
function wasteQtyParts(row, baseUnit, currency = null) {
  const unit = String(row?.unit ?? '').trim();
  const pack = isPackWords(unit);
  const region = wasteRegion(currency, baseUnit);
  const say = (words) => {
    const n = numWords(row?.qty);
    if (pack) return (n ? `${n} x ${words}` : words).trim();
    // review fix, round 6: the Batch words say Batches for more than one, as the button does ('2 Batches
    // (384 fl oz)', never '2 Batch (384 fl oz)'), and a unit code goes by the name the Unit list shows
    // ('2 pints (UK)' at a US site, never '2 pt')
    if (words === BATCH_WORD || words.startsWith(`${BATCH_WORD} (`)) return `${n} ${batchWord(row?.qty)}${words.slice(BATCH_WORD.length)}`.trim();
    return withName(row?.qty, unitNameAt(words, region)).trim();
  };
  const typed = say(unit);
  if (!baseUnit || row?.qtyBase == null || !Number.isFinite(Number(row.qtyBase)) || normUnit(unit) === normUnit(baseUnit)) return { typed, off: null };
  const off = baseAmountWords(row.qtyBase, baseUnit, unitNameAt(baseUnit, region));
  if (off.toLowerCase() === typed.toLowerCase()) return { typed, off: null };
  if (Number(row?.qty) === 1 && saysSize(unit, off)) return { typed, off: null };
  const tail = pack ? unit.match(PACK_SIZE_TAIL) : null;
  return { typed: tail ? say(tail[1]) : typed, off };
}

/**
 * The message once a waste is logged (the POS Stock item path and the Manager app waste sheet), the
 * same rule as the Wastage log: the amount once ('2 kg of Flour', never '2 kg of Flour. 2 kg came off
 * stock.'; '1 Batch (384 fl oz) of Tomato sauce', never '..., 384 fl oz off stock'), else what came
 * off stock too ('0.5 Batch (384 fl oz) of Tomato sauce, 192 fl oz off stock').
 * row: { qty, unit (the stored unit words), qtyBase }.
 */
export function wasteLoggedWords(row, baseUnit, name, { currency = null } = {}) {
  const { typed, off } = wasteQtyParts(row, baseUnit, currency);
  const what = `${typed} of ${name || 'this item'}`;
  return off ? `${what}, ${off} off stock` : what;
}

const isBaseToken = (token, baseUnit) => !token || normUnit(token) === normUnit(baseUnit);

/** With none there, more than this many of a unit bigger than the base unit is held (it reads like a base unit figure). */
export const NONE_THERE_MOST = 2;

/**
 * With none there, is this figure one that reads like it was typed in the base unit? Only more than
 * NONE_THERE_MOST of a unit bigger than the base unit ('200' with Batch picked) is. 1 Batch, 2 Bags or
 * 500 g of a kg item is not. qty: the figure as typed in the picked unit (not known: held, as before).
 */
function readsLikeBaseFigure(qty, qtyBase) {
  const n = Number(qty);
  if (!(n > 0)) return true;
  return n > NONE_THERE_MOST + 1e-9 && Number(qtyBase) / n > 1 + 1e-9;
}

/**
 * Back Office Wastage, the POS Stock item path and the Manager app waste sheet: the words when a
 * waste in a unit other than the base unit takes off more than is on hand ('That is 76,800 fl oz of
 * Tomato sauce, more than the 900 fl oz on hand. Check the Unit.'), else null. The screen then logs
 * only when the person presses again. In the base unit, or with on hand not known: null (as today).
 * On hand 0 or below cannot tell a right figure from a wrong one (sales take a made item below 0
 * wherever the batches made are not booked): only a figure that reads like a base unit one is held
 * then, and the words do not blame the Unit ('That is 1,152 fl oz of Tomato sauce. On hand shows none,
 * so check the figure.'). qty: the figure as typed in the picked unit.
 */
export function wasteOverWords({ name, qty = null, qtyBase, onHand, token, baseUnit }) {
  if (isBaseToken(token, baseUnit) || onHand == null || onHand === '') return null;
  const q = Number(qtyBase);
  const oh = Number(onHand);
  if (!(q > 0) || !Number.isFinite(oh)) return null;
  const most = Math.max(oh, 0);
  if (q <= most + 1e-9) return null;
  const what = `That is ${amountWords(q, baseUnit)} of ${name || 'this item'}`;
  if (most > 0) return `${what}, more than the ${amountWords(most, baseUnit)} on hand. Check the Unit.`;
  return readsLikeBaseFigure(qty, q) ? `${what}. On hand shows none, so check the figure.` : null;
}

/**
 * End of day: the words when a line in a unit other than the base unit takes off more than is there,
 * else null. "There" is the most of on hand and what was made or delivered today (either can be
 * behind). row: a stock_fresh_closedown_list row ({ name, unit: the base unit, on_hand, made_today,
 * delivered_today }). A line in the base unit is never held: it books as it always did. With none
 * there, the same rule as wasteOverWords: only a figure that reads like a base unit one is held, and
 * the words do not blame the Unit. qty: the figure as typed in the line's Unit.
 */
export function closeDownOverWords(row, token, qtyBase, qty = null) {
  const base = row?.unit;
  const q = Number(qtyBase);
  if (isBaseToken(token, base) || !(q > 0)) return null;
  const oh = Number(row?.on_hand) || 0;
  const came = (Number(row?.made_today) || 0) + (Number(row?.delivered_today) || 0);
  const most = Math.max(oh, came, 0);
  if (q <= most + 1e-9) return null;
  if (most <= 0) return readsLikeBaseFigure(qty, q) ? `${amountWords(q, base)} off stock. None is on hand or came in today, so check the figure.` : null;
  return `${amountWords(q, base)} off stock is more than the ${amountWords(most, base)} ${oh >= came ? 'on hand' : 'made or delivered today'}. Check the Unit.`;
}

/**
 * The End of day lines held for a second press: { over: [{ id, name, words }], key }. lineOf(id) ->
 * { token, qtyBase, qty } | null (the line as it would book; qty is the figure typed). key changes
 * whenever a held line changes, so a press that confirmed one set of figures never books another.
 */
export function closeDownHold(rows, lineOf) {
  const over = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const id = r?.inventory_item_id;
    const l = id && lineOf ? lineOf(id) : null;
    if (!l) continue;
    const words = closeDownOverWords(r, l.token, l.qtyBase, l.qty);
    if (words) over.push({ id, name: r.name, words, key: `${id}:${l.token}:${l.qtyBase}` });
  }
  return { over, key: over.map((o) => o.key).join('|') };
}

/** How long after the press that held a waste a press must come to book it (a double tap is quicker). */
export const CONFIRM_GAP_MS = 1500;

/**
 * A held waste's button, on every screen (Wastage, the POS Stock item path, the phone waste sheet and
 * both End of day sheets). armed: { key, at } for the press that held it (null: none); key: the held
 * waste now (null: nothing is held). 'go': book it. 'arm': hold it (save { key, at: now } and say
 * why). 'wait': a press too soon after the one that held it, a double tap or a double click: nothing
 * happens, so a held waste is only booked by a press the person meant.
 */
export function holdStep(armed, key, now = Date.now()) {
  if (!key) return 'go';
  if (!armed || armed.key !== key) return 'arm';
  return now - Number(armed.at || 0) < CONFIRM_GAP_MS ? 'wait' : 'go';
}

/**
 * What a press in the 'wait' gap says (review fix, round 4): nothing is booked, and why, so a quick
 * press never feels like a dead button. verb: 'log' (Wastage, the phone waste sheet), 'record' (the
 * POS Stock item path) or 'book' (both End of day sheets).
 */
export function holdWaitWords(verb = 'log') {
  if (verb === 'book') return 'Not booked yet. Check the red lines, then press Book anyway to book them.';
  if (verb === 'record') return 'Not recorded yet. Check the figure, then press Record anyway to record it.';
  return 'Not logged yet. Check the figure, then press Log anyway to log it.';
}

/**
 * What an End of day sheet says once Book as waste held its lines: Back Office's toast and the phone's
 * line just above Book anyway. It points at the red lines, whose own words say what to check (the Unit
 * when there is stock, the figure when none is there), never at the Unit for every line (review fix,
 * round 5: the phone said 'Check the Unit' under a line that said 'check the figure').
 */
export function closeDownHeldWords(count) {
  const n = Number(count) || 0;
  return `${n === 1 ? '1 line takes' : `${numWords(n)} lines take`} off more than is there. Check the red lines, then press Book anyway.`;
}

/** The held waste now is the one the person pressed on once (the button then says 'Log anyway'). */
export const armedFor = (armed, key) => !!key && !!armed && armed.key === key;

/** The choice picked first. */
export const bestWasteToken = (choices) => (Array.isArray(choices) && choices[0] ? choices[0].token : null);

/** The choice of a token in a list (null when the list does not hold it). */
export const wasteChoiceOf = (choices, token) => (Array.isArray(choices) ? choices.find((c) => c.token === token) || null : null);

/**
 * The Unit an item OPENS on, on every waste screen (Peter's decision, 15 Dec 2026: "A is better they
 * might not know what the batch size is"): Batch for an item made in house (the list holds Batch only
 * when the item has a batch or prep recipe with a size), so 1 typed wastes one whole tub. A bought item
 * opens on its usual Unit, as it always did: usual when the list holds it (the phone waste sheet: its
 * count pack, phoneCountToken), else the base unit (Back Office Wastage, End of day, the POS). With no
 * base unit in the list (none known): the first choice; with no list: null.
 */
export function startToken(choices, baseUnit, usual = null) {
  if (wasteChoiceOf(choices, BATCH_TOKEN)) return BATCH_TOKEN;
  if (usual && wasteChoiceOf(choices, usual)) return usual;
  return wasteChoiceOf(choices, baseUnit) ? baseUnit : bestWasteToken(choices);
}

/**
 * The Unit of an End of day line, the Wastage form, the POS Stock item path and the phone waste sheet.
 * fixed: the Unit the person picked, or the one the line showed when a figure was first typed on it
 * (End of day fixes it then; Wastage fixes it when the item is picked). A fixed Unit stays, so a list
 * that grows later (Wastage reading its items and batch sizes after the sheet opened) never turns 100
 * fl oz into 100 batches. A fixed Unit the list no longer holds falls back to the base unit, never to
 * a bigger one (never to Batch).
 * Nothing fixed: where the item opens (startToken): Batch for an item made in house, else usual (the
 * phone's count pack) or the base unit. Round 4 opened every item on the base unit; Peter chose Batch
 * first on 15 Dec 2026, made safe by the main button saying what comes off stock (wasteButtonWords)
 * and the over on hand hold.
 */
export function lineToken(choices, fixed, baseUnit, usual = null) {
  if (fixed) {
    if (wasteChoiceOf(choices, fixed)) return fixed;
    return wasteChoiceOf(choices, baseUnit) ? baseUnit : bestWasteToken(choices);
  }
  return startToken(choices, baseUnit, usual);
}

/**
 * The phone waste sheet's usual Unit for a bought item (review fix, round 4): the item's count pack, the
 * pack the phone always opened a waste on (count_pack: the count default, else the first pack read), as a
 * token of the item's list; null when it has none, so the sheet opens on the base unit as it always did.
 * An item made in house opens on Batch all the same (startToken). row: a Manager app item row
 * (stock.items). A server before waste by batch sends count_pack only: '@count', the token
 * unitItemFromPhone gives it.
 */
export function phoneCountToken(row) {
  const cp = row?.count_pack;
  if (!cp || !(Number(cp.qty) > 0)) return null;
  if (!Array.isArray(row.packs)) return '@count';
  const name = String(cp.name || '').trim();
  const hit = row.packs.find((p) => p && p.id != null && String(p.name || '').trim() === name && Number(p.qty ?? p.qty_in_base) === Number(cp.qty));
  return hit ? `@${hit.id}` : null;
}

/**
 * What a figure takes off stock, said the way a main button says it (Peter, 15 Dec 2026: "Waste 1
 * Batch, 384 fl oz"): the figure in its Unit, then the amount in the base unit when that adds
 * something. '1 Batch, 384 fl oz', '2 Batches, 768 fl oz', '0.5 Batch, 192 fl oz', '1 x Bag, 5 lb',
 * '2 x Case (6 x 2 l), 24 l', '5 each', '2 kg', '500 g, 0.5 kg', '2 each, 220 g'. A pack whose name
 * already says its size, wasted once, says it once ('1 x 5 lb Bag'). '' when the figure is not above 0
 * or the Unit does not work for the item (the screen then says what it said before).
 * A unit is said by the name the Unit list shows it by (review fix, round 6, 15 Dec 2026): a UK pint
 * picked at a US site says '2 pints (UK), 38.43 fl oz', never '2 pt, 38.43 fl oz' (2 pt reads as 32 fl
 * oz there). choices: the item's Unit list as the screen shows it (wasteUnitChoices); not given, it is
 * worked out from currency the same way.
 */
export function wasteAmountWords(qty, token, item, { currency = null, choices = null } = {}) {
  const n = Number(qty);
  const base = item?.baseUnit;
  if (!base || !(n > 0)) return '';
  const tok = token || base;
  let qtyBase;
  try { qtyBase = wasteQtyBase(n, tok, item); } catch { return ''; }
  if (!Number.isFinite(qtyBase) || !(qtyBase > 0)) return '';
  // the names the Unit list shows: the picked unit's, and the base unit's for the amount off stock
  const list = Array.isArray(choices) ? choices : wasteUnitChoices(item, { currency });
  const region = wasteRegion(currency, base);
  const nameOf = (t) => {
    const c = list.find((x) => (x.kind === 'base' || x.kind === 'unit' || x.kind === 'bridge') && normUnit(x.token) === normUnit(t));
    return c?.name || unitNameAt(t, region);
  };
  const baseName = nameOf(base);
  if (isBaseToken(tok, base)) return withName(n, baseName);
  const off = baseAmountWords(qtyBase, base, baseName);
  // 'Batches' only for more than one: '0.5 Batch', the way the logged words say it
  if (tok === BATCH_TOKEN) return `${numWords(n)} ${batchWord(n)}, ${off}`;
  if (isFormatToken(tok)) {
    const f = livePacks(item).find((x) => String(x.id) === tokenToFormatId(tok));
    if (!f) return '';
    const head = `${numWords(n)} x ${String(f.name || '').trim()}`;
    return n === 1 && saysSize(f.name, off) ? head : `${head}, ${off}`;
  }
  const head = withName(n, nameOf(tok));
  return head.toLowerCase() === off.toLowerCase() ? head : `${head}, ${off}`;
}

const VERB = Object.freeze({ log: 'Log', record: 'Record', book: 'Book' });
const verbWord = (verb) => VERB[String(verb || '').toLowerCase()] || String(verb || 'Log');

/**
 * A waste screen's main button, in that screen's own verb ('log': Wastage and the phone waste sheet;
 * 'record': the POS Stock item path; 'book': End of day): 'Log 1 Batch, 384 fl oz', 'Record 2 x Bag,
 * 10 lb'. A held waste (confirming): 'Log anyway: 200 Batches, 76,800 fl oz', so the press that books it
 * says what it books. name (End of day): '... of Tomato sauce'. With no figure that works: what the
 * button always said ('Log waste', 'Record waste', 'Book as waste'; held: 'Log anyway').
 * currency, choices: as wasteAmountWords (the unit said by the name the Unit list shows).
 */
export function wasteButtonWords({ verb = 'log', qty, token, item, confirming = false, name = null, currency = null, choices = null }) {
  const v = verbWord(verb);
  const what = wasteAmountWords(qty, token, item, { currency, choices });
  if (!what) return confirming ? `${v} anyway` : v === 'Book' ? 'Book as waste' : `${v} waste`;
  const of = name ? ` of ${name}` : '';
  return confirming ? `${v} anyway: ${what}${of}` : `${v} ${what}${of}`;
}

/**
 * End of day's Book button (Back Office and the phone). lines: [{ qty, token, item, name, choices,
 * currency }], the lines that will book (choices, currency: as wasteAmountWords). One line says what
 * comes off stock and of what ('Book 1 Batch, 384 fl oz of Tomato sauce'). None: 'Book as waste'.
 * More lines, all in their base unit: how many ('Book 3 lines as waste'), each saying its own amount
 * beside its box, as before.
 * More lines with any NOT in its base unit (a Batch, a pack, another unit) name each of those, and count
 * the rest (review fix, round 6, 15 Dec 2026): 'Book 3 lines: 3 Batches, 360 each of Dough ball; 30
 * Batches, 11,520 fl oz of Tomato sauce; and 1 more line'. A cook who typed '3' meaning 3 dough balls on
 * a line that opened on Batch sees 360 each on the button they press, even when made today covers it
 * and the line is not held. Held (confirming): 'Book anyway: 3 lines', 'Book anyway, 3 lines: ...'.
 */
export function closeDownButtonWords(lines, confirming = false) {
  const list = Array.isArray(lines) ? lines : [];
  if (list.length === 1) {
    const l = list[0];
    return wasteButtonWords({ verb: 'book', qty: l.qty, token: l.token, item: l.item, confirming, name: l.name || null, currency: l.currency || null, choices: l.choices || null });
  }
  if (!list.length) return confirming ? 'Book anyway' : 'Book as waste';
  const count = `${numWords(list.length)} lines`;
  const named = [];
  let rest = 0;
  for (const l of list) {
    const what = isBaseToken(l?.token, l?.item?.baseUnit) ? '' : wasteAmountWords(l.qty, l.token, l.item, { currency: l.currency || null, choices: l.choices || null });
    if (what) named.push(`${what} of ${l.name || 'this item'}`);
    else rest += 1;
  }
  if (!named.length) return confirming ? `Book anyway: ${count}` : `Book ${count} as waste`;
  const more = rest ? `; and ${rest} more line${rest === 1 ? '' : 's'}` : '';
  return `${confirming ? `Book anyway, ${count}` : `Book ${count}`}: ${named.join('; ')}${more}`;
}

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
    formats: (it.packaging || it.formats || []).filter((p) => p && !p.archivedAt).map((p) => ({ id: p.id, name: p.name, qtyInBase: Number(p.qtyInBase), isCountDefault: p.isCountDefault === true, isPurchaseDefault: p.isPurchaseDefault === true })),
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
    ? row.packs.map((p) => ({ id: p.id, name: p.name, qtyInBase: Number(p.qty ?? p.qty_in_base), isCountDefault: p.is_count_default === true, isPurchaseDefault: p.is_purchase_default === true }))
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

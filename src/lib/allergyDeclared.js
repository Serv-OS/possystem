// src/lib/allergyDeclared.js (5.12.283)
//
// THE ALLERGIES SELECTED ON THE POS, TOLD TO THE KITCHEN.
//
// Peter, 10 Dec 2026: "when allergens are selected they are not printing on production or going to
// the KDS and they need to. It needs to warn the person making the food there is an allergen
// selected."
//
// This is the SMALL version (the September attempt was parked at 23 files). Three rules, no more:
//   1. When an order is sent, the allergens selected on the POS at that moment go on the ticket.
//   2. A table remembers them, so every later round of that table carries the warning too, even
//      if the POS selection was cleared in between (paying another order clears it).
//   3. The kitchen ticket, the item label and the KDS card all say ALLERGY and list them.
// Not here, on purpose: update dockets when an allergy is added after sending, saving to the
// customer's profile, or anything for online, kiosk and delivery orders (their customers type a
// note, which already reaches the kitchen).
//
// PURE: no imports. Tests: src/lib/allergyDeclared.test.js.

const MAX = 14;
const word = (v) => String(v ?? '').replace(/\s+/g, ' ').trim().toUpperCase().slice(0, 28);

/** A clean list: upper case, no blanks, no repeats, at most 14. Anything that is not a list is []. */
export function cleanAllergy(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const v of list) {
    const w = word(typeof v === 'string' ? v : v?.label || v?.id);
    if (w && !out.includes(w)) out.push(w);
    if (out.length >= MAX) break;
  }
  return out;
}

/**
 * The selected allergen ids as the words the kitchen reads.
 *   ids:  the POS selection (store.allergens), e.g. ['gluten', 'milk']
 *   defs: the allergen list [{ id, label }]; an id with no label is shown as it is
 */
export function allergyWords(ids, defs = []) {
  if (!Array.isArray(ids)) return [];
  const byId = new Map((Array.isArray(defs) ? defs : []).map((d) => [String(d?.id), d?.label]));
  return cleanAllergy(ids.map((id) => byId.get(String(id)) || id));
}

/** Everything in either list, in order, once: what a table already carries plus what is selected now. */
export function joinAllergy(a, b) {
  return cleanAllergy([...cleanAllergy(a), ...cleanAllergy(b)]);
}

/** "ALLERGY: GLUTEN, MILK", or '' when there are none. */
export function allergyLine(list) {
  const l = cleanAllergy(list);
  return l.length ? `ALLERGY: ${l.join(', ')}` : '';
}

/** The line cut into pieces no wider than the paper, never mid word where it can be helped. */
export function allergyLines(list, cols = 42) {
  const text = allergyLine(list);
  if (!text) return [];
  const width = Math.max(12, Math.floor(Number(cols)) || 42);
  const out = [];
  let cur = '';
  for (const w of text.split(' ')) {
    if (cur && (cur + ' ' + w).length > width) { out.push(cur); cur = w; }
    else cur = cur ? `${cur} ${w}` : w;
    while (cur.length > width) { out.push(cur.slice(0, width)); cur = cur.slice(width); }
  }
  if (cur) out.push(cur);
  return out;
}

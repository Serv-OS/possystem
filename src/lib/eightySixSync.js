// src/lib/eightySixSync.js
//
// 5.12.196 (Coffee Boy Huddersfield, 2 Dec 2026: "product counts done from the POS, you have to close
// the app and re open for it to take effect"). The eighty_six table sends only the row id on a
// DELETE (default replica identity), so when one POS took an item off the 86 list (un-86, or setting
// a new count, which un-86s it), every other POS got a delete that never named the product and kept
// it greyed out until a restart. Now a delete without the product, or a new count on an item that
// is still greyed out here, reads the 86 list again. Pure helpers, tested (eightySixSync.test.js).

/** Does a stock_levels row mean this POS should read the 86 list again? */
export function stockRowNeeds86Refresh(eightySixIds, row) {
  if (!row || !row.item_id) return false;
  return Number(row.remaining) > 0 && (eightySixIds || []).includes(row.item_id);
}

/**
 * The 86 list after reading it again.
 *   eightySixIds   what this POS holds now
 *   dailyCounts    { itemId: { par, remaining } } this POS holds now
 *   listed         item ids in the eighty_six table for this site
 * Keeps every listed item, and an item sold out by its count (remaining 0 or less) even when the
 * table does not list it yet (never an oversell); drops the rest.
 */
export function merge86(eightySixIds, dailyCounts, listed) {
  const inTable = new Set(listed || []);
  const soldOut = (id) => {
    const c = dailyCounts && dailyCounts[id];
    return !!c && typeof c.remaining === 'number' && c.remaining <= 0;
  };
  const keep = (eightySixIds || []).filter((id) => inTable.has(id) || soldOut(id));
  return [...new Set([...keep, ...inTable])];
}

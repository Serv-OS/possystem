// src/lib/ageIdGate.js
//
// 5.12.197 (Peter, 2 Dec 2026): "pop up on every alcohol sale for the user to scan the driving
// licence; it captures the details and saves them to the report". The venue picks it in Back
// Office, Challenge ID, How often: "Every alcohol sale: scan the ID" (stored as every 1 sale, which
// no venue used before). Then the POS asks for the ID the first time an alcohol product is added to
// an order, before it goes on, and not again on that order. Pure helpers, tested (ageIdGate.test.js).

/** True when the venue checks ID on every alcohol sale by scanning (rather than every N sales). */
export function scanEverySale(cfg) {
  return !!cfg?.enabled && Number(cfg?.triggerEvery) === 1 && (cfg?.alcoholCategoryIds || []).length > 0;
}

/** Is this product alcohol by the venue's flagged categories (its own, extra or its parent's)? */
export function isAlcoholItem(item, cfg, menuItems = []) {
  const flagged = new Set(cfg?.alcoholCategoryIds || []);
  if (!item || !flagged.size) return false;
  const cats = (it) => [it?.cat, ...(Array.isArray(it?.cats) ? it.cats : []), it?.parentCat].filter(Boolean);
  if (cats(item).some((c) => flagged.has(c))) return true;
  const parentId = item.parentId || item.parent_id;
  const parent = parentId ? (menuItems || []).find((m) => m.id === parentId) : null;
  return !!parent && cats(parent).some((c) => flagged.has(c));
}

/**
 * The row for ops.challenge_21_checks from a scan (or a typed check), keeping only what the
 * owner allows: first name, last initial, the last 4 of the ID number, age, expiry and state.
 */
export function checkRow({ opsLocationId, staff, card, verdict, method = 'scanned', idType = 'driving_license', cancelled = false, cancelReason = null }) {
  const last4 = String(card?.licence || '').replace(/[\s-]+/g, '').toUpperCase().slice(-4);
  return {
    location_id: opsLocationId,
    staff_id: staff?.id || null,
    staff_name: staff?.name || null,
    customer_first_name: card?.firstName || null,
    customer_last_name_initial: (card?.lastName || '').slice(0, 1).toUpperCase() || null,
    id_type: idType,
    id_document_number: last4 || null,
    trigger_count: 1,
    cancelled,
    cancel_reason: cancelReason,
    method,
    age_years: verdict?.age ?? null,
    id_expiry: card?.expiry || null,
    id_state: card?.state || null,
    result: verdict?.result || null,
  };
}

/** The columns 20261202c adds: a row without them, for a database that does not have them yet. */
export function withoutNewColumns(row) {
  const { method: _m, age_years: _a, id_expiry: _e, id_state: _s, result: _r, ...old } = row;
  return old;
}

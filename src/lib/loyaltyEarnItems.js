// loyaltyEarnItems.js: the lines and channel a loyalty earn or refund is worked out from (v5.11.81).
//
// Moved out of store.attributeOrderToCustomer unchanged (the item mapping), so the part refund
// (store.refundCheck -> loyalty-refund) counts the stamps of the refunded lines with exactly the
// lines the earn counted. Two rules added:
//   - ONE earn channel label per surface (earnChannelFor). The till labelled an earn with the
//     order type ('dine-in', 'takeaway', 'delivery', 'drive-thru'), the kiosk 'kiosk', QR 'qr',
//     online 'online', and the till's own redeem 'pos'. Now every till surface (counter, table,
//     bar tab, handheld, a reader close) earns as 'pos', and each customer surface as itself.
//   - the part refund body (partRefundLoyaltyBody): the share of the goods the refund returned and
//     the lines it returned, under the refund's own id.
// PURE: one pure import (the delivery app rule), runs under node --test.

import { DELIVERY_APP_SOURCES } from '../../supabase/functions/_shared/deliveryApp.js';

// A delivery app order (HubRise history or the neutral 'delivery_app') earns as its own source.
const CUSTOMER_SURFACES = new Set(['kiosk', 'online', 'qr', 'catering', ...DELIVERY_APP_SOURCES]);

/** The label an earn carries: the customer surface the order came from, else 'pos' (every till surface). */
export function earnChannelFor(orderRecord) {
  const ch = String(orderRecord?.channel || '').toLowerCase();
  if (CUSTOMER_SURFACES.has(ch)) return ch;
  const src = String(orderRecord?.source || '').toLowerCase();
  if (CUSTOMER_SURFACES.has(src)) return src;
  return 'pos';
}

/**
 * The lines loyalty-earn counts stamps and points from (store.attributeOrderToCustomer's mapping,
 * verbatim): a size takes its product's category (v5.5.259), a line with no category takes its menu
 * row's (or its product's), and comps, staff discounts and gift cards are flagged.
 */
export function loyaltyEarnItems(items, menuItems = []) {
  const menuById = new Map((Array.isArray(menuItems) ? menuItems : []).map((m) => [m.id, m]));
  return (Array.isArray(items) ? items : []).map((i) => {
    let cat = i.cat || i.category || null;
    if (i.parentId) {
      const parent = menuById.get(i.parentId);
      const parentCat = parent?.cat || parent?.cats?.[0] || null;
      if (parentCat) cat = parentCat;
    }
    if (!cat) {
      const mi = menuById.get(i.itemId || i.id);
      if (mi?.parentId) {
        const parent = menuById.get(mi.parentId);
        cat = parent?.cat || parent?.cats?.[0] || null;
      } else {
        cat = mi?.cat || mi?.cats?.[0] || null;
      }
    }
    return {
      name: i.name, qty: i.qty || 1, price: i.price || 0,
      cat,
      id: i.itemId || i.id || null,
      isComp: !!i.isComp,
      staffDiscount: !!i.isStaffDiscount,
      // 29 Oct 2026 (v5.11.118): a gift card sold at the till (kind gift_card_sale) earns nothing;
      // loyalty-earn already leaves isGiftCard lines out of points and stamps.
      isGiftCard: !!i.isGiftCard || i.kind === 'gift_card_sale',
      // 5.12.123 Combos (lib/combo.js): a product picked inside a Combo earns no stamp of its own.
      // The Combo's own line is what was sold, and it stamps as any product does. The key is only
      // there on a pick, so every other line is exactly what it was. The server sets the same flag
      // from the check itself (supabase/functions/_shared/earnFromCheck.ts).
      ...(i.comboId && i.comboRole === 'pick' ? { noStamp: true } : {}),
    };
  });
}

/**
 * v5.11.81 (confirmed minor: "HubRise orders create CRM customers but never earn"): a delivery
 * partner order earns for the phone on it only when that phone is the customer's own. Uber Eats and
 * Deliveroo hand over a proxy line with a per order access code (phoneAccessCode): one number shared
 * by many strangers, so earning on it would pool their stamps and points. Live, 1 HubRise sale in
 * 570 carried a phone. Returns the customer to earn for, or null.
 */
export function channelEarnCustomer(customer) {
  const c = customer && typeof customer === 'object' ? customer : {};
  const phone = String(c.phone || '').trim();
  if (phone.replace(/\D/g, '').length < 7) return null;
  if (c.phoneAccessCode || c.phone_access_code || c.access_code) return null;
  return { name: c.name || [c.firstName, c.lastName].filter(Boolean).join(' ') || null, phone, email: c.email || null };
}

/**
 * What a PART refund asks loyalty-refund to take back (_shared/loyaltyPartRefund.js): the refund's
 * id, the share of the check's goods money it returned (bd.itemsAmount over the goods the check
 * charged, 0..1) and the lines it returned at the quantity refunded.
 * @param {object} bd            refundMath.refundBreakdown for this refund
 * @param {number} chargedGoods  the goods money the check charged (refundMath: plan sum, else itemsBasis)
 */
export function partRefundLoyaltyBody({ refundId, bd, chargedGoods, refundItems = [], menuItems = [], checkItems = null } = {}) {
  const goods = Number(chargedGoods);
  const back = Number(bd?.itemsAmount);
  const share = goods > 0 && Number.isFinite(back) ? Math.max(0, Math.min(1, back / goods)) : 0;
  // 5.12.123: the refund screens do not all send the whole line (the phone POS sends uid, name,
  // price and quantities only), so what a line IS comes from the check itself, by uid: its
  // product, its category, and whether it is a pick inside a Combo (a pick earned no stamp, so a
  // refund takes none back). What the screen sent still wins (the quantity refunded).
  const own = new Map((Array.isArray(checkItems) ? checkItems : []).filter((i) => i && i.uid != null).map((i) => [i.uid, i]));
  const lines = (Array.isArray(refundItems) ? refundItems : [])
    .filter((i) => i && Number(i.refundQty) > 0)
    .map((i) => ({ ...(own.get(i.uid) || {}), ...i, qty: Number(i.refundQty) }));
  return { part: true, refund_id: String(refundId || ''), share: Math.round(share * 1e6) / 1e6, items: loyaltyEarnItems(lines, menuItems) };
}

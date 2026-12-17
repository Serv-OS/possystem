// demoHistory.js: THE ONE DEMO RULE for every report (5.11.99, Reports align, 22 Oct 2026).
//
// Peter, 22 Oct 2026: "build it, leave demo days out, that's fine". The demo files of 15 Oct 2026
// (~/.claude/servos-release/demo) filled the test company's two venues (Provo and Location 2) with
// made up sales and stock history for a product video. Until now only Stock and GP left that history
// out; Daily trading, the Business summary, the Owner and Manager apps, the Wastage log, All sites
// overview, Daily trend, menu engineering and Xero added it in. Every one of them now leaves it out
// by this file, and the database by the same rule in SQL (20261029a: public._sales_is_demo for a
// check id, public.stock_rp__is_demo for a stock movement key), so a figure is the same everywhere.
//
// What is demo:
//   a check      closed_checks.id starting 'demo-' (the demo files wrote 'demo-s-...'). Real checks
//                are 'chk-...', 'QR-...', a uuid and so on: never 'demo-'.
//   a movement   stock_movements.idempotency_key starting 'demo-v1:', 'demo71:' or 'seed:' (the same
//                three the 4a reports leave out, stock_rp__is_demo).
//   a waste row  a waste_events row whose stock movements are all demo keyed (its value comes from the
//                ledger, so a waste row with no movement adds nothing anyway).
// Nothing else is demo: a real venue has no such id or key, so every one of its figures is byte for
// byte what it was.
//
// Each report that left something out says so in the same small grey words: DEMO_NOTE.
//
// PURE: no imports; runs under node --test, in Deno and in the browser. demoDeliveryAppSales (below)
// makes the few delivery app sales demo mode shows.

/** The words every report shows when it left demo history out. */
export const DEMO_NOTE = 'Demo history left out';

/** True for a check id the demo files wrote ('demo-...'). The SQL twin is public._sales_is_demo(text). */
export function isDemoCheckId(id) {
  return typeof id === 'string' && id.startsWith('demo-');
}

/** True for a closed check (a closed_checks row or the Back Office's camelCase check) the demo files wrote. */
export function isDemoCheck(row) {
  return !!row && isDemoCheckId(row.id);
}

/** True for a stock movement key the demo files wrote. The SQL twin is public.stock_rp__is_demo(text). */
export function isDemoStockKey(key) {
  return typeof key === 'string' && (key.startsWith('demo-v1:') || key.startsWith('demo71:') || key.startsWith('seed:'));
}

/**
 * The checks with the demo ones left out: { rows, left } where left is how many were left out.
 * The same array comes back when there was nothing to leave out, so a screen that memoises on it
 * does no extra work at a real venue.
 */
export function leaveOutDemo(rows) {
  const list = Array.isArray(rows) ? rows : [];
  let left = 0;
  for (const r of list) if (isDemoCheck(r)) left += 1;
  if (!left) return { rows: list, left: 0 };
  return { rows: list.filter((r) => !isDemoCheck(r)), left };
}

/**
 * A page callback with the demo checks left out, for reads that add rows up as they arrive
 * (pagedEach). `mark` is called once per page that held a demo check, so the caller can say so.
 */
export function withoutDemoRows(onRows, mark = null) {
  return (rows) => {
    const r = leaveOutDemo(rows);
    if (r.left && mark) mark(r.left);
    return onRows(r.rows);
  };
}

// ── Made up delivery app sales for demo mode (UrbanPiper round 2, 17 Dec 2026) ─────────────────────
// Demo mode (no database) shows a few delivery app sales, so the reports (Order sources, Business
// summary, Daily trend) show the delivery apps as a real venue on UrbanPiper sees them. Each is a
// closed check in the shape the POS books (store bookChannelSale): source 'delivery_app', the
// sale's id chk-up-<ref>, and the customer fields an UrbanPiper order carries (provider, channel,
// channelCode, collectionCode, serviceType, deliveryType, paid, payments, upState). Names and codes
// are made up. A UK venue sees Deliveroo, Uber Eats and Just Eat; a US venue DoorDash and Grubhub.
// These ids do not start 'demo-': demo mode is meant to show them (isDemoCheckId leaves out only
// the demo files' history in a real database).

const DEMO_APP_SALES = Object.freeze({
  UK: Object.freeze([
    { n: 1, code: 'deliveroo', channel: 'Deliveroo', service: 'delivery', mins: 35, collection: '4417',
      items: [['Flat White', 3.3, 2], ['Bacon roll', 4.5, 1]] },
    { n: 2, code: 'ubereats', channel: 'Uber Eats', service: 'delivery', mins: 95, collection: '8C21F',
      items: [['Margherita pizza', 11, 1], ['Garlic bread', 4.5, 1]] },
    { n: 3, code: 'justeat', channel: 'Just Eat', service: 'collection', mins: 180, collection: 'JE5520',
      items: [['Chicken burger', 9.5, 1], ['Fries', 3.5, 1], ['Cola', 2.5, 1]] },
  ]),
  US: Object.freeze([
    { n: 1, code: 'doordash', channel: 'DoorDash', service: 'collection', mins: 40, collection: 'D7Q2',
      items: [['Cheeseburger', 12, 1], ['Fries', 4.5, 1]] },
    { n: 2, code: 'grubhub', channel: 'Grubhub', service: 'delivery', mins: 125, collection: 'GH8841',
      items: [['Pepperoni pizza', 16, 1], ['Soda', 3, 2]] },
  ]),
});

/** The made up US sales tax on top of the prices (US prices are before tax). UK prices include 20% VAT. */
export const DEMO_US_TAX_RATE = 0.08;

const money = (n) => Math.round((Number(n) || 0) * 100) / 100;

/**
 * A few made up delivery app sales for demo mode, as closed checks (the store's camelCase shape).
 *   country     'US' for a US venue, anything else reads as the UK
 *   now         ms; the sales are earlier today, minutes before it
 *   locationId  stamped on each check (demo mode's one venue), or null
 */
export function demoDeliveryAppSales({ country = 'UK', now = Date.now(), locationId = null } = {}) {
  const us = String(country || '').toUpperCase() === 'US';
  return DEMO_APP_SALES[us ? 'US' : 'UK'].map((s) => {
    const ref = `UP-DEMO-${s.n}`;
    const items = s.items.map(([name, price, qty], i) => ({ uid: `${ref}-${i + 1}`, itemId: null, name, price, qty, mods: [], notes: '', allergens: [] }));
    const subtotal = money(items.reduce((t, it) => t + it.price * it.qty, 0));
    const taxAmount = us ? money(subtotal * DEMO_US_TAX_RATE) : money(subtotal - subtotal / 1.2);
    const total = us ? money(subtotal + taxAmount) : subtotal;
    return {
      id: `chk-up-${ref}`, ref, locationId, source: 'delivery_app',
      server: s.channel, covers: 1, orderType: s.service === 'collection' ? 'collection' : 'delivery',
      tableId: null, tableLabel: `${s.channel} ${s.collection}`,
      customer: {
        provider: 'urbanpiper', name: `${s.channel} customer`, channel: s.channel, channelCode: s.code,
        collectionCode: s.collection, serviceType: s.service, deliveryType: s.service === 'collection' ? 'pickup' : 'platform',
        paid: true, payments: [{ name: `Paid online (${s.channel})`, ref: 'prepaid', amount: total }], paidAmount: total, due: 0,
        ...(us ? { addedTax: taxAmount } : {}), upState: 'Completed', source_label: s.channel,
      },
      items, discounts: [], subtotal, service: 0, tip: 0, taxAmount, total, method: 'card',
      closedAt: now - s.mins * 60000, status: 'paid', refunds: [],
    };
  });
}

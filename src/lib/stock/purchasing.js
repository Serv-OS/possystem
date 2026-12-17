/**
 * stock/purchasing.js — purchase orders, receiving, and supplier invoices.
 *
 * Receiving a PO or posting an invoice writes PURCHASE_RECEIPT movements to the
 * ledger and updates each item's moving-average cost with a new effective-dated
 * item_cost_history row. House pattern: loc-demo guard, camelCase ↔ snake_case,
 * idempotent receipts.
 *
 * v5.11.79 (multi site stock plan, Phase 0, 11.5 item 3 and 4.9): a receive and an invoice are each
 * ONE database call (stock_receive, stock_post_invoice, 20261019b). The database locks the items in
 * id order, works the moving average out from the LOCKED on hand (a sale or a second device receiving
 * the same item can no longer give a wrong average), and writes the movement, the cost history (with
 * the supplier pack and the price paid per pack) and the cost together. Stock below zero or an
 * unknown cost takes the delivery price, never an average. A duplicate invoice number from the same
 * supplier is refused, and an invoice for an order already received is kept as paperwork.
 *
 * v5.11.84 (multi site stock Drop 0): the old browser receive and invoice paths are gone. They never
 * ran once 20261019b was in, and each wrote cost with no REVALUE. A database with neither call is
 * told it needs the update and nothing is written. An archived unit bridge or supplier price is not
 * used for a new receive or invoice, and the invoice scan sends the signed in session.
 */

import { supabase, isMock, getLocationId, getActiveLocationSync } from '../supabase';
import { getLocationConfig } from '../locationTime';
import { convert } from './conversion.js';
import { fetchTaxRateMap } from './data.js';
import { fetchReceivingArea } from './areas.js';
import { purchaseNet } from '../tax.js';
import { cleanFnError, poTotals, unreceivableLines, receiveRefusalText, poReceiptLines, packLabel, receiveNotUpdatedWords, receiptKey, bookedPacksByLine, lineReceipt, partlyBooked, needsBookedPrice, bookedPricesByLine, partBookedOrderIds } from './purchasingRules.js';
import { isMissingFunctionError, invoiceOutcome } from './phase0Rules.js';
import { readAllPagesResult } from '../pagedRead.js';
import { NEEDS_UPDATE } from './saveRules.js';
import { receiptProblem, balancePacks, askedByLine, canReceiveStatus, orderClosedWords } from './receiveRules.js';
import { liveOrAll } from './companyData.js';

const nowIso = () => new Date().toISOString();
async function ensureLoc(locationId) {
  if (!locationId || locationId === 'loc-demo') locationId = getActiveLocationSync();
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo') return null;
  return locationId;
}

/** Map of item id → { baseUnit, conversions, onHand, currentCost, costMethod } for a set of ids. */
async function itemMap(locationId, ids) {
  const uniq = [...new Set(ids.filter(Boolean))];
  if (!uniq.length) return {};
  const [{ data: items }, { data: convs }] = await Promise.all([
    supabase.from('inventory_items').select('id, name, base_unit, on_hand, current_cost, cost_method').eq('location_id', locationId).in('id', uniq),
    // v5.11.84 (Drop 0): an archived unit bridge is not used for a new receive or invoice
    liveOrAll((live) => {
      const q = supabase.from('inventory_item_conversions').select('*').eq('location_id', locationId).in('inventory_item_id', uniq);
      return live ? q.is('archived_at', null) : q;
    }),
  ]);
  const convByItem = {};
  (convs || []).forEach((c) => { (convByItem[c.inventory_item_id] ??= []).push({ fromQty: Number(c.from_qty), fromUnit: c.from_unit, toQty: Number(c.to_qty), toUnit: c.to_unit }); });
  const m = {};
  (items || []).forEach((it) => {
    m[it.id] = {
      name: it.name, baseUnit: it.base_unit, conversions: convByItem[it.id] || [],
      onHand: Number(it.on_hand) || 0, currentCost: it.current_cost == null ? 0 : Number(it.current_cost),
      costMethod: it.cost_method || 'MOVING_AVG',
    };
  });
  return m;
}

/**
 * Where a delivery lands (16 Oct 2026, stock areas): the caller's choice (the "Lands in" dropdown
 * on the receive panel and the invoice post), else the venue's receiving area, else null and the
 * database puts it in each item's own area. Null before the migration, so nothing changes.
 */
async function landingArea(locationId, chosen) {
  if (chosen) return chosen;
  const { data } = await fetchReceivingArea(locationId);
  return data || null;
}

// ── Purchase orders ───────────────────────────────────────────────────────────
const poFromRow = (r) => ({
  id: r.id, locationId: r.location_id, supplierId: r.supplier_id, reference: r.reference, status: r.status,
  expectedDate: r.expected_date, orderedAt: r.ordered_at, receivedAt: r.received_at,
  subtotal: r.subtotal == null ? null : Number(r.subtotal), tax: r.tax == null ? null : Number(r.tax),
  notes: r.notes, createdAt: r.created_at,
});
const poLineFromRow = (r) => ({
  id: r.id, poId: r.po_id, inventoryItemId: r.inventory_item_id, supplierProductId: r.supplier_product_id,
  description: r.description, qtyPacks: Number(r.qty_packs), packQty: Number(r.pack_qty), innerQty: Number(r.inner_qty),
  innerUnit: r.inner_unit, unitPrice: Number(r.unit_price), qtyReceived: Number(r.qty_received), sortOrder: r.sort_order,
  purchaseTaxRateId: r.purchase_tax_rate_id || null, lineTax: r.line_tax == null ? null : Number(r.line_tax),
});

export const fetchPurchaseOrders = async (locationId = null, limit = 100) => {
  if (isMock || !supabase) return { data: [], error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: [], error: null };
  const { data: pos, error } = await supabase.from('purchase_orders').select('*').eq('location_id', locationId).order('created_at', { ascending: false }).limit(limit);
  if (error) return { data: [], error };
  // v5.11.79 (stock plan 11.5 item 8): the lines of THESE orders only, in pages of 1,000. It read
  // every line the venue ever had in one request, so past 1,000 lines (about 3 weeks at 2 orders a
  // day of 25 lines) older orders showed with lines missing.
  const ids = (pos || []).map((r) => r.id);
  const linesRes = ids.length ? await readAllPagesResult('order lines', (first) => supabase.from('po_lines')
    .select('*', first ? { count: 'exact' } : undefined).eq('location_id', locationId).in('po_id', ids).order('po_id').order('sort_order').order('id'))
    : { data: [], error: null };
  if (linesRes.error) return { data: [], error: linesRes.error };
  const lines = linesRes.data;
  const linesByPo = {};
  (lines || []).forEach((l) => { (linesByPo[l.po_id] ??= []).push(poLineFromRow(l)); });
  return { data: (pos || []).map((r) => ({ ...poFromRow(r), lines: linesByPo[r.id] || [] })), error: null };
};

/** One order with its lines, whatever its age (the list above reads the newest 100). { data: order | null, error }. */
export const fetchPurchaseOrder = async (poId, locationId = null) => {
  if (isMock || !supabase || !poId) return { data: null, error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: null, error: null };
  const { data: row, error } = await supabase.from('purchase_orders').select('*').eq('location_id', locationId).eq('id', poId).maybeSingle();
  if (error || !row) return { data: null, error: error || null };
  const { data: lines, error: lineErr } = await supabase.from('po_lines').select('*').eq('location_id', locationId).eq('po_id', poId).order('sort_order').order('id').limit(1000);
  if (lineErr) return { data: null, error: lineErr };
  return { data: { ...poFromRow(row), lines: (lines || []).map(poLineFromRow) }, error: null };
};

/**
 * The comments on a site's own supplier row ({ read: true, notes }), which stock_supplier_detail leaves out.
 * 5.12.318: with one site they are the supplier's comments (the older one site form wrote them there).
 */
export const fetchSupplierNotes = async (siteSupplierId, locationId) => {
  if (isMock || !supabase || !siteSupplierId || !locationId) return { read: false, notes: null };
  try {
    const { data, error } = await supabase.from('suppliers').select('notes').eq('location_id', locationId).eq('id', siteSupplierId).maybeSingle();
    return error || !data ? { read: false, notes: null } : { read: true, notes: data.notes ?? null };
  } catch { return { read: false, notes: null }; }
};

/** How many lines each of these orders has: { orderId: n }. {} when it cannot be read (the list just leaves it out). */
export const fetchOrderLineCounts = async (poIds) => {
  const ids = [...new Set((poIds || []).filter(Boolean))].slice(0, 300);
  if (isMock || !supabase || !ids.length) return {};
  const { data, error } = await supabase.from('purchase_orders').select('id, po_lines(count)').in('id', ids);
  if (error) return {};
  return Object.fromEntries((data || []).filter((r) => r.po_lines?.[0]?.count != null).map((r) => [r.id, Number(r.po_lines[0].count)]));
};

/** Create or update a PO header + replace its lines. Returns { data: po, error }. */
export const savePurchaseOrder = async (po, lines, locationId = null) => {
  if (isMock || !supabase) return { data: null, error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: null, error: new Error('No locationId') };
  // unit_price is NET (ex-VAT). VAT is metadata for the payable/return: per-line
  // line_tax = net line × rate; header tax = Σ line_tax; total payable = subtotal + tax.
  const ratesById = await fetchTaxRateMap(locationId);
  const keepLines = (lines || []).filter(l => l.inventoryItemId || l.description);
  // v5.11.64: the maths lives in purchasingRules.poTotals so the Manager app's server (which
  // writes the same two columns) and this file can never drift apart.
  const { lineTaxes, subtotal, tax } = poTotals(keepLines, ratesById);
  const row = {
    ...(po.id ? { id: po.id } : {}),
    location_id: locationId, supplier_id: po.supplierId || null, reference: po.reference || null,
    status: po.status || 'DRAFT', expected_date: po.expectedDate || null, notes: po.notes || null,
    subtotal, tax, updated_at: nowIso(),
  };
  // 5.12.318: an order already saved is changed only while it is still a draft. Somebody else may have approved it, or
  // its order by time may have sent it, since it was opened: a save must never turn it back into a draft.
  const { data, error } = po.id
    ? await supabase.from('purchase_orders').update(row).eq('location_id', locationId).eq('id', po.id).eq('status', 'DRAFT').select().maybeSingle()
    : await supabase.from('purchase_orders').insert(row).select().maybeSingle();
  if (!error && !data && po.id) return { data: null, error: new Error('This order has already gone since you opened it, so it was not changed. Go back to Orders to see it.') };
  if (error || !data) return { data: null, error: error || new Error('PO save failed') };
  await supabase.from('po_lines').delete().eq('location_id', locationId).eq('po_id', data.id);
  const lrows = keepLines.map((l, i) => ({
    location_id: locationId, po_id: data.id, inventory_item_id: l.inventoryItemId || null,
    supplier_product_id: l.supplierProductId || null, description: l.description || null,
    qty_packs: Number(l.qtyPacks) || 0, pack_qty: Number(l.packQty) || 1, inner_qty: Number(l.innerQty) || 1,
    inner_unit: l.innerUnit || 'each', unit_price: Number(l.unitPrice) || 0, qty_received: Number(l.qtyReceived) || 0,
    purchase_tax_rate_id: l.purchaseTaxRateId || null, line_tax: lineTaxes[i], sort_order: i,
  }));
  // v5.11.79: a line save that fails (a lock wait, a timeout) is said, never a header with no lines
  if (lrows.length) {
    const { error: lineErr } = await supabase.from('po_lines').insert(lrows);
    if (lineErr) return { data: null, error: new Error(`The order was saved but its lines were not: ${lineErr.message || lineErr}. Save again.`) };
  }
  return { data: poFromRow(data), error: null };
};

/**
 * Plain text for a failed edge function call. The Supabase client reports every non-2xx
 * answer as "Edge Function returned a non-2xx status code" and hides the body in
 * error.context; this reads the body and hands back one sentence a venue can act on.
 */
export const fnErrorText = async (res, error, fallback = 'send failed') => {
  let raw = res?.error || null;
  if (!raw && error?.context) {
    try { raw = (await error.context.json())?.error || null; } catch { raw = null; }
  }
  if (!raw) raw = error?.message || null;
  return cleanFnError(raw, fallback);
};

/**
 * Change when an order is due, on its own. v5.11.64: an order the pad has already sent
 * had every field locked, including the one date the venue needs to correct. This is a
 * one column update: it NEVER goes through savePurchaseOrder, which deletes and reinserts
 * po_lines and would orphan the receive idempotency keys.
 */
export const setPOExpectedDate = async (poId, ymd, locationId = null) => {
  if (isMock || !supabase) return { error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { error: new Error('No locationId') };
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(String(ymd || '')) ? ymd : null;
  return supabase.from('purchase_orders').update({ expected_date: clean, updated_at: nowIso() })
    .eq('location_id', locationId).eq('id', poId);
};

export const setPOStatus = async (poId, status, locationId = null) => {
  if (isMock || !supabase) return { error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { error: new Error('No locationId') };
  const patch = { status, updated_at: nowIso() };
  if (status === 'SENT') patch.ordered_at = nowIso();
  return supabase.from('purchase_orders').update(patch).eq('location_id', locationId).eq('id', poId);
};

/**
 * Receive a PO into stock.
 *
 * receipts = null  → receive IN FULL, exactly the pre-v5.5.921 behaviour. The ops
 *                    goods-in flow (src/lib/ops/data.js) calls with no receipts and
 *                    must keep working unchanged.
 * receipts = [{ lineId, qtyPacks, unitPrice }]
 *                  → LINE-BY-LINE ACCEPT. qtyPacks is what actually arrived (0 = the
 *                    line was shorted entirely); unitPrice is the price on the delivery
 *                    note, which overrides the ordered price — this is where price
 *                    variance is captured, and where a manager-raised £0 PO finally
 *                    gets a real cost. Shorted lines spawn a BALANCE PO (status SENT)
 *                    for the remainder rather than leaving this one PARTIAL — the
 *                    Order Pad's on-order maths then stays correct with no extra state.
 *
 * INVARIANTS this function must never break:
 * - po_lines are UPDATED IN PLACE. savePurchaseOrder deletes+reinserts lines, which
 *   changes their ids — routing a receive through it would orphan the `po:<po>:<line>`
 *   idempotency keys and qty_received. Never call it from here.
 * - One receipt per line under the EXISTING key `po:<poId>:<lineId>`. A line receives
 *   once; retries dedupe server-side. Collect final qty+price BEFORE calling.
 * - The stock and cost of every line go in ONE database call (stock_receive) before any order
 *   line changes; a line left at £0 moves stock at the item's known cost and does NOT re-cost it
 *   (the database's rule since v5.11.79).
 */
/**
 * Can this order be received at all? The same line check receivePurchaseOrder runs, with no
 * write. v5.11.65: the Ops tablet's Accept to stock inserted its goods in record first and only
 * then learned the receive refused, leaving a 'pending' delivery with a temperature logged that was
 * never accepted or rejected, and another on every retry. Callers that write before receiving ask
 * here first.
 */
export const checkReceivable = async (poId, locationId = null) => {
  if (isMock || !supabase) return { error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { error: new Error('No locationId') };
  // 15 Dec 2026 (review): an order received already (a stale list) is refused before a goods in record is made
  const [{ data: lines }, { data: head }] = await Promise.all([
    supabase.from('po_lines').select('*').eq('location_id', locationId).eq('po_id', poId),
    supabase.from('purchase_orders').select('status').eq('location_id', locationId).eq('id', poId).maybeSingle(),
  ]);
  if (head && !canReceiveStatus(head.status)) return { error: new Error(orderClosedWords(head.status)) };
  if (!lines?.length) return { error: new Error('No lines') };
  const map = await itemMap(locationId, lines.map(l => l.inventory_item_id));
  const { bad } = unreceivableLines(lines, map);
  return { error: bad.length ? new Error(receiveRefusalText(bad)) : null };
};

// ── v5.11.96 (multi site stock Drop 3, contract 3.2 and 1.7): a central kitchen order ────────────
// arrives as a transfer and is received ONLY in Transfers, never also as a delivery. The database
// refuses it too (stock_receive, stock_post_invoice); this says so before anything is tried.

/** The words for a kitchen order received as a delivery (contract 1.7). */
export const KITCHEN_RECEIVE_WORDS = 'This order arrives as a transfer from the central kitchen. Receive it in Transfers.';

/**
 * Is this site supplier row the central kitchen (its company supplier has an internal_location_id)?
 * false when it is not, or when it cannot be read (a database before Drop 1 has no company supplier;
 * the database's own refusal still stands).
 */
export const supplierIsInternal = async (supplierId) => {
  if (isMock || !supabase || !supplierId) return false;
  try {
    const { data: sup } = await supabase.from('suppliers').select('company_ref').eq('id', supplierId).maybeSingle();
    if (!sup?.company_ref) return false;
    const { data: co, error } = await supabase.from('stock_co_suppliers').select('internal_location_id').eq('id', sup.company_ref).maybeSingle();
    return !error && !!co?.internal_location_id;
  } catch { return false; }
};

/**
 * Save what has arrived so far on a delivery without booking it (Deliveries, "Save for later"):
 * po_lines.qty_draft per line. No stock, cost or order status moves until Finish
 * (receivePurchaseOrder). draft: { [lineId]: packs or null }. A database before Drop 3 has no
 * qty_draft column: the NEEDS_UPDATE words, nothing written.
 */
export const savePartReceive = async (poId, draft, locationId = null) => {
  if (isMock || !supabase) return { error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { error: new Error('No locationId') };
  const entries = Object.entries(draft || {}).slice(0, 300);
  for (const [lineId, qty] of entries) {
    const v = qty === '' || qty === null || qty === undefined ? null : Number(qty);
    if (v !== null && !(Number.isFinite(v) && v >= 0)) return { error: new Error('Type a number of packs, 0 or more.') };
    const { error } = await supabase.from('po_lines').update({ qty_draft: v }).eq('location_id', locationId).eq('po_id', poId).eq('id', lineId);
    if (error) {
      if (/qty_draft/.test(error.message || '') && /column|schema cache/i.test(error.message || '')) return { error: new Error(`Nothing was saved. ${NEEDS_UPDATE}`) };
      return { error: new Error(`Nothing more was saved: ${error.message || error}`) };
    }
  }
  return { error: null, data: { saved: entries.length } };
};

/**
 * Head office ordering for many sites (G14): one database call makes every DRAFT order and runs the
 * submit rules on each (stock_create_orders_many through stockApi.createOrdersMany), then each order
 * the database says to send is emailed through po-send. orders: [{ location_id, supplier_id, lines:
 * [{ inventory_item_id, supplier_product_id, qty_packs }] }]. Answer { data: { orders, emailed,
 * failed: [{ po_id, location_id, reason }] }, error }.
 */
export const createOrdersManyAndSend = async (api, orgId, orders) => {
  if (!api || typeof api.createOrdersMany !== 'function') return { data: null, error: new Error('No database') };
  const r = await api.createOrdersMany(orgId, orders);
  if (r.error) return { data: null, error: r.error, needsUpdate: r.needsUpdate };
  const list = Array.isArray(r.data?.orders) ? r.data.orders : [];
  let emailed = 0;
  const failed = [];
  for (const o of list) {
    if (!o?.send || !o.po_id) continue;
    const { data: res, error: sendErr } = await supabase.functions.invoke('po-send', { body: { po_id: o.po_id, location_id: o.location_id } });
    if (!sendErr && res?.ok) emailed++;
    else failed.push({ po_id: o.po_id, location_id: o.location_id, reason: await fnErrorText(res, sendErr, 'the email could not be sent') });
  }
  return { data: { orders: list, emailed, failed }, error: null };
};

// 14 Dec 2026 (review fixes): receipts may carry notComingPacks (the packs of a short line asked as not
// coming, a credit request): they are left off the balance order (receiveRules.balancePacks), so goods the
// supplier said are not coming never count as on order. A receipt whose packs, price or not coming packs is
// not a number of 0 or more is refused before anything is written (receiveRules.receiptProblem).
//
// 14 Dec 2026 (round 3): every write after the stock is booked is checked, on both paths (Back Office's
// ReceivePanel, line by line, and the Ops tablet's full receive through ops/data.js checkDelivery):
//   - an order line that does not save (an error, or no row written) stops the receive before the order
//     is closed or a balance order is made. The answer is an error with stockBooked: true and words that
//     say the stock is booked, which lines did not save, and to try again now (receiveNotUpdatedWords);
//     trying again books no stock twice (the keys po:<order>:<line>) and writes the same lines again;
//   - the order itself not closing (RECEIVED) is the same, with its own words;
//   - a balance order that does not save leaves the delivery received: data.balanceFailed is the number
//     of short lines not on order, and receiveRules.receivedWords says so.
// again: the button that tries again on the calling screen ('Finish', 'Accept'), for the words.
//
// 15 Dec 2026 (review): a line already booked keeps what was booked. Trying again on a screen opened afresh
// (a reload, another device, the Ops tablet after Back Office) used to write what its boxes said: a line
// that had saved showed 0 (ordered less received), so it was written as 0 received and its packs went on a
// balance order while the goods were in stock. Now each line's booked packs are found first (its saved
// qty_received, else its stock movement under po:<order>:<line>: bookedOn), a booked line is never sent to
// the stock call again and is written with the packs booked then (purchasingRules.lineReceipt), and its
// short packs are worked out from that figure. A line whose figure now sent differs is named in
// data.keptBooked (receiveRules.receivedWords says it kept the booked packs).
//
// 15 Dec 2026 (review, round 2):
//   - a line counted as none by the try that booked the rest (one stock call books every line counted above
//     0, so once any line is booked every other line was counted 0 then) is held at 0 on every path
//     (lineReceipt, partly): it used to come back at everything still to come and be booked in full, goods
//     the supplier never sent. A line held at 0 for which a figure above 0 is sent is named in
//     data.keptHeld.
//   - the Ops tablet's full receive of an order part booked by an earlier try (Back Office, the phone or the
//     tablet itself) finishes that try: the packs booked then, the held lines at 0, every short line on a
//     balance order less the packs asked as not coming (the order's credit requests), the order total from
//     what came. It used to book every line not booked in full and make no balance order.
//   - a line booked by its stock movement whose order line did not save is written at the price it was
//     booked at (bookedPricesByLine: the order's cost history, else the movement's cost), not the order's.
//   - an order that is not SENT or PARTIAL (received already, cancelled) is refused before anything is
//     written (orderClosedWords), as the Manager app refuses it: a stale screen made a second balance order.
const bookedNotUpdated = (words) => Object.assign(new Error(words), { stockBooked: true });

// The packs each line of this open order already has in stock (purchasingRules.bookedPacksByLine): the
// order lines' saved qty_received, else their stock movements read by key. A read that fails leaves the
// saved qty_received alone to go by (never a reason to stop a receive).
// The keys go 40 at a time (a long order would make one address too long to send).
// Round 2: also the price a line booked by its movement alone was booked at (bookedPricesByLine): the
// order's cost history is read only when such a line exists. Answer { packs, prices }.
const bookedOn = async (poId, locationId, lines, perPackOf) => {
  const keys = (lines || []).filter((l) => l && l.id != null).map((l) => receiptKey(poId, l.id));
  let movements = [];
  try {
    for (let i = 0; i < keys.length; i += 40) {
      const { data, error } = await supabase.from('stock_movements').select('idempotency_key, qty_base, unit_cost')
        .eq('location_id', locationId).in('idempotency_key', keys.slice(i, i + 40));
      if (error) { movements = null; break; }
      movements.push(...(data || []));
    }
  } catch { movements = null; /* the saved figures alone */ }
  let costRows = null;
  if (movements && needsBookedPrice(poId, lines, movements)) {
    try {
      const { data, error } = await supabase.from('item_cost_history').select('inventory_item_id, supplier_product_id, pack_price')
        .eq('location_id', locationId).eq('source_doc_id', poId).eq('source', 'PO_RECEIPT');
      if (!error) costRows = data || [];
    } catch { /* the movement's cost alone */ }
  }
  return {
    packs: bookedPacksByLine(poId, lines, { movements, perPackOf }),
    prices: bookedPricesByLine(poId, lines, { movements, costRows, perPackOf }),
  };
};

/**
 * What each line of an open order already has in stock, for a receive screen opened afresh (the receive
 * panel seeds and locks the lines with it: receiveRules.receiveSeed). lines: po_lines rows.
 * Answer { packs: { [lineId]: packs }, prices: { [lineId]: price a pack } } (prices: a line booked by its
 * stock movement whose order line did not save, at the price it was booked at); both {} when nothing is
 * booked or nothing could be read.
 */
export const bookedOnOrder = async (poId, locationId, lines) => {
  if (isMock || !supabase || !poId || !Array.isArray(lines) || !lines.length) return { packs: {}, prices: {} };
  try {
    const map = await itemMap(locationId, lines.map((l) => l.inventory_item_id));
    const { perPackOf } = unreceivableLines(lines, map);
    return await bookedOn(poId, locationId, lines, perPackOf);
  } catch { return { packs: bookedPacksByLine(poId, lines), prices: {} }; }
};
/**
 * 16 Dec 2026 (review, round 3): is this open order part booked into stock by an earlier receive that did
 * not finish? Its goods are in, so it cannot be turned away (checkDelivery refuses a reject of it, as the
 * Manager app does). A Back Office Finish writes no goods in record, so the stock keys decide, not the
 * record. A read that fails: the saved figures alone (bookedOnOrder).
 */
export const orderPartBooked = async (poId, locationId) => {
  if (isMock || !supabase || !poId) return false;
  try {
    const { data: lines, error } = await supabase.from('po_lines').select('*').eq('location_id', locationId).eq('po_id', poId);
    if (error || !lines?.length) return false;
    const { packs } = await bookedOnOrder(poId, locationId, lines);
    return partlyBooked(packs);
  } catch { return false; }
};

/**
 * 16 Dec 2026 (review, round 3): the open orders of a list that are part booked into stock (a line with
 * packs received, or a stock movement under one of its keys po:<order>:<line>), as a Set of ids, so the Ops
 * tablet lists them as Not finished whether or not the try that booked them left a goods in record. The
 * movements are read by their order (source_id), 100 orders a read; a read that fails leaves the saved
 * figures alone.
 */
export const partBookedOpenOrders = async (locationId, orders) => {
  const list = (Array.isArray(orders) ? orders : []).filter((o) => o && o.id != null);
  if (isMock || !supabase || !list.length) return partBookedOrderIds(list);
  const movements = [];
  try {
    const ids = list.map((o) => String(o.id));
    for (let i = 0; i < ids.length; i += 100) {
      const { data, error } = await supabase.from('stock_movements').select('idempotency_key, qty_base')
        .eq('location_id', locationId).in('source_id', ids.slice(i, i + 100)).like('idempotency_key', 'po:%');
      if (error) break;
      movements.push(...(data || []));
    }
  } catch { /* the saved figures alone */ }
  return partBookedOrderIds(list, movements);
};
// A balance order whose lines did not save: the SENT order savePurchaseOrder made first (this supplier,
// this reference) that has no lines, deleted. Only an order with no lines is ever taken away, so a balance
// order of an earlier receive with the same reference is left alone. A delete that fails is left (the
// words already say the short lines are not on order; Cancel order on the Orders screen takes it away).
const dropEmptyBalance = async (locationId, { supplierId = null, reference, id = null }) => {
  try {
    let q = supabase.from('purchase_orders').select('id').eq('location_id', locationId).eq('status', 'SENT').eq('reference', reference);
    if (id) q = q.eq('id', id);
    else if (supplierId) q = q.eq('supplier_id', supplierId);
    const { data: made } = await q;
    for (const o of made || []) {
      const { data: has } = await supabase.from('po_lines').select('id').eq('location_id', locationId).eq('po_id', o.id).limit(1);
      if (Array.isArray(has) && has.length === 0) await supabase.from('purchase_orders').delete().eq('location_id', locationId).eq('id', o.id);
    }
  } catch { /* left as it is: Cancel order takes it away */ }
};

export const receivePurchaseOrder = async (poId, locationId = null, receipts = null, { areaId = null, again = 'Finish' } = {}) => {
  if (isMock || !supabase) return { error: null };
  {
    const bad = receipts ? receiptProblem(receipts) : null;
    if (bad) return { error: new Error(bad) };
  }
  locationId = await ensureLoc(locationId);
  if (!locationId) return { error: new Error('No locationId') };
  // 16 Oct 2026: the area the delivery lands in (the panel's choice, else the receiving area).
  const landIn = await landingArea(locationId, areaId);
  const [{ data: lines }, { data: poRow }] = await Promise.all([
    supabase.from('po_lines').select('*').eq('location_id', locationId).eq('po_id', poId),
    supabase.from('purchase_orders').select('*').eq('location_id', locationId).eq('id', poId).maybeSingle(),
  ]);
  if (!lines?.length) return { error: new Error('No lines') };
  // 15 Dec 2026 (review): an order received already or cancelled is never received again (a stale screen
  // made a second balance order); the Manager app refuses it the same way
  if (poRow && !canReceiveStatus(poRow.status)) return { error: new Error(orderClosedWords(poRow.status)) };
  // v5.11.96 (Drop 3): a central kitchen order is received only through its transfer.
  if (poRow?.supplier_id && await supplierIsInternal(poRow.supplier_id)) return { error: new Error(KITCHEN_RECEIVE_WORDS) };
  const byLine = receipts ? Object.fromEntries(receipts.map(r => [String(r.lineId), r])) : null;
  const map = await itemMap(locationId, lines.map(l => l.inventory_item_id));
  // v5.5.923 — REFUSE rather than silently swallow. The loop below skips any line whose item
  // is missing or whose unit conversion fails; on a line-by-line accept that meant what staff
  // TYPED was discarded without a word, the header totals excluded the line, the shortfall
  // never reached the balance PO — and RECEIVED is terminal, so the stock could never be
  // posted afterwards. A receive that cannot represent every line must not half-happen.
  // v5.11.65: the FULL receive (the Ops tablet's Accept to stock) ran none of this. A line whose
  // item was missing or whose unit would not convert was skipped in silence and the order still
  // went RECEIVED, so 40 kg of beef and 14 l of milk on one demo order never entered stock and,
  // RECEIVED being final, never could. The same check now guards every path (one copy in
  // purchasingRules.unreceivableLines; checkReceivable runs it before the Ops tablet writes anything).
  const { bad, perPackOf } = unreceivableLines(lines, map);
  if (bad.length) return { error: new Error(receiveRefusalText(bad)) };
  // 15 Dec 2026 (review): what each line is received as now. A line already booked by an earlier try keeps
  // the packs booked then (and is not sent to the stock call again); every other line takes what was
  // counted (line by line) or everything still to come (a full receive).
  // Round 2: once part of the order is booked, a line not booked was counted as none by that try and is
  // held at 0 (partly); a full receive of such an order finishes that try (finishing).
  const { packs: booked, prices: bookedPrices } = await bookedOn(poId, locationId, lines, perPackOf);
  const partly = partlyBooked(booked);
  const finishing = !byLine && partly;
  const figures = {};
  const keptBooked = [];
  const keptHeld = [];
  for (const l of lines) {
    const r = byLine ? byLine[String(l.id)] : null;
    const f = lineReceipt(l, r, booked[l.id], { byLine: !!byLine, bookedPrice: bookedPrices[l.id], partly });
    figures[l.id] = f;
    if (f.booked && r) {
      const sentQty = Math.max(0, Number(r.qtyPacks ?? 0) || 0);
      const sentPrice = r.unitPrice != null && r.unitPrice !== '' ? Number(r.unitPrice) : null;
      if (f.held) { if (sentQty > 0.0005) keptHeld.push(l.description || 'a line'); }
      else if (Math.abs(sentQty - f.accepted) > 0.0005 || (sentPrice != null && Math.abs(sentPrice - f.price) > 0.00005)) keptBooked.push(l.description || 'a line');
    }
  }
  // finishing an earlier try on the Ops tablet: the packs asked as not coming on this order stay off the
  // balance order, as the receive panel leaves them off (a failed read: none asked)
  let askedNow = {};
  if (finishing) {
    try {
      const { data: cr, error: crErr } = await supabase.from('stock_credit_requests').select('reason, stock_credit_request_lines(inventory_item_id, description, qty)')
        .eq('location_id', locationId).eq('po_id', poId).eq('reason', 'not_coming').limit(100);
      if (!crErr) askedNow = askedByLine(lines, cr || []);
    } catch { askedNow = {}; }
  }
  // v5.11.79: every line's stock and cost in ONE database call, before any order line is touched
  // (all or nothing; a retry posts nothing twice: the keys stay po:<order>:<line>).
  {
    const notBooked = lines.filter((l) => !figures[l.id].booked);
    const sendBy = Object.fromEntries(notBooked.map((l) => [String(l.id), { qtyPacks: figures[l.id].accepted, unitPrice: figures[l.id].price }]));
    const rpcLines = poReceiptLines(poId, notBooked, { byLine: sendBy, perPackOf }).map((r) => ({
      key: r.key, item_id: r.item_id, qty_base: r.qty_base, unit_cost: r.unit_cost,
      supplier_product_id: r.supplier_product_id, pack_price: r.pack_price, pack_label: r.pack_label,
    }));
    if (rpcLines.length) {
      const { data: res, error: rpcErr } = await supabase.rpc('stock_receive', {
        p_location_id: locationId, p_source_type: 'purchase_order', p_source_id: String(poId), p_lines: rpcLines,
        p_area_id: landIn || null, p_notes: null,
      });
      if (!rpcErr && res?.ok === false) return { error: new Error(res?.error || 'The receive was refused. Nothing was received.') };
      if (rpcErr && isMissingFunctionError(rpcErr)) return { error: new Error(`Nothing was received. ${NEEDS_UPDATE}`) };
      if (rpcErr) return { error: new Error(`Nothing was received: ${rpcErr.message || rpcErr}`) };
    }
    // nothing to bring in (every line shorted): only the order lines change
  }
  const ratesById = (receipts || finishing) ? await fetchTaxRateMap(locationId) : null;
  const shorted = [];
  const notSaved = [];   // order lines whose received packs did not save (the stock of every line is booked)
  // one order line written, and checked: an error, or no row written (a fence), is a line not saved
  const writeLine = async (l, patch) => {
    const { data: rows, error: lineErr } = await supabase.from('po_lines').update(patch)
      .eq('location_id', locationId).eq('id', l.id).select('id');
    if (lineErr || !rows?.length) notSaved.push(l.description || 'a line');
  };
  let notComingCount = 0;
  let acceptedSubtotal = 0, acceptedTax = 0;
  for (const l of lines) {
    const item = map[l.inventory_item_id];
    if (!item) continue;
    const r = byLine ? byLine[String(l.id)] : null;
    const ordered = Number(l.qty_packs);
    // Full receive: everything outstanding. Line receive: exactly what staff counted in. A line booked by
    // an earlier try: the packs booked then, at the price saved with them (lineReceipt); a line counted as
    // none by that try: 0. A full receive that finishes an earlier try writes each line as a line receive.
    const { accepted, price, booked: wasBooked } = figures[l.id];
    let baseContentPerPack;
    try { baseContentPerPack = convert(Number(l.pack_qty) * Number(l.inner_qty), l.inner_unit, item.baseUnit, { itemConversions: item.conversions }); }
    catch { continue; }
    if (!(baseContentPerPack > 0)) continue;
    if (byLine || finishing) {
      const rate = Number(ratesById[l.purchase_tax_rate_id] || 0);
      const netLine = accepted * price;
      const lineTax = Math.round(netLine * rate * 100) / 100;
      acceptedSubtotal += netLine; acceptedTax += lineTax;
      await writeLine(l, { qty_received: accepted, unit_price: price, line_tax: lineTax });
      // what is short waits on a balance order, less the packs the supplier said are not coming
      const gone = Math.min(Math.max(0, ordered - accepted), Math.max(0, Number(byLine ? r?.notComingPacks : askedNow[l.id]) || 0));
      if (gone > 0) notComingCount++;
      const toCome = balancePacks(ordered, accepted, gone);
      if (toCome > 0) {
        shorted.push({
          inventoryItemId: l.inventory_item_id, supplierProductId: l.supplier_product_id,
          description: l.description, qtyPacks: toCome, packQty: Number(l.pack_qty),
          innerQty: Number(l.inner_qty), innerUnit: l.inner_unit, unitPrice: price,
          purchaseTaxRateId: l.purchase_tax_rate_id || null,
        });
      }
    } else {
      // a full receive of an order nothing of which is booked yet: every line in full
      await writeLine(l, { qty_received: wasBooked ? accepted : ordered });
    }
  }
  // a line that did not save: the order stays open and no balance order is made, so trying again is safe
  if (notSaved.length) return { error: bookedNotUpdated(receiveNotUpdatedWords({ lines: notSaved, again })), data: { stockBooked: true, notSaved } };
  const patch = { status: 'RECEIVED', received_at: nowIso(), updated_at: nowIso() };
  if (byLine || finishing) { patch.subtotal = Math.round(acceptedSubtotal * 100) / 100; patch.tax = Math.round(acceptedTax * 100) / 100; }
  {
    const { data: closed, error: poErr } = await supabase.from('purchase_orders').update(patch).eq('location_id', locationId).eq('id', poId).select('id');
    if (poErr || !closed?.length) return { error: bookedNotUpdated(receiveNotUpdatedWords({ lines: [], again })), data: { stockBooked: true, notSaved: [] } };
  }
  // Balance PO for whatever the supplier shorted — born SENT so it counts as on-order.
  let balancePoId = null;
  let balanceFailed = 0;
  if (shorted.length && !poRow) balanceFailed = shorted.length;   // the order could not be read: no supplier to order from
  else if (shorted.length) {
    const reference = `${poRow.reference || 'PO'} balance`;
    const { data: bal, error: balErr } = await savePurchaseOrder({
      supplierId: poRow.supplier_id, status: 'SENT',
      reference, expectedDate: null,
      notes: `Balance of shorted lines from ${poRow.reference || poId}`,
    }, shorted, locationId);
    balancePoId = bal?.id || null;
    if (balErr || !balancePoId) {
      balanceFailed = shorted.length;
      balancePoId = null;
      // 15 Dec 2026 (review): savePurchaseOrder saves the order before its lines, so lines that did not
      // save left a SENT order with a money total and no lines: the budget counted it as spent and
      // Deliveries listed it, while the words say the short lines are not on order. Take it away, as the
      // Manager app does (manager-approve po.receive).
      await dropEmptyBalance(locationId, { supplierId: poRow.supplier_id, reference, id: bal?.id || null });
    }
  }
  return { error: null, data: { balancePoId, shortedCount: shorted.length, notComingCount, ...(balanceFailed ? { balanceFailed } : {}), ...(keptBooked.length ? { keptBooked } : {}), ...(keptHeld.length ? { keptHeld } : {}) } };
};

/**
 * Create purchase orders from an order-pad basket, split by supplier (one PO per
 * supplier). lines: [{ supplierId, inventoryItemId, description, qtyPacks, packQty,
 * innerQty, innerUnit, unitPrice }]. Returns { data: { created }, error }.
 * opts.expectedDateBySupplier: { [supplierId]: 'YYYY-MM-DD' } — the delivery date each
 * order is born with (v5.11.64: before this every pad order had no expected date at all).
 */
export const createOrdersFromBasket = async (lines, status = 'DRAFT', locationId = null, { expectedDateBySupplier = null } = {}) => {
  if (isMock || !supabase) return { data: { created: 0 }, error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: null, error: new Error('No locationId') };
  const bySupplier = {};
  for (const l of lines) {
    if (!l.supplierId || !(Number(l.qtyPacks) > 0)) continue;
    (bySupplier[l.supplierId] ??= []).push(l);
  }
  let created = 0;
  const poIds = [];   // v5.5.922: callers need the ids to send each order on to its supplier
  const supplierIds = [];
  for (const [supplierId, group] of Object.entries(bySupplier)) {
    const expectedDate = expectedDateBySupplier?.[supplierId] || null;
    const { data: po, error } = await savePurchaseOrder({ supplierId, status, expectedDate }, group, locationId);
    if (!error) { created++; if (po?.id) { poIds.push(po.id); supplierIds.push(supplierId); } }
  }
  return { data: { created, poIds, supplierIds }, error: null };
};

/**
 * Attach a supplier invoice image to a PO — record only, NEVER a stock posting.
 * The PO receive is the single stock writer for PO-linked deliveries; the standalone
 * Invoices scan→post flow posts its own `inv:` receipts and using both for one delivery
 * double-counts the stock. This writes supplier_invoices { po_id, status: 'REVIEW' } so
 * the paperwork lives on the order without touching the ledger.
 */
export const attachInvoiceToPO = async (poId, file, { supplierId = null, total = null } = {}, locationId = null) => {
  if (isMock || !supabase) return { data: null, error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: null, error: new Error('No locationId') };
  if (!file) return { data: null, error: new Error('No file') };
  const ext = (file.name?.split('.').pop() || 'jpg').toLowerCase().replace('jpeg', 'jpg');
  const safeExt = ['jpg', 'png', 'webp', 'pdf'].includes(ext) ? ext : 'jpg';
  const path = `${locationId}/po/${poId}/${Date.now()}.${safeExt}`;
  const { error: upErr } = await supabase.storage.from('invoice-scans').upload(path, file, {
    upsert: false, contentType: file.type || 'image/jpeg', cacheControl: '3600',
  });
  if (upErr) return { data: null, error: upErr };
  const { data, error } = await supabase.from('supplier_invoices').insert({
    location_id: locationId, po_id: poId, supplier_id: supplierId,
    image_path: path, status: 'REVIEW', total: total == null ? null : Number(total),
  }).select().maybeSingle();
  return { data, error };
};

/** Invoices already attached to a PO (paperwork listing on the PO screen). */
export const fetchPOInvoices = async (poId, locationId = null) => {
  if (isMock || !supabase) return { data: [], error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: [], error: null };
  const { data, error } = await supabase.from('supplier_invoices').select('id,image_path,total,status,created_at')
    .eq('location_id', locationId).eq('po_id', poId).order('created_at', { ascending: false });
  return { data: data || [], error };
};

// ── Invoices (scan → review → post) ───────────────────────────────────────────
const invFromRow = (r) => ({
  id: r.id, locationId: r.location_id, supplierId: r.supplier_id, invoiceNumber: r.invoice_number,
  invoiceDate: r.invoice_date, status: r.status, subtotal: r.subtotal, tax: r.tax, total: r.total,
  ocrConfidence: r.ocr_confidence, postedAt: r.posted_at, createdAt: r.created_at,
});

export const fetchInvoices = async (locationId = null, limit = 100) => {
  if (isMock || !supabase) return { data: [], error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: [], error: null };
  const { data, error } = await supabase.from('supplier_invoices').select('*')
    .eq('location_id', locationId)
    // v5.5.923: PO-attached paperwork rows (status REVIEW, no lines/total) belong on the PO
    // screen, not in the posted-invoices history — and absolutely not one click from Xero.
    .eq('status', 'POSTED').order('created_at', { ascending: false }).limit(limit);
  return { data: (data || []).map(invFromRow), error };
};

/**
 * Send an invoice image to the Claude-vision OCR endpoint. Returns parsed JSON.
 * v5.11.84 (multi site stock Drop 0): the endpoint checks who is asking. The call sends this
 * session's access token (Authorization: Bearer) and the venue it scans for; the server refuses a
 * request with no sign in, and a venue the login does not reach.
 */
// 5.12.57 (US basics batch 7): the reader is told the site's country, currency and date order
// (api/stock-invoice-scan.js). currency: the site's, else read from the site's own config; none
// at all reads as a UK invoice, as before.
export const scanInvoice = async (imageBase64, mediaType, locationId = null, { currency = null } = {}) => {
  try {
    const loc = await ensureLoc(locationId).catch(() => null);
    let cur = currency || null;
    if (!cur && loc) { try { cur = (await getLocationConfig(loc))?.currency || null; } catch { cur = null; } }
    let token = null;
    if (!isMock && supabase) {
      try { token = (await supabase.auth.getSession())?.data?.session?.access_token || null; } catch { token = null; }
    }
    const headers = { 'content-type': 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    const res = await fetch('/api/stock-invoice-scan', {
      method: 'POST', headers,
      body: JSON.stringify({ image: imageBase64, media_type: mediaType || 'image/jpeg', location_id: loc || null, ...(cur ? { currency: cur } : {}) }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) return { error: j.error || `Scan failed (${res.status})` };
    return { data: j };
  } catch (e) { return { error: e.message }; }
};

/**
 * Post a reviewed invoice: write the invoice + lines, and for each matched line
 * post a PURCHASE_RECEIPT + update cost. lines: [{matchedItemId, description, qty,
 * unit, unitPrice, lineTotal, flags}]. Returns { data: invoice, error }.
 */
export const postInvoice = async (header, lines, locationId = null, { areaId = null } = {}) => {
  if (isMock || !supabase) return { data: null, error: null };
  locationId = await ensureLoc(locationId);
  if (!locationId) return { data: null, error: new Error('No locationId') };
  const landIn = await landingArea(locationId, areaId);
  // v5.11.79: the invoice, its lines and its receipts in ONE database call (stock_post_invoice).
  {
    const ratesById = await fetchTaxRateMap(locationId);
    const map = await itemMap(locationId, lines.map(l => l.matchedItemId));
    const matchedIds = [...new Set(lines.map(l => l.matchedItemId).filter(Boolean))];
    // the supplier pack each matched line was bought in (preferred first), for the price paid report
    const spByItem = {};
    if (header.supplierId && matchedIds.length) {
      // v5.11.84 (Drop 0): never an archived supplier price
      const { data: sps } = await liveOrAll((live) => {
        let q = supabase.from('supplier_products').select('id, inventory_item_id, pack_qty, inner_qty, inner_unit, is_preferred')
          .eq('location_id', locationId).eq('supplier_id', header.supplierId).in('inventory_item_id', matchedIds);
        if (live) q = q.is('archived_at', null);
        return q.order('is_preferred', { ascending: false }).order('created_at').order('id');
      });
      (sps || []).forEach((sp) => { if (!spByItem[sp.inventory_item_id]) spByItem[sp.inventory_item_id] = sp; });
    }
    const rpcLines = [];
    const receipts = [];
    lines.forEach((l, i) => {
      const rate = Number(ratesById[l.purchaseTaxRateId] || 0);
      const raw = l.lineTotal != null ? Number(l.lineTotal) : (Number(l.qty) * Number(l.unitPrice));
      const netLine = purchaseNet(raw, l.priceIncludesTax === true, rate) ?? 0;
      const sp = l.matchedItemId ? spByItem[l.matchedItemId] : null;
      rpcLines.push({
        matched_item_id: l.matchedItemId || null, description: l.description || null, qty: Number(l.qty) || 0, unit: l.unit || 'each',
        unit_price: Number(l.unitPrice) || 0, line_total: Math.round(netLine * 100) / 100, purchase_tax_rate_id: l.purchaseTaxRateId || null,
        line_tax: Math.round(netLine * rate * 100) / 100, flags: l.flags || [], supplier_product_id: sp?.id || null,
      });
      const item = map[l.matchedItemId];
      if (!item || !(Number(l.qty) > 0)) return;
      let qtyBase;
      try { qtyBase = convert(Number(l.qty), l.unit || item.baseUnit, item.baseUnit, { itemConversions: item.conversions }); } catch { return; }
      if (!(qtyBase > 0)) return;
      receipts.push({
        line_index: i, item_id: l.matchedItemId, qty_base: qtyBase, unit_cost: netLine > 0 ? netLine / qtyBase : 0,
        supplier_product_id: sp?.id || null, pack_price: Number(l.qty) > 0 && netLine > 0 ? Math.round((netLine / Number(l.qty)) * 10000) / 10000 : null,
        pack_label: (sp ? packLabel(sp) : null) || l.unit || null,
      });
    });
    const { data: res, error: rpcErr } = await supabase.rpc('stock_post_invoice', {
      p_location_id: locationId,
      p_invoice: {
        // v5.11.79: the screen's own id for this invoice (made once per scan): a retry is answered
        // duplicate, so an invoice with no number never posts twice
        client_id: header.clientId || null,
        supplier_id: header.supplierId || null, invoice_number: header.invoiceNumber || null, invoice_date: header.invoiceDate || null,
        ocr_confidence: header.ocrConfidence ?? null, subtotal: header.subtotal ?? null, tax: header.tax ?? null, total: header.total ?? null,
        raw_json: header.rawJson || null, image_path: header.imagePath || null, po_id: header.poId || null,
        // 5.12.318: the invoice inbox file this came from, so the inbox says Posted (stock_post_invoice (d))
        ...(header.inboxId ? { inbox_id: header.inboxId } : {}),
      },
      p_lines: rpcLines, p_receipts: receipts, p_area_id: landIn || null,
    });
    if (rpcErr && isMissingFunctionError(rpcErr)) return { data: null, error: new Error(`Nothing was posted. ${NEEDS_UPDATE}`) };
    const outcome = invoiceOutcome(res, rpcErr, receipts.length);
    if (!outcome.ok) return { data: null, error: new Error(outcome.text), code: outcome.code || null };
    return { data: res?.invoice_id ? { id: res.invoice_id } : null, error: null, stock: res?.stock !== false, text: outcome.text };
  }
};

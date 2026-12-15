// src/lib/stock/receiveBooking.test.js
//
// 14 Dec 2026 (review fixes to the one way to receive): receivePurchaseOrder itself, run against an in
// memory database (src/lib/supabase.js is swapped for a fake, nothing else is). It proves what the
// receive panel's Finish books, for one site and many sites alike (the panel and this call never ask):
//   - packs asked as Not coming (a credit request) are left off the balance order, so the Order pad and
//     Due to order never count goods the supplier said are not coming;
//   - a short line with nothing asked still moves to a balance order (born SENT), as before;
//   - a packs or price that is not a number is refused before anything is written (no stock, no order
//     line, no order total, no balance order), where '2,5' used to book 0 packs and '£5.20' no price.
// Round 3 (14 Dec 2026): every write after the stock is booked is checked (an order line, the order, the
// balance order), on the Back Office panel's path and the Ops tablet's (ops/data.js checkDelivery). The
// fake database can refuse a write (db.fail) and, as supabase-js does, hands back the rows an update
// wrote when .select() follows it.
// 15 Dec 2026 (review): the fake stock_receive books each key po:<order>:<line> once into stock_movements, as
// the database does (a key it has is skipped), so a receive tried again, on the same screen or a screen
// opened afresh (receiveSeed over the order lines as the panel reads them, bookedOnOrder), is proven to keep
// what was booked: a line that came is never written as 0 received or put on a balance order, a changed
// figure never changes a booked line, and a balance order whose lines do not save leaves no empty order.
// 15 Dec 2026 (review, round 2): the fake stock_receive keeps each movement's cost a base unit (5 places, the
// item's cost when no price was sent) and a cost history row with the price a pack, as the database does. It
// proves: a line counted as none by the try that booked the rest stays at 0 on a reopened panel and on the
// Ops tablet, and its packs go on the balance order (less the packs asked as not coming); a line booked by its
// key alone keeps the price it was booked at; an order received already is never received again.
// 16 Dec 2026 (review, round 3): an order part booked by a Back Office Finish (no goods in record) cannot be
// turned away on the Ops tablet and is listed as Not finished; the tablet's Accept hands back what the receive
// did, so a balance order that did not save is said. The fake stock movements carry their order (source_id).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

const SRC = new URL('../../', import.meta.url).href;
const SUPABASE = `${SRC}lib/supabase.js`;
const STUB = 'stub:supabase';
const isFile = (u) => { try { return fs.statSync(fileURLToPath(u)).isFile(); } catch { return false; } };

registerHooks({
  resolve(specifier, context, next) {
    const parent = String(context.parentURL || '');
    if (specifier === STUB) return { url: STUB, shortCircuit: true };
    if (parent.startsWith(SRC) && (specifier.startsWith('./') || specifier.startsWith('../'))) {
      const base = new URL(specifier, parent).href;
      for (const ext of ['', '.js', '/index.js']) {
        const u = base + ext;
        if (u === SUPABASE) return { url: STUB, shortCircuit: true };
        if (isFile(new URL(u))) return { url: u, shortCircuit: true };
      }
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    if (url === STUB) {
      return {
        format: 'module', shortCircuit: true,
        // the database of the test running now (each test sets globalThis.__fakeDb)
        source: `export const supabase = new Proxy({}, { get: (_, k) => globalThis.__fakeDb?.[k] });
export const platformSupabase = null; export const staffSupabase = null; export const isMock = false;
export const getActiveLocationSync = () => 'loc-1'; export const getLocationId = async () => 'loc-1';`,
      };
    }
    if (url.startsWith(SRC) && url.endsWith('.js')) {
      const text = fs.readFileSync(fileURLToPath(url), 'utf8').replace(/import\.meta\.env/g, '({})');
      return { format: 'module', source: text, shortCircuit: true };
    }
    return next(url, context);
  },
});

// ── an in memory database with the query shapes receivePurchaseOrder uses ─────────────────────────
let seq = 0;
class Q {
  constructor(db, table) { Object.assign(this, { db, table, f: [], op: 'select', payload: null, one: false, picked: false }); }
  select() { if (this.op !== 'select') this.picked = true; return this; }
  eq(c, v) { this.f.push((r) => String(r[c]) === String(v)); return this; }
  in(c, vs) { const s = new Set((vs || []).map(String)); this.f.push((r) => s.has(String(r[c]))); return this; }
  is(c, v) { this.f.push((r) => (r[c] ?? null) === v); return this; }
  like(c, v) { const head = String(v).replace(/%$/, ''); this.f.push((r) => String(r[c] ?? '').startsWith(head)); return this; }
  order() { return this; }
  limit() { return this; }
  maybeSingle() { this.one = true; return this; }
  single() { this.one = true; return this; }
  update(p) { this.op = 'update'; this.payload = p; return this; }
  insert(p) { this.op = 'insert'; this.payload = p; return this; }
  upsert(p) { this.op = 'upsert'; this.payload = p; return this; }
  delete() { this.op = 'delete'; return this; }
  then(ok, bad) { return Promise.resolve().then(() => this.run()).then(ok, bad); }
  run() {
    const t = (this.db.tables[this.table] ??= []);
    const hit = (r) => this.f.every((fn) => fn(r));
    this.db.log.push({ table: this.table, op: this.op, payload: this.payload });
    if (this.op === 'select') { const rows = t.filter(hit); return { data: this.one ? (rows[0] ?? null) : rows, error: null }; }
    // a write the test refuses: db.fail['table:op'](rows, payload) answers 'error', 'zero' (no row written, as
    // a fence does) or nothing (the write goes ahead)
    const refuse = this.db.fail?.[`${this.table}:${this.op}`]?.(this.op === 'insert' ? [] : t.filter(hit), this.payload);
    if (refuse === 'error') return { data: null, error: { message: 'canceling statement due to lock timeout' } };
    if (refuse === 'zero') return { data: this.picked ? [] : null, error: null };
    if (this.op === 'update') {
      // JSON on the wire, as supabase-js sends it: NaN becomes null, and a NOT NULL column refuses it
      const p = JSON.parse(JSON.stringify(this.payload));
      if (this.table === 'po_lines' && 'unit_price' in p && p.unit_price === null) return { data: null, error: { message: 'null value in column "unit_price"' } };
      const rows = t.filter(hit);
      rows.forEach((r) => Object.assign(r, p));
      // .select() after .update(): the rows written, as supabase-js hands them back
      return { data: this.picked ? rows.map((r) => ({ ...r })) : null, error: null };
    }
    if (this.op === 'delete') { this.db.tables[this.table] = t.filter((r) => !hit(r)); return { data: null, error: null }; }
    const rows = (Array.isArray(this.payload) ? this.payload : [this.payload]).map((r) => ({ id: r.id || `${this.table}-${++seq}`, created_at: 'now', ...JSON.parse(JSON.stringify(r)) }));
    for (const r of rows) { const at = t.findIndex((x) => x.id === r.id); if (at >= 0) t[at] = { ...t[at], ...r }; else t.push(r); }
    return { data: this.one ? rows[0] : rows, error: null };
  }
}
function fakeDb(tables, fail = {}) {
  const db = { tables, log: [], rpcs: [], fail };
  db.from = (t) => new Q(db, t);
  db.rpc = async (name, args) => {
    db.rpcs.push({ name, args });
    if (name !== 'stock_receive') return { data: null, error: { message: `Could not find the function ${name}`, code: 'PGRST202' } };
    // each key is booked once (stock_movements.idempotency_key is unique; _stock_receive_lines skips a key it has)
    const mv = (db.tables.stock_movements ??= []);
    const out = [];
    for (const l of args.p_lines || []) {
      if (mv.some((m) => m.location_id === args.p_location_id && m.idempotency_key === l.key)) { out.push({ key: l.key, duplicate: true }); continue; }
      const item = (db.tables.inventory_items || []).find((i) => i.id === l.item_id) || {};
      const priced = Number(l.unit_cost) > 0;
      mv.push({ id: `mv-${++seq}`, location_id: args.p_location_id, idempotency_key: l.key, source_id: args.p_source_id, inventory_item_id: l.item_id, qty_base: l.qty_base,
        unit_cost: priced ? Math.round(Number(l.unit_cost) * 1e5) / 1e5 : Number(item.current_cost) || 0, movement_type: 'PURCHASE_RECEIPT' });
      if (priced) {
        (db.tables.item_cost_history ??= []).push({ id: `ch-${++seq}`, location_id: args.p_location_id, inventory_item_id: l.item_id,
          supplier_product_id: l.supplier_product_id ?? null, pack_price: Math.round(Number(l.pack_price) * 10000) / 10000, source: 'PO_RECEIPT', source_doc_id: args.p_source_id });
      }
      out.push({ key: l.key, duplicate: false });
    }
    return { data: { ok: true, lines: out }, error: null };
  };
  return db;
}
// what is in stock: base units by item, from the movements booked
const onHand = (db) => (db.tables.stock_movements || []).reduce((m, x) => ({ ...m, [x.inventory_item_id]: (m[x.inventory_item_id] || 0) + x.qty_base }), {});
const order = () => ({
  purchase_orders: [{ id: 'po-1', location_id: 'loc-1', supplier_id: 'sup-1', reference: 'PO-1', status: 'SENT' }],
  po_lines: [
    { id: 'l-milk', location_id: 'loc-1', po_id: 'po-1', inventory_item_id: 'milk', description: 'Milk', qty_packs: 3, pack_qty: 1, inner_qty: 1, inner_unit: 'l', unit_price: 4, qty_received: 0, sort_order: 0 },
    { id: 'l-flour', location_id: 'loc-1', po_id: 'po-1', inventory_item_id: 'flour', description: 'Flour', qty_packs: 2, pack_qty: 1, inner_qty: 16, inner_unit: 'kg', unit_price: 9, qty_received: 0, sort_order: 1 },
  ],
  inventory_items: [
    { id: 'milk', location_id: 'loc-1', name: 'Milk', base_unit: 'l', on_hand: 0, current_cost: 4 },
    { id: 'flour', location_id: 'loc-1', name: 'Flour', base_unit: 'kg', on_hand: 0, current_cost: 0.5 },
  ],
  suppliers: [{ id: 'sup-1', company_ref: null }],
});

const { receivePurchaseOrder, bookedOnOrder, partBookedOpenOrders, orderPartBooked } = await import('./purchasing.js');
const { receiptsOf, askedByLine, receivedWords, receiveSeed } = await import('./receiveRules.js');
const { outstandingOnOrder } = await import('./onOrder.js');

test('Not coming: the packs asked as a credit are left off the balance order; nothing else is', async () => {
  const db = (globalThis.__fakeDb = fakeDb(order()));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  // 1 of 3 milk came, and the other 2 were asked as not coming; 1 of 2 flour came, nothing asked
  const asked = askedByLine(lines, [{ reason: 'not_coming', stock_credit_request_lines: [{ inventory_item_id: 'milk', description: 'Milk', qty: 2 }] }]);
  assert.deepEqual(asked, { 'l-milk': 2 });
  const receipts = receiptsOf(lines, { 'l-milk': { qty: '1', price: '4' }, 'l-flour': { qty: '1', price: '9' } }, asked);
  assert.deepEqual(receipts, [
    { lineId: 'l-milk', qtyPacks: 1, unitPrice: 4, notComingPacks: 2 },
    { lineId: 'l-flour', qtyPacks: 1, unitPrice: 9 },
  ]);
  const r = await receivePurchaseOrder('po-1', 'loc-1', receipts);
  assert.equal(r.error, null);
  assert.deepEqual({ shortedCount: r.data.shortedCount, notComingCount: r.data.notComingCount }, { shortedCount: 1, notComingCount: 1 });
  const balance = db.tables.purchase_orders.find((p) => p.reference === 'PO-1 balance');
  assert.equal(balance.status, 'SENT', 'a balance order is born SENT (it counts as on order)');
  const owed = db.tables.po_lines.filter((l) => l.po_id === balance.id).map((l) => [l.description, l.qty_packs]);
  assert.deepEqual(owed, [['Flour', 1]], 'only the flour still to come; the milk not coming is on the credit request');
  assert.equal(db.tables.purchase_orders.find((p) => p.id === 'po-1').status, 'RECEIVED');
  assert.equal(receivedWords(r.data), 'Received. 1 short line moved to a balance order. The packs not coming are on a credit request, not on order.');
  // the Order pad's on order sum (onOrder.outstandingOnOrder) over the orders as they are now
  const pos = db.tables.purchase_orders.map((p) => ({
    id: p.id, status: p.status, createdAt: '2026-12-14',
    lines: db.tables.po_lines.filter((l) => l.po_id === p.id).map((l) => ({ inventoryItemId: l.inventory_item_id, qtyPacks: l.qty_packs, qtyReceived: l.qty_received, packQty: l.pack_qty, innerQty: l.inner_qty, innerUnit: l.inner_unit })),
  }));
  const items = { milk: { baseUnit: 'l' }, flour: { baseUnit: 'kg' } };
  assert.deepEqual(outstandingOnOrder(pos, items).byItem, { flour: 16 }, 'no milk counts as on order; 1 pack of 16 kg of flour does');
});

test('Not coming for all of a short line: no balance order at all; a line with nothing asked still gets one', async () => {
  let db = (globalThis.__fakeDb = fakeDb(order()));
  let lines = db.tables.po_lines.map((l) => ({ ...l }));
  const all = { 'l-milk': 2, 'l-flour': 1 };
  let r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '1', price: '4' }, 'l-flour': { qty: '1', price: '9' } }, all));
  assert.equal(r.error, null);
  assert.deepEqual({ shortedCount: r.data.shortedCount, notComingCount: r.data.notComingCount, balancePoId: r.data.balancePoId }, { shortedCount: 0, notComingCount: 2, balancePoId: null });
  assert.equal(db.tables.purchase_orders.length, 1, 'no balance order');
  assert.equal(receivedWords(r.data), 'Received into stock. The packs not coming are on a credit request, not on order.');
  // asked for more than is short now (the count was put up afterwards): never a negative balance
  db = (globalThis.__fakeDb = fakeDb(order()));
  lines = db.tables.po_lines.map((l) => ({ ...l }));
  r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '0', price: '9' } }, { 'l-milk': 2 }));
  assert.equal(r.error, null);
  const bal = db.tables.purchase_orders.find((p) => p.reference === 'PO-1 balance');
  assert.deepEqual(db.tables.po_lines.filter((l) => l.po_id === bal.id).map((l) => [l.description, l.qty_packs]), [['Flour', 2]]);
  assert.equal(r.data.notComingCount, 0, 'milk came in full: nothing is not coming');
});

test('a packs or price that is not a number is refused before anything is written', async () => {
  for (const got of [
    { 'l-milk': { qty: '2,5', price: '4' }, 'l-flour': { qty: '2', price: '9' } },
    { 'l-milk': { qty: '3', price: '£5.20' }, 'l-flour': { qty: '2', price: '9' } },
    { 'l-milk': { qty: '-1', price: '4' }, 'l-flour': { qty: '2', price: '9' } },
    { 'l-milk': { qty: '.', price: '4' }, 'l-flour': { qty: '2', price: '9' } },
  ]) {
    const db = (globalThis.__fakeDb = fakeDb(order()));
    const lines = db.tables.po_lines.map((l) => ({ ...l }));
    const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, got));
    assert.match(String(r.error?.message), /is not a number of 0 or more\. Nothing was received\.$/, JSON.stringify(got));
    assert.deepEqual(db.rpcs, [], 'no stock booked');
    assert.deepEqual(db.log.filter((x) => x.op !== 'select'), [], 'no order line, order total or balance order written');
    assert.equal(db.tables.purchase_orders[0].status, 'SENT');
  }
});

test('the Ops tablet\'s full receive (no receipts) is unchanged', async () => {
  const db = (globalThis.__fakeDb = fakeDb(order()));
  const r = await receivePurchaseOrder('po-1', 'loc-1');
  assert.equal(r.error, null);
  assert.deepEqual(r.data, { balancePoId: null, shortedCount: 0, notComingCount: 0 });
  assert.deepEqual(db.tables.po_lines.map((l) => [l.description, l.qty_received]), [['Milk', 3], ['Flour', 2]]);
  assert.equal(db.rpcs.length, 1);
});

// ── round 3: every write after the stock is booked is checked ──────────────────────────────────────
const { checkDelivery, BOOKED_NOT_REJECTED } = await import('../ops/data.js');
const { receivedTone } = await import('./receiveRules.js');
const keysOf = (call) => (call?.args?.p_lines || []).map((l) => l.key);
const flourLine = (rows) => (rows.some((r) => r.id === 'l-flour') ? 'error' : null);

test('an order line that does not save: the stock is booked, the order stays open with no balance order, and the words say so', async () => {
  const fail = { 'po_lines:update': flourLine };
  const db = (globalThis.__fakeDb = fakeDb(order(), fail));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  const got = { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '1', price: '9' } };   // 1 of 2 flour came
  const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, got));
  assert.equal(r.error?.stockBooked, true, 'the caller can tell the stock is booked');
  assert.equal(r.error.message, 'The stock is booked for every line. The order could not be updated for Flour, so it still shows as open and no balance order was made. Press Finish again now: the stock is not booked twice.');
  assert.deepEqual(r.data, { stockBooked: true, notSaved: ['Flour'] });
  assert.equal(db.rpcs.filter((x) => x.name === 'stock_receive').length, 1, 'the stock of every line went in one call');
  assert.equal(db.tables.purchase_orders.find((p) => p.id === 'po-1').status, 'SENT', 'the order is not closed');
  assert.equal(db.tables.purchase_orders.length, 1, 'no balance order (a second try would make a second one)');
  // Finish again with the same figures: every line is booked already (Milk saved, Flour found by its stock key), so
  // nothing goes to the stock call again; every line, the order, one balance order
  delete fail['po_lines:update'];
  const again = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, got));
  assert.equal(again.error, null);
  const calls = db.rpcs.filter((x) => x.name === 'stock_receive');
  assert.equal(calls.length, 1, 'nothing is booked twice: no second stock call');
  assert.deepEqual(keysOf(calls[0]), ['po:po-1:l-milk', 'po:po-1:l-flour']);
  assert.deepEqual(onHand(db), { milk: 3, flour: 16 });
  assert.deepEqual(db.tables.po_lines.filter((l) => l.po_id === 'po-1').map((l) => [l.description, l.qty_received]), [['Milk', 3], ['Flour', 1]]);
  assert.equal(db.tables.purchase_orders.find((p) => p.id === 'po-1').status, 'RECEIVED');
  assert.equal(db.tables.purchase_orders.filter((p) => p.reference === 'PO-1 balance').length, 1, 'one balance order for the flour still to come');
});

test('a line written to no row (a fence) is a line not saved too; many lines are named once each', async () => {
  const db = (globalThis.__fakeDb = fakeDb(order(), { 'po_lines:update': () => 'zero' }));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '2', price: '9' } }));
  assert.equal(r.error?.stockBooked, true);
  assert.match(r.error.message, /The order could not be updated for Milk and Flour, so it still shows as open/);
  assert.equal(db.tables.purchase_orders[0].status, 'SENT');
});

test('the order that does not close: the stock and every line are in, the words say the order still shows as open', async () => {
  const fail = { 'purchase_orders:update': () => 'error' };
  const db = (globalThis.__fakeDb = fakeDb(order(), fail));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  const got = { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '1', price: '9' } };
  const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, got));
  assert.equal(r.error?.stockBooked, true);
  assert.equal(r.error.message, 'The stock is booked and every line is updated, but the order could not be marked as received, so it still shows as open and no balance order was made. Press Finish again now: the stock is not booked twice.');
  assert.equal(db.tables.purchase_orders.length, 1, 'no balance order yet');
  delete fail['purchase_orders:update'];
  const again = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, got));
  assert.equal(again.error, null);
  assert.equal(db.tables.purchase_orders.filter((p) => p.reference === 'PO-1 balance').length, 1);
});

test('a balance order that does not save: the delivery is received, and the toast says the short lines are not on order', async () => {
  const db = (globalThis.__fakeDb = fakeDb(order(), { 'po_lines:insert': () => 'error' }));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '1', price: '9' } }));
  assert.equal(r.error, null, 'the stock and the order are right: the receive is done');
  assert.equal(r.data.balanceFailed, 1);
  assert.equal(db.tables.purchase_orders.find((p) => p.id === 'po-1').status, 'RECEIVED');
  assert.equal(receivedWords(r.data), 'Received into stock. The balance order for 1 short line could not be made, so it is not on order. Order it on the Order pad.');
  assert.equal(receivedTone(r.data), 'warning');
  assert.equal(receivedTone({ shortedCount: 1 }), 'success');
  for (const w of [receivedWords(r.data), r.error?.message || '']) { assert.doesNotMatch(w, /[–—]/); assert.doesNotMatch(w, /\btill\b/i); }
});

test('the Ops tablet: Accept whose order did not save keeps ONE goods in record, accepted; Accept again finishes it; it cannot be rejected', async () => {
  const fail = { 'po_lines:update': flourLine };
  const db = (globalThis.__fakeDb = fakeDb({ ...order(), deliveries: [] }, fail));
  const first = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 4, accept: true, operatorName: 'Sam' }, 'loc-1');
  assert.equal(first.error?.stockBooked, true);
  assert.equal(first.error.message, 'The stock is booked for every line. The order could not be updated for Flour, so it still shows as open and no balance order was made. Press Accept again now: the stock is not booked twice.');
  assert.equal(first.data.stockBooked, true);
  assert.equal(db.tables.deliveries.length, 1);
  assert.equal(db.tables.deliveries[0].status, 'accepted', 'the goods are in: the goods in record is never left pending');
  assert.equal(first.data.deliveryId, db.tables.deliveries[0].id);
  // turning it away now is refused: the stock is in
  const reject = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 4, accept: false, deliveryId: first.data.deliveryId }, 'loc-1');
  assert.equal(reject.error?.message, BOOKED_NOT_REJECTED);
  assert.equal(db.tables.deliveries[0].status, 'accepted');
  // the screen was left and opened again (no id): turning it away is still refused, nothing new is written
  const rejectLater = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 9, accept: false }, 'loc-1');
  assert.equal(rejectLater.error?.message, BOOKED_NOT_REJECTED);
  assert.deepEqual([db.tables.deliveries.length, db.tables.deliveries[0].status], [1, 'accepted']);
  // Accept again: the same record, the same stock keys, the order closed
  delete fail['po_lines:update'];
  const again = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 4, accept: true, deliveryId: first.data.deliveryId }, 'loc-1');
  assert.equal(again.error, null);
  assert.equal(db.tables.deliveries.length, 1, 'never a second goods in check');
  const calls = db.rpcs.filter((x) => x.name === 'stock_receive');
  assert.equal(calls.length, 1, 'both keys were booked by the first Accept: nothing is sent again');
  assert.deepEqual(onHand(db), { milk: 3, flour: 32 });
  assert.equal(db.tables.purchase_orders.find((p) => p.id === 'po-1').status, 'RECEIVED');
  assert.deepEqual(db.tables.po_lines.map((l) => [l.description, l.qty_received]), [['Milk', 3], ['Flour', 2]]);
  // a delivery id of another order is never taken over: a new record is made
  const db2 = (globalThis.__fakeDb = fakeDb({ ...order(), deliveries: [{ id: 'del-x', location_id: 'loc-1', po_id: 'po-other', status: 'accepted' }] }));
  const other = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 4, accept: true, deliveryId: 'del-x' }, 'loc-1');
  assert.equal(other.error, null);
  assert.equal(db2.tables.deliveries.length, 2);
  assert.equal(db2.tables.deliveries.find((d) => d.id === 'del-x').po_id, 'po-other');
});

test('the Ops tablet: Accept again after the screen was left (no id) finishes the accepted record of the open order', async () => {
  const fail = { 'purchase_orders:update': () => 'zero' };
  const db = (globalThis.__fakeDb = fakeDb({ ...order(), deliveries: [] }, fail));
  const first = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 4, accept: true }, 'loc-1');
  assert.equal(first.error?.stockBooked, true);
  assert.match(first.error.message, /could not be marked as received.*Press Accept again now/);
  delete fail['purchase_orders:update'];
  const again = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 5, accept: true }, 'loc-1');
  assert.equal(again.error, null);
  assert.equal(again.data.deliveryId, first.data.deliveryId);
  assert.equal(db.tables.deliveries.length, 1, 'never a second goods in check');
  assert.equal(db.tables.purchase_orders.find((p) => p.id === 'po-1').status, 'RECEIVED');
  // the screen opens that row with Reject off (an accepted record on an open order)
  const ops = (await import('node:fs')).readFileSync(new URL('../../surfaces/OperationsSurface.jsx', import.meta.url), 'utf8');
  assert.match(ops, /const \[bookedId, setBookedId\] = useState\(row\.delivery\?\.status === 'accepted' \? row\.delivery\.id : null\);/);
  assert.match(ops, /const notFinished = !!bookedId \|\| !!row\.partBooked;/);
  assert.match(ops, /disabled=\{busy \|\| notFinished\}/);
  assert.match(ops, /deliveryId: bookedId,/);
});

// ── 15 Dec 2026 (review): Finish again from a screen opened afresh keeps what was booked ───────────
// The panel opened again reads the order lines (qty_draft never set by Finish) and what each line has in
// stock, and seeds its boxes exactly as ReceivePanel does: receiveSeed(lines, await bookedOnOrder(...)).
const reopen = async (db) => {
  const rows = db.tables.po_lines.filter((l) => l.po_id === 'po-1').map((l) => ({ ...l }));
  const booked = await bookedOnOrder('po-1', 'loc-1', rows);
  return { rows, got: receiveSeed(rows, booked.packs, booked.prices) };
};
const lineFigures = (db) => db.tables.po_lines.filter((l) => l.po_id === 'po-1').map((l) => [l.description, l.qty_received]);
const onOrderNow = (db) => outstandingOnOrder(db.tables.purchase_orders.map((p) => ({
  id: p.id, status: p.status, createdAt: '2026-12-15',
  lines: db.tables.po_lines.filter((l) => l.po_id === p.id).map((l) => ({ inventoryItemId: l.inventory_item_id, qtyPacks: l.qty_packs, qtyReceived: l.qty_received, packQty: l.pack_qty, innerQty: l.inner_qty, innerUnit: l.inner_unit })),
})), { milk: { baseUnit: 'l' }, flour: { baseUnit: 'kg' } }).byItem;

test('reopened after a line did not save: the line that saved keeps its packs, no balance order for goods in stock', async () => {
  const fail = { 'po_lines:update': flourLine };
  const db = (globalThis.__fakeDb = fakeDb(order(), fail));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  const first = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '2', price: '9' } }));
  assert.equal(first.error?.stockBooked, true);
  delete fail['po_lines:update'];
  // the panel is closed and opened again: Milk saved, Flour is found by its stock key; both start booked, locked
  const { rows, got } = await reopen(db);
  assert.deepEqual(got, { 'l-milk': { qty: '3', price: '4', booked: true }, 'l-flour': { qty: '2', price: '9', booked: true } }, 'never 0 for a line that came');
  const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(rows, got));
  assert.equal(r.error, null);
  assert.deepEqual(lineFigures(db), [['Milk', 3], ['Flour', 2]]);
  const po = db.tables.purchase_orders.find((p) => p.id === 'po-1');
  assert.deepEqual([po.status, po.subtotal], ['RECEIVED', 30], 'the order total is what came');
  assert.equal(db.tables.purchase_orders.length, 1, 'no balance order: nothing is short');
  assert.deepEqual(onHand(db), { milk: 3, flour: 32 }, 'booked once');
  assert.deepEqual(onOrderNow(db), {}, 'nothing counts as on order');
  assert.equal(receivedWords(r.data), 'Received into stock.');
});

test('reopened after the order did not close: both lines keep their packs; the order total is right', async () => {
  const fail = { 'purchase_orders:update': () => 'error' };
  const db = (globalThis.__fakeDb = fakeDb(order(), fail));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  const first = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '1', price: '9' } }));
  assert.equal(first.error?.stockBooked, true);
  delete fail['purchase_orders:update'];
  const { rows, got } = await reopen(db);
  assert.deepEqual([got['l-milk'], got['l-flour']], [{ qty: '3', price: '4', booked: true }, { qty: '1', price: '9', booked: true }]);
  const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(rows, got));
  assert.equal(r.error, null);
  assert.deepEqual(lineFigures(db), [['Milk', 3], ['Flour', 1]]);
  assert.equal(db.tables.purchase_orders.find((p) => p.id === 'po-1').subtotal, 21);
  const bal = db.tables.purchase_orders.filter((p) => p.reference === 'PO-1 balance');
  assert.equal(bal.length, 1, 'one balance order, for the flour still to come only');
  assert.deepEqual(db.tables.po_lines.filter((l) => l.po_id === bal[0].id).map((l) => [l.description, l.qty_packs]), [['Flour', 1]]);
  assert.deepEqual(onHand(db), { milk: 3, flour: 16 });
  assert.deepEqual(onOrderNow(db), { flour: 16 });
});

test('the Ops tablet Accept booked the stock, then Back Office finishes it: nothing comes back as 0 received', async () => {
  const fail = { 'po_lines:update': flourLine };
  const db = (globalThis.__fakeDb = fakeDb({ ...order(), deliveries: [] }, fail));
  const first = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 4, accept: true, operatorName: 'Sam' }, 'loc-1');
  assert.equal(first.error?.stockBooked, true);
  delete fail['po_lines:update'];
  const { rows, got } = await reopen(db);
  assert.deepEqual([got['l-milk'].qty, got['l-flour'].qty, got['l-milk'].booked, got['l-flour'].booked], ['3', '2', true, true]);
  const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(rows, got));
  assert.equal(r.error, null);
  assert.deepEqual(lineFigures(db), [['Milk', 3], ['Flour', 2]]);
  assert.equal(db.tables.purchase_orders.length, 1, 'no balance order');
  assert.deepEqual(onHand(db), { milk: 3, flour: 32 });
});

test('a changed figure never changes a booked line: the order keeps what the stock holds, and the words say so', async () => {
  const fail = { 'po_lines:update': (rows) => (rows.some((r) => r.id === 'l-milk') ? 'error' : null) };
  const db = (globalThis.__fakeDb = fakeDb(order(), fail));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  const first = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '2', price: '9' } }));
  assert.equal(first.error?.stockBooked, true);
  delete fail['po_lines:update'];
  // a screen that could not read the stock (or an older one) shows Milk as still to come; 2 is typed, and 0 for Flour
  const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '2', price: '5' }, 'l-flour': { qty: '0', price: '9' } }));
  assert.equal(r.error, null);
  assert.deepEqual(lineFigures(db), [['Milk', 3], ['Flour', 2]], 'Milk: the 3 packs booked (found by its key); Flour: its saved 2');
  assert.equal(db.tables.po_lines.find((l) => l.id === 'l-milk').unit_price, 4, 'a line whose order line never saved keeps the price it was booked at, not the 5 sent now');
  assert.equal(db.tables.purchase_orders.length, 1, 'no balance order for goods in stock');
  assert.deepEqual(onHand(db), { milk: 3, flour: 32 });
  assert.deepEqual(r.data.keptBooked, ['Milk', 'Flour']);
  assert.equal(receivedWords(r.data), 'Received into stock. Milk and Flour were already booked into stock, so they keep the packs and price booked then.');
  assert.doesNotMatch(receivedWords(r.data), /[–—]|\btill\b/i);
});

test('a balance order whose lines do not save leaves no empty SENT order behind (the budget never counts it)', async () => {
  const db = (globalThis.__fakeDb = fakeDb(order(), { 'po_lines:insert': () => 'error' }));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '1', price: '9' } }));
  assert.equal(r.error, null);
  assert.deepEqual([r.data.balanceFailed, r.data.balancePoId], [1, null]);
  assert.deepEqual(db.tables.purchase_orders.map((p) => [p.reference, p.status]), [['PO-1', 'RECEIVED']], 'only the received order: no SENT balance order with no lines');
  // the spend the budget counts (SENT, PARTIAL, RECEIVED subtotals) is what came, nothing more
  assert.equal(db.tables.purchase_orders.filter((p) => ['SENT', 'PARTIAL', 'RECEIVED'].includes(p.status)).reduce((s, p) => s + (Number(p.subtotal) || 0), 0), 21);
  assert.equal(receivedWords(r.data), 'Received into stock. The balance order for 1 short line could not be made, so it is not on order. Order it on the Order pad.');
  // an earlier balance order with the same reference that has lines is never taken away
  const db2 = (globalThis.__fakeDb = fakeDb({ ...order(), purchase_orders: [...order().purchase_orders, { id: 'po-old', location_id: 'loc-1', supplier_id: 'sup-1', reference: 'PO-1 balance', status: 'SENT' }],
    po_lines: [...order().po_lines, { id: 'l-old', location_id: 'loc-1', po_id: 'po-old', inventory_item_id: 'milk', description: 'Milk', qty_packs: 1, pack_qty: 1, inner_qty: 1, inner_unit: 'l', unit_price: 4, qty_received: 0 }] },
  { 'po_lines:insert': () => 'error' }));
  const lines2 = db2.tables.po_lines.filter((l) => l.po_id === 'po-1').map((l) => ({ ...l }));
  await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines2, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '1', price: '9' } }));
  assert.deepEqual(db2.tables.purchase_orders.filter((p) => p.reference === 'PO-1 balance').map((p) => p.id), ['po-old']);
});

test('the receive panel and the phone keep the booked figures (source)', () => {
  const panel = fs.readFileSync(new URL('../../backoffice/sections/purchasing/ReceivePanel.jsx', import.meta.url), 'utf8');
  assert.match(panel, /const receipts = retry \|\| receiptsOf\(lines, got, asked\);/, 'Finish again sends exactly the receipts of the try whose stock was booked');
  assert.match(panel, /if \(e\) \{ if \(e\.stockBooked\) setRetry\(receipts\); setError\(e\); return; \}/);
  assert.equal((panel.match(/disabled=\{fixed\(l\.id\)\}/g) || []).length, 2, 'the packs and the price box are locked');
  assert.match(panel, /const booked = r\.error \? \{ packs: \{\}, prices: \{\} \} : await bookedOnOrder\(po\.po_id, loc, r\.data \|\| \[\]\);/);
  assert.match(panel, /setGot\(receiveSeed\(r\.data, booked\.packs, booked\.prices\)\);/);
  const phone = fs.readFileSync(new URL('../../surfaces/manager/ManagerKitchen.jsx', import.meta.url), 'utf8');
  assert.match(phone, /setRecv\(sent\[d\.id\] \? recvFromReceipts\(sent\[d\.id\], d\.orderLines\) : phoneReceiveSeed\(d\.orderLines\)\);/);
  assert.match(phone, /const receipts = sent\[d\.id\] \|\| \(d\.orderLines \|\| \[\]\)\.map/);
  assert.match(phone, /setSent\(\(m\) => \(\{ \.\.\.m, \[d\.id\]: receipts \}\)\);/);
  assert.match(phone, /\{stepBtn\(\(\) => stepRecv\(l, -1\), '−', locked\)\}/);
  assert.match(phone, /\{numInput\(rv\.qtyPacks, \(v\) => setRecvLine\(l\.id, 'qtyPacks', v\), 56, \{\}, locked\)\}/);
  assert.match(phone, /accepted: \['Not finished', 'var\(--orn\)'\]/, 'an open order whose stock is booked never says Arrived');
  assert.doesNotMatch(phone, /outstandingOf\(l\), unitPrice: l\.unitPrice/, 'never seeded with what is still to come for a booked line');
  const ops = fs.readFileSync(new URL('../../surfaces/OperationsSurface.jsx', import.meta.url), 'utf8');
  assert.match(ops, /<Pill state="due">Not finished: press Accept<\/Pill>/);
  assert.match(ops, /d\.delivery\.status === 'pending' \|\| d\.delivery\.status === 'accepted'\)\.length/, 'the home badge counts it');
});

// ── 15 Dec 2026 (review, round 2) ───────────────────────────────────────────────────────────────────
const balanceLines = (db) => {
  const bal = db.tables.purchase_orders.filter((p) => p.reference === 'PO-1 balance');
  return bal.map((b) => db.tables.po_lines.filter((l) => l.po_id === b.id).map((l) => [l.description, l.qty_packs]));
};
const { orderClosedWords } = await import('./receiveRules.js');

test('reopened after the order did not close: a line counted as none stays at 0, locked, and goes on the balance order', async () => {
  const fail = { 'purchase_orders:update': () => 'error' };
  const db = (globalThis.__fakeDb = fakeDb(order(), fail));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  // Milk 3 of 3, Flour none of 2; the order does not close
  const first = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '0', price: '9' } }));
  assert.equal(first.error?.stockBooked, true);
  assert.deepEqual(onHand(db), { milk: 3 });
  delete fail['purchase_orders:update'];
  // the panel opened afresh: Flour starts at 0, locked (it used to start at the 2 still to come, unlocked)
  const { rows, got } = await reopen(db);
  assert.deepEqual(got, { 'l-milk': { qty: '3', price: '4', booked: true }, 'l-flour': { qty: '0', price: '9', booked: true, held: true } });
  const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(rows, got));
  assert.equal(r.error, null);
  assert.deepEqual(onHand(db), { milk: 3 }, 'no flour that never came is booked');
  assert.deepEqual(lineFigures(db), [['Milk', 3], ['Flour', 0]]);
  const po = db.tables.purchase_orders.find((p) => p.id === 'po-1');
  assert.deepEqual([po.status, po.subtotal], ['RECEIVED', 12]);
  assert.deepEqual(balanceLines(db), [[['Flour', 2]]], 'the flour is still on order');
  // a screen that could not read the stock (or an older one) sends 2 for Flour anyway: it stays at 0, and the words say so
  const db2 = (globalThis.__fakeDb = fakeDb(order(), { 'purchase_orders:update': () => 'error' }));
  await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(db2.tables.po_lines.map((l) => ({ ...l })), { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '0', price: '9' } }));
  delete db2.fail['purchase_orders:update'];
  const r2 = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(db2.tables.po_lines.map((l) => ({ ...l })), { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '2', price: '9' } }));
  assert.equal(r2.error, null);
  assert.deepEqual(onHand(db2), { milk: 3 });
  assert.deepEqual(r2.data.keptHeld, ['Flour']);
  assert.equal(receivedWords(r2.data), 'Received. 1 short line moved to a balance order. Flour was counted as none when the rest was booked into stock, so it stays at 0 packs.');
});

test('the Ops tablet Accept after a Back Office Finish that did not close: what was counted, never the rest in full; short lines on a balance order', async () => {
  const fail = { 'purchase_orders:update': () => 'error' };
  const db = (globalThis.__fakeDb = fakeDb({ ...order(), deliveries: [] }, fail));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  // Back Office counted Milk 2 of 3 and Flour none of 2; the order did not close (no goods in record: the tablet shows Check)
  const first = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '2', price: '4' }, 'l-flour': { qty: '0', price: '9' } }));
  assert.equal(first.error?.stockBooked, true);
  delete fail['purchase_orders:update'];
  const acc = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 4, accept: true, operatorName: 'Sam' }, 'loc-1');
  assert.equal(acc.error, null);
  assert.deepEqual(onHand(db), { milk: 2 }, 'it used to book flour 32 kg that never came');
  assert.deepEqual(lineFigures(db), [['Milk', 2], ['Flour', 0]]);
  const po = db.tables.purchase_orders.find((p) => p.id === 'po-1');
  assert.deepEqual([po.status, po.subtotal], ['RECEIVED', 8], 'the order total is what came');
  assert.deepEqual(balanceLines(db), [[['Milk', 1], ['Flour', 2]]], 'the short milk and the flour stay on order');
  assert.equal(db.rpcs.filter((x) => x.name === 'stock_receive').length, 1, 'nothing booked twice');
});

test('the Ops tablet Accept of the phone\'s accepted record: the line counted as none is not booked; a short line gets its balance order', async () => {
  // the state the phone's po.receive leaves when the stock is booked but the order did not close:
  // Milk 3 saved with its movement, Flour saved as 0, the goods in record accepted, the order still SENT
  const state = order();
  state.po_lines[0].qty_received = 3;
  state.stock_movements = [{ id: 'mv-p', location_id: 'loc-1', idempotency_key: 'po:po-1:l-milk', inventory_item_id: 'milk', qty_base: 3, unit_cost: 4 }];
  state.deliveries = [{ id: 'del-phone', location_id: 'loc-1', po_id: 'po-1', status: 'accepted', temperature_c: 4, in_range: true }];
  const db = (globalThis.__fakeDb = fakeDb(state));
  const acc = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 4, accept: true, deliveryId: 'del-phone' }, 'loc-1');
  assert.equal(acc.error, null);
  assert.equal(acc.data.deliveryId, 'del-phone', 'the same goods in record');
  assert.deepEqual(onHand(db), { milk: 3 }, 'no flour booked');
  assert.deepEqual(lineFigures(db), [['Milk', 3], ['Flour', 0]]);
  assert.deepEqual(balanceLines(db), [[['Flour', 2]]]);
  assert.equal(db.rpcs.filter((x) => x.name === 'stock_receive').length, 0, 'nothing sent to the stock call');
  // Flour 1 of 2 booked by the first try: the tablet makes the balance order the Back Office would
  const state2 = order();
  state2.po_lines[0].qty_received = 3; state2.po_lines[1].qty_received = 1;
  state2.stock_movements = [
    { id: 'mv-1', location_id: 'loc-1', idempotency_key: 'po:po-1:l-milk', inventory_item_id: 'milk', qty_base: 3, unit_cost: 4 },
    { id: 'mv-2', location_id: 'loc-1', idempotency_key: 'po:po-1:l-flour', inventory_item_id: 'flour', qty_base: 16, unit_cost: 0.5625 },
  ];
  state2.deliveries = [];
  const db2 = (globalThis.__fakeDb = fakeDb(state2));
  const acc2 = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 4, accept: true }, 'loc-1');
  assert.equal(acc2.error, null);
  assert.deepEqual(db2.tables.purchase_orders.map((p) => [p.reference, p.status]), [['PO-1', 'RECEIVED'], ['PO-1 balance', 'SENT']], 'the balance order is no longer lost');
  assert.deepEqual(balanceLines(db2), [[['Flour', 1]]]);
  assert.deepEqual(onHand(db2), { milk: 3, flour: 16 });
});

test('the Ops tablet finishing an earlier try leaves the packs asked as not coming off the balance order', async () => {
  const state = order();
  state.po_lines[0].qty_received = 3;
  state.stock_movements = [{ id: 'mv-p', location_id: 'loc-1', idempotency_key: 'po:po-1:l-milk', inventory_item_id: 'milk', qty_base: 3, unit_cost: 4 }];
  state.stock_credit_requests = [{ id: 'cr-1', location_id: 'loc-1', po_id: 'po-1', reason: 'not_coming', stock_credit_request_lines: [{ inventory_item_id: 'flour', description: 'Flour', qty: 2 }] }];
  const db = (globalThis.__fakeDb = fakeDb(state));
  const r = await receivePurchaseOrder('po-1', 'loc-1', null, { again: 'Accept' });
  assert.equal(r.error, null);
  assert.deepEqual([r.data.shortedCount, r.data.notComingCount, r.data.balancePoId], [0, 1, null]);
  assert.deepEqual(db.tables.purchase_orders.map((p) => p.reference), ['PO-1'], 'no balance order for flour the supplier said is not coming');
});

test('reopened after a line did not save: a line booked by its stock key keeps the price it was booked at', async () => {
  const fail = { 'po_lines:update': flourLine };
  const db = (globalThis.__fakeDb = fakeDb(order(), fail));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  // Flour came at 11 a pack (the order said 9); its order line does not save
  const first = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '2', price: '11' } }));
  assert.equal(first.error?.stockBooked, true);
  assert.equal(db.tables.po_lines.find((l) => l.id === 'l-flour').unit_price, 9, 'the order line still has the order price');
  delete fail['po_lines:update'];
  const { rows, got } = await reopen(db);
  assert.deepEqual(got['l-flour'], { qty: '2', price: '11', booked: true }, 'it used to start (locked) at the order price 9');
  const r = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(rows, got));
  assert.equal(r.error, null);
  assert.equal(db.tables.po_lines.find((l) => l.id === 'l-flour').unit_price, 11);
  assert.equal(db.tables.purchase_orders.find((p) => p.id === 'po-1').subtotal, 34, '3 x 4 + 2 x 11, as the stock was booked');
  assert.equal(r.data.keptBooked, undefined, 'the figures sent are the figures kept');
  // the Ops tablet finishing the same first try writes the booked price too
  const fail3 = { 'po_lines:update': flourLine };
  const db3 = (globalThis.__fakeDb = fakeDb({ ...order(), deliveries: [] }, fail3));
  await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(db3.tables.po_lines.map((l) => ({ ...l })), { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '2', price: '11' } }));
  delete fail3['po_lines:update'];
  const acc = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 4, accept: true }, 'loc-1');
  assert.equal(acc.error, null);
  assert.equal(db3.tables.po_lines.find((l) => l.id === 'l-flour').unit_price, 11);
  assert.equal(db3.tables.purchase_orders.find((p) => p.id === 'po-1').subtotal, 34);
});

test('an order received already is never received again: a stale panel and a stale tablet are refused, no second balance order', async () => {
  const db = (globalThis.__fakeDb = fakeDb({ ...order(), deliveries: [] }));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  // panel B receives Milk 3 and Flour 1 of 2: one balance order for 1 flour
  const b = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '1', price: '9' } }));
  assert.equal(b.error, null);
  const before = JSON.stringify(db.tables);
  // an older panel A, still at its first figures, presses Finish
  const a = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '2', price: '9' } }));
  assert.equal(a.error?.message, 'This order was received already. Nothing was booked.');
  assert.equal(a.error.message, orderClosedWords('RECEIVED'));
  // the tablet's stale row: refused before any goods in record is written
  const t = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 4, accept: true }, 'loc-1');
  assert.equal(t.error?.message, 'This order was received already. Nothing was booked.');
  assert.equal(JSON.stringify(db.tables), before, 'nothing written by either');
  assert.deepEqual(balanceLines(db), [[['Flour', 1]]], 'one balance order');
  assert.deepEqual(onOrderNow(db), { flour: 16 }, 'never 32 kg');
  // a cancelled order: the same
  const db2 = (globalThis.__fakeDb = fakeDb(order()));
  db2.tables.purchase_orders[0].status = 'CANCELLED';
  const c = await receivePurchaseOrder('po-1', 'loc-1');
  assert.equal(c.error?.message, 'This order was cancelled. Nothing was booked.');
  assert.deepEqual(db2.rpcs, []);
});

test('the Ops tablet check screen for a Not finished order: no temperature asked again, no advice to reject, words say why (source)', () => {
  const ops = fs.readFileSync(new URL('../../surfaces/OperationsSurface.jsx', import.meta.url), 'utf8');
  const screen = ops.slice(ops.indexOf('function DeliveryCheck('), ops.indexOf('function DeliveryCheck(') + 9000);
  // 16 Dec 2026 (round 3): notFinished is an accepted record (bookedId) or an order part booked with none
  // (row.partBooked: a Back Office Finish writes no record)
  assert.match(screen, /if \(!notFinished && tempC == null\) \{ setErr\('Enter the delivery temperature'\); return; \}/);
  assert.match(screen, /temperatureC: notFinished \? keptC : tempC,/);
  assert.match(screen, /const overTemp = !notFinished && tempC != null && tempC > rejectAboveC;/);
  assert.match(screen, /\{notFinished \? \(\s*<div[^>]*>\s*<div[^>]*>\{NOT_FINISHED_ACCEPT_WORDS\}<\/div>/);
  assert.match(screen, /disabled=\{busy \|\| \(!notFinished && tempC == null\)\}/);
  assert.match(screen, /\{notFinished \? \(kept \? NOT_FINISHED_FOOTER : NOT_FINISHED_NO_READING_FOOTER\) : 'Accept receives the PO into stock\. Reject posts no stock\.'\}/);
  assert.doesNotMatch(screen, /Recommend REJECT —/, 'no em dash');
});

test('the Not finished words on the tablet: plain, no dash, never "till"', async () => {
  const { NOT_FINISHED_ACCEPT_WORDS, NOT_FINISHED_FOOTER, NOT_FINISHED_NO_READING_FOOTER } = await import('../ops/data.js');
  for (const w of [NOT_FINISHED_ACCEPT_WORDS, NOT_FINISHED_FOOTER, NOT_FINISHED_NO_READING_FOOTER, orderClosedWords('RECEIVED')]) assert.doesNotMatch(w, /[–—]|\btill\b/i, w);
  assert.match(NOT_FINISHED_ACCEPT_WORDS, /booked into stock, but the order is not finished/);
});

// -- 16 Dec 2026 (review, round 3) --

test('the Ops tablet cannot turn away an order a Back Office Finish part booked (no goods in record); it lists it as Not finished', async () => {
  const fail = { 'purchase_orders:update': () => 'error' };
  const db = (globalThis.__fakeDb = fakeDb({ ...order(), deliveries: [] }, fail));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  // Back Office counted Milk 2 of 3 and Flour none of 2; the order did not close; Back Office writes no goods in record
  const first = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '2', price: '4' }, 'l-flour': { qty: '0', price: '9' } }));
  assert.equal(first.error?.stockBooked, true);
  assert.equal(db.tables.deliveries.length, 0);
  delete fail['purchase_orders:update'];
  // the list marks it (it showed Check, with the keypad and Reject)
  const part = await partBookedOpenOrders('loc-1', db.tables.purchase_orders.map((p) => ({ ...p, lines: db.tables.po_lines.filter((l) => l.po_id === p.id) })));
  assert.deepEqual([...part], ['po-1']);
  const rej = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 12, accept: false }, 'loc-1');
  assert.equal(rej.error?.message, BOOKED_NOT_REJECTED);
  assert.equal(db.tables.deliveries.length, 0, 'no rejected goods in record for goods in stock');
  assert.deepEqual(onHand(db), { milk: 2 });
  assert.equal(db.tables.purchase_orders.find((p) => p.id === 'po-1').status, 'SENT');
  // Accept finishes it, with no reading (none is asked)
  const acc = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: null, accept: true }, 'loc-1');
  assert.equal(acc.error, null);
  assert.equal(db.tables.purchase_orders.find((p) => p.id === 'po-1').status, 'RECEIVED');
  assert.deepEqual(onHand(db), { milk: 2 }, 'nothing booked twice, no flour that never came');
});

test('a line booked by its stock key alone (its order line did not save) makes the order part booked too; an order with nothing booked can still be turned away', async () => {
  const fail = { 'po_lines:update': () => 'error' };
  const db = (globalThis.__fakeDb = fakeDb({ ...order(), deliveries: [] }, fail));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  const first = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '3', price: '4' }, 'l-flour': { qty: '2', price: '9' } }));
  assert.equal(first.error?.stockBooked, true);
  assert.deepEqual(db.tables.po_lines.map((l) => l.qty_received), [0, 0], 'no saved figure: only the stock keys say it is booked');
  delete fail['po_lines:update'];
  const part = await partBookedOpenOrders('loc-1', [{ id: 'po-1', lines: db.tables.po_lines }]);
  assert.equal(part.has('po-1'), true, 'found by its stock movements');
  assert.equal(await orderPartBooked('po-1', 'loc-1'), true);
  const rej = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 12, accept: false }, 'loc-1');
  assert.equal(rej.error?.message, BOOKED_NOT_REJECTED);
  // an order nothing of which is booked: turned away as before
  const db2 = (globalThis.__fakeDb = fakeDb({ ...order(), deliveries: [] }));
  assert.equal(await orderPartBooked('po-1', 'loc-1'), false);
  assert.equal((await partBookedOpenOrders('loc-1', [{ id: 'po-1', lines: db2.tables.po_lines }])).size, 0);
  const ok = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: 12, accept: false, rejectionReason: 'Over 8°C on arrival' }, 'loc-1');
  assert.deepEqual([ok.error, ok.data.status, db2.tables.deliveries[0].status], [null, 'rejected', 'rejected']);
  assert.deepEqual(onHand(db2), {});
});

test('the Ops tablet Accept says a balance order that did not save: checkDelivery hands back what the receive did', async () => {
  const fail = { 'purchase_orders:update': () => 'error' };
  const db = (globalThis.__fakeDb = fakeDb({ ...order(), deliveries: [] }, fail));
  const lines = db.tables.po_lines.map((l) => ({ ...l }));
  const first = await receivePurchaseOrder('po-1', 'loc-1', receiptsOf(lines, { 'l-milk': { qty: '2', price: '4' }, 'l-flour': { qty: '0', price: '9' } }));
  assert.equal(first.error?.stockBooked, true);
  delete fail['purchase_orders:update'];
  // the balance order's lines do not save
  fail['po_lines:insert'] = () => 'error';
  const acc = await checkDelivery({ poId: 'po-1', supplierId: 'sup-1', temperatureC: null, accept: true }, 'loc-1');
  assert.equal(acc.error, null);
  assert.deepEqual([acc.data.status, acc.data.balanceFailed, acc.data.shortedCount], ['accepted', 2, 2], 'it used to be dropped: the tablet said nothing');
  assert.equal(receivedWords(acc.data), 'Received into stock. The balance order for 2 short lines could not be made, so they are not on order. Order them on the Order pad.');
  assert.deepEqual(db.tables.purchase_orders.map((p) => [p.reference, p.status]), [['PO-1', 'RECEIVED']], 'no empty balance order left');
  // the screen keeps those words up until Done is pressed (source)
  const ops = fs.readFileSync(new URL('../../surfaces/OperationsSurface.jsx', import.meta.url), 'utf8');
  assert.match(ops, /if \(receivedTone\(data\) === 'warning'\) \{ showToast\?\.\(words, 'warning', 12000\); setDoneWords\(words\); return; \}/);
  assert.match(ops, />Done<\/button>/);
  assert.match(fs.readFileSync(new URL('../ops/data.js', import.meta.url), 'utf8'), /return \{ data: \{ \.\.\.\(rData \|\| \{\}\), deliveryId: del\.id, status: 'accepted' \}, error: null \};/);
});

test('the Ops list marks a part booked order Not finished, and its check screen asks no reading (source)', () => {
  const ops = fs.readFileSync(new URL('../../surfaces/OperationsSurface.jsx', import.meta.url), 'utf8');
  assert.match(ops, /\{delivery\?\.status === 'accepted' \|\| partBooked \? <Pill state="due">Not finished: press Accept<\/Pill>/);
  assert.match(ops, /onClick=\{\(\) => setActive\(\{ po, delivery, partBooked \}\)\}/);
  const data = fs.readFileSync(new URL('../ops/data.js', import.meta.url), 'utf8');
  assert.match(data, /partBooked: part\.has\(String\(po\.id\)\)/);
  assert.match(data, /if \(!del && !accept && poId && await orderPartBooked\(poId, locationId\)\) return \{ data: null, error: new Error\(BOOKED_NOT_REJECTED\) \};/);
});

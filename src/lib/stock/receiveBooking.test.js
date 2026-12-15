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
      mv.push({ id: `mv-${++seq}`, location_id: args.p_location_id, idempotency_key: l.key, inventory_item_id: l.item_id, qty_base: l.qty_base, movement_type: 'PURCHASE_RECEIPT' });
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

const { receivePurchaseOrder, bookedOnOrder } = await import('./purchasing.js');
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
  assert.match(ops, /disabled=\{busy \|\| !!bookedId\}/);
  assert.match(ops, /deliveryId: bookedId,/);
});

// ── 15 Dec 2026 (review): Finish again from a screen opened afresh keeps what was booked ───────────
// The panel opened again reads the order lines (qty_draft never set by Finish) and what each line has in
// stock, and seeds its boxes exactly as ReceivePanel does: receiveSeed(lines, await bookedOnOrder(...)).
const reopen = async (db) => {
  const rows = db.tables.po_lines.filter((l) => l.po_id === 'po-1').map((l) => ({ ...l }));
  return { rows, got: receiveSeed(rows, await bookedOnOrder('po-1', 'loc-1', rows)) };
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
  assert.equal(db.tables.po_lines.find((l) => l.id === 'l-milk').unit_price, 5, 'a line whose order line never saved takes the price sent now');
  assert.equal(db.tables.purchase_orders.length, 1, 'no balance order for goods in stock');
  assert.deepEqual(onHand(db), { milk: 3, flour: 32 });
  assert.deepEqual(r.data.keptBooked, ['Milk', 'Flour']);
  assert.equal(receivedWords(r.data), 'Received into stock. Milk and Flour were already booked into stock, so they keep the packs booked then.');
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
  assert.match(panel, /const booked = r\.error \? \{\} : await bookedOnOrder\(po\.po_id, loc, r\.data \|\| \[\]\);/);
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

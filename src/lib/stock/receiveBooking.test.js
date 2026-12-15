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
    if (this.op === 'update') {
      // JSON on the wire, as supabase-js sends it: NaN becomes null, and a NOT NULL column refuses it
      const p = JSON.parse(JSON.stringify(this.payload));
      if (this.table === 'po_lines' && 'unit_price' in p && p.unit_price === null) return { data: null, error: { message: 'null value in column "unit_price"' } };
      t.filter(hit).forEach((r) => Object.assign(r, p));
      return { data: null, error: null };
    }
    if (this.op === 'delete') { this.db.tables[this.table] = t.filter((r) => !hit(r)); return { data: null, error: null }; }
    const rows = (Array.isArray(this.payload) ? this.payload : [this.payload]).map((r) => ({ id: r.id || `${this.table}-${++seq}`, created_at: 'now', ...JSON.parse(JSON.stringify(r)) }));
    for (const r of rows) { const at = t.findIndex((x) => x.id === r.id); if (at >= 0) t[at] = { ...t[at], ...r }; else t.push(r); }
    return { data: this.one ? rows[0] : rows, error: null };
  }
}
function fakeDb(tables) {
  const db = { tables, log: [], rpcs: [] };
  db.from = (t) => new Q(db, t);
  db.rpc = async (name, args) => { db.rpcs.push({ name, args }); return name === 'stock_receive' ? { data: { ok: true }, error: null } : { data: null, error: { message: `Could not find the function ${name}`, code: 'PGRST202' } }; };
  return db;
}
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

const { receivePurchaseOrder } = await import('./purchasing.js');
const { receiptsOf, askedByLine, receivedWords } = await import('./receiveRules.js');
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

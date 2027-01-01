// node --test: the Drop 0 edge functions run for real against a stand in database (v5.11.84, multi
// site stock Drop 0, plan 6.2, 4.23, 7.3 step 15 and 9.6). Each index.ts is loaded as it ships: its
// types are stripped by node, the Supabase client import becomes a stand in that answers from plain
// rows, and Deno.serve hands the handler to the test. So the reach rules, the staff PIN rule, the
// stock only snapshot, the nightly run and the venue clock hook are proven by the code that deploys,
// not by reading it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stripTypeScriptTypes } from 'node:module';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const ENV = {
  SUPABASE_URL: 'https://ops.test', SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  PLATFORM_SUPABASE_URL: 'https://platform.test', PLATFORM_SUPABASE_SERVICE_ROLE_KEY: 'platform-key',
};

// -- a stand in for supabase-js: enough of the query builder for these functions --
// fail (round 3, 14 Dec 2026): { 'table:op': (rows, payload) => 'error' | 'zero' | null } refuses a write, as a
// lock timeout ('error') or a fence that writes no row ('zero') would.
function makeDb({ tables = {}, users = {}, rpc = {}, fail = {} } = {}) {
  const log = [];
  let seq = 0;
  const T = (name) => (tables[name] ||= []);
  function from(table) {
    const st = { op: 'select', filters: [], payload: null, range: null, limit: null, head: false, single: null };
    const match = (r) => st.filters.every(([op, k, v]) => {
      const x = r[k];
      if (op === 'eq') return x === v;
      if (op === 'neq') return x !== v;
      if (op === 'in') return v.includes(x);
      if (op === 'is') return v === null ? x == null : x === v;
      if (op === 'notis') return v === null ? x != null : x !== v;
      if (op === 'gte') return x >= v;
      if (op === 'lt') return x < v;
      if (op === 'like') return String(x ?? '').startsWith(String(v).replace(/%$/, ''));
      return true;
    });
    const run = () => {
      log.push({ table, op: st.op, filters: st.filters.slice(), payload: st.payload });
      const refuse = st.op === 'select' ? null : fail[`${table}:${st.op}`]?.(st.op === 'insert' ? [] : T(table).filter(match), st.payload);
      if (refuse === 'error') return { data: null, error: { message: 'canceling statement due to lock timeout' } };
      if (refuse === 'zero') return { data: [], error: null };
      if (st.op === 'insert') {
        const list = (Array.isArray(st.payload) ? st.payload : [st.payload]).map((p) => ({ id: p.id || `${table}-${++seq}`, ...p }));
        T(table).push(...list);
        return { data: st.single || !Array.isArray(st.payload) ? list[0] : list, error: null };
      }
      let rows = T(table).filter(match);
      if (st.op === 'update') { rows.forEach((r) => Object.assign(r, st.payload)); return { data: rows, error: null }; }
      if (st.op === 'delete') { tables[table] = T(table).filter((r) => !rows.includes(r)); return { data: rows, error: null }; }
      if (st.head) return { data: null, count: rows.length, error: null };
      if (st.range) rows = rows.slice(st.range[0], st.range[1] + 1);
      if (st.limit != null) rows = rows.slice(0, st.limit);
      if (st.single === 'maybe') return { data: rows[0] || null, error: null };
      if (st.single === 'one') return rows[0] ? { data: rows[0], error: null } : { data: null, error: { message: 'no rows' } };
      return { data: rows, error: null };
    };
    const q = {
      select(cols, opts) { if (st.op === 'select') { st.cols = cols; if (opts?.head) st.head = true; } return q; },
      insert(p) { st.op = 'insert'; st.payload = p; return q; },
      update(p) { st.op = 'update'; st.payload = p; return q; },
      delete() { st.op = 'delete'; return q; },
      eq(k, v) { st.filters.push(['eq', k, v]); return q; },
      neq(k, v) { st.filters.push(['neq', k, v]); return q; },
      in(k, v) { st.filters.push(['in', k, v]); return q; },
      is(k, v) { st.filters.push(['is', k, v]); return q; },
      not(k, op, v) { if (op === 'is') st.filters.push(['notis', k, v]); return q; },
      gte(k, v) { st.filters.push(['gte', k, v]); return q; },
      lt(k, v) { st.filters.push(['lt', k, v]); return q; },
      like(k, v) { st.filters.push(['like', k, v]); return q; },
      order() { return q; },
      limit(n) { st.limit = n; return q; },
      range(a, b) { st.range = [a, b]; return q; },
      maybeSingle() { st.single = 'maybe'; return Promise.resolve(run()); },
      single() { st.single = 'one'; return Promise.resolve(run()); },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    return q;
  }
  return {
    log, tables,
    auth: { getUser: async (token) => ({ data: { user: users[token] || null }, error: users[token] ? null : { message: 'invalid JWT' } }) },
    from,
    rpc: async (name, args) => {
      log.push({ rpc: name, args });
      const f = rpc[name];
      return f ? f(args) : { data: null, error: { code: 'PGRST202', message: `Could not find the function public.${name}` } };
    },
    storage: { from: () => ({ upload: async () => ({ error: null }) }) },
  };
}

const dbs = {};
globalThis.__edgeTest = {
  createClient: (url) => new Proxy({}, { get: (_t, prop) => (dbs[url] || dbs[ENV.SUPABASE_URL])[prop] }),
};

// Load supabase/functions/<fn>/index.ts as it ships and hand back its Deno.serve handler.
async function loadEdge(fn) {
  const file = path.join(ROOT, 'supabase/functions', fn, 'index.ts');
  let src = fs.readFileSync(file, 'utf8');
  src = src.replace("import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';", 'const createClient = (...a) => globalThis.__edgeTest.createClient(...a);');
  src = src.replace("import { secondStepRefusal } from '../_shared/second-step.ts';", 'const secondStepRefusal = async () => null;');
  src = src.replace(/from '(\.\.?\/[^']+)'/g, (_m, rel) => `from '${pathToFileURL(path.resolve(path.dirname(file), rel)).href}'`);
  assert.doesNotMatch(src, /from 'https:/, `${fn}: an import the test cannot stand in for`);
  const out = path.join(os.tmpdir(), `edge-${fn}-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(out, stripTypeScriptTypes(src, { mode: 'strip' }));
  let handler = null;
  globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { handler = h; } };
  try { await import(pathToFileURL(out).href); } finally { fs.rmSync(out, { force: true }); }
  assert.equal(typeof handler, 'function', `${fn}: Deno.serve was not called`);
  return handler;
}

const post = (handler, body, { token = null, headers = {} } = {}) => handler(new Request('https://ops.test/functions/v1/x', {
  method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: JSON.stringify(body),
}));
const answer = async (res) => ({ status: res.status, body: await res.json() });

// -- the company (synthetic ids and neutral words only: the repo is public) --
const A = 'a0000000-0000-4000-8000-00000000000a';
const B = 'b0000000-0000-4000-8000-00000000000b';
const L1 = '10000000-0000-4000-8000-000000000001';   // company A
const L2 = '20000000-0000-4000-8000-000000000002';   // company B
const ITEM = '30000000-0000-4000-8000-000000000003';
const COUNT = '40000000-0000-4000-8000-000000000004';
const COUNT_B = '40000000-0000-4000-8000-0000000000b4';
const STAFF = '50000000-0000-4000-8000-000000000005';
const MANAGER_STAFF = '50000000-0000-4000-8000-000000000006';

const USERS = {
  'tok-all': { id: 'u-all' },                         // Stock control all in company A, linked nowhere
  'tok-owner': { id: 'u-owner' },                     // owner of company A, linked nowhere
  'tok-linked': { id: 'u-linked' },                   // manager linked to L1
  'tok-other': { id: 'u-other' },                     // Stock control all in company B
  'tok-dev': { id: 'u-dev', is_anonymous: true },     // a Manager phone paired to L1
  'tok-anon': { id: 'u-anon', is_anonymous: true },   // a customer or till session
};

function opsTables() {
  return {
    locations: [{ id: L1, org_id: A, timezone: 'Europe/London', name: 'Site One' }, { id: L2, org_id: B, timezone: 'America/Los_Angeles', name: 'Site Two' }],
    user_profiles: [
      { id: 'u-all', role: 'manager', org_id: A, stock_control: 'all', full_name: 'Stock Lead' },
      { id: 'u-owner', role: 'owner', org_id: A, stock_control: null, full_name: 'Company Owner' },
      { id: 'u-linked', role: 'manager', org_id: A, stock_control: null, full_name: 'Site Manager' },
      { id: 'u-other', role: 'manager', org_id: B, stock_control: 'all', full_name: 'Other Lead' },
    ],
    user_locations: [{ user_id: 'u-linked', location_id: L1 }],
    ops_devices: [{ id: 'd1', device_uid: 'u-dev', location_id: L1, active: true, claimed_at: '2026-10-01T00:00:00Z' }],
    staff_members: [
      { id: STAFF, location_id: L1, pin: '1111', role: 'staff', name: 'Floor Staff', active: true, permissions: [] },
      { id: MANAGER_STAFF, location_id: L1, pin: '2222', role: 'manager', name: 'Duty Manager', active: true, permissions: [] },
    ],
    stock_counts: [
      { id: COUNT, location_id: L1, status: 'DRAFT', storage_area: 'all', started_at: '2026-10-20T07:00:00Z', name: 'Phone count: whole venue' },
      { id: COUNT_B, location_id: L2, status: 'DRAFT', storage_area: 'all', started_at: '2026-10-20T07:00:00Z', name: 'Phone count: whole venue' },
    ],
    inventory_items: [{ id: ITEM, location_id: L1, name: 'Flour', base_unit: 'g', on_hand: 4, current_cost: 1.5, is_tracked: true, archived_at: null, kind: 'PURCHASED' }],
    stock_count_lines: [],
    wf_timesheets: [],
    wf_time_off: [],
    wf_audit: [],
  };
}

const saveBody = (loc, count) => ({ action: 'stock.count_save', ops_location_id: loc, target_id: count, entries: [{ item_id: ITEM, qty_base: 5, counted_at: new Date().toISOString() }], sent_at: new Date().toISOString() });

let approveFn;
let snapshotFn;
let nightlyFn;
let locationAdminFn;
test('the functions load as they ship', async () => {
  dbs[ENV.SUPABASE_URL] = makeDb({ tables: opsTables(), users: USERS });
  approveFn = await loadEdge('manager-approve');
  snapshotFn = await loadEdge('manager-snapshot');
  nightlyFn = await loadEdge('stock-nightly');
  locationAdminFn = await loadEdge('location-admin');
});

test('manager-approve: a Stock control all login is refused timesheets and time off where it is not linked, and allowed the stock steps', async () => {
  const db = makeDb({ tables: opsTables(), users: USERS });
  dbs[ENV.SUPABASE_URL] = db;
  for (const action of ['timesheet.approve', 'timeoff.decide', 'timesheet.clock_out']) {
    const r = await answer(await post(approveFn, { action, ops_location_id: L1, target_id: 'x', decision: 'approved' }, { token: 'tok-all' }));
    assert.deepEqual([r.status, r.body.error], [403, 'no access to this location'], action);
  }
  const saved = await answer(await post(approveFn, saveBody(L1, COUNT), { token: 'tok-all' }));
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual([saved.body.ok, saved.body.saved], [true, 1]);
  assert.equal(db.tables.stock_count_lines.length, 1);
  // po.raise passes the fence too (it then asks for a supplier)
  const raise = await answer(await post(approveFn, { action: 'po.raise', ops_location_id: L1, lines: [] }, { token: 'tok-all' }));
  assert.deepEqual([raise.status, raise.body.error], [400, 'Pick a supplier for this order']);
  // never in another company
  const other = await answer(await post(approveFn, saveBody(L2, COUNT_B), { token: 'tok-all' }));
  assert.deepEqual([other.status, other.body.error], [403, 'no access to this location']);
  const otherLead = await answer(await post(approveFn, saveBody(L1, COUNT), { token: 'tok-other' }));
  assert.deepEqual([otherLead.status, otherLead.body.error], [403, 'no access to this location'], 'Stock control all in company B reaches nothing in company A');
});

test('manager-approve: the owner of the company reaches every action at an unlinked site (the owner rule); a linked manager as before', async () => {
  const db = makeDb({ tables: opsTables(), users: USERS });
  dbs[ENV.SUPABASE_URL] = db;
  const owner = await answer(await post(approveFn, { action: 'timesheet.approve', ops_location_id: L1, target_id: 'ts-missing' }, { token: 'tok-owner' }));
  assert.deepEqual([owner.status, owner.body.error], [404, 'timesheet not found for this location'], 'past the fence, then the sheet is looked up');
  const linked = await answer(await post(approveFn, { action: 'timeoff.decide', ops_location_id: L1, target_id: 'to-missing', decision: 'approved' }, { token: 'tok-linked' }));
  assert.deepEqual([linked.status, linked.body.error], [404, 'time-off request not found for this location']);
  const anon = await answer(await post(approveFn, saveBody(L1, COUNT), { token: 'tok-anon' }));
  assert.deepEqual([anon.status, anon.body.error], [403, 'no access to this location'], 'a session that is not a paired phone');
});

test('manager-approve: on a paired phone any staff PIN counts and logs waste; only a manager PIN approves, and the PIN holder is stored', async () => {
  const db = makeDb({
    tables: opsTables(), users: USERS,
    rpc: {
      stock_opening_costs: () => ({ data: {}, error: null }),
      approve_stock_count: ({ p_count_id }) => {
        const c = db.tables.stock_counts.find((x) => x.id === p_count_id);
        c.status = 'APPROVED';
        return { data: { ok: true, posted: 1, total: 1 }, error: null };
      },
      stock_record_waste: () => ({ data: { ok: true, id: 'waste-1' }, error: null }),
    },
  });
  dbs[ENV.SUPABASE_URL] = db;
  const staffSave = await answer(await post(approveFn, { ...saveBody(L1, COUNT), pin: '1111' }, { token: 'tok-dev' }));
  assert.deepEqual([staffSave.status, staffSave.body.saved], [200, 1], JSON.stringify(staffSave.body));
  const areas = await answer(await post(approveFn, { action: 'stock.areas', ops_location_id: L1, target_id: 'areas', pin: '1111' }, { token: 'tok-dev' }));
  assert.equal(areas.status, 200);
  const waste = await answer(await post(approveFn, { action: 'stock.waste', ops_location_id: L1, target_id: ITEM, pin: '1111', qty_base: 2, reason: 'Spilt or dropped' }, { token: 'tok-dev' }));
  assert.deepEqual([waste.status, waste.body.ok], [200, true]);
  assert.ok(db.tables.wf_audit.some((r) => r.action === 'stock.waste' && r.actor_name === 'Floor Staff'), 'waste is audited with the PIN holder');
  // a staff PIN cannot approve a count, sign a timesheet or raise an order
  for (const action of ['stock.count_approve', 'timesheet.approve', 'po.raise']) {
    const r = await answer(await post(approveFn, { action, ops_location_id: L1, target_id: COUNT, pin: '1111' }, { token: 'tok-dev' }));
    assert.deepEqual([r.status, r.body.error], [403, 'not allowed to approve'], action);
  }
  assert.equal(db.tables.stock_counts.find((c) => c.id === COUNT).status, 'DRAFT');
  // a Back Office login with no PIN cannot approve a count either
  const noPin = await answer(await post(approveFn, { action: 'stock.count_approve', ops_location_id: L1, target_id: COUNT }, { token: 'tok-linked' }));
  assert.deepEqual([noPin.status, noPin.body.error], [403, 'PIN required']);
  // a manager PIN approves, through the one database call, and the PIN holder goes on the count
  const ok = await answer(await post(approveFn, { action: 'stock.count_approve', ops_location_id: L1, target_id: COUNT, pin: '2222' }, { token: 'tok-dev' }));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.approved_by_pin, 'Duty Manager');
  const count = db.tables.stock_counts.find((c) => c.id === COUNT);
  assert.deepEqual([count.status, count.approved_by_staff_id, count.approved_by_staff_name], ['APPROVED', MANAGER_STAFF, 'Duty Manager']);
  assert.ok(db.log.some((x) => x.rpc === 'stock_opening_costs'), 'opening costs asked of the server');
  assert.ok(db.tables.wf_audit.some((r) => r.action === 'stock.count_approve' && r.actor_id === MANAGER_STAFF));
  // a wrong PIN
  const wrong = await answer(await post(approveFn, { action: 'stock.count_save', ops_location_id: L1, target_id: COUNT, pin: '9999', entries: [] }, { token: 'tok-dev' }));
  assert.deepEqual([wrong.status, wrong.body.error], [403, 'PIN not recognised']);
});

test('manager-approve: a first count with no cost is answered so the phone can name the items', async () => {
  const db = makeDb({
    tables: opsTables(), users: USERS,
    rpc: {
      stock_opening_costs: () => ({ data: null, error: { code: 'PGRST202', message: 'Could not find the function' } }),
      approve_stock_count: () => ({ data: { ok: false, code: 'needs_cost', needs_cost: [{ item_id: ITEM, name: 'Flour' }] }, error: null }),
    },
  });
  dbs[ENV.SUPABASE_URL] = db;
  const r = await answer(await post(approveFn, { action: 'stock.count_approve', ops_location_id: L1, target_id: COUNT, pin: '2222' }, { token: 'tok-dev' }));
  assert.equal(r.status, 200);
  assert.deepEqual([r.body.ok, r.body.code, r.body.needs_cost.map((n) => n.name)], [false, 'needs_cost', ['Flour']]);
  assert.match(r.body.error, /Flour has no cost here yet/);
  assert.equal(db.tables.wf_audit.length, 0, 'nothing approved, nothing audited');
});

test('manager-approve: a receive on a database without stock_receive books nothing (the old cost writer is gone)', async () => {
  const PO = '60000000-0000-4000-8000-000000000006';
  const LINE = '70000000-0000-4000-8000-000000000007';
  const tables = opsTables();
  tables.purchase_orders = [{ id: PO, location_id: L1, status: 'SENT', supplier_id: null, reference: 'PO-1' }];
  tables.po_lines = [{ id: LINE, po_id: PO, location_id: L1, inventory_item_id: ITEM, description: 'Flour', qty_packs: 1, pack_qty: 1, inner_qty: 1000, inner_unit: 'g', unit_price: 2, sort_order: 0 }];
  tables.inventory_item_conversions = [];
  tables.tax_rates = [];
  tables.deliveries = [];
  const db = makeDb({ tables, users: USERS });
  dbs[ENV.SUPABASE_URL] = db;
  const r = await answer(await post(approveFn, { action: 'po.receive', ops_location_id: L1, target_id: PO, pin: '2222', receipts: [{ line_id: LINE, qty_packs: 1, unit_price: 2 }] }, { token: 'tok-dev' }));
  assert.equal(r.status, 503);
  assert.match(r.body.error, /needs a database update\. Nothing was received/);
  assert.ok(!db.log.some((x) => x.rpc === 'post_stock_movement' || x.table === 'item_cost_history' || (x.table === 'inventory_items' && x.op === 'update')), 'no movement, no cost history, no cost written');
  assert.equal(db.tables.purchase_orders[0].status, 'SENT', 'the order stays open');
});

test('manager-snapshot: Stock control all alone gets the stock blocks only; sales, floor, team and Ops are never read', async () => {
  const db = makeDb({ tables: { ...opsTables(), closed_checks: [{ id: 'c1', location_id: L1, closed_at: new Date().toISOString() }] }, users: USERS });
  dbs[ENV.SUPABASE_URL] = db;
  const r = await answer(await post(snapshotFn, { action: 'snapshot', ops_location_id: L1 }, { token: 'tok-all' }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.scope, 'stock');
  assert.deepEqual([r.body.money, r.body.floor, r.body.team, r.body.ops], [null, null, null, null]);
  assert.equal(r.body.kitchen.trackedItems, 1);
  for (const t of ['closed_checks', 'wf_timesheets', 'wf_shifts', 'wf_staff', 'active_sessions', 'floor_tables', 'wf_time_off', 'maintenance_requests', 'ops_alerts', 'wf_sales_forecast']) {
    assert.ok(!db.log.some((x) => x.table === t), `${t} was read for a stock only login`);
  }
  // the owner and a linked manager get the whole snapshot
  for (const token of ['tok-owner', 'tok-linked']) {
    dbs[ENV.SUPABASE_URL] = makeDb({ tables: opsTables(), users: USERS });
    const full = await answer(await post(snapshotFn, { action: 'snapshot', ops_location_id: L1 }, { token }));
    assert.equal(full.status, 200, token);
    assert.equal(full.body.scope, 'all');
    assert.ok(full.body.money && full.body.team && Array.isArray(full.body.floor) && full.body.ops, token);
  }
  // a paired phone too
  dbs[ENV.SUPABASE_URL] = makeDb({ tables: opsTables(), users: USERS });
  const phone = await answer(await post(snapshotFn, { action: 'snapshot', ops_location_id: L1 }, { token: 'tok-dev' }));
  assert.equal(phone.body.scope, 'all');
  // Stock control all in another company: refused
  dbs[ENV.SUPABASE_URL] = makeDb({ tables: opsTables(), users: USERS });
  const other = await answer(await post(snapshotFn, { action: 'snapshot', ops_location_id: L1 }, { token: 'tok-other' }));
  assert.equal(other.status, 403);
});

test('manager-snapshot: an archived supplier price is not offered; before 20261021a every price is read, as before', async () => {
  const SUP = '80000000-0000-4000-8000-000000000008';
  const base = () => {
    const t = opsTables();
    t.par_levels = [{ id: 'p1', location_id: L1, inventory_item_id: ITEM, par_level: 10, reorder_point: 5 }];
    t.suppliers = [{ id: SUP, location_id: L1, name: 'Supplier One', delivery_days: null }];
    t.tax_rates = [];
    t.inventory_item_conversions = [];
    t.supplier_products = [
      { id: 'sp-old', location_id: L1, inventory_item_id: ITEM, supplier_id: SUP, pack_qty: 1, inner_qty: 500, inner_unit: 'g', pack_price: 9, is_preferred: true, archived_at: '2026-10-19T00:00:00Z' },
      { id: 'sp-live', location_id: L1, inventory_item_id: ITEM, supplier_id: SUP, pack_qty: 1, inner_qty: 1000, inner_unit: 'g', pack_price: 2, is_preferred: false, archived_at: null },
    ];
    return t;
  };
  dbs[ENV.SUPABASE_URL] = makeDb({ tables: base(), users: USERS });
  const r = await answer(await post(snapshotFn, { action: 'snapshot', ops_location_id: L1 }, { token: 'tok-linked' }));
  assert.equal(r.body.kitchen.items[0].pack.id, 'sp-live');
  // the database before 20261021a: the archived_at filter is an error, so every row is read
  const before = makeDb({ tables: base(), users: USERS });
  const from0 = before.from;
  before.from = (table) => {
    const q = from0(table);
    if (table === 'supplier_products') {
      const is0 = q.is;
      let broken = false;
      q.is = (k, v) => { if (k === 'archived_at') broken = true; return is0(k, v); };
      const then0 = q.then;
      q.then = (res, rej) => (broken ? Promise.resolve({ data: null, error: { code: '42703', message: 'column supplier_products.archived_at does not exist' } }).then(res, rej) : then0(res, rej));
    }
    return q;
  };
  dbs[ENV.SUPABASE_URL] = before;
  const b = await answer(await post(snapshotFn, { action: 'snapshot', ops_location_id: L1 }, { token: 'tok-linked' }));
  assert.equal(b.status, 200);
  assert.equal(b.body.kitchen.items[0].pack.id, 'sp-old', 'the preferred price, as before the migration');
});

test('stock-nightly: only the service role or the cron key starts it; a database without the check refuses', async () => {
  dbs[ENV.SUPABASE_URL] = makeDb({ tables: opsTables() });
  let r = await answer(await post(nightlyFn, { action: 'run' }));
  assert.deepEqual([r.status, r.body.reason], [401, 'no_cron_key']);
  r = await answer(await post(nightlyFn, { action: 'run' }, { headers: { 'x-cron-key': 'k'.repeat(64) } }));
  assert.deepEqual([r.status, r.body.reason], [503, 'needs_database_update']);
  dbs[ENV.SUPABASE_URL] = makeDb({ tables: opsTables(), rpc: { stock_nightly_cron_ok: () => ({ data: false, error: null }) } });
  r = await answer(await post(nightlyFn, { action: 'run' }, { headers: { 'x-cron-key': 'wrong' } }));
  assert.deepEqual([r.status, r.body.reason], [401, 'wrong_cron_key']);
  r = await answer(await post(nightlyFn, { action: 'something' }, { token: ENV.SUPABASE_SERVICE_ROLE_KEY }));
  assert.equal(r.status, 400);
  const anon = await answer(await post(nightlyFn, { action: 'run' }, { token: 'tok-linked' }));
  assert.equal(anon.status, 401, 'a signed in login is not the cron');
});

test('stock-nightly: the clock from the Platform keyed by the Ops id, yesterday\'s day totals for the venues that hold stock, then upkeep', async () => {
  const calls = [];
  const rec = (name, data) => (args) => { calls.push({ name, args }); return { data, error: null }; };
  const ops = makeDb({
    tables: { ...opsTables(), venue_clock: [{ location_id: L1, timezone: 'Europe/London', day_start: '05:00:00' }] },
    rpc: {
      stock_nightly_cron_ok: ({ p_key }) => ({ data: p_key === 'k'.repeat(64), error: null }),
      venue_clock_sync: rec('venue_clock_sync', { ok: true, upserted: 1, mismatches: [], missing: [L2] }),
      stock_day_sums_rebuild: rec('stock_day_sums_rebuild', { ok: true, days: 1, rows: 3 }),
      sales_day_sums_rebuild: rec('sales_day_sums_rebuild', { ok: true, days: 1, rows: 2 }),
      stock_day_sums_check: rec('stock_day_sums_check', { ok: true }),
      sales_day_sums_check: rec('sales_day_sums_check', { ok: true, net_checked: false }),
      stock_nightly_upkeep: rec('stock_nightly_upkeep', { pin_tries_purged: 0, site_items_archived: 0, company_rows_archived: 0 }),
    },
  });
  const platform = makeDb({ tables: { locations: [
    { id: 'c0000000-0000-4000-8000-000000000001', ops_location_id: L1, timezone: 'Europe/London', business_day_start: '05:00:00' },
    { id: 'c0000000-0000-4000-8000-000000000002', ops_location_id: null, timezone: 'Europe/London', business_day_start: null },
    { id: 'c0000000-0000-4000-8000-000000000003', ops_location_id: L2, timezone: null, business_day_start: null },
  ] } });
  dbs[ENV.SUPABASE_URL] = ops;
  dbs[ENV.PLATFORM_SUPABASE_URL] = platform;
  const r = await answer(await post(nightlyFn, { action: 'run' }, { headers: { 'x-cron-key': 'k'.repeat(64) } }));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.ok, true, JSON.stringify(r.body.errors));
  assert.equal(r.body.by, 'cron_key');
  const sync = calls.find((c) => c.name === 'venue_clock_sync');
  assert.deepEqual(sync.args.p_rows, [{ ops_location_id: L1, platform_location_id: 'c0000000-0000-4000-8000-000000000001', timezone: 'Europe/London', business_day_start: '05:00' }]);
  assert.deepEqual(r.body.clock.skipped.map((s) => s.why), ['no_ops_location', 'no_timezone']);
  // only L1 holds stock: one venue rebuilt, on its own clock, the last day that has fully ended
  const rebuilds = calls.filter((c) => c.name === 'stock_day_sums_rebuild');
  assert.equal(rebuilds.length, 1);
  assert.equal(rebuilds[0].args.p_location, L1);
  assert.equal(rebuilds[0].args.p_from, rebuilds[0].args.p_to);
  assert.equal(r.body.days[0].day_start, '05:00');
  assert.equal(r.body.days[0].clock_known, true);
  assert.ok(calls.some((c) => c.name === 'sales_day_sums_rebuild' && c.args.p_location === L1));
  assert.ok(calls.some((c) => c.name === 'stock_day_sums_check' && c.args.p_day === rebuilds[0].args.p_from));
  assert.equal(calls[calls.length - 1].name, 'stock_nightly_upkeep', 'upkeep runs last');
  assert.deepEqual(r.body.clock.missing, [L2]);
});

test('stock-nightly: a failed step is named, the other steps still run', async () => {
  const ops = makeDb({
    tables: opsTables(),
    rpc: {
      venue_clock_sync: () => ({ data: null, error: { message: 'boom' } }),
      stock_day_sums_rebuild: () => ({ data: { ok: true }, error: null }),
      sales_day_sums_rebuild: () => ({ data: null, error: { message: 'statement timeout' } }),
      stock_day_sums_check: () => ({ data: { ok: false }, error: null }),
      sales_day_sums_check: () => ({ data: { ok: true }, error: null }),
      stock_nightly_upkeep: () => ({ data: { pin_tries_purged: 2 }, error: null }),
    },
  });
  dbs[ENV.SUPABASE_URL] = ops;
  dbs[ENV.PLATFORM_SUPABASE_URL] = makeDb({ tables: { locations: [{ id: 'c0000000-0000-4000-8000-000000000001', ops_location_id: L1, timezone: 'Europe/London', business_day_start: null }] } });
  const r = await answer(await post(nightlyFn, { action: 'run' }, { token: ENV.SUPABASE_SERVICE_ROLE_KEY }));
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, false);
  assert.equal(r.body.by, 'service_role');
  assert.ok(r.body.errors.some((e) => /venue clock: venue_clock_sync: boom/.test(e)));
  assert.ok(r.body.errors.some((e) => /sales_day_sums_rebuild .* statement timeout/.test(e)));
  assert.ok(r.body.errors.some((e) => /stock_day_sums_check .* totals do not agree/.test(e)));
  assert.deepEqual(r.body.upkeep, { pin_tries_purged: 2 });
  assert.equal(r.body.days[0].clock_known, false, 'no venue_clock row: the Ops timezone and 06:00');
  assert.equal(r.body.days[0].day_start, '06:00');
});

test('location-admin: a saved timezone or day start is sent to the Ops venue clock; any other save is not; a failure never fails the save', async () => {
  const PLAT = 'c0000000-0000-4000-8000-000000000001';
  const run = async (patch, { syncError = null } = {}) => {
    const calls = [];
    dbs[ENV.SUPABASE_URL] = makeDb({ tables: opsTables(), users: USERS, rpc: { venue_clock_sync: (args) => { calls.push(args); return { data: syncError ? null : { ok: true }, error: syncError }; } } });
    dbs[ENV.PLATFORM_SUPABASE_URL] = makeDb({ tables: { locations: [{ id: PLAT, ops_location_id: L1, name: 'Site One', timezone: 'Europe/London', business_day_start: '06:00:00', currency: 'GBP' }] } });
    const r = await answer(await post(locationAdminFn, { action: 'save_location', ops_location_id: L1, patch }, { token: 'tok-linked' }));
    return { r, calls };
  };
  let { r, calls } = await run({ timezone: 'Europe/Dublin' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(calls, [{ p_rows: [{ ops_location_id: L1, platform_location_id: PLAT, timezone: 'Europe/Dublin', business_day_start: '06:00' }] }]);
  ({ r, calls } = await run({ business_day_start: '05:30' }));
  assert.equal(r.status, 200);
  assert.deepEqual(calls[0].p_rows[0].business_day_start, '05:30');
  ({ r, calls } = await run({ currency: 'EUR' }));
  assert.equal(r.status, 200);
  assert.equal(calls.length, 0, 'not a clock change');
  ({ r, calls } = await run({ timezone: 'Europe/Paris' }, { syncError: { code: 'PGRST202', message: 'Could not find the function public.venue_clock_sync' } }));
  assert.equal(r.status, 200, 'the Platform save stands');
  assert.equal(r.body.ok, true);
});

test('po-send and xero-bills: the stock reach (link, owner, Stock control all in the venue\'s own company), nothing wider', async () => {
  const poSend = await loadEdge('po-send');
  const xeroBills = await loadEdge('xero-bills');
  // po-send proves the token and the link row with plain HTTP calls under the caller's own token
  const fetch0 = globalThis.fetch;
  try {
    for (const [tok, user, expect] of [['tok-all', USERS['tok-all'], 404], ['tok-owner', USERS['tok-owner'], 404], ['tok-other', USERS['tok-other'], 403]]) {
      globalThis.fetch = async (url) => {
        const u = String(url);
        if (u.endsWith('/auth/v1/user')) return new Response(JSON.stringify(user), { status: 200 });
        if (u.includes('/rest/v1/user_locations')) return new Response('[]', { status: 200 });
        return new Response('{}', { status: 404 });
      };
      dbs[ENV.SUPABASE_URL] = makeDb({ tables: { ...opsTables(), purchase_orders: [], po_lines: [] }, users: USERS });
      const r = await answer(await post(poSend, { po_id: 'po-missing', location_id: L1 }, { token: tok }));
      assert.equal(r.status, expect, `po-send ${tok}: ${JSON.stringify(r.body)}`);
      if (expect === 404) assert.equal(r.body.error, 'PO not found', 'past the fence');
      // xero-bills, a dry run of an invoice that is not there: past the fence it is a 404
      dbs[ENV.SUPABASE_URL] = makeDb({ tables: { ...opsTables(), xero_sync_log: [], supplier_invoices: [] }, users: USERS });
      const x = await answer(await post(xeroBills, { locationId: L1, invoiceId: 'inv-missing', dryRun: true }, { token: tok }));
      assert.equal(x.status, expect, `xero-bills ${tok}: ${JSON.stringify(x.body)}`);
    }
    // a linked manager as before, and a session that is not a login is refused
    dbs[ENV.SUPABASE_URL] = makeDb({ tables: { ...opsTables(), xero_sync_log: [], supplier_invoices: [] }, users: USERS });
    assert.equal((await post(xeroBills, { locationId: L1, invoiceId: 'inv-missing', dryRun: true }, { token: 'tok-linked' })).status, 404);
    assert.equal((await post(xeroBills, { locationId: L1, invoiceId: 'inv-missing', dryRun: true }, { token: 'tok-anon' })).status, 403);
  } finally {
    globalThis.fetch = fetch0;
  }
});

// -- round 3 (14 Dec 2026): po.receive reads the venue's own temperature rule (the one Back Office uses,
// _shared/deliveryTempRule.js) and checks every write after the stock is booked --
const RPO = '60000000-0000-4000-8000-0000000000a6';
const RLINE = '70000000-0000-4000-8000-0000000000a7';
function receiveTables(currency, { venueCurrency = null } = {}) {
  const t = opsTables();
  t.locations = t.locations.map((l) => (l.id === L1 ? { ...l, currency } : l));
  t.wf_venue_settings = venueCurrency ? [{ location_id: L1, currency: venueCurrency }] : [];
  t.purchase_orders = [{ id: RPO, location_id: L1, status: 'SENT', supplier_id: null, reference: 'PO-9' }];
  t.po_lines = [{ id: RLINE, po_id: RPO, location_id: L1, inventory_item_id: ITEM, description: 'Flour', qty_packs: 2, qty_received: 0, pack_qty: 1, inner_qty: 1000, inner_unit: 'g', unit_price: 2, sort_order: 0 }];
  t.inventory_item_conversions = [];
  t.tax_rates = [];
  t.deliveries = [];
  return t;
}
const receiveDb = (currency, { fail = {}, venueCurrency = null } = {}) => makeDb({
  tables: receiveTables(currency, { venueCurrency }), users: USERS, fail,
  rpc: { stock_receive: () => ({ data: { ok: true }, error: null }) },
});
const recvBody = (extra = {}, qty = 2) => ({ action: 'po.receive', ops_location_id: L1, target_id: RPO, pin: '2222', receipts: [{ line_id: RLINE, qty_packs: qty, unit_price: 2 }], ...extra });
const stockCalls = (db) => db.log.filter((x) => x.rpc === 'stock_receive');

test('manager-approve po.receive: a US venue is checked in F against 45 F, the record keeps C; nothing warm is ever booked', async () => {
  let db = receiveDb('USD');
  dbs[ENV.SUPABASE_URL] = db;
  // 44 F typed on the phone: a cold delivery (it was turned away as 44 "C" before)
  const ok = await answer(await post(approveFn, recvBody({ temperature: 44, temperature_unit: 'F', temperature_c: 6.67 }), { token: 'tok-dev' }));
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.ok, true);
  assert.deepEqual([db.tables.deliveries[0].temperature_c, db.tables.deliveries[0].in_range, db.tables.deliveries[0].status], [6.67, true, 'accepted'], 'kept in C, in range');
  // 46 F with accept: refused before anything is written (a phone that did not turn it away)
  db = receiveDb('USD');
  dbs[ENV.SUPABASE_URL] = db;
  const warm = await answer(await post(approveFn, recvBody({ temperature: 46, temperature_unit: 'F', temperature_c: 7.78 }), { token: 'tok-dev' }));
  assert.deepEqual([warm.status, warm.body.error], [400, 'Over 45 F: turn the delivery away. Nothing is booked.']);
  assert.equal(db.tables.deliveries.length, 0);
  assert.equal(stockCalls(db).length, 0);
  // 46 F turned away: the reason in F, the reading kept in C, out of range
  const rejected = await answer(await post(approveFn, recvBody({ accept: false, temperature: 46, temperature_unit: 'F', temperature_c: 7.78 }), { token: 'tok-dev' }));
  assert.deepEqual([rejected.status, rejected.body.rejected], [200, true]);
  assert.deepEqual([db.tables.deliveries[0].status, db.tables.deliveries[0].rejection_reason, db.tables.deliveries[0].temperature_c, db.tables.deliveries[0].in_range], ['rejected', 'Over 45 F on arrival', 7.78, false]);
  assert.equal(stockCalls(db).length, 0, 'nothing booked');
  // an older phone sends C only: 7.5 C is 45.5 F, too warm at a US venue (8 C let it through before)
  db = receiveDb('USD');
  dbs[ENV.SUPABASE_URL] = db;
  const old = await answer(await post(approveFn, recvBody({ temperature_c: 7.5 }), { token: 'tok-dev' }));
  assert.deepEqual([old.status, old.body.error], [400, 'Over 45 F: turn the delivery away. Nothing is booked.']);
  const oldCold = await answer(await post(approveFn, recvBody({ temperature_c: 5 }), { token: 'tok-dev' }));
  assert.equal(oldCold.body.ok, true);
  // a venue whose currency is on its Workforce settings only reads as the snapshot reads it
  db = receiveDb(null, { venueCurrency: 'USD' });
  dbs[ENV.SUPABASE_URL] = db;
  const fromSettings = await answer(await post(approveFn, recvBody({ temperature: 46, temperature_unit: 'F' }), { token: 'tok-dev' }));
  assert.equal(fromSettings.body.error, 'Over 45 F: turn the delivery away. Nothing is booked.');
});

test('manager-approve po.receive: a UK venue is exactly as before, C and 8 C', async () => {
  let db = receiveDb('GBP');
  dbs[ENV.SUPABASE_URL] = db;
  const ok = await answer(await post(approveFn, recvBody({ temperature: 8, temperature_unit: 'C', temperature_c: 8 }), { token: 'tok-dev' }));
  assert.equal(ok.body.ok, true, '8 C is in');
  assert.deepEqual([db.tables.deliveries[0].temperature_c, db.tables.deliveries[0].in_range], [8, true]);
  db = receiveDb(null);
  dbs[ENV.SUPABASE_URL] = db;
  const warm = await answer(await post(approveFn, recvBody({ temperature_c: 8.1 }), { token: 'tok-dev' }));
  assert.deepEqual([warm.status, warm.body.error], [400, 'Over 8 C: turn the delivery away. Nothing is booked.'], 'no currency: the UK rule');
  const rejected = await answer(await post(approveFn, recvBody({ accept: false, temperature: 9, temperature_unit: 'C', temperature_c: 9 }), { token: 'tok-dev' }));
  assert.equal(rejected.body.rejected, true);
  assert.equal(db.tables.deliveries[0].rejection_reason, 'Over 8 C on arrival', 'the words it always wrote');
  const notNumber = await answer(await post(approveFn, recvBody({ temperature: 'warm', temperature_unit: 'C' }), { token: 'tok-dev' }));
  assert.deepEqual([notNumber.status, notNumber.body.error], [400, 'the delivery temperature must be a number']);
});

test('manager-approve po.receive: an order line that does not save is said; Receive again finishes the same goods in record', async () => {
  const fail = { 'po_lines:update': () => 'error' };
  const db = receiveDb('GBP', { fail });
  dbs[ENV.SUPABASE_URL] = db;
  const first = await answer(await post(approveFn, recvBody({ temperature: 4, temperature_unit: 'C', temperature_c: 4 }, 1), { token: 'tok-dev' }));
  assert.equal(first.status, 200, 'answered, so the phone keeps the record id');
  assert.deepEqual([first.body.ok, first.body.stock_booked], [false, true]);
  assert.equal(first.body.error, 'The stock is booked for every line. The order could not be updated for Flour, so it still shows as open and no balance order was made. Press Receive again now: the stock is not booked twice.');
  assert.doesNotMatch(first.body.error, /pin|not allowed|approve/i, 'never read by the phone as a PIN refusal');
  assert.equal(db.tables.purchase_orders.find((p) => p.id === RPO).status, 'SENT', 'the order is not closed');
  assert.equal(db.tables.purchase_orders.length, 1, 'no balance order');
  assert.deepEqual([db.tables.deliveries.length, db.tables.deliveries[0].status, first.body.delivery_id], [1, 'accepted', db.tables.deliveries[0].id]);
  // the stock is in: it cannot be turned away now
  const reject = await answer(await post(approveFn, recvBody({ accept: false, temperature: 9, temperature_unit: 'C', delivery_id: first.body.delivery_id }, 1), { token: 'tok-dev' }));
  assert.equal(reject.status, 409);
  assert.match(reject.body.error, /already booked into stock, so it cannot be turned away now/);
  // the sheet was closed and opened again (no id): still refused, and nothing new is written
  const rejectLater = await answer(await post(approveFn, recvBody({ accept: false, temperature: 9, temperature_unit: 'C' }, 1), { token: 'tok-dev' }));
  assert.equal(rejectLater.status, 409);
  assert.equal(db.tables.deliveries.length, 1);
  // Receive again: the same record, the same stock key, the order closed, one balance order
  delete fail['po_lines:update'];
  const again = await answer(await post(approveFn, recvBody({ temperature: 4, temperature_unit: 'C', temperature_c: 4, delivery_id: first.body.delivery_id }, 1), { token: 'tok-dev' }));
  assert.equal(again.body.ok, true, JSON.stringify(again.body));
  assert.equal(db.tables.deliveries.length, 1, 'never a second goods in check');
  const calls = stockCalls(db);
  assert.deepEqual(calls.map((c) => c.args.p_lines.map((l) => l.key)), [[`po:${RPO}:${RLINE}`], [`po:${RPO}:${RLINE}`]], 'the same key: the database books it once');
  assert.equal(db.tables.purchase_orders.find((p) => p.id === RPO).status, 'RECEIVED');
  assert.equal(db.tables.purchase_orders.filter((p) => p.reference === 'PO-9 balance').length, 1);
});

test('manager-approve po.receive: the order that does not close is said; a balance order that does not save is said and leaves no empty order', async () => {
  let db = receiveDb('GBP', { fail: { 'purchase_orders:update': () => 'zero' } });
  dbs[ENV.SUPABASE_URL] = db;
  const shut = await answer(await post(approveFn, recvBody({ temperature_c: 3 }), { token: 'tok-dev' }));
  assert.deepEqual([shut.body.ok, shut.body.stock_booked], [false, true]);
  assert.match(shut.body.error, /^The stock is booked and every line is updated, but the order could not be marked as received/);
  db = receiveDb('GBP', { fail: { 'po_lines:insert': () => 'error' } });
  dbs[ENV.SUPABASE_URL] = db;
  const r = await answer(await post(approveFn, recvBody({ temperature_c: 3 }, 1), { token: 'tok-dev' }));
  assert.equal(r.body.ok, true, 'the stock and the order are right: the receive is done');
  assert.equal(r.body.balance_reference, null);
  assert.equal(r.body.balance_error, 'The balance order for 1 short line could not be made, so it is not on order. Order it on the Order pad.');
  assert.equal(db.tables.purchase_orders.filter((p) => p.reference === 'PO-9 balance').length, 0, 'no balance order with no lines left behind');
});

test('manager-approve po.receive: Receive again from a sheet opened afresh (no record id) finishes the accepted record of the open order', async () => {
  const fail = { 'purchase_orders:update': () => 'error' };
  const db = receiveDb('USD', { fail });
  dbs[ENV.SUPABASE_URL] = db;
  const first = await answer(await post(approveFn, recvBody({ temperature: 40, temperature_unit: 'F', temperature_c: 4.44 }), { token: 'tok-dev' }));
  assert.deepEqual([first.body.ok, first.body.stock_booked], [false, true]);
  delete fail['purchase_orders:update'];
  const again = await answer(await post(approveFn, recvBody({ temperature: 40, temperature_unit: 'F', temperature_c: 4.44 }), { token: 'tok-dev' }));
  assert.equal(again.body.ok, true, JSON.stringify(again.body));
  assert.equal(again.body.delivery_id, first.body.delivery_id, 'the same goods in record');
  assert.equal(db.tables.deliveries.length, 1);
  assert.equal(db.tables.purchase_orders.find((p) => p.id === RPO).status, 'RECEIVED');
});

// -- 15 Dec 2026 (review): Receive again from a sheet opened afresh keeps what was booked. The stand in
// stock_receive books each key once into stock_movements, as the database does. --
const RLINE2 = '70000000-0000-4000-8000-0000000000b7';
function bookingDb(fail) {
  const t = receiveTables('GBP');
  t.po_lines.push({ id: RLINE2, po_id: RPO, location_id: L1, inventory_item_id: ITEM, description: 'Rye flour', qty_packs: 3, qty_received: 0, pack_qty: 1, inner_qty: 500, inner_unit: 'g', unit_price: 1, sort_order: 1 });
  t.stock_movements = [];
  return makeDb({
    tables: t, users: USERS, fail,
    rpc: {
      stock_receive: (args) => {
        for (const l of args.p_lines || []) {
          if (t.stock_movements.some((m) => m.idempotency_key === l.key)) continue;
          // as _stock_receive_lines: the cost a base unit kept to 5 places (no price: the item's cost), and a
          // cost history row with the price a pack when one was sent
          const cost = Number(l.unit_cost) > 0 ? Math.round(Number(l.unit_cost) * 1e5) / 1e5 : 1.5;
          t.stock_movements.push({ location_id: args.p_location_id, idempotency_key: l.key, source_id: args.p_source_id, qty_base: l.qty_base, unit_cost: cost, inventory_item_id: l.item_id });
          if (Number(l.unit_cost) > 0) (t.item_cost_history ??= []).push({ location_id: args.p_location_id, inventory_item_id: l.item_id, supplier_product_id: l.supplier_product_id ?? null, pack_price: l.pack_price, source: 'PO_RECEIPT', source_doc_id: args.p_source_id });
        }
        return { data: { ok: true }, error: null };
      },
    },
  });
}
// the phone's sheet as it opens afresh from the snapshot's lines (src/lib/manager/kitchen.js phoneReceiveSeed).
// Round 3 (16 Dec 2026): the order comes from manager-snapshot itself, run as it ships against the same stand
// in database (it used to be worked out here), so its bookedPacks, bookedPrice and status are proven too.
const { phoneReceiveSeed, phoneNotFinished } = await import('../manager/kitchen.js');
const incomingOf = async (db) => {
  dbs[ENV.SUPABASE_URL] = db;
  const snap = await answer(await post(snapshotFn, { action: 'snapshot', ops_location_id: L1 }, { token: 'tok-dev' }));
  assert.equal(snap.status, 200, JSON.stringify(snap.body).slice(0, 300));
  const d = (snap.body.kitchen?.deliveries || []).find((x) => x.id === RPO);
  assert.ok(d, 'the open order is on the phone');
  return d;
};
const sheetOf = async (db) => phoneReceiveSeed((await incomingOf(db)).orderLines);
const sheetReceipts = (recv) => Object.entries(recv).map(([id, v]) => ({ line_id: id, qty_packs: Number(v.qtyPacks) || 0, unit_price: v.unitPrice }));

test('manager-approve po.receive: a sheet opened afresh after a line did not save keeps the line that came; no balance order for goods in stock', async () => {
  const fail = { 'po_lines:update': (rows) => (rows.some((r) => r.id === RLINE2) ? 'error' : null) };
  const db = bookingDb(fail);
  dbs[ENV.SUPABASE_URL] = db;
  const body = (receipts, extra = {}) => ({ action: 'po.receive', ops_location_id: L1, target_id: RPO, pin: '2222', temperature_c: 4, receipts, ...extra });
  const first = await answer(await post(approveFn, body([{ line_id: RLINE, qty_packs: 2, unit_price: 2 }, { line_id: RLINE2, qty_packs: 3, unit_price: 1 }]), { token: 'tok-dev' }));
  assert.deepEqual([first.body.ok, first.body.stock_booked], [false, true]);
  delete fail['po_lines:update'];
  // the sheet is opened afresh: Flour (saved) starts at its 2 packs booked, locked; it used to start at 0
  const recv = await sheetOf(db);
  assert.deepEqual(recv[RLINE], { qtyPacks: 2, unitPrice: 2, booked: true });
  assert.deepEqual(recv[RLINE2], { qtyPacks: 3, unitPrice: 1, booked: true }, 'Rye flour did not save: the snapshot finds its key, so it starts at the 3 packs booked, locked');
  const again = await answer(await post(approveFn, body(sheetReceipts(recv)), { token: 'tok-dev' }));
  assert.equal(again.body.ok, true, JSON.stringify(again.body));
  assert.deepEqual(db.tables.po_lines.filter((l) => l.po_id === RPO).map((l) => [l.description, l.qty_received]), [['Flour', 2], ['Rye flour', 3]]);
  assert.equal(db.tables.purchase_orders.find((p) => p.id === RPO).status, 'RECEIVED');
  assert.equal(db.tables.purchase_orders.filter((p) => p.reference === 'PO-9 balance').length, 0, 'nothing short');
  assert.equal(stockCalls(db).length, 1, 'nothing booked twice: every key was booked by the first try');
  assert.equal(again.body.kept_booked, undefined, 'the figures sent were the booked ones');
});

test('manager-approve po.receive: a figure changed after the stock was booked never changes the line; the answer says so', async () => {
  const fail = { 'purchase_orders:update': () => 'error' };
  const db = bookingDb(fail);
  dbs[ENV.SUPABASE_URL] = db;
  const body = (receipts) => ({ action: 'po.receive', ops_location_id: L1, target_id: RPO, pin: '2222', temperature_c: 4, receipts });
  const first = await answer(await post(approveFn, body([{ line_id: RLINE, qty_packs: 2, unit_price: 2 }, { line_id: RLINE2, qty_packs: 1, unit_price: 1 }]), { token: 'tok-dev' }));
  assert.deepEqual([first.body.ok, first.body.stock_booked], [false, true]);
  delete fail['purchase_orders:update'];
  // an older phone (or a typed change) sends 0 for Flour and 3 for Rye flour
  const again = await answer(await post(approveFn, body([{ line_id: RLINE, qty_packs: 0, unit_price: 2 }, { line_id: RLINE2, qty_packs: 3, unit_price: 1 }]), { token: 'tok-dev' }));
  assert.equal(again.body.ok, true, JSON.stringify(again.body));
  assert.deepEqual(db.tables.po_lines.filter((l) => l.po_id === RPO).map((l) => [l.description, l.qty_received]), [['Flour', 2], ['Rye flour', 1]], 'what was booked');
  const bal = db.tables.purchase_orders.filter((p) => p.reference === 'PO-9 balance');
  assert.equal(bal.length, 1);
  assert.deepEqual(db.tables.po_lines.filter((l) => l.po_id === bal[0].id).map((l) => [l.description, l.qty_packs]), [['Rye flour', 2]], 'only what is really still to come');
  assert.deepEqual(again.body.kept_booked, ['Flour', 'Rye flour']);
  assert.equal(again.body.kept_words, 'Flour and Rye flour were already booked into stock, so they keep the packs and price booked then.');
  assert.equal(stockCalls(db).length, 1);
});

// -- 15 Dec 2026 (review, round 2): a line counted as none by the try that booked the rest stays at 0; a line
// booked by its key alone keeps the price it was booked at --
test('manager-approve po.receive: a line counted as none stays at 0 when the order is received again; its packs go on the balance order', async () => {
  const fail = { 'purchase_orders:update': () => 'error' };
  const db = bookingDb(fail);
  dbs[ENV.SUPABASE_URL] = db;
  const body = (receipts) => ({ action: 'po.receive', ops_location_id: L1, target_id: RPO, pin: '2222', temperature_c: 4, receipts });
  // the first try: Flour 2 of 2, Rye flour none of 3; the order does not close
  const first = await answer(await post(approveFn, body([{ line_id: RLINE, qty_packs: 2, unit_price: 2 }, { line_id: RLINE2, qty_packs: 0, unit_price: 1 }]), { token: 'tok-dev' }));
  assert.deepEqual([first.body.ok, first.body.stock_booked], [false, true]);
  assert.deepEqual(db.tables.stock_movements.map((m) => m.idempotency_key), [`po:${RPO}:${RLINE}`], 'only Flour is in stock');
  delete fail['purchase_orders:update'];
  // the sheet opened afresh: Rye flour starts at 0, locked, never at the 3 still to come
  const recv = await sheetOf(db);
  assert.deepEqual(recv[RLINE2], { qtyPacks: 0, unitPrice: 1, booked: true, held: true });
  // an older phone sends 3 for it anyway: the server holds it at 0, and says so
  const again = await answer(await post(approveFn, body([{ line_id: RLINE, qty_packs: 2, unit_price: 2 }, { line_id: RLINE2, qty_packs: 3, unit_price: 1 }]), { token: 'tok-dev' }));
  assert.equal(again.body.ok, true, JSON.stringify(again.body));
  assert.deepEqual(db.tables.stock_movements.map((m) => m.idempotency_key), [`po:${RPO}:${RLINE}`], 'Rye flour never came: nothing booked for it');
  assert.equal(stockCalls(db).length, 1, 'no second stock call');
  assert.deepEqual(db.tables.po_lines.filter((l) => l.po_id === RPO).map((l) => [l.description, l.qty_received]), [['Flour', 2], ['Rye flour', 0]]);
  const bal = db.tables.purchase_orders.filter((p) => p.reference === 'PO-9 balance');
  assert.equal(bal.length, 1);
  assert.deepEqual(db.tables.po_lines.filter((l) => l.po_id === bal[0].id).map((l) => [l.description, l.qty_packs]), [['Rye flour', 3]], 'still on order');
  assert.deepEqual(again.body.kept_held, ['Rye flour']);
  assert.equal(again.body.kept_words, 'Rye flour was counted as none when the rest was booked into stock, so it stays at 0 packs.');
});

test('manager-approve po.receive: a line booked by its key alone is written at the price it was booked at, not the order\'s', async () => {
  const fail = { 'po_lines:update': (rows) => (rows.some((r) => r.id === RLINE2) ? 'error' : null) };
  const db = bookingDb(fail);
  dbs[ENV.SUPABASE_URL] = db;
  const body = (receipts) => ({ action: 'po.receive', ops_location_id: L1, target_id: RPO, pin: '2222', temperature_c: 4, receipts });
  // Rye flour came at 1.25 a pack (the order said 1); its order line does not save
  const first = await answer(await post(approveFn, body([{ line_id: RLINE, qty_packs: 2, unit_price: 2 }, { line_id: RLINE2, qty_packs: 3, unit_price: 1.25 }]), { token: 'tok-dev' }));
  assert.deepEqual([first.body.ok, first.body.stock_booked], [false, true]);
  delete fail['po_lines:update'];
  // the sheet opened afresh sends the order's price for it
  const recv = await sheetOf(db);
  const again = await answer(await post(approveFn, body(sheetReceipts(recv)), { token: 'tok-dev' }));
  assert.equal(again.body.ok, true, JSON.stringify(again.body));
  const rye = db.tables.po_lines.find((l) => l.id === RLINE2);
  assert.deepEqual([rye.qty_received, rye.unit_price], [3, 1.25], 'the price the stock was booked at');
  assert.equal(db.tables.purchase_orders.find((p) => p.id === RPO).subtotal, 7.75, '2 x 2 + 3 x 1.25');
  // round 3: the snapshot sends the price Rye flour was booked at, so the locked line showed 1.25 and nothing
  // is said to be kept (it said a price was kept that nobody had changed)
  assert.deepEqual(recv[RLINE2], { qtyPacks: 3, unitPrice: 1.25, booked: true });
  assert.equal(again.body.kept_booked, undefined);
});

// -- 16 Dec 2026 (review, round 3): Not coming and an order part booked with no goods in record, on the phone --
const notComingAsked = (desc, qty) => ({ id: `cr-${desc}`, location_id: L1, po_id: RPO, reason: 'not_coming',
  stock_credit_request_lines: [{ inventory_item_id: ITEM, description: desc, qty }] });

test('manager-approve po.receive: packs asked as Not coming in Back Office stay off the phone\'s balance order', async () => {
  const db = bookingDb({});
  db.tables.stock_credit_requests = [notComingAsked('Rye flour', 3)];
  dbs[ENV.SUPABASE_URL] = db;
  const body = (receipts) => ({ action: 'po.receive', ops_location_id: L1, target_id: RPO, pin: '2222', temperature_c: 4, receipts });
  // Flour 2 of 2 came; Rye flour none of 3, all 3 asked as not coming (Flour shares Rye flour's stock item:
  // the request counts against the line of the same item and name)
  const r = await answer(await post(approveFn, body([{ line_id: RLINE, qty_packs: 2, unit_price: 2 }, { line_id: RLINE2, qty_packs: 0, unit_price: 1 }]), { token: 'tok-dev' }));
  assert.equal(r.body.ok, true, JSON.stringify(r.body));
  assert.deepEqual([r.body.shorted, r.body.balance_reference, r.body.not_coming_count], [0, null, 1]);
  assert.equal(db.tables.purchase_orders.filter((p) => p.reference === 'PO-9 balance').length, 0, 'it made a SENT balance order for the 3 packs');
  // 2 of 3 asked, none came: 1 still to come
  const db2 = bookingDb({});
  db2.tables.stock_credit_requests = [notComingAsked('Rye flour', 2)];
  dbs[ENV.SUPABASE_URL] = db2;
  const r2 = await answer(await post(approveFn, body([{ line_id: RLINE, qty_packs: 1, unit_price: 2 }, { line_id: RLINE2, qty_packs: 0, unit_price: 1 }]), { token: 'tok-dev' }));
  assert.equal(r2.body.ok, true, JSON.stringify(r2.body));
  const bal = db2.tables.purchase_orders.filter((p) => p.reference === 'PO-9 balance');
  assert.equal(bal.length, 1);
  assert.deepEqual(db2.tables.po_lines.filter((l) => l.po_id === bal[0].id).map((l) => [l.description, l.qty_packs]), [['Flour', 1], ['Rye flour', 1]]);
  // the phone's toast says the packs not coming are on a credit request
  const k = fs.readFileSync(path.join(ROOT, 'src/surfaces/manager/ManagerKitchen.jsx'), 'utf8');
  assert.match(k, /\$\{r\.not_coming_count \? ' The packs not coming are on a credit request, not on order\.' : ''\}/);
});

test('manager-approve po.receive: an order part booked with no goods in record (a Back Office Finish) cannot be turned away; the phone shows it Not finished, asks no reading, and Receive finishes it', async () => {
  const db = bookingDb({});
  // a Back Office Finish booked Flour 2 of 2 and counted Rye flour as none, then its order lines did not save:
  // the stock keys alone say it, and Back Office writes no goods in record
  db.tables.stock_movements.push({ location_id: L1, idempotency_key: `po:${RPO}:${RLINE}`, source_id: RPO, qty_base: 2000, unit_cost: 0.002, inventory_item_id: ITEM });
  db.tables.item_cost_history = [{ location_id: L1, inventory_item_id: ITEM, supplier_product_id: null, pack_price: 2, source: 'PO_RECEIPT', source_doc_id: RPO }];
  dbs[ENV.SUPABASE_URL] = db;
  const reject = await answer(await post(approveFn, { action: 'po.receive', ops_location_id: L1, target_id: RPO, pin: '2222', accept: false, temperature: 12, temperature_unit: 'C', receipts: [] }, { token: 'tok-dev' }));
  assert.equal(reject.status, 409);
  assert.match(reject.body.error, /already booked into stock, so it cannot be turned away now/);
  assert.equal((db.tables.deliveries || []).length, 0, 'no rejected record for goods in stock');
  // the phone: Not finished (it said Expected), Flour at its 2 packs booked, Rye flour held at 0
  const d = await incomingOf(db);
  assert.equal(d.status, 'accepted');
  assert.equal(phoneNotFinished(d), true);
  const recv = phoneReceiveSeed(d.orderLines);
  assert.deepEqual(recv[RLINE], { qtyPacks: 2, unitPrice: 2, booked: true });
  assert.deepEqual(recv[RLINE2], { qtyPacks: 0, unitPrice: 1, booked: true, held: true });
  // Receive with no reading finishes it
  dbs[ENV.SUPABASE_URL] = db;
  const done = await answer(await post(approveFn, { action: 'po.receive', ops_location_id: L1, target_id: RPO, pin: '2222', receipts: sheetReceipts(recv) }, { token: 'tok-dev' }));
  assert.equal(done.body.ok, true, JSON.stringify(done.body));
  assert.equal(db.tables.purchase_orders.find((p) => p.id === RPO).status, 'RECEIVED');
  assert.equal(stockCalls(db).length, 0, 'nothing booked twice');
  assert.equal(done.body.kept_booked, undefined);
  // the sheet asks no temperature on such an order (source)
  const k = fs.readFileSync(path.join(ROOT, 'src/surfaces/manager/ManagerKitchen.jsx'), 'utf8');
  assert.match(k, /const nf = phoneNotFinished\(d, sent\[d\.id\]\);\s*const accept = nf \|\| !tooWarm;/);
  assert.match(k, /\{nf \? <div[^>]*>\{NOT_FINISHED_NO_TEMP_WORDS\}<\/div> : \(<>/);
  assert.match(k, /disabled=\{recvBusy \|\| !poPin \|\| needTemp \|\|/);
});

// 5.12.357: the Rota tells staff through manager-approve staff.notify (the one a day rule).
test('staff.notify: only this venue\'s staff are told, a far shift waits for 6pm, a near one is texted now, another company is refused', async () => {
  const SAM = '60000000-0000-4000-8000-000000000061';
  const ELSEWHERE = '60000000-0000-4000-8000-000000000062';
  const tables = opsTables();
  tables.wf_staff = [
    { id: SAM, location_id: L1, name: 'Sam Example', mobile: '07700900123', status: 'active' },
    { id: ELSEWHERE, location_id: L2, name: 'Other Person', mobile: '07700900456', status: 'active' },
  ];
  dbs[ENV.SUPABASE_URL] = makeDb({ tables, users: USERS });
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, body: init?.body ? JSON.parse(init.body) : null });
    if (u.includes('/rpc/')) return new Response(JSON.stringify({ staff: [] }), { status: 200 });
    if (u.includes('/rest/v1/wf_staff_text_queue')) return new Response('', { status: 201 });
    if (u.includes('/functions/v1/send-sms')) return new Response(JSON.stringify({ ok: true }), { status: 200 });
    return new Response('[]', { status: 200 });
  };
  try {
    const far = { date: '2099-01-10', start: '12:00' };
    const r = await answer(await post(approveFn, { action: 'staff.notify', ops_location_id: L1, items: [
      { staff_id: SAM, message: 'Site One: an open shift is up for grabs', shift: far, kind: 'open', topic: 'open:s1' },
      { staff_id: ELSEWHERE, message: 'Site One: an open shift is up for grabs', shift: far },
    ] }, { token: 'tok-linked' }));
    assert.equal(r.status, 200);
    assert.equal(r.body.queued, 1);
    assert.equal(r.body.texted, 0);
    assert.equal(r.body.skipped, 1, 'a person from another venue is never told');
    assert.deepEqual(r.body.toldIds, [SAM]);
    const q = calls.find((c) => c.url.includes('/rest/v1/wf_staff_text_queue'));
    assert.equal(q.body.length, 1);
    assert.equal(q.body[0].staff_id, SAM);
    assert.equal(q.body[0].mobile, '+447700900123');
    assert.equal(q.body[0].kind, 'open');
    assert.equal(q.body[0].shift_start_at, '2099-01-10T12:00:00.000Z');
    assert.ok(!calls.some((c) => c.url.includes('/functions/v1/send-sms')), 'nothing texted yet');

    calls.length = 0;
    const near = await answer(await post(approveFn, { action: 'staff.notify', ops_location_id: L1, items: [
      { staff_id: SAM, message: 'Site One: your shift changed', shift: { date: '2020-01-01', start: '09:00' } },
    ] }, { token: 'tok-linked' }));
    assert.equal(near.body.texted, 1);
    assert.equal(near.body.queued, 0);
    assert.ok(calls.some((c) => c.url.includes('/functions/v1/send-sms') && c.body.to === '+447700900123'));

    const no = await answer(await post(approveFn, { action: 'staff.notify', ops_location_id: L1, items: [
      { staff_id: SAM, message: 'x', shift: far },
    ] }, { token: 'tok-other' }));
    assert.equal(no.status, 403);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('staff-texts-digest: only the service role or the cron key starts it', async () => {
  dbs[ENV.SUPABASE_URL] = makeDb({ tables: opsTables(), users: USERS });
  const digest = await loadEdge('staff-texts-digest');
  const none = await answer(await post(digest, {}));
  assert.equal(none.status, 401);
  assert.equal(none.body.error, 'no_cron_key');
});

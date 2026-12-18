// src/lib/urbanpiper/upEdgeMockDb.js
//
// TEST ONLY. An in memory stand in for supabase-js, enough PostgREST for the urbanpiper-* edge
// functions to RUN under `npm test` (urbanpiperEdge.test.js bundles the real functions and points
// their supabase-js import here). Nothing in the app imports this file, so it never reaches a build.
// The rules of the real tables the functions lean on are kept: primary keys and unique keys refuse a
// second row (23505), upsert works on its conflict columns (ignoreDuplicates = on conflict do
// nothing), every read answers 1000 rows at most (the Data API's cap), and the defaults of the new
// UrbanPiper tables (20270205b) are filled in.

export const db = {};
export const rpcs = {};
export const users = {};     // bearer token -> { id, is_anonymous }
export const writes = [];

const UNIQUE = {
  urbanpiper_connections: [['location_id']],
  urbanpiper_events: [['id'], ['dedupe_key']],
  urbanpiper_order_links: [['ref'], ['up_order_id']],
  urbanpiper_requests: [['id'], ['reference_id']],
  order_queue: [['location_id', 'ref']],
  closed_checks: [['id']],
};
let seq = 0;
const now = () => new Date(Date.now()).toISOString();
const DEFAULTS = {
  urbanpiper_events: () => ({ id: ++seq, status: 'received', attempts: 0, error: null, processed_at: null, received_at: now(), location_id: null, ref: null, failed_final: false }),
  urbanpiper_requests: () => ({ id: `req-${++seq}`, status: 'waiting', errors: [], result: null, reference_id: null, created_at: now(), updated_at: now() }),
  urbanpiper_order_links: () => ({ created_at: now(), updated_at: now(), platform_accepted: false, prep_adjustable: false, pushed_status: null, push_action: null, push_error: null, push_attempts: 0, push_error_final: false }),
  order_queue: () => ({ created_at: now(), updated_at: now() }),
  urbanpiper_connections: () => ({
    status: 'connected', store: {}, store_state: 'none', platforms: {}, menu_state: 'none', menu_errors: [], menu_warnings: [], menu_counts: {},
    menu_publish: {}, stock_errors: [], stock_dirty: false, platform_accepts: {}, default_prep_minutes: 15, auto_print_receipt: true,
    menu_ids: [], webhooks: {}, auto_menu: true, connected_at: now(), updated_at: now(),
  }),
  customers: () => ({ id: `cust-${++seq}` }),
};

export function resetDb() {
  for (const k of Object.keys(db)) delete db[k];
  for (const k of Object.keys(users)) delete users[k];
  for (const k of Object.keys(rpcs)) delete rpcs[k];
  writes.length = 0;
}
export const rows = (t) => (db[t] ||= []);

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const clone = (v) => (v == null ? v : JSON.parse(JSON.stringify(v)));
const keyOf = (r, cols) => cols.map((c) => JSON.stringify(r[c] ?? null)).join('|');
const nullKey = (r, cols) => cols.some((c) => r[c] == null);

function clash(table, row, except) {
  for (const cols of (UNIQUE[table] || [])) {
    if (nullKey(row, cols)) continue;
    const k = keyOf(row, cols);
    const hit = rows(table).find((r) => r !== except && !nullKey(r, cols) && keyOf(r, cols) === k);
    if (hit) return { cols, hit };
  }
  return null;
}
const dup = (table) => ({ data: null, error: { code: '23505', message: `duplicate key value violates unique constraint on ${table}` } });

class Query {
  constructor(table) { this.table = table; this.f = []; this.op = 'select'; this._ord = []; this._limit = null; this._range = null; this._single = false; this._ret = false; }
  select() { if (this.op !== 'select') this._ret = true; return this; }
  insert(v) { this.op = 'insert'; this.payload = Array.isArray(v) ? v : [v]; return this; }
  upsert(v, o = {}) { this.op = 'upsert'; this.payload = Array.isArray(v) ? v : [v]; this.onConflict = String(o.onConflict || '').split(',').map((s) => s.trim()).filter(Boolean); this.ignore = !!o.ignoreDuplicates; return this; }
  update(p) { this.op = 'update'; this.payload = p; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(c, v) { this.f.push((r) => r[c] === v || (r[c] != null && v != null && String(r[c]) === String(v) && typeof r[c] !== 'object')); return this; }
  neq(c, v) { this.f.push((r) => r[c] !== v); return this; }
  in(c, l) { this.f.push((r) => l.map(String).includes(String(r[c]))); return this; }
  is(c, v) { this.f.push((r) => (v === null ? r[c] == null : r[c] === v)); return this; }
  not(c, op, v) {
    if (op === 'is' && v === null) { this.f.push((r) => r[c] != null); return this; }
    if (op === 'in') { const list = String(v).replace(/^\(|\)$/g, '').split(',').map((x) => x.trim()); this.f.push((r) => !list.includes(String(r[c]))); return this; }
    throw new Error(`mock: not(${c},${op})`);
  }
  lt(c, v) { this.f.push((r) => r[c] != null && cmp(r[c], v) < 0); return this; }
  lte(c, v) { this.f.push((r) => r[c] != null && cmp(r[c], v) <= 0); return this; }
  gt(c, v) { this.f.push((r) => r[c] != null && cmp(r[c], v) > 0); return this; }
  gte(c, v) { this.f.push((r) => r[c] != null && cmp(r[c], v) >= 0); return this; }
  // real ILIKE: % and _ are wildcards, a backslash makes the next character itself
  ilike(c, v) {
    let re = '';
    const pat = String(v);
    for (let i = 0; i < pat.length; i++) {
      const ch = pat[i];
      if (ch === '\\' && i + 1 < pat.length) { re += pat[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); continue; }
      if (ch === '%') re += '.*'; else if (ch === '_') re += '.'; else re += ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }
    const rx = new RegExp(`^${re}$`, 'i');
    this.f.push((r) => rx.test(String(r[c] ?? ''))); return this;
  }
  or(expr) {
    const parts = String(expr).split(',').map((p) => { const [c, op, ...rest] = p.split('.'); if (op !== 'eq') throw new Error(`mock or ${expr}`); return [c, rest.join('.')]; });
    this.f.push((r) => parts.some(([c, v]) => String(r[c]) === v)); return this;
  }
  order(c, { ascending = true } = {}) { this._ord.push([c, ascending]); return this; }
  limit(n) { this._limit = n; return this; }
  range(a, b) { this._range = [a, b]; return this; }
  maybeSingle() { this._single = true; return this; }
  single() { this._single = true; return this; }
  match(r) { return this.f.every((fn) => fn(r)); }
  run() {
    const t = this.table;
    if (this.op === 'insert' || this.op === 'upsert') {
      const added = [];
      for (const raw of this.payload) {
        const row = { ...(DEFAULTS[t] ? DEFAULTS[t]() : {}), ...clone(raw) };
        if (this.op === 'upsert') {
          const cols = this.onConflict.length ? this.onConflict : (UNIQUE[t]?.[0] || []);
          const hit = rows(t).find((r) => keyOf(r, cols) === keyOf(row, cols));
          if (hit) {
            if (this.ignore) continue;
            Object.assign(hit, clone(raw));
            if (t === 'order_queue') hit.updated_at = now();
            added.push(hit);
            continue;
          }
        }
        if (clash(t, row)) return dup(t);
        rows(t).push(row);
        added.push(row);
      }
      writes.push({ table: t, op: this.op, rows: clone(added) });
      return { data: this._ret ? (this._single ? clone(added[0] ?? null) : clone(added)) : null, error: null };
    }
    if (this.op === 'update') {
      const hit = rows(t).filter((r) => this.match(r));
      for (const r of hit) {
        const next = { ...r, ...clone(this.payload) };
        if (clash(t, next, r)) return dup(t);
        Object.assign(r, clone(this.payload));
        if (t === 'order_queue') r.updated_at = now();   // trg_order_queue_updated_at
      }
      writes.push({ table: t, op: 'update', patch: clone(this.payload), n: hit.length });
      return { data: this._ret ? clone(hit) : null, error: null };
    }
    if (this.op === 'delete') {
      const keep = rows(t).filter((r) => !this.match(r));
      const n = rows(t).length - keep.length;
      db[t] = keep;
      writes.push({ table: t, op: 'delete', n });
      return { data: null, error: null };
    }
    let out = rows(t).filter((r) => this.match(r)).map(clone);
    for (const [c, asc] of [...this._ord].reverse()) out.sort((a, b) => (asc ? 1 : -1) * cmp(a[c] ?? '', b[c] ?? ''));
    if (this._range) out = out.slice(this._range[0], this._range[1] + 1);
    if (this._limit != null) out = out.slice(0, this._limit);
    out = out.slice(0, 1000);
    if (this._single) return out.length > 1 ? { data: null, error: { code: 'PGRST116', message: 'more than one row' } } : { data: out[0] ?? null, error: null };
    return { data: out, error: null };
  }
  then(res, rej) { let r; try { r = this.run(); } catch (e) { return Promise.reject(e).then(res, rej); } return Promise.resolve(r).then(res, rej); }
}

export function createClient() {
  return {
    from: (t) => new Query(t),
    rpc: (name, args) => {
      const fn = rpcs[name];
      if (!fn) return Promise.resolve({ data: null, error: { code: 'PGRST202', message: `mock: no rpc ${name}` } });
      try { return Promise.resolve({ data: fn(args), error: null }); } catch (e) { return Promise.resolve({ data: null, error: { message: e.message } }); }
    },
    auth: { getUser: async (token) => ({ data: { user: users[token] ? { ...users[token] } : null } }) },
  };
}

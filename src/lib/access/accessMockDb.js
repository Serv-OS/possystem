// src/lib/access/accessMockDb.js
//
// TEST ONLY. An in-memory stand in for supabase-js, just enough for the functions that MAKE
// logins and GIVE access (create-user, staff-portal) to RUN under `npm test`.
// accessMatrix.test.js bundles those real functions, points their supabase-js import at this
// file, and walks every kind of login through every door. Nothing in the app imports this file,
// so it never reaches a build.
//
// THE ONE THING IT MUST GET RIGHT: what the DATABASE does when a login is made. On the real
// database a trigger (public.handle_new_user) gives EVERY new login a user_profiles row. The
// staff app's password reset was refused for four months because its guard, and every test of
// it, assumed a staff app login had no such row. So auth.admin.createUser here runs `born`,
// which writes that row exactly as the trigger does, under either starting point:
//   'old'  role owner, Back Office on unless it is a device  (the database before 20270118a)
//   'new'  role staff, Back Office off; a device as before   (the database after it)
// The access check runs every flow under BOTH, so it holds before the file is run, after it,
// and if it is ever rolled back.

export const db = {};            // table name -> rows
export const authUsers = [];     // { id, email, password, user_metadata, is_anonymous }
export const tokens = {};        // bearer token -> user id (auth.getUser)
export const writes = [];        // every write, in order
export const world = { startingPoint: 'new' };

let seq = 0;
export const newId = () => `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
export const table = (name) => (db[name] ||= []);

export function resetWorld(startingPoint = 'new') {
  for (const k of Object.keys(db)) delete db[k];
  for (const k of Object.keys(tokens)) delete tokens[k];
  authUsers.length = 0; writes.length = 0; seq = 0;
  world.startingPoint = startingPoint;
}

/** public.handle_new_user: the profile row every login is given the moment it is made. */
export function born(user) {
  const device = user.is_anonymous === true;
  const start = world.startingPoint === 'old'
    ? { role: 'owner', bo_access: !device }
    : { role: device ? 'owner' : 'staff', bo_access: false };
  table('user_profiles').push({
    id: user.id, email: user.email ?? null,
    // the role is a server side literal: user_metadata.role is never read
    full_name: user.user_metadata?.full_name ?? user.email ?? null,
    org_id: null, location_id: null, bo_sections: null, payroll_details: false, stock_control: null,
    ...start,
  });
}

/** Make a login the way GoTrue does (used by the mock's admin.createUser and by the test's seed). */
export function makeLogin({ email = null, password = null, user_metadata = {}, is_anonymous = false } = {}) {
  const user = { id: newId(), email, password, user_metadata, is_anonymous };
  authUsers.push(user);
  born(user);
  return user;
}

const PKS = { user_profiles: ['id'], user_locations: ['user_id', 'location_id'], wf_staff: ['id'], locations: ['id'], organisations: ['id'] };
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

class Query {
  constructor(name) { this.name = name; this.filters = []; this.op = 'select'; this._single = null; this._returning = false; this._limit = null; this._order = null; }
  rows() { return table(this.name); }
  select() { if (this.op !== 'select') this._returning = true; return this; }
  insert(row) { this.op = 'insert'; this.payload = Array.isArray(row) ? row : [row]; return this; }
  upsert(row, { onConflict } = {}) {
    this.op = 'upsert'; this.payload = Array.isArray(row) ? row : [row];
    this.keys = onConflict ? String(onConflict).split(',').map((s) => s.trim()) : (PKS[this.name] || ['id']);
    return this;
  }
  update(patch) { this.op = 'update'; this.payload = patch; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(c, v) { this.filters.push((r) => r[c] === v); return this; }
  neq(c, v) { this.filters.push((r) => r[c] !== v); return this; }
  in(c, list) { this.filters.push((r) => list.includes(r[c])); return this; }
  is(c, v) { this.filters.push((r) => (v === null ? r[c] == null : r[c] === v)); return this; }
  order(c, { ascending = true } = {}) { this._order = [c, ascending]; return this; }
  limit(n) { this._limit = n; return this; }
  maybeSingle() { this._single = 'maybe'; return this; }
  single() { this._single = 'one'; return this; }
  run() {
    const match = (r) => this.filters.every((f) => f(r));
    let out;
    if (this.op === 'insert' || this.op === 'upsert') {
      out = [];
      for (const row of this.payload) {
        const keys = this.op === 'upsert' ? this.keys : (PKS[this.name] || null);
        const hit = keys && keys.every((k) => row[k] != null) ? this.rows().find((r) => keys.every((k) => r[k] === row[k])) : null;
        if (hit && this.op === 'insert') return { data: null, error: { code: '23505', message: `duplicate key value violates unique constraint "${this.name}_pkey"` } };
        if (hit) { Object.assign(hit, row); out.push(hit); } else { const made = { ...row }; this.rows().push(made); out.push(made); }
      }
      writes.push({ table: this.name, op: this.op, rows: out.map((r) => ({ ...r })) });
    } else if (this.op === 'update') {
      out = this.rows().filter(match);
      for (const r of out) Object.assign(r, this.payload);
      writes.push({ table: this.name, op: 'update', patch: { ...this.payload }, count: out.length });
    } else if (this.op === 'delete') {
      out = this.rows().filter(match);
      db[this.name] = this.rows().filter((r) => !match(r));
      writes.push({ table: this.name, op: 'delete', rows: out.map((r) => ({ ...r })) });
    } else {
      out = this.rows().filter(match);
      if (this._order) { const [c, asc] = this._order; out = [...out].sort((a, b) => (asc ? 1 : -1) * cmp(a[c] ?? '', b[c] ?? '')); }
      if (this._limit != null) out = out.slice(0, this._limit);
    }
    const copy = out.map((r) => ({ ...r }));
    if (this.op !== 'select' && !this._returning) return { data: null, error: null };
    if (this._single) {
      if (copy.length > 1) return { data: null, error: { code: 'PGRST116', message: 'more than one row' } };
      if (!copy.length && this._single === 'one') return { data: null, error: { code: 'PGRST116', message: 'no rows' } };
      return { data: copy[0] ?? null, error: null };
    }
    return { data: copy, error: null };
  }
  then(res, rej) {
    let r;
    try { r = this.run(); } catch (e) { return Promise.reject(e).then(res, rej); }
    return Promise.resolve(r).then(res, rej);
  }
}

const sameEmail = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
const publicUser = (u) => (u ? { id: u.id, email: u.email, user_metadata: u.user_metadata, is_anonymous: u.is_anonymous } : null);

export function createClient() {
  return {
    from: (name) => new Query(name),
    rpc: (name) => Promise.resolve({ data: null, error: { code: 'PGRST202', message: `mock: no rpc ${name}` } }),
    auth: {
      getUser: async (token) => {
        const u = authUsers.find((x) => x.id === tokens[token]);
        return u ? { data: { user: publicUser(u) }, error: null } : { data: { user: null }, error: { message: 'invalid token' } };
      },
      admin: {
        createUser: async ({ email, password = null, user_metadata = {} }) => {
          if (authUsers.some((u) => sameEmail(u.email, email))) {
            return { data: { user: null }, error: { message: 'A user with this email address has already been registered' } };
          }
          const u = makeLogin({ email, password, user_metadata });
          writes.push({ table: 'auth.users', op: 'create', id: u.id, email });
          return { data: { user: publicUser(u) }, error: null };
        },
        updateUserById: async (id, patch) => {
          const u = authUsers.find((x) => x.id === id);
          if (!u) return { data: { user: null }, error: { message: 'User not found' } };
          if ('password' in patch) { u.password = patch.password; writes.push({ table: 'auth.users', op: 'password', id }); }
          return { data: { user: publicUser(u) }, error: null };
        },
        getUserById: async (id) => {
          const u = authUsers.find((x) => x.id === id);
          return u ? { data: { user: publicUser(u) }, error: null } : { data: { user: null }, error: { message: 'User not found' } };
        },
        generateLink: async ({ email }) => {
          const u = authUsers.find((x) => sameEmail(x.email, email));
          return u ? { data: { user: publicUser(u) }, error: null } : { data: null, error: { message: 'User not found' } };
        },
        listUsers: async () => ({ data: { users: authUsers.map(publicUser) }, error: null }),
      },
    },
  };
}

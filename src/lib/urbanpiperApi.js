// src/lib/urbanpiperApi.js
//
// Every call the screens make to the urbanpiper-* edge functions, built on one invoke(fn, body)
// so node tests drive it with a fake. lib/urbanpiper.js binds it to the Supabase client (or to the
// demo backend in mock mode). The bodies follow the SERVER API in the build notes exactly: all POST
// JSON, every body carries ops_location_id. The API key goes up once on connect and never comes
// back; the browser never holds it after that.

export const UP_FUNCTIONS = Object.freeze({
  connect: 'urbanpiper-connect',
  menu: 'urbanpiper-menu-push',
  stock: 'urbanpiper-stock-push',
  toggle: 'urbanpiper-store-toggle',
  status: 'urbanpiper-order-status',
});

/** The settings set_policy takes; anything else is dropped before it goes up. */
export const POLICY_KEYS = Object.freeze([
  'platform_accepts', 'default_prep_minutes', 'auto_print_receipt', 'menu_ids', 'alcohol_category_ids', 'auto_menu', 'auto_accept',
]);

/** The store fields save_store takes. */
export const STORE_KEYS = Object.freeze([
  'name', 'address', 'city', 'zip', 'phone', 'email', 'timings',
  'min_pickup_minutes', 'min_delivery_minutes', 'platforms',
]);

const pick = (obj, keys) => {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
};

const trimOrNull = (v) => {
  const s = v == null ? '' : String(v).trim();
  return s || null;
};

const posInt = (v) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n > 0 ? n : null;
};

const platformList = (list) => (Array.isArray(list)
  ? [...new Set(list.map((p) => String(p || '').trim().toLowerCase()).filter(Boolean))]
  : []);

/** The status answer, whether the function wraps it in { status } or not. */
export function unwrapStatus(r) {
  if (r && typeof r === 'object' && r.status && typeof r.status === 'object' && !Array.isArray(r.status)) return r.status;
  return r && typeof r === 'object' ? r : { connected: false };
}

export function createUrbanpiperApi(invoke) {
  const connectFn = (locId, action, extra = {}) => invoke(UP_FUNCTIONS.connect, { action, ops_location_id: locId, ...extra });

  return {
    /** Everything the card shows (see the SERVER API status shape). */
    status: (locId) => Promise.resolve(connectFn(locId, 'status')).then(unwrapStatus),

    /** biz_id is needed; the API user and key are optional (empty = ServOS's own partner key). */
    connect: (locId, { biz_id, api_username, api_key } = {}) => {
      const body = { biz_id: trimOrNull(biz_id) };
      const u = trimOrNull(api_username), k = trimOrNull(api_key);
      if (u) body.api_username = u;
      if (k) body.api_key = k;
      return connectFn(locId, 'connect', body);
    },

    /** Saves the store and sends it to UrbanPiper. */
    saveStore: (locId, store) => {
      const body = pick(store, STORE_KEYS);
      if (body.platforms !== undefined) body.platforms = platformList(body.platforms);
      return connectFn(locId, 'save_store', body);
    },

    /** What a paired POS needs: { ok, connected, auto_print_receipt, default_prep_minutes, paused }. */
    deviceStatus: (locId) => connectFn(locId, 'device_status'),

    setPolicy: (locId, patch) => connectFn(locId, 'set_policy', pick(patch, POLICY_KEYS)),
    registerWebhooks: (locId) => connectFn(locId, 'register_webhooks'),
    disconnect: (locId) => connectFn(locId, 'disconnect'),

    /** The warnings a send would raise, nothing sent: { warnings, counts }. */
    previewMenu: (locId) => invoke(UP_FUNCTIONS.menu, { ops_location_id: locId, preview: true }),
    /** Sends the menu: { ok, request_ids, warnings }. The result arrives later, read by status. */
    sendMenu: (locId, { flush = false } = {}) => invoke(UP_FUNCTIONS.menu, flush ? { ops_location_id: locId, flush: true } : { ops_location_id: locId }),
    /** What UrbanPiper knows the menu by, from the last send: { rows: [{ kind, name, ref, local_id }] }. */
    menuRefs: (locId) => connectFn(locId, 'menu_refs'),

    resyncStock: (locId) => invoke(UP_FUNCTIONS.stock, { ops_location_id: locId, full: true }),
    /** changes: [{ id, available }] */
    pushStock: (locId, changes) => invoke(UP_FUNCTIONS.stock, {
      ops_location_id: locId,
      changes: (Array.isArray(changes) ? changes : []).filter((c) => c && c.id).map((c) => ({ id: String(c.id), available: !!c.available })),
    }),

    /** minutes empty = until staff turn it back on; platforms empty = every delivery app. */
    pause: (locId, { minutes, platforms } = {}) => {
      const body = { ops_location_id: locId, action: 'pause' };
      const m = posInt(minutes);
      if (m) body.minutes = m;
      const list = platformList(platforms);
      if (list.length) body.platforms = list;
      return invoke(UP_FUNCTIONS.toggle, body);
    },
    resume: (locId, { platforms } = {}) => {
      const body = { ops_location_id: locId, action: 'resume' };
      const list = platformList(platforms);
      if (list.length) body.platforms = list;
      return invoke(UP_FUNCTIONS.toggle, body);
    },

    /** action: accept | prep | ready | collected | reject | cancel. opts: prep_minutes, reason. */
    pushStatus: (locId, ref, action, opts = {}) => invoke(UP_FUNCTIONS.status, { ops_location_id: locId, ref, action, ...opts }),
  };
}

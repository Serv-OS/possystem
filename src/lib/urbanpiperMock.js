// src/lib/urbanpiperMock.js
//
// A made up UrbanPiper backend for demo / mock mode (no keys, no database), so the Back Office
// card can be seen and clicked through. It answers the same calls with the same shapes as the
// SERVER API in the build notes. Nothing here is sent anywhere. Demo data only: no real venue.

import { UP_FUNCTIONS } from './urbanpiperApi.js';

export const MOCK_MENUS = Object.freeze([
  { id: 'menu-all-day', name: 'All day', is_active: true },
  { id: 'menu-breakfast', name: 'Breakfast', is_active: true },
  { id: 'menu-old', name: 'Old summer menu', is_active: false },
]);

export const MOCK_REFS = Object.freeze({
  categories: [{ id: 'cat-hot-drinks', name: 'Hot drinks' }, { id: 'cat-food', name: 'Food' }],
  items: [
    { id: 'item-flat-white', name: 'Flat white' },
    { id: 'item-bacon-roll', name: 'Bacon roll' },
    { id: 'item-latte', name: 'Latte' },
  ],
  groups: [{ id: 'grp-milk', name: 'Milk', options: [{ id: 'opt-oat', name: 'Oat milk' }, { id: 'opt-soy', name: 'Soy milk' }] }],
});

const MOCK_WARNINGS = [
  { code: 'deliveroo_nutrition', ref: 'item-bacon-roll', name: 'Bacon roll', message: 'Deliveroo needs calories and servings for Bacon roll.' },
  { code: 'alcohol_unknown', ref: 'item-latte', name: 'Latte', message: 'Just Eat needs to know if Latte contains alcohol. Mark your alcohol categories in Challenge 21 settings.' },
  { code: 'one_size', ref: 'item-flat-white', name: 'Flat white', message: 'Flat white has only one size. The delivery apps need at least two sizes in a size choice.' },
];

const MOCK_ERRORS = [
  { entity: 'item', ref: 'item-bacon-roll', name: 'Bacon roll', message: 'The picture could not be loaded. Use a jpg or png picture.' },
  { entity: 'option', ref: 'opt-soy', name: 'Soy milk', message: 'The price must be 0 or more.' },
];

const delay = (ms) => new Promise((r) => setTimeout(r, ms));

/** opts: { now() } (a clock), { wait } ms per call, { start: 'connected' } to begin connected. */
export function createUrbanpiperMock({ now = () => Date.now(), wait = 250, start = null } = {}) {
  const iso = (ms) => new Date(ms).toISOString();
  const fresh = () => ({
    configured: true,
    connected: false,
    biz_id: null,
    store_ref: null,
    store: null,
    platforms: [],
    menu: { state: 'none', last_push_at: null, done_at: null, counts: null, errors: [], warnings: [] },
    stock: { last_push_at: null, errors: [] },
    policy: { platform_accepts: {}, default_prep_minutes: 20, auto_print_receipt: true, menu_ids: [], alcohol_category_ids: [] },
    paused: null,
    webhooks: { ok: false, registered_at: null, missing: [] },
    last_order_at: null,
    events_waiting: 0,
  });
  let s = fresh();
  let sends = 0;

  const connect = (biz) => {
    const t = now();
    s.connected = true;
    s.biz_id = String(biz);
    s.store_ref = 'demo-site-1';
    s.store = {
      name: 'Demo kitchen', address: '1 Market Street', city: 'Manchester', zip: 'M1 1AA', phone: '0161 000 0000', email: '',
      timings: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
        .map((day) => ({ day, slots: [{ start: '11:00', end: day === 'friday' || day === 'saturday' ? '23:00' : '22:00' }] })),
      min_pickup_minutes: 15, min_delivery_minutes: 30, platforms: ['deliveroo', 'ubereats', 'justeat'],
      pushed_at: iso(t), up_state: 'created',
    };
    s.platforms = [
      { code: 'deliveroo', name: 'Deliveroo', state: 'live', updated_at: iso(t - 3_600_000) },
      { code: 'ubereats', name: 'Uber Eats', state: 'not_ordering', updated_at: iso(t - 7_200_000) },
      { code: 'justeat', name: 'Just Eat', state: 'waiting', updated_at: null },
    ];
    s.webhooks = { ok: true, registered_at: iso(t), missing: [] };
    s.last_order_at = iso(t - 25 * 60_000);
  };
  if (start === 'connected') connect('12345');

  // A sent menu "comes back" a moment later: the first send with item errors, later ones clean.
  const settleMenu = () => {
    if (s.menu.state !== 'waiting' && s.menu.state !== 'sending') return;
    if (now() - new Date(s.menu.last_push_at).getTime() < 2500) return;
    if (sends === 1) s.menu = { ...s.menu, state: 'failed', done_at: iso(now()), errors: MOCK_ERRORS.map((e) => ({ ...e })) };
    else s.menu = { ...s.menu, state: 'done', done_at: iso(now()), errors: [] };
  };
  const settlePause = () => {
    if (s.paused?.until && new Date(s.paused.until).getTime() <= now()) s.paused = null;
  };

  const snapshot = () => JSON.parse(JSON.stringify(s));

  async function invoke(fn, body = {}) {
    if (wait) await delay(wait);
    settleMenu(); settlePause();
    if (fn === UP_FUNCTIONS.connect) {
      switch (body.action) {
        case 'status': return snapshot();
        case 'connect':
          if (!String(body.biz_id || '').trim()) throw new Error('Type your UrbanPiper business id.');
          connect(body.biz_id);
          return { ok: true };
        case 'save_store': {
          const t = now();
          const { action: _a, ops_location_id: _l, ...store } = body;
          s.store = { ...(s.store || {}), ...store, pushed_at: iso(t), up_state: 'created' };
          for (const code of store.platforms || []) {
            if (!s.platforms.some((p) => p.code === code)) s.platforms.push({ code, name: code, state: 'waiting', updated_at: null });
          }
          s.platforms = s.platforms.filter((p) => (store.platforms || []).includes(p.code));
          return { ok: true, warnings: [] };
        }
        case 'set_policy': {
          const { action: _a, ops_location_id: _l, ...patch } = body;
          s.policy = { ...s.policy, ...patch };
          return { ok: true };
        }
        case 'register_webhooks':
          s.webhooks = { ok: true, registered_at: iso(now()), missing: [] };
          return { ok: true };
        case 'disconnect':
          s = fresh();
          return { ok: true };
        default:
          throw new Error(`Unknown action: ${body.action}`);
      }
    }
    if (fn === UP_FUNCTIONS.menu) {
      const counts = { categories: 2, items: 3, option_groups: 1, options: 2 };
      if (body.preview) return { warnings: MOCK_WARNINGS.map((w) => ({ ...w })), counts };
      sends += 1;
      s.menu = { state: 'waiting', last_push_at: iso(now()), done_at: null, counts, errors: [], warnings: MOCK_WARNINGS.map((w) => ({ ...w })) };
      return { ok: true, request_ids: [`demo-${sends}-master`, `demo-${sends}-store`], warnings: MOCK_WARNINGS.map((w) => ({ ...w })) };
    }
    if (fn === UP_FUNCTIONS.stock) {
      s.stock = { last_push_at: iso(now()), errors: [] };
      return { ok: true };
    }
    if (fn === UP_FUNCTIONS.toggle) {
      if (body.action === 'pause') {
        const until = body.minutes ? iso(now() + Number(body.minutes) * 60_000) : null;
        s.paused = { until, platforms: body.platforms || [] };
        return { ok: true, paused: s.paused };
      }
      if (body.action === 'resume') {
        if (body.platforms?.length && s.paused?.platforms?.length) {
          const left = s.paused.platforms.filter((p) => !body.platforms.includes(p));
          s.paused = left.length ? { ...s.paused, platforms: left } : null;
        } else s.paused = null;
        return { ok: true, paused: s.paused };
      }
      throw new Error(`Unknown action: ${body.action}`);
    }
    if (fn === UP_FUNCTIONS.status) {
      return { ok: true, sent: [], ignored: [] };
    }
    throw new Error(`Unknown function: ${fn}`);
  }

  return { invoke, menus: MOCK_MENUS, refs: MOCK_REFS, peek: snapshot };
}

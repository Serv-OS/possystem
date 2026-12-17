// src/lib/urbanpiperMock.js
//
// A made up UrbanPiper backend for demo / mock mode (no keys, no database), so the Back Office
// card can be seen and clicked through. It answers the same calls with the same shapes as the
// urbanpiper-* functions (commit c7934da0: urbanpiper-sync connectionStatus and friends). Nothing
// here is sent anywhere. Demo data only: no real venue.

import { UP_FUNCTIONS } from './urbanpiperApi.js';

export const MOCK_MENUS = Object.freeze([
  { id: 'menu-all-day', name: 'All day', is_active: true },
  { id: 'menu-breakfast', name: 'Breakfast', is_active: true },
  { id: 'menu-old', name: 'Old summer menu', is_active: false },
]);

export const MOCK_CATEGORIES = Object.freeze([
  { id: 'cat-hot-drinks', name: 'Hot drinks' },
  { id: 'cat-food', name: 'Food' },
  { id: 'cat-beer', name: 'Beer and cider' },
  { id: 'cat-wine', name: 'Wine' },
]);
/** The demo venue's Challenge 21 alcohol categories (the card offers them as a start). */
export const MOCK_CHALLENGE21_IDS = Object.freeze(['cat-beer', 'cat-wine']);

export const MOCK_REFS = Object.freeze({
  categories: MOCK_CATEGORIES.map((c) => ({ ...c })),
  items: [
    { id: 'item-flat-white', name: 'Flat white' },
    { id: 'item-bacon-roll', name: 'Bacon roll' },
    { id: 'item-latte', name: 'Latte' },
    { id: 'item-lager', name: 'Lager' },
  ],
  groups: [{ id: 'grp-milk', name: 'Milk', options: [{ id: 'opt-oat', name: 'Oat milk' }, { id: 'opt-soy', name: 'Soy milk' }] }],
});

const OTHER_WARNINGS = [
  // one summary line for the whole menu, like the server (not one line per item)
  { code: 'deliveroo_nutrition', platform: 'deliveroo', count: 3, message: 'Deliveroo needs calories and servings on every item. 3 items have none, for example Bacon roll.' },
  { code: 'one_size', ref: 'item-flat-white', name: 'Flat white', message: 'Flat white has only one size. The delivery apps need at least two sizes in a size choice.' },
];
// Until the alcohol categories are picked, the menu builder asks about every item.
const alcoholWarnings = () => MOCK_REFS.items.map((it) => ({
  code: 'alcohol_unknown', ref: it.id, name: it.name, platform: 'justeat',
  message: `Just Eat needs to know if ${it.name} contains alcohol. Mark your alcohol categories in Challenge 21 settings.`,
}));

const MOCK_ERRORS = [
  { entity: 'item', ref: 'item-bacon-roll', name: 'Bacon roll', message: 'The picture could not be loaded. Use a jpg or png picture.' },
  { entity: 'option', ref: 'opt-soy', name: 'Soy milk', message: 'The price must be 0 or more.' },
];

const NAMES = { deliveroo: 'Deliveroo', ubereats: 'Uber Eats', justeat: 'Just Eat', doordash: 'DoorDash', grubhub: 'Grubhub' };
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const httpError = (message) => Object.assign(new Error(message), { demo: true });

/** opts: { now() } (a clock), { wait } ms per call, { start: 'connected' } to begin connected. */
export function createUrbanpiperMock({ now = () => Date.now(), wait = 250, start = null } = {}) {
  const iso = (ms) => new Date(ms).toISOString();
  const fresh = () => ({
    connected: false,
    biz_id: null,
    store_ref: null,
    own_key: false,
    store: {},
    platforms: {},
    menu: { state: 'none', step: null, last_push_at: null, done_at: null, error: null, counts: {}, errors: [], warnings: [], publish: {}, auto: true },
    stock: { last_push_at: null, errors: [], waiting_to_resend: false },
    policy: { platform_accepts: { deliveroo: true, justeat: true, ubereats: false }, default_prep_minutes: 15, auto_print_receipt: true, menu_ids: [], alcohol_category_ids: null, auto_accept: {} },
    paused: null,
    webhooks: { ok: false, registered_at: null, missing: [], error: null },
    last_order_at: null,
    events_waiting: 0,
    menuSent: false,
  });
  let s = fresh();
  let sends = 0;

  const platform = (state, extra = {}) => ({
    state, ordering: state === 'live' ? true : state === 'waiting' ? null : false,
    last_action: null, last_action_ok: null, reason: null, editable: true, updated_at: null, ...extra,
  });

  const connect = (biz, ownKey) => {
    const t = now();
    s.connected = true;
    s.biz_id = String(biz);
    s.store_ref = 'demo-site-1';
    s.own_key = !!ownKey;
    s.store = {
      name: 'Demo kitchen', address: '1 Market Street', city: 'Manchester', zip: 'M1 1AA', phone: '0161 000 0000', email: '',
      timings: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
        .map((day) => ({ day, slots: [{ start: '11:00', end: day === 'friday' || day === 'saturday' ? '23:00' : '22:00' }] })),
      min_pickup_minutes: 15, min_delivery_minutes: 30, platforms: ['deliveroo', 'ubereats', 'justeat'],
      pushed_at: iso(t), up_state: 'done', error: null,
    };
    s.platforms = {
      deliveroo: platform('live', { last_action: 'live', last_action_ok: true, updated_at: iso(t - 3_600_000) }),
      ubereats: platform('not_linked', { last_action: 'enable', last_action_ok: false, reason: 'The store is not set up on Uber Eats yet.', updated_at: iso(t - 7_200_000) }),
      justeat: platform('waiting'),
    };
    s.webhooks = { ok: true, registered_at: iso(t), missing: [], error: null };
    s.last_order_at = iso(t - 25 * 60_000);
  };
  if (start === 'connected') connect('12345');

  // A sent menu moves on a step at a time: master, store, then done (the first send ends with item
  // errors, later ones are taken and put live).
  const settleMenu = () => {
    const m = s.menu;
    if (m.state !== 'waiting') return;
    const age = now() - new Date(m.last_push_at).getTime();
    if (age >= 1200 && m.step === 'master') s.menu = { ...m, step: 'store' };
    if (age < 2500) return;
    if (sends === 1) s.menu = { ...s.menu, state: 'failed', step: 'store', done_at: iso(now()), errors: MOCK_ERRORS.map((e) => ({ ...e })) };
    else {
      s.menu = {
        ...s.menu, state: 'done', step: 'publish', done_at: iso(now()), errors: [],
        publish: { deliveroo: { state: 'done', at: iso(now()) }, ubereats: { state: 'sent', at: iso(now()) }, justeat: { state: 'done', at: iso(now()) } },
      };
      s.menuSent = true;
    }
  };
  const settlePause = () => {
    if (s.paused?.until && new Date(s.paused.until).getTime() <= now()) {
      for (const p of s.paused.platforms || []) if (s.platforms[p]?.state === 'paused') s.platforms[p] = { ...s.platforms[p], state: 'live', last_action: 'enable', last_action_ok: true };
      s.paused = null;
    }
  };

  const statusView = () => {
    if (!s.connected) return { configured: true, connected: false };
    const codes = [...new Set([...(s.store.platforms || []), ...Object.keys(s.platforms)])];
    return JSON.parse(JSON.stringify({
      configured: true, connected: true, biz_id: s.biz_id, store_ref: s.store_ref, own_key: s.own_key,
      store: s.store,
      platforms: codes.map((code) => ({ code, name: NAMES[code] || code, ...(s.platforms[code] || platform('waiting')) })),
      menu: s.menu, stock: s.stock, policy: s.policy, paused: s.paused, webhooks: s.webhooks,
      last_order_at: s.last_order_at, events_waiting: s.events_waiting,
    }));
  };
  const strip = ({ action: _a, ops_location_id: _l, ...rest }) => rest;

  async function invoke(fn, body = {}) {
    if (wait) await delay(wait);
    settleMenu(); settlePause();
    if (fn === UP_FUNCTIONS.connect) {
      switch (body.action) {
        case 'status': return { ok: true, status: statusView() };
        case 'device_status':
          return {
            ok: true, connected: s.connected, auto_print_receipt: s.connected ? s.policy.auto_print_receipt !== false : false,
            default_prep_minutes: s.connected ? s.policy.default_prep_minutes : null, paused: s.paused,
            // Round 2: what is wrong, in plain sentences naming the platform
            alerts: s.connected ? Object.entries(s.platforms).filter(([, p]) => p.state === 'not_linked')
              .map(([code]) => ({ kind: 'platform_off', message: `${NAMES[code] || code} has switched your store off. Check it in UrbanPiper.`, at: iso(now()) }))
              .concat(s.menu.state === 'failed' ? [{ kind: 'menu_failed', message: 'The menu did not go to UrbanPiper. Open 3rd Party orders in the Back Office.', at: iso(now()) }] : []) : [],
          };
        case 'menu_refs':
          return {
            ok: true,
            rows: s.menuSent ? [
              ...MOCK_CATEGORIES.map((c) => ({ kind: 'category', name: c.name, ref: c.id, local_id: c.id })),
              ...MOCK_REFS.items.map((it) => ({ kind: 'item', name: it.name, ref: it.id, local_id: it.id })),
              { kind: 'option_group', name: 'Milk', ref: 'grp-milk', local_id: 'grp-milk' },
              { kind: 'option', name: 'Oat milk', ref: 'grp-milk~opt-oat', local_id: 'opt-oat' },
            ] : [],
          };
        case 'connect':
          if (!String(body.biz_id || '').trim()) throw httpError('Type the UrbanPiper business id (Biz Id).');
          connect(body.biz_id, body.api_username && body.api_key);
          return { ok: true, webhooks: { ok: true, missing: [], error: null }, status: statusView() };
        case 'save_store': {
          if (!s.connected) throw httpError('Connect this site to UrbanPiper first.');
          const store = strip(body);
          if (!store.name || !store.city) throw httpError('UrbanPiper needs the site name and town or city.');
          s.store = { ...s.store, ...store, pushed_at: iso(now()), up_state: 'sending', error: null };
          for (const code of Object.keys(s.platforms)) if (!(store.platforms || []).includes(code)) delete s.platforms[code];
          for (const code of store.platforms || []) if (!s.platforms[code]) s.platforms[code] = platform('waiting');
          const warnings = (store.timings || []).length ? [] : [{ code: 'store_timings', message: 'Just Eat and Uber Eats need opening hours for this site.' }];
          return { ok: true, request_id: `demo-store-${now()}`, warnings };
        }
        case 'set_policy': {
          if (!s.connected) throw httpError('Connect this site to UrbanPiper first.');
          const patch = strip(body);
          if ('auto_menu' in patch) { s.menu = { ...s.menu, auto: patch.auto_menu !== false }; delete patch.auto_menu; }
          s.policy = { ...s.policy, ...patch };
          return { ok: true, status: statusView() };
        }
        case 'register_webhooks':
          s.webhooks = { ok: true, registered_at: iso(now()), missing: [], error: null };
          return { ok: true, webhooks: s.webhooks };
        case 'disconnect':
          s = fresh(); sends = 0;
          return { ok: true };
        default:
          throw httpError(`unknown action: ${body.action}`);
      }
    }
    if (fn === UP_FUNCTIONS.menu) {
      if (!s.connected) throw httpError('Connect this site to UrbanPiper first.');
      const counts = { categories: MOCK_CATEGORIES.length, items: MOCK_REFS.items.length, option_groups: 1, options: 2 };
      const warnings = [...OTHER_WARNINGS, ...(s.policy.alcohol_category_ids == null ? alcoholWarnings() : [])].map((w) => ({ ...w }));
      if (body.preview) return { ok: true, warnings, counts };
      if (s.menu.state === 'waiting' || s.menu.state === 'sending') throw httpError('A menu is on its way to UrbanPiper already. Wait for it to finish.');
      sends += 1;
      s.menu = { ...s.menu, state: 'waiting', step: 'master', last_push_at: iso(now()), done_at: null, error: null, counts, errors: [], warnings, publish: {} };
      return { ok: true, request_ids: [`demo-${sends}-master`], warnings };
    }
    if (fn === UP_FUNCTIONS.stock) {
      if (!s.connected) return { ok: true, skipped: 'not connected' };
      if (!s.menuSent) return { ok: true, skipped: 'Send the menu to UrbanPiper first.' };
      s.stock = {
        last_push_at: iso(now()), waiting_to_resend: false,
        // the server's shape: the whole sentence, naming the app and the item
        errors: [{ ref: 'item-lager', name: 'Lager', platform: 'ubereats', platform_name: 'Uber Eats', message: 'Uber Eats did not change Lager: Item not found on the store.', at: iso(now()) }],
      };
      return { ok: true };
    }
    if (fn === UP_FUNCTIONS.toggle) {
      if (!s.connected) throw httpError('Connect this site to UrbanPiper first.');
      const asked = (body.platforms || []).map((p) => String(p).toLowerCase());
      const platforms = asked.length ? asked : [...(s.store.platforms || [])];
      if (body.action === 'pause') {
        const until = body.minutes ? iso(now() + Number(body.minutes) * 60_000) : null;
        s.paused = { until, platforms, at: iso(now()) };
        for (const p of platforms) if (s.platforms[p]?.state === 'live') s.platforms[p] = { ...s.platforms[p], state: 'paused', last_action: 'disable', last_action_ok: true, updated_at: iso(now()) };
        return { ok: true, paused: s.paused, request_id: `demo-toggle-${now()}` };
      }
      if (body.action === 'resume') {
        for (const p of platforms) if (s.platforms[p]?.state === 'paused') s.platforms[p] = { ...s.platforms[p], state: 'live', last_action: 'enable', last_action_ok: true, updated_at: iso(now()) };
        const left = s.paused ? (s.paused.platforms || []).filter((p) => !platforms.includes(p)) : [];
        s.paused = left.length ? { ...s.paused, platforms: left } : null;
        return { ok: true, paused: s.paused, request_id: `demo-toggle-${now()}` };
      }
      throw httpError('action must be pause or resume');
    }
    if (fn === UP_FUNCTIONS.status) {
      return { ok: true, sent: [] };
    }
    throw httpError(`Unknown function: ${fn}`);
  }

  return {
    invoke, menus: MOCK_MENUS, refs: MOCK_REFS, categories: MOCK_CATEGORIES, challenge21Ids: MOCK_CHALLENGE21_IDS,
    peek: statusView,
  };
}

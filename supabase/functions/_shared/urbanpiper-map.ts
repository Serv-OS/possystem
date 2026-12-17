// supabase/functions/_shared/urbanpiper-map.ts
//
// Pure mappers between the ServOS data model and UrbanPiper (the pipe to Deliveroo, Uber Eats,
// Just Eat, DoorDash and Grubhub). No Deno globals, no network, no clock unless one is passed in,
// so node tests drive every rule (src/lib/urbanpiper/*.test.js) and the edge functions run the
// same code. Mirrors hubrise-map.ts, which it replaces:
//
//   1. buildUpMenu()          ServOS menu -> UrbanPiper menu ingest payload (master '-1' or store)
//   2. upOrderToQueueRow()    UrbanPiper order_placed -> ServOS order_queue row (source 'delivery_app')
//   3. status rules           our actions -> UrbanPiper new_status (forward only), and back
//   4. stock, store, store toggle and webhook registration payloads
//   5. parsers for every callback UrbanPiper sends us
//
// Every field name here is taken from the UrbanPiper developer docs (export of 25 Nov 2026). Where
// the docs leave a question open, the safe choice is a named constant below, so it can be changed in
// one place once UrbanPiper answers.

import { phoneMatchKey } from './phoneKey.js';

// ── Constants ────────────────────────────────────────────────────────────────

export const UP_PROVIDER = 'urbanpiper';
export const UP_SOURCE = 'delivery_app';
export const UP_REF_PREFIX = 'UP-';
/** The location ref of the master (base) catalogue in the menu ingest URL. */
export const MASTER_LOCATION_REF = '-1';
/** A merchant_id of -1 means "no POS id configured" (an item or option UrbanPiper cannot map). */
export const UNKNOWN_MERCHANT_ID = '-1';
/** ref_id limit (stores: "Maximum 128 characters"; the same is assumed for menu entities). */
export const REF_MAX = 128;

/** The X-UPR-Event-Type header codes (docs: Webhook Event Headers). */
export const UP_EVENT_CODES: Record<string, string> = {
  '18': 'order_placed',
  '60008': 'order_status_update',
  '60012': 'rider_status_update',
  '60013': 'inventory_update',
  '60014': 'store_creation',
  '60015': 'store_action',
  '12004': 'item_state_toggle',
  '12005': 'option_state_toggle',
  '60016': 'catalogue_timing_grp',
  '12002': 'hub_menu_publish',
  '60018': 'order_items_oos_processed',
  '60017': 'order_feature_action',
  '60019': 'webhook_order_retry',
  '10005': 'user_feedback',
};

/** The webhook event types we register (docs: Setting-up Webhooks, event_type values). Timing groups
 *  (not used), Swiggy stock out and Zomato feature actions are left out. */
export const UP_WEBHOOK_EVENTS = Object.freeze([
  'order_placed', 'order_status_update', 'rider_status_update',
  'inventory_update', 'store_creation', 'store_action',
  'item_state_toggle', 'option_state_toggle', 'hub_menu_publish',
]);

/** Retry gaps for our webhooks. 'minutes' (the docs' default) spreads the 4 tries over about four
 *  minutes, so a short outage on our side does not drop an order; 'seconds' would spend all four
 *  tries in about four seconds. */
export const WEBHOOK_RETRY_UNITS = 'minutes';

/** Platform codes (docs: Aggregators) to the name staff and reports see. */
export const CHANNEL_NAMES: Record<string, string> = {
  deliveroo: 'Deliveroo',
  ubereats: 'Uber Eats',
  justeat: 'Just Eat',
  doordash: 'DoorDash',
  grubhub: 'Grubhub',
  skipthedishes: 'SkipTheDishes',
  flipdish: 'Flipdish',
  glovo: 'Glovo',
  wolt: 'Wolt',
  hungrypanda: 'HungryPanda',
  ezcater: 'ezCater',
  web: 'Online',
  app_android: 'App',
  app_ios: 'App',
  satellite: 'UrbanPiper',
};

/** Deliveroo and Just Eat: "Orders will be relayed to POS only after the orders are accepted in the
 *  ... dashboard" (docs: Aggregator Constraints). Such an order arrives already accepted. The
 *  connection setting platform_accepts overrides this per channel (BUILD.md decision 5). */
export const TABLET_ACCEPTED_PLATFORMS = Object.freeze(['deliveroo', 'justeat']);

/** Statuses a platform does not act on (docs: Aggregator Constraints). We still send them to
 *  UrbanPiper (Acknowledged must come before Food Ready there), but the screen should not promise
 *  the platform heard it. */
export const PLATFORM_IGNORES = {
  deliveroo: ['Acknowledged', 'Completed', 'Cancelled'],
  justeat: ['Acknowledged', 'Completed', 'Cancelled'],
} as Record<string, string[]>;
/** Uber Eats "supports only Acknowledged and Cancelled from us. Dispatched and Completed are
 *  supported for self-delivery orders only." */
export const UBEREATS_ONLY = ['Acknowledged', 'Cancelled'];
export const UBEREATS_SELF_DELIVERY_EXTRA = ['Dispatched', 'Completed'];

/** Platforms that take Update Order Prep Time (a delta) instead of extra.prep_time_mins at accept. */
export const PREP_TIME_ENDPOINT_PLATFORMS = Object.freeze(['ubereats', 'talabat', 'careem', 'foodora']);

/** Order status ranks (docs: Status transition rules). Cancelled is terminal. */
export const STATUS_RANK: Record<string, number> = {
  Placed: 0, Acknowledged: 1, Confirmed: 2, 'Food Ready': 3, Dispatched: 4, Completed: 5, Cancelled: 9,
};
/** The docs allow a POS cancel up to Confirmed for aggregator delivered orders, but the
 *  certification page says "allow the order cancellation request from the POS only for the orders
 *  that are not Acknowledged yet". We follow the certification rule. */
export const POS_CANCEL_ONLY_BEFORE_ACK = true;
/** Cancellation reasons the POS may send (docs: Order Status Update, reason_code), with the words
 *  staff see in the reason picker. */
export const UP_CANCEL_REASONS = Object.freeze([
  { code: 'item_out_of_stock', label: 'An item is sold out' },
  { code: 'option_out_of_stock', label: 'An option is sold out' },
  { code: 'store_busy', label: 'Too busy' },
  { code: 'store_closed', label: 'We are closed' },
  { code: 'rider_not_available', label: 'No rider available' },
  { code: 'out_of_delivery_radius', label: 'Too far to deliver' },
  { code: 'total_mismatch', label: 'The price is wrong' },
  { code: 'invalid_item', label: 'An item is not on our menu' },
  { code: 'invalid_option', label: 'An option is not on our menu' },
  { code: 'special_instructions', label: 'We cannot do the request' },
  { code: 'connectivity_issue', label: 'A problem with our system' },
  { code: 'unspecified', label: 'Another reason' },
].map((r) => Object.freeze(r)));
/** The reason_code values alone. */
export const CANCEL_REASON_CODES = Object.freeze(UP_CANCEL_REASONS.map((r) => r.code));

/** Minutes a platform gives the POS to accept an order before it cancels it. The docs give foodora 5
 *  and Lieferando 4; the others are not documented (open question 4), so the POS counts down from a
 *  safe default. Only orders that need an accept in ServOS carry customer.acceptBy. */
export const UP_ACCEPT_LIMIT_MINUTES: Record<string, number> = { foodora: 5, lieferando: 4, default: 8 };
/** An order is for later (customer.scheduledFor) when it is wanted more than prep time plus this. */
export const SCHEDULED_MARGIN_MINUTES = 15;
/** Prep minutes, one range everywhere on the server (the site's default prep time, an accept's prep
 *  time, the time a POS accept sends): 1 to 180, default 15 (also the platform sends none). */
export const UP_PREP_MINUTES = Object.freeze({ min: 1, max: 180, default: 15 });
/** A prep time in UP_PREP_MINUTES: a whole number in range; anything not a positive number is the default. */
export function clampPrepMinutes(v: unknown): number {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n) || n <= 0) return UP_PREP_MINUTES.default;
  return Math.min(UP_PREP_MINUTES.max, Math.max(UP_PREP_MINUTES.min, n));
}
/** Store toggle reason_code values (docs: Store Toggle, Reason Codes). */
export const STORE_REASON_CODES = Object.freeze([
  'connectivity_issue', 'staff_unavailable', 'low_inventory', 'high_order_volume', 'electricity_issue',
  'equipment_issue', 'municipal_constraints', 'aggregator_disabled', 'other',
]);
/** Store toggle actions (docs: Store Toggle, action). */
export const STORE_ACTIONS = Object.freeze([
  'enable', 'disable', 'publish', 'verify', 'publish_timings', 'publish_holiday_timings',
  'enable_quiet_prep_mode', 'enable_busy_prep_mode',
]);

/** Menu Toggle: "The limit on the number of items/options for this action is 400." */
export const STOCK_TOGGLE_CHUNK = 400;
/** Menu ingest: "you cannot create/update more than 3000 items and 10000 options". */
export const MENU_MAX_ITEMS = 3000;
export const MENU_MAX_OPTIONS = 10000;
/** Store toggle turn_on_at: at least 5 minutes and at most 30 days from now. */
export const STORE_PAUSE_MIN_MS = 5 * 60_000;
export const STORE_PAUSE_MAX_MS = 30 * 24 * 60 * 60_000;
/** A pause asked for at the 5 minute floor would reach UrbanPiper a moment later and be refused, so
 *  anything below floor + margin is moved up to it. */
export const STORE_PAUSE_MARGIN_MS = 60_000;

/** Item title length the platforms accept (from PLAN.md section 4; not in the API docs export). */
export const TITLE_MIN = 2;
export const TITLE_MAX = 120;
/** Deliveroo hero image (from PLAN.md; the docs only say it is set in Atlas). */
export const DELIVEROO_HERO = { format: ['jpg', 'jpeg'], width: 1200, height: 800, maxBytes: 1_000_000 };
/** Uber Eats item images (docs: UberEats constraints). */
export const UBEREATS_IMAGE = { format: ['jpg', 'jpeg', 'png', 'gif'], maxBytes: 10_000_000, minWidth: 550, maxWidth: 10_000, minHeight: 440, maxHeight: 10_000, minRatio: 5 / 4, maxRatio: 6 / 4 };

/** Our size products (type 'variants' with child rows) go up as one option group of this ref. */
export const VARIANT_GROUP_PREFIX = 'var-';
export const VARIANT_GROUP_TITLE = 'Choose one';
/** When one option ref would carry two prices or two titles, the later ones go up as
 *  '<group id>~<ref>' (the part after ~ is still our item or option id). */
export const OPTION_REF_SEPARATOR = '~';

/** Master push flushes nothing by default: a flush at master level removes every item from every
 *  store until the store pushes run. A store push flushes its own items and options, so the store
 *  holds exactly what was sent (the request carries them back in the same call). */
export const MASTER_FLUSH_DEFAULT = false;
export const STORE_FLUSH_DEFAULT = true;
/** On a master push, reset the links we own (option group to items, option to option groups,
 *  option to nested groups) so a removed link does not linger. */
export const MASTER_RESET_LINKS_DEFAULT = true;
/** The store call carries only what varies per store (docs: price, current_stock, sort_order,
 *  recommended, available for items; price and available for options). Categories and option
 *  groups live at master level only. */
export const STORE_CALL_CARRIES_STRUCTURE = false;
/** UK prices include VAT and must not carry taxes. A US sales tax line (ST_P) is sent only when the
 *  caller asks for it (open question 5). */
export const SEND_US_SALES_TAX_DEFAULT = false;

/** How a platform funded discount is booked: 'discount' (the order total is what the customer paid,
 *  every discount listed, each marked merchant or platform) or 'payment' (only the merchant's
 *  discount is a discount; the platform's share is a payment by the platform, so the check total is
 *  what the merchant is owed). */
export const PLATFORM_DISCOUNT_DEFAULT = 'discount';
/** On an order the platform's own rider delivers (delivery_type 'partner'), a delivery charge or a
 *  driver tip is the platform's money, not the venue's (BUILD.md worked example: "Deliveroo charges
 *  the customer delivery 2.49 (Deliveroo's money, not ours)"). Such lines are kept apart as
 *  customer.platformCharges and left out of our total. ctx.partnerFeesArePlatformMoney overrides. */
export const PARTNER_FEES_ARE_PLATFORM_MONEY = true;
export const PARTNER_FEE_TYPES = Object.freeze(['delivery', 'tip']);
/** No payment lines on an order: never assume it was paid (the HubRise rule). */
export const UNPAID_WHEN_NO_PAYMENT_LINES = true;
/** Option quantity when the item total cannot tell: the docs say a null option quantity "is same as
 *  the item's quantity", so a quantity is read as the count for the whole line. */
export const OPTION_QTY_DEFAULT_MODE = 'line';

const EPS = 0.005;
const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const str = (v: unknown) => (v == null ? '' : String(v));
const nonEmpty = (v: unknown) => { const s = str(v).trim(); return s ? s : null; };

// ── Small helpers ────────────────────────────────────────────────────────────

/** Platform code to display name ('deliveroo' -> 'Deliveroo'). Unknown codes are title cased. */
export function channelName(code: unknown): string {
  const k = str(code).trim().toLowerCase();
  if (!k) return 'Delivery app';
  if (CHANNEL_NAMES[k]) return CHANNEL_NAMES[k];
  return k.split(/[_\s-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** The name an order with no customer name carries ('Deliveroo customer'). Never written to the CRM. */
export const upPlaceholderName = (channel: string) => `${channel} customer`;
export const isUpPlaceholderName = (name: unknown, channel: string) => str(name).trim() === upPlaceholderName(channel);

/** The order_queue ref for an UrbanPiper order id. */
export const upRef = (upOrderId: unknown) => `${UP_REF_PREFIX}${str(upOrderId)}`;

/** The body we answer order_placed with: our order id at the root (docs: POS Order ID). */
export const upOrderAck = (upOrderId: unknown) => ({ order_ref_id: upRef(upOrderId) });

function localParts(ms: number, tz: string) {
  const fmt = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz || 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false,
  });
  const p: Record<string, string> = {};
  for (const x of fmt.formatToParts(new Date(ms))) p[x.type] = x.value;
  const hh = p.hour === '24' ? '00' : p.hour;
  return { date: `${p.year}-${p.month}-${p.day}`, dd: p.day, mm: p.month, hhmm: `${hh}:${p.minute}` };
}

/**
 * Store local time label for an epoch ms time: 'HH:MM', or 'DD/MM HH:MM' when it falls on another
 * store local day than refMs (the order's created time). null for no time.
 */
export function upTimeLabel(ms: unknown, tz: string, refMs?: unknown): string | null {
  const t = Number(ms);
  if (!ms || !Number.isFinite(t) || t <= 0) return null;
  const a = localParts(t, tz);
  const ref = Number(refMs);
  if (refMs && Number.isFinite(ref) && ref > 0) {
    const b = localParts(ref, tz);
    if (b.date !== a.date) return `${a.dd}/${a.mm} ${a.hhmm}`;
  }
  return a.hhmm;
}

const isoOf = (ms: unknown): string | null => {
  const t = Number(ms);
  return ms && Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : null;
};

/** E.164 for an inbound phone number: the one phone match key in the venue's region, else the
 *  conservative reading HubRise used (keep +, UK 0 to +44), else the text as sent. Never throws. */
export function toE164(raw: unknown, region = ''): string {
  const s = str(raw).trim();
  if (!s) return '';
  if (region) {
    try { const key = phoneMatchKey(s, region); if (key) return key; } catch { /* fall through */ }
  }
  if (s.startsWith('+')) return '+' + s.slice(1).replace(/[^\d]/g, '');
  const digits = s.replace(/[^\d]/g, '');
  if (!digits) return '';
  if (digits.startsWith('44')) return '+' + digits;
  if (digits.startsWith('0')) return '+44' + digits.slice(1);
  return s;
}

// ── 1. Menu ──────────────────────────────────────────────────────────────────

const displayName = (it: any) => it?.menu_name || it?.name || 'Item';

/** A Combo built from steps (same reading as hubrise-map comboWithSteps / src/lib/combo.js). */
export function comboWithSteps(it: any): boolean {
  if (!it || it.type !== 'combo') return false;
  const v = it.combo;
  const steps = Array.isArray(v) ? v : (v && typeof v === 'object' && Array.isArray(v.steps) ? v.steps : []);
  return steps.some((s: any) => !!s && typeof s === 'object' && !Array.isArray(s));
}

// Allergen names to the Deliveroo (allergy-*) and Uber Eats (allergen-*) EU 14 vocabulary (docs:
// Item Tags). A generic name maps to the platform's own generic tag. Unknown names send nothing.
const EU14: Record<string, string> = {
  gluten: 'gluten', cereals_containing_gluten: 'gluten', wheat: 'gluten', barley: 'gluten', oats: 'gluten', rye: 'gluten', spelt: 'gluten',
  crustaceans: 'crustaceans', crustacean: 'crustaceans', shellfish: 'crustaceans',
  eggs: 'eggs', egg: 'eggs', fish: 'fish', peanuts: 'peanuts', peanut: 'peanuts',
  soybeans: 'soybeans', soya: 'soybeans', soy: 'soybeans',
  milk: 'milk', dairy: 'milk', lactose: 'milk',
  nuts: 'nuts', tree_nuts: 'nuts', nut: 'nuts', almonds: 'nuts', almond: 'nuts', hazelnuts: 'nuts', hazelnut: 'nuts',
  cashews: 'nuts', cashew: 'nuts', walnuts: 'nuts', walnut: 'nuts', pecans: 'nuts', pistachios: 'nuts',
  celery: 'celery', mustard: 'mustard', sesame: 'sesame_seeds', sesame_seeds: 'sesame_seeds',
  sulphites: 'sulphur_dioxide_sulphites', sulfites: 'sulphur_dioxide_sulphites', sulphur_dioxide: 'sulphur_dioxide_sulphites',
  sulphur_dioxide_sulphites: 'sulphur_dioxide_sulphites', so2: 'sulphur_dioxide_sulphites',
  lupin: 'lupin', molluscs: 'molluscs', mollusc: 'molluscs', mollusks: 'molluscs',
};
function eu14(raw: unknown): string | null {
  const k = str(raw).trim().toLowerCase().replace(/[\s-]+/g, '_');
  return EU14[k] || null;
}

// Alcohol tags per platform (docs: Item Tags). DoorDash and Grubhub have only a "contains alcohol" tag.
const ALCOHOL_TAGS: Record<string, { yes: string | null; no: string | null }> = {
  deliveroo: { yes: 'alcohol-present', no: 'alcohol-absent' },
  justeat: { yes: 'alcohol-PRESENT', no: 'alcohol-ABSENT' },
  ubereats: { yes: 'alcohol-PRESENT', no: 'alcohol-ABSENT' },
  doordash: { yes: 'alcohol-ALCOHOL_PRESENT', no: null },
  grubhub: { yes: 'miscellaneous-ALCOHOL', no: null },
};
const PLATFORM_NAME_IN_TEXT = /\b(deliveroo|uber\s?eats|just\s?eat|door\s?dash|grub\s?hub)\b/i;

type Warning = { code: string; message: string; itemId?: string; name?: string; platform?: string; groupId?: string; count?: number };

/**
 * Build the UrbanPiper menu ingest payload.
 *
 * input: the menu hubrise-catalog.ts reads: { categories, items, modifierGroups, instructionGroups,
 *   publishIds (null = all), itemMenuId (item id -> selected menu, for tier prices), channel (price
 *   channel, default 'delivery') }
 * opts:
 *   scope              'master' (categories, items, option groups, options) or 'store' (per store
 *                      price, availability and sort only)
 *   platforms          the platform codes this business (master) or store sells on
 *   outOfStockIds      item ids sold out at this store (86 and stock at 0); store scope only
 *   outOfStockOptionIds option ids sold out at this store
 *   flush              master: flush_* (default MASTER_FLUSH_DEFAULT); store: STORE_FLUSH_DEFAULT
 *   resetLinks         master: clear_* on links we own (default MASTER_RESET_LINKS_DEFAULT)
 *   alcoholCategoryIds category ids that hold alcohol (the venue's Challenge 21 list). null or
 *                      missing = not known: no alcohol tag is sent and the item is named in warnings
 *   imageInfo          item id -> { width, height, bytes, format } when the caller measured images
 *   heroImage          the store's Deliveroo hero image info, or null
 *   usSalesTax         { rate } to send one ST_P 'Sales Tax' line on the master call (US only)
 *
 * Returns { payload, warnings, refs }. warnings name every item that breaks a platform rule, in
 * plain words for the Back Office. refs.optionRefsByItemId maps our item ids to the option refs that
 * sell them, so a sold out product reaches its options too.
 */
export function buildUpMenu(input: any, opts: any = {}): { payload: any; warnings: Warning[]; refs: any } {
  const scope = opts.scope === 'store' ? 'store' : 'master';
  const platforms: string[] = (Array.isArray(opts.platforms) ? opts.platforms : []).map((p: any) => str(p).toLowerCase()).filter(Boolean);
  const cats: any[] = input?.categories || [];
  const items: any[] = input?.items || [];
  const groups: any[] = input?.modifierGroups || [];
  const instrGroups: any[] = input?.instructionGroups || [];
  const publishIds: Set<string> | null = input?.publishIds ? new Set([...input.publishIds].map(String)) : null;
  const itemMenuId: Record<string, string | null> = input?.itemMenuId || {};
  const channel = input?.channel || 'delivery';
  const outIds = new Set([...(opts.outOfStockIds || [])].map(String));
  const outOptionIds = new Set([...(opts.outOfStockOptionIds || [])].map(String));
  const alcoholKnown = Array.isArray(opts.alcoholCategoryIds);
  const alcoholCats = new Set((opts.alcoholCategoryIds || []).map(String));
  const imageInfo: Record<string, any> = opts.imageInfo || {};
  const has = (p: string) => platforms.includes(p);
  const warnings: Warning[] = [];
  const warn = (w: Warning) => warnings.push(w);

  // The price the platforms charge: the app's one resolver (menu+channel, menu.all, menu.base,
  // channel default, base), as hubrise-map buildCatalog.
  // The collection price, only when the product has one of its own (a menu or channel price).
  const pickupPrice = (pricing: any, menuId: string | null): number | null => {
    const p = pricing || {};
    if (menuId && p.menus && p.menus[menuId] && p.menus[menuId].collection != null) return num(p.menus[menuId].collection);
    if (p.collection != null) return num(p.collection);
    return null;
  };
  const resolvePrice = (pricing: any, menuId: string | null, fallback?: unknown): number => {
    const p = pricing || {};
    if (menuId && p.menus && p.menus[menuId]) {
      const t = p.menus[menuId];
      if (t[channel] != null) return num(t[channel]);
      if (t.all != null) return num(t.all);
      if (t.base != null) return num(t.base);
    }
    if (p[channel] != null) return num(p[channel]);
    if (p.base != null) return num(p.base);
    if (p.price != null) return num(p.price);
    return num(fallback);
  };

  // What goes to the platforms: the HubRise rule (live, sold alone, not a size row, Visible on
  // Online and Delivery, sold as delivery, not a Combo with steps, in the chosen menus).
  const publishable = (it: any) =>
    it && !it.archived && it.sold_alone !== false && !it.parent_id &&
    (!it.visibility || (it.visibility.online !== false && it.visibility.onlineDelivery !== false)) &&
    !(Array.isArray(it.visibility?.notSoldAs) && it.visibility.notSoldAs.includes('delivery')) &&
    !comboWithSteps(it) &&
    (!publishIds || publishIds.has(String(it.id)));
  const itemPlatforms = (it: any): string[] => {
    const off = Array.isArray(it?.visibility?.notOnPlatforms) ? it.visibility.notOnPlatforms.map((p: any) => str(p).toLowerCase()) : [];
    return platforms.filter((p) => !off.includes(p));
  };
  const childrenOf = (id: string) => items.filter((c) => c && String(c.parent_id) === id && !c.archived);

  // Option to item link (link, else a sold alone item of the same name, else the option's own id):
  // the HubRise rule, so an order's option maps to the real product (kitchen routing) and a sold
  // out product takes its options with it.
  const itemIdByName = new Map<string, string>();
  for (const it of items) {
    if (!it || it.archived || it.parent_id || it.sold_alone === false) continue;
    const nm = displayName(it).trim().toLowerCase();
    if (nm && !itemIdByName.has(nm)) itemIdByName.set(nm, String(it.id));
  }
  const optionItemId = (o: any): string | null => {
    const link = o?.itemId || o?.item_id;
    if (link) return String(link);
    return itemIdByName.get(str(o?.name).trim().toLowerCase()) || null;
  };
  const optionHidden = new Set<string>(items
    .filter((it: any) => Array.isArray(it?.visibility?.notShownOn) && (it.visibility.notShownOn.includes('online') || it.visibility.notShownOn.includes('onlineDelivery')))
    .map((it: any) => String(it.id)));
  const optionShown = (o: any) => { const id = o && (o.itemId || o.item_id); return !(id && optionHidden.has(String(id))); };

  const isAlcohol = (it: any): boolean => {
    if (it?.alcohol === true || it?.is_alcohol === true) return true;
    const ids = [it?.cat, ...(Array.isArray(it?.cats) ? it.cats : []), it?.parentCat].filter(Boolean).map(String);
    return ids.some((c) => alcoholCats.has(c));
  };

  // ── categories: one parent level only ──
  const catById = new Map<string, any>(cats.filter((c) => c && !c.is_special).map((c) => [String(c.id), c]));
  const rootOf = (id: string): string => {
    const seen = new Set<string>();
    let cur = id;
    while (true) {
      const c = catById.get(cur);
      const parent = c?.parent_id != null ? String(c.parent_id) : null;
      if (!parent || !catById.has(parent) || seen.has(parent)) return cur;
      seen.add(cur);
      cur = parent;
    }
  };
  // A category's parent in UrbanPiper: its own parent when that is a top category, else the top of
  // its chain (deeper levels are lifted to the one level UrbanPiper supports).
  const upParentOf = (id: string): string | null => {
    const c = catById.get(id);
    const parent = c?.parent_id != null ? String(c.parent_id) : null;
    if (!parent || !catById.has(parent)) return null;
    const root = rootOf(id);
    return root === id ? null : root;
  };

  const published = items.filter(publishable).filter((it) => itemPlatforms(it).length > 0);
  for (const it of items.filter(publishable)) {
    if (itemPlatforms(it).length === 0) warn({ code: 'no_platform', itemId: String(it.id), name: displayName(it), message: `${displayName(it)} is turned off for every delivery app, so it is not sent.` });
  }

  const itemCatIds = (it: any): string[] => {
    const ids = [it.cat, ...(Array.isArray(it.cats) ? it.cats : [])].filter(Boolean).map(String).filter((id) => catById.has(id));
    return [...new Set(ids)];
  };
  const usedCats = new Set<string>();
  for (const it of published) for (const id of itemCatIds(it)) { usedCats.add(id); const p = upParentOf(id); if (p) usedCats.add(p); }
  const catOrder = new Map<string, number>();
  cats.forEach((c, i) => c && catOrder.set(String(c.id), Number.isFinite(Number(c.sort_order)) ? Number(c.sort_order) : (Number.isFinite(Number(c.position)) ? Number(c.position) : i)));
  const categoriesOut = cats
    .filter((c) => c && catById.has(String(c.id)) && usedCats.has(String(c.id)))
    .map((c) => {
      const id = String(c.id);
      const out: any = { ref_id: id, name: c.label || c.name || 'Category', sort_order: catOrder.get(id) ?? 0, active: true };
      if (c.description) out.description = String(c.description);
      const p = upParentOf(id);
      if (p) out.parent_ref_id = p;
      return out;
    });
  const parentsWithKids = new Set(categoriesOut.filter((c) => c.parent_ref_id).map((c) => c.parent_ref_id));
  if (parentsWithKids.size && (has('deliveroo') || has('justeat'))) {
    for (const p of parentsWithKids) {
      for (const pl of ['deliveroo', 'justeat'].filter(has)) {
        warn({ code: 'subcategory_not_supported', platform: pl, name: catById.get(p)?.label || catById.get(p)?.name, message: `${channelName(pl)} does not show sub categories. The categories inside ${catById.get(p)?.label || catById.get(p)?.name || 'this category'} will appear flat.` });
      }
    }
  }

  // ── option groups and options, nesting ──
  const groupsById = new Map<string, any>(groups.filter(Boolean).map((g: any) => [String(g.id), g]));
  const instrById = new Map<string, any>(instrGroups.filter(Boolean).map((g: any) => [String(g.id), g]));
  const topGroupIdsOf = (it: any): string[] => {
    const out: string[] = [];
    for (const a of (it.assigned_modifier_groups || [])) {
      const gid = a?.groupId ?? a?.id ?? a;
      if (gid != null && groupsById.has(String(gid)) && !out.includes(String(gid))) out.push(String(gid));
    }
    return out;
  };
  const allTop = new Set<string>();
  for (const it of published) for (const g of topGroupIdsOf(it)) allTop.add(g);
  const allSub = new Set<string>();
  for (const g of groupsById.values()) for (const o of (g.options || [])) if (o?.subGroupId && groupsById.has(String(o.subGroupId))) allSub.add(String(o.subGroupId));
  // A group nests its options' sub groups (nested_opt_grps, one level) only when it is never itself
  // inside another group, and the sub group is never a top group: the option's nesting is the same
  // for every item, so it must mean one level everywhere. Anything deeper is flattened (below).
  const canNest = (gid: string) => allTop.has(gid) && !allSub.has(gid);
  const nestable = (sub: string) => !allTop.has(sub);

  type GroupOut = { id: string; items: Set<string>; order: number };
  const groupUse = new Map<string, GroupOut>();         // modifier and instruction groups sent
  const nestedUnder = new Map<string, Set<string>>();   // option key "<gid>|<optionId>" -> nested group ids
  let groupSeq = 0;
  const useGroup = (gid: string, itemId: string | null) => {
    let u = groupUse.get(gid);
    if (!u) { u = { id: gid, items: new Set(), order: groupSeq++ }; groupUse.set(gid, u); }
    if (itemId) u.items.add(itemId);
  };

  for (const it of published) {
    const itemId = String(it.id);
    const direct: string[] = [];
    const seen = new Set<string>();
    // Flatten: a group and every group reachable under it, as siblings on the item (cycle guarded).
    const flatten = (gid: string) => {
      if (seen.has(gid)) return;
      const g = groupsById.get(gid);
      if (!g) return;
      seen.add(gid); direct.push(gid);
      for (const o of (g.options || [])) if (o?.subGroupId) flatten(String(o.subGroupId));
    };
    for (const gid of topGroupIdsOf(it)) {
      if (seen.has(gid)) continue;
      const g = groupsById.get(gid);
      seen.add(gid); direct.push(gid);
      for (const o of (g.options || [])) {
        const sub = o?.subGroupId ? String(o.subGroupId) : null;
        if (!sub || !groupsById.has(sub)) continue;
        if (canNest(gid) && nestable(sub) && sub !== gid) {
          const key = `${gid}|${o.id}`;
          const set = nestedUnder.get(key) || new Set<string>();
          set.add(sub);
          nestedUnder.set(key, set);
          useGroup(sub, null);
          // the nested group's own sub groups (two levels down and more) go flat onto the item
          seen.add(sub);
          for (const so of (groupsById.get(sub).options || [])) if (so?.subGroupId) flatten(String(so.subGroupId));
        } else {
          flatten(sub);
        }
      }
    }
    for (const gid of direct) useGroup(gid, itemId);
    for (const a of (it.assigned_instruction_groups || [])) {
      const gid = a?.groupId ?? a?.id ?? a;
      if (gid != null && instrById.has(String(gid))) useGroup(`instr:${gid}`, itemId);
    }
  }

  // Option entities. One ref = one option (one title, one price). The ref is the linked product's id
  // when there is one (an order maps back to the product, and its 86 reaches the option), else the
  // option's own id. A second use with another price or title goes up as '<group>~<ref>'.
  type OptOut = { ref: string; title: string; price: number; groups: string[]; nested: string[]; itemId: string | null; optionIds: Set<string>; order: number };
  const options = new Map<string, OptOut>();
  const optionRefsByItemId: Record<string, string[]> = {};
  const addRefFor = (itemId: string | null, ref: string) => {
    if (!itemId) return;
    const l = (optionRefsByItemId[itemId] ||= []);
    if (!l.includes(ref)) l.push(ref);
  };
  let optSeq = 0;
  const placeOption = (groupRef: string, baseRef: string, title: string, price: number, itemId: string | null, optionId: string | null, nested: string[]): string => {
    let ref = baseRef;
    const prev = options.get(ref);
    if (prev && (prev.title !== title || Math.abs(prev.price - price) > EPS)) {
      ref = `${groupRef}${OPTION_REF_SEPARATOR}${baseRef}`;
      warn({ code: 'option_split', groupId: groupRef, name: title, message: `${title} has a different price or name in two option groups, so it is sent as a separate option in the second group.` });
    }
    let o = options.get(ref);
    if (!o) { o = { ref, title, price, groups: [], nested: [], itemId, optionIds: new Set(), order: optSeq++ }; options.set(ref, o); }
    if (!o.groups.includes(groupRef)) o.groups.push(groupRef);
    for (const n of nested) if (!o.nested.includes(n)) o.nested.push(n);
    if (optionId) o.optionIds.add(optionId);
    addRefFor(itemId, ref);
    return ref;
  };

  const ogOut: any[] = [];
  const groupOptionRefs = new Map<string, string[]>();
  const sortedGroups = [...groupUse.values()].sort((a, b) => a.order - b.order);
  for (const u of sortedGroups) {
    if (u.id.startsWith('instr:')) {
      const g = instrById.get(u.id.slice(6));
      const refs = (g.options || []).map((txt: any, i: number) => placeOption(String(g.id), `${g.id}-${i}`, str(txt) || 'Choice', 0, null, null, []));
      groupOptionRefs.set(String(g.id), refs);
      continue;
    }
    const g = groupsById.get(u.id);
    const shown = (g.options || []).filter(optionShown);
    const refs: string[] = [];
    for (const o of shown) {
      const linked = optionItemId(o);
      const base = linked || String(o.id);
      const nested = [...(nestedUnder.get(`${g.id}|${o.id}`) || [])];
      refs.push(placeOption(String(g.id), base, str(o.name).trim() || 'Option', r2(num(o.price)), linked, String(o.id), nested));
    }
    groupOptionRefs.set(String(g.id), refs);
  }

  const groupTitle = (g: any) => str(g?.name).trim() || 'Options';
  const minMax = (gid: string, g: any, optionCount: number, isSingle: boolean, rawMin: unknown, rawMax: unknown) => {
    let min = Math.max(0, Math.floor(num(rawMin)));
    let max = rawMax == null || num(rawMax) <= 0 ? -1 : Math.floor(num(rawMax));
    if (isSingle && (max === -1 || max > 1)) max = 1;
    if (max !== -1 && max > optionCount) max = optionCount;
    if (min > optionCount) {
      warn({ code: 'min_over_options', groupId: gid, name: groupTitle(g), message: `${groupTitle(g)} asks for ${min} choices but only has ${optionCount}, so it asks for ${optionCount}.` });
      min = optionCount;
    }
    if (max !== -1 && min > max) min = max;
    // DoorDash takes no -1 (unlimited): send the number of options instead.
    if (max === -1 && has('doordash')) max = Math.max(1, optionCount);
    return { min, max };
  };

  for (const u of sortedGroups) {
    const isInstr = u.id.startsWith('instr:');
    const gid = isInstr ? u.id.slice(6) : u.id;
    const g = isInstr ? instrById.get(gid) : groupsById.get(gid);
    const refs = groupOptionRefs.get(gid) || [];
    if (!refs.length) {
      warn({ code: 'empty_group', groupId: gid, name: groupTitle(g), message: `${groupTitle(g)} has no options to show, so it is not sent.` });
      continue;
    }
    let instrMin = 0;
    if (isInstr) for (const it of published) for (const a of (it.assigned_instruction_groups || [])) {
      const id = a?.groupId ?? a?.id ?? a;
      if (String(id) === gid) instrMin = Math.max(instrMin, num(a?.min));
    }
    const mm = isInstr ? minMax(gid, g, refs.length, true, instrMin, 1)
      : minMax(gid, g, refs.length, g.selection_type === 'single', g.min, g.max);
    const titles = refs.map((r) => options.get(r)?.title.toLowerCase());
    if (new Set(titles).size !== titles.length) warn({ code: 'duplicate_option_title', groupId: gid, name: groupTitle(g), message: `${groupTitle(g)} has two options with the same name. The delivery apps refuse that: rename one.` });
    const out: any = {
      ref_id: gid, title: groupTitle(g),
      min_selectable: mm.min, max_selectable: mm.max,
      multi_options_enabled: false, active: true, sort_order: u.order,
      item_ref_ids: [...u.items],
    };
    if (opts.resetLinks ?? MASTER_RESET_LINKS_DEFAULT) { out.clear_items = true; out.clear_options = true; }
    ogOut.push(out);
  }
  // Generic rule 8: an option already in the parent group must not also be in its nested group.
  for (const [key, subs] of nestedUnder) {
    const [parentGid] = key.split('|');
    const parentRefs = new Set(groupOptionRefs.get(parentGid) || []);
    for (const s of subs) for (const r of (groupOptionRefs.get(s) || [])) {
      if (parentRefs.has(r)) warn({ code: 'nested_repeats_parent', groupId: s, name: options.get(r)?.title, message: `${options.get(r)?.title} is in both ${groupTitle(groupsById.get(parentGid))} and the choices inside it. The delivery apps refuse that: remove it from one.` });
    }
  }

  // ── items (and size groups) ──
  const itemsOut: any[] = [];
  const noNutrition: string[] = [];
  const itemOrder = new Map<string, number>();
  items.forEach((it, i) => it && itemOrder.set(String(it.id), Number.isFinite(Number(it.sort_order)) ? Number(it.sort_order) : i));
  for (const it of published) {
    const id = String(it.id);
    const title = displayName(it).trim();
    const plats = itemPlatforms(it);
    const parentMenuId = itemMenuId[id] ?? null;
    const kids = it.type === 'variants' ? childrenOf(id) : [];
    const sizes = kids.length > 0;
    const price = sizes ? 0 : r2(resolvePrice(it.pricing, parentMenuId, it.price));

    if (title.length < TITLE_MIN || title.length > TITLE_MAX) warn({ code: 'title_length', itemId: id, name: title, message: `${title || 'An item'} has a name of ${title.length} characters. The delivery apps take ${TITLE_MIN} to ${TITLE_MAX}.` });
    if (PLATFORM_NAME_IN_TEXT.test(title) || PLATFORM_NAME_IN_TEXT.test(str(it.description))) warn({ code: 'platform_name_in_text', itemId: id, name: title, message: `${title} names a delivery app in its name or description. The delivery apps refuse that.` });
    if (!sizes && price <= 0) warn({ code: 'zero_price', itemId: id, name: title, message: `${title} has a price of 0 and no sizes. The delivery apps need a price, or sizes with prices.` });
    if (sizes && kids.length < 2) warn({ code: 'one_size', itemId: id, name: title, message: `${title} has only one size. The delivery apps need at least two sizes in a size choice.` });

    // size group
    if (sizes) {
      const sizeGroupRef = `${VARIANT_GROUP_PREFIX}${id}`;
      const refs = kids.map((k) => placeOption(sizeGroupRef, String(k.id), displayName(k).trim() || 'Size',
        r2(resolvePrice(k.pricing, itemMenuId[String(k.id)] ?? parentMenuId, k.price)), String(k.id), null, []));
      const vg: any = {
        ref_id: sizeGroupRef, title: str(it.variantLabel || it.variant_label).trim() || VARIANT_GROUP_TITLE,
        min_selectable: 1, max_selectable: 1, multi_options_enabled: false, active: true, sort_order: 0,
        item_ref_ids: [id],
      };
      if (opts.resetLinks ?? MASTER_RESET_LINKS_DEFAULT) { vg.clear_items = true; vg.clear_options = true; }
      ogOut.unshift(vg);
      groupOptionRefs.set(sizeGroupRef, refs);
    }

    const out: any = {
      ref_id: id, title, price,
      available: true, sold_at_store: true,
      sort_order: itemOrder.get(id) ?? 0,
      current_stock: -1,
      category_ref_ids: itemCatIds(it),
      included_platforms: plats,
      platform_pricing: plats.map((p) => ({ platform: p, price })),
    };
    // A product with its own collection price: per mode prices (Uber Eats, DoorDash, Grubhub use them)
    const pick = sizes ? null : pickupPrice(it.pricing, parentMenuId);
    if (pick != null && Math.abs(r2(pick) - price) >= EPS) {
      out.fulfillment_mode_prices = [{ fulfillment_mode: 'delivery', price }, { fulfillment_mode: 'pickup', price: r2(pick) }];
    }
    if (scope === 'master' && (opts.resetLinks ?? MASTER_RESET_LINKS_DEFAULT)) out.clear_option_groups = true;
    if (it.description) out.description = String(it.description);
    if (typeof it.image === 'string' && /^https?:\/\//i.test(it.image)) out.img_url = it.image;
    if (!out.category_ref_ids.length) warn({ code: 'no_category', itemId: id, name: title, message: `${title} is in no category that is sent, so the delivery apps cannot show it.` });
    for (const c of out.category_ref_ids) if (parentsWithKids.has(c)) warn({ code: 'item_in_parent_category', itemId: id, name: title, message: `${title} sits in a category that also holds sub categories. Move it into one of the sub categories.` });

    // tags: alcohol and allergens, resent every time (docs: tags are replaced on every request)
    const tags: Record<string, string[]> = {};
    const alc = alcoholKnown || it.alcohol === true || it.is_alcohol === true ? isAlcohol(it) : null;
    for (const p of plats) {
      const t = ALCOHOL_TAGS[p];
      if (!t) continue;
      if (alc === null) {
        if (t.no) warn({ code: 'alcohol_unknown', itemId: id, name: title, platform: p, message: `${channelName(p)} needs to know if ${title} contains alcohol. Mark your alcohol categories in Challenge 21 settings.` });
        continue;
      }
      const tag = alc ? t.yes : t.no;
      if (tag) (tags[p] ||= []).push(tag);
    }
    const allergens = Array.isArray(it.allergens) ? [...new Set(it.allergens.map(eu14).filter(Boolean))] : [];
    if (allergens.length) {
      if (plats.includes('deliveroo')) (tags.deliveroo ||= []).push(...allergens.map((a) => `allergy-${a}`));
      if (plats.includes('ubereats')) (tags.ubereats ||= []).push(...allergens.map((a) => `allergen-${a}`));
    }
    if (Object.keys(tags).length) out.tags = tags;

    // nutrition and servings (Deliveroo needs both; Uber Eats and Just Eat optional)
    const kv: any[] = [];
    const kcal = Number(it.kcal);
    if (it.kcal != null && Number.isFinite(kcal) && kcal > 0) {
      const k = String(Math.round(kcal));
      kv.push({ group: 'Nutrition', key_value_data: [{ key: 'kcal_range_min', value: k }, { key: 'kcal_range_max', value: k }] });
    }
    const serves = Math.floor(num(it.serves));
    if (serves > 0) {
      out.serves = serves;
      kv.push({ group: 'Servings', key_value_data: [{ key: 'serve_range_min', value: String(serves) }, { key: 'serve_range_max', value: String(serves) }] });
    }
    if (kv.length) out.key_value_groups = kv;
    if (plats.includes('deliveroo') && (!(kcal > 0) || !(serves > 0))) noNutrition.push(title);

    // images measured by the caller
    const info = imageInfo[id];
    if (plats.includes('ubereats') && info) {
      const f = str(info.format).toLowerCase();
      const w = num(info.width), h = num(info.height), ratio = h > 0 ? w / h : 0;
      const ok = UBEREATS_IMAGE.format.includes(f) && num(info.bytes) <= UBEREATS_IMAGE.maxBytes &&
        w >= UBEREATS_IMAGE.minWidth && w <= UBEREATS_IMAGE.maxWidth && h >= UBEREATS_IMAGE.minHeight && h <= UBEREATS_IMAGE.maxHeight &&
        ratio >= UBEREATS_IMAGE.minRatio - 0.01 && ratio <= UBEREATS_IMAGE.maxRatio + 0.01;
      if (!ok) warn({ code: 'ubereats_image', itemId: id, name: title, platform: 'ubereats', message: `The picture of ${title} does not suit Uber Eats: a jpg, png or gif, at most 10 MB, at least 550 by 440 pixels, a little wider than tall (5:4 to 3:2).` });
    }
    itemsOut.push(out);
  }

  // The Deliveroo hero picture is set in UrbanPiper's own portal (Atlas), so it is not checked here.
  // Calories and servings: one line for the whole menu, naming a few items, not one line per item.
  if (noNutrition.length) {
    const few = noNutrition.slice(0, 3).join(', ');
    warn({ code: 'deliveroo_nutrition', platform: 'deliveroo', count: noNutrition.length, message: `Deliveroo needs calories and servings on every item. ${noNutrition.length === 1 ? `${few} has` : `${noNutrition.length} items have`} none${noNutrition.length > 1 ? `, for example ${few}` : ''}.` });
  }

  // options list
  const optionsSorted = [...options.values()].sort((a, b) => a.order - b.order);
  if (itemsOut.length > MENU_MAX_ITEMS) warn({ code: 'too_many_items', message: `The menu has ${itemsOut.length} items. UrbanPiper takes ${MENU_MAX_ITEMS} in one push.` });
  if (optionsSorted.length > MENU_MAX_OPTIONS) warn({ code: 'too_many_options', message: `The menu has ${optionsSorted.length} options. UrbanPiper takes ${MENU_MAX_OPTIONS} in one push.` });

  const optionAvailable = (o: OptOut) => !(o.itemId && outIds.has(o.itemId)) && ![...o.optionIds].some((x) => outOptionIds.has(x)) && !outOptionIds.has(o.ref);
  const refs = {
    itemRefs: itemsOut.map((i) => i.ref_id),
    optionRefs: optionsSorted.map((o) => o.ref),
    groupRefs: ogOut.map((g) => g.ref_id),
    optionRefsByItemId,
  };

  let payload: any;
  if (scope === 'master') {
    const flush = opts.flush ?? MASTER_FLUSH_DEFAULT;
    const reset = opts.resetLinks ?? MASTER_RESET_LINKS_DEFAULT;
    payload = {
      flush_categories: !!flush, categories: categoriesOut,
      flush_items: !!flush, items: itemsOut,
      flush_option_groups: !!flush, option_groups: ogOut,
      flush_options: !!flush,
      options: optionsSorted.map((o) => {
        const out: any = {
          ref_id: o.ref, title: o.title, price: o.price,
          available: true, sold_at_store: true, sort_order: o.order,
          opt_grp_ref_ids: o.groups, nested_opt_grps: o.nested,
        };
        if (reset) { out.clear_opt_grps = true; out.clear_nested_opt_grps = true; }
        return out;
      }),
    };
    if (opts.usSalesTax && Number(opts.usSalesTax.rate) > 0 && (opts.sendUsSalesTax ?? true) !== false) {
      payload.taxes = [{ code: 'ST_P', title: 'Sales Tax', active: true, structure: { value: num(opts.usSalesTax.rate) }, item_ref_ids: ['all'] }];
    }
  } else {
    const flush = opts.flush ?? STORE_FLUSH_DEFAULT;
    payload = {
      flush_items: !!flush,
      items: itemsOut.map((i) => ({
        ref_id: i.ref_id, price: i.price,
        available: !outIds.has(i.ref_id), sold_at_store: true,
        sort_order: i.sort_order, current_stock: -1,
        category_ref_ids: i.category_ref_ids,
        platform_pricing: i.platform_pricing,
        ...(i.fulfillment_mode_prices ? { fulfillment_mode_prices: i.fulfillment_mode_prices } : {}),
      })),
      flush_options: !!flush,
      options: optionsSorted.map((o) => ({
        ref_id: o.ref, price: o.price, available: optionAvailable(o), sold_at_store: true,
      })),
    };
    if (opts.withStructure ?? STORE_CALL_CARRIES_STRUCTURE) {
      payload = { categories: categoriesOut, ...payload, option_groups: ogOut };
    }
  }
  return { payload, warnings, refs };
}

// ── 2. Order -> order_queue row ──────────────────────────────────────────────

const PAID_OPTIONS = new Set(['prepaid', 'payment_gateway', 'paytm', 'wallet_credit', 'simpl', 'aggregator']);
const DUE_OPTIONS = new Set(['cash', 'card_on_delivery']);

/** Classify a charge by its title (docs: "Restaurant Packaging Charge", "Packaging Charge", "Delivery
 *  Charge", "Service Charge", "Driver Tip", "Surcharge", "Deposit Charge", "Other Charges"). The type
 *  is what src/lib/channelMoney.js reads (delivery, tip, anything else is service). */
export function upChargeType(title: unknown): string {
  const t = str(title).toLowerCase();
  if (/deliv/.test(t)) return 'delivery';
  if (/\btip\b|gratuity/.test(t)) return 'tip';
  if (/packag/.test(t)) return 'packaging';
  if (/service/.test(t)) return 'service';
  if (/surcharge/.test(t)) return 'surcharge';
  if (/deposit/.test(t)) return 'deposit';
  return 'other';
}
const chargeKind = (type: string) => (type === 'delivery' || type === 'tip' ? type : 'service');

const realId = (v: unknown): string | null => {
  const s = nonEmpty(v);
  return s && s !== UNKNOWN_MERCHANT_ID ? s : null;
};
/** Our item id inside an option ref: '<group>~<ref>' carries it after the ~. */
const optionRefItemId = (ref: string | null): string | null => {
  if (!ref) return null;
  const i = ref.lastIndexOf(OPTION_REF_SEPARATOR);
  return i >= 0 ? ref.slice(i + 1) || null : ref;
};

/** Per unit option quantity for an item line. The docs read a null quantity as "the item's
 *  quantity", so a quantity is the count for the whole line; item.total tells when it is not. */
function optionQtyMode(item: any): 'line' | 'unit' {
  const q = Math.max(1, Math.round(num(item?.quantity) || 1));
  const opts = [...(item?.options_to_add || [])];
  if (q === 1 || !opts.length || item?.total == null) return OPTION_QTY_DEFAULT_MODE as 'line';
  const base = num(item.price);
  const asLine = base * q + opts.reduce((s: number, o: any) => s + num(o.price) * (o.quantity == null ? q : num(o.quantity)), 0);
  const asUnit = q * (base + opts.reduce((s: number, o: any) => s + num(o.price) * (o.quantity == null ? 1 : num(o.quantity)), 0));
  const total = num(item.total);
  if (Math.abs(total - asLine) < EPS) return 'line';
  if (Math.abs(total - asUnit) < EPS) return 'unit';
  return OPTION_QTY_DEFAULT_MODE as 'line';
}

/**
 * The money check every channel order must pass (src/lib/channelMoney.js):
 *   lines incl options - discounts + delivery + service + tip (+ tax added on top, US) = total
 */
export function upMoneyCheck(row: any): { ok: boolean; lines: number; discounts: number; charges: number; addedTax: number; total: number; gap: number } {
  const lines = r2((row?.items || []).reduce((s: number, it: any) =>
    s + (Number(it.qty) || 1) * ((Number(it.price) || 0) + (it.mods || []).reduce((m: number, x: any) => m + (Number(x.price) || 0) * (Number(x.qty) || 1), 0)), 0));
  const c = row?.customer || {};
  const discounts = r2((c.discounts || []).reduce((s: number, d: any) => s + (Number(d.amount) || 0), 0));
  const charges = r2((c.charges || []).reduce((s: number, d: any) => s + (Number(d.amount) || 0), 0));
  const addedTax = r2(num(c.addedTax));
  const total = r2(num(row?.total));
  const gap = r2(total - (lines - discounts + charges + addedTax));
  return { ok: Math.abs(gap) < EPS, lines, discounts, charges, addedTax, total, gap };
}

/**
 * An UrbanPiper order_placed payload -> { row, link, voidRef }.
 *
 * row is the order_queue row in the exact shape hubrise-ingest builds (the QueueSync safe columns:
 * ref, location_id, type, customer, items, total, status, source, is_asap, collection_time,
 * created_at); everything else rides in customer. link is the urbanpiper_order_links row. voidRef
 * is the ref of the order this one replaces (an edited order), or null.
 *
 * ctx: { locationId, timeZone, phoneRegion, platformAccepts (code -> bool, overrides
 *   TABLET_ACCEPTED_PLATFORMS), autoAccept (code -> bool), defaultPrepMinutes, platformDiscountAs
 *   ('discount' | 'payment') }
 */
export function upOrderToQueueRow(payload: any, ctx: any = {}): { row: any; link: any; voidRef: string | null } {
  const order = payload?.order || {};
  const d = order.details || {};
  const c = payload?.customer || {};
  const store = order.store || {};
  const ext = (Array.isArray(d.ext_platforms) ? d.ext_platforms : [])[0] || {};
  const extras = ext.extras || {};
  const code = str(d.channel || ext.name).toLowerCase();
  const channel = channelName(code);
  const ref = upRef(d.id);
  const tz = ctx.timeZone || 'Europe/London';

  // service type: pickup / delivery / dine in; who delivers (partner rider, our own, the customer)
  const orderType = str(d.order_type).toLowerCase();
  const deliveryType = str(ext.delivery_type).toLowerCase() || (orderType === 'pickup' ? 'pickup' : (orderType === 'delivery' ? 'partner' : ''));
  const serviceType = orderType === 'dinein' ? 'eat_in' : (orderType === 'pickup' || deliveryType === 'pickup' ? 'collection' : 'delivery');
  const type = serviceType === 'eat_in' ? 'dine-in' : serviceType;

  // ── items ──
  // One line of an UrbanPiper item, `qty` of it, with each option `countOf(option, index)` times per
  // unit (0 leaves the option off).
  const buildLine = (it: any, qty: number, countOf: (o: any, idx: number) => number, lineQtyOf: (o: any, idx: number) => number | null) => {
    let itemId = realId(it.merchant_id);
    let name = str(it.title).trim() || 'Item';
    let price = num(it.price);
    const mods: any[] = [];
    (it.options_to_add || []).forEach((o: any, idx: number) => {
      const per = countOf(o, idx);
      const gref = realId(o?.group?.merchant_id);
      const oref = realId(o.merchant_id);
      // our size group: the size becomes the line (its id is the product the kitchen and tax read)
      if (gref && gref.startsWith(VARIANT_GROUP_PREFIX)) {
        if (oref) itemId = optionRefItemId(oref);
        name = `${name} (${str(o.title).trim() || 'Size'})`;
        price = r2(price + num(o.price) * (per || 1));
        return;
      }
      if (!(per > 0)) return;
      const lq = lineQtyOf(o, idx);
      mods.push({
        label: str(o.title).trim() || 'Option',
        removed: false,
        groupLabel: o?.group?.title || null,
        itemId: optionRefItemId(oref),
        qty: per,
        ...(lq != null ? { lineQty: lq } : {}),
        price: r2(num(o.price)),
      });
    });
    // options taken off the recipe: "No X", never priced (an allergen removal must read as removed)
    for (const o of (it.options_to_remove || [])) {
      mods.push({
        label: `No ${str(o.title).trim() || 'option'}`,
        removed: true,
        groupLabel: o?.group?.title || null,
        itemId: optionRefItemId(realId(o.merchant_id)),
        qty: 1,
        price: 0,
      });
    }
    return { itemId, name, qty, price: r2(price), mods, notes: str(it.instructions).trim(), dealLabel: null };
  };

  const items = (Array.isArray(order.items) ? order.items : []).flatMap((it: any) => {
    const qty = Math.max(1, Math.round(num(it.quantity) || 1));
    const mode = optionQtyMode(it);
    const opts = Array.isArray(it.options_to_add) ? it.options_to_add : [];
    // how many of each option the whole line carries
    const lineCount = (o: any) => (o.quantity == null ? qty : (mode === 'line' ? num(o.quantity) : num(o.quantity) * qty));
    const counts = opts.map((o: any) => Math.max(0, Math.round(lineCount(o))));
    const uneven = qty > 1 && opts.some((o: any, idx: number) => o.quantity != null && counts[idx] % qty !== 0);
    if (!uneven) {
      return [buildLine(it, qty, (o, idx) => (o.quantity == null ? 1 : counts[idx] / qty), (o) => (o.quantity != null ? num(o.quantity) : null))];
    }
    // 3 Flat White with 1 Oat milk: 1 Flat White with Oat milk and 2 without, never 0.3333 of an
    // option and never a penny out. Each unit takes its share of each option; equal units make a line.
    const groups: Array<{ n: number; per: number[] }> = [];
    for (let u = 0; u < qty; u++) {
      const per = counts.map((c: number) => Math.floor(c / qty) + (u < c % qty ? 1 : 0));
      const last = groups[groups.length - 1];
      if (last && last.per.join(',') === per.join(',')) last.n++;
      else groups.push({ n: 1, per });
    }
    return groups.map((g) => buildLine(it, g.n, (_o, idx) => g.per[idx], (o, idx) => (o.quantity != null ? g.per[idx] * g.n : null)));
  });

  // ── money ──
  const total = r2(num(d.order_total ?? d.payable_amount));
  const discount = r2(num(d.discount));
  const external = r2(Math.min(discount, Math.max(0, num(d.total_external_discount))));
  const merchantDiscount = r2(discount - external);

  const charges: any[] = [];
  const platformCharges: any[] = [];
  const partnerMoney = deliveryType === 'partner' && (ctx.partnerFeesArePlatformMoney ?? PARTNER_FEES_ARE_PLATFORM_MONEY);
  const pushCharge = (ch: any, level: string) => {
    const amount = r2(num(ch?.value));
    if (!amount) return;
    const t = upChargeType(ch?.title);
    const line = { name: str(ch?.title).trim() || 'Charge', ref: null, type: t, kind: chargeKind(t), amount, level };
    if (partnerMoney && PARTNER_FEE_TYPES.includes(t)) platformCharges.push(line);
    else charges.push(line);
  };
  for (const ch of (d.charges || [])) pushCharge(ch, 'order');
  for (const it of (order.items || [])) for (const ch of (it.charges || [])) pushCharge(ch, 'item');
  // total_charges is the authority: when the lines do not add up to it, the difference is one line
  const chargeSum = r2([...charges, ...platformCharges].reduce((s, x) => s + x.amount, 0));
  if (d.total_charges != null && Math.abs(num(d.total_charges) - chargeSum) >= EPS) {
    charges.push({ name: 'Other charges', ref: null, type: 'other', kind: 'service', amount: r2(num(d.total_charges) - chargeSum), level: 'order' });
  }
  const chargesTotal = r2([...charges, ...platformCharges].reduce((s, x) => s + x.amount, 0));
  const platformChargesTotal = r2(platformCharges.reduce((s, x) => s + x.amount, 0));

  // discounts: the platform's lines when they add up to the order's discount, else one line per
  // funder from the totals (Deliveroo, Just Eat and Uber Eats do not share the split)
  const platformAs = ctx.platformDiscountAs === 'payment' ? 'payment' : PLATFORM_DISCOUNT_DEFAULT;
  let discounts: any[] = [];
  const lines = (Array.isArray(ext.discounts) ? ext.discounts : []).filter((x: any) => num(x?.value) > 0);
  const lineSum = r2(lines.reduce((s: number, x: any) => s + num(x.value), 0));
  if (lines.length && Math.abs(lineSum - discount) < EPS) {
    discounts = lines.map((x: any) => ({
      name: str(x.title).trim() || 'Discount', ref: nonEmpty(x.code), amount: r2(num(x.value)),
      fundedBy: x.is_merchant_discount === false ? 'platform' : 'merchant',
    }));
  } else if (discount > 0) {
    if (merchantDiscount > 0) discounts.push({ name: d.coupon ? `Offer ${d.coupon}` : `${channel} offer`, ref: nonEmpty(d.coupon), amount: merchantDiscount, fundedBy: 'merchant' });
    if (external > 0) discounts.push({ name: `${channel} offer (paid by ${channel})`, ref: null, amount: external, fundedBy: 'platform' });
  }
  let headline = r2(total - platformChargesTotal);
  const platformPaid = r2(discounts.filter((x) => x.fundedBy === 'platform').reduce((s, x) => s + x.amount, 0));
  if (platformAs === 'payment' && platformPaid > 0) {
    discounts = discounts.filter((x) => x.fundedBy !== 'platform');
    headline = r2(headline + platformPaid);
  }

  // tax: UK prices include VAT and carry no tax lines (our own menu rates are used later). Added on
  // tax (US) is found by the arithmetic: the order total only adds up with it.
  const lineTotal = r2(items.reduce((s: number, it: any) => s + it.qty * (it.price + it.mods.reduce((m: number, x: any) => m + x.price * x.qty, 0)), 0));
  const totalTaxes = r2(num(d.total_taxes));
  const withoutTax = r2(lineTotal - discount + chargesTotal);
  const taxLines: any[] = [];
  const addTax = (t: any) => {
    const v = r2(num(t?.value));
    if (!v) return;
    const title = str(t?.title).trim() || 'Tax';
    const liability = t?.liability_on ?? null;
    const prev = taxLines.find((x) => x.name === title && x.rate === num(t?.rate) && x.liability === liability);
    if (prev) prev.amount = r2(prev.amount + v);
    else taxLines.push({ name: title, rate: num(t?.rate), amount: v, liability });
  };
  for (const it of (order.items || [])) for (const t of (it.taxes || [])) addTax(t);
  for (const t of (d.taxes || [])) addTax(t);
  // Who owes the tax (liability_on): 'aggregator' tax is collected and paid by the platform (a
  // marketplace facilitator), so it is the platform's money like its delivery fee, kept out of our
  // total (customer.platformTax). 'merchant' or not given: the venue's, booked as added tax.
  const aggregatorTax = r2(taxLines.filter((t) => str(t.liability).toLowerCase() === 'aggregator').reduce((s2, t) => s2 + t.amount, 0));
  let addedTax = 0;
  let platformTax = 0;
  if (totalTaxes > 0 && Math.abs(total - withoutTax) >= EPS && Math.abs(total - (withoutTax + totalTaxes)) < EPS) {
    platformTax = r2(Math.min(aggregatorTax, totalTaxes));
    addedTax = r2(totalTaxes - platformTax);
  }
  headline = r2(headline - platformTax);
  const platformMoney = r2(platformChargesTotal + platformTax);

  // ── payment ──
  const payments: any[] = [];
  let dueFromLines = 0;
  const unknownPayments: any[] = [];
  for (const p of (Array.isArray(order.payment) ? order.payment : [])) {
    const opt = str(p?.option).toLowerCase();
    const amount = r2(num(p?.amount));
    if (!amount) continue;
    if (DUE_OPTIONS.has(opt)) { dueFromLines = r2(dueFromLines + amount); continue; }
    // an option we do not know is never counted as paid (nothing is assumed paid)
    if (PAID_OPTIONS.has(opt)) payments.push({ name: `Paid online (${channel})`, ref: opt, amount });
    else unknownPayments.push({ option: opt || null, amount });
  }
  if (platformAs === 'payment' && platformPaid > 0) payments.push({ name: `Offer paid by ${channel}`, ref: 'platform_discount', amount: platformPaid });
  // the platform's own charges were paid to the platform: take them off the paid lines (last first)
  let over = r2(payments.reduce((s, p) => s + p.amount, 0) - headline);
  for (let i = payments.length - 1; i >= 0 && over > EPS && platformMoney > 0; i--) {
    const cut = r2(Math.min(over, payments[i].amount, platformMoney));
    payments[i].amount = r2(payments[i].amount - cut);
    over = r2(over - cut);
  }
  for (let i = payments.length - 1; i >= 0; i--) if (!(payments[i].amount > 0)) payments.splice(i, 1);
  const paidRaw = r2(payments.reduce((s, p) => s + p.amount, 0));
  const paidAmount = r2(Math.min(paidRaw, headline));
  const noLines = !payments.length && !dueFromLines && !unknownPayments.length;
  const paid = !(noLines && UNPAID_WHEN_NO_PAYMENT_LINES) && payments.length > 0 && paidAmount >= headline - EPS;
  const due = r2(Math.max(0, headline - paidAmount));

  // ── times ──
  const created = num(d.created) || null;
  const pickupMs = num(d.expected_pickup_time) || null;
  const deliveryMs = num(d.delivery_datetime) || null;
  const readyMs = pickupMs || deliveryMs;

  // ── customer ──
  const a = c.address || {};
  const lat = a.latitude ?? null, lng = a.longitude ?? null;
  const gps = lat != null && lng != null && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng)) ? { lat: Number(lat), lng: Number(lng) } : null;
  const state = str(d.order_state || d.state) || 'Placed';
  const accepts: Record<string, boolean> = ctx.platformAccepts || {};
  const platformAccepted = code in accepts ? !!accepts[code] : TABLET_ACCEPTED_PLATFORMS.includes(code);
  const collectionCode = nonEmpty(extras.deliveroo_order_ref) || nonEmpty(ext.id) || nonEmpty(extras.talabat_shortcode) || str(d.id);
  const prep = d.prep_time || null;
  // THE one rule for an order for later (docs: Future/Scheduled Order leaves it to the POS): the
  // platform says it is not asap, or it is wanted more than prep time plus SCHEDULED_MARGIN_MINUTES
  // after it was placed. customer.scheduledFor and is_asap both come from it.
  const prepMins = num(prep?.estimated) > 0 ? num(prep.estimated) : clampPrepMinutes(ctx.defaultPrepMinutes);
  // deliver_asap true always wins: expected_pickup_time can be null on a delivery order, and the
  // delivery time alone would make an asap order look scheduled
  const scheduledFor = extras.deliver_asap !== true && readyMs && created
    && (extras.deliver_asap === false || readyMs - created > (prepMins + SCHEDULED_MARGIN_MINUTES) * 60_000) ? isoOf(readyMs) : null;
  const isAsap = !scheduledFor;
  // the time a ServOS accept is needed by (only an order the platform did not accept already)
  const autoAccepted = !platformAccepted && !!(ctx.autoAccept && ctx.autoAccept[code]);
  const acceptBy = !platformAccepted && !autoAccepted && created
    ? isoOf(created + (UP_ACCEPT_LIMIT_MINUTES[code] ?? UP_ACCEPT_LIMIT_MINUTES.default) * 60_000)
    : null;

  const customer: any = {
    provider: UP_PROVIDER,
    name: str(c.name).trim() || upPlaceholderName(channel),
    phone: toE164(c.phone, ctx.phoneRegion || ''),
    phoneRaw: str(c.phone),
    phoneAccessCode: nonEmpty(extras.contact_access_code),
    email: str(c.email).trim(),
    address: serviceType === 'delivery'
      ? {
          line1: str(a.line_1),
          line2: [a.line_2, a.landmark].map(str).filter(Boolean).join(', '),
          area: str(a.sub_locality),
          city: str(a.city),
          postcode: str(a.pin),
          country: '',
          ...(gps ? { gps } : {}),
        }
      : null,
    notes: str(d.instructions).trim(),
    deliveryNotes: '',
    marketingPrefs: { sms: null, email: null },
    channel,
    channelCode: code || null,
    collectionCode,
    platformOrderId: nonEmpty(ext.id),
    serviceType,
    // 'platform' (the platform's rider), 'self' (the venue delivers), 'pickup' (the customer collects)
    deliveryType: deliveryType === 'partner' ? 'platform' : (deliveryType || null),
    accessCode: nonEmpty(extras.contact_access_code),
    cutlery: typeof extras.send_cutlery === 'boolean' ? extras.send_cutlery : null,
    paid,
    ...(payments.length ? { payments } : {}),
    paidAmount,
    due,
    ...(charges.length ? { charges } : {}),
    ...(platformCharges.length ? { platformCharges } : {}),
    ...(discounts.length ? { discounts } : {}),
    ...(taxLines.length ? { taxes: taxLines } : {}),
    ...(addedTax ? { addedTax } : {}),
    ...(unknownPayments.length ? { unknownPayments } : {}),
    merchantDiscount,
    platformDiscount: external,
    merchantPayable: r2(total - platformChargesTotal - platformTax + external),
    ...(platformTax ? { platformTax } : {}),
    source_label: channel,
    platformAccepted,
    ...(autoAccepted ? { autoAccepted: true } : {}),
    upState: state,
    urbanpiper_order_id: d.id ?? null,
    urbanpiper_store_id: store.id ?? null,
    storeRef: nonEmpty(store.merchant_ref_id),
    expectedTime: isoOf(readyMs),
    ...(serviceType === 'delivery' && deliveryMs ? { deliveryTime: isoOf(deliveryMs) } : {}),
    ...(nonEmpty(d.coupon) ? { coupon: str(d.coupon) } : {}),
    ...(nonEmpty(extras.order_otp) ? { orderOtp: str(extras.order_otp) } : {}),
    ...(nonEmpty(extras.tab_pickup_code) ? { pickupCode: str(extras.tab_pickup_code) } : {}),
    ...(prep ? { prepTime: { estimated: prep.estimated ?? null, min: prep.min ?? null, max: prep.max ?? null, adjustable: !!prep.adjustable, acceptable: Array.isArray(prep.prep_time_acceptable_values) ? prep.prep_time_acceptable_values : null } } : {}),
    ...(d.modified_from ? { modifiedFrom: upRef(d.modified_from), replaces: upRef(d.modified_from) } : {}),
    ...(scheduledFor ? { scheduledFor } : {}),
    ...(acceptBy ? { acceptBy } : {}),
  };

  const status = upStateToQueue(state) || 'received';
  const row: any = {
    ref,
    location_id: ctx.locationId,
    type,
    customer,
    items,
    total: headline,
    status: status === 'received' && (platformAccepted || autoAccepted) ? 'prep' : status,
    source: UP_SOURCE,
    is_asap: isAsap,
    collection_time: isAsap ? null : upTimeLabel(readyMs, tz, created),
    created_at: isoOf(created) || new Date().toISOString(),
  };
  const check = upMoneyCheck(row);
  if (!check.ok) customer.moneyCheck = { ok: false, gap: check.gap };

  const link = {
    ref,
    location_id: ctx.locationId,
    up_order_id: d.id ?? null,
    up_store_id: store.id ?? null,
    store_ref: nonEmpty(store.merchant_ref_id),
    biz_id: d.biz_id ?? null,
    channel: code || null,
    channel_name: channel,
    service_type: serviceType,
    delivery_type: deliveryType || null,
    platform_order_id: nonEmpty(ext.id),
    up_state: state,
    platform_accepted: platformAccepted,
    prep_adjustable: !!prep?.adjustable,
    modified_from: d.modified_from ? upRef(d.modified_from) : null,
  };
  return { row, link, voidRef: d.modified_from ? upRef(d.modified_from) : null };
}

// ── 3. Status ────────────────────────────────────────────────────────────────

/** UrbanPiper order state -> our queue status. null for a state that changes nothing here
 *  (customer_cancelled is a Zomato request for a decision, not a cancel). */
export function upStateToQueue(state: unknown, fromAggregator?: boolean): string | null {
  void fromAggregator; // a cancel is a cancel whoever made it; the parser reports who
  switch (str(state)) {
    case 'Placed': return 'received';
    case 'Acknowledged':
    case 'Confirmed': return 'prep';
    case 'Food Ready': return 'ready';
    case 'Dispatched':
    case 'Completed': return 'collected';
    case 'Cancelled': return 'cancelled';
    default: return null;
  }
}

const QUEUE_RANK: Record<string, number> = { received: 0, prep: 1, ready: 2, collected: 3, cancelled: 9 };
/** The queue status after an inbound update: forward only, cancelled is final. */
export function nextQueueStatus(current: unknown, incoming: unknown): string {
  const cur = str(current) || 'received';
  const inc = str(incoming);
  if (!inc || !(inc in QUEUE_RANK)) return cur;
  if (cur === 'cancelled' || cur === 'collected' && inc !== 'cancelled') return cur;
  if (inc === 'cancelled') return 'cancelled';
  return (QUEUE_RANK[inc] ?? 0) > (QUEUE_RANK[cur] ?? 0) ? inc : cur;
}

const rankOf = (s: unknown) => (str(s) in STATUS_RANK ? STATUS_RANK[str(s)] : 0);

/** Statuses the order's platform will not act on (it still goes to UrbanPiper). */
export function platformIgnoredStatuses(channelCode: unknown, deliveryType: unknown): string[] {
  const code = str(channelCode).toLowerCase();
  if (PLATFORM_IGNORES[code]) return PLATFORM_IGNORES[code];
  if (code === 'ubereats') {
    const allowed = new Set([...UBEREATS_ONLY, ...(str(deliveryType) === 'self' ? UBEREATS_SELF_DELIVERY_EXTRA : [])]);
    return Object.keys(STATUS_RANK).filter((s) => s !== 'Placed' && !allowed.has(s));
  }
  return [];
}

/**
 * What to send UrbanPiper for one of our actions on an order.
 *   action  'accept' | 'prep' | 'ready' | 'collected' | 'delivered' | 'reject' | 'cancel'
 *   link    the urbanpiper_order_links row: { pushed_status, up_state, channel, delivery_type,
 *           platform_accepted, prep_adjustable }
 *   order   the queue row (customer.prepTime is read) or null
 *   opts    { prepMinutes, reasonCode, message }
 * Returns { steps: [{ new_status, message?, reason_code?, extra? }], prepTimeChange, blocked,
 *   platformIgnores }. Forward only: a status the order is already at or past is never sent again.
 *   Acknowledged goes first when Food Ready is asked before it. blocked is a plain sentence for the
 *   screen when the action cannot go to UrbanPiper.
 */
export function upStatusForAction(action: string, link: any, order?: any, opts: any = {}) {
  const code = str(link?.channel).toLowerCase();
  const name = channelName(code);
  const deliveryType = str(link?.delivery_type || order?.customer?.deliveryType).toLowerCase();
  const current = [link?.pushed_status, link?.up_state].map(str).filter(Boolean)
    .reduce((best, s) => (rankOf(s) > rankOf(best) ? s : best), 'Placed');
  const ignores = platformIgnoredStatuses(code, deliveryType);
  const result: any = { steps: [], prepTimeChange: null, blocked: null, platformIgnores: [] as string[] };
  // Already finished at UrbanPiper: nothing to send, and NOT a refusal (the POS goes on, e.g. a void).
  // blocked is kept for real refusals only.
  if (current === 'Cancelled' || current === 'Completed') {
    result.already = current;
    result.note = current === 'Cancelled' ? 'This order is already cancelled.' : 'This order is already complete.';
    return result;
  }
  const prepAdjustable = !!(link?.prep_adjustable ?? order?.customer?.prepTime?.adjustable);
  const ack = () => {
    const step: any = { new_status: 'Acknowledged' };
    const mins = Math.round(num(opts.prepMinutes));
    if (mins > 0 && prepAdjustable) {
      if (PREP_TIME_ENDPOINT_PLATFORMS.includes(code)) {
        // these platforms take a change to the pickup time after accept, never a total at accept
        const est = num(order?.customer?.prepTime?.estimated);
        const delta = est > 0 ? mins - Math.round(est) : 0;
        const acceptable = order?.customer?.prepTime?.acceptable;
        if (delta !== 0) result.prepTimeChange = Array.isArray(acceptable) && acceptable.length
          ? acceptable.reduce((b: number, v: number) => (Math.abs(v - delta) < Math.abs(b - delta) ? v : b), acceptable[0])
          : delta;
      } else {
        step.extra = { prep_time_mins: mins };
      }
    }
    return step;
  };
  const want: any[] = [];
  switch (action) {
    case 'accept':
    case 'accepted':
      want.push(ack());
      break;
    case 'prep':
    case 'in_preparation':
      break; // no such state at UrbanPiper
    case 'ready':
      if (rankOf(current) < STATUS_RANK.Acknowledged) want.push(ack());
      want.push({ new_status: 'Food Ready' });
      break;
    case 'collected':
    case 'completed':
      if (deliveryType === 'self') want.push({ new_status: 'Dispatched' });
      else want.push({ new_status: 'Completed' });
      break;
    case 'delivered':
      // our own rider handed it over: Dispatched (if not sent yet) then Completed
      if (deliveryType === 'self') want.push({ new_status: 'Dispatched' });
      want.push({ new_status: 'Completed' });
      break;
    case 'reject':
    case 'rejected':
    case 'cancel':
    case 'cancelled': {
      if ((PLATFORM_IGNORES[code] || []).includes('Cancelled')) {
        result.blocked = `${name} does not take cancellations from the POS. Cancel the order on the ${name} tablet.`;
        return result;
      }
      if (POS_CANCEL_ONLY_BEFORE_ACK && rankOf(current) >= STATUS_RANK.Acknowledged) {
        result.blocked = `This order is already accepted. Cancel it with ${name}.`;
        return result;
      }
      const rc = str(opts.reasonCode);
      const step: any = { new_status: 'Cancelled', reason_code: CANCEL_REASON_CODES.includes(rc) ? rc : 'unspecified' };
      if (opts.message) step.message = String(opts.message).slice(0, 250);
      want.push(step);
      break;
    }
    default:
      result.blocked = null;
      return result;
  }
  // forward only
  let at = rankOf(current);
  for (const s of want) {
    const r = rankOf(s.new_status);
    if (r > at) { result.steps.push(s); at = r; }
  }
  result.platformIgnores = result.steps.map((s: any) => s.new_status).filter((s: string) => ignores.includes(s));
  return result;
}

// ── 4. Stock, store, store toggle, webhooks ──────────────────────────────────

const chunk = <T,>(list: T[], size: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

/**
 * Item and option enable / disable payloads for POST /hub/api/v1/items/, at most 400 refs each,
 * items and options in separate requests.
 * changes: { locationRefId, enable: { items, options }, disable: { items, options }, turnOnAt }
 */
export function stockTogglePayloads(changes: any): any[] {
  const loc = str(changes?.locationRefId);
  const out: any[] = [];
  const uniq = (l: any) => [...new Set((l || []).map(String).filter(Boolean))] as string[];
  for (const action of ['disable', 'enable']) {
    const set = changes?.[action] || {};
    for (const part of chunk(uniq(set.items), STOCK_TOGGLE_CHUNK)) {
      const p: any = { location_ref_id: loc, item_ref_ids: part, action };
      if (action === 'disable' && changes?.turnOnAt) p.turn_on_at = Math.round(num(changes.turnOnAt));
      out.push(p);
    }
    for (const part of chunk(uniq(set.options), STOCK_TOGGLE_CHUNK)) {
      const p: any = { location_ref_id: loc, option_ref_ids: part, action };
      if (action === 'disable' && changes?.turnOnAt) p.turn_on_at = Math.round(num(changes.turnOnAt));
      out.push(p);
    }
  }
  return out;
}

/** Full resync: enable every item and option, then disable the sold out set (PLAN.md stage 2). */
export function stockResyncPayloads(locationRefId: unknown, out: { items?: string[]; options?: string[] }): any[] {
  const loc = str(locationRefId);
  return [
    { location_ref_id: loc, item_ref_ids: [], action: 'enable_all' },
    { location_ref_id: loc, option_ref_ids: [], action: 'enable_all' },
    ...stockTogglePayloads({ locationRefId: loc, disable: { items: out?.items || [], options: out?.options || [] } }),
  ];
}

/**
 * What changed between the sold out set UrbanPiper holds and ours, as item and option refs.
 * A sold out product also takes the options that sell it (refs.optionRefsByItemId from buildUpMenu).
 */
export function stockDelta(prevOutIds: Iterable<string>, nextOutIds: Iterable<string>, refs: any = {}) {
  const prev = new Set([...(prevOutIds || [])].map(String));
  const next = new Set([...(nextOutIds || [])].map(String));
  const itemSet = refs.itemRefs ? new Set(refs.itemRefs.map(String)) : null;
  const byItem: Record<string, string[]> = refs.optionRefsByItemId || {};
  const optionSet = refs.optionRefs ? new Set(refs.optionRefs.map(String)) : null;
  const split = (ids: string[]) => {
    const items: string[] = []; const options: string[] = [];
    for (const id of ids) {
      if (!itemSet || itemSet.has(id)) items.push(id);
      for (const r of (byItem[id] || [])) if (!options.includes(r)) options.push(r);
      if (optionSet && optionSet.has(id) && !options.includes(id) && !(byItem[id] || []).length) options.push(id);
    }
    return { items, options };
  };
  return {
    disable: split([...next].filter((id) => !prev.has(id))),
    enable: split([...prev].filter((id) => !next.has(id))),
  };
}

const DAY_NAMES: Record<string, string> = { sun: 'sunday', mon: 'monday', tue: 'tuesday', wed: 'wednesday', thu: 'thursday', fri: 'friday', sat: 'saturday' };
const DAY_ORDER = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const hms = (hhmm: unknown) => {
  const m = str(hhmm).match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return null;
  return `${m[1].padStart(2, '0')}:${m[2]}:${m[3] || '00'}`;
};

/** Our opening_hours.weekly -> UrbanPiper timings (HH:MM:SS slots per day). A window past midnight is
 *  split into the evening slot and the next morning's. */
export function upTimings(hours: any): any[] {
  const weekly = hours?.weekly || {};
  const slots: Record<string, any[]> = {};
  DAY_ORDER.forEach((d) => { slots[d] = []; });
  DAY_ORDER.forEach((d, i) => {
    for (const w of (weekly[d] || [])) {
      const a = hms(w?.open), b = hms(w?.close);
      if (!a || !b) continue;
      if (b > a) slots[d].push({ start_time: a, end_time: b });
      else {
        slots[d].push({ start_time: a, end_time: '23:59:59' });
        if (b !== '00:00:00') slots[DAY_ORDER[(i + 1) % 7]].push({ start_time: '00:00:00', end_time: b });
      }
    }
  });
  return DAY_ORDER.filter((d) => slots[d].length).map((d) => ({ day: DAY_NAMES[d], slots: slots[d].sort((x, y) => (x.start_time < y.start_time ? -1 : 1)) }));
}

/**
 * One store for POST /external/api/v1/stores/ (send as { stores: [ ... ] }).
 * location: the Ops location { id, name, city, address, latitude, longitude, phone, email, opening_hours }
 * settings: { platforms, platformData [{ name, url, platform_store_id }], minPickupMinutes,
 *   minDeliveryMinutes, minOrderValue, orderingEnabled, active }
 * Returns { store, warnings }.
 */
export function storePayload(location: any, settings: any = {}): { store: any; warnings: Warning[] } {
  const warnings: Warning[] = [];
  const addr = location?.address;
  const addressText = typeof addr === 'string' ? addr
    : [addr?.line1, addr?.line2, addr?.postcode].map(str).filter(Boolean).join(', ');
  const city = str(location?.city || addr?.city).trim();
  const platforms = (settings.platforms || []).map((p: any) => str(p).toLowerCase()).filter(Boolean);
  const store: any = {
    ref_id: str(location?.id),
    name: str(location?.name).trim(),
    city,
    address: addressText,
    active: settings.active !== false,
    ordering_enabled: settings.orderingEnabled !== false,
    included_platforms: platforms,
    platform_data: (settings.platformData || []).filter((p: any) => p && p.name).map((p: any) => ({
      name: str(p.name).toLowerCase(), ...(p.url ? { url: str(p.url) } : {}), ...(p.platform_store_id != null ? { platform_store_id: str(p.platform_store_id) } : {}),
    })),
    timings: upTimings(location?.opening_hours),
  };
  const lat = location?.latitude ?? location?.lat, lng = location?.longitude ?? location?.lng;
  if (lat != null && lng != null && Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) { store.geo_latitude = Number(lat); store.geo_longitude = Number(lng); }
  if (location?.phone) store.contact_phone = str(location.phone);
  if (settings.minPickupMinutes != null) store.min_pickup_time = Math.max(0, Math.round(num(settings.minPickupMinutes) * 60));
  if (settings.minDeliveryMinutes != null) store.min_delivery_time = Math.max(0, Math.round(num(settings.minDeliveryMinutes) * 60));
  if (settings.minOrderValue != null) store.min_order_value = num(settings.minOrderValue);
  if (Array.isArray(settings.notificationEmails) && settings.notificationEmails.length) store.notification_emails = settings.notificationEmails.map(str);
  if (!store.ref_id) warnings.push({ code: 'store_ref', message: 'This site has no id to send.' });
  if (store.ref_id.length > REF_MAX) warnings.push({ code: 'store_ref', message: `The site id is longer than ${REF_MAX} characters.` });
  if (!store.name || !store.city) warnings.push({ code: 'store_details', message: 'UrbanPiper needs the site name and town or city.' });
  if (!platforms.length) warnings.push({ code: 'store_platforms', message: 'Pick at least one delivery app for this site.' });
  if (!store.timings.length && platforms.some((p: string) => p === 'justeat' || p === 'ubereats')) {
    warnings.push({ code: 'store_timings', message: 'Just Eat and Uber Eats need opening hours for this site.' });
  }
  return { store, warnings };
}

/**
 * Store Toggle payload (POST /hub/api/v1/location/). Pause ordering with action 'disable' and an
 * optional turnOnAt (epoch ms, 5 minutes to 30 days ahead: a time just under 5 minutes is moved up,
 * one past 30 days is refused). nowMs is passed in (no clock here).
 */
export function storeTogglePayload(input: { locationRefId: unknown; platforms: unknown[]; action: string; turnOnAt?: number | null; reasonCode?: string | null; reason?: string | null; nowMs?: number }) {
  const action = str(input.action);
  if (!STORE_ACTIONS.includes(action)) throw new Error(`Unknown store action: ${action}`);
  const platforms = (input.platforms || []).map((p) => str(p).toLowerCase()).filter(Boolean);
  if (!platforms.length) throw new Error('Pick at least one delivery app.');
  const p: any = { location_ref_id: str(input.locationRefId), platforms, action };
  if (action === 'disable') {
    if (input.turnOnAt != null) {
      const now = Number(input.nowMs);
      if (!Number.isFinite(now)) throw new Error('nowMs is needed with turnOnAt');
      let at = Math.round(Number(input.turnOnAt));
      if (!Number.isFinite(at)) throw new Error('The time to turn back on is not a time.');
      if (at - now > STORE_PAUSE_MAX_MS) throw new Error('Ordering can be paused for 30 days at most.');
      if (at - now < STORE_PAUSE_MIN_MS + STORE_PAUSE_MARGIN_MS) at = now + STORE_PAUSE_MIN_MS + STORE_PAUSE_MARGIN_MS;
      p.turn_on_at = at;
    }
    const rc = str(input.reasonCode);
    if (rc) p.reason_code = STORE_REASON_CODES.includes(rc) ? rc : 'other';
    if (input.reason) p.reason = String(input.reason).slice(0, 250);
  }
  return p;
}

/**
 * Webhook registration bodies (POST /external/api/v1/webhooks/), one per event type, all to one URL.
 * UrbanPiper webhooks are not signed: our secret rides in a custom header we check.
 * 'content-type' and 'x-upr-event-type' are reserved and are never sent as custom headers.
 */
export function webhookPayloads(input: { url: string; headerName: string; secret: string; events?: string[]; retryUnits?: string }): any[] {
  const h = str(input.headerName).trim().toLowerCase();
  if (!h || h === 'content-type' || h === 'x-upr-event-type') throw new Error('Pick a header name of our own for the webhook secret.');
  if (!str(input.secret)) throw new Error('A webhook secret is needed.');
  if (!/^https:\/\//i.test(str(input.url))) throw new Error('The webhook address must start with https://');
  const events = input.events && input.events.length ? input.events : [...UP_WEBHOOK_EVENTS];
  return events.map((event_type) => ({
    active: true,
    event_type,
    retrial_interval_units: input.retryUnits === 'seconds' ? 'seconds' : WEBHOOK_RETRY_UNITS,
    url: input.url,
    headers: { [h]: input.secret },
  }));
}

/** Webhook Order Retry body (event 18 only, epoch ms, at most 24 hours, within the last 30 days). */
export function webhookRetryPayload(startMs: number, endMs: number, nowMs: number) {
  const day = 24 * 60 * 60_000;
  let end = Math.min(Math.round(endMs), Math.round(nowMs));
  let start = Math.round(startMs);
  if (end - start > day) start = end - day;
  if (start < nowMs - 30 * day) start = Math.round(nowMs - 30 * day) + 60_000;
  if (start >= end) end = start + 1;
  return { event_type: 18, start_time: start, end_time: end };
}

// ── 5. Callback parsers ──────────────────────────────────────────────────────

/** The event name of a webhook from its X-UPR-Event-Type header (a code or a name). */
export function upEventType(headerValue: unknown): string | null {
  const v = str(headerValue).trim();
  if (!v) return null;
  if (UP_EVENT_CODES[v]) return UP_EVENT_CODES[v];
  const lower = v.toLowerCase();
  return Object.values(UP_EVENT_CODES).includes(lower) ? lower : null;
}

/** order_placed: what the webhook needs before the full mapping (dedupe key, venue, state). */
export function parseOrderPlaced(body: any) {
  const d = body?.order?.details || {};
  const store = body?.order?.store || {};
  return {
    event: 'order_placed',
    upOrderId: d.id ?? null,
    ref: d.id != null ? upRef(d.id) : null,
    storeRef: nonEmpty(store.merchant_ref_id),
    upStoreId: store.id ?? null,
    bizId: d.biz_id ?? null,
    channel: str(d.channel).toLowerCase() || null,
    state: str(d.order_state || d.state) || 'Placed',
    modifiedFrom: d.modified_from ? upRef(d.modified_from) : null,
    modifiedTo: d.modified_to ? upRef(d.modified_to) : null,
  };
}

/** order_status_update (60008). platformCancel: the platform cancelled (fire the cancel alert);
 *  customerCancelRequest: Zomato's customer_cancelled (a request, not a cancel); modifiedTo: the
 *  order was cancelled because it was edited, the new one arrives as its own order_placed. */
export function parseOrderStatusUpdate(body: any) {
  const newState = str(body?.new_state);
  const info = body?.additional_info || {};
  const fromAggregator = body?.from_aggregator === true;
  return {
    event: 'order_status_update',
    upOrderId: body?.order_id ?? null,
    ref: body?.order_id != null ? upRef(body.order_id) : null,
    newState,
    prevState: str(body?.prev_state) || null,
    fromAggregator,
    queueStatus: upStateToQueue(newState, fromAggregator),
    platformCancel: newState === 'Cancelled' && fromAggregator,
    customerCancelRequest: newState === 'customer_cancelled',
    reasonCode: body?.reason_code ?? null,
    message: str(body?.message) || null,
    isModified: info.is_modified === true,
    modifiedTo: info.modified_to ? upRef(info.modified_to) : null,
    channelName: info.external_channel?.name || null,
    channelOrderId: info.external_channel?.order_id != null ? str(info.external_channel.order_id) : null,
    storeRef: nonEmpty(body?.store_id),
    upStoreId: body?.store_upipr_id ?? null,
    at: num(body?.timestamp_unix) || null,
    isTest: body?.is_test_order === true,
  };
}

/** rider_status_update (60012). */
export function parseRiderStatusUpdate(body: any) {
  const di = body?.delivery_info || {};
  const p = di.delivery_person_details || {};
  const updates = (Array.isArray(di.status_updates) ? di.status_updates : []).map((u: any) => ({ status: str(u?.status), at: num(u?.created) || null, comments: u?.comments ?? null }));
  return {
    event: 'rider_status_update',
    upOrderId: body?.order_id ?? null,
    ref: body?.order_id != null ? upRef(body.order_id) : null,
    storeRef: nonEmpty(body?.store?.ref_id),
    upStoreId: body?.store?.id ?? null,
    state: str(di.current_state) || null,
    mode: di.mode || null,
    rider: (p.name || p.phone) ? { name: str(p.name) || null, phone: str(p.phone) || null, altPhone: str(p.alt_phone) || null } : null,
    updates,
    lastAt: updates.length ? Math.max(...updates.map((u: any) => u.at || 0)) || null : null,
    channelName: body?.additional_info?.external_channel?.name || null,
    channelOrderId: body?.additional_info?.external_channel?.order_id != null ? str(body.additional_info.external_channel.order_id) : null,
  };
}

const ENTITY_WORD: Record<string, string> = { categories: 'Category', items: 'Item', option_groups: 'Option group', options: 'Option', taxes: 'Tax', charges: 'Charge' };

/** inventory_update (60013): the result of a menu push, with every entity that failed, for the
 *  Back Office to show (a certification rule). storeRef is null for the master push. */
export function parseInventoryUpdate(body: any) {
  const errors: any[] = [];
  const counts: Record<string, any> = {};
  for (const key of Object.keys(ENTITY_WORD)) {
    const list = Array.isArray(body?.[key]) ? body[key] : [];
    for (const e of list) {
      const st = e?.upipr_status || {};
      if (st.error === true) {
        const label = e?.title || e?.name || e?.ref_id || e?.code || '';
        errors.push({ entity: key, refId: e?.ref_id ?? e?.code ?? null, name: label || null, message: `${ENTITY_WORD[key]}${label ? ` ${label}` : ''}: ${st.err_msg || 'not accepted'}`, detail: st.err_msg || null });
      }
    }
    if (body?.stats?.[key]) counts[key] = body.stats[key];
  }
  const errorCount = Object.values(counts).reduce((s: number, c: any) => s + num(c?.errors), 0);
  return {
    event: 'inventory_update',
    reference: body?.reference ?? null,
    storeRef: body?.store ? nonEmpty(body.store.ref_id) : null,
    upStoreId: body?.store?.id ?? null,
    master: !body?.store,
    stats: counts,
    errors,
    ok: errors.length === 0 && errorCount === 0,
  };
}

/** store_creation (60014). */
export function parseStoreCreation(body: any) {
  const stores = (Array.isArray(body?.stores) ? body.stores : []).map((s: any) => {
    const st = s?.upipr_status || {};
    return { refId: s?.ref_id ?? null, name: s?.name ?? null, upId: st.id ?? null, action: st.action ?? null, error: st.error === true, message: st.err_msg || null };
  });
  return {
    event: 'store_creation',
    reference: body?.reference ?? null,
    stats: body?.stats || null,
    stores,
    ok: stores.every((s: any) => !s.error),
  };
}

/** store_action (60015): one per platform. live = mapped for the first time (orders can come);
 *  disconnect = no longer mapped; editable false = only the platform's support can turn it back on. */
export function parseStoreAction(body: any) {
  const action = str(body?.action);
  return {
    event: 'store_action',
    action,
    storeRef: nonEmpty(body?.location_ref_id),
    upStoreId: body?.location_upipr_id ?? null,
    platform: str(body?.platform).toLowerCase() || null,
    platformName: channelName(body?.platform),
    source: body?.action_src ?? null,
    referenceId: body?.reference_id ?? null,
    ok: body?.status === true,
    at: num(body?.ts_utc) || null,
    reason: body?.reason ?? null,
    reasonCode: body?.reason_code ?? null,
    editable: body?.editable !== false,
    live: action === 'live' && body?.status === true,
    disconnected: action === 'disconnect' && body?.status === true,
    orderingOn: body?.status === true ? (action === 'enable' || action === 'live' ? true : (action === 'disable' || action === 'disconnect' ? false : null)) : null,
  };
}

/** item_state_toggle (12004): results sit in status[].items, the store in status[].location. */
export function parseItemStateToggle(body: any) {
  const results: any[] = [];
  let storeRef: string | null = null;
  for (const s of (Array.isArray(body?.status) ? body.status : [])) {
    const loc = nonEmpty(s?.location?.ref_id);
    if (loc && !storeRef) storeRef = loc;
    for (const it of (s?.items || [])) results.push({ refId: it?.ref_id != null ? str(it.ref_id) : null, upId: it?.id ?? null, ok: str(it?.status) === 'success', reason: nonEmpty(it?.reason), storeRef: loc });
  }
  return {
    event: 'item_state_toggle',
    action: body?.action ?? null,
    enabled: body?.action === 'stock-in' ? true : (body?.action === 'stock-out' ? false : null),
    platform: str(body?.platform).toLowerCase() || null,
    referenceId: body?.reference_id ?? null,
    at: num(body?.ts_utc) || null,
    storeRef,
    results,
    failed: results.filter((r) => !r.ok),
  };
}

/** option_state_toggle (12005): a different shape: options[] and location at the root, success a boolean. */
export function parseOptionStateToggle(body: any) {
  const storeRef = nonEmpty(body?.location?.ref_id);
  const results = (Array.isArray(body?.options) ? body.options : []).map((o: any) => ({
    refId: o?.ref_id != null ? str(o.ref_id) : null, upId: o?.id ?? null, ok: o?.success === true, reason: nonEmpty(o?.reason), storeRef,
  }));
  return {
    event: 'option_state_toggle',
    action: body?.action ?? null,
    enabled: body?.action === 'stock-in' ? true : (body?.action === 'stock-out' ? false : null),
    platform: str(body?.platform).toLowerCase() || null,
    referenceId: body?.reference_id ?? null,
    at: num(body?.ts_utc) || null,
    storeRef,
    results,
    failed: results.filter((r: any) => !r.ok),
  };
}

/** hub_menu_publish (12002): the docs give no payload. Read what is commonly there and keep the rest. */
export function parseHubMenuPublish(body: any) {
  const status = body?.status;
  return {
    event: 'hub_menu_publish',
    platform: str(body?.platform).toLowerCase() || null,
    storeRef: nonEmpty(body?.location_ref_id ?? body?.location?.ref_id ?? body?.store?.ref_id),
    referenceId: body?.reference_id ?? body?.reference ?? null,
    ok: status === true || status === 'success' ? true : (status === false || status === 'failed' || status === 'error' ? false : null),
    message: nonEmpty(body?.message ?? body?.reason ?? body?.err_msg),
    at: num(body?.ts_utc) || null,
    raw: body ?? null,
  };
}

/** Webhook Order Retry callback (60019). */
export function parseWebhookRetry(body: any) {
  return { event: 'webhook_order_retry', referenceId: body?.reference_id ?? null, retried: num(body?.num_webhooks_retried), failed: num(body?.num_webhooks_retry_failed) };
}

/** Parse any webhook by its event header. Unknown events come back as { event: null, raw }. */
export function parseUpWebhook(eventHeader: unknown, body: any) {
  const ev = upEventType(eventHeader);
  switch (ev) {
    case 'order_placed': return parseOrderPlaced(body);
    case 'order_status_update': return parseOrderStatusUpdate(body);
    case 'rider_status_update': return parseRiderStatusUpdate(body);
    case 'inventory_update': return parseInventoryUpdate(body);
    case 'store_creation': return parseStoreCreation(body);
    case 'store_action': return parseStoreAction(body);
    case 'item_state_toggle': return parseItemStateToggle(body);
    case 'option_state_toggle': return parseOptionStateToggle(body);
    case 'hub_menu_publish': return parseHubMenuPublish(body);
    case 'webhook_order_retry': return parseWebhookRetry(body);
    default: return { event: ev, raw: body ?? null };
  }
}

// supabase/functions/_shared/urbanpiper-sync.ts
//
// What the urbanpiper-* edge functions share beyond the order ingest (urbanpiper-ingest.ts):
//
//   requireUpAccess   who may call: the service role; a signed in Back Office user with access to the
//                     site (user_locations) or a super admin, exactly the HubRise fence; and, only
//                     where the call allows it (order status, stock), the anonymous session of a
//                     paired device BOUND TO THAT SITE (deviceAuthority.ts decideDeviceAccess, the
//                     device arm of pos_can_access). A device of another site is refused.
//   menu push         master ('-1') then the store, then publish. UrbanPiper takes 1 menu call per
//                     5 seconds per business and answers each by callback (inventory_update, up to
//                     10 minutes). The push is a small state machine on the connection: 'sending',
//                     'waiting' (on a reference), 'done' or 'failed'. The store call waits in
//                     urbanpiper_requests (status 'queued') until the master call's callback arrives;
//                     the webhook moves it on, the reconcile run moves it on if the webhook could not,
//                     and gives up with a plain sentence after 10 minutes.
//                     The master menu is ONE menu for the whole business: every connected site of the
//                     same biz_id is merged (the federated model: one ref per entity), so a site's push
//                     never unlinks another site's items. A site on the Multi site menu sends the
//                     central ids as refs (urbanpiper-ingest.ts loadRefMaps).
//   stock             86 changes, a full resync, and the difference the reconcile run sends.
//   events            the raw webhook row (deduped) and processing it.
//   webhooks          registration (one per event type, one URL, our secret header), per business.
//   status            what the Back Office card shows (never a key).

import {
  buildUpMenu, upEventType, parseUpWebhook, parseInventoryUpdate, stockTogglePayloads, stockResyncPayloads,
  stockDelta, webhookPayloads, webhookRetryPayload, channelName, storeTogglePayload, MASTER_LOCATION_REF, UP_WEBHOOK_EVENTS,
  OPTION_REF_SEPARATOR, VARIANT_GROUP_PREFIX,
} from './urbanpiper-map.ts';
import {
  nowIso, nowMs, upClientFor, upConfigured, storePlatforms, platformAcceptsFor, loadRefMaps, itemRef,
  connectionFor, connectionForStore, patchConnection, ingestUpOrder, applyUpStatus, applyUpRider, readAllRows,
  autoAcceptFor, venueFacts, type RefMaps, type EnvGet,
} from './urbanpiper-ingest.ts';
import { sendOrderAction } from './urbanpiper-status.ts';
import { catalogPayloadKey, catalogSyncStep, MAX_PUSHES_PER_RUN } from './hubriseAutoSync.js';
import { mergeStockFacts } from './menuStockFacts.js';
import { groupsShownOn } from './soldAs.js';
import { decideDeviceAccess, fenceStateFrom, isMissingSchema } from './deviceAuthority.ts';

const str = (v: unknown) => (v == null ? '' : String(v));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The custom header UrbanPiper sends our webhook secret in (registered with every webhook). */
export const UP_SECRET_HEADER = 'x-servos-webhook-secret';
/** UrbanPiper: 1 menu call per 5 seconds per business. */
export const MENU_GAP_MS = 5_000;
/** How long a menu step may wait for its callback before the push is called failed. */
export const MENU_WAIT_MS = 10 * 60_000;
/** A webhook event is retried by the reconcile run this many times at most. */
export const EVENT_MAX_ATTEMPTS = 8;
/** UrbanPiper delivers a webhook 4 times at most. An order that failed that often is lost unless we
 *  say so: it is marked failed_final, the sites are told (activity) and the watchdog pages. */
export const UP_WEBHOOK_TRIES = 4;
/** An automatic menu push that would send fewer than this share of the items last sent is held. */
export const AUTO_MENU_MIN_SHARE = 0.5;
export const MENU_EMPTY_SENTENCE = 'There are no items to send for this site, so the menu was not sent. Check the menus picked for the delivery apps.';
/** The reconcile run leaves an event this long to the webhook's own background work. */
export const EVENT_GRACE_MS = 30_000;
/** A gap this long between reconcile runs means we may have been down: ask for missed orders. */
export const REPLAY_AFTER_GAP_MS = 10 * 60_000;
/** Webhook Order Retry: 2 calls an hour per business. One every 31 minutes at most. */
export const REPLAY_MIN_GAP_MS = 31 * 60_000;

export const MENU_TIMEOUT_SENTENCE = 'UrbanPiper did not confirm the menu within 10 minutes. Press Send menu to try again.';
export const MENU_BUSY_SENTENCE = 'A menu is on its way to UrbanPiper already. Wait for it to finish.';

/** An error whose message is a plain sentence for the screen, with the HTTP status to answer. */
export class UpUserError extends Error {
  status: number;
  constructor(message: string, status = 400) { super(message); this.name = 'UpUserError'; this.status = status; }
}

// -- Who may call -------------------------------------------------------------

export type UpCaller = { ok: true; kind: 'service' | 'staff' | 'device'; userId: string | null } | { ok: false; status: number; error: string };

/**
 * The fence. Staff: the HubRise rule (user_locations for this site, or a super admin). device true:
 * an anonymous session is allowed only when it is a paired device bound to THIS site.
 */
export async function requireUpAccess(sb: any, req: Request, loc: string, serviceRole: string, opts: { device?: boolean } = {}): Promise<UpCaller> {
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return { ok: false, status: 401, error: 'Unauthorized' };
  if (serviceRole && token === serviceRole) return { ok: true, kind: 'service', userId: null };
  let user: any = null;
  try { ({ data: { user } } = await sb.auth.getUser(token)); } catch { user = null; }
  if (!user) return { ok: false, status: 401, error: 'Invalid token' };
  if (!user.is_anonymous) {
    const [{ data: ul }, { data: prof }] = await Promise.all([
      sb.from('user_locations').select('location_id').eq('user_id', user.id).eq('location_id', loc).maybeSingle(),
      sb.from('user_profiles').select('role').eq('id', user.id).maybeSingle(),
    ]);
    if (ul || prof?.role === 'super_admin') return { ok: true, kind: 'staff', userId: user.id };
    return { ok: false, status: 403, error: 'No access to this location' };
  }
  if (!opts.device) return { ok: false, status: 403, error: 'Sign in to the Back Office to do this.' };
  // A paired device: bound to this site, as the database's pos_can_access reads it.
  let fence: 'fenced' | 'legacy' | 'unknown' = 'unknown';
  try { fence = fenceStateFrom(await sb.from('fence_state').select('key').eq('key', 'file_a').limit(1)); } catch { fence = 'unknown'; }
  let devices: any[] = [];
  try {
    let res: any = await sb.from('devices').select(fence === 'legacy' ? 'id, device_uid, location_id, status' : 'id, device_uid, location_id, status, bound_via').eq('device_uid', user.id).limit(10);
    if (res?.error && fence !== 'legacy' && isMissingSchema(res.error)) {
      fence = 'legacy';
      res = await sb.from('devices').select('id, device_uid, location_id, status').eq('device_uid', user.id).limit(10);
    }
    devices = res?.error ? [] : (res?.data || []);
  } catch { devices = []; }
  let opsDevices: any[] = [];
  try {
    const res: any = await sb.from('ops_devices').select('device_uid, location_id, active').eq('device_uid', user.id).limit(10);
    opsDevices = res?.error ? [] : (res?.data || []);
  } catch { opsDevices = []; }
  const d = decideDeviceAccess({ uid: user.id, opsLocationId: loc, fence, devices, opsDevices });
  if (d.ok) return { ok: true, kind: 'device', userId: user.id };
  return { ok: false, status: 403, error: d.reason === 'other_venue' ? 'This device belongs to another site.' : 'This device is not paired to this site.' };
}

// -- Out of stock -------------------------------------------------------------

/** The site's out of stock set (its own ids): 86'd items plus daily counts at 0. Throws on a failed or
 *  cut short read (a half set must never be sent: it would bring sold out items back). */
export async function outOfStockVenueIds(sb: any, loc: string): Promise<Set<string>> {
  const [r86, rStock] = await Promise.all([
    sb.from('eighty_six').select('item_id').eq('location_id', loc).limit(5000),
    sb.from('stock_levels').select('item_id, remaining').eq('location_id', loc).lte('remaining', 0).limit(5000),
  ]);
  if (r86?.error) throw new Error(`eighty_six could not be read: ${r86.error.message || r86.error}`);
  if (rStock?.error) throw new Error(`stock_levels could not be read: ${rStock.error.message || rStock.error}`);
  if ((r86?.data || []).length >= 1000 || (rStock?.data || []).length >= 1000) throw new Error('out of stock list too long to send safely');
  const ids = new Set<string>();
  (r86?.data || []).forEach((r: any) => r.item_id && ids.add(String(r.item_id)));
  (rStock?.data || []).forEach((r: any) => r.item_id && ids.add(String(r.item_id)));
  return ids;
}

/** The out of stock set as the refs UrbanPiper knows. */
export async function outOfStockRefs(sb: any, loc: string, maps: RefMaps): Promise<string[]> {
  return [...await outOfStockVenueIds(sb, loc)].map((id) => itemRef(maps, id)).sort();
}

// -- Menu input ---------------------------------------------------------------

/** A menu input in the shape hubrise-catalog.ts builds for buildCatalog, with every id turned into
 *  its ref (the central id for a site on the Multi site menu). */
export function inputToRefs(input: any, maps: RefMaps) {
  if (!maps.msm) return input;
  const it = (v: any) => (v == null ? v : (maps.item.get(String(v)) || String(v)));
  const cat = (v: any) => (v == null ? v : (maps.category.get(String(v)) || String(v)));
  const grp = (v: any) => (v == null ? v : (maps.group.get(String(v)) || String(v)));
  const opt = (v: any) => (v == null ? v : (maps.option.get(String(v)) || String(v)));
  const assigned = (a: any) => {
    if (a == null) return a;
    if (typeof a !== 'object') return grp(a);
    const out = { ...a };
    if (out.groupId != null) out.groupId = grp(out.groupId);
    if (out.id != null) out.id = grp(out.id);
    return out;
  };
  return {
    ...input,
    categories: (input.categories || []).map((c: any) => ({ ...c, id: cat(c.id), parent_id: cat(c.parent_id) })),
    items: (input.items || []).map((x: any) => ({
      ...x, id: it(x.id), parent_id: it(x.parent_id), cat: cat(x.cat), parentCat: cat(x.parentCat),
      cats: Array.isArray(x.cats) ? x.cats.map(cat) : x.cats,
      assigned_modifier_groups: Array.isArray(x.assigned_modifier_groups) ? x.assigned_modifier_groups.map(assigned) : x.assigned_modifier_groups,
    })),
    modifierGroups: (input.modifierGroups || []).map((g: any) => ({
      ...g, id: grp(g.id),
      options: (g.options || []).map((o: any) => ({
        ...o, id: opt(o.id),
        ...(o.itemId != null ? { itemId: it(o.itemId) } : {}),
        ...(o.item_id != null ? { item_id: it(o.item_id) } : {}),
        ...(o.subGroupId != null ? { subGroupId: grp(o.subGroupId) } : {}),
      })),
    })),
    publishIds: input.publishIds ? new Set([...input.publishIds].map(it)) : null,
    itemMenuId: Object.fromEntries(Object.entries(input.itemMenuId || {}).map(([k, v]) => [it(k), v])),
  };
}

/**
 * One site's menu, read the way hubrise-catalog.ts reads it (every row page by page, the chosen
 * menus, the stock facts), for the screen key 'delivery_app' (lib/soldAs.js groupsShownOn: an option
 * whose product head office hides on Online or Delivery is left out; buildUpMenu applies the same
 * "Visible on" and "Sold as" rules to products as lib/channelMenu.js channelVisible(item,
 * 'delivery_app')). Ids are refs.
 */
export async function loadSiteMenuInput(sb: any, conn: any, maps: RefMaps) {
  const loc = String(conn.location_id);
  const menuIds = Array.isArray(conn.menu_ids) ? conn.menu_ids.map(String) : [];
  const [categories, items, groups, snap, links] = await Promise.all([
    readAllRows(() => sb.from('menu_categories').select('*').eq('location_id', loc).order('id'), 'categories'),
    readAllRows(() => sb.from('menu_items').select('*').eq('location_id', loc).order('id'), 'menu items'),
    readAllRows(() => sb.from('modifier_groups').select('*').eq('location_id', loc).order('id'), 'option groups'),
    sb.from('config_pushes').select('snapshot').eq('location_id', loc).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    menuIds.length
      ? readAllRows(() => sb.from('menu_category_links').select('menu_id, category_id').in('menu_id', menuIds).order('menu_id').order('category_id'), 'menu links')
      : Promise.resolve([]),
  ]);
  const instructionGroups = snap?.data?.snapshot?.instructionGroupDefs || [];
  let facts: any[] = [];
  try { facts = await readAllRows(() => sb.from('menu_item_stock_facts').select('*').eq('location_id', loc).order('menu_item_id'), 'stock facts'); }
  catch { facts = []; }
  const itemsWithFacts = mergeStockFacts(items, facts) as any[];
  const shownGroups = groupsShownOn(groups, itemsWithFacts, 'delivery_app') as any[];

  let cats = categories;
  let publishIds: Set<string> | null = null;
  const itemMenuId: Record<string, string | null> = {};
  if (menuIds.length) {
    const sel = new Set(menuIds);
    const catMenus: Record<string, Set<string>> = {};
    (links || []).forEach((l: any) => { (catMenus[String(l.category_id)] ??= new Set()).add(String(l.menu_id)); });
    categories.forEach((c: any) => { if (c.menu_id) (catMenus[String(c.id)] ??= new Set()).add(String(c.menu_id)); });
    const selCatMenu: Record<string, string> = {};
    for (const [catId, menus] of Object.entries(catMenus)) for (const m of menus) if (sel.has(m)) { selCatMenu[catId] = m; break; }
    cats = categories.filter((c: any) => selCatMenu[String(c.id)]);
    publishIds = new Set();
    items.forEach((x: any) => {
      if (x.parent_id) return;
      const candidates = [x.cat, ...(Array.isArray(x.cats) ? x.cats : [])].filter(Boolean).map(String);
      const m = candidates.map((c) => selCatMenu[c]).find(Boolean) || null;
      if (m) { publishIds!.add(String(x.id)); itemMenuId[String(x.id)] = m; }
    });
  }
  const input = inputToRefs({
    categories: cats, items: itemsWithFacts, modifierGroups: shownGroups, instructionGroups,
    publishIds, itemMenuId, channel: 'delivery',
  }, maps);
  const alcohol = Array.isArray(conn.alcohol_category_ids)
    ? conn.alcohol_category_ids.map((c: any) => (maps.category.get(String(c)) || String(c)))
    : null;
  return { input, alcoholCategoryIds: alcohol };
}

/** Several sites' inputs as one (the master menu of a business): first site wins on an entity,
 *  option groups keep every option any site has. */
export function mergeInputs(list: Array<{ input: any; alcoholCategoryIds: string[] | null }>) {
  const byId = (rows: any[]) => { const m = new Map<string, any>(); for (const r of rows) if (r && r.id != null && !m.has(String(r.id))) m.set(String(r.id), r); return m; };
  const cats = byId(list.flatMap((x) => x.input.categories || []));
  const items = byId(list.flatMap((x) => x.input.items || []));
  const instr = byId(list.flatMap((x) => x.input.instructionGroups || []));
  const groups = new Map<string, any>();
  for (const g of list.flatMap((x) => x.input.modifierGroups || [])) {
    if (!g || g.id == null) continue;
    const prev = groups.get(String(g.id));
    if (!prev) { groups.set(String(g.id), { ...g, options: [...(g.options || [])] }); continue; }
    const have = new Set(prev.options.map((o: any) => String(o?.id)));
    for (const o of (g.options || [])) if (o && !have.has(String(o.id))) prev.options.push(o);
  }
  const anyAll = list.some((x) => !x.input.publishIds);
  const publishIds = anyAll ? null : new Set(list.flatMap((x) => [...x.input.publishIds]));
  // a site that publishes everything: its items, plus every other site's chosen ones
  const itemMenuId: Record<string, string | null> = {};
  for (const x of list) for (const [k, v] of Object.entries(x.input.itemMenuId || {})) if (!(k in itemMenuId)) itemMenuId[k] = v as any;
  const known = list.filter((x) => Array.isArray(x.alcoholCategoryIds));
  return {
    input: {
      categories: [...cats.values()], items: [...items.values()], modifierGroups: [...groups.values()],
      instructionGroups: [...instr.values()], publishIds, itemMenuId, channel: 'delivery',
    },
    alcoholCategoryIds: known.length ? [...new Set(known.flatMap((x) => x.alcoholCategoryIds as string[]))] : null,
  };
}

const counts = (payload: any) => ({
  categories: (payload.categories || []).length, items: (payload.items || []).length,
  option_groups: (payload.option_groups || []).length, options: (payload.options || []).length,
});

/** Our warnings in the shape the Back Office card shows: { code, ref, name, message }. */
export const cardWarnings = (list: any[]) => (list || []).map((w: any) => ({
  code: w.code, ref: w.itemId || w.groupId || null, name: w.name || null, message: w.message, ...(w.platform ? { platform: w.platform } : {}),
}));

async function bizConnections(sb: any, bizId: string) {
  const { data, error } = await sb.from('urbanpiper_connections').select('*').eq('biz_id', String(bizId)).limit(200);
  if (error) throw new Error(`urbanpiper_connections could not be read: ${error.message || error}`);
  return (data || []).filter((c: any) => c.status === 'connected');
}

/**
 * The menu a push sends for one site: the business's master menu (every connected site of the
 * biz_id merged) and this site's store call. warnings, refs and counts are this site's own.
 */
export async function buildMenuPlan(sb: any, conn: any, opts: { flush?: boolean } = {}) {
  const siteMaps = await loadRefMaps(sb, String(conn.location_id));
  const site = await loadSiteMenuInput(sb, conn, siteMaps);
  const others = (await bizConnections(sb, conn.biz_id)).filter((c: any) => c.location_id !== conn.location_id);
  // the same master whichever site pushes: the sites in location id order, the platforms sorted
  const parts: Array<{ loc: string; part: any }> = [{ loc: String(conn.location_id), part: site }];
  for (const o of others) parts.push({ loc: String(o.location_id), part: await loadSiteMenuInput(sb, o, await loadRefMaps(sb, String(o.location_id))) });
  parts.sort((a, b) => (a.loc < b.loc ? -1 : a.loc > b.loc ? 1 : 0));
  const merged = parts.length > 1 ? mergeInputs(parts.map((x) => x.part)) : site;
  const allPlatforms = [...new Set([conn, ...others].flatMap(storePlatforms))].sort();
  const usSalesTax = await usSalesTaxFor(sb, String(parts[0].loc));
  const master = buildUpMenu(merged.input, { scope: 'master', platforms: allPlatforms, alcoholCategoryIds: merged.alcoholCategoryIds, flush: opts.flush === true, ...(usSalesTax ? { usSalesTax } : {}) });
  const own = buildUpMenu(site.input, { scope: 'master', platforms: storePlatforms(conn), alcoholCategoryIds: site.alcoholCategoryIds });
  const out = await outOfStockRefs(sb, String(conn.location_id), siteMaps);
  const store = buildUpMenu(site.input, { scope: 'store', platforms: storePlatforms(conn), outOfStockIds: out, alcoholCategoryIds: site.alcoholCategoryIds });
  const refsOut = (own.refs.itemRefs as string[]).filter((r) => out.includes(r));
  return {
    master: master.payload, store: store.payload, msm: siteMaps.msm, flush: opts.flush === true,
    warnings: cardWarnings(own.warnings), refs: { ...own.refs, rows: refRows(own.payload, siteMaps) }, counts: counts(own.payload), outRefs: refsOut,
  };
}

/** The US sales tax a US site's master menu carries (ST_P, docs: Taxes): the site's default rate
 *  added on top, as a percentage. null for a site that is not in US dollars or has no such rate. */
export async function usSalesTaxFor(sb: any, loc: string): Promise<{ rate: number } | null> {
  const facts = await venueFacts(sb, loc);
  if (String(facts.currency || '').toUpperCase() !== 'USD') return null;
  try {
    const { data } = await sb.from('tax_rates').select('rate, type, is_default, active').eq('location_id', loc).limit(100);
    const r = (data || []).find((x: any) => x && x.active !== false && x.is_default === true && String(x.type) === 'exclusive')
      || (data || []).find((x: any) => x && x.active !== false && String(x.type) === 'exclusive');
    const n = Number(r?.rate);
    if (!(n > 0)) return null;
    return { rate: Math.round((n < 1 ? n * 100 : n) * 10000) / 10000 };
  } catch { return null; }
}

/** What was sent, one row per entity, with the site's own id beside the ref (the refs CSV). */
export function refRows(payload: any, maps: RefMaps) {
  const back = (m: Map<string, string>) => { const r = new Map<string, string>(); for (const [k, v] of m) r.set(v, k); return r; };
  const catBack = back(maps.category), grpBack = back(maps.group);
  const local = (kind: string, ref: string): string => {
    if (kind === 'category') return catBack.get(ref) || ref;
    if (kind === 'option_group') {
      if (ref.startsWith(VARIANT_GROUP_PREFIX)) { const id = ref.slice(VARIANT_GROUP_PREFIX.length); return `${VARIANT_GROUP_PREFIX}${maps.itemBack.get(id) || id}`; }
      return grpBack.get(ref) || ref.replace(/^instr:/, '');
    }
    const part = ref.includes(OPTION_REF_SEPARATOR) ? ref.slice(ref.lastIndexOf(OPTION_REF_SEPARATOR) + 1) : ref;
    return maps.itemBack.get(part) || maps.optionBack.get(part) || part;
  };
  const rows: Array<{ kind: string; name: string; ref: string; local_id: string }> = [];
  for (const c of (payload.categories || [])) rows.push({ kind: 'category', name: str(c.name), ref: str(c.ref_id), local_id: local('category', str(c.ref_id)) });
  for (const i of (payload.items || [])) rows.push({ kind: 'item', name: str(i.title), ref: str(i.ref_id), local_id: local('item', str(i.ref_id)) });
  for (const g of (payload.option_groups || [])) rows.push({ kind: 'option_group', name: str(g.title), ref: str(g.ref_id), local_id: local('option_group', str(g.ref_id)) });
  for (const o of (payload.options || [])) rows.push({ kind: 'option', name: str(o.title), ref: str(o.ref_id), local_id: local('option', str(o.ref_id)) });
  return rows;
}

/** The fingerprint of the site's menu rows (migration 20270205b), or null. */
export async function upMenuFingerprint(sb: any, loc: string): Promise<string | null> {
  try {
    const { data, error } = await sb.rpc('urbanpiper_menu_fingerprint', { p_location_id: loc });
    if (error) return null;
    return typeof data === 'string' && data ? data : null;
  } catch { return null; }
}

// -- Menu push (the state machine) --------------------------------------------

async function menuGap(sb: any, bizId: string) {
  const { data } = await sb.from('urbanpiper_connections').select('last_menu_call_at').eq('biz_id', String(bizId)).limit(200);
  const last = Math.max(0, ...(data || []).map((r: any) => Date.parse(r.last_menu_call_at || '') || 0));
  const wait = MENU_GAP_MS - (nowMs() - last);
  if (last && wait > 0) await sleep(Math.min(wait, MENU_GAP_MS));
}
async function markMenuCall(sb: any, bizId: string) {
  await sb.from('urbanpiper_connections').update({ last_menu_call_at: nowIso() }).eq('biz_id', String(bizId));
}

const busy = (c: any) => (c.menu_state === 'sending' || c.menu_state === 'waiting')
  && nowMs() - (Date.parse(c.menu_step_at || c.menu_last_push_at || '') || 0) < MENU_WAIT_MS;

async function failMenu(sb: any, loc: string, sentence: string) {
  try { await patchConnection(sb, loc, { menu_state: 'failed', menu_error: sentence, menu_step_at: nowIso() }); } catch { /* the caller has the error */ }
}

/**
 * Start a menu push for one site. preview: build only. auto: the reconcile run (sends nothing when
 * both calls would be what was sent last). Returns { ok, request_ids, warnings, counts } or
 * { unchanged } or { preview }.
 */
export async function startMenuPush(sb: any, conn: any, env: EnvGet, opts: { preview?: boolean; auto?: boolean; flush?: boolean } = {}) {
  const loc = String(conn.location_id);
  if (!opts.preview && busy(conn)) throw new UpUserError(MENU_BUSY_SENTENCE, 409);
  const plan = await buildMenuPlan(sb, conn, { flush: !opts.auto && opts.flush === true });
  if (opts.preview) return { ok: true, preview: true, warnings: plan.warnings, counts: plan.counts, msm: plan.msm };
  // A store call flushes the store: an empty one would empty the live store (review fault 4).
  const storeItems = Array.isArray(plan.store?.items) ? plan.store.items.length : 0;
  if (!storeItems) {
    await failMenu(sb, loc, MENU_EMPTY_SENTENCE);
    throw new UpUserError(MENU_EMPTY_SENTENCE, 400);
  }
  // The automatic push never drops more than half the items last sent; a person can, from the card.
  const lastSent = Array.isArray(conn.menu_refs?.itemRefs) ? conn.menu_refs.itemRefs.length : 0;
  if (opts.auto && lastSent && storeItems < lastSent * AUTO_MENU_MIN_SHARE) {
    const sentence = `The menu would go from ${lastSent} items to ${storeItems}, so it was not sent by itself. If that is right, press Send menu.`;
    await failMenu(sb, loc, sentence);
    return { ok: false, held: true, error: sentence, request_ids: [], warnings: plan.warnings };
  }
  const client = upClientFor(conn, env);
  const fingerprint = await upMenuFingerprint(sb, loc);
  const masterKey = catalogPayloadKey(plan.master);
  const storeKey = catalogPayloadKey(plan.store);
  if (opts.auto && conn.menu_state === 'done' && conn.master_payload_key === masterKey && conn.store_payload_key === storeKey) {
    await patchConnection(sb, loc, { menu_pushed_fingerprint: fingerprint, menu_fingerprint: fingerprint, menu_fingerprint_at: nowIso() });
    return { ok: true, unchanged: true, request_ids: [], warnings: plan.warnings };
  }
  const biz = await bizConnections(sb, conn.biz_id);
  const masterDone = biz.some((c: any) => c.master_payload_key === masterKey && c.menu_state === 'done');
  const masterOnItsWay = biz.find((c: any) => c.location_id !== loc && c.master_payload_key === masterKey && c.menu_state === 'waiting' && c.menu_step === 'master' && busy(c));

  // the store call waits for the master's callback; an older one waiting is replaced
  await sb.from('urbanpiper_requests').update({ status: 'failed', errors: [{ message: 'Replaced by a newer menu push.' }], updated_at: nowIso() })
    .eq('location_id', loc).eq('kind', 'menu_store').eq('status', 'queued');
  const { error: qErr } = await sb.from('urbanpiper_requests').insert({
    location_id: loc, biz_id: conn.biz_id, kind: 'menu_store', status: 'queued', payload: plan.store, payload_key: storeKey,
    result: { outRefs: plan.outRefs },
  });
  if (qErr) throw new Error(`urbanpiper_requests could not be written: ${qErr.message || qErr}`);
  await patchConnection(sb, loc, {
    menu_state: 'sending', menu_step: null, menu_request_id: null, menu_step_at: nowIso(), menu_last_push_at: nowIso(),
    menu_error: null, menu_errors: [], menu_warnings: plan.warnings, menu_counts: plan.counts, menu_refs: plan.refs,
    menu_publish: {}, menu_pending_fingerprint: fingerprint,
    ...(opts.auto ? { menu_auto_tried_at: nowIso() } : {}),
  });
  try {
    if (masterOnItsWay) {
      await patchConnection(sb, loc, { menu_state: 'waiting', menu_step: 'master', menu_request_id: masterOnItsWay.menu_request_id, menu_step_at: nowIso(), master_payload_key: masterKey });
      return { ok: true, request_ids: [masterOnItsWay.menu_request_id], warnings: plan.warnings, counts: plan.counts };
    }
    if (!masterDone) {
      await menuGap(sb, conn.biz_id);
      const res = await client.pushMenu(MASTER_LOCATION_REF, plan.master);
      await markMenuCall(sb, conn.biz_id);
      const ref = str(res?.reference || res?.reference_id);
      await sb.from('urbanpiper_requests').insert({ reference_id: ref || null, location_id: loc, biz_id: conn.biz_id, kind: 'menu_master', status: ref ? 'waiting' : 'done', payload_key: masterKey, sent_at: nowIso(), ...(ref ? {} : { done_at: nowIso() }) });
      await patchConnection(sb, loc, { master_payload_key: masterKey });
      if (ref) {
        await patchConnection(sb, loc, { menu_state: 'waiting', menu_step: 'master', menu_request_id: ref, menu_step_at: nowIso() });
        return { ok: true, request_ids: [ref], warnings: plan.warnings, counts: plan.counts };
      }
    } else {
      await patchConnection(sb, loc, { master_payload_key: masterKey });
    }
    const sent = await sendQueuedStore(sb, await connectionFor(sb, loc), client);
    return { ok: true, request_ids: sent ? [sent] : [], warnings: plan.warnings, counts: plan.counts };
  } catch (e) {
    await failMenu(sb, loc, `The menu could not be sent: ${errText(e)}`);
    throw e;
  }
}

/** Send the site's queued store call (the second step). Returns its reference. */
async function sendQueuedStore(sb: any, conn: any, client: any): Promise<string | null> {
  const loc = String(conn.location_id);
  const { data: rows } = await sb.from('urbanpiper_requests').select('*').eq('location_id', loc).eq('kind', 'menu_store').eq('status', 'queued').order('created_at', { ascending: false }).limit(1);
  const q = (rows || [])[0];
  if (!q) { await failMenu(sb, loc, 'The menu did not finish sending. Press Send menu again.'); return null; }
  await menuGap(sb, conn.biz_id);
  const res = await client.pushMenu(String(conn.store_ref), q.payload);
  await markMenuCall(sb, conn.biz_id);
  const ref = str(res?.reference || res?.reference_id);
  await sb.from('urbanpiper_requests').update({ reference_id: ref || null, status: ref ? 'waiting' : 'done', sent_at: nowIso(), updated_at: nowIso(), ...(ref ? {} : { done_at: nowIso() }) }).eq('id', q.id);
  await patchConnection(sb, loc, { menu_state: 'waiting', menu_step: 'store', menu_request_id: ref || `local-${q.id}`, menu_step_at: nowIso(), store_payload_key: q.payload_key });
  if (!ref) await finishStore(sb, await connectionFor(sb, loc), client, q);
  return ref || null;
}

/** After the store call's callback: publish to the platforms, and the push is done. */
async function finishStore(sb: any, conn: any, client: any, storeReq: any) {
  const loc = String(conn.location_id);
  const platforms = storePlatforms(conn);
  const patch: Record<string, unknown> = {
    menu_state: 'done', menu_step: 'publish', menu_done_at: nowIso(), menu_step_at: nowIso(),
    menu_pushed_fingerprint: conn.menu_pending_fingerprint || null,
    menu_fingerprint: conn.menu_pending_fingerprint || conn.menu_fingerprint || null, menu_fingerprint_at: nowIso(),
    stock_out_ids: Array.isArray(storeReq?.result?.outRefs) ? [...storeReq.result.outRefs].sort() : (conn.stock_out_ids ?? null),
    stock_dirty: false,
  };
  if (platforms.length) {
    try {
      const res = await client.publishMenu(String(conn.store_ref), platforms);
      const ref = str(res?.reference_id || res?.reference);
      if (ref) await sb.from('urbanpiper_requests').insert({ reference_id: ref, location_id: loc, biz_id: conn.biz_id, kind: 'menu_publish', status: 'waiting', sent_at: nowIso(), payload: { platforms } });
      patch.menu_publish = Object.fromEntries(platforms.map((p) => [p, { state: 'sent', at: nowIso() }]));
    } catch (e) {
      patch.menu_state = 'failed';
      patch.menu_error = `The menu reached UrbanPiper but could not be published to the delivery apps: ${errText(e)}`;
    }
  } else {
    patch.menu_warnings = [...(Array.isArray(conn.menu_warnings) ? conn.menu_warnings : []), { code: 'no_platforms', ref: null, name: null, message: 'Pick the delivery apps for this site, then press Send menu again to publish it.' }];
  }
  await patchConnection(sb, loc, patch);
}

const errorKey = (e: any) => `${e.entity}|${e.ref}|${e.message}`;
function withErrors(conn: any, add: any[]) {
  const have = Array.isArray(conn.menu_errors) ? conn.menu_errors : [];
  const seen = new Set(have.map(errorKey));
  const out = [...have];
  for (const e of add) { const k = errorKey(e); if (!seen.has(k)) { seen.add(k); out.push(e); } }
  return out.slice(0, 200);
}

/**
 * A menu callback (inventory_update) arrived for `reference`: record it and move every site waiting
 * on it to its next step. Also what the reconcile run calls for a step whose callback was recorded
 * but not moved on.
 */
export async function menuCallback(sb: any, env: EnvGet, reference: string, parsed: any | null) {
  if (parsed) {
    await sb.from('urbanpiper_requests').update({
      status: 'done', done_at: nowIso(), updated_at: nowIso(),
      errors: (parsed.errors || []).map((e: any) => ({ entity: e.entity, ref: e.refId, name: e.name, message: e.message })),
      result: { stats: parsed.stats || {}, ok: !!parsed.ok, master: !!parsed.master },
    }).eq('reference_id', reference);
  }
  const { data: req } = await sb.from('urbanpiper_requests').select('*').eq('reference_id', reference).maybeSingle();
  const errors = (req?.errors || []).map((e: any) => ({ entity: e.entity, ref: e.ref ?? null, name: e.name ?? null, message: e.message }));
  const { data: waiting } = await sb.from('urbanpiper_connections').select('*').eq('menu_request_id', reference).limit(200);
  const moved: string[] = [];
  for (const conn of (waiting || [])) {
    if (conn.menu_state !== 'waiting') continue;
    const loc = String(conn.location_id);
    try {
      // master errors name entities of the whole business: a site shows those of its own refs
      const mine = conn.menu_step === 'master' && conn.menu_refs
        ? errors.filter((e: any) => !e.ref || [...(conn.menu_refs.itemRefs || []), ...(conn.menu_refs.optionRefs || []), ...(conn.menu_refs.groupRefs || [])].includes(String(e.ref)) || e.entity === 'categories')
        : errors;
      await patchConnection(sb, loc, { menu_errors: withErrors(conn, mine) });
      const fresh = await connectionFor(sb, loc);
      const client = upClientFor(fresh, env);
      if (conn.menu_step === 'master') await sendQueuedStore(sb, fresh, client);
      else if (conn.menu_step === 'store') {
        const { data: storeReq } = await sb.from('urbanpiper_requests').select('*').eq('reference_id', reference).maybeSingle();
        await finishStore(sb, fresh, client, storeReq);
      }
      moved.push(loc);
    } catch (e) {
      await failMenu(sb, loc, `The menu could not be sent: ${errText(e)}`);
    }
  }
  return moved;
}

/** The reconcile run's look at one site's menu push: move on a step whose callback came, or give up
 *  after MENU_WAIT_MS with a plain sentence. */
export async function checkMenuPush(sb: any, conn: any, env: EnvGet): Promise<string> {
  if (conn.menu_state !== 'sending' && conn.menu_state !== 'waiting') return 'idle';
  const since = Date.parse(conn.menu_step_at || conn.menu_last_push_at || '') || 0;
  if (conn.menu_state === 'waiting' && conn.menu_request_id) {
    const { data: req } = await sb.from('urbanpiper_requests').select('status').eq('reference_id', conn.menu_request_id).maybeSingle();
    if (req?.status === 'done') { await menuCallback(sb, env, conn.menu_request_id, null); return 'moved on'; }
  }
  if (nowMs() - since < MENU_WAIT_MS) return 'waiting';
  if (conn.menu_request_id) await sb.from('urbanpiper_requests').update({ status: 'timed_out', updated_at: nowIso() }).eq('reference_id', conn.menu_request_id).eq('status', 'waiting');
  await sb.from('urbanpiper_requests').update({ status: 'failed', errors: [{ message: MENU_TIMEOUT_SENTENCE }], updated_at: nowIso() })
    .eq('location_id', String(conn.location_id)).eq('kind', 'menu_store').eq('status', 'queued');
  await failMenu(sb, String(conn.location_id), MENU_TIMEOUT_SENTENCE);
  return 'timed out';
}

/** The automatic menu push (the HubRise rules, hubriseAutoSync.js catalogSyncStep): only a site whose
 *  menu went once by Send menu, never switched off, once the menu has been still for 90 seconds. */
export async function autoMenu(sb: any, conn: any, env: EnvGet, budget: { pushes: number }): Promise<string> {
  if (conn.auto_menu === false || !conn.menu_done_at) return 'off';
  if (conn.menu_state === 'sending' || conn.menu_state === 'waiting') return 'busy';
  const fp = await upMenuFingerprint(sb, String(conn.location_id));
  const view = {
    status: conn.status, access_token: 'up', hubrise_catalog_id: 'up', catalog_pushed_at: conn.menu_done_at,
    auto_catalog: conn.auto_menu, menu_fingerprint: conn.menu_fingerprint, menu_fingerprint_at: conn.menu_fingerprint_at,
    catalog_fingerprint: conn.menu_pushed_fingerprint,
    catalog_push_error: conn.menu_state === 'failed' ? (conn.menu_error || 'failed') : null,
    catalog_auto_tried_at: conn.menu_auto_tried_at,
  };
  const step = catalogSyncStep(view, fp, nowMs());
  if (step === 'note') {
    await patchConnection(sb, String(conn.location_id), { menu_fingerprint: fp, menu_fingerprint_at: nowIso() });
    return 'changed, waiting';
  }
  if (step !== 'push') return step;
  if (budget.pushes >= MAX_PUSHES_PER_RUN) return 'next run';
  budget.pushes++;
  const out: any = await startMenuPush(sb, conn, env, { auto: true });
  return out.unchanged ? 'same menu, not sent' : 'pushed';
}

// -- Stock --------------------------------------------------------------------

async function sendStockPayloads(sb: any, conn: any, client: any, payloads: any[]) {
  const refs: string[] = [];
  for (const p of payloads) {
    const res = await client.toggleStock(p);
    const ref = str(res?.reference_id || res?.reference);
    if (ref) {
      refs.push(ref);
      await sb.from('urbanpiper_requests').insert({ reference_id: ref, location_id: conn.location_id, biz_id: conn.biz_id, kind: 'stock', status: 'waiting', payload: p, sent_at: nowIso() });
    }
  }
  return refs;
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * 86 changes from the POS: [{ id, available }] with the site's own item ids. Sends only what UrbanPiper
 * does not hold already. A sold out product takes its options with it (buildUpMenu refs).
 */
export async function pushStockChanges(sb: any, conn: any, env: EnvGet, changes: any[]) {
  const refs = conn.menu_refs;
  if (!refs || !Array.isArray(refs.itemRefs)) return { ok: true, skipped: 'Send the menu to UrbanPiper first.' };
  const maps = await loadRefMaps(sb, String(conn.location_id));
  const prev: string[] = Array.isArray(conn.stock_out_ids) ? conn.stock_out_ids.map(String) : [];
  const next = new Set(prev);
  for (const c of changes) {
    const id = c?.id ?? c?.itemId;
    if (id == null || id === '') continue;
    const available = c.available != null ? c.available !== false : !(c.is86 === true);
    const ref = itemRef(maps, id);
    if (available) next.delete(ref); else next.add(ref);
  }
  const nextList = [...next].sort();
  const delta = stockDelta(prev, nextList, refs);
  const payloads = stockTogglePayloads({ locationRefId: conn.store_ref, disable: delta.disable, enable: delta.enable });
  if (!payloads.length) return { ok: true, sent: 0, request_ids: [] };
  try {
    const client = upClientFor(conn, env);
    const ids = await sendStockPayloads(sb, conn, client, payloads);
    await patchConnection(sb, String(conn.location_id), { stock_out_ids: nextList, stock_pushed_at: nowIso(), stock_dirty: false });
    return { ok: true, sent: payloads.length, request_ids: ids, disabled: delta.disable, enabled: delta.enable };
  } catch (e) {
    try { await patchConnection(sb, String(conn.location_id), { stock_dirty: true }); } catch { /* the error below matters */ }
    throw e;
  }
}

/** Full resync: every item and option on, then the sold out set off. */
export async function resyncStock(sb: any, conn: any, env: EnvGet) {
  const refs = conn.menu_refs;
  if (!refs || !Array.isArray(refs.itemRefs)) return { ok: true, skipped: 'Send the menu to UrbanPiper first.' };
  const maps = await loadRefMaps(sb, String(conn.location_id));
  const out = await outOfStockRefs(sb, String(conn.location_id), maps);
  const split = stockDelta([], out, refs).disable;
  try {
    const client = upClientFor(conn, env);
    const ids = await sendStockPayloads(sb, conn, client, stockResyncPayloads(conn.store_ref, split));
    await patchConnection(sb, String(conn.location_id), { stock_out_ids: out, stock_pushed_at: nowIso(), stock_dirty: false });
    return { ok: true, out_of_stock: out.length, request_ids: ids };
  } catch (e) {
    try { await patchConnection(sb, String(conn.location_id), { stock_dirty: true }); } catch { /* the error below matters */ }
    throw e;
  }
}

/** The reconcile run: a failed instant push (stock_dirty) is a full resync; otherwise the difference
 *  between the site's sold out set and what UrbanPiper holds. The first look only records the set. */
export async function syncStock(sb: any, conn: any, env: EnvGet): Promise<string> {
  if (!conn.menu_refs) return 'no menu yet';
  if (conn.stock_dirty) { const r: any = await resyncStock(sb, conn, env); return `resynced ${r.out_of_stock ?? 0}`; }
  const maps = await loadRefMaps(sb, String(conn.location_id));
  const now = await outOfStockRefs(sb, String(conn.location_id), maps);
  if (!Array.isArray(conn.stock_out_ids)) {
    await patchConnection(sb, String(conn.location_id), { stock_out_ids: now });
    return 'recorded';
  }
  const prev = conn.stock_out_ids.map(String).sort();
  if (sameSet(prev, now)) return 'same';
  const delta = stockDelta(prev, now, conn.menu_refs);
  const payloads = stockTogglePayloads({ locationRefId: conn.store_ref, disable: delta.disable, enable: delta.enable });
  if (payloads.length) await sendStockPayloads(sb, conn, upClientFor(conn, env), payloads);
  await patchConnection(sb, String(conn.location_id), { stock_out_ids: now, stock_pushed_at: nowIso() });
  return `sold out ${delta.disable.items.length}, back ${delta.enable.items.length}`;
}

// -- Platform state -----------------------------------------------------------

/** The per platform states the card shows (machine words; the screen picks the sentence). */
export const PLATFORM_STATES = Object.freeze(['waiting', 'live', 'paused', 'not_linked']);

/**
 * A platform's state after a store_action callback. The state is kept apart from the last action:
 * live (mapped by UrbanPiper, or ordering turned back on), paused (ordering turned off), not_linked
 * (UrbanPiper unmapped it), waiting (never mapped yet). publish and verify are actions on the menu
 * and change no state; a refused action changes no state either (its reason is kept).
 */
export function platformStateAfter(prev: any, parsed: any) {
  const p = prev && typeof prev === 'object' ? prev : {};
  let state: string = PLATFORM_STATES.includes(p.state) ? p.state : 'waiting';
  let ordering: boolean | null = typeof p.ordering === 'boolean' ? p.ordering : null;
  if (parsed.ok) {
    if (parsed.action === 'live') { state = 'live'; ordering = true; }
    else if (parsed.action === 'enable') { state = 'live'; ordering = true; }
    else if (parsed.action === 'disable') { state = 'paused'; ordering = false; }
    else if (parsed.action === 'disconnect') { state = 'not_linked'; ordering = false; }
  }
  return {
    state, ordering,
    last_action: parsed.action || null, last_action_ok: !!parsed.ok,
    reason: parsed.ok ? null : (parsed.reason || null),
    editable: parsed.editable !== false,
    at: parsed.at ? new Date(parsed.at).toISOString() : nowIso(),
    updated_at: nowIso(),
  };
}

// -- Webhook events -----------------------------------------------------------

/** The dedupe key of a webhook: the order id for an order relay (a re-sent relay is the same order),
 *  else the event and a hash of the exact body (a retried delivery is byte for byte the same). */
export async function dedupeKeyFor(event: string | null, parsed: any, raw: string): Promise<string> {
  if (event === 'order_placed' && parsed?.upOrderId != null) return `order_placed:${parsed.upOrderId}`;
  const bytes = new TextEncoder().encode(raw);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${event || 'unknown'}:${hex}`;
}

/** Constant time compare of two strings (the webhook secret). */
export function sameSecret(a: unknown, b: unknown): boolean {
  const x = new TextEncoder().encode(str(a));
  const y = new TextEncoder().encode(str(b));
  let diff = x.length ^ y.length;
  const n = Math.max(x.length, y.length);
  for (let i = 0; i < n; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0 && x.length > 0;
}

const where = (parsed: any) => parsed?.storeRef ?? null;

/** Process one stored webhook event. Throws to leave it for the reconcile run (attempts counted). */
export async function handleEvent(sb: any, env: EnvGet, row: any): Promise<string> {
  const event = row.event_type;
  const body = row.payload || {};
  const parsed: any = parseUpWebhook(event, body);
  switch (event) {
    case 'order_placed': {
      const conn = row.location_id ? await connectionFor(sb, row.location_id) : await connectionForStore(sb, parsed.storeRef, row.biz_id);
      if (!conn) throw new Error(`${NO_STORE_PREFIX} ${parsed.storeRef || '(none)'}.`);
      if (!row.location_id) await sb.from('urbanpiper_events').update({ location_id: conn.location_id }).eq('id', row.id);
      const out = await ingestUpOrder(sb, conn, body);
      // ServOS accepts by itself for the platforms the site chose (policy.auto_accept)
      if (out.isNew && out.status === 'prep' && autoAcceptFor(conn)[str(parsed.channel)]) {
        const { data: link } = await sb.from('urbanpiper_order_links').select('*').eq('ref', out.ref).maybeSingle();
        if (link && !link.platform_accepted) await sendOrderAction(sb, env, link, 'accept', { prepMinutes: conn.default_prep_minutes });
      }
      return `order ${out.ref} ${out.isNew ? 'new' : 'again'} ${out.status}`;
    }
    case 'order_status_update': { const r = await applyUpStatus(sb, parsed); return `order ${r.ref} ${r.status || '-'}${r.alert ? ' alert' : ''}`; }
    case 'rider_status_update': await applyUpRider(sb, parsed); return 'rider';
    case 'inventory_update': {
      const ref = str(parsed.reference);
      if (ref) {
        const moved = await menuCallback(sb, env, ref, parseInventoryUpdate(body));
        if (moved.length) return `menu moved on at ${moved.length}`;
      }
      // a push made elsewhere (Atlas): show its errors on the store's card
      const conn = parsed.master ? null : await connectionForStore(sb, where(parsed), row.biz_id);
      if (conn && parsed.errors?.length) {
        await patchConnection(sb, conn.location_id, { menu_errors: withErrors(conn, parsed.errors.map((e: any) => ({ entity: e.entity, ref: e.refId, name: e.name, message: e.message }))) });
      }
      return 'menu callback';
    }
    case 'store_creation': {
      const { data: req } = parsed.reference ? await sb.from('urbanpiper_requests').select('*').eq('reference_id', str(parsed.reference)).maybeSingle() : { data: null };
      for (const s of (parsed.stores || [])) {
        const conn = req?.location_id ? await connectionFor(sb, req.location_id) : await connectionForStore(sb, s.refId, row.biz_id);
        if (!conn) continue;
        await patchConnection(sb, conn.location_id, s.error
          ? { store_state: 'failed', store_error: s.message || 'UrbanPiper did not take the store.' }
          : { store_state: 'done', store_error: null, ...(s.upId != null ? { up_store_id: String(s.upId) } : {}), store: { ...(conn.store || {}), up_action: s.action || null } });
      }
      if (req) await sb.from('urbanpiper_requests').update({ status: parsed.ok ? 'done' : 'failed', done_at: nowIso(), result: { stores: parsed.stores }, errors: (parsed.stores || []).filter((s: any) => s.error).map((s: any) => ({ message: s.message })), updated_at: nowIso() }).eq('id', req.id);
      return 'store';
    }
    case 'store_action': {
      const conn = await connectionForStore(sb, parsed.storeRef, row.biz_id);
      if (!conn || !parsed.platform) return 'store action, no site';
      const platforms = { ...(conn.platforms || {}) };
      platforms[parsed.platform] = platformStateAfter(platforms[parsed.platform], parsed);
      const patch: Record<string, unknown> = { platforms };
      if (conn.paused && parsed.ok && (parsed.action === 'enable' || parsed.action === 'live')) {
        const left = (conn.paused.platforms || []).filter((p: string) => p !== parsed.platform);
        patch.paused = left.length ? { ...conn.paused, platforms: left } : null;
      }
      await patchConnection(sb, conn.location_id, patch);
      if (parsed.referenceId) await sb.from('urbanpiper_requests').update({ status: parsed.ok ? 'done' : 'failed', done_at: nowIso(), updated_at: nowIso() }).eq('reference_id', str(parsed.referenceId));
      return `store ${parsed.platform} ${parsed.action}`;
    }
    case 'item_state_toggle':
    case 'option_state_toggle': {
      const { data: req } = parsed.referenceId ? await sb.from('urbanpiper_requests').select('*').eq('reference_id', str(parsed.referenceId)).maybeSingle() : { data: null };
      const conn = req?.location_id ? await connectionFor(sb, req.location_id) : await connectionForStore(sb, parsed.storeRef, row.biz_id);
      if (req) {
        const result = { ...(req.result || {}), [parsed.platform || 'all']: { ok: parsed.failed.length === 0, failed: parsed.failed.length } };
        await sb.from('urbanpiper_requests').update({ status: 'done', done_at: nowIso(), result, errors: [...(req.errors || []), ...parsed.failed.map((f: any) => ({ ref: f.refId, platform: parsed.platform, message: f.reason || 'not changed' }))].slice(0, 100), updated_at: nowIso() }).eq('id', req.id);
      }
      if (conn && parsed.failed.length) {
        // the item's own name (from what the last menu push sent), never only its ref
        const names = new Map<string, string>(((conn.menu_refs?.rows || []) as any[]).filter((r) => r && (r.kind === 'item' || r.kind === 'option')).map((r) => [String(r.ref), String(r.name)]));
        const add = parsed.failed.map((f: any) => {
          const name = names.get(String(f.refId)) || null;
          return { ref: f.refId, name, platform: parsed.platform, platform_name: channelName(parsed.platform), message: `${channelName(parsed.platform)} did not change ${name || `the item with ref ${f.refId}`}: ${f.reason || 'no reason given'}`, at: nowIso() };
        });
        await patchConnection(sb, conn.location_id, { stock_errors: [...add, ...(conn.stock_errors || [])].slice(0, 50) });
      }
      return `stock callback ${parsed.platform || ''}`;
    }
    case 'hub_menu_publish': {
      const { data: req } = parsed.referenceId ? await sb.from('urbanpiper_requests').select('*').eq('reference_id', str(parsed.referenceId)).maybeSingle() : { data: null };
      const conn = req?.location_id ? await connectionFor(sb, req.location_id) : await connectionForStore(sb, parsed.storeRef, row.biz_id);
      if (!conn) return 'publish, no site';
      const key = parsed.platform || 'all';
      const patch: Record<string, unknown> = { menu_publish: { ...(conn.menu_publish || {}), [key]: { state: parsed.ok === false ? 'failed' : (parsed.ok ? 'done' : 'unknown'), message: parsed.message || null, at: nowIso() } } };
      if (parsed.ok === false) patch.menu_errors = withErrors(conn, [{ entity: 'publish', ref: null, name: channelName(parsed.platform), message: `${channelName(parsed.platform)} did not take the menu${parsed.message ? `: ${parsed.message}` : ''}` }]);
      await patchConnection(sb, conn.location_id, patch);
      if (req) await sb.from('urbanpiper_requests').update({ status: parsed.ok === false ? 'failed' : 'done', done_at: nowIso(), updated_at: nowIso() }).eq('id', req.id);
      return `publish ${key}`;
    }
    case 'webhook_order_retry': {
      if (parsed.referenceId) await sb.from('urbanpiper_requests').update({ status: 'done', done_at: nowIso(), result: { retried: parsed.retried, failed: parsed.failed }, updated_at: nowIso() }).eq('reference_id', str(parsed.referenceId));
      return 'replay';
    }
    default:
      return 'ignored';
  }
}

const NO_STORE_PREFIX = 'No ServOS site is connected to the UrbanPiper store';

/** Process a stored event and record the outcome. Never throws. */
export async function processEvent(sb: any, env: EnvGet, row: any): Promise<{ ok: boolean; note: string }> {
  const attempts = (Number(row.attempts) || 0) + 1;
  try { await sb.from('urbanpiper_events').update({ attempts }).eq('id', row.id); } catch { /* counted below */ }
  try {
    const note = await handleEvent(sb, env, row);
    const skipped = note === 'ignored';
    await sb.from('urbanpiper_events').update({ status: skipped ? 'skipped' : 'processed', processed_at: nowIso(), error: null, attempts, failed_final: false }).eq('id', row.id);
    return { ok: true, note };
  } catch (e) {
    const msg = errText(e).slice(0, 500);
    console.warn('[urbanpiper] event', row.id, row.event_type, 'failed:', msg);
    try { await sb.from('urbanpiper_events').update({ status: 'error', error: msg, attempts }).eq('id', row.id); } catch { /* reconcile sees it */ }
    if (row.event_type === 'order_placed' && attempts >= UP_WEBHOOK_TRIES && row.failed_final !== true) {
      try { await orderFailed(sb, { ...row, attempts }, msg); } catch (e2) { console.warn('[urbanpiper] order failure alert:', errText(e2)); }
    }
    return { ok: false, note: msg };
  }
}

/**
 * An order UrbanPiper sent that ServOS could not take, after UrbanPiper's last delivery: marked
 * failed_final (the watchdog's up_order_failed pages), and an urgent activity entry at the site, or
 * when no site has the store, at every site of the same UrbanPiper business.
 */
export async function orderFailed(sb: any, row: any, msg: string) {
  await sb.from('urbanpiper_events').update({ failed_final: true }).eq('id', row.id);
  const parsed: any = parseUpWebhook('order_placed', row.payload || {});
  const platform = parsed.channel ? channelName(parsed.channel) : 'A delivery app';
  let sites: string[] = row.location_id ? [String(row.location_id)] : [];
  const unknownStore = msg.startsWith(NO_STORE_PREFIX);
  if (!sites.length && row.biz_id) {
    const { data } = await sb.from('urbanpiper_connections').select('location_id').eq('biz_id', String(row.biz_id)).limit(50);
    sites = (data || []).map((c: any) => String(c.location_id));
  }
  for (const loc of sites) {
    await sb.from('activity_events').insert({
      location_id: loc, kind: 'ops', severity: 'urgent',
      title: `A ${platform} order could not be taken`,
      body: unknownStore
        ? `UrbanPiper sent a ${platform} order for a store ServOS does not know (${parsed.storeRef || 'no store'}). It is not on any POS. Check the order on the ${platform} tablet, and the store in UrbanPiper.`
        : `UrbanPiper sent ${platform} order ${parsed.upOrderId ?? ''} and ServOS could not take it. It is not on the POS. Check the order on the ${platform} tablet.`,
      ref_type: 'order', ref_id: parsed.ref || null,
    });
  }
}

/** Store a webhook (deduped). Returns the row to process, or null when it was processed already. */
export async function recordEvent(sb: any, input: { event: string | null; bizId: string | null; raw: string; body: any }) {
  const parsed: any = input.event ? parseUpWebhook(input.event, input.body) : null;
  const key = await dedupeKeyFor(input.event, parsed, input.raw);
  let loc: string | null = null;
  if (input.event === 'order_placed' && parsed?.storeRef) {
    try { loc = (await connectionForStore(sb, parsed.storeRef, input.bizId))?.location_id ?? null; } catch { loc = null; }
  }
  const row = {
    dedupe_key: key, event_type: input.event, biz_id: input.bizId, location_id: loc,
    ref: parsed?.ref ?? null, payload: input.body,
    ...(input.event && !input.body?.unreadable ? {} : { status: 'skipped', processed_at: nowIso(), error: input.event ? 'the body was not JSON' : 'unknown event type' }),
  };
  const { data, error } = await sb.from('urbanpiper_events').upsert(row, { onConflict: 'dedupe_key', ignoreDuplicates: true }).select('*');
  if (error) throw new Error(`urbanpiper_events could not be written: ${error.message || error}`);
  const inserted = Array.isArray(data) ? data[0] : data;
  if (inserted) return { row: inserted, duplicate: false, parsed, loc, processed: false };
  const { data: prior } = await sb.from('urbanpiper_events').select('*').eq('dedupe_key', key).maybeSingle();
  const stale = prior && !prior.processed_at && nowMs() - (Date.parse(prior.received_at || '') || 0) > 20_000;
  return { row: stale ? prior : null, duplicate: true, parsed, loc: loc || prior?.location_id || null, processed: !!prior?.processed_at };
}

/** The reconcile run: every event not processed yet (oldest first), past the webhook's own grace. */
export async function processWaitingEvents(sb: any, env: EnvGet, limit = 50) {
  const before = new Date(nowMs() - EVENT_GRACE_MS).toISOString();
  const { data, error } = await sb.from('urbanpiper_events').select('*').is('processed_at', null).lt('received_at', before).lt('attempts', EVENT_MAX_ATTEMPTS).order('received_at').limit(limit);
  if (error) throw new Error(`urbanpiper_events could not be read: ${error.message || error}`);
  let ok = 0, failed = 0;
  for (const row of (data || [])) { const r = await processEvent(sb, env, row); if (r.ok) ok++; else failed++; }
  return { ok, failed };
}

// -- Webhook registration -----------------------------------------------------

/** Register our webhooks for the site's business (one per event type, one URL, our secret header).
 *  Five calls a minute: what does not fit waits for the reconcile run (webhooks.missing). */
export async function registerWebhooks(sb: any, conn: any, env: EnvGet) {
  const base = str(env('SUPABASE_URL')).replace(/\/+$/, '');
  const url = `${base}/functions/v1/urbanpiper-webhook`;
  const secret = str(env('URBANPIPER_WEBHOOK_SECRET'));
  const prev = conn.webhooks || {};
  let result: any;
  if (!secret) {
    result = { ok: false, registered_at: prev.registered_at || null, ids: prev.ids || {}, missing: [...UP_WEBHOOK_EVENTS], error: 'The webhook secret is not set on the server yet.', next_at: null };
  } else {
    const client = upClientFor(conn, env, { rateLimitBudgetMs: 0 });
    const wanted = webhookPayloads({ url, headerName: UP_SECRET_HEADER, secret });
    const ids: Record<string, unknown> = { ...(prev.ids || {}) };
    const missing: string[] = [];
    let error: string | null = null;
    let list: any[] = [];
    let stop = false;
    try {
      const res = await client.listWebhooks();
      list = Array.isArray(res) ? res : (res?.webhooks || res?.data || res?.results || []);
    } catch (e: any) { error = errText(e); stop = e?.status === 429; }
    for (const w of wanted) {
      if (stop) { missing.push(w.event_type); continue; }
      const hit = list.find((x: any) => x && x.event_type === w.event_type && str(x.url) === url);
      try {
        if (hit) {
          const id = hit.webhook_id ?? hit.id;
          const headerOk = hit.headers && str(hit.headers[UP_SECRET_HEADER]) === secret;
          if (!hit.active || !headerOk) await client.updateWebhook(id, { ...w });
          ids[w.event_type] = id;
        } else {
          const r = await client.createWebhook(w);
          ids[w.event_type] = r?.webhook_id ?? null;
        }
      } catch (e: any) {
        missing.push(w.event_type);
        error = errText(e);
        if (e?.status === 429) stop = true;
      }
    }
    result = {
      ok: missing.length === 0, ids, missing, error: missing.length ? error : null,
      registered_at: missing.length === 0 ? nowIso() : (prev.registered_at || null),
      next_at: missing.length ? new Date(nowMs() + 65_000).toISOString() : null,
    };
  }
  await sb.from('urbanpiper_connections').update({ webhooks: result, updated_at: nowIso() }).eq('biz_id', String(conn.biz_id));
  return result;
}

// -- Missed orders after an outage --------------------------------------------

/** Ask UrbanPiper to send again the order relays we did not take (the Webhook Order Retry API), when
 *  the reconcile run sees it was not running for a while. 24 hours at most, 2 calls an hour. */
export async function maybeReplay(sb: any, conn: any, env: EnvGet, prevRunAt: string | null): Promise<string> {
  const prev = Date.parse(prevRunAt || '') || 0;
  const now = nowMs();
  if (!prev || now - prev < REPLAY_AFTER_GAP_MS) return 'not needed';
  const biz = await bizConnections(sb, conn.biz_id);
  const last = Math.max(0, ...biz.map((c: any) => Date.parse(c.replay_at || '') || 0));
  if (last && now - last < REPLAY_MIN_GAP_MS) return 'asked recently';
  const body = webhookRetryPayload(Math.max(prev - REPLAY_AFTER_GAP_MS, now - 24 * 60 * 60_000 + 60_000), now - 60_000, now);
  await sb.from('urbanpiper_connections').update({ replay_at: nowIso() }).eq('biz_id', String(conn.biz_id));
  const res = await upClientFor(conn, env).retryOrderWebhooks(body);
  const ref = str(res?.reference_id || res?.reference);
  if (ref) await sb.from('urbanpiper_requests').insert({ reference_id: ref, location_id: conn.location_id, biz_id: conn.biz_id, kind: 'webhook_retry', status: 'waiting', payload: body, sent_at: nowIso() });
  return `asked for ${new Date(body.start_time).toISOString()} to ${new Date(body.end_time).toISOString()}`;
}

// -- Status for the Back Office card ------------------------------------------

export async function connectionStatus(sb: any, conn: any, env: EnvGet) {
  if (!conn) {
    return { configured: upConfigured(null, env), connected: false };
  }
  const platforms = [...new Set([...storePlatforms(conn), ...Object.keys(conn.platforms || {})])].map((code) => {
    const p = (conn.platforms || {})[code] || {};
    return {
      code, name: channelName(code),
      state: PLATFORM_STATES.includes(p.state) ? p.state : 'waiting',
      ordering: typeof p.ordering === 'boolean' ? p.ordering : null,
      last_action: p.last_action || null, last_action_ok: p.last_action_ok ?? null,
      reason: p.reason || null, editable: p.editable ?? true, updated_at: p.updated_at || null,
    };
  });
  let waiting = 0;
  try {
    const { data } = await sb.from('urbanpiper_events').select('id').eq('location_id', conn.location_id).is('processed_at', null).limit(100);
    waiting = (data || []).length;
  } catch { waiting = 0; }
  const store = conn.store || {};
  return {
    configured: upConfigured(conn, env),
    connected: conn.status === 'connected',
    biz_id: conn.biz_id,
    store_ref: conn.store_ref,
    own_key: !!(conn.api_username && conn.api_key),
    store: { ...store, pushed_at: conn.store_pushed_at ?? null, up_state: conn.store_state, error: conn.store_error || null, up_store_id: conn.up_store_id || null },
    platforms,
    menu: {
      state: conn.menu_state || 'none', step: conn.menu_step || null, last_push_at: conn.menu_last_push_at ?? null, done_at: conn.menu_done_at ?? null,
      error: conn.menu_error || null, counts: conn.menu_counts || {}, errors: conn.menu_errors || [], warnings: conn.menu_warnings || [],
      publish: conn.menu_publish || {}, auto: conn.auto_menu !== false,
    },
    stock: { last_push_at: conn.stock_pushed_at ?? null, errors: conn.stock_errors || [], waiting_to_resend: !!conn.stock_dirty },
    policy: {
      platform_accepts: platformAcceptsFor(conn), auto_accept: autoAcceptFor(conn), default_prep_minutes: conn.default_prep_minutes,
      auto_print_receipt: conn.auto_print_receipt !== false, menu_ids: conn.menu_ids || [],
      alcohol_category_ids: Array.isArray(conn.alcohol_category_ids) ? conn.alcohol_category_ids : null,
    },
    paused: conn.paused || null,
    webhooks: { ok: !!conn.webhooks?.ok, registered_at: conn.webhooks?.registered_at || null, missing: conn.webhooks?.missing || [...UP_WEBHOOK_EVENTS], error: conn.webhooks?.error || null },
    last_order_at: conn.last_order_at ?? null, last_event_at: conn.last_event_at ?? null, last_reconcile_at: conn.last_reconcile_at ?? null,
    events_waiting: waiting,
    alerts: await deviceAlerts(sb, conn),
    connected_at: conn.connected_at ?? null,
  };
}

/** A platform is off for this site when the platform turned it off or unlinked it (not our pause). */
export function platformsOff(conn: any): Array<{ code: string; state: string; at: string | null }> {
  const ours = new Set(Array.isArray(conn?.paused?.platforms) ? conn.paused.platforms : []);
  const out: Array<{ code: string; state: string; at: string | null }> = [];
  for (const [code, p] of Object.entries(conn?.platforms || {}) as Array<[string, any]>) {
    if (!p) continue;
    if (p.state === 'not_linked' || (p.state === 'paused' && !ours.has(code))) out.push({ code, state: p.state, at: p.updated_at || p.at || null });
  }
  return out;
}

/**
 * What the POS shows as a banner (device_status alerts): plain sentences naming the platform.
 *   platform_off   a platform turned ordering off or unlinked the site (not our own pause)
 *   order_failed   an order that could not be taken, or a status the platform refused for good
 *   menu_failed    the last menu push failed
 */
export async function deviceAlerts(sb: any, conn: any) {
  const alerts: Array<{ kind: string; message: string; at: string | null }> = [];
  if (!conn) return alerts;
  for (const p of platformsOff(conn)) {
    const name = channelName(p.code);
    alerts.push({ kind: 'platform_off', at: p.at, message: p.state === 'not_linked' ? `${name} is no longer linked to this site. No ${name} orders will come in.` : `${name} has turned ordering off for this site. No ${name} orders will come in until it is back on.` });
  }
  const since = new Date(nowMs() - 24 * 60 * 60_000).toISOString();
  try {
    const { data: lost } = await sb.from('urbanpiper_events').select('ref, payload, received_at').eq('location_id', conn.location_id).eq('failed_final', true).is('processed_at', null).gte('received_at', since).limit(20);
    // a push that later succeeded clears push_error_final itself (sendOrderAction)
    const { data: refused } = await sb.from('urbanpiper_order_links').select('ref, channel_name, push_action, updated_at').eq('location_id', conn.location_id).eq('push_error_final', true).gte('updated_at', since).limit(20);
    // an alert goes once the order is done with: collected or cancelled on the POS (review 3, 9)
    const refs = [...new Set([...(lost || []).map((e: any) => e.ref), ...(refused || []).map((l: any) => l.ref)].filter(Boolean).map(String))];
    const done = new Set<string>();
    if (refs.length) {
      const { data: rows } = await sb.from('order_queue').select('ref, status').eq('location_id', conn.location_id).in('ref', refs);
      for (const r of (rows || [])) if (r.status === 'collected' || r.status === 'cancelled') done.add(String(r.ref));
    }
    for (const e of (lost || [])) {
      if (e.ref && done.has(String(e.ref))) continue;
      const parsed: any = parseUpWebhook('order_placed', e.payload || {});
      const name = parsed.channel ? channelName(parsed.channel) : 'A delivery app';
      alerts.push({ kind: 'order_failed', at: e.received_at || null, message: `A ${name} order could not be taken. Check the order on the ${name} tablet.` });
    }
    for (const l of (refused || [])) {
      if (done.has(String(l.ref))) continue;
      const name = l.channel_name || 'The delivery app';
      alerts.push({ kind: 'order_failed', at: l.updated_at || null, message: `${name} did not take the change to order ${l.ref}. Check the order on the ${name} tablet.` });
    }
  } catch { /* the banner is a help, never a failure */ }
  if (conn.menu_state === 'failed') alerts.push({ kind: 'menu_failed', at: conn.menu_step_at || conn.menu_last_push_at || null, message: `The menu did not reach the delivery apps. ${conn.menu_error || 'Press Send menu again in the Back Office.'}` });
  return alerts;
}

/**
 * Turn a site off at UrbanPiper before it is forgotten (disconnect, and the org wipe): ordering off on
 * every platform of its store, our webhooks off when no other site of the business is connected,
 * then the connection row removed. Best effort: what could not be done is returned, never thrown.
 */
export async function turnOffSite(sb: any, conn: any, env: EnvGet): Promise<{ store_off: boolean; webhooks_off: number; problems: string[] }> {
  const out = { store_off: false, webhooks_off: 0, problems: [] as string[] };
  if (!conn) return out;
  let client: any = null;
  try { client = upClientFor(conn, env, { rateLimitBudgetMs: 0 }); } catch (e) { out.problems.push(errText(e)); }
  const platforms = storePlatforms(conn);
  if (client && platforms.length) {
    try {
      await client.storeAction(storeTogglePayload({ locationRefId: conn.store_ref, platforms, action: 'disable', reasonCode: 'other', reason: 'Disconnected from ServOS', nowMs: nowMs() }));
      out.store_off = true;
    } catch (e) { out.problems.push(`The store could not be turned off: ${errText(e)}`); }
  }
  try {
    const { data: same } = await sb.from('urbanpiper_connections').select('location_id').eq('biz_id', String(conn.biz_id)).limit(50);
    const alone = !(same || []).some((r: any) => String(r.location_id) !== String(conn.location_id));
    if (alone && client && conn.webhooks?.ids) {
      for (const id of Object.values(conn.webhooks.ids)) {
        if (id == null) continue;
        try { const cur = await client.getWebhook(id as any); await client.deactivateWebhook(id as any, cur); out.webhooks_off++; }
        catch (e) { out.problems.push(`A webhook could not be turned off: ${errText(e)}`); }
      }
    }
  } catch (e) { out.problems.push(errText(e)); }
  await sb.from('urbanpiper_connections').delete().eq('location_id', String(conn.location_id));
  return out;
}

export { upEventType };

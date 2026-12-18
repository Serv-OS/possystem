// supabase/functions/_shared/urbanpiper-ingest.ts
//
// DB touching UrbanPiper helpers shared by the urbanpiper-* edge functions (webhook, reconcile,
// order-status, stock-push, menu-push, connect, store-toggle). The shape of hubrise-ingest.ts, which
// it sits beside (HubRise is not touched). Every helper takes the service role client, so it works in
// any function and node tests drive it with a fake (src/lib/urbanpiper/urbanpiperEdge.test.js).
//
//   credentials      the site's own API user and key (urbanpiper_connections), else the partner key
//                    in the function secrets URBANPIPER_API_USERNAME / URBANPIPER_API_KEY; the address
//                    from URBANPIPER_BASE_URL (staging until certification). A key is never logged and
//                    never returned.
//   ingestUpOrder    order_placed -> order_queue (upsert on location_id + ref, the QueueSync safe
//                    columns only, source 'delivery_app'), urbanpiper_order_links, the CRM (never the
//                    platform's stand in name), and an edited order voids the one it replaces.
//   applyUpStatus    order_status_update -> the link's state; a cancel cancels the queue row, voids
//                    chk-up-<ref> and raises the cancel alert. Forward only.
//   applyUpRider     rider_status_update -> the link and the order card.
//   Multi site menu  a site whose menu is managed centrally sends the CENTRAL ids as refs
//                    (msm_product_sites, msm_category_sites, msm_modifier_group_sites,
//                    msm_modifier_option_sites map central id -> the site's own id). An incoming
//                    order's merchant_id is mapped back to the site's own item and option ids here.

import { createUrbanPiperClient, UP_STAGING_URL } from './urbanpiper.ts';
import {
  upOrderToQueueRow, upRef, isUpPlaceholderName, nextQueueStatus, upStateToQueue,
  STATUS_RANK, UP_SOURCE, UP_PROVIDER, TABLET_ACCEPTED_PLATFORMS, clampPrepMinutes,
} from './urbanpiper-map.ts';
import { channelCheckId } from './deliveryApp.js';
import { phoneMatchKey, phoneRegionFromCurrency } from './phoneKey.js';
import { readCustomerByPhone } from './customerPhoneRead.js';
import { exactIlike } from './customerMergePlan.js';

export const nowMs = () => Date.now();
export const nowIso = () => new Date(Date.now()).toISOString();
const str = (v: unknown) => (v == null ? '' : String(v));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

// -- Credentials --------------------------------------------------------------

export type EnvGet = (name: string) => string | undefined | null;

/** Does the server hold what it needs to call UrbanPiper for this connection (no key is returned)? */
export function upConfigured(conn: any, env: EnvGet): boolean {
  const own = !!(conn?.api_username && conn?.api_key);
  const partner = !!(env('URBANPIPER_API_USERNAME') && env('URBANPIPER_API_KEY'));
  return own || partner;
}

/** The credentials for one connection: its own user and key, else the partner key secrets. */
export function upCredentials(conn: any, env: EnvGet) {
  const own = !!(conn?.api_username && conn?.api_key);
  return {
    baseUrl: str(env('URBANPIPER_BASE_URL')).trim() || UP_STAGING_URL,
    username: own ? str(conn.api_username) : str(env('URBANPIPER_API_USERNAME')),
    apiKey: own ? str(conn.api_key) : str(env('URBANPIPER_API_KEY')),
    bizId: str(conn?.biz_id),
  };
}

/** A client for a connection. Throws a plain sentence (never the key) when a part is missing. */
export function upClientFor(conn: any, env: EnvGet, options: any = {}) {
  if (!conn) throw new Error('This site is not connected to UrbanPiper.');
  if (!upConfigured(conn, env)) throw new Error('UrbanPiper is not set up on the server yet (no API key).');
  return createUrbanPiperClient(upCredentials(conn, env), options);
}

/** The platform codes a site sells on (its saved store settings). */
export function storePlatforms(conn: any): string[] {
  const list = conn?.store?.platforms;
  return Array.isArray(list) ? [...new Set(list.map((p: any) => str(p).trim().toLowerCase()).filter(Boolean))] : [];
}

/** platform code -> true when that platform accepts on its own tablet (the policy over the default). */
export function platformAcceptsFor(conn: any): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const p of TABLET_ACCEPTED_PLATFORMS) out[p] = true;
  for (const p of storePlatforms(conn)) if (!(p in out)) out[p] = false;
  const set = conn?.platform_accepts && typeof conn.platform_accepts === 'object' ? conn.platform_accepts : {};
  for (const [k, v] of Object.entries(set)) out[str(k).toLowerCase()] = v === true;
  // Deliveroo and Just Eat relay an order only after their own tablet accepted it, and ignore our
  // Accept and Reject: a saved false (from before round 4) is never honoured
  for (const p of TABLET_ACCEPTED_PLATFORMS) out[p] = true;
  return out;
}

/** platform code -> true when ServOS accepts that platform's orders by itself (policy.auto_accept). */
export function autoAcceptFor(conn: any): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  const set = conn?.auto_accept && typeof conn.auto_accept === 'object' ? conn.auto_accept : {};
  for (const [k, v] of Object.entries(set)) if (v === true) out[str(k).toLowerCase()] = true;
  return out;
}

/** The platform has finished the order: Completed, or Dispatched by its own rider (a self delivery
 *  Dispatched is our rider leaving, not the end). */
export function platformFinished(state: unknown, deliveryType: unknown): boolean {
  const st = str(state);
  return st === 'Completed' || (st === 'Dispatched' && str(deliveryType) !== 'self');
}

// -- Multi site menu refs -----------------------------------------------------

export type RefMaps = {
  msm: boolean;
  /** the site's own id -> the ref UrbanPiper knows (central id on the Multi site menu) */
  item: Map<string, string>; category: Map<string, string>; group: Map<string, string>; option: Map<string, string>;
  /** the ref UrbanPiper knows -> the site's own id */
  itemBack: Map<string, string>; optionBack: Map<string, string>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every row of a query, 1000 at a time (the Data API's row cap). */
export async function readAllRows(make: () => any, what: string): Promise<any[]> {
  const rows: any[] = [];
  for (let i = 0; i < 20; i++) {
    const { data, error } = await make().range(i * 1000, i * 1000 + 999);
    if (error) throw new Error(`${what} could not be read: ${error.message || error}`);
    const page = Array.isArray(data) ? data : [];
    rows.push(...page);
    if (page.length < 1000) return rows;
  }
  throw new Error(`${what}: too many rows`);
}

/**
 * The Multi site menu maps for one site. A site with no msm_product_sites rows is not on the Multi
 * site menu: its own ids are its refs (msm false, empty maps). A failed read throws (a menu sent with
 * the wrong refs would make every order map to nothing).
 */
export async function loadRefMaps(sb: any, loc: string): Promise<RefMaps> {
  const maps: RefMaps = { msm: false, item: new Map(), category: new Map(), group: new Map(), option: new Map(), itemBack: new Map(), optionBack: new Map() };
  const [prods, cats, groups, opts] = await Promise.all([
    readAllRows(() => sb.from('msm_product_sites').select('product_id, venue_item_id').eq('location_id', loc).order('product_id'), 'Multi site menu products'),
    readAllRows(() => sb.from('msm_category_sites').select('category_id, venue_category_id').eq('location_id', loc).order('category_id'), 'Multi site menu categories'),
    readAllRows(() => sb.from('msm_modifier_group_sites').select('group_id, venue_group_id').eq('location_id', loc).order('group_id'), 'Multi site menu option groups'),
    readAllRows(() => sb.from('msm_modifier_option_sites').select('option_id, venue_option_id').eq('location_id', loc).order('option_id'), 'Multi site menu options'),
  ]);
  for (const r of prods) if (r?.venue_item_id && r?.product_id) { maps.item.set(str(r.venue_item_id), str(r.product_id)); maps.itemBack.set(str(r.product_id), str(r.venue_item_id)); }
  for (const r of cats) if (r?.venue_category_id && r?.category_id) maps.category.set(str(r.venue_category_id), str(r.category_id));
  for (const r of groups) if (r?.venue_group_id && r?.group_id) maps.group.set(str(r.venue_group_id), str(r.group_id));
  for (const r of opts) if (r?.venue_option_id && r?.option_id) { maps.option.set(str(r.venue_option_id), str(r.option_id)); maps.optionBack.set(str(r.option_id), str(r.venue_option_id)); }
  maps.msm = maps.item.size > 0;
  return maps;
}

/** An empty map set (a site not on the Multi site menu). */
export const ownRefMaps = (): RefMaps => ({ msm: false, item: new Map(), category: new Map(), group: new Map(), option: new Map(), itemBack: new Map(), optionBack: new Map() });

/** The ref of one of the site's own item ids (unchanged when it has no central id). */
export const itemRef = (maps: RefMaps, id: unknown) => { const s = str(id); return maps.item.get(s) || s; };

/** The site's own id for a ref an order carries (an item, or an option: product first, then option). */
export function venueIdOf(maps: RefMaps, ref: unknown): string | null {
  const s = str(ref);
  if (!s) return null;
  return maps.itemBack.get(s) || maps.optionBack.get(s) || s;
}

/** An order row with every item and option ref turned back into the site's own ids. */
export function rowToVenueIds(row: any, maps: RefMaps) {
  if (!maps.msm || !row) return row;
  const items = (row.items || []).map((it: any) => ({
    ...it,
    itemId: it.itemId ? venueIdOf(maps, it.itemId) : it.itemId,
    mods: (it.mods || []).map((m: any) => ({ ...m, itemId: m.itemId ? venueIdOf(maps, m.itemId) : m.itemId })),
  }));
  return { ...row, items };
}

// -- Connections --------------------------------------------------------------

/** The connection a store ref belongs to (with the business id when UrbanPiper sent one). */
export async function connectionForStore(sb: any, storeRef: string | null, bizId?: string | null) {
  if (!storeRef) return null;
  let q = sb.from('urbanpiper_connections').select('*').eq('store_ref', String(storeRef));
  if (bizId) q = q.eq('biz_id', String(bizId));
  const { data, error } = await q.limit(2);
  if (error) throw new Error(`urbanpiper_connections could not be read: ${error.message || error}`);
  const rows = Array.isArray(data) ? data : [];
  return rows.length === 1 ? rows[0] : null;
}

export async function connectionFor(sb: any, loc: string) {
  const { data, error } = await sb.from('urbanpiper_connections').select('*').eq('location_id', loc).maybeSingle();
  if (error) throw new Error(`urbanpiper_connections could not be read: ${error.message || error}`);
  return data || null;
}

export async function patchConnection(sb: any, loc: string, patch: Record<string, unknown>) {
  const { error } = await sb.from('urbanpiper_connections').update({ ...patch, updated_at: nowIso() }).eq('location_id', loc);
  if (error) throw new Error(`urbanpiper_connections could not be saved: ${error.message || error}`);
}

/** The venue's time zone and currency (Ops locations). */
export async function venueFacts(sb: any, loc: string): Promise<{ timeZone: string; currency: string | null; orgId: string | null }> {
  try {
    const { data } = await sb.from('locations').select('timezone, currency, org_id').eq('id', loc).maybeSingle();
    return { timeZone: data?.timezone || 'Europe/London', currency: data?.currency || null, orgId: data?.org_id || null };
  } catch {
    return { timeZone: 'Europe/London', currency: null, orgId: null };
  }
}

// -- Orders in ----------------------------------------------------------------

// Only columns guaranteed on every venue's order_queue (QueueSync's safe set). Everything else rides
// in customer. The same set hubrise-ingest writes.
function queuePayload(row: any, isNew: boolean, sentAt?: string | null) {
  const p: any = {
    ref: row.ref, location_id: row.location_id, type: row.type, customer: row.customer,
    items: row.items, total: row.total, status: row.status, source: UP_SOURCE,
    is_asap: row.is_asap, collection_time: row.collection_time,
  };
  if (isNew) { p.created_at = row.created_at; p.sent_at = sentAt || nowIso(); }
  return p;
}

/**
 * order_queue.sent_at is the KITCHEN FIRE MOMENT everywhere in the app (lib/prepTime.js: a row whose
 * sent_at is ahead is not work yet; the store's pre-order tick routes a row once its sent_at passes;
 * OrdersHub shows "Fires HH:MM" and holds it; order_status_feed shows it on the order screens only
 * from then). An order for later (customer.scheduledFor) fires its prep time before it is wanted:
 * the order's own estimate, else the site's default (clampPrepMinutes), never before now. An asap
 * order fires now.
 */
export function upFireAt(customer: any, conn: any): string | null {
  const want = Date.parse(customer?.scheduledFor || '');
  if (!Number.isFinite(want)) return null;
  const est = Number(customer?.prepTime?.estimated);
  const mins = clampPrepMinutes(est > 0 ? est : conn?.default_prep_minutes);
  return new Date(Math.max(nowMs(), want - mins * 60_000)).toISOString();
}

const rank = (s: unknown) => (str(s) in STATUS_RANK ? STATUS_RANK[str(s)] : -1);

/** Void the booked sale of an order (a platform cancel, or an edited order's old ref). Best effort. */
export async function voidUpSale(sb: any, loc: string, ref: string) {
  const id = channelCheckId({ source: UP_SOURCE, ref, customer: { provider: UP_PROVIDER } });
  if (!id) return;
  try {
    await sb.from('closed_checks').update({ status: 'voided' }).eq('id', id).eq('location_id', loc).eq('source', UP_SOURCE).eq('status', 'paid');
  } catch { /* never fails the order on this */ }
}

/** The cancel alert in the activity feed (the POS shows its own red card from the queue row). */
export async function raiseCancelAlert(sb: any, loc: string, ref: string, channelName: string, code: string | null, reason: string | null) {
  try {
    await sb.from('activity_events').insert({
      location_id: loc, kind: 'ops', severity: 'urgent',
      title: `${channelName} cancelled order ${code || ref}`,
      body: `${channelName} cancelled this order${reason ? `: ${reason}` : ''}. Do not make it. If it is made already, keep it aside.`,
      ref_type: 'order', ref_id: ref,
    });
  } catch { /* the queue row still shows the cancel */ }
}

/**
 * Ingest one UrbanPiper order_placed payload. Idempotent: a repeat keeps the order's progress at
 * the POS (a platform cancel or a later platform state only moves it forward). Returns what it did.
 */
export async function ingestUpOrder(sb: any, conn: any, payload: any): Promise<{ ref: string; isNew: boolean; status: string; voided: string | null }> {
  const loc = String(conn.location_id);
  const facts = await venueFacts(sb, loc);
  const maps = await loadRefMaps(sb, loc);
  const mapped = upOrderToQueueRow(payload, {
    locationId: loc, timeZone: facts.timeZone, phoneRegion: phoneRegionFromCurrency(facts.currency),
    platformAccepts: platformAcceptsFor(conn),
    autoAccept: autoAcceptFor(conn),
    defaultPrepMinutes: conn.default_prep_minutes,
  });
  const row = rowToVenueIds(mapped.row, maps);
  const link = mapped.link;
  const ref = row.ref;
  if (!link.up_order_id) throw new Error('order_placed with no order id');

  const { data: existingRow } = await sb.from('order_queue').select('ref, status, customer').eq('location_id', loc).eq('ref', ref).maybeSingle();
  const { data: existingLink } = await sb.from('urbanpiper_order_links').select('*').eq('ref', ref).maybeSingle();

  // The queue status. A relay may come again (UrbanPiper retries, or re-sends after its circuit
  // breaker) with a later state. On an existing row only a cancel, an acceptance (new to prep) and
  // the platform's own finish (Completed, or Dispatched by the platform's rider: collected) move it,
  // forward only. A NEW row arriving late in its life (review fault 8) starts where the platform is:
  // Food Ready -> ready, Dispatched or Completed -> collected, so a finished order is never sent to
  // the kitchen again; Acknowledged or Confirmed -> prep.
  const incoming = upStateToQueue(link.up_state) || 'received';
  const accepted = row.status === 'prep' || (incoming !== 'received' && incoming !== 'cancelled');
  const finished = platformFinished(link.up_state, link.delivery_type);
  let status: string;
  if (existingRow) {
    if (incoming === 'cancelled') status = nextQueueStatus(existingRow.status, 'cancelled');
    else if (finished) status = nextQueueStatus(existingRow.status, 'collected');
    else if (existingRow.status === 'received' && accepted) status = 'prep';
    else status = existingRow.status;
  } else if (incoming === 'cancelled') status = 'cancelled';
  else if (incoming === 'ready' || incoming === 'collected') status = incoming === 'collected' && !finished ? 'ready' : incoming;
  else status = accepted ? 'prep' : 'received';
  // keep the POS's own notes on the customer block of an existing row (rider, replacedBy, ...)
  const customer = existingRow?.customer && typeof existingRow.customer === 'object'
    ? { ...existingRow.customer, ...row.customer }
    : row.customer;

  const { error: qErr } = await sb.from('order_queue').upsert(queuePayload({ ...row, customer, status }, !existingRow, existingRow ? null : upFireAt(customer, conn)), { onConflict: 'location_id,ref' });
  if (qErr) throw new Error(`order_queue could not be written: ${qErr.message || qErr}`);

  const keepState = existingLink && rank(existingLink.up_state) > rank(link.up_state) ? existingLink.up_state : link.up_state;
  const { error: lErr } = await sb.from('urbanpiper_order_links').upsert({
    ...link,
    up_order_id: String(link.up_order_id),
    up_store_id: link.up_store_id != null ? String(link.up_store_id) : null,
    biz_id: link.biz_id != null ? String(link.biz_id) : (conn.biz_id ?? null),
    up_state: keepState,
    last_state_at: existingLink?.last_state_at && keepState === existingLink.up_state ? existingLink.last_state_at : nowIso(),
    updated_at: nowIso(),
  }, { onConflict: 'ref' });
  if (lErr) throw new Error(`urbanpiper_order_links could not be written: ${lErr.message || lErr}`);

  // a cancelled order never keeps a booked sale, whatever the row said before (review fault 1)
  if (status === 'cancelled') await voidUpSale(sb, loc, ref);

  // An edited order: the platform sends the new order with modified_from. The old one is replaced.
  let voided: string | null = null;
  if (mapped.voidRef && mapped.voidRef !== ref) {
    voided = mapped.voidRef;
    const { data: old } = await sb.from('order_queue').select('ref, status, customer').eq('location_id', loc).eq('ref', voided).maybeSingle();
    if (old) {
      // replacedBy first, then the cancel: the POS sees an edit, never a red cancel
      if (old.customer?.replacedBy !== ref) await sb.from('order_queue').update({ customer: { ...(old.customer || {}), replacedBy: ref } }).eq('location_id', loc).eq('ref', voided);
      if (old.status !== 'cancelled') await sb.from('order_queue').update({ status: 'cancelled' }).eq('location_id', loc).eq('ref', voided);
    }
    await voidUpSale(sb, loc, voided);
    await sb.from('urbanpiper_order_links').update({ up_state: 'Cancelled', last_state_at: nowIso(), updated_at: nowIso() }).eq('ref', voided);
  }

  // CRM, first sight only (a repeat relay never counts a second visit). Best effort.
  if (!existingRow) {
    try {
      await upsertUpCustomer(sb, loc, row, { countOrder: status !== 'cancelled' });
    } catch (e) {
      console.warn('[urbanpiper] customer upsert failed:', errText(e));
    }
  }
  try { await patchConnection(sb, loc, { last_order_at: nowIso(), last_event_at: nowIso() }); } catch { /* non fatal */ }
  return { ref, isNew: !existingRow, status, voided };
}

/**
 * order_status_update: the platform's state on the link (forward only, Cancelled always), and on the
 * queue row what the POS must act on:
 *   Cancelled             the row is cancelled and its sale voided (always, even when the row is
 *                         gone or already cancelled: review fault 1), the cancel alert raised. An
 *                         edit (modified_to) sets customer.replacedBy first and raises no alert.
 *   Acknowledged/Confirmed on a row the POS still shows as new: to prep (accepted on the platform).
 *   Completed, or Dispatched by the platform's rider: collected (forward only).
 * customer.upState always carries the platform's words.
 */
export async function applyUpStatus(sb: any, parsed: any): Promise<{ ref: string; status: string | null; alert: boolean }> {
  const ref = parsed.ref;
  if (!ref) throw new Error('order_status_update with no order id');
  const { data: link } = await sb.from('urbanpiper_order_links').select('*').eq('ref', ref).maybeSingle();
  if (!link) throw new Error(`no order ${ref} yet`);   // the order may still be on its way: retried
  const loc = String(link.location_id);
  const newState = str(parsed.newState);
  if (newState && (rank(newState) > rank(link.up_state) || newState === 'Cancelled')) {
    await sb.from('urbanpiper_order_links').update({ up_state: newState, last_state_at: nowIso(), updated_at: nowIso() }).eq('ref', ref);
  }
  const cancel = parsed.queueStatus === 'cancelled';
  if (cancel) await voidUpSale(sb, loc, ref);
  const { data: row } = await sb.from('order_queue').select('ref, status, customer').eq('location_id', loc).eq('ref', ref).maybeSingle();
  if (!row) return { ref, status: null, alert: false };
  const edit = !!(parsed.modifiedTo || parsed.isModified);
  const words = { upState: newState || row.customer?.upState || null };
  if (cancel) {
    if (row.status === 'cancelled') return { ref, status: 'cancelled', alert: false };
    const customer = { ...(row.customer || {}), ...words, ...(parsed.message ? { cancelReason: String(parsed.message).slice(0, 200) } : {}) };
    if (parsed.modifiedTo) {
      // the new ref first, then the cancel: the POS shows "Replaced by order X", never a red cancel
      await sb.from('order_queue').update({ customer: { ...customer, replacedBy: parsed.modifiedTo } }).eq('location_id', loc).eq('ref', ref);
      await sb.from('order_queue').update({ status: 'cancelled' }).eq('location_id', loc).eq('ref', ref);
    } else if (parsed.isModified) {
      // changed on the app with no new order named: customer.modified first, then the cancel, so the
      // POS says "This order was changed on the app", never a red cancel alert
      await sb.from('order_queue').update({ customer: { ...customer, modified: true } }).eq('location_id', loc).eq('ref', ref);
      await sb.from('order_queue').update({ status: 'cancelled' }).eq('location_id', loc).eq('ref', ref);
    } else {
      await sb.from('order_queue').update({ status: 'cancelled', customer }).eq('location_id', loc).eq('ref', ref);
    }
    let alert = false;
    if (!edit && str(link.pushed_status) !== 'Cancelled') {
      alert = true;
      await raiseCancelAlert(sb, loc, ref, link.channel_name || 'The delivery app', row.customer?.collectionCode || null, parsed.message || null);
    }
    return { ref, status: 'cancelled', alert };
  }
  let status = row.status;
  if (platformFinished(newState, link.delivery_type)) status = nextQueueStatus(row.status, 'collected');
  else if (parsed.queueStatus === 'prep' && row.status === 'received') status = 'prep';
  const customer = { ...(row.customer || {}), ...words, ...(status === 'prep' && row.status === 'received' ? { platformAccepted: true } : {}) };
  if (status !== row.status || customer.upState !== row.customer?.upState) {
    await sb.from('order_queue').update({ ...(status !== row.status ? { status } : {}), customer }).eq('location_id', loc).eq('ref', ref);
  }
  return { ref, status, alert: false };
}

/** rider_status_update: the rider on the link and on the order card (customer.rider). */
export async function applyUpRider(sb: any, parsed: any) {
  const ref = parsed.ref;
  if (!ref) throw new Error('rider_status_update with no order id');
  const { data: link } = await sb.from('urbanpiper_order_links').select('ref, location_id').eq('ref', ref).maybeSingle();
  if (!link) throw new Error(`no order ${ref} yet`);
  const rider = { state: parsed.state || null, name: parsed.rider?.name || null, phone: parsed.rider?.phone || null, at: parsed.lastAt ? new Date(parsed.lastAt).toISOString() : nowIso() };
  await sb.from('urbanpiper_order_links').update({ rider: { ...rider, mode: parsed.mode || null }, updated_at: nowIso() }).eq('ref', ref);
  const { data: row } = await sb.from('order_queue').select('customer').eq('location_id', link.location_id).eq('ref', ref).maybeSingle();
  if (row) await sb.from('order_queue').update({ customer: { ...(row.customer || {}), rider } }).eq('location_id', link.location_id).eq('ref', ref);
}

// -- CRM ----------------------------------------------------------------------
// The rules of hubrise-ingest upsertChannelCustomer (fill blanks only, phone match key in the venue's
// region, consent only granted, never withdrawn), with UrbanPiper's own source and stand in name. A
// separate copy so HubRise keeps working exactly as it does.

export async function upsertUpCustomer(sb: any, loc: string, row: any, opts?: { countOrder?: boolean }) {
  const c = row?.customer || {};
  const sentPhone = String(c.phone || '').trim();
  const email = String(c.email || '').trim().toLowerCase().slice(0, 200);
  if (!sentPhone && !email) return;
  const { data: venue } = await sb.from('locations').select('org_id, currency').eq('id', loc).maybeSingle();
  const orgId = venue?.org_id;
  if (!orgId) return;
  const region = phoneRegionFromCurrency(venue?.currency);
  const phone = sentPhone ? (phoneMatchKey(sentPhone, region) || '') : '';
  if (!phone && !email) return;
  const channel = String(c.channel || 'Delivery app');
  const rawName = String(c.name || '').trim();
  const name = rawName && !isUpPlaceholderName(rawName, channel) ? rawName.slice(0, 120) : null;
  const phoneRaw = phone ? String(c.phoneRaw || sentPhone).slice(0, 40) : null;
  const source = `urbanpiper:${channel}`;
  const nowAt = nowIso();
  const COLS = 'id, name, email, phone, source, sources';
  let existing: any = null;
  if (phone) {
    const { data } = await readCustomerByPhone(sb, { orgId, phone, typed: String(c.phoneRaw || ''), region, cols: COLS });
    existing = data || null;
  }
  if (!existing && email) {
    const { data } = await sb.from('customers').select(COLS).eq('org_id', orgId).ilike('email', exactIlike(email)).is('deleted_at', null).maybeSingle();
    existing = data || null;
  }
  let customerId: string | null = null;
  if (existing) {
    const patch: Record<string, unknown> = { updated_at: nowAt };
    if (name && !existing.name) patch.name = name;
    if (email && !existing.email) patch.email = email;
    if (phone && !existing.phone) { patch.phone = phone; patch.phone_raw = phoneRaw; }
    const sources: string[] = Array.isArray(existing.sources) ? existing.sources : [];
    if (!sources.includes(source)) patch.sources = [...sources, source];
    if (!existing.source) patch.source = source;
    const { error } = await sb.from('customers').update(patch).eq('id', existing.id);
    if (error) return;
    customerId = existing.id;
  } else {
    const { data: ins, error } = await sb.from('customers').insert({
      org_id: orgId, phone: phone || null, phone_raw: phoneRaw, email: email || null,
      name: name || '', source, sources: [source], marketing_opt_in: false, marketing_opt_in_at: null,
    }).select('id').single();
    if (error) return;
    customerId = ins?.id || null;
  }
  if (!customerId || opts?.countOrder === false) return;
  try {
    const total = Number(row.total) || 0;
    const { data: cl } = await sb.from('customer_locations').select('visit_count, lifetime_revenue').eq('customer_id', customerId).eq('location_id', loc).maybeSingle();
    if (cl) {
      await sb.from('customer_locations').update({ visit_count: (Number(cl.visit_count) || 0) + 1, lifetime_revenue: (Number(cl.lifetime_revenue) || 0) + total, last_visit_at: nowAt })
        .eq('customer_id', customerId).eq('location_id', loc);
    } else {
      await sb.from('customer_locations').insert({ customer_id: customerId, location_id: loc, visit_count: 1, lifetime_revenue: total, first_visit_at: nowAt, last_visit_at: nowAt });
    }
    await sb.from('customer_orders').insert({
      customer_id: customerId, location_id: loc, closed_check_id: row.ref || null, ordered_at: row.created_at || nowAt,
      total, channel: source, item_summary: (row.items || []).map((i: any) => ({ name: i.name, qty: i.qty, price: i.price })),
    });
  } catch (e) {
    console.warn('[urbanpiper] visit attribution failed:', errText(e));
  }
}

/** The queue ref for an UrbanPiper order id (re-exported for the functions). */
export { upRef };

/**
 * db.js — Supabase data layer
 *
 * Each function wraps a Supabase query and returns { data, error }.
 * Called by store actions and React components.
 * When supabase is null (mock mode), returns { data: null, error }.
 *
 * All queries are scoped to a location_id for multi-tenancy.
 */

import { supabase, isMock, getLocationId, getActiveLocationSync, getResolvedLocationIdSync, isBackOfficeMode, sendDeviceHeartbeat } from './supabase';
import { normaliseCheckStatus } from './voidRules.js';
import { readAllPagesResult, progressSum, isTooManyRows, rowBudget, pinnedEnd, CHECK_MAX_PAGES, CHECK_ROWS_ON_SCREEN, TICKET_MAX_PAGES } from './pagedRead.js';
import { kitchenTicketQueueItem, isDuplicateTicketError } from './kds/kdsTicketReplay';
import { carryVerbatim, carryResendOnly, nameColumnsFor, remapPricingMenus, remapForPeer, propagatedFields, resendFields, isMasterRow, peerSuffixOf, RESEND_ONLY_FIELDS, fieldOf } from './shareCopy';
import { missingMasters, splitHeldByName, runBulkScope } from './bulkScope';
import { copiesNeedingMasterRate } from './venueTaxRates';
import { saveCopyTaxRates } from './bulkTax';
import { readAllRows } from './venueMenuRead';
import { reportWriteRefused } from './deviceLink';
import { scheduleMenuTranslate } from './menuTranslateTrigger';
import { logActivity } from './activity';
import { VERSION } from './version';
import { getTodayStartFallback } from './locationTime';
import { isTrainingMode } from './trainingMode';
import { reportSave } from './saveHealth';
import { closedCheckRow } from './closedCheckRow';
import { closedCheckRefundFields, closedCheckTaxFields } from './closedCheckRefundFields';
import { withTimeout } from './withTimeout';
import { describeMenuChange } from './menuDiff';
import { money } from './currency';
import { categoryImageField, categoryPhotoUrl, checkPhotoFile, categoryPhotoPath, peerPhotoTargets, isMissingImageColumn } from './categoryPhoto';
import { isMissingItemCodeColumn, isDuplicateItemCodeError } from './itemCode';
import { menuItemRow } from './menuItemWrite';
import { insertRowOnce, deleteRowChecked, updateScopeChecked } from './menuRowWrite';
import { itemInsertRetry } from './menuWriters';
import { decideWholeSave } from './threeWayMerge';
import { peerMenuPlan } from './menuMembership';
import { resolveSoldAlone, inNameRule, itemDisplayName, shareCopyNameCheck, shareNameWords } from './menuRules';
import { saveTableChecked, openOrdersFor, readFloorPlan } from './tablePlanDb';
import { saveSectionsChecked } from './sectionPlan';
import { mustChangeRow } from './rowWrites';
import { patchPendingCheck } from '../sync/DataSafe';
import { cleanDiscountKind, isMissingKindColumn } from './discountKinds.js';
import { readManagedAt, gateFor } from './msm/msmManaged.js';
import { comboHasSteps, COMBO_WORDS } from './combo.js';
import { activeText } from './venueWords.js';   // 5.12.313: UK and US words

// 27 Sep 2026: the venue a Back Office menu, modifier group or discount write falls back to when
// the caller passes none: the one THIS tab resolved (the same rule as store/index.js tabVenue).
// rpos-bo-location (getActiveLocationSync) is shared by every tab of the browser, so a venue
// switch in another Back Office tab used to send this tab's writes to that venue. Tills and every
// other surface keep getActiveLocationSync, unchanged.
const tabVenue = () => (isBackOfficeMode() && getResolvedLocationIdSync()) || getActiveLocationSync();

// ── Order number generation ──────────────────────────────────────────────────
// The order number is the order's IDENTITY: unique per location and unlimited.
// R1, R2, ... R1247 — it never wraps. The two-digit form staff call across a
// collection counter ("order 47") is a DISPLAY convenience only — see
// shortOrderRef below. Never store or match on the short form.
//
// Primary path: server-side SQL function next_order_number(p_location_id) — atomic
// via INSERT ON CONFLICT on the location_order_counters row. Returns 'R<n>'.
//
// Fallback path: a per-device counter persisted to localStorage, used only when
// the RPC is unreachable. It is monotonic, but it is NOT coordinated between
// devices: two tills minting while offline at the same location can still land
// on the same number, and the queue key is (location_id, ref), so the second
// order would upsert over the first. That cannot be fixed on the client, so
// every use is logged loudly rather than disguised.
let _localCounterMemo = null;
function _readLocalCounter() {
  if (_localCounterMemo != null) return _localCounterMemo;
  try {
    const v = parseInt(localStorage.getItem('rpos-order-counter-fallback') || '0', 10);
    _localCounterMemo = isNaN(v) ? 0 : v;
  } catch (e) { _localCounterMemo = 0; void e; }
  return _localCounterMemo;
}
function _bumpLocalCounter() {
  const cur = _readLocalCounter();
  // Monotonic. The old `(cur % 99) + 1` wrap is what made the number a reused
  // label instead of an identity — 185 closed checks share 99 refs because of it.
  const next = cur + 1;
  _localCounterMemo = next;
  try { localStorage.setItem('rpos-order-counter-fallback', String(next)); } catch (e) { void e; }
  console.error('[getNextOrderRef] MINTED LOCALLY (R' + next + ') — this number is unique to THIS device only. Another device at the same location can mint it too, and the second order would overwrite the first. Fix the next_order_number RPC / connectivity.');
  return next;
}

export const getNextOrderRef = async (locationId = null) => {
  if (!locationId || locationId === 'loc-demo') {
    try { locationId = await getLocationId(); } catch (e) { void e; }
  }
  // Primary path — server function. Atomic across all devices at the location.
  if (!isMock && supabase && locationId && locationId !== 'loc-demo') {
    try {
      const { data, error } = await supabase.rpc('next_order_number', {
        p_location_id: locationId,
      });
      if (!error && typeof data === 'string' && data.startsWith('R')) {
        return data;
      }
      if (error) {
        console.warn('[getNextOrderRef] RPC next_order_number failed:', error.message, '— using local fallback.');
      }
    } catch (e) {
      console.warn('[getNextOrderRef] RPC threw:', e?.message, '— using local fallback');
    }
  }
  // Fallback path — see the section header. Last resort only; _bumpLocalCounter logs.
  return 'R' + _bumpLocalCounter();
};

// Synchronous variant for callers that can't go async without major refactoring
// (recordClosedCheck, recordWalkInClosed, recordWalkInClosedCheck — called from
// React handlers that read store state immediately after, so awaiting inside them
// breaks the read-after-write timing). No DB call, so it ALWAYS takes the local
// fallback and always logs — every caller of this is a device-local number.
// Moving these callers to async getNextOrderRef is the real fix and is out of
// scope here.
// ── The lease ────────────────────────────────────────────────────────────────
// The synchronous callers (recordClosedCheck, walk-ins, MPOS, bar tabs) cannot await
// mid-handler — they read store state immediately after and an await breaks that
// read-after-write ordering. But minting locally is what let two tills at one venue
// land on the same number.
//
// So the device LEASES a contiguous block from the server up front and hands numbers
// out synchronously from it. One round trip per block instead of per order, and no two
// devices can ever be inside the same block — reserve_order_numbers bumps the shared
// counter by the block size under the same row lock next_order_number uses.
//
// The block is deliberately NOT persisted. A reload abandons whatever is left of it,
// which costs a few unused numbers and guarantees a device can never replay a block it
// already spent. Gaps in the sequence are free; collisions are not.
const LEASE_SIZE = 25;
const LEASE_REFILL_AT = 5;      // top up before it runs dry, so a busy service never stalls
let _leased = [];               // numbers still available to hand out
let _leaseInFlight = false;

async function _refillLease(locationId = null) {
  if (_leaseInFlight || isMock || !supabase) return;
  _leaseInFlight = true;
  try {
    if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
    if (!locationId || locationId === 'loc-demo') return;
    const { data, error } = await supabase.rpc('reserve_order_numbers', {
      p_location_id: locationId, p_count: LEASE_SIZE,
    });
    if (error || typeof data !== 'number') {
      console.warn('[orderRef] lease failed:', error?.message || 'unexpected reply', '— falling back to the local counter until it recovers.');
      return;
    }
    for (let i = 0; i < LEASE_SIZE; i++) _leased.push(data + i);
  } catch (e) {
    console.warn('[orderRef] lease threw:', e?.message || e);
  } finally {
    _leaseInFlight = false;
  }
}

/** Warm the first block at boot so the very first sale of the day is server-numbered. */
export function primeOrderRefLease(locationId = null) {
  return _refillLease(locationId);
}

export function getNextOrderRefLocal() {
  // Top up in the background before the block runs out. Not awaited: the whole point
  // of the lease is that this function stays synchronous.
  if (_leased.length <= LEASE_REFILL_AT) { void _refillLease(); }
  if (_leased.length) return 'R' + _leased.shift();
  // Nothing leased — genuinely offline, or the RPC is unreachable. _bumpLocalCounter
  // logs loudly; see the note above it for why this number is only unique to this device.
  return 'R' + _bumpLocalCounter();
}

/**
 * Display-only short form of an order ref: the last two digits of the numeric
 * part. 'R1247' → '47', 'R7' → '7'. This is the number staff call across a
 * collection counter; it is NOT an identity and must never be written or matched.
 *
 * Channel refs (HR-/OL-/CA-/TAB-…) and anything else unparseable come back
 * UNCHANGED — a wrong-but-long number is recoverable, a blank one at the counter
 * is not, so this never returns an empty string.
 */
export function shortOrderRef(ref) {
  if (typeof ref !== 'string') return ref;
  const m = /^R(\d+)$/.exec(ref);
  if (!m) return ref;
  return m[1].length > 2 ? m[1].slice(-2) : m[1];
}

// ── Menu ──────────────────────────────────────────────────────────────────────
export const fetchMenus = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  return supabase.from('menus').select('*').eq('location_id', locationId).order('sort_order');
};

export const fetchMenuCategories = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  // v5.5.950: deterministic tie-break. sort_order ties (legacy rows created with a
  // GLOBAL counter, or two siblings renumbered to 0 on different levels) let Postgres
  // return them in ANY order per query — the category tree visibly shuffled between
  // loads ("each time I upload the order moves around").
  return supabase.from('menu_categories').select('*').eq('location_id', locationId).order('sort_order').order('label').order('id');
};

// ── Menus and categories: no writers here any more (27 Sep 2026) ───────────────
// upsertMenu and upsertMenuCategory were Push to POS's writers: every push wrote every menu
// and category from the Back Office tab's memory. Peter, 27 Sep 2026: "I archived choc
// babychino but its still on the menu board". A push from a tab loaded before another
// window's changes put its old copy back over them. The push now writes no menu rows at all
// (it reads the menu fresh and sends the tills what the database holds). A creation the
// database never received is listed and saved INSERT ONLY by the store (saveUnsavedMenuRows),
// and every edit is a compare and set of the columns it changed (lib/menuWriters.js).
// v5.9.22's rules live on there: menus before the categories that name them (the serial
// chain), and a category is kept without its menu link rather than lost over it
// (menuWriters.categoryMenuLinkRetry).


export const fetchMenuItems = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  return supabase
    .from('menu_items')
    .select('*')
    .eq('location_id', locationId)
    .eq('archived', false)
    .order('sort_order').order('id');   // v5.11.111: creation order breaks a tie, like online
};

/**
 * The ARCHIVED rows for a venue (24 Sep 2026). Back Office loads menu_items with
 * archived=false (fetchMenuItems), so the Archived view only ever showed what
 * had been archived since the page opened. Peter: "I have defo archived
 * products but there is only one there". Barnsley had 153 in the database.
 */
export const fetchArchivedMenuItems = async (locationId = null) => {
  if (isMock || !supabase) return { data: [], error: null };
  if (!locationId || locationId === 'loc-demo') locationId = tabVenue() || await getLocationId();
  if (!locationId) return { data: [], error: null };
  return supabase.from('menu_items').select('*').eq('location_id', locationId).eq('archived', true).order('updated_at', { ascending: false });
};

/**
 * Save a NEW menu item: an INSERT that never overwrites (27 Sep 2026).
 *
 * This was upsertMenuItem, which built the whole row from memory and overwrote every column,
 * archived included (`archived ?? false`). Peter, 27 Sep 2026: "I archived choc babychino but
 * its still on the menu board": Push to POS ran it for every product from a Back Office tab
 * loaded before the archive, and put the product back. Edits now go through the store's
 * writer (lib/menuWriters.js: only the changed columns, compare and set on updated_at). This
 * is for rows the database does not have yet (SyncBridge's local only items): an id that
 * exists is left exactly as it is, and the result says so (outcome 'exists').
 * The column mapping is lib/menuItemWrite.js menuItemRow, the one every writer uses; the
 * v5.8.100 item code rule stands (a code the database refuses is dropped and the rest saved).
 * Resolves { ok, outcome, row?, error? }.
 */
export const insertMenuItem = async (item, locationId = null) => {
  if (isMock) return { ok: true, outcome: 'noop' };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { ok: false, outcome: 'error', error: new Error('No location') };
  if (!item?.id) return { ok: false, outcome: 'error', error: new Error('No item id') };
  const r = await insertRowOnce({
    client: supabase, table: 'menu_items',
    row: { ...menuItemRow(item), id: item.id, location_id: locationId },
    retryWithout: itemInsertRetry,
  });
  if (r.outcome === 'created') scheduleMenuTranslate(locationId);   // kiosk translations follow the English (v5.8.82)
  reportSave('item', r.outcome === 'error' ? r.error : null);   // v5.5.951; an existing row is not a failure
  return r;
};

// v5.5.801: an archive or restore flips ONLY the archived flag. The two helpers that did it
// here (archiveMenuItem, setMenuItemArchived) had no callers and no row count check; they
// were deleted on 27 Sep 2026. The one archive is the store's archiveMenuItem (a narrow
// update scoped to the venue, 0 rows is a failure, run in the product's save queue).

// ── Modifier groups ───────────────────────────────────────────────────────────
// v5.5.834: modifier_groups was the ONLY table in the app written by raw fetch()
// instead of the authenticated Supabase client — and both writers sent the ANON
// KEY as the bearer token. 20260713f_rls_lock_modifier_group_writes.sql (13 Jul)
// gates every INSERT/UPDATE/DELETE on pos_can_access(location_id), which needs
// auth.uid(); the anon key produces no session, so auth.uid() is NULL and every
// write 403'd. SELECT survived (its policy is `true`), which is why groups looked
// saved and then "reverted" on refresh instead of erroring. Route both writes
// through the authenticated client like every other writer in this file.
export const upsertModifierGroup = async (group, locationId = null) => {
  if (isMock) return { data: null, error: null };
  // THE loc-demo TRAP: modifier_groups.location_id is `text NOT NULL default
  // 'loc-demo'`, so omitting it does NOT fail — the row silently lands on
  // 'loc-demo' and is invisible to every real venue. 'loc-demo' is also truthy,
  // so both checks below must test the literal as well as null/undefined/''.
  if (!locationId || locationId === 'loc-demo') locationId = tabVenue() || await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  // COLUMN NOTES (schema read from the live DB, 21 Jul 2026 — this table predates
  // the migrations folder so there is no CREATE TABLE in the repo to check):
  //   • There is NO `updated_at` column. Do not add one to this payload
  //     speculatively — PostgREST rejects the whole upsert with PGRST204.
  //   • The table carries BOTH `min`/`max` AND a legacy `min_select`/`max_select`
  //     pair. Only `min`/`max` are written here and only `min`/`max` are read by
  //     SyncBridge, which is the pre-existing behaviour — the `_select` pair is
  //     dead and is deliberately left untouched (tech debt, not a hotfix job).
  const row = {
    id:             group.id,
    location_id:    locationId,
    name:           group.name,
    min:            group.min ?? 0,
    max:            group.max ?? 1,
    selection_type: group.selectionType ?? group.selection_type ?? 'single',
    options:        group.options || [],
    sort_order:     group.sortOrder ?? group.sort_order ?? 0,
  };
  const result = await supabase.from('modifier_groups').upsert(row, { onConflict: 'id' });
  if (!result.error) scheduleMenuTranslate(locationId);   // kiosk translations follow the English (v5.8.82)
  reportSave('modifier group', result.error);   // v5.5.951
  return result;
};

export const deleteModifierGroup = async (id, locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = tabVenue() || await getLocationId();
  // v5.5.834: refuse an unscoped delete. The old raw fetch filtered on id ALONE
  // (`?id=eq.<id>`) — a cross-tenant hazard the moment two venues share a group id.
  // Same loc-demo trap as the upsert: the literal must be rejected, not just null.
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  // 27 Sep 2026: a delete the database refused (0 rows, the group still there) is a failure,
  // never a success: the caller puts the group back and says so.
  const r = await deleteRowChecked({ client: supabase, table: 'modifier_groups', id, locationId });
  if (!r.ok) console.error('[DB] modifier_groups delete failed:', r.error?.message, 'group:', id);
  return { data: null, error: r.ok ? null : r.error };
};

// ── Floor plan ────────────────────────────────────────────────────────────────
export const fetchFloorPlan = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  const [tables, sections] = await Promise.all([
    supabase.from('floor_tables').select('*').eq('location_id', locationId).order('sort_order'),
    supabase.from('sections').select('*').eq('location_id', locationId).order('sort_order'),
  ]);
  return { data: { tables: tables.data, sections: sections.data }, error: tables.error || sections.error };
};

export const upsertFloorTable = async (table, locationId = null) => {
  if (isMock) return { data: null, error: null };
  // v5.9.4: a blind upsert can put back a deleted table or an old name. Back Office writes go
  // through saveFloorTableChecked (compare-and-set); this refuses a retired table outright.
  if (table?.planRemoved || table?.parentId) return { data: null, error: new Error('Refusing to write a table that is not on the plan') };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  // v5.5.2: cross-location guard. Floor_tables PK is `id` alone, so an upsert with the same
  // id silently rewrites location_id — moving a row from Loc A to Loc B. This caused real data
  // corruption when the BO read tables for one location but its getLocationId() resolved to a
  // different location (see BackOfficeApp v5.5.2 fix). Belt + suspenders: a table object that
  // was hydrated from DB carries its source location_id (stamped in useSupabaseInit /
  // SyncBridge / applyConfigUpdate as table.locationId). If we're about to upsert that same id
  // to a DIFFERENT location, refuse. Pure in-memory check — runs on every drag mousemove
  // without hitting the DB.
  if (table.locationId && table.locationId !== locationId) {
    const msg = `[DB] floor_tables: refusing to move table ${table.id} from ${table.locationId} to ${locationId} — would corrupt the source location's plan. The BO is reading and writing different locations; check that BackOfficeApp respects the rpos-bo-location override.`;
    console.error(msg);
    return { data: null, error: new Error(msg) };
  }
  // v4.6.5 Bug 6: floor_tables columns are (id, location_id, label, x, y, w, h, shape,
  // max_covers, section, sort_order). Client state carries camelCase (maxCovers) plus
  // runtime-only fields (status, session, firedCourses, sentAt, reservation). PostgREST
  // rejects unknown columns, so every add/update was silently failing and the floor plan
  // never persisted (B8 was a pre-existing row). Pick only real columns and rename.
  const row = {
    id: table.id,
    location_id: locationId,
    label: table.label,
    x: table.x ?? 0,
    y: table.y ?? 0,
    w: table.w ?? 80,
    h: table.h ?? 80,
    shape: table.shape ?? 'rect',
    max_covers: table.max_covers ?? table.maxCovers ?? 4,
    section: table.section ?? null,
    sort_order: table.sort_order ?? table.sortOrder ?? 0,
  };
  const result = await supabase.from('floor_tables').upsert(row, { onConflict: 'id' });
  if (result.error) console.error('[DB] floor_tables upsert failed:', result.error.message, 'table:', table.id, 'location:', locationId);
  return result;
};

export const deleteFloorTable = async (id, locationId = null) => {
  if (isMock) return { data: null, error: null };
  // v5.5.2: scope deletes to the current location. Without this, a stray click on a leaked
  // cross-location table in the BO canvas could delete the row from the OTHER location's
  // floor plan. The cross-location render filter in FloorPlanBuilder should prevent this
  // from being reachable, but defense in depth.
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  let q = supabase.from('floor_tables').delete().eq('id', id);
  if (locationId && locationId !== 'loc-demo') q = q.eq('location_id', locationId);
  return q;
};

// ── Table plan (a delete is an explicit marker, edits are compare-and-set, see lib/tablePlan.js) ──
// floor_table_tombstones: 20260918_OPS_floor_table_tombstones.sql. floor_tables.updated_at, the
// server-set deleted_at and floor_plan_read(): 20260918b_OPS_floor_tables_server_time.sql. Until
// Peter runs them every helper here falls back (missing table, column or function reads as
// "not there yet") and the app keeps working on the machine's observation order instead.
const TOMBSTONE_ABSENT = ['42P01', 'PGRST205', 'PGRST202', 'PGRST204'];
const isAbsentTable = (err) => !!err && (TOMBSTONE_ABSENT.includes(err.code)
  || (/floor_table_tombstones/.test(String(err.message || '')) && /does not exist|schema cache/i.test(String(err.message || ''))));

const resolveLoc = async (locationId) => {
  if (!locationId || locationId === 'loc-demo') {
    try { locationId = getActiveLocationSync() || await getLocationId(); } catch { locationId = null; }
  }
  return (!locationId || locationId === 'loc-demo') ? null : locationId;
};

/**
 * The floor plan WITH its version: { tables, sections, srvReadAt }. srvReadAt is the highest
 * updated_at the read saw (floor_plan_read), 0 before migration 20260918b (plain select). It is
 * for diagnosis only: no table is ever removed or blocked by a server time (tablePlan.admits).
 * `tables` is null when the read failed: absence in a failed read never removes a table.
 * A missing floor_plan_read is retried after a while (tablePlanDb.readFloorPlan), never latched
 * for the life of the page.
 */
export const fetchFloorPlanVersioned = async (locationId = null) => {
  if (isMock || !supabase) return { data: null, error: null };
  locationId = await resolveLoc(locationId);
  if (!locationId) return { data: null, error: new Error('No location') };
  const sectionsP = Promise.resolve(supabase.from('sections').select('*').eq('location_id', locationId).order('sort_order'))
    .catch(e => ({ data: null, error: e }));
  const { tables, srvReadAt, error } = await readFloorPlan(supabase, locationId);
  const s = await sectionsP;
  return { data: { tables, sections: s.data || null, srvReadAt }, error: error || s.error || null };
};

export const fetchTableTombstones = async (locationId) => {
  if (isMock || !supabase || !locationId || locationId === 'loc-demo') return { data: null, error: null };
  // Newest first, capped. No date filter: that would compare with this device's clock.
  const res = await supabase.from('floor_table_tombstones')
    .select('table_id, deleted_at, label').eq('location_id', locationId)
    .order('deleted_at', { ascending: false }).limit(2000);
  if (res.error) return { data: null, error: res.error, missing: isAbsentTable(res.error) };
  return { data: res.data || [], error: null };
};

// Record a delete. deleted_at is NOT sent: the database sets it (the 20260918 trigger, on insert
// AND on the upsert of a repeat delete), and the value it chose is read back for this machine.
export const insertTableTombstone = async (locationId, tableId, label = null) => {
  if (isMock || !supabase || !locationId || locationId === 'loc-demo' || !tableId) return { error: null, row: null };
  const res = await supabase.from('floor_table_tombstones').upsert(
    { location_id: locationId, table_id: tableId, label },
    { onConflict: 'location_id,table_id' }).select('table_id, deleted_at');
  if (res.error && !isAbsentTable(res.error)) console.warn('[DB] floor_table_tombstones write failed:', res.error.message);
  return { error: res.error || null, missing: isAbsentTable(res.error), row: res.data?.[0] || null };
};

// Back Office compare-and-set write of one table (never a blind upsert). The rules and the
// queries live in lib/tablePlanDb.js (tested against an in-memory PostgREST double).
export const saveFloorTableChecked = async (table, locationId = null) => {
  if (isMock) return { ok: true, row: null };
  if (!supabase) return { ok: false, error: new Error('No database') };
  const loc = await resolveLoc(table?.locationId || locationId);
  return saveTableChecked(supabase, table, loc);
};

// Floor plan SECTIONS: the venue's whole list, checked (lib/sectionPlan.js saveSectionsChecked).
// Before migration 20260918c the write fails with reason 'migration' and nothing is pretended.
export const saveLocationSections = async (list, locationId, { base } = {}) => {
  if (isMock) return { ok: true, sections: list };
  if (!supabase) return { ok: false, reason: 'error', error: new Error('No database') };
  const loc = await resolveLoc(locationId);
  return saveSectionsChecked(supabase, loc, list, { base });
};

// Everything the Back Office delete guard must see (lib/tablePlanDb.js openOrdersFor).
export const fetchTableOpenOrders = async (locationId, tableId) => {
  if (isMock) return { dbRows: [], qrRows: [], failed: [] };
  return openOrdersFor(supabase, locationId, tableId);
};

// ── 86 list ───────────────────────────────────────────────────────────────────
export const fetch86List = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  // v5.5.143: same resolve-or-fail as toggle86DB. Without this a null
  // caller-arg returns 'loc-demo' rows (never matched the writes anyway).
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo') return { data: [], error: null };
  return supabase.from('eighty_six').select('item_id').eq('location_id', locationId);
};

export const toggle86DB = async (itemId, is86, locationId = null) => {
  if (isMock) return { data: null, error: null };
  // TRAINING MODE: never write a real 86 mark (would hide a live item for everyone).
  if (isTrainingMode()) return { data: null, error: null };
  // v5.5.143: ALWAYS resolve real locationId before writing. The schema has
  // `location_id text not null default 'loc-demo'`, so a null caller-arg
  // silently writes 'loc-demo' — fetch86List then filters by the real
  // location and finds nothing → "I 86'd it, refreshed, the 86 is gone".
  // This was the recurring data-loss bug.
  if (!locationId || locationId === 'loc-demo') {
    locationId = await getLocationId().catch(() => null);
  }
  if (!locationId || locationId === 'loc-demo') {
    try { locationId = JSON.parse(localStorage.getItem('rpos-device') || '{}').locationId || null; } catch {}
  }
  if (!locationId) {
    console.error('[toggle86DB] could not resolve locationId — write SKIPPED to avoid loc-demo bleed');
    return { data: null, error: new Error('No locationId') };
  }
  if (is86) {
    return supabase.from('eighty_six').delete().eq('location_id', locationId).eq('item_id', itemId);
  }
  return supabase.from('eighty_six').insert({ location_id: locationId, item_id: itemId });
};

// ── KDS ───────────────────────────────────────────────────────────────────────
export const fetchKDSTickets = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  // v5.5.186: self-resolve locationId — same pattern as fetchMenuItems etc.
  // Previously a null caller-arg passed null to .eq('location_id', null)
  // which returned 0 rows, so KDS tickets never loaded on boot.
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo') return { data: null, error: null };
  return supabase
    .from('kds_tickets')
    .select('*')
    .eq('location_id', locationId)
    .eq('status', 'pending')
    .order('sent_at', { ascending: true });
};

// v5.8.66: does kds_tickets.meta exist? null = not known yet, true = a write with it
// worked, false = PostgREST said the column is missing (migration not run). A false is
// re-tested after 10 minutes so a till that stays open picks the column up once Peter
// has run the migration, without a reload.
let _kdsMetaColumn = null;
let _kdsMetaMissingAt = 0;
const _isMissingMetaColumn = (error) => {
  const msg = `${error?.code || ''} ${error?.message || ''}`;
  const missing = /PGRST204|42703/.test(msg) && msg.includes('meta');
  if (missing) _kdsMetaMissingAt = Date.now();
  return missing;
};

export const insertKDSTicket = async (ticket, locationId = null) => {
  if (_kdsMetaColumn === false && Date.now() - _kdsMetaMissingAt > 10 * 60 * 1000) _kdsMetaColumn = null;
  if (isMock) return { data: null, error: null };
  // TRAINING MODE: don't fire a real kitchen ticket to the KDS / DB.
  if (isTrainingMode()) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  // Map camelCase store ticket to snake_case DB columns
  const row = {
    id: ticket.id,
    location_id: locationId,
    table_label: ticket.table || ticket.tableLabel || '',
    table_id: ticket.tableId || null,
    server: ticket.server || null,
    covers: ticket.covers || 1,
    centre_id: ticket.centreId || null,
    items: ticket.items || [],
    status: 'pending',
    fired_courses: ticket.firedCourses || [0, 1],
    all_courses: ticket.allCourses || [],
    sent_at: ticket.sentAt ? new Date(ticket.sentAt).toISOString() : new Date().toISOString(),
  };
  // v5.8.66: order type, name, number and till name for the redesigned KDS.
  const withMeta = ticket.meta && _kdsMetaColumn !== false ? { ...row, meta: ticket.meta } : row;

  // v4.3 — durable send: if the network/Supabase fails, queue the write to
  // IndexedDB so it replays when the device comes back online. No lost tickets.
  // 12 Oct 2026, Barnsley hunt (K7): resolves true when the ticket is already in the database
  // (nothing to queue, the caller reports it sent), false when it was queued for a retry.
  const handleFailure = async (err) => {
    // The database says this ticket is already there: its first insert landed and only the answer
    // was lost, or the request was sent twice. It is inserted ONCE, so there is nothing to queue.
    if (isDuplicateTicketError(err)) return true;
    reportWriteRefused(err);   // fence stage 1: a refused kitchen ticket may mean a lost link (banner); it is queued below
    try {
      const { queueWrite } = await import('../sync/OfflineQueue');
      // v5.8.66: the queued copy carries meta ONLY once this session has seen the column
      // accept a write. The queue gives up after 5 failed replays, so a payload the
      // database cannot take (meta before the migration) would be a lost kitchen ticket.
      // Without meta the KDS still reads the row from table_label.
      // 12 Oct 2026 (K7): the queued copy is INSERT IF MISSING (lib/kds/kdsTicketReplay.js). It
      // used to be a merging upsert carrying status 'pending' and the items as sent: replayed after
      // the kitchen had bumped the ticket, it put the ticket back on the screen and wiped the ticks.
      await queueWrite(kitchenTicketQueueItem(_kdsMetaColumn === true ? withMeta : row));
      console.warn('[KDS] Send failed, queued for retry:', err?.message || err);
    } catch (qe) {
      console.error('[KDS] CRITICAL: send failed AND queueing failed:', qe?.message || qe);
    }
    return false;
  };

  try {
    let res = await supabase.from('kds_tickets').insert(withMeta);
    if (withMeta !== row) {
      if (res?.error && _isMissingMetaColumn(res.error)) {
        _kdsMetaColumn = false;                       // migration not run yet: retry plain
        res = await supabase.from('kds_tickets').insert(row);
      } else if (!res?.error) {
        _kdsMetaColumn = true;
      }
    }
    if (res?.error && await handleFailure(res.error)) return { data: null, error: null };   // already there: sent
    return res;
  } catch (err) {
    await handleFailure(err);
    return { data: null, error: err };
  }
};

export const bumpKDSTicket = async (id) => {
  if (isMock) return { data: null, error: null };
  // v5.5.279: location_id guard on KDS ticket bump
  const locationId = getActiveLocationSync() || await getLocationId();
  // Fix round 2 (the zero row blocker): a bump that changes no row while this device is not
  // linked is kept and sent once it is linked again, never counted as done.
  const r = await mustChangeRow({
    table: 'kds_tickets', type: 'update', payload: { status: 'bumped', bumped_at: new Date().toISOString() },
    match: { id, location_id: locationId }, kind: 'kds_bump', label: 'Kitchen ticket bumped',
  });
  return { data: r.data || null, error: r.outcome === 'error' ? r.error : null, outcome: r.outcome };
};

// v4.6.20 — historical fetch for the KDS performance report. Returns both
// pending and bumped tickets so we can compute bump time (bumped_at - sent_at).
// 5 Oct 2026: read in pages (lib/pagedRead.js). It asked for 2,000 in one request and got the
// newest 1,000: Huddersfield sent 2,057 tickets in 7 days. opts = { onProgress, stop }.
export const fetchKDSTicketsRange = async (locationId = null, fromDate, toDate, opts = {}) => {
  if (isMock) return { data: null, error: null };
  const o = (opts && typeof opts === 'object') ? opts : {};
  // 6 Oct 2026: a window still trading ends at the moment the read starts, so a ticket sent
  // while the pages are in flight cannot shift the offsets (pinnedEnd in lib/pagedRead.js).
  const to = pinnedEnd(toDate);
  const result = await readAllPagesResult('kitchen tickets', (first) => {
    let query = supabase
      .from('kds_tickets')
      .select('*', first ? { count: 'exact' } : undefined)
      .eq('location_id', locationId)
      .order('sent_at', { ascending: false })
      .order('id', { ascending: false });
    if (fromDate) query = query.gte('sent_at', fromDate.toISOString());
    if (to)       query = query.lte('sent_at', to.toISOString());
    return query;
  }, { onProgress: o.onProgress, stop: o.stop, maxPages: TICKET_MAX_PAGES });
  if (result.data) {
    result.data = result.data.map(t => ({
      id: t.id,
      tableLabel: t.table_label,
      tableId: t.table_id,
      server: t.server,
      covers: t.covers,
      centreId: t.centre_id,
      items: t.items || [],
      status: t.status,
      firedCourses: t.fired_courses || [],
      sentAt:   t.sent_at   ? new Date(t.sent_at).getTime()   : null,
      bumpedAt: t.bumped_at ? new Date(t.bumped_at).getTime() : null,
    }));
  }
  return result;
};

// ── Closed checks ─────────────────────────────────────────────────────────────
export const insertClosedCheck = async (check, locationId = null) => {
  if (isMock) return { data: null, error: null };
  // TRAINING MODE: never persist a closed check. The store keeps it in-memory so
  // the receipt / "paid" UI still works; nothing reaches localStorage, the offline
  // queue, or Supabase. Single choke point for POS/MPOS/bar/walk-in closes.
  if (isTrainingMode()) return { data: null, error: null };
  // Always resolve real location — NEVER fall back to LOCATION_ID ('loc-demo')
  if (!locationId || locationId === 'loc-demo') {
    locationId = await getLocationId().catch(() => null);
  }
  if (!locationId || locationId === 'loc-demo') {
    // Last resort: read from paired device in localStorage
    try {
      const dev = JSON.parse(localStorage.getItem('rpos-device') || '{}');
      locationId = dev.locationId || null;
    } catch {}
  }
  if (!locationId) {
    console.error('[DB] insertClosedCheck: could not resolve locationId — check will be lost');
    return { data: null, error: new Error('No locationId') };
  }

  const row = closedCheckRow(check, locationId);

  // Use DataSafe triple-write: localStorage → Supabase (queued if offline)
  const { safeInsertClosedCheck } = await import('../sync/DataSafe.js');
  return safeInsertClosedCheck(check, row);
};

// Idempotent closed_check write for the terminal-job reconciler. Same training gate
// and locationId resolution as insertClosedCheck, but goes through the ON CONFLICT DO
// NOTHING upsert and RETURNS its { ok, queued, created } — `created` is the
// single-closer election result (see DataSafe.safeUpsertClosedCheck).
export const upsertClosedCheck = async (check, locationId = null) => {
  if (isMock) return { ok: false, queued: false, created: false };
  if (isTrainingMode()) return { ok: false, queued: false, created: false };
  if (!locationId || locationId === 'loc-demo') {
    locationId = await getLocationId().catch(() => null);
  }
  if (!locationId || locationId === 'loc-demo') {
    try {
      const dev = JSON.parse(localStorage.getItem('rpos-device') || '{}');
      locationId = dev.locationId || null;
    } catch {}
  }
  if (!locationId) {
    console.error('[DB] upsertClosedCheck: could not resolve locationId — check will be lost');
    return { ok: false, queued: false, created: false };
  }
  const row = closedCheckRow(check, locationId);
  const { safeUpsertClosedCheck } = await import('../sync/DataSafe.js');
  return safeUpsertClosedCheck(check, row);
};

/**
 * Persist a refund to closed_checks.refunds[] + status. Used by store.refundCheck
 * so refunds applied on one device propagate to every other device at the
 * location via the realtime UPDATE listener in lib/realtime.js.
 *
 * Returns { ok, error? }. Failures are logged but never thrown — the local
 * mutation has already happened so the UI stays responsive even if Supabase
 * is unreachable; the next refund / boot will re-sync.
 */
export const updateClosedCheckRefunds = async (checkId, refunds, status) => {
  if (isMock || !checkId) return { ok: false };
  try {
    // v5.5.279: location_id guard on refund updates
    const locationId = getActiveLocationSync() || await getLocationId();
    const patch = { refunds: refunds || [], status: status || 'paid' };
    // Fix round 2: a sale this till has not sent yet (DataSafe keeps it, for example while the
    // till is not linked) carries the refund too, so whichever lands first, the other agrees.
    try { patchPendingCheck(checkId, patch); } catch { /* the kept sale is best effort */ }
    // Fix round 2 (the zero row blocker): an update that changes no row while this till is not
    // linked (a refund on a "pair again" till) is kept and sent once it is linked again, in order
    // (the pending entry, then its outcome). It is never counted as done.
    const r = await mustChangeRow({
      table: 'closed_checks', type: 'update', payload: patch,
      match: { id: checkId, location_id: locationId }, kind: 'refund', label: `Refund on check ${checkId}`,
    });
    if (r.outcome === 'error') {
      console.warn('[DB] updateClosedCheckRefunds failed:', r.error?.message || r.error);
      return { ok: false, error: r.error };
    }
    if (r.outcome === 'parked' || r.outcome === 'queued') {
      console.warn('[DB] updateClosedCheckRefunds: kept on this till until it is linked again', checkId);
      return { ok: true, kept: true };
    }
    return { ok: true };
  } catch (e) {
    console.warn('[DB] updateClosedCheckRefunds error:', e?.message);
    return { ok: false, error: e };
  }
};

/**
 * The card columns of one closed check, read fresh for a refund (28 Sep 2026, Leeds R6404).
 * refundCheck asks only when its own copy of a card paid check has no card leg: the row is
 * the record (lib/payments/refundCardLegs.js). Resolves the row (null only in mock mode).
 * THROWS when the read fails, takes over 5 s, or finds NO row, so the refund is refused and
 * can be tried again, never recorded as "issue the card refund manually" because a read
 * failed. No row is a failure too: every copy of a sale came from this table or from this
 * till's own close (which carries its card), so an invisible row means this till cannot see
 * it right now (row level security while it is not linked), not that no card paid.
 * Same venue as the card reversal itself (getActiveLocationSync), and filtered by it.
 */
export const fetchClosedCheckCardRow = async (checkId) => {
  if (isMock || !supabase || !checkId) return null;
  const locationId = getActiveLocationSync();
  if (!locationId || locationId === 'loc-demo') throw new Error('this device has no venue');
  const { data, error } = await withTimeout(
    supabase.from('closed_checks')
      .select('processor, stripe_payment_intent_id, payment_intents, tenders')
      .eq('id', checkId)
      .eq('location_id', locationId)
      .maybeSingle(),
    5000, 'Card payment lookup');
  if (error) throw new Error(error.message || String(error));
  if (!data) throw new Error('the sale is not visible in the database from this POS');
  return data;
};

/**
 * One closed_checks row as the store holds it: the map the boot loader, every range read and the
 * refund lookback share (8 Oct 2026 review: three hand copies had already drifted once, v5.9.11).
 */
export function mapClosedCheckRow(c) {
  return {
      id: c.id, ref: c.ref, server: c.server, covers: c.covers,
      staffId: c.staff_id,
      locationId: c.location_id,  // v5.5.279: MUST map for cross-location merge filter
      orderType: c.order_type, customer: c.customer,
      items: c.items || [], discounts: c.discounts || [],
      subtotal: c.subtotal, service: c.service, tip: c.tip, total: c.total,
      // v5.9.12: the stored tax lines (refunds give back each line's own tax, reprints show what
      // was charged). 27 Sep 2026: a SCALED UK record too (taxShare.bookedTaxRecord).
      // 8 Oct 2026 (the VAT audit): the VAT booked and its record on EVERY copy, so the Tax
      // report reads the split by rate each sale stored and names a sale with no VAT
      // (lib/closedCheckRefundFields.js closedCheckTaxFields).
      ...closedCheckTaxFields(c),
      method: c.method,
      closedAt: c.closed_at ? new Date(c.closed_at).getTime() : null,
      // v5.5.845: MUST map seated_at → seatedAt. fetchClosedChecks is the BOOT loader
      // (SyncBridge + useSupabaseInit); without this, a table cashed off on another
      // device before this one booted/refreshed/woke has no seatedAt key, so
      // isSessionClosed can't tombstone it and the paid table climbs back onto the
      // floor — the exact bug the tombstone fixes, on the exact paths it exists for.
      // Epoch ms, matching the live session's seatedAt.
      seatedAt: c.seated_at ? new Date(c.seated_at).getTime() : null,
      // 30 Sep 2026: a v5.9.72 void tombstone was written as status 'void'; every report reads
      // 'voided' (lib/voidRules.js normaliseCheckStatus), so both spellings load as 'voided'.
      status: normaliseCheckStatus(c.status, c.voided), refunds: c.refunds || [],
      tableId: c.table_id, tableLabel: c.table_label,
      // giftCard, stripePaymentIntentId, paymentIntents, processor, loyalty, source, tenders:
      // the fields a refund reads, through the one row map realtime and MasterSync use too
      // (28 Sep 2026). tenders also feed the refund's VAT pro rata (refundMath.refundTaxBasis).
      ...closedCheckRefundFields(c),
  };
}

// How far back a till loads sales history at boot. The POS history panel offers
// Today / Week / 30 days, so the boot load has to cover the widest of those or the
// filter silently shows nothing.
//
// This is DELIBERATELY a server-side window, not a device one. Until v5.5.985 the boot
// query only ever asked for TODAY, and every till then merged whatever it happened to
// have accumulated in its own localStorage — never pruned. So a Sunmi that had been open
// for weeks showed weeks of history, while a freshly-opened browser at the same venue
// showed an empty list. Same venue, same day, different answers per device.
export const POS_HISTORY_DAYS = 30;

export function getPosHistorySince() {
  const d = new Date();
  d.setDate(d.getDate() - POS_HISTORY_DAYS);
  d.setHours(0, 0, 0, 0);
  return d;
}

export const fetchClosedChecks = async (locationId = null, limit = 500, sinceDate = null) => {
  if (isMock) return { data: null, error: null };
  // Callers that care pass their own window (the business-day boot path, MPOS history).
  // Everything else gets the full history window rather than just today — see above.
  const since = sinceDate || getPosHistorySince();
  const result = await supabase
    .from('closed_checks')
    .select('*')
    .eq('location_id', locationId)
    .gte('closed_at', since.toISOString())
    .order('closed_at', { ascending: false })
    .limit(limit);
  // 8 Oct 2026 (review): the one row map every closed_checks read shares (mapClosedCheckRow).
  if (result.data) result.data = result.data.map(mapClosedCheckRow);
  return result;
};

// For reports — fetch checks across any date range
// 5 Oct 2026 (Peter: "improve our reports"): EVERY check of the window, read in pages of
// 1,000 (lib/pagedRead.js). Until now this was one request with .limit(5000), and the API
// answers at most 1,000 rows a request: newest first, so the oldest days of a week or a
// month silently dropped and the totals were short (Huddersfield: 1,861 checks in 7 days,
// 1,000 on screen). Ordered closed_at then id, because several checks can share one
// closed_at and the pages must not overlap. The row map below is unchanged.
// opts = { onProgress({ done, total }), stop(), budget }. On the ceiling: { data: null, error, tooMany: true }.
// The ceiling is 20 pages, not the reader's 60: a check is read whole and is heavy (see
// CHECK_MAX_PAGES in lib/pagedRead.js). `budget` (rowBudget) is shared by the reads one screen
// holds together, so two periods cannot each come in under the ceiling and sink the tab.
export const fetchClosedChecksRange = async (locationId = null, fromDate, toDate, opts = {}) => {
  if (isMock) return { data: null, error: null };
  const o = (opts && typeof opts === 'object') ? opts : {};
  // 6 Oct 2026 (multi site review): a window still trading ends at the moment the read
  // starts. The pages go out together by offset, so a sale closing between them pushed every
  // older row down a place, and when a later page was answered before an earlier one, one
  // check fell between them and was lost (pinnedEnd in lib/pagedRead.js has the story). The
  // signed in site's live sales are merged in by the shell, so Today still fills in.
  const to = pinnedEnd(toDate);
  const result = await readAllPagesResult('closed checks', (first) => {
    let query = supabase
      .from('closed_checks')
      .select('*', first ? { count: 'exact' } : undefined)
      .eq('location_id', locationId)
      .order('closed_at', { ascending: false })
      .order('id', { ascending: false });
    if (fromDate) query = query.gte('closed_at', fromDate.toISOString());
    if (to)       query = query.lte('closed_at', to.toISOString());
    return query;
  }, { onProgress: o.onProgress, stop: o.stop, maxPages: CHECK_MAX_PAGES, budget: o.budget || null });
  if (result.data) result.data = result.data.map(mapClosedCheckRow);
  return result;
};

// 8 Oct 2026 (review): a refund is taken off on the day it was MADE, and that day can be weeks after
// the sale closed. The Tax report reads the checks closed in its range, so a refund made inside the
// range on an older sale was in none of its rows (and outside the range when the earlier period was
// viewed): a cross day refund was never taken off anywhere in the Tax summary, while Daily trading,
// the Owner app and Xero took it off. The same 400 day reach those use (trading-report
// REFUND_LOOKBACK_DAYS). Only checks that carry a refund are read: a handful a day at most.
export const REFUND_LOOKBACK_DAYS = 400;

/**
 * The checks of a venue closed BEFORE `fromDate` (back REFUND_LOOKBACK_DAYS) that carry a refund,
 * in the store's camelCase shape. Their refunds are what a report places on the refund's day; their
 * sales are not the range's. Empty in mock mode or with nothing to read.
 */
export const fetchRefundChecksBefore = async (locationId, fromDate, opts = {}) => {
  if (isMock || !locationId || !fromDate) return { data: [], error: null };
  const o = (opts && typeof opts === 'object') ? opts : {};
  const from = fromDate instanceof Date ? fromDate : new Date(fromDate);
  if (!Number.isFinite(from.getTime())) return { data: [], error: null };
  const since = new Date(from.getTime() - (o.lookbackDays || REFUND_LOOKBACK_DAYS) * 86400000);
  const result = await readAllPagesResult('refund checks', (first) => supabase
    .from('closed_checks')
    .select('*', first ? { count: 'exact' } : undefined)
    .eq('location_id', locationId)
    .gte('closed_at', since.toISOString())
    .lt('closed_at', from.toISOString())
    .neq('refunds', '[]')
    .order('closed_at', { ascending: false })
    .order('id', { ascending: false }), { stop: o.stop, maxPages: CHECK_MAX_PAGES });
  if (result.data) result.data = result.data.map(mapClosedCheckRow);
  return result;
};


// ── Config pushes ─────────────────────────────────────────────────────────────
export const insertConfigPush = async (push, locationId = null) => {
  if (isMock) return { data: null, error: null };
  // v5.5.143: same resolve-or-fail pattern as toggle86DB / insertClosedCheck.
  // A null/loc-demo locationId silently writes a config_push at 'loc-demo'
  // and the venue's POS devices, filtering by their real locationId,
  // never see it — push lost.
  if (!locationId || locationId === 'loc-demo') {
    locationId = await getLocationId().catch(() => null);
  }
  if (!locationId || locationId === 'loc-demo') {
    try { locationId = JSON.parse(localStorage.getItem('rpos-device') || '{}').locationId || null; } catch {}
  }
  if (!locationId) {
    console.error('[insertConfigPush] could not resolve locationId — push SKIPPED');
    return { data: null, error: new Error('No locationId') };
  }
  // v5.5.733: read the previous snapshot BEFORE inserting the new one, so we can diff and only post
  // an activity note when a price ACTUALLY changed — pushing to POS is not itself a price change.
  let prevSnapshot = null;
  try {
    const { data: prevRow } = await supabase
      .from('config_pushes').select('snapshot')
      .eq('location_id', locationId)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    prevSnapshot = prevRow?.snapshot || null;
  } catch { /* no prior push / read blocked — treated as first push (silent) */ }

  const result = await supabase.from('config_pushes').insert({ ...push, location_id: locationId });
  if (result.error) console.error('[DB] config_pushes insert failed:', result.error.message);
  else {
    try {
      const evt = describeMenuChange(prevSnapshot, push?.snapshot, money);
      if (evt) logActivity(locationId, { kind: 'menu', severity: 'info', title: evt.title, body: evt.body });
    } catch { /* feed best-effort */ }
  }
  return result;
};

export const fetchLatestConfigPush = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo') return { data: null, error: null };
  return supabase
    .from('config_pushes')
    .select('*')
    .eq('location_id', locationId)
    .order('created_at', { ascending: false })
    .limit(1)
    .single();
};

// ── Staff ─────────────────────────────────────────────────────────────────────
export const fetchStaff = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  return supabase
    .from('staff_locations')
    .select('staff(*)')
    .eq('location_id', locationId);
};

// ── Devices ───────────────────────────────────────────────────────────────────
export const updateDeviceHeartbeat = async (deviceId) => {
  if (isMock) return { data: null, error: null };
  // Database fence stage 1 (contract A10): the server heartbeat reports last_seen, the build
  // and fence_v1. FENCE STAGE 1 FALLBACK: while device_heartbeat does not exist (20260919a1
  // not run) the old direct write below runs. Delete the fallback once 20260919b has run.
  const hb = await sendDeviceHeartbeat();
  if (hb && !hb.unsupported) return { data: hb, error: null };
  if (!hb) return { data: null, error: null };
  // v5.5.279: location_id guard on device heartbeat
  const locationId = getActiveLocationSync() || await getLocationId();
  // v5.5.870: report the running app version so Back Office → Network Status can flag a till that
  // is behind (a stale device silently breaking online printing/payments was invisible before).
  return supabase.from('devices').update({ status: 'online', last_seen: new Date().toISOString(), app_version: VERSION }).eq('id', deviceId).eq('location_id', locationId);
};

export const fetchDevices = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  return supabase.from('devices').select('*, device_profiles(*)').eq('location_id', locationId);
};

// ── Product images ─────────────────────────────────────────────────────────────
const BUCKET = 'product-images';

export const uploadProductImage = async (itemId, locationId, file) => {
  if (!supabase || isMock) return { url: null, error: new Error('Not connected') };
  // Deterministic path: location/item.ext — re-upload always replaces
  const ext = file.name.split('.').pop().toLowerCase().replace('jpeg', 'jpg');
  const path = `${locationId}/${itemId}.${ext}`;
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, file, {
    upsert: true,
    contentType: file.type,
    cacheControl: '3600',
  });
  if (upErr) return { url: null, error: upErr };
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
  // Bust CDN cache with timestamp
  const url = `${data.publicUrl}?t=${Date.now()}`;
  return { url, error: null };
};

export const deleteProductImage = async (itemId, locationId) => {
  if (!supabase || isMock) return;
  // Try both jpg and webp/png
  const exts = ['jpg', 'png', 'webp', 'jpeg'];
  for (const ext of exts) {
    await supabase.storage.from(BUCKET).remove([`${locationId}/${itemId}.${ext}`]);
  }
};

// ── Category photos (v5.8.65) ─────────────────────────────────────────────────
// Path <loc>/categories/<catId>-<ts>.<ext>: the cat_photo storage fence (migration
// 20260914_OPS_category_photos.sql) lets only that venue's Back Office users write
// there. Every upload gets a NEW name and old files are never deleted: other venues
// that share the category and stale tabs may still point at the old URL.
export const uploadCategoryPhoto = async (catId, locationId, file) => {
  if (!supabase || isMock) return { url: null, error: new Error('Not connected') };
  const bad = checkPhotoFile(file);
  if (bad) return { url: null, error: new Error(bad === 'type' ? 'Unsupported photo type' : 'Photo is over 5MB') };
  const path = categoryPhotoPath(locationId, catId, file.type, Date.now());
  if (!path) return { url: null, error: new Error('No location') };
  const { error: upErr } = await supabase.storage.from(BUCKET).upload(path, file, {
    upsert: false,
    contentType: file.type,
    cacheControl: '3600',
  });
  if (upErr) return { url: null, error: upErr };
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(path);
  const url = categoryPhotoUrl({ image: data?.publicUrl });   // must match the database's URL shape check
  return { url, error: url ? null : new Error('Unexpected public URL shape') };
};

// The ONLY path that can clear menu_categories.image. Targeted update scoped to the
// venue with 0 row detection (same traps as the item photo save). When the category
// is shared, peers still on the previous photo (or with none) follow it.
export const saveCategoryImage = async (cat, locationId, nextUrl, prevUrl = null) => {
  if (!supabase || isMock) return { error: new Error('Not connected'), needsMigration: false, peersUpdated: 0, peersFailed: false };
  if (!cat?.id || !locationId || locationId === 'loc-demo') return { error: new Error('No location'), needsMigration: false, peersUpdated: 0, peersFailed: false };
  const now = new Date().toISOString();
  const { data, error: dbErr } = await supabase
    .from('menu_categories')
    .update({ image: nextUrl || null, updated_at: now })
    .eq('id', cat.id)
    .eq('location_id', locationId)
    .select('id');
  const err = dbErr || (!data?.length
    ? new Error('Category photo update matched 0 rows. RLS blocked it or the row belongs to another venue')
    : null);
  reportSave('category photo', err);
  if (err) return { error: err, needsMigration: isMissingImageColumn(dbErr), peersUpdated: 0, peersFailed: false };

  let peersUpdated = 0;
  let peersFailed = false;
  const masterId = cat.master_id ?? cat.masterId ?? null;
  if (masterId && (cat.scope || 'local') !== 'local') {
    try {
      const { data: peers, error: pErr } = await supabase
        .from('menu_categories').select('id,image').eq('master_id', masterId).neq('id', cat.id);
      if (pErr) throw pErr;
      const ids = peerPhotoTargets(peers, prevUrl, nextUrl);
      if (ids.length) {
        const { data: upd, error: uErr } = await supabase
          .from('menu_categories').update({ image: nextUrl || null, updated_at: now }).in('id', ids).select('id');
        if (uErr) throw uErr;
        peersUpdated = upd?.length || 0;
      }
    } catch (e) {
      // The photo IS saved at this venue. The caller tells the user the other venues were not.
      peersFailed = true;
      console.warn('[saveCategoryImage] shared venues not updated:', e?.message || e);
    }
  }
  return { error: null, needsMigration: false, peersUpdated, peersFailed };
};

// True once menu_categories.image exists (the 20260914 migration has run).
// Cached for the session once true; false in mock mode. ONLY a missing column counts as
// not ready: a network blip must not tell Peter the migration did not run, so any other
// error keeps the upload box (the upload itself then reports its own error).
let _categoryPhotosReady = null;
export const categoryPhotosReady = async () => {
  if (!supabase || isMock) return false;
  if (_categoryPhotosReady === true) return true;
  const { error } = await supabase.from('menu_categories').select('image').limit(1);
  if (!error) { _categoryPhotosReady = true; return true; }
  return !isMissingImageColumn(error);
};

// v3.9.0 — image field in upsert

// ── Quick Screen ───────────────────────────────────────────────────────────────
// 27 Sep 2026 (Peter: "I archived choc babychino but its still on the menu board"): the grid is
// saved WHOLE, so a Back Office window left open put back the grid it loaded over one saved in
// another window since. An ordered grid cannot be merged safely, so it is compare and set by
// value (lib/threeWayMerge.js decideWholeSave): the list is read at save time and written only
// if it still holds what this window loaded (`base`). Resolves { ok, outcome, ids?, error? }:
//   saved     written (0 rows back is a failure, never a save)
//   noop      the database already holds this list
//   conflict  changed in another window since: NOT written; `ids` is the list it holds now
//   error     not written
export const saveQuickScreenIds = async (ids, { base = null, locationId = null } = {}) => {
  if (isMock) return { ok: true, outcome: 'noop' };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo' || !supabase) return { ok: false, outcome: 'error', error: new Error('Could not resolve location') };
  const read = await supabase.from('locations').select('quick_screen_ids').eq('id', locationId).maybeSingle();
  if (read.error) return { ok: false, outcome: 'error', error: read.error };
  if (!read.data) return { ok: false, outcome: 'error', error: new Error('Quick Screen: this venue could not be read') };
  const fresh = Array.isArray(read.data.quick_screen_ids) ? read.data.quick_screen_ids : [];
  const decision = base == null ? 'write' : decideWholeSave(base, ids, fresh);
  if (decision === 'noop') return { ok: true, outcome: 'noop', ids: fresh };
  if (decision === 'conflict') return { ok: false, outcome: 'conflict', ids: fresh };
  const { data, error } = await supabase.from('locations').update({ quick_screen_ids: ids }).eq('id', locationId).select('id');
  // 0 rows is a plain success with an empty body: a policy matching nothing reads exactly like
  // a save. Ask for the id back and treat nothing as the failure it is.
  const err = error || (!data?.length ? new Error('Quick Screen update matched 0 rows') : null);
  return err ? { ok: false, outcome: 'error', error: err } : { ok: true, outcome: 'saved', ids };
};

// 27 Sep 2026: the Quick Screen as the DATABASE holds it, saying whether the read worked (the
// Quick Screen section's compare and set base: the store's list can be the last push's).
// Resolves { ok, ids, error? }.
export const readQuickScreenIds = async (locationId = null) => {
  if (isMock || !supabase) return { ok: false, ids: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo') return { ok: false, ids: null, error: new Error('Could not resolve location') };
  const { data, error } = await supabase.from('locations').select('quick_screen_ids').eq('id', locationId).maybeSingle();
  if (error) return { ok: false, ids: null, error };
  if (!data) return { ok: false, ids: null, error: new Error('Quick Screen: this venue could not be read') };
  return { ok: true, ids: Array.isArray(data.quick_screen_ids) ? data.quick_screen_ids : [] };
};

export const loadQuickScreenIds = async (locationId = null) => {
  if (isMock) return [];
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return [];
  const { data } = await supabase.from('locations').select('quick_screen_ids').eq('id', locationId).single();
  return data?.quick_screen_ids || [];
};

// ── Multi-location (v4.6.22) ──────────────────────────────────────────────────
// Returns every location the currently-authenticated user has access to.
// Prefers the new user_locations junction; falls back to user_profiles.location_id
// for pre-migration environments so nothing breaks if the SQL isn't run yet.
export const fetchAccessibleLocations = async () => {
  if (isMock) {
    return { data: [{ id: 'loc-demo', name: 'Demo Location', role: 'manager' }], error: null };
  }
  const { data: userData } = await supabase.auth.getUser();
  const userId = userData?.user?.id;
  if (!userId) return { data: [], error: new Error('No authenticated user') };

  // v5.5.308: UNION the junction rows (user_locations) with the user's primary
  // location (user_profiles.location_id). Previously this returned ONLY the
  // junction rows when non-empty — so a user whose primary location wasn't in
  // user_locations would have the BO header show their primary while the
  // location switcher listed a different set (the junction). De-duped by id.
  const byId = new Map();

  const junction = await supabase
    .from('user_locations')
    .select('role, location_id, locations(id, name, timezone)')
    .eq('user_id', userId);
  if (!junction.error) {
    for (const r of (junction.data || [])) {
      if (r.locations) byId.set(r.locations.id, {
        id: r.locations.id, name: r.locations.name, timezone: r.locations.timezone, role: r.role,
      });
    }
  }

  // Always include the user's primary location from user_profiles, even if it
  // isn't in the junction table (legacy single-location setups, or a primary
  // pointed at a location with no matching user_locations row).
  const profile = await supabase
    .from('user_profiles')
    .select('location_id, locations(id, name, timezone)')
    .eq('id', userId)
    .single();
  if (profile.data?.locations && !byId.has(profile.data.locations.id)) {
    byId.set(profile.data.locations.id, {
      id: profile.data.locations.id,
      name: profile.data.locations.name,
      timezone: profile.data.locations.timezone,
      role: 'manager',
    });
  }

  return { data: Array.from(byId.values()), error: null };
};

// Fetch closed checks across multiple locations in parallel. Each row is tagged
// with its source locationId so the Location compare report can group by site.
// v5.10.3: each location is read over ITS OWN window, [{ locationId, from, to }]
// (reports/_filters venueRange: the same business days on that venue's clock).
// Until then one window, built on the active venue's clock, was used for every venue.
// 5 Oct 2026: every venue is read in full (fetchClosedChecksRange pages; it was 2,000 asked,
// 1,000 answered, so the busy sites compared short against the quiet ones). The venues still
// start together but share the one report gate, so 3 requests are in flight at most. A venue
// that fails or is too long now fails the compare: a missing site read as a quiet one before.
// When one venue fails, the others stop asking for pages (their answer is thrown away anyway
// and their pages would sit in front of whatever is loaded next). All the venues share one
// row budget (CHECK_ROWS_ON_SCREEN): six sites each under the ceiling is still too much.
export const fetchClosedChecksMultiRange = async (windows = [], opts = {}) => {
  if (!windows?.length) return { data: [], error: null };
  if (isMock) return { data: [], error: null };
  const o = (opts && typeof opts === 'object') ? opts : {};
  const slot = o.onProgress ? progressSum(o.onProgress) : null;
  let failed = false;
  const stop = () => failed || !!o.stop?.();
  // opts.budget: a caller that reads twice for one screen (this period, then the one it is
  // compared to) hands the SAME budget to both, so the two together stay under the ceiling.
  const budget = o.budget || rowBudget(CHECK_ROWS_ON_SCREEN);
  try {
    const results = await Promise.all(windows.map(({ locationId: id, from, to }) =>
      fetchClosedChecksRange(id, from, to, { onProgress: slot ? slot(id) : null, stop, budget }).then(r => {
        if (r.error) { failed = true; throw r.error; }
        return {
          id,
          checks: (r.data || []).map(c => ({ ...c, locationId: id })),
        };
      })
    ));
    return { data: results.flatMap(r => r.checks), error: null };
  } catch (err) {
    failed = true;
    return { data: [], error: err, tooMany: isTooManyRows(err) };
  }
};


// ──────────────────────────────────────────────────────────────────
// v4.7.0 — multi-location promote / demote helpers
//
// Model recap (Peter's rules, 26 Apr 2026):
//   - "shared" = item visible at every location in the org. Each location
//     holds its OWN copy of the row. Editing at location B only changes
//     that location's settings. master_id is the shared "family key" —
//     every linked row in the org has master_id = <original promoter's id>.
//   - "global" = same as shared, PLUS edits at any location propagate to
//     all sibling rows. Implemented in upsertMenuItem (propagate-on-edit).
//   - "local" = independent row, master_id null, org_id null.
//   - Demote shared/global → local: just clears the flags on this row.
//     Sibling rows at other locations stay where they are and become
//     independent local items at those locations.
// ──────────────────────────────────────────────────────────────────

/**
 * Resolve the current org and a list of all OTHER locations within it.
 * Returns { org_id, otherLocationIds: [] }.
 */
const getOrgPeerLocations = async (currentLocationId) => {
  if (isMock || !supabase) return { org_id: null, otherLocationIds: [] };
  const { data: thisLoc, error: e1 } = await supabase
    .from('locations').select('id, org_id').eq('id', currentLocationId).maybeSingle();
  if (e1 || !thisLoc?.org_id) return { org_id: null, otherLocationIds: [] };
  const { data: peers, error: e2 } = await supabase
    .from('locations').select('id').eq('org_id', thisLoc.org_id).neq('id', currentLocationId);
  if (e2) return { org_id: thisLoc.org_id, otherLocationIds: [] };
  return { org_id: thisLoc.org_id, otherLocationIds: (peers || []).map(p => p.id) };
};

/**
 * v5.5.877 (Bug 2) — Resolve the menu a shared category should join at a peer
 * location: the default-flagged menu, else the first menu by sort order, else
 * null. A menu-less location shows all categories regardless of membership, so
 * null is a safe fallback there.
 */
const resolvePeerDefaultMenu = async (peerLocId) => {
  if (isMock || !supabase || !peerLocId) return null;
  const { data: menus, error } = await supabase
    .from('menus').select('id, is_default, sort_order')
    .eq('location_id', peerLocId).order('sort_order', { ascending: true });
  if (error || !menus?.length) return null;
  const def = menus.find(m => m.is_default);
  return (def || menus[0]).id;
};

// v5.8.73 (Coffee Boy Barnsley, 15 Sep 2026): sharing to a venue with NO menu used to leave the
// shared categories on no menu (resolvePeerDefaultMenu gave null), so tills with a menu picked
// never showed them and Back Office showed them under every menu. Now the venue gets a menu,
// named like the menu the category came from (lib/menuMembership.js peerMenuPlan). One creation
// per venue at a time, so sharing several categories at once never makes duplicate menus.
const _peerMenuCreation = new Map();   // peerLocId -> Promise<menu id | null>
const ensurePeerMenu = async (peerLocId, sourceMenuId, orgId) => {
  if (isMock || !supabase || !peerLocId) return null;
  if (_peerMenuCreation.has(peerLocId)) return _peerMenuCreation.get(peerLocId);
  const run = (async () => {
    const { data: menus, error } = await supabase
      .from('menus').select('id, is_default, sort_order').eq('location_id', peerLocId);
    if (error) { console.warn('[ensurePeerMenu] menus read failed', error.message); return null; }
    let sourceName = '';
    if (!(menus || []).length && sourceMenuId) {
      const { data: src } = await supabase.from('menus').select('name').eq('id', sourceMenuId).maybeSingle();
      sourceName = src?.name || '';
    }
    const plan = peerMenuPlan(menus, sourceName);
    if (plan.useId) return plan.useId;
    const id = `menu-${Date.now()}-${String(peerLocId).slice(-8)}`;
    const { error: insErr } = await supabase.from('menus').insert({
      id, location_id: peerLocId, name: plan.create.name, description: '',
      is_default: true, is_active: true, sort_order: 0, schedule: null, priority: 0,
      scope: 'local', org_id: orgId ?? null, updated_at: new Date().toISOString(),
    });
    if (insErr) {
      reportSave('menu', insErr);
      return resolvePeerDefaultMenu(peerLocId);   // made by someone else meanwhile, or null
    }
    return id;
  })();
  _peerMenuCreation.set(peerLocId, run);
  try { return await run; } finally { _peerMenuCreation.delete(peerLocId); }
};

/**
 * v5.5.877 (Bug 3) — Copy a set of modifier groups, plus everything they
 * transitively reference (nested sub-groups via option.subGroupId, and the
 * sold-alone sub-items via option.itemId), from a source location to ONE peer
 * location. Deterministic, idempotent peer ids so re-running is a no-op.
 *
 * modifier_groups has no scope/master_id column, so the id
 * `<sourceGroupId>_<peerSuffix>` IS the cross-location link. Sold-alone
 * sub-items are real menu_items rows and reuse the item peer-id scheme
 * `<masterId>_<peerSuffix>`. Option name/price are denormalised into the option
 * so they copy verbatim; itemId only drives 86/stock, and rewriting it to the
 * peer sub-item keeps stock decrements working at the peer too.
 *
 * Cross-tenant safe: every SOURCE read is filtered by the source location_id
 * (see the db.js:279 hazard note — never fetch a group by bare id across venues).
 *
 * Returns Map(sourceGroupId -> peerGroupId) so the caller can repoint each peer
 * item's assigned_modifier_groups.
 */
/**
 * Per-venue ids translated by NAME for one peer venue (23 Sep 2026).
 *
 * A tax rate, a tax profile and a print centre are rows of the venue that owns
 * them; their ids mean nothing at another venue. The old copy either dropped
 * them (the product arrived with no tax) or carried the raw id (a sub-item
 * pointed at a rate the peer did not have). A peer's equivalent is found by
 * name (and rate, for a tax rate); when there is none the field is null and
 * the caller is told, rather than a foreign id being written.
 */
const _peerIdMapsMemo = new Map();   // `${source}|${peer}` → { at, maps }; 60 s, a bulk run reuses it
// Throws when any lookup fails: a failed answer is NEVER memoised and the
// caller skips that venue for this product rather than writing null tax.
const peerIdMapsFor = async (sourceLocId, peerLocId) => {
  const memoKey = `${sourceLocId}|${peerLocId}`;
  const hit = _peerIdMapsMemo.get(memoKey);
  if (hit && Date.now() - hit.at < 60_000) return hit.maps;
  const maps = await _peerIdMapsUncached(sourceLocId, peerLocId);
  _peerIdMapsMemo.set(memoKey, { at: Date.now(), maps });
  return maps;
};
const _peerIdMapsUncached = async (sourceLocId, peerLocId) => {
  const byName = (rows, key) => { const m = new Map(); for (const r of rows || []) { const k = key(r); if (k && !m.has(k)) m.set(k, r.id); } return m; };
  const results = await Promise.all([
    supabase.from('tax_rates').select('id,name,rate').eq('location_id', sourceLocId),
    supabase.from('tax_rates').select('id,name,rate').eq('location_id', peerLocId),
    supabase.from('tax_profiles').select('id,name').eq('location_id', sourceLocId),
    supabase.from('tax_profiles').select('id,name').eq('location_id', peerLocId),
    supabase.from('print_routing').select('centres').eq('location_id', sourceLocId).maybeSingle(),
    supabase.from('print_routing').select('centres').eq('location_id', peerLocId).maybeSingle(),
    supabase.from('menus').select('id,name').eq('location_id', sourceLocId),
    supabase.from('menus').select('id,name').eq('location_id', peerLocId),
  ]);
  const failed = results.find((r) => r && r.error);
  if (failed) throw new Error(`could not read the venue's tax, print or menu setup: ${failed.error.message || failed.error}`);
  const [srcRates, peerRates, srcProfiles, peerProfiles, srcRouting, peerRouting, srcMenus, peerMenus] = results;
  const rateKey = (r) => `${String(r.name || '').trim().toLowerCase()}|${Number(r.rate)}`;
  const nameKey = (r) => String(r.name || '').trim().toLowerCase();
  const srcRateById = new Map((srcRates.data || []).map((r) => [r.id, rateKey(r)]));
  const peerRateByKey = byName(peerRates.data, rateKey);
  const srcProfileById = new Map((srcProfiles.data || []).map((r) => [r.id, nameKey(r)]));
  const peerProfileByKey = byName(peerProfiles.data, nameKey);
  const centres = (row) => (Array.isArray(row?.data?.centres) ? row.data.centres : []);
  const srcCentreById = new Map(centres(srcRouting).map((c) => [c.id, nameKey(c)]));
  const peerCentreByKey = byName(centres(peerRouting), nameKey);
  const srcMenuById = new Map((srcMenus.data || []).map((r) => [r.id, nameKey(r)]));
  const peerMenuByKey = byName(peerMenus.data, nameKey);
  const srcNames = new Map([
    ...(srcRates.data || []).map((r) => [`tax_rate_id:${r.id}`, r.name]),
    ...(srcProfiles.data || []).map((r) => [`tax_profile_id:${r.id}`, r.name]),
    ...centres(srcRouting).map((c) => [`centre_id:${c.id}`, c.name]),
    ...(srcMenus.data || []).map((r) => [`pricing.menus:${r.id}`, r.name]),
  ]);
  // A rate is matched by name AND percentage first. When only the NAME differs
  // (Provo calls 20% "VAT", Location 2 calls it "Standard Rate") and the venue
  // has exactly one active rate at that percentage, that is the rate. Two rates
  // at the same percentage stay ambiguous and are reported, never guessed.
  const peerRatesByPct = new Map();
  for (const r of peerRates.data || []) { if (r.active === false) continue; const k = String(Number(r.rate)); peerRatesByPct.set(k, [...(peerRatesByPct.get(k) || []), r.id]); }
  const srcRateRowById = new Map((srcRates.data || []).map((r) => [r.id, r]));
  const taxRateIdFor = (id) => {
    const byName = peerRateByKey.get(srcRateById.get(id));
    if (byName) return byName;
    const src = srcRateRowById.get(id);
    const same = src ? (peerRatesByPct.get(String(Number(src.rate))) || []) : [];
    return same.length === 1 ? same[0] : null;
  };
  return {
    taxRateIdFor,
    taxProfileIdFor: (id) => peerProfileByKey.get(srcProfileById.get(id)) || null,
    centreIdFor: (id) => peerCentreByKey.get(srcCentreById.get(id)) || null,
    menuIdFor: (id) => peerMenuByKey.get(srcMenuById.get(id)) || null,
    /** "tax_rate_id:<uuid>" → "tax rate 'VAT 20%'", for the operator. */
    nameOf: (u) => {
      const [field, id] = String(u).split(':');
      const label = { tax_rate_id: 'tax rate', tax_profile_id: 'tax profile', centre_id: activeText('print [[centre]]'), 'pricing.menus': 'menu', 'tax_overrides.takeaway': activeText('[[takeaway]] tax rate'), 'tax_overrides.delivery': 'delivery tax rate', 'tax_overrides.collection': activeText('[[collection]] tax rate'), 'tax_overrides.dineIn': 'dine-in tax rate', 'tax_overrides.drive-thru': 'drive thru tax rate' }[field] || field;
      const n = srcNames.get(`${field}:${id}`) || srcNames.get(`tax_rate_id:${id}`);
      return n ? `${label} '${n}'` : `${label} ${id}`;
    },
  };
};

/** Short memos so a bulk re-send does not repeat the same work per product. */
const _memo60 = new Map();
const _peerLive = new Map();   // peerLiveItems below
// keepFor(value): how long this answer may be reused, in milliseconds (a minute when not given).
// A group copy that held something back by name is kept for 5 seconds only (setMenuItemScope).
const memo60 = async (key, fn, keepFor = null) => {
  const hit = _memo60.get(key);
  if (hit && Date.now() - hit.at < hit.keep) return hit.value;
  const value = await fn();
  _memo60.set(key, { at: Date.now(), value, keep: keepFor ? keepFor(value) : 60_000 });
  return value;
};
export const clearShareMemos = () => { _memo60.clear(); _peerIdMapsMemo.clear(); _peerLive.clear(); _toldNames.clear(); };

/**
 * Rule 12 words that are only worth saying once (15 Dec 2026 review): a copy that KEPT its name, or
 * STAYED archived, is held back the same way on every later save and re-send while the clash stands.
 * Saying it again after every price change taught staff to ignore warnings. So each one (this copy,
 * this answer, this name, this clashing item) is said once in this Back Office tab. A new name, or
 * a different clash, is new and is said. A copy that was not made at all ('skip') is always said on
 * a share; an option that was linked to the site's own item is said until the link is in place
 * (shareModifierGroupsToLocation).
 */
const _toldNames = new Set();
const firstTelling = (copyId, check, name) => {
  const key = `${copyId}|${check?.action}|${String(name || '').trim().toLowerCase()}|${check?.clash?.id}`;
  if (_toldNames.has(key)) return false;
  _toldNames.add(key);
  return true;
};

/**
 * Rule 12 at the other site (lib/menuRules.js shareCopyNameCheck, 15 Dec 2026 review): the live
 * items a site has, read before a Shared or Global copy is written there. Read once a minute per
 * site, so a bulk share does not read every site once per product, and kept up to date with what
 * this tab writes there (notePeerWrite), so two products of one name shared in one run are caught
 * too. Paged (a site can hold more than 1,000 items). null when the read failed: the caller writes
 * nothing at that site (a name it cannot check is never written).
 */
const SHARE_NAME_COLUMNS = ['name', 'menu_name', 'receipt_name', 'kitchen_name'];
const peerLiveItems = async (peerLocId) => {
  const hit = _peerLive.get(peerLocId);
  if (hit && Date.now() - hit.at < 60_000) return hit.rows;
  const { rows, error } = await readAllRows(() => supabase.from('menu_items')
    .select('id, name, menu_name, type, parent_id, archived, master_id')
    .eq('location_id', peerLocId).eq('archived', false).order('id'));
  if (!rows) { console.warn('[share] could not read the item names at', peerLocId, error); return null; }
  _peerLive.set(peerLocId, { at: Date.now(), rows });
  return rows;
};
/**
 * Rule 12 at the other site: shareCopyNameCheck on that site's live names. A refusal (skip,
 * keepName, keepArchived) is only ever given on names read in the last 5 seconds: when the
 * minute's copy is older, it is read again first. So a venue that renames its own item in another
 * tab (or in the Multi site menu) and presses Share again is not refused on the old names
 * (15 Dec 2026 review). A share with no clash reads nothing more than before.
 * Answers { check } (null when the name is free), or { failed: true } when the names could not be read.
 */
const PEER_NAMES_FRESH_MS = 5_000;
const peerNameCheck = async (peerLocId, args) => {
  let rows = await peerLiveItems(peerLocId);
  if (!rows) return { failed: true, check: null };
  let check = shareCopyNameCheck(rows, args);
  const hit = _peerLive.get(peerLocId);
  if (check && hit && Date.now() - hit.at > PEER_NAMES_FRESH_MS) {
    _peerLive.delete(peerLocId);
    rows = await peerLiveItems(peerLocId);
    if (!rows) return { failed: true, check: null };
    check = shareCopyNameCheck(rows, args);
  }
  return { failed: false, check };
};
/**
 * keepName on a write that UPSERTS a copy: the copy keeps the names it has. They are written back
 * as they are, never left out: menu_items.name is NOT NULL with no default, and Postgres checks
 * that on the row it would insert BEFORE it looks for the existing one, so an upsert without a
 * name is refused (23502) even for a row that is there. Leaving them out failed every later
 * re-send to that site and unlinked its options (15 Dec 2026 review). `existing` is the copy as
 * read just before (its probe selects every SHARE_NAME_COLUMNS column).
 */
const keepCopyNames = (row, existing) => {
  for (const k of SHARE_NAME_COLUMNS) {
    if (existing && existing[k] !== undefined) row[k] = existing[k];
    else delete row[k];
  }
};
const notePeerWrite = (peerLocId, row) => {
  const hit = _peerLive.get(peerLocId);
  if (!hit || !row?.id) return;
  const i = hit.rows.findIndex((r) => r.id === row.id);
  const known = Object.fromEntries(['name', 'menu_name', 'type', 'parent_id', 'archived', 'master_id'].filter((k) => row[k] !== undefined).map((k) => [k, row[k]]));
  if (i >= 0) hit.rows[i] = { ...hit.rows[i], ...known };
  else hit.rows.push({ id: row.id, ...known });
};
/** A site's name for the words, read once a minute ('the other site' when it cannot be read). */
const venueNameOf = (locId) => memo60(`venue-name:${locId}`, async () => {
  try {
    const { data } = await supabase.from('locations').select('name').eq('id', locId).maybeSingle();
    return data?.name || 'the other site';
  } catch { return 'the other site'; }
});

/**
 * The tax rate each shared COPY at this venue should have: its master's rate,
 * translated to this venue's own rate by name (and percentage), exactly as a
 * share or a master edit writes it (27 Sep 2026). A copy's tax_rate_id is not
 * the venue's own field (lib/shareCopy.js SHARED_OVERRIDABLE); every master edit
 * rewrites it, so the only lasting answer is the master's.
 *
 * Returns Map(copy id -> { taxRateId, reason, ownerName }). Throws when the
 * masters or a venue's rates could not be read, so nothing is written on a guess.
 */
export const masterTaxRatesForCopies = async (copies, locationId) => {
  const out = new Map();
  if (isMock || !supabase || !locationId || !Array.isArray(copies) || !copies.length) return out;
  const masterIds = [...new Set(copies.map((c) => fieldOf(c, 'master_id')).filter(Boolean))];
  const masters = new Map();
  for (let i = 0; i < masterIds.length; i += 150) {
    const { data, error } = await supabase.from('menu_items').select('id, location_id, tax_rate_id').in('id', masterIds.slice(i, i + 150));
    if (error) throw new Error(`could not read the shared products' masters: ${error.message || error}`);
    for (const m of data || []) masters.set(m.id, m);
  }
  const owners = [...new Set([...masters.values()].map((m) => m.location_id).filter((l) => l && String(l) !== String(locationId)))];
  const names = new Map();
  if (owners.length) {
    try { const { data } = await supabase.from('locations').select('id,name').in('id', owners); for (const l of data || []) names.set(String(l.id), l.name); } catch { /* names are a courtesy */ }
  }
  const maps = new Map();
  for (const owner of owners) {
    // Never a remembered answer: this venue's rates may have been created a moment ago.
    _peerIdMapsMemo.delete(`${owner}|${locationId}`);
    maps.set(String(owner), await peerIdMapsFor(owner, locationId));
  }
  for (const c of copies) {
    const m = masters.get(fieldOf(c, 'master_id'));
    const ownerName = m ? (names.get(String(m.location_id)) || null) : null;
    if (!m) { out.set(c.id, { taxRateId: null, reason: 'its master was not found', ownerName }); continue; }
    if (String(m.location_id) === String(locationId)) { out.set(c.id, { taxRateId: null, reason: 'its master is at this venue', ownerName }); continue; }
    if (!m.tax_rate_id) { out.set(c.id, { taxRateId: null, reason: 'the master has no tax rate', ownerName }); continue; }
    const ids = maps.get(String(m.location_id));
    const mapped = ids ? ids.taxRateIdFor(m.tax_rate_id) : null;
    out.set(c.id, mapped
      ? { taxRateId: mapped, reason: null, ownerName }
      : { taxRateId: null, reason: `no rate here matches the master's ${ids ? ids.nameOf(`tax_rate_id:${m.tax_rate_id}`) : 'tax rate'}`, ownerName });
  }
  return out;
};

/**
 * When a venue gains tax rates, give every shared copy there that has none its
 * master's rate (27 Sep 2026). A copy made while the venue had no rates arrived
 * with none (the name match had nothing to match), and nothing mapped it again
 * when the rates were added: at Leeds, Preston, Headingly and Huddersfield every
 * copy sat on no rate until a fix by hand. A copy holding ANOTHER venue's rate
 * id (the Leeds bulk apply wrote Train Station's) is mapped the same way
 * (lib/venueTaxRates.js copiesNeedingMasterRate picks the rows).
 *
 * Every write goes through the compare and set writer (lib/bulkTax.js
 * saveCopyTaxRates, lib/menuRowWrite.js writeRowChecked): the tax column only,
 * on the updated_at it was read with, so a rate set meanwhile is never replaced.
 *
 * Returns { ok, mapped: [{ id, taxRateId, row }], unmapped: [{ id, name, reason, ownerName }],
 *   changed: [{ id, name, current }], failed: [{ id, name, error }], error }.
 */
export const mapCopiesTaxFromMasters = async (locationId) => {
  const empty = { ok: true, mapped: [], unmapped: [], changed: [], failed: [] };
  if (isMock || !supabase || !locationId || locationId === 'loc-demo') return empty;
  const [rowsRes, ratesRes] = await Promise.all([
    readAllRows(() => supabase.from('menu_items')
      .select('id, master_id, name, menu_name, tax_rate_id, archived, updated_at')
      .eq('location_id', locationId).not('master_id', 'is', null).order('id')),
    readAllRows(() => supabase.from('tax_rates').select('id, active').eq('location_id', locationId).order('id')),
  ]);
  if (!rowsRes.rows || !ratesRes.rows) return { ...empty, ok: false, error: rowsRes.error || ratesRes.error };
  const copies = copiesNeedingMasterRate(rowsRes.rows, ratesRes.rows.filter((r) => r.active !== false).map((r) => r.id));
  if (!copies.length) return empty;
  let answers;
  try { answers = await masterTaxRatesForCopies(copies, locationId); }
  catch (e) { return { ...empty, ok: false, error: e }; }
  return saveCopyTaxRates({ client: supabase, locationId, copies, answers });
};

/**
 * Where a category's copy lives at a venue: the bare master id at the venue
 * that OWNS it, `<master>_<suffix>` everywhere else. Addressing the owner with a
 * suffixed id created a duplicate category there (round-2 review, 23 Sep).
 */
const peerCatIdAt = (catMasterId, catMasterLocId, peerLocId) =>
  (catMasterLocId && peerLocId === catMasterLocId) ? catMasterId : `${catMasterId}_${peerSuffixOf(peerLocId)}`;

/** The master category row for any category row (itself when it is the master). */
const masterCategoryOf = async (catRow) => {
  if (!catRow) return null;
  if (!catRow.master_id || catRow.master_id === catRow.id) return catRow;
  const { data } = await supabase.from('menu_categories').select('*').eq('id', catRow.master_id).maybeSingle();
  return data || catRow;
};

const shareModifierGroupsToLocation = async (groupIds, sourceLocId, peerLocId, orgId, scope, mode = 'resend', gateRead = null) => {
  const idMap = new Map();
  if (isMock || !supabase) return idMap;
  if (!Array.isArray(groupIds) || groupIds.length === 0 || !peerLocId || !sourceLocId) return idMap;
  const peerSuffix = peerLocId.slice(-8);
  const seenGroups = new Set();
  const seenItems = new Set();
  const unmappedSub = [];
  idMap.unmapped = unmappedSub;
  idMap.skippedManaged = new Set();
  // Rule 12 at the peer (15 Dec 2026): words for each sub item copy a name there stopped or held back.
  const nameTaken = [];
  idMap.nameTaken = nameTaken;
  // A sub item copy that was not made because the peer has its own item of that name: the
  // option there is linked to that item (peer copy id -> the peer's own item id).
  const linkedInstead = new Map();
  idMap.linkedInstead = linkedInstead;
  // True when a name at the peer held anything back (words said or not): setMenuItemScope keeps
  // such an answer for 5 seconds only, so a rename there and Share again is never refused on it.
  idMap.heldBack = false;
  // 17 Oct 2026 (Multi site menu, round 2, design review blocker 1): the TARGET side gate. Before
  // anything is written at the peer, the database says (afresh) which option groups and sub items
  // head office manages THERE; every one is skipped, so a share, a re-send or an edit at the owning
  // venue never overwrites the Multi site menu's values (or the prices the tills charge). A failed read
  // while that company is, or may be, switched on copies nothing (fail closed). Companies that are
  // not switched on: an empty list, exactly as before.
  const gate = gateFor(gateRead || await readManagedAt(supabase, [peerLocId]), peerLocId);
  if (gate.blocked) {
    idMap.blocked = true;
    unmappedSub.push(`option groups (${gate.words})`);
    return idMap;
  }

  const srcSuffix = peerSuffixOf(sourceLocId);
  // A group or sub-item id that already ends with THIS venue's suffix is a copy;
  // its bare id is the master, held by the owning venue (round-3 review).
  const bareOf = (id) => (String(id).endsWith(`_${srcSuffix}`) ? String(id).slice(0, -(srcSuffix.length + 1)) : String(id));

  // v5.9.75 (Peter, 26 Sep: donuts built at Train Station as sub items in a deal showed at
  // Leeds, not Huddersfield): a SOLD-ALONE sub item is a product on the grid, so its copy
  // keeps a category: the source category's master, addressed at the peer venue, when that
  // category exists there. An option-only sub item still gets none (it never renders in a grid).
  const peerCatCache = new Map();
  const peerCatForSub = async (sourceCatId) => {
    if (!sourceCatId) return null;
    if (peerCatCache.has(sourceCatId)) return peerCatCache.get(sourceCatId);
    let out = null;
    try {
      const { data: catRow } = await supabase.from('menu_categories').select('id, master_id, location_id').eq('id', sourceCatId).maybeSingle();
      const master = await masterCategoryOf(catRow);
      if (master) {
        const pid = peerCatIdAt(master.id, master.location_id, peerLocId);
        const { data: pc } = await supabase.from('menu_categories').select('id').eq('id', pid).maybeSingle();
        if (pc) out = pid;
      }
    } catch (e) { console.warn('[shareModifierGroups] category lookup threw for sub-item', sourceCatId, e?.message || e); }
    peerCatCache.set(sourceCatId, out);
    return out;
  };

  // Copy a sold-alone sub-item (menu_items row) to the peer. Returns peer item id.
  // priorLinks(): the item ids the peer's copy of the group links to now (read once, when needed).
  const copySubItem = async (itemId, priorLinks = async () => new Set()) => {
    if (!itemId) return null;
    const { data: si, error: siErr } = await supabase.from('menu_items').select('*')
      .eq('id', itemId).eq('location_id', sourceLocId).maybeSingle();
    if (siErr || !si) { if (siErr) console.warn('[shareModifierGroups] subitem fetch failed', itemId, siErr); return null; }
    const subMasterId = si.master_id || si.id;
    let peerItemId = `${subMasterId}_${peerSuffix}`;
    if (si.master_id && si.master_id !== si.id) {
      // We hold a copy: at the owning venue the row is the bare master id.
      const { data: subMaster } = await supabase.from('menu_items').select('id, location_id').eq('id', subMasterId).maybeSingle();
      if (subMaster && subMaster.location_id === peerLocId) peerItemId = subMasterId;
    }
    if (seenItems.has(peerItemId)) return linkedInstead.get(peerItemId) || peerItemId; // already copied this run
    seenItems.add(peerItemId);
    if (gate.items.has(peerItemId)) {
      unmappedSub.push(`sub item ${si.name || peerItemId} (head office manages it there in the Multi site menu, so it was left as published)`);
      return peerItemId;
    }
    // A sub-item may itself carry modifier groups — copy those first so its
    // rewritten assigned_modifier_groups point at peer groups. Guarded by
    // seenGroups, so a group<->item cycle terminates.
    for (const ag of (Array.isArray(si.assigned_modifier_groups) ? si.assigned_modifier_groups : [])) {
      await copyGroup(typeof ag === 'string' ? ag : ag?.groupId);
    }
    // 23 Sep 2026: the whole sub-item, translated for this venue, instead of a
    // hand-built subset carrying the SOURCE venue's tax rate id. An existing copy
    // of a Shared product keeps its own price and image (resendFields).
    let subIds;
    try { subIds = await peerIdMapsFor(sourceLocId, peerLocId); }
    catch (e) { console.warn('[shareModifierGroups] venue setup unreadable, sub-item skipped', peerItemId, e?.message || e); return null; }
    const { data: existingSub, error: probeErr } = await supabase.from('menu_items').select('id, cat, name, menu_name, receipt_name, kitchen_name, archived').eq('id', peerItemId).maybeSingle();
    if (probeErr) { console.warn('[shareModifierGroups] could not check the peer sub-item, skipped', peerItemId, probeErr); return null; }
    const subScope = scope || 'shared';
    // An EDIT refreshes what follows an edit; a share/re-send writes what a
    // (re-)send may. Neither writes archived/scope/category onto an existing copy
    // from the edit path (round-2 review, 23 Sep).
    const allowed = new Set(mode === 'edit' && existingSub
      ? propagatedFields(subScope, { lockPricing: !!si.lock_pricing })
      : resendFields(subScope, { exists: !!existingSub, lockPricing: !!si.lock_pricing }));
    const pick = (obj) => Object.fromEntries(Object.entries(obj).filter(([k]) => allowed.has(k)));
    const subPricing = remapPricingMenus(fieldOf(si, 'pricing'), subIds.menuIdFor).pricing;
    // The copy keeps the source's choice. With none, a sub item is not sold alone (rule 6).
    const subSoldAlone = resolveSoldAlone({ sold_alone: si.sold_alone, type: si.type ?? 'subitem' });
    // A new copy, or an existing one with no category at all (nothing of its own to keep),
    // gets the category; a peer's own category is never overwritten (Shared's promise).
    const subCat = subSoldAlone && (!existingSub || !existingSub.cat) ? await peerCatForSub(si.cat) : null;
    if (subSoldAlone && si.cat && !subCat && !existingSub?.cat) unmappedSub.push(`category of ${si.name} (not at that venue yet, so it has none there)`);
    const peerSub = {
      ...pick({ ...carryVerbatim(si), ...nameColumnsFor(si), ...(subPricing !== undefined ? { pricing: subPricing } : {}) }),
      ...pick(remapForPeer(si, {
        catIdFor: () => null, parentIdFor: () => null,
        groupIdFor: (g) => idMap.get(g) || `${bareOf(g)}_${peerSuffix}`,
        taxRateIdFor: subIds.taxRateIdFor, taxProfileIdFor: subIds.taxProfileIdFor, centreIdFor: subIds.centreIdFor,
      }, ['assigned_modifier_groups', 'option_group_order', 'tax_rate_id', 'tax_profile_id', 'centre_id', 'tax_overrides']).fields),
      ...(mode === 'edit' && existingSub ? {} : pick(carryResendOnly(si))),
      id: peerItemId,
      location_id: peerLocId,
      type: si.type ?? 'subitem',
      ...(existingSub ? {} : { cat: null, cats: [], parent_id: null }),   // an option-only sub item never renders in a grid
      ...(subCat ? { cat: subCat, cats: [subCat] } : {}),                   // a sold-alone one is a product there too (v5.9.75)
      sold_alone: resolveSoldAlone({ sold_alone: si.sold_alone, type: si.type ?? 'subitem' }),
      ...(existingSub ? {} : { scope: subScope, org_id: orgId }),
      master_id: subMasterId,
      updated_at: new Date().toISOString(),
    };
    // Rule 12 at the peer (lib/menuRules.js shareCopyNameCheck, 15 Dec 2026 review): the copy never
    // makes a second item of one name there. No copy yet and the name is taken: none is made, and
    // the option there is linked to the peer's own item of that name (what it would find by name
    // anyway). An ARCHIVED copy that would come back beside a live item of its name stays archived,
    // is not written, and the option is linked to the live item the same way: left on the archived
    // copy, the option took the live item's picture by name but its 86 and stock went to a row no
    // screen loads. A live copy keeps its name rather than take a taken name.
    // The words are said when something is new: an option not yet linked to the site's own item,
    // or a kept name not yet told in this tab (firstTelling). A group save repeats none of them.
    const subName = itemDisplayName(SHARE_NAME_COLUMNS.some((k) => peerSub[k] !== undefined) ? peerSub : (existingSub || si)).trim();
    if (inNameRule({ type: peerSub.type })) {
      const { failed, check } = await peerNameCheck(peerLocId, { name: subName, type: peerSub.type, ownIds: [peerItemId], masterId: subMasterId,
        existing: existingSub, restoring: !!existingSub?.archived && peerSub.archived === false });
      if (failed) { unmappedSub.push(`sub item ${si.name} (the names there could not be checked, try again)`); seenItems.delete(peerItemId); return null; }
      if (check) {
        idMap.heldBack = true;
        const linked = check.action === 'skip' || check.action === 'keepArchived';
        const isNew = linked ? !(await priorLinks()).has(check.clash.id) : firstTelling(peerItemId, check, subName);
        if (isNew) nameTaken.push(shareNameWords({ venue: await venueNameOf(peerLocId), name: subName, check, existing: existingSub, subItemLinked: linked }));
        if (linked) { linkedInstead.set(peerItemId, check.clash.id); return check.clash.id; }
        if (check.action === 'keepName') keepCopyNames(peerSub, existingSub);
      }
    }
    let { error: upErr } = await supabase.from('menu_items').upsert(peerSub, { onConflict: 'id' });
    if (upErr && peerSub.item_code && (isDuplicateItemCodeError(upErr) || isMissingItemCodeColumn(upErr))) {
      unmappedSub.push(`item code '${peerSub.item_code}' on ${si.name} (already used there)`);
      delete peerSub.item_code;
      ({ error: upErr } = await supabase.from('menu_items').upsert(peerSub, { onConflict: 'id' }));
    }
    if (upErr) { console.warn('[shareModifierGroups] peer subitem upsert failed', peerItemId, upErr); seenItems.delete(peerItemId); return null; }
    notePeerWrite(peerLocId, { ...peerSub, archived: peerSub.archived ?? existingSub?.archived ?? false });
    return peerItemId;
  };

  // Copy one group (recursing into nested sub-groups + option sub-items).
  const copyGroup = async (gid) => {
    if (!gid || seenGroups.has(gid)) return;
    seenGroups.add(gid);
    const { data: g, error: gErr } = await supabase.from('modifier_groups').select('*')
      .eq('id', gid).eq('location_id', sourceLocId).maybeSingle();
    if (gErr || !g) { if (gErr) console.warn('[shareModifierGroups] group fetch failed', gid, gErr); return; }
    const bareGid = bareOf(gid);
    let peerGid = `${bareGid}_${peerSuffix}`;
    if (bareGid !== gid) {
      // We hold a copy: the peer may be the owner, whose row is the bare id.
      const { data: ownerRow } = await supabase.from('modifier_groups').select('id').eq('id', bareGid).eq('location_id', peerLocId).maybeSingle();
      if (ownerRow) peerGid = bareGid;
    }
    idMap.set(gid, peerGid);
    if (gate.groups.has(peerGid)) {
      // It is there (head office put it there): products may point at it, but it is not written.
      idMap.skippedManaged.add(gid);
      unmappedSub.push(`option group ${g.name || peerGid} (head office manages it there in the Multi site menu, so it was left as published)`);
      return;
    }
    // What the peer's copy of this group links to now, read only when a name check needs it: an
    // option already linked to the site's own item is not news, so its words are not said again.
    let priorSet = null;
    const priorLinks = async () => {
      if (priorSet) return priorSet;
      const { data: prior } = await supabase.from('modifier_groups').select('options').eq('id', peerGid).eq('location_id', peerLocId).maybeSingle();
      priorSet = new Set((Array.isArray(prior?.options) ? prior.options : []).map((o) => o?.itemId).filter(Boolean));
      return priorSet;
    };
    const peerOptions = [];
    for (const opt of (Array.isArray(g.options) ? g.options : [])) {
      const peerOpt = { ...opt };
      if (opt?.subGroupId) {
        await copyGroup(opt.subGroupId);
        peerOpt.subGroupId = idMap.get(opt.subGroupId) || `${opt.subGroupId}_${peerSuffix}`;
      }
      if (opt?.itemId) {
        const peerItemId = await copySubItem(opt.itemId, priorLinks);
        // Never the SOURCE venue's id at the peer: with no copy, the option stands
        // on its own (name and price still travel) and the miss is reported.
        if (peerItemId) peerOpt.itemId = peerItemId; else { delete peerOpt.itemId; unmappedSub.push(`sub-item ${opt.name || opt.itemId}`); }
      }
      peerOptions.push(peerOpt);
    }
    const peerRow = {
      id: peerGid,
      location_id: peerLocId,
      name: g.name,
      min: g.min ?? 0,
      max: g.max ?? 1,
      selection_type: g.selection_type ?? 'single',
      options: peerOptions,
      sort_order: g.sort_order ?? 0,
      // NB: modifier_groups has NO updated_at column — including it → PGRST204.
    };
    const { error: upErr } = await supabase.from('modifier_groups').upsert(peerRow, { onConflict: 'id' });
    if (upErr) console.warn('[shareModifierGroups] peer group upsert failed', peerGid, upErr);
  };

  for (const gid of groupIds) await copyGroup(gid);
  return idMap;
};

/**
 * Promote a local item to shared (or global). Creates copies at every other
 * location in the org. Source row gets master_id = source.id; copies share
 * the same master_id. Each copy gets a deterministic id <masterId>_<locShort>.
 *
 * If the item is already shared/global, just changes scope on all linked rows.
 * If demoting (newScope = 'local'), only clears flags on the source row.
 */
export const setMenuItemScope = async (item, newScope, _depth = 0) => {
  if (isMock) return { ok: true };
  if (!supabase) return { ok: false, error: 'no supabase' };
  if (!item?.id) return { ok: false, error: 'no item id' };
  if (!['local', 'shared', 'global'].includes(newScope)) return { ok: false, error: 'invalid scope' };

  const currentScope = item.scope || 'local';
  const sourceLocId = item.location_id || (await getLocationId());
  if (!sourceLocId) return { ok: false, error: 'no location id' };

  // ── VARIANT CHILD SHARED DIRECTLY → redirect to the parent (v5.5.877, Bug 1b) ──
  // Scope is a PRODUCT-level property. A variant child (a row with parent_id set)
  // must never be scoped on its own: the old code built its peer copy with
  // parent_id:null, so the child landed at peer locations as a standalone product
  // ("Small"/"Medium"/"Large" as separate items) instead of a size under the
  // master. Apply any scope change to the whole family via the parent — which
  // copies every child under the peer master. _depth bounds recursion in case of
  // corrupt multi-level parent_id data (the UI only ever nests one level).
  const _childParentId = item.parentId ?? item.parent_id ?? null;
  if (_childParentId && _depth < 4) {
    const { data: parentRow, error: pErr } = await supabase
      .from('menu_items').select('*')
      .eq('id', _childParentId).eq('location_id', sourceLocId).maybeSingle();
    if (pErr) { console.warn('[setMenuItemScope] parent fetch failed for child', item.id, pErr); return { ok: false, error: pErr }; }
    if (parentRow) return setMenuItemScope({ ...parentRow }, newScope, _depth + 1);
    // Parent missing (orphaned child) — fall through and treat as a standalone item.
  }

  // ── A COPY REDIRECTS TO ITS MASTER (23 Sep 2026) ──
  // Every peer id is <master>_<venue suffix>. Sharing from a copy would address
  // the owning venue with a suffixed id that does not exist there and create a
  // second product, second sizes, second groups. The master does the sharing.
  if (newScope !== 'local' && !isMasterRow(item) && _depth < 4) {
    const { data: masterRow, error: mErr } = await supabase.from('menu_items').select('*')
      .eq('id', item.master_id || item.masterId).maybeSingle();
    if (mErr) return { ok: false, error: mErr };
    if (masterRow?.archived) return { ok: false, error: 'the owning venue has retired this product; make your copy Local to keep it' };
    if (masterRow) return setMenuItemScope(masterRow, newScope, _depth + 1);
  }

  // ── DEMOTE → local ──
  // 27 Sep 2026: scoped to the row's venue and checked (updateScopeChecked): a demote the
  // database refused used to read as done.
  if (newScope === 'local') {
    const r = await updateScopeChecked({ client: supabase, table: 'menu_items', id: item.id, locationId: sourceLocId,
      patch: { scope: 'local', org_id: null, master_id: null, updated_at: new Date().toISOString() } });
    if (!r.ok) { console.error('[setMenuItemScope] demote error:', r.error); return { ok: false, error: r.error }; }
    return { ok: true, action: 'demoted', affected: 1 };
  }

  // ── THE PRODUCT AS THE DATABASE HOLDS IT (27 Sep 2026) ──
  // Peter: "I archived choc babychino but its still on the menu board". A share copies the WHOLE
  // product to every venue, and a re-share writes archived:false onto the copies of a live
  // source. It used to copy the row it was handed, this tab's memory, so a window loaded before
  // another window's edit or archive spread its old copy to every venue and brought back copies
  // the owner had retired. Now the product is read fresh and THAT is what travels; a product
  // archived meanwhile is not shared at all. (currentScope above stays the caller's: it only
  // words the result, and the caller may have just saved the new scope itself.)
  {
    const { data: freshRow, error: fErr } = await supabase.from('menu_items').select('*')
      .eq('id', item.id).eq('location_id', sourceLocId).maybeSingle();
    if (fErr) return { ok: false, error: fErr };
    if (!freshRow) return { ok: false, error: 'this product is not in this venue\'s menu any more (deleted in another window?). Reload to see the latest' };
    if (freshRow.archived) return { ok: false, error: 'this product was archived (in another window?), so it was not shared. Reload to see the latest' };
    // 5.12.123: a Combo with steps stays at one site for now. Its steps name THIS venue's products
    // by id and are never copied (shareCopy NEVER_FIELDS), so a copy would arrive at the other
    // venues as a Combo with nothing in it, sold at the set price.
    if (comboHasSteps(freshRow)) return { ok: false, error: COMBO_WORDS.share };
    item = freshRow;
  }

  // ── PROMOTE / RE-SCOPE among shared/global ──
  // We need: org_id, masterId (source's id if first time, item.master_id otherwise),
  // and the list of peer locations to copy to (only on FIRST promotion).
  const { org_id, otherLocationIds } = await getOrgPeerLocations(sourceLocId);
  if (!org_id) return { ok: false, error: 'this location is not in an org — cannot share' };

  const masterId = item.master_id || item.id;
  const isFirstPromotion = currentScope === 'local';

  // 1) Update the source row. Always.
  const sourcePatch = {
    scope: newScope,
    org_id,
    master_id: masterId,
    updated_at: new Date().toISOString(),
  };
  // 27 Sep 2026: scoped to the venue and checked (a refused write used to read as saved). A row
  // that already holds these values is fine: pulling another venue's product here re-sends it
  // from its owner, whose row this Back Office may not be allowed to write.
  const s1 = await updateScopeChecked({ client: supabase, table: 'menu_items', id: item.id, locationId: sourceLocId,
    patch: sourcePatch, want: { scope: newScope, org_id, master_id: masterId } });
  if (!s1.ok) { console.error('[setMenuItemScope] source update error:', s1.error); return { ok: false, error: s1.error }; }

  // v5.5.12: AUTO-PROMOTE CATEGORY FIRST so peer item rows can reference the
  // deterministic peer category IDs that get created here. The pre-v5.5.12 code
  // promoted the category AFTER copying items, which meant peer items were
  // created with cat=<source-loc-cat-id> — an ID that ONLY exists at the source
  // location. Result: shared item appeared at peer locations but with no
  // category, so it never showed up in the right category section.
  // Now: promote the category up front, then rewrite the cat field on each
  // peer item using the cat's master_id + peer location suffix.
  let categoryAction = null;
  // Map source-side category id → its master_id, so we know the deterministic
  // peer cat id is `<catMasterId>_<peerLocSuffix>`.
  const catMasterIdByCatId = new Map();
  const catMasterLocByMasterId = new Map();   // where each category master lives (owner-aware ids)
  if (newScope !== 'local' && item.cat) {
    try {
      const { data: catRow } = await supabase.from('menu_categories').select('*').eq('id', item.cat).maybeSingle();
      if (catRow) {
        // 23 Sep 2026: ALWAYS, not only while local. A category that is already
        // shared can be missing at a peer (Location 2 had none of Provo's Coffee);
        // setMenuCategoryScope now upserts every peer copy, so this recreates it.
        const wasLocal = (catRow.scope || 'local') === 'local';
        const catResult = wasLocal
          ? await setMenuCategoryScope(catRow, newScope)
          : await memo60(`cat:${catRow.id}|${catRow.scope}`, () => setMenuCategoryScope(catRow, catRow.scope));
        if (catResult.ok) { if (wasLocal) categoryAction = catResult.action; }
        else console.warn('[setMenuItemScope] cat auto-promote failed:', catResult.error);
        // Re-fetch to get fresh master_id (setMenuCategoryScope just wrote it)
        const { data: catFresh } = await supabase.from('menu_categories').select('master_id, id').eq('id', item.cat).maybeSingle();
        const catMasterId = catFresh?.master_id || catFresh?.id || catRow.id;
        catMasterIdByCatId.set(catRow.id, catMasterId);
        if (!catMasterLocByMasterId.has(catMasterId)) {
          const { data: cm } = await supabase.from('menu_categories').select('location_id').eq('id', catMasterId).maybeSingle();
          catMasterLocByMasterId.set(catMasterId, cm?.location_id || null);
        }
      }
    } catch (e) {
      console.warn('[setMenuItemScope] cat auto-promote threw:', e?.message || e);
    }
  }
  // Also handle item.cats[] (multi-category mapping) — promote each local one
  // so the peer cats[] array can be rewritten correctly.
  if (newScope !== 'local' && Array.isArray(item.cats) && item.cats.length > 0) {
    for (const catId of item.cats) {
      if (catMasterIdByCatId.has(catId)) continue;
      try {
        const { data: catRow } = await supabase.from('menu_categories').select('*').eq('id', catId).maybeSingle();
        if (!catRow) continue;
        // 23 Sep 2026: always, not only when local. A category that is already
        // shared may be missing at a peer (Location 2 had none of Provo's Coffee).
        if ((catRow.scope || 'local') === 'local') await setMenuCategoryScope(catRow, newScope);
        else await memo60(`cat:${catRow.id}|${catRow.scope}`, () => setMenuCategoryScope(catRow, catRow.scope));
        const { data: catFresh } = await supabase.from('menu_categories').select('master_id, id').eq('id', catId).maybeSingle();
        const catMasterId = catFresh?.master_id || catFresh?.id || catRow.id;
        catMasterIdByCatId.set(catRow.id, catMasterId);
        if (!catMasterLocByMasterId.has(catMasterId)) {
          const { data: cm } = await supabase.from('menu_categories').select('location_id').eq('id', catMasterId).maybeSingle();
          catMasterLocByMasterId.set(catMasterId, cm?.location_id || null);
        }
      } catch (e) {
        console.warn('[setMenuItemScope] cats[] auto-promote threw for', catId, ':', e?.message || e);
      }
    }
  }
  // Helper: peer cat id from a master-id given the peer location's suffix.
  // Translate a source-side cat id to the cat id at a given peer venue. The
  // venue that OWNS the category holds the bare master id (round-2 review).
  const peerCatForSourceCatAt = (sourceCatId, peerLocId) => {
    if (!sourceCatId) return null;
    const cmid = catMasterIdByCatId.get(sourceCatId);
    return cmid ? peerCatIdAt(cmid, catMasterLocByMasterId.get(cmid), peerLocId) : null;
  };
  const peerCatForSourceCat = (sourceCatId, peerLocSuffix) => peerCatForSourceCatAt(sourceCatId, otherLocationIds.find((l) => peerSuffixOf(l) === peerLocSuffix) || peerLocSuffix);

  let createdCount = 0;
  let createdVariants = 0;
  let updatedSiblings = 0;
  const unmappedAll = [];
  const nameTaken = [];   // rule 12 at the peers: words for each copy a taken name stopped or held back
  let skippedPeers = 0;

  // 23 Sep 2026: re-sharing (shared <-> global, or Global pressed again) used to
  // flip `scope` on the siblings and nothing else. Provo's Latte was Global while
  // Location 2's copy sat archived, pointing at a category that no longer existed
  // there, untouched since July. Every share now walks every peer and upserts the
  // WHOLE product: the copy is created when missing and refreshed when present.
  if (!isFirstPromotion) {
    const { error, count } = await supabase.from('menu_items')
      .update({ scope: newScope, updated_at: new Date().toISOString() }, { count: 'exact' })
      .eq('master_id', masterId)
      .neq('id', item.id);
    if (error) console.warn('[setMenuItemScope] sibling rescope error:', error);
    else updatedSiblings = count || 0;
  }
  {
    // v5.5.877 (Bug 1a): fetch variant children by parent_id ALWAYS — not only
    // when type==='variants'. Real Supabase data uses several parent types
    // (combo/pizza, or a parent whose type flip never persisted), and every read
    // surface groups children by parent_id, not the type string (App.jsx:6063).
    // The old `if (item.type === 'variants')` gate copied such a parent to peers
    // with NO children, so the operator then shared each size individually and
    // each became a standalone product (Bug 1b). Detecting by parent_id matches
    // the read model; the location_id filter keeps the fetch tenant-safe.
    let variants = [];
    {
      const { data: vData, error: vErr } = await supabase
        .from('menu_items')
        .select('*')
        .eq('parent_id', item.id)
        .eq('location_id', sourceLocId)
        .eq('archived', false);
      if (vErr) console.warn('[setMenuItemScope] variant fetch error:', vErr);
      else variants = vData || [];
    }

    // v5.5.877 (Bug 3): gather every modifier group referenced by the master AND
    // its variant children, so each peer location gets its own copy of the groups
    // (plus nested sub-groups and sold-alone option sub-items) and the peer item
    // rows can point at the peer-side group ids. assigned_modifier_groups is an
    // array of OBJECTS ({groupId, min?, max?}); tolerate legacy string entries.
    const collectGroupIds = (assigned) => (Array.isArray(assigned) ? assigned : [])
      .map(ag => (typeof ag === 'string' ? ag : ag?.groupId)).filter(Boolean);
    const parentAssigned = item.assignedModifierGroups ?? item.assigned_modifier_groups ?? [];
    const allGroupIds = [...new Set([
      ...collectGroupIds(parentAssigned),
      ...variants.flatMap(v => collectGroupIds(v.assigned_modifier_groups)),
    ])];

    // 2) First-time promotion: copy this item to every peer location.
    //    Build a deterministic id per peer so re-promoting later is idempotent.
    const baseRow = {
      // 23 Sep 2026: EVERYTHING the product is, not a hand-picked subset.
      // lib/shareCopy.js classifies every column; carryVerbatim reads the
      // EDITED value (camel wins) and nameColumnsFor derives the four name
      // columns exactly as upsertMenuItem does. No hand-written duplicates:
      // they re-imposed snake-first reads and sent stale names (round-2 review).
      ...carryVerbatim(item),
      ...nameColumnsFor(item),
      type: fieldOf(item, 'type') ?? 'simple',
      pricing: fieldOf(item, 'pricing') ?? { base: item.price ?? 0 },
      allergens: fieldOf(item, 'allergens') ?? [],
      // v5.8.95: carry Sold alone to the peer. Without it a first share inserted the peer row at
      // the column default false, which hides a normal product from online ordering and HubRise.
      sold_alone: resolveSoldAlone(item),
      // The shared metadata
      scope: newScope,
      org_id,
      master_id: masterId,
      updated_at: new Date().toISOString(),
    };
    // 17 Oct 2026 (Multi site menu round 2): which products and groups head office manages at
    // each peer, read once afresh; those copies are never written by a share (target side gate).
    const managedRead = await readManagedAt(supabase, otherLocationIds);
    for (const peerLocId of otherLocationIds) {
      const peerLocSuffix = peerLocId.slice(-8);
      const peerId = `${masterId}_${peerLocSuffix}`;
      const gate = gateFor(managedRead, peerLocId);
      if (gate.blocked) { unmappedAll.push(`${peerLocId}|${gate.words}`); skippedPeers++; continue; }
      if (gate.items.has(peerId)) { unmappedAll.push(`${peerLocId}|this product (head office manages it there in the Multi site menu, so it was left as published)`); continue; }
      // v5.5.12: rewrite cat / cats[] to peer-side IDs so the item shows up in
      // the right category section at each peer location.
      const peerCat = peerCatForSourceCat(item.cat, peerLocSuffix);
      const peerCats = Array.isArray(item.cats)
        ? item.cats.map(c => peerCatForSourceCat(c, peerLocSuffix)).filter(Boolean)
        : [];
      // 23 Sep 2026: an EXISTING copy of a Shared product keeps its own price,
      // category and image (that is what Shared promises); a Global copy and a
      // new row take everything. archived (restore only) and sort_order are
      // written here, on a deliberate share, never on an edit. A probe that
      // FAILS skips the peer: treating it as "new" clobbered overrides.
      // (15 Dec 2026: read before the groups are copied, so a copy the name rule stops copies nothing.)
      const { data: existingPeer, error: probeErr } = await supabase.from('menu_items').select('id, cat, name, menu_name, receipt_name, kitchen_name, archived').eq('id', peerId).maybeSingle();
      if (probeErr) { console.warn('[setMenuItemScope] could not check the peer row, skipped', peerLocId, probeErr); skippedPeers++; continue; }
      const allowed = new Set(resendFields(newScope, { exists: !!existingPeer, lockPricing: !!(item.lockPricing ?? item.lock_pricing) }));
      // Rule 12 at the peer (lib/menuRules.js shareCopyNameCheck, 15 Dec 2026 review): never a
      // second item of one name there. Sharing Latte to Leeds, which had its own Latte, made two.
      // No copy yet and the name is taken: none is made at that site (nor its sizes or groups). An
      // existing copy keeps its name, or stays archived, rather than take a taken name.
      const copyName = itemDisplayName(baseRow).trim();
      let nameCheck = null;
      if (inNameRule({ type: baseRow.type })) {
        const restoring = !!existingPeer?.archived && allowed.has('archived') && carryResendOnly(item).archived === false;
        const named = await peerNameCheck(peerLocId, { name: copyName, type: baseRow.type, ownIds: [peerId], masterId, existing: existingPeer, restoring });
        if (named.failed) { skippedPeers++; continue; }
        nameCheck = named.check;
        // A copy not made is said on every share; a kept name or a copy kept archived once (firstTelling).
        if (nameCheck && (nameCheck.action === 'skip' || firstTelling(peerId, nameCheck, copyName))) {
          nameTaken.push(shareNameWords({ venue: await venueNameOf(peerLocId), name: copyName, check: nameCheck, existing: existingPeer }));
        }
        if (nameCheck?.action === 'skip') continue;
      }
      // v5.5.877 (Bug 3): copy the modifier groups to THIS peer and get a
      // source→peer group-id map, then repoint assigned_modifier_groups so the
      // peer item references groups that actually exist at the peer location.
      // A group copy a name held back is reused for 5 seconds only (one bulk run), never for the
      // minute: the venue renames its own item, presses Share again and must not get the old answer.
      const modIdMap = await memo60(`groups:${allGroupIds.join(',')}|${peerLocId}|${newScope}|resend`,
        () => shareModifierGroupsToLocation(allGroupIds, sourceLocId, peerLocId, org_id, newScope, 'resend', managedRead),
        (m) => (m?.heldBack ? PEER_NAMES_FRESH_MS : 60_000));
      const rewriteAssigned = (assigned) => (Array.isArray(assigned) ? assigned : []).map(ag => {
        const gid = typeof ag === 'string' ? ag : ag?.groupId;
        if (!gid) return ag;
        const peerGid = modIdMap.get(gid) || `${gid}_${peerLocSuffix}`;
        return typeof ag === 'string' ? peerGid : { ...ag, groupId: peerGid };
      });
      for (const w of (modIdMap.nameTaken || [])) nameTaken.push(w);
      let ids;
      try { ids = await peerIdMapsFor(sourceLocId, peerLocId); }
      catch (e) { console.warn('[setMenuItemScope] venue setup unreadable, peer skipped', peerLocId, e?.message || e); skippedPeers++; continue; }
      // The category must resolve AND exist at the peer, or an existing copy keeps
      // the category it has (round-3 review: the repair path could strip it).
      if (existingPeer && item.cat) {
        let catOk = false;
        if (peerCat) { const { data: pc, error: pcErr } = await supabase.from('menu_categories').select('id').eq('id', peerCat).maybeSingle(); catOk = !pcErr && !!pc; }
        if (!catOk) { allowed.delete('cat'); allowed.delete('cats'); unmappedAll.push(`${peerLocId}|category (left as that venue has it)`); }
        // v5.9.75: a copy with NO category has nothing of its own to keep (a sub item copied
        // as a deal option, later sold alone), so a re-send gives it the master's.
        else if (!existingPeer.cat) { allowed.add('cat'); allowed.add('cats'); }
      }
      const pick = (obj) => Object.fromEntries(Object.entries(obj).filter(([k]) => allowed.has(k)));
      const remapped = remapForPeer(item, {
        catIdFor: (c) => peerCatForSourceCatAt(c, peerLocId),
        groupIdFor: (g) => modIdMap.get(g) || `${g}_${peerLocSuffix}`,
        parentIdFor: () => null,
        taxRateIdFor: ids.taxRateIdFor, taxProfileIdFor: ids.taxProfileIdFor, centreIdFor: ids.centreIdFor,
      }, ['option_group_order', 'tax_rate_id', 'tax_profile_id', 'centre_id', 'tax_overrides']);
      const pm = remapPricingMenus(baseRow.pricing, ids.menuIdFor);
      const peerRow = {
        ...pick({ ...baseRow, pricing: pm.pricing }),
        ...pick({ cat: peerCat, cats: peerCats, assigned_modifier_groups: rewriteAssigned(parentAssigned) }),
        ...pick(remapped.fields),
        ...pick(carryResendOnly(item)),
        id: peerId,
        location_id: peerLocId,
        scope: newScope,
        org_id,
        master_id: masterId,
        updated_at: new Date().toISOString(),
      };
      if (nameCheck?.action === 'keepName') keepCopyNames(peerRow, existingPeer);
      if (nameCheck?.action === 'keepArchived') delete peerRow.archived;
      for (const u of [...remapped.unmapped, ...pm.unmapped]) unmappedAll.push(`${peerLocId}|${ids.nameOf(u)}`);
      for (const u of (modIdMap.unmapped || [])) unmappedAll.push(`${peerLocId}|${u}`);
      let { error } = await supabase.from('menu_items').upsert(peerRow);
      if (error && peerRow.item_code && (isDuplicateItemCodeError(error) || isMissingItemCodeColumn(error))) {
        // The peer already uses this code on another product: everything else still travels.
        unmappedAll.push(`${peerLocId}|item code '${peerRow.item_code}' (already used there)`);
        delete peerRow.item_code;
        ({ error } = await supabase.from('menu_items').upsert(peerRow));
      }
      if (error) {
        console.warn('[setMenuItemScope] peer upsert failed for', peerLocId, error);
        skippedPeers++;
        continue; // skip variants for this peer if parent failed
      }
      notePeerWrite(peerLocId, { ...peerRow, parent_id: null, archived: peerRow.archived ?? existingPeer?.archived ?? false });
      createdCount++;

      // v5.5.12: replicate variant children. Each variant gets a deterministic
      // id per peer (variantMasterId + peerLocSuffix) and parent_id rewritten
      // to point at THIS peer's parent row.
      for (const v of variants) {
        const vMasterId = v.master_id || v.id;
        const peerVariantId = `${vMasterId}_${peerLocSuffix}`;
        if (gate.items.has(peerVariantId)) { unmappedAll.push(`${peerLocId}|size ${v.name} (head office manages it there in the Multi site menu)`); continue; }
        // Variant's own cat: usually inherits parent, occasionally has its own.
        // If it has its own and it's promoted, rewrite. Otherwise inherit
        // peerCat from parent or null.
        const variantPeerCat = v.cat
          ? (peerCatForSourceCat(v.cat, peerLocSuffix) || peerCat || null)
          : null;
        const { data: existingVariant, error: vProbeErr } = await supabase.from('menu_items').select('id').eq('id', peerVariantId).maybeSingle();
        if (vProbeErr) { console.warn('[setMenuItemScope] could not check the peer size, skipped', peerVariantId, vProbeErr); continue; }
        // A size inherits its product's Lock pricing: the product's toggle, not the size's.
        const vAllowed = new Set(resendFields(newScope, { exists: !!existingVariant, lockPricing: !!(item.lockPricing ?? item.lock_pricing) }));
        const vPick = (obj) => Object.fromEntries(Object.entries(obj).filter(([k]) => vAllowed.has(k)));
        const vRemapped = remapForPeer(v, {
          catIdFor: (c) => peerCatForSourceCatAt(c, peerLocId),
          groupIdFor: (g) => modIdMap.get(g) || `${g}_${peerLocSuffix}`,
          parentIdFor: () => null,
          taxRateIdFor: ids.taxRateIdFor, taxProfileIdFor: ids.taxProfileIdFor, centreIdFor: ids.centreIdFor,
        }, ['option_group_order', 'tax_rate_id', 'tax_profile_id', 'centre_id', 'tax_overrides']);
        const vpm = remapPricingMenus(fieldOf(v, 'pricing'), ids.menuIdFor);
        for (const u of [...vRemapped.unmapped, ...vpm.unmapped]) unmappedAll.push(`${peerLocId}|${ids.nameOf(u)} (size ${v.name})`);
        const peerVariantRow = {
          ...vPick({ ...carryVerbatim(v), ...nameColumnsFor(v), ...(vpm.pricing !== undefined ? { pricing: vpm.pricing } : {}) }),
          ...vPick(vRemapped.fields),
          ...vPick(carryResendOnly(v)),
          org_id,
          id: peerVariantId,
          location_id: peerLocId,
          type: v.type ?? 'simple',
          ...vPick({ cat: variantPeerCat, cats: [] }),
          sold_alone: resolveSoldAlone(v),   // never a per-venue override, so always written
          // v5.5.877 (Bug 3): variants can carry their own modifier groups — repoint them too.
          ...vPick({ assigned_modifier_groups: rewriteAssigned(v.assigned_modifier_groups) }),
          scope: newScope,
          master_id: vMasterId,
          parent_id: peerId,
          updated_at: new Date().toISOString(),
        };
        let { error: vErr2 } = await supabase.from('menu_items').upsert(peerVariantRow);
        if (vErr2 && peerVariantRow.item_code && (isDuplicateItemCodeError(vErr2) || isMissingItemCodeColumn(vErr2))) {
          unmappedAll.push(`${peerLocId}|item code '${peerVariantRow.item_code}' (already used there, size ${v.name})`);
          delete peerVariantRow.item_code;
          ({ error: vErr2 } = await supabase.from('menu_items').upsert(peerVariantRow));
        }
        if (vErr2) {
          console.warn('[setMenuItemScope] peer variant upsert failed for', peerLocId, v.id, vErr2);
        } else {
          createdVariants++;
        }
      }
    }

    // v5.5.12: also write scope+master_id onto SOURCE variants so they're
    // marked as shared too (matches the master_id pattern of the parent).
    // Without this, source variants stay scope='local' even after parent is
    // shared — breaking propagateGlobalEdit and confusing the BO list view.
    for (const v of variants) {
      const vMasterId = v.master_id || v.id;
      // 27 Sep 2026: scoped to the venue and checked, like the product's own row above.
      const vs = await updateScopeChecked({ client: supabase, table: 'menu_items', id: v.id, locationId: sourceLocId,
        patch: { scope: newScope, org_id, master_id: vMasterId, updated_at: new Date().toISOString() },
        want: { scope: newScope, org_id, master_id: vMasterId } });
      if (!vs.ok) console.warn('[setMenuItemScope] source variant scope update error for', v.id, vs.error);
    }
  }

  return { ok: true, partial: skippedPeers > 0, action: isFirstPromotion ? 'promoted' : 'rescoped', createdCount, createdVariants, updatedSiblings, categoryAction, unmapped: unmappedAll, skippedPeers, nameTaken: [...new Set(nameTaken)] };
};

/**
 * AN EDIT TO A SHARED OR GLOBAL PRODUCT FOLLOWS TO EVERY VENUE (23 Sep 2026).
 *
 * The previous propagateGlobalEdit existed and nothing called it, so "Global"
 * was a label on a one-time copy: Cappucino was Global at Provo and Location 2
 * and a price change at one never reached the other.
 *
 * Global: every field follows. Shared: everything except what a venue may
 * override (pricing, category, image). Per-venue ids are translated for each
 * sibling's venue; a modifier group the sibling does not have yet is copied
 * there first. Never scope, org or master. Returns what happened.
 */
export const propagateScopedEdit = async (fullItem, changedKeys = null) => {
  if (isMock || !supabase || !fullItem?.id) return { ok: true, propagated: 0 };
  const scope = fullItem.scope || 'local';
  // OWNER ONLY. A copy's ids are the master's with a suffix; propagating from a
  // copy would build every id backwards and corrupt the master. Edits made at a
  // peer stay at that peer.
  if (!isMasterRow(fullItem)) return { ok: true, propagated: 0, skipped: 'not-master' };
  const sourceLocId = fullItem.location_id || fullItem.locationId || (await getLocationId());
  if (!sourceLocId) return { ok: true, propagated: 0 };
  // 12/17. A size takes Lock pricing from its PRODUCT; the size's own flag is never set.
  const parentSrc = fullItem.parentId || fullItem.parent_id || null;
  let parentRow = null;
  if (parentSrc) {
    const { data: pr, error: pErr } = await supabase.from('menu_items').select('id, master_id, lock_pricing, archived').eq('id', parentSrc).maybeSingle();
    if (pErr) return { ok: false, propagated: 0, error: pErr };
    parentRow = pr || null;
  }
  const lockPricing = !!(parentRow ? parentRow.lock_pricing : (fullItem.lockPricing ?? fullItem.lock_pricing));
  const fields = propagatedFields(scope, { lockPricing });
  if (!fields.length) return { ok: true, propagated: 0 };
  // 8. Archiving a Shared product is the venue's own decision; propagating from an
  // archived Shared source would detach every peer's sizes into live standalone rows.
  if (scope !== 'global' && fieldOf(fullItem, 'archived')) return { ok: true, propagated: 0, skipped: 'archived-source' };
  const masterId = fullItem.id;

  const { data: siblings, error: sErr } = await supabase.from('menu_items')
    .select('id, location_id, name, menu_name, archived').eq('master_id', masterId).neq('id', fullItem.id);
  if (sErr) { console.warn('[propagateScopedEdit] siblings:', sErr); return { ok: false, error: sErr }; }
  if (!siblings?.length) return { ok: true, propagated: 0 };

  const editFields = fields.filter((f) => f !== 'sort_order');   // archived follows for Global (propagatedFields), sort_order never
  const verbatim = { ...carryVerbatim(fullItem, editFields), ...nameColumnsFor(fullItem) };
  if (editFields.includes('archived')) { const ar = fieldOf(fullItem, 'archived'); if (ar !== undefined) verbatim.archived = !!ar; }
  for (const k of Object.keys(verbatim)) if (!editFields.includes(k)) delete verbatim[k];
  const rawGroups = fullItem.assignedModifierGroups ?? fullItem.assigned_modifier_groups;
  const groupIds = (Array.isArray(rawGroups) ? rawGroups : []).map((a) => (typeof a === 'string' ? a : a?.groupId)).filter(Boolean);
  const changed = new Set((changedKeys || []).map((k) => String(k).replace(/[A-Z]/g, (c) => '_' + c.toLowerCase())));
  const groupsTouched = !changedKeys || changed.has('assigned_modifier_groups') || changed.has('option_group_order');
  const { org_id, otherLocationIds } = await memo60(`org:${sourceLocId}`, () => getOrgPeerLocations(sourceLocId));
  const venueNames = new Map();
  try { const { data: ls } = await supabase.from('locations').select('id,name').in('id', otherLocationIds); for (const l of ls || []) venueNames.set(String(l.id), l.name); } catch { /* names are a courtesy */ }

  // Categories: the peer copy must EXIST before its id is written. A shared
  // category missing at the peer is recreated (the Location 2 case); a LOCAL
  // category is promoted the way a share does; if that fails the category is
  // left as the peer has it rather than nulled.
  const catCache = new Map();
  const peerCatId = async (catId, peerLocId) => {
    if (!catId) return null;
    const key = `${catId}|${peerLocId}`;
    if (catCache.has(key)) return catCache.get(key);
    let answer = null;
    try {
      const { data: c } = await supabase.from('menu_categories').select('*').eq('id', catId).maybeSingle();
      if (c) {
        if ((c.scope || 'local') === 'local') await setMenuCategoryScope(c, scope);
        const master = await masterCategoryOf(c);
        const want = peerCatIdAt(master.id, master.location_id, peerLocId);
        const { data: there } = await supabase.from('menu_categories').select('id').eq('id', want).maybeSingle();
        if (!there) await memo60(`cat:${master.id}|${master.scope || scope}`, () => setMenuCategoryScope(master, master.scope || scope));
        const { data: again } = await supabase.from('menu_categories').select('id').eq('id', want).maybeSingle();
        answer = again ? want : null;
      }
    } catch (e) { console.warn('[propagateScopedEdit] category at peer:', e?.message || e); answer = null; }
    catCache.set(key, answer);
    return answer;
  };

  let propagated = 0; const unmapped = []; const failed = []; const nameTaken = [];
  // Rule 12 at each venue (15 Dec 2026 review): a size is left out of the rule, and so is a spacer.
  const copyInNameRule = !parentSrc && inNameRule({ type: fieldOf(fullItem, 'type') ?? 'simple' });
  // 17 Oct 2026 (Multi site menu round 2): copies head office manages are never written here.
  const managedRead = await readManagedAt(supabase, [...new Set(siblings.map((x) => x.location_id).filter(Boolean))]);
  for (const sib of siblings) {
    if (!sib.location_id || sib.location_id === sourceLocId) continue;
    const venue = venueNames.get(String(sib.location_id)) || sib.location_id;
    const gate = gateFor(managedRead, sib.location_id);
    if (gate.blocked) { failed.push({ id: sib.id, venue, error: gate.words }); continue; }
    if (gate.items.has(sib.id)) { unmapped.push(`${venue}|left as head office published it (Multi site menu)`); continue; }
    const suffix = peerSuffixOf(sib.location_id);
    let ids;
    try { ids = await peerIdMapsFor(sourceLocId, sib.location_id); }
    catch (e) { failed.push({ id: sib.id, venue, error: e?.message || String(e) }); continue; }
    // Groups: only when the assignment changed, or a peer copy is missing.
    let modIdMap = new Map();
    if (groupIds.length && editFields.includes('assigned_modifier_groups')) {
      let missing = groupsTouched;
      if (!missing) {
        const { data: have } = await supabase.from('modifier_groups').select('id').in('id', groupIds.map((g) => `${g}_${suffix}`));
        missing = (have || []).length < groupIds.length;
      }
      if (missing) modIdMap = await shareModifierGroupsToLocation(groupIds, sourceLocId, sib.location_id, org_id, scope, 'edit', managedRead);
    }
    const catIds = new Map(); let catUnknown = false;
    for (const c of [fullItem.cat, ...(Array.isArray(fullItem.cats) ? fullItem.cats : [])].filter(Boolean)) {
      if (!catIds.has(c)) { const v = await peerCatId(c, sib.location_id); catIds.set(c, v); if (!v) catUnknown = true; }
    }
    // 9/15. A size whose parent cannot be resolved keeps the parent the peer has.
    const parentPeer = parentRow ? `${parentRow.master_id || parentRow.id}_${suffix}` : null;
    const peerFields = editFields.filter((f) => f !== 'archived' && !(parentSrc && !parentRow && f === 'parent_id'));
    if (parentSrc && !parentRow) unmapped.push(`${venue}|parent (left as that venue has it)`);
    const remapped = remapForPeer(fullItem, {
      catIdFor: (c) => catIds.get(c) || null,
      groupIdFor: (g) => modIdMap.get(g) || (groupIds.includes(g) ? `${g}_${suffix}` : null),
      parentIdFor: () => parentPeer,
      taxRateIdFor: ids.taxRateIdFor, taxProfileIdFor: ids.taxProfileIdFor, centreIdFor: ids.centreIdFor,
    }, peerFields);
    if (catUnknown) { delete remapped.fields.cat; delete remapped.fields.cats; unmapped.push(`${venue}|category (left as that venue has it)`); }
    for (const u of (modIdMap.unmapped || [])) unmapped.push(`${venue}|${u}`);
    for (const w of (modIdMap.nameTaken || [])) nameTaken.push(w);
    const pm = remapPricingMenus(verbatim.pricing, ids.menuIdFor);
    const patch = { ...verbatim, ...(verbatim.pricing !== undefined ? { pricing: pm.pricing } : {}), ...remapped.fields, updated_at: new Date().toISOString() };
    // Rule 12 at that venue (lib/menuRules.js shareCopyNameCheck): a rename at the owning venue
    // never puts a taken name on this copy, and a Global unarchive never brings it back beside a
    // live item of its name. The copy keeps its name, or stays archived, and the words say so.
    // Only a new name on a live copy, or a copy coming back, is read for: an ordinary edit (a price,
    // a picture) reads nothing more than it did.
    const writesName = SHARE_NAME_COLUMNS.some((k) => patch[k] !== undefined);
    const restoring = sib.archived === true && patch.archived === false;
    const renaming = writesName && sib.archived !== true
      && itemDisplayName(patch).trim().toLowerCase() !== itemDisplayName(sib).trim().toLowerCase();
    if (copyInNameRule && (renaming || restoring)) {
      const nextName = itemDisplayName(writesName ? patch : sib).trim();
      const named = await peerNameCheck(sib.location_id, { name: nextName, type: fieldOf(fullItem, 'type') ?? 'simple', ownIds: [sib.id], masterId, existing: sib, restoring });
      if (named.failed) { failed.push({ id: sib.id, venue, error: 'the item names there could not be checked, so nothing was changed. Save it again in a minute' }); continue; }
      const { check } = named;
      if (check) {
        if (firstTelling(sib.id, check, nextName)) nameTaken.push(shareNameWords({ venue, name: nextName, check, existing: sib }));
        if (check.action === 'keepName') for (const k of SHARE_NAME_COLUMNS) delete patch[k];
        if (check.action === 'keepArchived') delete patch.archived;
      }
    }
    for (const u of [...remapped.unmapped, ...pm.unmapped]) unmapped.push(`${venue}|${ids.nameOf(u)}`);
    let { data: wrote, error } = await supabase.from('menu_items').update(patch).eq('id', sib.id).select('id');
    if (error && patch.item_code && (isDuplicateItemCodeError(error) || isMissingItemCodeColumn(error))) {
      unmapped.push(`${venue}|item code '${patch.item_code}' (already used there)`);
      delete patch.item_code;
      ({ data: wrote, error } = await supabase.from('menu_items').update(patch).eq('id', sib.id).select('id'));
    }
    // A refusal (RLS) answers with no error and no rows: that is a failure too.
    if (error || !wrote?.length) { failed.push({ id: sib.id, venue, error: error?.message || (error ? String(error) : 'the venue did not accept the change') }); continue; }
    notePeerWrite(sib.location_id, { id: sib.id, ...patch });
    propagated++;
  }
  return { ok: failed.length === 0, propagated, failed, unmapped, nameTaken: [...new Set(nameTaken)], error: failed[0]?.error };
};

/**
 * A NEW VENUE GETS EVERY SHARED AND GLOBAL PRODUCT (23 Sep 2026).
 *
 * Peter: "if we add a new location these products hit that location also".
 * A venue is a peer the moment it exists, so every master in the organisation
 * that has no copy here yet is re-sent by its owner. Categories and modifier
 * groups come with it, exactly as a share does. Sequential, like the bulk strip.
 */
/**
 * 15 Dec 2026 review (rule 12): a master this venue already has its own live item of the same
 * name for is never copied here (setMenuItemScope skips it), so it would be listed as "not here
 * yet" for good and every Pull refused again. Those are split out as `held` (with the item here
 * that has the name), for one plain line; `missing` is what a Pull can really bring in.
 * Returns { missing, held: [{ master, clash }] }.
 */
export const readSharedMastersMissingAt = async (locationId) => {
  const none = { missing: [], held: [] };
  if (isMock || !supabase || !locationId) return none;
  const { data: here } = await supabase.from('locations').select('org_id').eq('id', locationId).maybeSingle();
  if (!here?.org_id) return none;
  const { data: peers } = await supabase.from('locations').select('id').eq('org_id', here.org_id).neq('id', locationId);
  const peerIds = (peers || []).map((l) => l.id);
  if (!peerIds.length) return none;
  const { data: masters, error } = await supabase.from('menu_items').select('*')
    .in('location_id', peerIds).in('scope', ['shared', 'global']).is('parent_id', null).eq('archived', false).limit(2000);
  if (error) { console.warn('[listSharedMastersMissingAt]', error); return none; }
  const suffix = peerSuffixOf(locationId);
  const wantIds = (masters || []).map((m) => `${m.master_id || m.id}_${suffix}`);
  const present = [];
  for (let i = 0; i < wantIds.length; i += 200) {
    const { data } = await supabase.from('menu_items').select('id').in('id', wantIds.slice(i, i + 200));
    for (const r of data || []) present.push(r.id);
  }
  const missing = missingMasters(masters, present, locationId);
  if (!missing.length) return none;
  const { rows: here2 } = await readAllRows(() => supabase.from('menu_items')
    .select('id, name, menu_name, type, parent_id, archived, master_id')
    .eq('location_id', locationId).eq('archived', false).order('id'));
  // Names unreadable: every one is offered, as before (the share still checks each name itself).
  if (!here2) return { missing, held: [] };
  return splitHeldByName(missing, here2, locationId);
};
/** The masters a Pull can bring in here (readSharedMastersMissingAt's `missing`). */
export const listSharedMastersMissingAt = async (locationId) => (await readSharedMastersMissingAt(locationId)).missing;

export const pullSharedProductsTo = async (locationId, { onProgress, shouldStop } = {}) => {
  const targets = await listSharedMastersMissingAt(locationId);
  if (!targets.length) return { total: 0, done: 0, ok: [], failed: [], promoted: 0, rescoped: 0, demoted: 0, copies: 0, stopped: false };
  clearShareMemos();
  // Each master is re-sent by its OWNER (setMenuItemScope runs from the master row),
  // which copies it to every peer including this one.
  return runBulkScope({ targets, scope: null, setScope: (m) => setMenuItemScope(m, m.scope), onProgress, shouldStop });
};

/**
 * AN EDIT TO A MODIFIER GROUP FOLLOWS TO ITS COPIES AT OTHER VENUES (23 Sep 2026).
 *
 * A group copied by sharing lives at the peer as `<id>_<venue suffix>`. Its
 * name, min, max, selection type, order and every option (with nested groups
 * and sold-alone sub-items pointed at the peer's copies) are refreshed. A group
 * that was never shared has no copies and nothing happens. Runs from the
 * OWNING venue only: a copy's id already carries a suffix.
 */
export const propagateModifierGroupEdit = async (group) => {
  if (isMock || !supabase || !group?.id) return { ok: true, propagated: 0 };
  const sourceLocId = group.location_id || group.locationId || tabVenue() || (await getLocationId());
  if (!sourceLocId) return { ok: true, propagated: 0 };
  const { org_id, otherLocationIds } = await getOrgPeerLocations(sourceLocId);
  if (!org_id || !otherLocationIds.length) return { ok: true, propagated: 0 };
  // A copy of a group is `<id>_<suffix of THIS venue>`; only the owner propagates.
  if (new RegExp(`_${peerSuffixOf(sourceLocId)}$`).test(String(group.id))) return { ok: true, propagated: 0, skipped: 'not-master' };
  const peerIds = otherLocationIds.map((l) => `${group.id}_${peerSuffixOf(l)}`);
  const { data: copies, error } = await supabase.from('modifier_groups').select('id, location_id').in('id', peerIds);
  if (error) { console.warn('[propagateModifierGroupEdit] copies:', error); return { ok: false, error }; }
  // The sub-items copied with the group take a scope. Use the widest scope of any
  // source product carrying this group, so a Global product's sub-items stay Global.
  const { data: carriers } = await supabase.from('menu_items').select('scope, assigned_modifier_groups')
    .eq('location_id', sourceLocId).in('scope', ['shared', 'global']).limit(500);
  const usesGroup = (row) => (Array.isArray(row?.assigned_modifier_groups) ? row.assigned_modifier_groups : [])
    .some((a) => (typeof a === 'string' ? a : a?.groupId) === group.id);
  const scope = (carriers || []).some((r) => r.scope === 'global' && usesGroup(r)) ? 'global' : 'shared';
  let propagated = 0;
  const blockedAt = [];
  const nameTaken = [];   // rule 12 at each venue: sub item copies a taken name stopped or held back
  const managedRead = await readManagedAt(supabase, (copies || []).map((c) => c.location_id));
  for (const copy of copies || []) {
    // shareModifierGroupsToLocation upserts the group AND its nested groups and
    // sub-items at that venue with every option rule intact, which is exactly a refresh.
    // 17 Oct 2026: a copy head office manages (Multi site menu) is skipped there.
    const idMap = await shareModifierGroupsToLocation([group.id], sourceLocId, copy.location_id, org_id, scope, 'edit', managedRead);
    if (idMap.blocked) { blockedAt.push(copy.location_id); continue; }
    for (const w of (idMap.nameTaken || [])) nameTaken.push(w);
    if (idMap.has(group.id) && !idMap.skippedManaged.has(group.id)) propagated++;
  }
  if (blockedAt.length) return { ok: false, propagated, nameTaken: [...new Set(nameTaken)], error: new Error(`The change was not copied to ${blockedAt.length} other site${blockedAt.length === 1 ? '' : 's'}: could not check which option groups the Multi site menu manages there. Save it again in a minute.`) };
  return { ok: true, propagated, nameTaken: [...new Set(nameTaken)] };
};



// ──────────────────────────────────────────────────────────────────
// v4.7.3 — Category promote/demote, mirrors setMenuItemScope.
// ──────────────────────────────────────────────────────────────────

export const setMenuCategoryScope = async (cat, newScope, _visited = new Set()) => {
  if (isMock) return { ok: true };
  if (!supabase) return { ok: false, error: 'no supabase' };
  if (!cat?.id) return { ok: false, error: 'no cat id' };
  if (!['local', 'shared', 'global'].includes(newScope)) return { ok: false, error: 'invalid scope' };

  const currentScope = cat.scope || 'local';
  // A COPY redirects to its master (round-2 review, 23 Sep): every peer id is
  // <master>_<suffix>, and the owner's own row is the bare master id. Sharing
  // from a copy addressed the owner with a suffixed id and created a duplicate.
  if (newScope !== 'local' && !isMasterRow(cat)) {
    const master = await masterCategoryOf(cat);
    if (master && master.id !== cat.id) return setMenuCategoryScope(master, newScope, _visited);
  }
  const sourceLocId = cat.location_id || (await getLocationId());
  if (!sourceLocId) return { ok: false, error: 'no location id' };

  // 27 Sep 2026: the sharing columns are written scoped to the venue and checked
  // (updateScopeChecked); a write the database refused used to read as done.
  if (newScope === 'local') {
    const r = await updateScopeChecked({ client: supabase, table: 'menu_categories', id: cat.id, locationId: sourceLocId,
      patch: { scope: 'local', org_id: null, master_id: null, updated_at: new Date().toISOString() } });
    if (!r.ok) { console.error('[setMenuCategoryScope] demote error:', r.error); return { ok: false, error: r.error }; }
    return { ok: true, action: 'demoted', affected: 1 };
  }

  const { org_id, otherLocationIds } = await getOrgPeerLocations(sourceLocId);
  if (!org_id) return { ok: false, error: 'this location is not in an org — cannot share' };

  const masterId = cat.master_id || cat.id;
  const isFirstPromotion = currentScope === 'local';

  const sourcePatch = { scope: newScope, org_id, master_id: masterId, updated_at: new Date().toISOString() };
  const s1 = await updateScopeChecked({ client: supabase, table: 'menu_categories', id: cat.id, locationId: sourceLocId,
    patch: sourcePatch, want: { scope: newScope, org_id, master_id: masterId } });
  if (!s1.ok) { console.error('[setMenuCategoryScope] source update error:', s1.error); return { ok: false, error: s1.error }; }

  let createdCount = 0;
  let updatedSiblings = 0;

  // 23 Sep 2026: re-sharing used to flip scope on sibling categories and stop.
  // Location 2 had 7 shared products pointing at a category that did not exist
  // there. The peer loop below now runs every time: upsert creates what is
  // missing and refreshes what is there (a peer's own photo is still kept).
  if (!isFirstPromotion) {
    const { error, count } = await supabase.from('menu_categories')
      .update({ scope: newScope, updated_at: new Date().toISOString() }, { count: 'exact' })
      .eq('master_id', masterId)
      .neq('id', cat.id);
    if (error) console.warn('[setMenuCategoryScope] sibling rescope error:', error);
    else updatedSiblings = count || 0;
  }
  {
    _visited.add(cat.id);
    // v5.5.877 (Bug 2, hierarchy): if this is a SUB-category, promote its parent
    // first so the peer sub-category can nest under the peer parent instead of
    // being flattened to a root. Bounded by _visited — category trees are acyclic,
    // and this also guards against corrupt self-referential data.
    let parentMasterId = null;
    let parentMasterLocId = null;
    const srcParentId = cat.parent_id ?? cat.parentId ?? null;
    if (srcParentId && !_visited.has(srcParentId)) {
      try {
        const { data: parentCat } = await supabase.from('menu_categories').select('*')
          .eq('id', srcParentId).eq('location_id', sourceLocId).maybeSingle();
        if (parentCat) {
          // 23 Sep 2026: always, so a missing peer PARENT is recreated before the
          // sub category is written pointing at it.
          await setMenuCategoryScope(parentCat, (parentCat.scope || 'local') === 'local' ? newScope : parentCat.scope, _visited);
          const { data: pFresh } = await supabase.from('menu_categories')
            .select('master_id, id').eq('id', srcParentId).maybeSingle();
          parentMasterId = pFresh?.master_id || pFresh?.id || parentCat.id;
          const pm = await masterCategoryOf({ id: srcParentId, master_id: parentMasterId });
          parentMasterLocId = pm?.location_id || null;
        }
      } catch (e) { console.warn('[setMenuCategoryScope] parent promote threw:', e?.message || e); }
    }

    // The menu the category comes from (a sub category with none uses its parent's), used to
    // name the menu a venue with no menu gets.
    let sourceMenuId = cat.menu_id ?? cat.menuId ?? null;
    if (!sourceMenuId && srcParentId) {
      try {
        const { data: p } = await supabase.from('menu_categories').select('menu_id').eq('id', srcParentId).maybeSingle();
        sourceMenuId = p?.menu_id || null;
      } catch { sourceMenuId = null; }
    }

    const baseRow = {
      label: cat.label,
      icon: cat.icon ?? null,
      color: cat.color ?? null,
      accounting_group: cat.accounting_group ?? cat.accountingGroup ?? '',
      sort_order: cat.sort_order ?? cat.sortOrder ?? 0,
      is_special: cat.is_special ?? cat.isSpecial ?? false,
      default_course: cat.default_course ?? cat.defaultCourse ?? 1,
      spacer_slots: cat.spacer_slots ?? cat.spacerSlots ?? [],
      scope: newScope,
      org_id,
      master_id: masterId,
      lock_pricing: cat.lock_pricing ?? cat.lockPricing ?? false,
      // v5.8.65: the photo is shared with the category (decision 4). Only when the
      // source row has one, so a pre-migration row never sends an unknown column.
      ...categoryImageField(cat),
      updated_at: new Date().toISOString(),
    };
    for (const peerLocId of otherLocationIds) {
      if (peerLocId === sourceLocId) continue;   // the owner's own row is the master; never a suffixed copy
      const peerSuffix = peerLocId.slice(-8);
      const peerId = `${masterId}_${peerSuffix}`;
      // v5.5.877 (Bug 2): give the peer category real MENU MEMBERSHIP. The old
      // code wrote menu_id:null with NO menu_category_links row, so on every
      // surface that pins a menu (POS/Bar/Kiosk/Online/Catering) the peer category
      // — and therefore the shared item inside it — was invisible; it only showed
      // on MPOS (its null-menu escape hatch) or when no menu was pinned. Attach the
      // peer category to the peer location's default menu (or its first menu) via
      // BOTH menu_id and a link row: read paths accept either, so writing both is
      // robust to convention drift. parent_id is rewritten to the peer parent so
      // sub-categories stay nested rather than flattening to roots.
      // v5.8.73: a venue with no menu gets one (ensurePeerMenu), never a category on no menu.
      const peerMenuId = await ensurePeerMenu(peerLocId, sourceMenuId, org_id);
      const peerParentId = parentMasterId ? peerCatIdAt(parentMasterId, parentMasterLocId, peerLocId) : null;
      const peerRow = { ...baseRow, id: peerId, location_id: peerLocId, menu_id: peerMenuId, parent_id: peerParentId };
      // v5.8.65: sharing again (local, then shared) reuses the same peer ids. A peer venue
      // that added its OWN photo meanwhile keeps it: the photo is only sent to a peer row
      // that has none (same rule as peerPhotoTargets). If the check fails, leave it alone.
      // 23 Sep 2026: a peer category that already exists keeps its own photo,
      // its menu, its parent when the source has none, and (Shared) its order.
      // Only a missing one is created and linked to a menu.
      const { data: existingPeer, error: exErr } = await supabase
        .from('menu_categories').select('id,image,menu_id,parent_id,sort_order').eq('id', peerId).maybeSingle();
      if (exErr) { console.warn('[setMenuCategoryScope] could not check the peer category, skipped', peerLocId, exErr); continue; }
      if (existingPeer) {
        if (categoryPhotoUrl(existingPeer)) delete peerRow.image;
        if (existingPeer.menu_id) peerRow.menu_id = existingPeer.menu_id;
        if (!peerParentId && existingPeer.parent_id) peerRow.parent_id = existingPeer.parent_id;
        if (newScope !== 'global' && existingPeer.sort_order != null) peerRow.sort_order = existingPeer.sort_order;
      }
      const { error } = await supabase.from('menu_categories').upsert(peerRow);
      if (error) { console.warn('[setMenuCategoryScope] peer upsert failed for', peerLocId, error); continue; }
      createdCount++;
      if (peerMenuId && !(existingPeer && existingPeer.menu_id)) {
        const linkRes = await linkCategoryToMenu(peerMenuId, peerId, baseRow.sort_order ?? 0);
        if (!linkRes?.ok) console.warn('[setMenuCategoryScope] peer menu link failed for', peerLocId, linkRes?.error);
      }
    }
  }

  return { ok: true, action: isFirstPromotion ? 'promoted' : 'rescoped', createdCount, updatedSiblings };
};


// ──────────────────────────────────────────────────────────────────
// v4.7.4 — Category ↔ Menu join helpers
//
// menu_categories.menu_id is kept as the legacy "primary menu" pointer
// (unchanged when a cat is created via the existing flow). The new
// menu_category_links table (added by v4.6.0 migration) holds
// additional menu memberships, enabling one category to appear in
// many menus without duplication.
//
// At read time, a cat is considered "in menu M" if either:
//   - cat.menu_id === M, OR
//   - a row exists in menu_category_links with (menu_id=M, category_id=cat.id)
// ──────────────────────────────────────────────────────────────────

export const fetchMenuCategoryLinks = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || !supabase) return { data: [], error: null };
  // Pull all link rows whose menu belongs to this location. menu_category_links
  // doesn't have a location_id column, so we join via menus.
  const { data: locMenus, error: e1 } = await supabase
    .from('menus').select('id').eq('location_id', locationId);
  if (e1) return { data: [], error: e1 };
  if (!locMenus?.length) return { data: [], error: null };
  const menuIds = locMenus.map(m => m.id);
  return await supabase
    .from('menu_category_links')
    .select('menu_id, category_id, sort_order')
    .in('menu_id', menuIds);
};

export const linkCategoryToMenu = async (menuId, categoryId, sortOrder = 0) => {
  if (isMock) return { ok: true };
  if (!supabase) return { ok: false, error: 'no supabase' };
  if (!menuId || !categoryId) return { ok: false, error: 'menuId and categoryId required' };
  const { error } = await supabase
    .from('menu_category_links')
    .upsert({ menu_id: menuId, category_id: categoryId, sort_order: sortOrder }, { onConflict: 'menu_id,category_id' });
  if (error) { console.error('[linkCategoryToMenu]', error); return { ok: false, error }; }
  return { ok: true };
};

export const unlinkCategoryFromMenu = async (menuId, categoryId) => {
  if (isMock) return { ok: true };
  if (!supabase) return { ok: false, error: 'no supabase' };
  if (!menuId || !categoryId) return { ok: false, error: 'menuId and categoryId required' };
  const { error } = await supabase
    .from('menu_category_links')
    .delete()
    .eq('menu_id', menuId)
    .eq('category_id', categoryId);
  if (error) { console.error('[unlinkCategoryFromMenu]', error); return { ok: false, error }; }
  return { ok: true };
};

// ── Discounts ─────────────────────────────────────────────────────────────────

export const fetchDiscounts = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  return supabase
    .from('discounts')
    .select('*')
    .eq('location_id', locationId)
    .order('sort_order');
};

export const fetchActiveDiscounts = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  return supabase
    .from('discounts')
    .select('*')
    .eq('location_id', locationId)
    .eq('active', true)
    .order('sort_order');
};

export const upsertDiscount = async (discount, locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  const dbRow = {
    id:               discount.id,
    location_id:      locationId,
    name:             discount.name || 'Discount',
    type:             discount.type || 'percent',
    value:            discount.value ?? 0,
    scope:            discount.scope || 'global',
    category_ids:     discount.categoryIds || discount.category_ids || [],
    requires_manager: discount.requiresManager ?? discount.requires_manager ?? false,
    active:           discount.active ?? true,
    sort_order:       discount.sortOrder ?? discount.sort_order ?? 0,
    // v5.11.92 (20261023a): Staff, Comp or Loyalty (null = an ordinary discount). The till copies it
    // onto the check discount; the database's sales day totals count those lines on their own.
    kind:             cleanDiscountKind(discount.kind),
    updated_at:       new Date().toISOString(),
  };
  const result = await supabase.from('discounts').upsert(dbRow, { onConflict: 'id' });
  // Before 20261023a is run the column is not there: save everything else once more without it, and
  // say so (kindNotSaved), so the Discounts screen never breaks on a database that is behind.
  if (result.error && isMissingKindColumn(result.error)) {
    const { kind: _kind, ...withoutKind } = dbRow;
    const retry = await supabase.from('discounts').upsert(withoutKind, { onConflict: 'id' });
    if (retry.error) console.error('[DB] discounts upsert failed:', retry.error.message);
    return { ...retry, kindNotSaved: true };
  }
  if (result.error) console.error('[DB] discounts upsert failed:', result.error.message);
  return result;
};

export const deleteDiscount = async (id) => {
  if (isMock) return { data: null, error: null };
  // v5.5.279: location_id guard — never delete across tenants
  const locationId = tabVenue() || await getLocationId();
  return supabase.from('discounts').delete().eq('id', id).eq('location_id', locationId);
};

// ── Auto-discount rules ──────────────────────────────────────────────────────

export const fetchDiscountRules = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  return supabase
    .from('discount_rules')
    .select('*')
    .eq('location_id', locationId)
    .order('priority', { ascending: false });
};

// v5.11.81: the venue's ONE table service charge rule (lib/venueServiceRule.js; the database's
// venue_service_rule, migration 20261020a, callable by a QR guest). Resolves the rule
// ({ enabled, rate, applyTo, minCovers } or { enabled: false }), or null when it cannot be read
// (the database update not run yet, offline): the caller then keeps its own rule, as before.
export const fetchVenueServiceRule = async (locationId) => {
  if (isMock || !locationId || !supabase) return null;
  try {
    const { data, error } = await supabase.rpc('venue_service_rule', { p_location_id: locationId });
    if (error || !data || typeof data !== 'object') return null;
    return data;
  } catch { return null; }
};

// v5.11.81 round 1 ("the QR pay button waits up to 4 seconds for the service rule"): one read per
// venue per page visit. The QR menu page starts it as it loads (prefetch), so by checkout the rule
// is usually known and Pay is never held. A rule read is kept; a failed read (null) is asked again
// next time. peekVenueServiceRule answers at once: the rule, or undefined while it is not known.
const _venueRuleCache = new Map();   // locationId -> { promise, value }
export const venueServiceRuleCached = (locationId) => {
  if (!locationId) return Promise.resolve(null);
  const hit = _venueRuleCache.get(locationId);
  if (hit) return hit.promise;
  const entry = { value: undefined, promise: null };
  entry.promise = fetchVenueServiceRule(locationId).then((r) => {
    if (r) entry.value = r; else _venueRuleCache.delete(locationId);
    return r || null;
  }, () => { _venueRuleCache.delete(locationId); return null; });
  _venueRuleCache.set(locationId, entry);
  return entry.promise;
};
export const peekVenueServiceRule = (locationId) => (locationId ? _venueRuleCache.get(locationId)?.value : undefined);

export const fetchActiveDiscountRules = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  return supabase
    .from('discount_rules')
    .select('*')
    .eq('location_id', locationId)
    .eq('active', true)
    .order('priority', { ascending: false });
};

export const upsertDiscountRule = async (rule, locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId();
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No location') };
  const dbRow = {
    id:                   rule.id,
    location_id:          locationId,
    name:                 rule.name || 'Auto discount',
    active:               rule.active ?? true,
    trigger_type:         rule.triggerType || rule.trigger_type || 'buy_x',
    trigger_category_ids: rule.triggerCategoryIds || rule.trigger_category_ids || [],
    trigger_qty:          rule.triggerQty ?? rule.trigger_qty ?? 2,
    reward_type:          rule.rewardType || rule.reward_type || 'percent',
    reward_value:         rule.rewardValue ?? rule.reward_value ?? 0,
    reward_qty:           rule.rewardQty ?? rule.reward_qty ?? 1,
    reward_category_ids:  rule.rewardCategoryIds || rule.reward_category_ids || [],
    channels:             rule.channels || { pos: true, online: true, qr: true, kiosk: true },
    trigger_groups:       rule.triggerGroups || rule.trigger_groups || null,
    schedule:             rule.schedule || null,
    priority:             rule.priority ?? 0,
    sort_order:           rule.sortOrder ?? rule.sort_order ?? 0,
    updated_at:           new Date().toISOString(),
  };
  const result = await supabase.from('discount_rules').upsert(dbRow, { onConflict: 'id' });
  if (result.error) console.error('[DB] discount_rules upsert failed:', result.error.message);
  return result;
};

export const deleteDiscountRule = async (id) => {
  if (isMock) return { data: null, error: null };
  // v5.5.279: location_id guard — never delete across tenants
  const locationId = tabVenue() || await getLocationId();
  return supabase.from('discount_rules').delete().eq('id', id).eq('location_id', locationId);
};

// ── Stock levels (v5.5.239) ──────────────────────────────────────────────────
// Cross-device stock tracking. Replaces in-memory-only dailyCounts with a
// Supabase-backed source of truth synced via Realtime.

export const fetchStockLevels = async (locationId = null) => {
  if (isMock) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo') return { data: [], error: null };
  return supabase.from('stock_levels').select('item_id, par, remaining').eq('location_id', locationId);
};

export const upsertStockLevel = async (itemId, par, remaining = null, locationId = null) => {
  if (isMock) return { data: null, error: null };
  // TRAINING MODE: don't overwrite real daily stock counts / par levels.
  if (isTrainingMode()) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo') {
    console.error('[upsertStockLevel] could not resolve locationId');
    return { data: null, error: new Error('No locationId') };
  }
  return supabase.from('stock_levels').upsert({
    location_id: locationId,
    item_id: itemId,
    par: par,
    remaining: remaining ?? par,
    updated_at: new Date().toISOString(),
  }, { onConflict: 'location_id,item_id' });
};

export const deleteStockLevel = async (itemId, locationId = null) => {
  if (isMock) return { data: null, error: null };
  // TRAINING MODE: don't delete real stock-level tracking.
  if (isTrainingMode()) return { data: null, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo') return { data: null, error: new Error('No locationId') };
  return supabase.from('stock_levels').delete().eq('location_id', locationId).eq('item_id', itemId);
};

export const decrementStockRPC = async (itemId, qty = 1, locationId = null) => {
  if (isMock) return { data: { tracked: false }, error: null };
  // TRAINING MODE: never move real stock. Covers POS, kiosk and online paths.
  if (isTrainingMode()) return { data: { tracked: false }, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo') return { data: { tracked: false }, error: null };
  return supabase.rpc('decrement_stock', { p_location_id: locationId, p_item_id: itemId, p_qty: qty });
};

export const restoreStockRPC = async (itemId, qty = 1, locationId = null) => {
  if (isMock) return { data: { tracked: false }, error: null };
  // TRAINING MODE: nothing was decremented, so don't touch real stock.
  if (isTrainingMode()) return { data: { tracked: false }, error: null };
  if (!locationId || locationId === 'loc-demo') locationId = await getLocationId().catch(() => null);
  if (!locationId || locationId === 'loc-demo') return { data: { tracked: false }, error: null };
  return supabase.rpc('restore_stock', { p_location_id: locationId, p_item_id: itemId, p_qty: qty });
};

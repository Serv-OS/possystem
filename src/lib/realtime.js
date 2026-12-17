/**
 * realtime.js — Supabase Realtime subscriptions
 *
 * In mock mode (no Supabase configured): does nothing, BroadcastChannel handles sync.
 * In production: subscribes to Postgres changes and updates the Zustand store.
 *
 * One subscription per table, scoped to the current location_id.
 * Each change event calls the appropriate store action to update state.
 */

import { supabase, isMock, LOCATION_ID, isBackOfficeMode, isHostStandMode } from './supabase';
import { applyQueueRealtimeEvent, applyTabRealtimeEvent, queueFromRow } from '../sync/QueueSync';
import { applyWaitlistRealtimeEvent } from '../sync/WaitlistSync';
import { reassertSession } from '../sync/SessionSync';
import { isSessionClosed } from '../sync/sessionClosure';
import { decideOnDelete } from './bookings/standSessionSync.js';
import { playOrderChime } from './orderChime';
import { receiveKioskAlertRow, kioskAlertsRealtimeStarted, kioskAlertsRealtimeStopped, restoreKioskAlerts } from './kioskStaffAlerts';
import { isDeliveryAutoReceipt, startDeviceStatusWatch, isUrbanpiperConnected } from './deliveryAppPush';
import { isDeliveryAppSource, DELIVERY_APP_SOURCES, channelCheckId } from '../../supabase/functions/_shared/deliveryApp.js';
import { bookOnArrival, routeOnServerAccept, bookOnServerCollected, isReplacedCancel, isPlatformAccepted, routeOnArrival, receiptAtKitchenTime, bookOnCatchUp, CATCH_UP_BOOK_HOURS, BOOKABLE_STATUSES } from './urbanpiperPos.js';
import { channelCancelAlert } from './ezcaterCatering';
import { closedCheckRefundFields, closedCheckTaxFields, serverTipFields } from './closedCheckRefundFields';
import { resolvePushSnapshot, isNewerPush } from './configPushReceive';
import { createMsmTillWatch, startMsmCatchUp, isUnattendedDevice, markSeen } from './msm/msmTillWatch.js';
import { fetchMenuStockFacts, mergeStockFacts } from './menuStockFacts.js';
import { applyPrinterRow } from './print/printerRegistrySync.js';
import { merge86, stockRowNeeds86Refresh } from './eightySixSync.js';
// v5.6.83: the same prepend-only ceiling the store applies. Cross-device inserts and
// refund echoes land here, so capping only the local sale paths would still let a busy
// venue grow this array without limit.
import { capClosedChecks, isMenuRowPending } from '../store';
import { mapMenuItemRow as mapItemRow, mapTaxRateRow, srvNewer } from './rowMapping';
import { getLocationConfig, clearLocationConfigCache } from './locationTime';
// 12 Oct 2026 (Coffee Boy Preston, QR drinks on the Food screen): the channel auto route no
// longer starts here on the word of a storage flag. ONE rule says whether this page is the
// venue's master till (lib/masterTill.js), and a gate holds the route until the till holds the
// venue's menu (sync/ChannelAutoRouter.js). Nothing in these reads the network per order.
import { isMasterTillHere } from './masterTillDevice';
import { queueRowToRouteOrder } from './channelRouteGate';
import { startChannelAutoRouter, stopChannelAutoRouter, offerLiveOrder, requestCatchUp } from '../sync/ChannelAutoRouter';

let channels = [];
let _rtLocation = null;   // the location the current channel set is subscribed to (for idempotency)
// 17 Oct 2026 (Multi site menu): one idle watcher and one catch up per page.
let _msmWatch = null;
let _msmCatchUpStop = null;
let _upDeviceWatchStop = null;   // UrbanPiper device_status: read on start, then every 10 minutes
let _upBookTimers = [];          // Round 3: the catch up book of paid UrbanPiper sales
function msmWatchFor(store) {
  if (!_msmWatch) _msmWatch = createMsmTillWatch({ store, doc: typeof document !== 'undefined' ? document : null });
  return _msmWatch;
}


// v5.5.311: apply a stock_levels row to the store, keeping dailyCounts AND
// eightySixIds in sync. Previously the POS only updated dailyCounts on a remote
// stock change, but its order grid blocks solely on eightySixIds — so when
// another terminal sold the last unit, this device still let it be ordered
// (oversell). Now a remote remaining<=0 auto-86s the item everywhere, and
// remaining>0 clears a stock-driven 86. (Mirrors the kiosk handler.)
function applyStockRow(s, row) {
  const dailyCounts = { ...s.dailyCounts, [row.item_id]: { par: row.par, remaining: row.remaining } };
  // ADD-only: auto-86 when a remote terminal drives stock to zero. We do NOT
  // remove on remaining>0 here — eightySixIds also holds MANUAL operator 86s,
  // and clearing those on a stock change would wrongly un-86 them. A stock-86
  // is cleared when the operator sets a new daily count (toggle86DB) or via the
  // eighty_six DELETE channel. Add-only is fail-safe (worst case an item stays
  // greyed until refetch/reload — never an oversell).
  if (Number(row.remaining) > 0) {
    return { dailyCounts };
  }
  const ids = new Set(s.eightySixIds || []);
  ids.add(row.item_id);
  return { dailyCounts, eightySixIds: Array.from(ids) };
}

/**
 * v5.11.93 (multi site stock Drop 2): a push snapshot with the venue's stock facts read fresh
 * (lib/menuStockFacts.js), so what the till applies carries today's allergens and kcal, not the
 * ones of the moment the push was built. The products already on this till take the same facts
 * (never fewer allergens, no price or name touched). Back Office windows keep their typed rows.
 * A failed or empty read gives the snapshot back exactly as it came. Never throws.
 */
async function withPushFacts(store, snapshot, locationId) {
  const items = snapshot?.menuItems;
  if (!supabase || !Array.isArray(items) || !items.length || isBackOfficeMode()) return snapshot;
  try {
    const { rows } = await fetchMenuStockFacts(supabase, locationId);
    if (!rows.length) return snapshot;
    try { store.setState((s) => ({ menuItems: mergeStockFacts(s.menuItems || [], rows) })); } catch { /* the snapshot still carries them */ }
    const merged = mergeStockFacts(items, rows);
    return merged === items ? snapshot : { ...snapshot, menuItems: merged };
  } catch {
    return snapshot;
  }
}

// 5.12.196: read this site's 86 list again (a delete that did not name its product, or a new count
// on an item still greyed out here). Never throws; a failed read changes nothing.
async function refresh86(store, locationId) {
  try {
    const { data, error } = await supabase.from('eighty_six').select('item_id').eq('location_id', locationId);
    if (error || !Array.isArray(data)) return;
    const listed = data.map((r) => r.item_id).filter(Boolean);
    store.setState((s) => ({ eightySixIds: merge86(s.eightySixIds, s.dailyCounts, listed) }));
  } catch { /* the next event or a reload catches up */ }
}

export function startRealtime(store, locationId = LOCATION_ID) {
  if (isMock || !supabase) {
    console.info('[Realtime] Mock mode — using BroadcastChannel only');
    return () => {};
  }

  // Idempotent — App's boot effect AND the waitlist/ops surfaces can both call this for the same
  // location. Re-adding `postgres_changes` callbacks to an already-subscribed channel throws
  // ("cannot add callbacks after subscribe()"). So: already streaming THIS location → keep it;
  // a DIFFERENT location (or leftover channels) → tear down cleanly first, then re-subscribe.
  if (channels.length) {
    if (_rtLocation === locationId) return stopRealtime;
    stopRealtime();
  }
  _rtLocation = locationId;

  // UrbanPiper Stage 4: every POS learns its site's UrbanPiper settings (connected, receipt, prep
  // minutes, pause) itself, without the Back Office card being opened on it. Quiet on any failure.
  try { _upDeviceWatchStop = startDeviceStatusWatch(locationId); } catch { _upDeviceWatchStop = null; }
  // Round 3 (review 7): a paid UrbanPiper sale must never go unbooked because the master missed its
  // live events: the catch up book runs soon after start, then every 10 minutes (master only, quiet).
  _upBookTimers = [
    setTimeout(() => { bookMissedDeliverySales(store, locationId); }, 15_000),
    setInterval(() => { bookMissedDeliverySales(store, locationId); }, CATCH_UP_BOOK_GAP_MS),
  ];

  console.info('[Realtime] Connecting to location:', locationId);

  // v5.5.561: per-terminal "Order notifications" device-profile flag. Default ON
  // (true unless explicitly false). Prefer the live store value (POSSurface keeps
  // it fresh from the DB) and fall back to the cached localStorage config.
  const orderNotificationsEnabled = () => {
    try {
      const dc = store.getState().deviceConfig;
      if (dc && dc.orderNotifications !== undefined) return dc.orderNotifications !== false;
      const ls = JSON.parse(localStorage.getItem('rpos-device-config') || '{}');
      return ls.orderNotifications !== false;
    } catch { return true; }
  };

  // ── KDS tickets ────────────────────────────────────────────────────────────
  const kdsChannel = supabase
    .channel(`kds:${locationId}`)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'kds_tickets',
      filter: `location_id=eq.${locationId}`,
    }, ({ new: ticket }) => {
      store.setState(s => ({
        kdsTickets: [ticket, ...s.kdsTickets.filter(t => t.id !== ticket.id)],
      }));
    })
    .on('postgres_changes', {
      event: 'UPDATE',
      schema: 'public',
      table: 'kds_tickets',
      filter: `location_id=eq.${locationId}`,
    }, ({ new: ticket }) => {
      store.setState(s => ({
        kdsTickets: ticket.status === 'bumped'
          ? s.kdsTickets.filter(t => t.id !== ticket.id)
          : s.kdsTickets.map(t => t.id === ticket.id ? ticket : t),
      }));
    })
    .subscribe();

  // ── 86 list ────────────────────────────────────────────────────────────────
  const e86Channel = supabase
    .channel(`eighty_six:${locationId}`)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'eighty_six',
      filter: `location_id=eq.${locationId}`,
    }, ({ new: row }) => {
      store.setState(s => ({
        eightySixIds: [...new Set([...s.eightySixIds, row.item_id])],
      }));
    })
    .on('postgres_changes', {
      event: 'DELETE',
      schema: 'public',
      table: 'eighty_six',
    }, ({ old: row }) => {
      // v5.5.279: location guard — Supabase Realtime doesn't support
      // row-level filters on DELETE, so we must check client-side.
      if (row?.location_id && row.location_id !== locationId) return;
      // 5.12.196: the table sends only the row id on a delete, so the product is not named: read
      // the list again instead of keeping the item greyed out until a restart.
      if (!row?.item_id) { refresh86(store, locationId); return; }
      store.setState(s => ({
        eightySixIds: s.eightySixIds.filter(id => id !== row.item_id),
      }));
    })
    .subscribe();

  // ── Stock levels — cross-device daily count sync (v5.5.239) ─────────────────
  const stockChannel = supabase
    .channel(`stock_levels:${locationId}`)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'stock_levels',
      filter: `location_id=eq.${locationId}`,
    }, ({ new: row }) => {
      if (!row?.item_id) return;
      const again = stockRowNeeds86Refresh(store.getState().eightySixIds, row);   // 5.12.196: a new count
      store.setState(s => applyStockRow(s, row));
      if (again) refresh86(store, locationId);
    })
    .on('postgres_changes', {
      event: 'UPDATE',
      schema: 'public',
      table: 'stock_levels',
      filter: `location_id=eq.${locationId}`,
    }, ({ new: row }) => {
      if (!row?.item_id) return;
      const again = stockRowNeeds86Refresh(store.getState().eightySixIds, row);   // 5.12.196: a new count
      store.setState(s => applyStockRow(s, row));
      if (again) refresh86(store, locationId);
    })
    .on('postgres_changes', {
      event: 'DELETE',
      schema: 'public',
      table: 'stock_levels',
      // No row-level filter on DELETE — Supabase doesn't support it
    }, ({ old: row }) => {
      if (row?.location_id && row.location_id !== locationId) return;
      const itemId = row?.item_id;
      if (!itemId) return;
      store.setState(s => {
        const next = { ...s.dailyCounts };
        delete next[itemId];
        return { dailyCounts: next };
      });
    })
    .subscribe();

  // ── Config pushes ──────────────────────────────────────────────────────────
  let lastConfigPushAt = NaN;
  const configChannel = supabase
    .channel(`config:${locationId}`)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'config_pushes',
      filter: `location_id=eq.${locationId}`,
    }, async ({ new: push }) => {
      // v5.7.7: Push to POS must ALSO deliver the current device profile. App's
      // paired-device layer listens for this and re-fetches its profile from the
      // DB (self-healing deviceConfig), same window-event pattern as
      // rpos-master-offline. Dispatched on every push, snapshot or not.
      try { window.dispatchEvent(new Event('rpos-config-push')); } catch { /* non-browser */ }
      // v5.8.11: the venue settings (timezone, kitchen-start lead, quoted wait,
      // busy rule) are cached for the whole session in locationTime. Nothing on
      // the till ever refreshed them, so a rule changed in Back Office reached
      // the website immediately and the till never. Bust and re-read on push.
      try {
        clearLocationConfigCache();
        getLocationConfig(locationId).then((cfg) => { if (cfg) store.setState({ locationConfig: cfg }); }).catch(() => {});
      } catch { /* best effort */ }
      // 30 Sep 2026: a push over Supabase Realtime's 1 MB row limit arrives WITHOUT its snapshot
      // (Barnsley, Huddersfield, Preston from 29 Sep: no "Sync POS" until the app was closed). Read
      // it by id instead (lib/configPushReceive.js). isNewerPush stops a slow read of an older push
      // replacing a newer one.
      if (!isNewerPush(push, lastConfigPushAt)) return;
      const snapshot = await resolvePushSnapshot(push, async (id) => {
        const { data, error } = await supabase.from('config_pushes').select('snapshot').eq('id', id).maybeSingle();
        if (error) throw error;
        return data?.snapshot || null;
      });
      if (!isNewerPush(push, lastConfigPushAt)) return;
      if (snapshot) {
        // v5.11.93 (multi site stock Drop 2, open question 6, Peter: yes): the till reads the stock
        // facts again on every push, so a checked allergen or a kcal figure reaches it without a
        // new push. One paged read; a failed read keeps the snapshot exactly as it came.
        const fresh = await withPushFacts(store, snapshot, locationId);
        if (!isNewerPush(push, lastConfigPushAt)) return;
        const at = Date.parse(push?.created_at || '');
        if (Number.isFinite(at)) lastConfigPushAt = at;
        store.getState().setConfigUpdate(fresh);
        // 17 Oct 2026 (Multi site menu): a head office push this till has now heard of (the catch
        // up below never reads it again).
        if (fresh?.pushSource?.kind === 'msm') { try { markSeen(localStorage, locationId, push); } catch { /* best effort */ } }
        // v5.5.311: Auto-apply on UNATTENDED surfaces (KDS / kiosk / orders /
        // MPOS) — nobody is there to click the ConfigSyncBanner, so without
        // this they never pick up new menu items / production-centre changes
        // until a hard refresh. The attended POS counter keeps the manual
        // banner so a cashier mid-sale isn't disrupted.
        //
        // NOTE: the previous v5.5.304 gate read store.appMode, which is NEVER
        // set to these values (it defaults 'pos' and is only ever set to
        // 'backoffice') — so the auto-apply was dead code. We now read the
        // device's persisted surface/mode from localStorage, which is reliable.
        try {
          let surface = '';
          try { surface = JSON.parse(localStorage.getItem('rpos-device-config') || '{}')?.defaultSurface || ''; } catch { /* none */ }
          let devMode = '';
          try { devMode = localStorage.getItem('rpos-device-mode') || ''; } catch { /* none */ }
          const unattended = ['kds', 'kiosk', 'orders', 'mpos'];
          if (unattended.includes(surface) || devMode === 'kiosk' || devMode === 'mpos') {
            store.getState().applyConfigUpdate();
          } else if (!isBackOfficeMode() && !isHostStandMode()) {
            // 17 Oct 2026 (Multi site menu, design step 5): a COUNTER till takes a head office
            // menu update by itself between sales (msm/msmTillWatch.js). An ordinary Push to POS
            // keeps the banner exactly as before (take() returns 'banner' for it).
            msmWatchFor(store).take(fresh);
          }
        } catch { /* leave for manual banner */ }
      }
    })
    .subscribe();

  // 17 Oct 2026 (Multi site menu): Realtime never replays a push a till missed while offline or
  // asleep. On reconnect, on waking and every 5 minutes, one tiny read of the newest push; a
  // head office push this till has not taken is read by id and goes the same way as a live one.
  // Ordinary pushes are never caught up this way (they keep today's banner and boot read).
  if (_msmCatchUpStop) { try { _msmCatchUpStop(); } catch { /* already stopped */ } _msmCatchUpStop = null; }
  if (!isBackOfficeMode() && !isHostStandMode() && typeof window !== 'undefined') {
    try {
      _msmCatchUpStop = startMsmCatchUp({
        locationId, storage: localStorage, sessionStore: sessionStorage, store, win: window,
        readLatest: async () => {
          const { data, error } = await supabase.from('config_pushes')
            .select('id, created_at, kind:snapshot->pushSource->>kind, version:snapshot->>version')
            .eq('location_id', locationId).order('created_at', { ascending: false }).limit(1).maybeSingle();
          if (error) throw error;
          return data || null;
        },
        readSnapshot: async (id) => {
          const { data, error } = await supabase.from('config_pushes').select('snapshot').eq('id', id).maybeSingle();
          if (error) throw error;
          return data?.snapshot || null;
        },
        deliver: async (snap) => {
          const fresh = await withPushFacts(store, snap, locationId);   // v5.11.93: the facts, as a live push
          store.getState().setConfigUpdate(fresh);
          if (isUnattendedDevice(localStorage)) store.getState().applyConfigUpdate();
          else msmWatchFor(store).take(fresh);
        },
      });
    } catch { /* catch up is best effort; boot still reads the newest push */ }
  }

  // ── Tax rates — live sync when names/rates change ──────────────────────────
  const taxChannel = supabase
    .channel(`tax:${locationId}`)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'tax_rates',
      filter: `location_id=eq.${locationId}`,
    }, async () => {
      // 27 Sep 2026: Back Office only. A till takes a tax rate change from Push to POS and
      // nowhere else, like the rest of the menu (the rates it charges with change when the
      // person pushes, never in the middle of a sale). Until
      // 20260927_OPS_menu_rows_server_time.sql adds tax_rates to supabase_realtime this channel
      // never fires anywhere.
      if (!isBackOfficeMode()) return;
      // Re-fetch all rates for this location when any change happens (27 Sep 2026: the rates
      // carry their venue, lib/rowMapping.js mapTaxRateRow). An EMPTY read is applied too: the
      // venue really has none (Leeds kept Train Station's rates because empty reads were
      // skipped). A failed read changes nothing.
      const { data, error } = await supabase
        .from('tax_rates').select('*')
        .eq('location_id', locationId)
        .eq('active', true)
        .order('rate', { ascending: false });
      if (error || !Array.isArray(data)) return;
      store.setState({ taxRates: data.map(mapTaxRateRow) });
    })
    .subscribe();

  // ── Active sessions — table open/update/close from any device ────────────────
  // REQUIRES: ALTER TABLE active_sessions REPLICA IDENTITY FULL;
  // (so DELETE events carry the full row, not just PK)

  // 16 Oct 2026 (Provo demo, T1): a HOST STAND (Table Bookings, Tables Ready) asks the server when
  // a table's row is deleted. The till cashed off T1 and the stand kept its copy (the old Guard 2
  // kept any copy with items), so "Seat now" refused with "Still has an open tab". On a stand:
  // one read of the table's row; a row keeps the local copy (never re published); no row clears
  // it, except a seat the stand made inside the write grace; a failed read changes nothing.
  // Tills keep the handler exactly as it was (below).
  const standDelete = async (tid) => {
    const before = (store.getState().tables || []).find(t => t.id === tid);
    let serverRow = null;
    let readFailed = false;
    if (before?.session) {
      try {
        const { data, error } = await supabase
          .from('active_sessions')
          .select('table_id, session')
          .eq('location_id', locationId)
          .eq('table_id', tid)
          .maybeSingle();
        if (error) readFailed = true;
        else serverRow = data || null;
      } catch { readFailed = true; }
    }
    // The store may have moved while the read ran: decide on the copy as it is now.
    const localNow = (store.getState().tables || []).find(t => t.id === tid);
    const decision = decideOnDelete({ localSession: localNow?.session || null, serverRow, readFailed, now: Date.now() });
    if (decision !== 'clear') return;
    store.setState(s => ({
      tables: s.tables.map(t =>
        t.id === tid
          ? { ...t, session: null, status: 'available' }
          : t
      ),
    }));
  };

  const sessionsChannel = supabase
    .channel(`sessions:${locationId}`)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'active_sessions',
      filter: `location_id=eq.${locationId}`,
    }, ({ new: row }) => {
      if (!row?.table_id) return;
      // Ignore a cashed-off ghost re-published by a device that hadn't yet learned of
      // the close — this is a re-add door for a resurrected table (see sessionClosure).
      if (isSessionClosed(row.table_id, row.session)) return;
      const state = store.getState();
      // 16 Oct 2026: a host stand edits no check, so it takes the server row (its own seat echoed
      // back, or the till's). Both guards below protect a till's own unsent lines.
      const hostStand = isHostStandMode();
      // Skip echo-back: when we open a table, flushSessions writes to Supabase.
      // The INSERT echo arrives AFTER we've added the first item, overwriting it.
      // Guard 1: never overwrite the currently active table
      if (!hostStand && row.table_id === state.activeTableId) return;
      // Guard 2: skip if local session is already newer (we originated this write)
      const existing = (state.tables || []).find(t => t.id === row.table_id);
      if (!hostStand && existing?.session?.seatedAt && row.session?.seatedAt &&
          existing.session.seatedAt >= row.session.seatedAt) return;
      store.setState(s => ({
        tables: s.tables.map(t =>
          t.id === row.table_id
            ? { ...t, session: row.session, status: 'occupied' }
            : t
        ),
      }));
    })
    .on('postgres_changes', {
      event: 'UPDATE',
      schema: 'public',
      table: 'active_sessions',
      filter: `location_id=eq.${locationId}`,
    }, ({ new: row }) => {
      // v5.5.68: voids / discounts / item edits inside an open session weren't
      // propagating because we only listened for INSERT (table opened) and
      // DELETE (table closed). Now: UPDATE merges the latest session jsonb
      // back into the matching local table. Same echo-back guards as the
      // INSERT handler — skip if this is the currently active table on this
      // device, or if our local session is newer than the incoming one.
      if (!row?.table_id) return;
      // A cashed-off ghost UPDATE'd by another device must not repaint the floor.
      if (isSessionClosed(row.table_id, row.session)) return;
      const state = store.getState();
      // 16 Oct 2026: a host stand edits no check. It takes the server row, never keeps its copy
      // over it and never re publishes (a stand clock running ahead made every copy look newer).
      const hostStand = isHostStandMode();
      if (!hostStand && row.table_id === state.activeTableId) return;
      const existing = (state.tables || []).find(t => t.id === row.table_id);
      const localUpdated = existing?.session?.lastUpdated || existing?.session?.seatedAt || 0;
      const incomingUpdated = row.session?.lastUpdated
        || (row.updated_at ? new Date(row.updated_at).getTime() : 0)
        || row.session?.seatedAt || 0;
      // v5.5.871: local is newer than this incoming row → do NOT overwrite it (that was the
      // stale-seat-row wipe of a just-sent single item). Keep local and re-publish so the shared
      // row reconverges to our newer session instead of lingering stale and re-triggering the wipe.
      if (!hostStand && localUpdated > incomingUpdated) { reassertSession(row.table_id); return; }
      store.setState(s => ({
        tables: s.tables.map(t =>
          t.id === row.table_id
            ? { ...t, session: row.session, status: row.session ? 'occupied' : 'available' }
            : t
        ),
      }));
    })
    .on('postgres_changes', {
      event: 'DELETE',
      schema: 'public',
      table: 'active_sessions',
      // Note: Supabase Realtime does not support row-level filters on DELETE events
      // We receive all deletes and filter by location_id in the handler
    }, ({ old: row }) => {
      if (row?.location_id && row.location_id !== locationId) return;
      const tid = row?.table_id;
      if (!tid) return;
      if (isHostStandMode()) { standDelete(tid); return; }
      const state = store.getState();
      const localTable = (state.tables || []).find(t => t.id === tid);
      // v5.5.283 Guard 1: never clear the table this device is actively editing
      if (tid === state.activeTableId) {
        // v5.5.639: the shared row was deleted out-of-band but we keep our live session — re-publish
        // it so active_sessions reconverges (otherwise the SessionSync _lastSent latch never re-writes
        // it and the table silently vanishes from the waitlist/other devices).
        if (localTable?.session) reassertSession(tid);
        return;
      }
      // v5.5.283 Guard 2: if local session is newer than what was deleted, keep it.
      // Protects re-seated tables from stale DELETE events.
      if (localTable?.session) {
        const localSeated = localTable.session.seatedAt || 0;
        const deletedSeated = row?.session?.seatedAt || 0;
        if (deletedSeated && localSeated > deletedSeated) { reassertSession(tid); return; }
        // Fallback when REPLICA IDENTITY doesn't include session:
        // preserve sessions that have items (active orders)
        if (!deletedSeated && localTable.session.items?.length > 0) { reassertSession(tid); return; }
      }
      store.setState(s => ({
        tables: s.tables.map(t =>
          t.id === tid
            ? { ...t, session: null, status: 'available' }
            : t
        ),
      }));
    })
    .subscribe();

  // ── Closed checks — live sync across all devices ──────────────────────────
  // INSERT  → a check was paid on another device, prepend it to local state.
  // UPDATE  → a refund / status change happened elsewhere — merge it in so the
  //           refund history view + closed-orders list stay consistent across
  //           every POS / MPOS at the location.
  const checksChannel = supabase
    .channel(`checks:${locationId}`)
    .on('postgres_changes', {
      event: 'INSERT',
      schema: 'public',
      table: 'closed_checks',
      filter: `location_id=eq.${locationId}`,
    }, ({ new: check }) => {
      if (!check) return;
      const normalised = {
        id: check.id, ref: check.ref, server: check.server, covers: check.covers,
        orderType: check.order_type, customer: check.customer,
        items: check.items || [], discounts: check.discounts || [],
        subtotal: check.subtotal, service: check.service, tip: check.tip, total: check.total,
        // v5.9.12: tax as booked, so a refund or reprint on THIS till returns / shows
        // the added-on (US) tax the check charged. 27 Sep 2026: a scaled UK record (discounted
        // bill, comp, QR closed short) loads too (taxShare.bookedTaxRecord).
        // 8 Oct 2026 (the VAT audit): EVERY copy carries the VAT the sale booked and its record,
        // as db.js does on boot. Until now an ordinary UK sale that arrived by realtime (a kiosk
        // sale, another till's sale) had no taxAmount here, so the till's X and Z print counted 0
        // VAT for it and a refund made on this till saved no refund VAT (five live refunds).
        ...closedCheckTaxFields(check),
        method: check.method,
        closedAt: check.closed_at ? new Date(check.closed_at).getTime() : null,
        // Carry the occupation's seatedAt (epoch ms) so isSessionClosed can tombstone
        // the exact session that was paid — this is how the close reaches other devices.
        seatedAt: check.seated_at ? new Date(check.seated_at).getTime() : (check.seatedAt || null),
        status: check.status, refunds: check.refunds || [],
        tableId: check.table_id, tableLabel: check.table_label,
        // 28 Sep 2026: the card reference, processor, gift card and tenders. This copy had
        // none, so a sale another device booked could never be refunded to the card from
        // this till (Leeds R6404: "issue the card refund manually").
        ...closedCheckRefundFields(check),
      };
      const current = store.getState().closedChecks || [];
      // 16 Oct 2026 (bookings audit item 4): a check closed on another device departs the booking
      // still dining on that table (idempotent: the write only lands while the row is dining).
      // Read the table's session BEFORE the clear below takes it off the floor.
      try {
        const st = store.getState();
        const t = (st.tables || []).find(x => x.id === normalised.tableId);
        // Only the occupation this check closed (same seatedAt, the isSessionClosed key). A QR pay
        // now round mid meal has no seated_at, so it never departs the party still eating.
        const sess = t?.session && normalised.seatedAt && Number(t.session.seatedAt) === Number(normalised.seatedAt) ? t.session : null;
        st.departBookingsForClose?.({ ...normalised, source: check.source || null }, sess, { tableIsChild: !!t?.parentId });
      } catch { /* never block the closed check on a booking */ }
      if (!current.find(c => c.id === normalised.id)) {
        const update = { closedChecks: capClosedChecks([normalised, ...current]) };
        // Also clear the table from the floor — this is belt-and-suspenders
        // in case the active_sessions DELETE event was missed
        if (normalised.tableId) {
          const curState = store.getState();
          // v5.5.283: don't clear the table this device is actively editing
          if (normalised.tableId !== curState.activeTableId) {
            const tables = curState.tables || [];
            const table = tables.find(t => t.id === normalised.tableId);
            if (table?.session) {
              // v5.5.283: staleness check — only clear if this session belongs
              // to the check that was just closed. If re-seated after close, keep it.
              const sessionSeated = table.session.seatedAt || 0;
              const checkClosed = normalised.closedAt || 0;
              const isStale = !sessionSeated || !checkClosed || sessionSeated <= checkClosed;
              if (isStale) {
                update.tables = tables.map(t =>
                  t.id === normalised.tableId
                    ? { ...t, session: null, status: 'available' }
                    : t
                );
                // Clear from session backup too
                try {
                  const backup = JSON.parse(localStorage.getItem('rpos-session-backup') || '{}');
                  delete backup[normalised.tableId];
                  localStorage.setItem('rpos-session-backup', JSON.stringify(backup));
                } catch {}
              }
            }
          }
        }
        store.setState(update);
      }
    })
    .on('postgres_changes', {
      event: 'UPDATE',
      schema: 'public',
      table: 'closed_checks',
      filter: `location_id=eq.${locationId}`,
    }, ({ new: check }) => {
      if (!check?.id) return;
      // Refund / status change from another device — merge the updated fields
      // (refunds[], status) into the matching local row. We don't replace the
      // whole row because the local row's camelCase shape is richer than the
      // snake_case Supabase shape; we just patch the bits the desktop POS UI
      // reads from. If the row isn't in local state yet (rare), append it.
      store.setState(s => {
        const existing = (s.closedChecks || []).find(c => c.id === check.id);
        if (existing) {
          return {
            closedChecks: s.closedChecks.map(c => c.id === check.id ? {
              ...c,
              refunds: check.refunds || [],
              status: check.status || c.status,
              // v5.7.5 tip on receipt: the SERVER moves money on these checks
              // after close (tip_capture / webhook write tip, total and the
              // payment leg's capture flag). Merge them so History repaints
              // live as the window moves pending → capturing → captured.
              // v5.11.16: the reader tip heal does the same and marks the card
              // tender with tip_added_at; tip, total and tenders merge too.
              // SCOPED to those two markers (serverTipFields) - a refund UPDATE
              // (or any other writer) keeps the old merge behaviour exactly:
              // refunds + status only, the local richer camelCase legs/tip/total
              // untouched.
              ...serverTipFields(check),
            } : c),
          };
        }
        // Not in local state — append a normalised row (same shape as INSERT branch)
        return {
          closedChecks: capClosedChecks([{
            id: check.id, ref: check.ref, server: check.server, covers: check.covers,
            orderType: check.order_type, customer: check.customer,
            items: check.items || [], discounts: check.discounts || [],
            subtotal: check.subtotal, service: check.service, tip: check.tip, total: check.total,
            // 8 Oct 2026: the VAT booked and its record, on every copy (see the INSERT branch).
            ...closedCheckTaxFields(check),
            method: check.method,
            closedAt: check.closed_at ? new Date(check.closed_at).getTime() : null,
            status: check.status, refunds: check.refunds || [],
            tableId: check.table_id, tableLabel: check.table_label,
            ...closedCheckRefundFields(check),   // 28 Sep 2026: see the INSERT branch
          }, ...s.closedChecks]),
        };
      });
    })
    .subscribe();

  // ── v4.6.5 Bug 4: Walk-in / takeaway / delivery orders — cross-device sync ──
  const queueChannel = supabase
    .channel(`order_queue:${locationId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'order_queue', filter: `location_id=eq.${locationId}` }, (payload) => {
      if (payload.eventType === 'DELETE' && payload.old?.location_id && payload.old.location_id !== locationId) return;
      applyQueueRealtimeEvent(payload);
      // v5.5.850: Cross-device popup clear — another till decided this order: accepted it
      // (status → prep/ready/collected) or rejected/removed it (row DELETE). Take this
      // device's new-order popup down too. 'cancelled' is deliberately excluded: the
      // v5.5.550 block below REPLACES the popup with the red cancel card. kind:'cancel'
      // cards are never auto-cleared (staff must reconcile).
      {
        const alert = store.getState().orderAlert;
        const evRef = payload.new?.ref || payload.old?.ref;
        if (alert && !alert.kind && evRef && alert.ref === evRef) {
          // v5.5.869: dismiss ONLY on a genuine status TRANSITION. Online orders are born
          // 'prep', and the master's kitchen_routed_at claim (~0.4s after the INSERT) is an
          // UPDATE that leaves status unchanged (prep→prep) — that was matching this condition
          // and tearing the just-shown new-order banner down in a split second. Requiring
          // old.status !== new.status (order_queue is REPLICA IDENTITY FULL, so old.status is
          // present) means only a real accept/advance by another till clears it; the banner now
          // runs its full 5s. DELETE (rejected/removed) still clears immediately.
          const decided = payload.eventType === 'DELETE'
            || (payload.eventType === 'UPDATE'
                && ['prep', 'ready', 'collected'].includes(payload.new?.status)
                && payload.old?.status !== payload.new?.status);
          if (decided) store.getState().dismissOrderAlert?.();
        }
      }
      // v5.5.122: every NEW order from a customer surface (kiosk / online /
      // QR table-side) fires the loud chime + a top-of-screen OrderAlert
      // banner that stays for 5s and is dismissable. Online orders are
      // written to order_queue ONLY after the card payment succeeds, so the
      // INSERT itself is the moment of truth.
      if (payload.eventType === 'INSERT' && (['kiosk','online','qr'].includes(payload.new?.source) || isDeliveryAppSource(payload.new?.source))) {
        const row = payload.new;
        const src = row.source;
        const ref = row.ref || '';
        // "who" prefers table label for QR, channel name for HubRise, else customer name
        const tableLabel = row.customer?.tableLabel || row.customer?.tableId;
        const who = src === 'qr'
          ? (tableLabel ? `Table ${tableLabel}` : (row.customer?.name || 'QR order'))
          : isDeliveryAppSource(src)
          ? (row.customer?.channel || 'Delivery order')
          : (row.customer?.name || (src === 'online' ? 'Online customer' : 'Walk-in'));
        // v5.5.561: per-terminal "Order notifications" toggle (device profile).
        // When OFF this terminal stays silent — no chime, no popup — but it STILL
        // routes & prints (the master auto-route block below is untouched). Prefer
        // the live store value (kept fresh by POSSurface) over the cached localStorage.
        if (orderNotificationsEnabled()) {
          playOrderChime();
          store.getState().showOrderAlert?.({
            source: src, who, ref,
            total: Number(row.total) || 0,
            orderType: row.type || null,
            status: row.status || null,   // lets the popup show Accept/Reject vs View
            // Stage 4 (UrbanPiper): accepted on the platform's own tablet, so no Accept / Reject.
            channel: row.customer?.channel || null,
            platformAccepted: isPlatformAccepted(row),
          });
        }
        // v5.5.139: ONLY the master device fires the realtime auto-route.
        // Reverting v5.5.132's broader gate because the cross-device atomic
        // claim it relied on (kitchen_routed_at IS NULL) doesn't work when
        // the column is missing from the DB — every device proceeded and
        // we got 5 duplicate prints for one order. Master-only is the safe
        // default. Once the SQL `alter table order_queue add column …
        // kitchen_routed_at` is applied on this venue's DB, we could broaden
        // the gate again, but master-only is the minimum-surprise behaviour
        // (matches kiosk-source path that's worked correctly all along).
        // 12 Oct 2026 (Preston; Peter: "you need to fix the master thing"). The storage flag
        // alone used to decide this, so a Back Office tab, the rear customer display of a Sunmi
        // or a removed till that still held the flag routed channel orders with no category
        // tree, and sub category drinks fell to the first screen. One rule now: a till mode,
        // this page's valid till session, the till's own config, its own venue (lib/masterTill.js).
        const isMaster = isMasterTillHere(locationId);
        // HubRise/channel orders aren't auto-printed on receipt when manual-accept is on —
        // staff Accept them in the Orders Hub (which prints + confirms a prep time back to the
        // channel). When the venue AUTO-accepts, the row arrives already 'prep', so it prints.
        // Stage 4: an UrbanPiper order accepted on the platform's tablet arrives 'prep' too; the
        // flag is read as well so it reaches the kitchen even if a row ever came in still 'received'.
        // Round 3 (review): a platform accepted row routes only while still new; one first seen at
        // ready, collected or cancelled (a late relay of a finished order) never reaches the kitchen.
        const hubriseAuto = routeOnArrival(row);
        if (isMaster && !row.kitchen_routed_at && (!isDeliveryAppSource(src) || hubriseAuto)) {
          // 12 Oct 2026: offered to the gate, not routed blind. With the venue's menu held it
          // goes in this same tick, as before. Without it nothing is claimed and nothing is
          // dropped: the order waits in order_queue and the catch up scan sends it the moment
          // the menu lands (or after the short wait runs out). The order is the same shape.
          offerLiveOrder(queueRowToRouteOrder(row));
          // Auto-accepted HubRise order → also auto-print the dispatch receipt (if enabled).
          // Round 3: a scheduled order's dispatch receipt prints at its kitchen time (the store's
          // route prints it then), never on arrival.
          if (hubriseAuto && isDeliveryAutoReceipt(row, locationId) && !receiptAtKitchenTime(row)) {
            store.getState().printDeliveryAppReceipt?.({
              ref: row.ref, source: row.source, customer: row.customer || null, items: row.items || [],
              total: row.total, collectionTime: row.collection_time || null, isASAP: !!row.is_asap,
              // created_at is what printDeliveryAppReceipt's age gate reads. This is the ONLY
              // automatic caller, so without it the gate silently never fires and a two-week-old
              // order re-read from the queue prints as if it had just arrived.
              created_at: row.created_at,
            });
          }
        }
        // Round 2 (review): a paid UrbanPiper order that arrived already accepted (platform tablet
        // or ServOS auto accept) is revenue now: the master POS books it on arrival. bookChannelSale
        // is idempotent (one deterministic id), so a later Collected never books it twice.
        if (bookOnArrival(row) && isMasterTillHere(locationId)) store.getState().bookChannelSale?.(queueFromRow(row));
      }
      // Round 2 (review, fault 2): the server moved an UrbanPiper order from new to prep (accepted
      // later on the platform's tablet, or auto accepted) and nobody has routed it. The INSERT route
      // above never saw it at prep, and the catch up scan only runs on subscribe, online or visible,
      // so the master POS sends it to the kitchen now. The claim on kitchen_routed_at keeps it to
      // one print. HubRise orders are not touched (the rule is UrbanPiper only).
      if (payload.eventType === 'UPDATE' && routeOnServerAccept(payload) && isMasterTillHere(locationId)) {
        offerLiveOrder(queueRowToRouteOrder(payload.new));
        if (bookOnArrival(payload.new)) store.getState().bookChannelSale?.(queueFromRow(payload.new));
      }
      // Round 2: the platform says Completed (or its rider took it) and the server moved the row to
      // collected: book the paid sale if nobody has (idempotent), master POS only.
      if (bookOnServerCollected(payload) && isMasterTillHere(locationId)) {
        store.getState().bookChannelSale?.(queueFromRow(payload.new));
      }
      // v5.5.550: a channel-side cancellation (HubRise order.update -> status cancelled,
      // written by hubrise-webhook) must NOT be silent — the kitchen may be mid-prep.
      // Fire the chime + a banner so staff stop and reconcile.
      // 18 Sep 2026: the same alert for an ezCater catering order cancelled AFTER it went to the
      // kitchen (the Orders Hub drops a cancelled card, so without this only the activity bell
      // knew). The rule is pure and tested: channelCancelAlert (lib/ezcaterCatering).
      // Round 2: an edited UrbanPiper order comes back as a new order and the old one is cancelled
      // with customer.replacedBy. That is not a cancel for the kitchen: no red alert, no chime, one
      // quiet line instead (the new order has its own alert).
      const replaced = isReplacedCancel(payload);
      if (replaced) {
        const c = payload.new.customer || {};
        store.getState().showToast?.(c.replacedBy
          ? `${c.channel || 'Delivery app'} order ${payload.new.ref} was changed on the app. It is replaced by order ${c.replacedBy}.`
          : `${c.channel || 'Delivery app'} order ${payload.new.ref} was changed on the app. The new order follows.`, 'info', 6000);
      }
      if (!replaced) {
        const cancelAlert = channelCancelAlert(payload);
        if (cancelAlert) {
          if (orderNotificationsEnabled()) {
            playOrderChime();
            store.getState().showOrderAlert?.(cancelAlert);
          }
        }
      }
    })
    // 12 Oct 2026: (re)subscribed. Events may have been missed while the socket was down, and
    // the master till is the only router, so it looks again (rate limited, one read).
    .subscribe((status) => {
      if (status === 'SUBSCRIBED') requestCatchUp('subscribed');
    });

  // ── v4.6.5 Bug 4: Bar tabs — cross-device sync ──────────────────────────────
  const tabsChannel = supabase
    .channel(`bar_tabs:${locationId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bar_tabs', filter: `location_id=eq.${locationId}` }, (payload) => {
      if (payload.eventType === 'DELETE' && payload.old?.location_id && payload.old.location_id !== locationId) return;
      applyTabRealtimeEvent(payload);
    })
    .subscribe();

  // ── Tables Ready — live waitlist board across devices ───────────────────────
  const waitlistChannel = supabase
    .channel(`waitlist_entries:${locationId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'waitlist_entries', filter: `location_id=eq.${locationId}` }, (payload) => {
      if (payload.eventType === 'DELETE' && payload.old?.location_id && payload.old.location_id !== locationId) return;
      applyWaitlistRealtimeEvent(payload);
    })
    .subscribe();

  // ── Table Bookings — live diary across devices (v5.6.25) ────────────────────
  let bookingsSubscribedOnce = false;
  const bookingsChannel = supabase
    .channel(`bookings:${locationId}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings', filter: `location_id=eq.${locationId}` }, (payload) => {
      if (payload.eventType === 'DELETE' && payload.old?.location_id && payload.old.location_id !== locationId) return;
      store.getState().applyBookingsRealtime?.(payload);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'booking_tables', filter: `location_id=eq.${locationId}` }, (payload) => {
      if (payload.eventType === 'DELETE' && payload.old?.location_id && payload.old.location_id !== locationId) return;
      store.getState().applyBookingTablesRealtime?.(payload);
    })
    // 16 Oct 2026 (bookings audit item 9): the channel's real state drives the stand's POS linked
    // pill, and every (re)subscribe reloads the viewed day so events missed while the socket was
    // down are not lost. Both store calls are optional and never throw into the socket.
    .subscribe((status) => {
      try {
        store.getState().setBookingsChannelStatus?.(status);
        if (status === 'SUBSCRIBED') {
          // 16 Oct 2026 (review): not every device, every time. The first SUBSCRIBED repeats the
          // boot load, so only a host stand takes it (it shows the diary). A RE subscribe reloads
          // on a host stand or a till with a floor plan, spread over 0 to 3 s so a reconnect at
          // every venue at once does not land on the Ops instance in the same second.
          const first = !bookingsSubscribedOnce;
          bookingsSubscribedOnce = true;
          const stand = isHostStandMode();
          const showsBookings = stand || (store.getState().tables || []).length > 0;
          if (showsBookings && (!first || stand)) {
            const wait = first ? 0 : Math.floor(Math.random() * 3000);
            setTimeout(() => { try { store.getState().refreshBookingsDay?.('subscribed'); } catch { /* next catch up */ } }, wait);
          }
        }
      } catch { /* the stand's own catch up timer still runs */ }
    });

  channels = [kdsChannel, e86Channel, stockChannel, configChannel, taxChannel, sessionsChannel, checksChannel, queueChannel, tabsChannel, waitlistChannel, bookingsChannel];

  // Catch up scan (12 Oct 2026). This was a one shot boot backfill gated on the storage flag
  // alone: any page that said "master" read the unrouted customer surface orders (kiosk, online,
  // qr, hubrise) once at boot and routed them, menu or no menu, and never looked again.
  // The read below is the same one. WHEN it runs, and whether this page may route at all, is
  // the gate's decision (sync/ChannelAutoRouter.js): the venue's master till only, once it
  // holds the venue's menu, and again on wake, on 'online' and when the order channel
  // subscribes again. The route itself still defers an order due later and HOLDS anything
  // over 2 hours stale, as before. A delivery app order waiting for Accept is still left for
  // staff (lib/channelRouteGate.js autoRoutable).
  const fetchUnroutedChannelOrders = async () => {
    const { data, error } = await supabase
      .from('order_queue')
      .select('ref, type, source, items, customer, sent_at, status, collection_time, is_asap')
      .eq('location_id', locationId)
      .in('source', ['kiosk', 'online', 'qr', ...DELIVERY_APP_SOURCES])
      .is('kitchen_routed_at', null)
      .neq('status', 'collected')
      .limit(100); // bounded: a bigger backlog signals a kitchen issue, not a sync job
    if (error) { console.warn('[Realtime] order backfill query failed', error); return null; }
    return data || [];
  };
  startChannelAutoRouter({ store, venueId: locationId, fetchUnrouted: fetchUnroutedChannelOrders });

  // ── Menu items — live propagation of BO renames / price changes ────────────
  // Without this, a rename in Back Office only reaches other devices when they
  // reboot the app or trigger a "Push to POS". Servers see the old name on
  // MPOS and the kitchen prints stale tickets. Now any UPDATE flows through to
  // every device's menuItems store within ~500ms, with the same camelCase
  // mapping SyncBridge / useSupabaseInit use so parentId etc don't get lost.
  // 27 Sep 2026: menu_items was never in the supabase_realtime publication, so this channel
  // never fired (two Back Offices on one venue never saw each other's changes: Peter, "I
  // archived choc babychino but its still on the menu board"). 20260927_OPS_menu_rows_server_time.sql
  // adds it. An event never lands over a row this device has a save of on its way (the
  // person's newer value stays), nor over a copy the database stamped later (srvAt, the
  // server clock once that file runs).
  // 27 Sep 2026: Back Office windows only. The tills keep taking the menu from Push to POS and
  // nothing else: a product edit reaches them when the person pushes, never half way through
  // a change or in the middle of a sale. Back Office windows still hear each other.
  const menuItemsChannel = supabase
    .channel(`menu_items:${locationId}`)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'menu_items',
      filter: `location_id=eq.${locationId}`,
    }, ({ eventType, new: row, old }) => {
      if (!isBackOfficeMode()) return;
      if (eventType === 'DELETE') {
        const id = old?.id;
        if (!id) return;
        store.setState(s => ({ menuItems: (s.menuItems || []).filter(m => m.id !== id) }));
        return;
      }
      if (!row?.id) return;
      if (isMenuRowPending('items', row.id)) return;
      const mapped = mapMenuItemRow(row);
      store.setState(s => {
        const list = s.menuItems || [];
        const idx = list.findIndex(m => m.id === mapped.id);
        if (idx === -1) return { menuItems: [...list, mapped] };
        if (srvNewer(list[idx], mapped)) return {};
        const next = list.slice();
        next[idx] = { ...next[idx], ...mapped };
        return { menuItems: next };
      });
    })
    .subscribe();
  channels.push(menuItemsChannel);

  // ── Activity feed → toast + chime on the tills for action/urgent items (nudges, alerts, …) ──
  // (The bell/panel UI subscribes separately for the full feed; this is just the live alert.)
  // Kiosk card problems (ref_type kiosk_payment) are the exception: on a till they STAY on screen
  // until staff tap OK (lib/kioskStaffAlerts.js + components/KioskStaffAlert.jsx, which chimes),
  // so they skip the short toast there. Every other event keeps the toast exactly as before.
  const activityChannel = supabase
    .channel(`activity:${locationId}`)
    .on('postgres_changes', {
      event: 'INSERT', schema: 'public', table: 'activity_events', filter: `location_id=eq.${locationId}`,
    }, ({ new: a }) => {
      try {
        if (receiveKioskAlertRow(store, a)) return;                               // shown on screen until OK
        if (a.severity !== 'action' && a.severity !== 'urgent') return;          // info items: feed only, no toast
        if (a.created_at && Date.now() - new Date(a.created_at).getTime() > 60000) return; // ignore backfill on reconnect
        const msg = [a.title, a.body].filter(Boolean).join(' · ');
        store.getState().showToast?.(`${msg}${a.actor_name ? ` — ${a.actor_name}` : ''}`, a.severity === 'urgent' ? 'error' : 'info');
        playOrderChime();
      } catch { /* noop */ }
    })
    .on('postgres_changes', {
      event: 'UPDATE', schema: 'public', table: 'activity_events', filter: `location_id=eq.${locationId}`,
    }, ({ new: a }) => {
      // An OK on another till acknowledges the kiosk alert: clear it here too.
      try { receiveKioskAlertRow(store, a); } catch { /* noop */ }
    })
    .subscribe((status) => {
      // (Re)subscribed: pick up kiosk alerts written while this till was not listening.
      if (status === 'SUBSCRIBED') restoreKioskAlerts();
    });
  channels.push(activityChannel);
  kioskAlertsRealtimeStarted(store, locationId);

  // ── Printers: a new address reaches this device's printer list (5.12.226, Device doctor) ──
  // A manager's Yes to "printer moved" changes printers.ip on the server; PrintOrchestrator prints to
  // this device's own copy of the list, so the copy follows (lib/print/printerRegistrySync.js).
  const printersChannel = supabase
    .channel(`printers:${locationId}`)
    .on('postgres_changes', {
      event: 'UPDATE', schema: 'public', table: 'printers', filter: `location_id=eq.${locationId}`,
    }, ({ new: row }) => {
      try {
        const list = JSON.parse(localStorage.getItem('rpos-printers') || '[]');
        const next = applyPrinterRow(list, row, locationId);
        if (!next) return;
        localStorage.setItem('rpos-printers', JSON.stringify(next));
        window.dispatchEvent(new Event('rpos-printers-updated'));
      } catch { /* the next load or Push to POS catches up */ }
    })
    .subscribe();
  channels.push(printersChannel);

  // Single teardown path (resets _rtLocation too) so a later startRealtime re-subscribes cleanly.
  return stopRealtime;
}

// A single menu_items row mapped for the store. 27 Sep 2026: this is lib/rowMapping.js
// mapMenuItemRow, the ONE mapper every loader uses (it keeps the row's database updated_at as
// srvAt). The export stays for the callers and tests that import it from here.
export function mapMenuItemRow(item) {
  return mapItemRow(item);
}

export function stopRealtime() {
  if (_upDeviceWatchStop) { try { _upDeviceWatchStop(); } catch { /* already stopped */ } _upDeviceWatchStop = null; }
  _upBookTimers.forEach((t) => { clearTimeout(t); clearInterval(t); }); _upBookTimers = [];
  if (_msmCatchUpStop) { try { _msmCatchUpStop(); } catch { /* already stopped */ } _msmCatchUpStop = null; }
  if (_msmWatch) _msmWatch.stop();
  if (!supabase) return;
  channels.forEach(ch => supabase.removeChannel(ch));
  channels = [];
  _rtLocation = null;
  kioskAlertsRealtimeStopped();
  // 12 Oct 2026: the gate in front of the channel auto route stops with its channels.
  stopChannelAutoRouter();
}

// ── Round 3 (review 7): the catch up book ───────────────────────────────────
// The master POS books every paid UrbanPiper order at prep, ready or collected from the last 24
// hours that has no closed check yet (bookChannelSale; its id is fixed per order, so it never books
// twice). Runs soon after realtime starts, then every 10 minutes (startRealtime). Quiet on any failure.
const CATCH_UP_BOOK_GAP_MS = 10 * 60_000;
let _lastCatchUpBook = 0;
const CATCH_UP_BOOK_MIN_GAP_MS = 2 * 60_000;
export async function bookMissedDeliverySales(store, locationId, { now = Date.now(), master = isMasterTillHere, connected = isUrbanpiperConnected } = {}) {
  if (!supabase || !locationId || !master(locationId)) return 0;
  if (!connected(locationId)) return 0;   // Round 4: only a venue connected to UrbanPiper
  // Round 4: a floor, not the period: the 15 s run and the 10 minute timer both go (585 s apart).
  if (now - _lastCatchUpBook < CATCH_UP_BOOK_MIN_GAP_MS) return 0;
  _lastCatchUpBook = now;
  try {
    const since = new Date(now - CATCH_UP_BOOK_HOURS * 3_600_000).toISOString();
    const { data: rows, error } = await supabase.from('order_queue')
      .select('ref, location_id, type, customer, items, total, status, staff, created_at, sent_at, collection_time, is_asap, source, paid, payment_method, updated_at')
      .eq('location_id', locationId).eq('source', 'delivery_app').in('status', [...BOOKABLE_STATUSES]).gte('created_at', since).limit(300);
    if (error || !rows?.length) return 0;
    const due = rows.filter((r) => bookOnCatchUp(r, now));
    if (!due.length) return 0;
    const ids = due.map((r) => channelCheckId(r));
    const { data: booked } = await supabase.from('closed_checks').select('id').in('id', ids);
    const have = new Set((booked || []).map((b) => b.id));
    let n = 0;
    for (const r of due) {
      if (have.has(channelCheckId(r))) continue;
      await store.getState().bookChannelSale?.(queueFromRow(r));
      n += 1;
    }
    return n;
  } catch (e) {
    console.warn('[realtime] catch up book:', e?.message || e);
    return 0;
  }
}


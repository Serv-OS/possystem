// supabase/functions/_shared/menuAutoSync.js: when the delivery app reconcile run (every 2 minutes)
// sends a venue's menu to the platforms by itself. Written for HubRise (v5.11.81, channel parity
// round 2), kept and renamed when HubRise was removed; urbanpiper-sync.ts autoMenu uses it now.
//
// 19 Oct 2026 (channel parity round 2): before this, a venue's menu
// reached the platforms only when someone pressed Push menu, so a multi site menu publish or a
// Menu Manager save never got there.
//
//   THE MENU, only where ServOS already sends the venue's menu (Push menu has been pressed at least
//   once: catalog_pushed_at is set) and nobody switched it off (auto_catalog false). A menu push
//   replaces the whole menu on the platforms, so ServOS never pushes one to a venue whose menu is
//   kept elsewhere. The run takes a cheap fingerprint of the venue's menu rows in the database;
//   when it changes it waits until the menu has been still for QUIET_MS (a publish or a run of
//   saves is one push, not twenty), then pushes once. The push itself is skipped when the menu it
//   would send is the same as the last one sent (catalogPayloadKey), so a save that changes
//   nothing the platforms show sends nothing.
//
// PURE: no imports, so node --test loads it (src/lib/menuAutoSync.test.js).

export const QUIET_MS = 90_000;          // the menu must be still this long before a push
export const RETRY_MS = 15 * 60_000;     // after a failed automatic push, wait this long
export const MAX_PUSHES_PER_RUN = 2;     // menu pushes per reconcile run

/**
 * May the run push this venue's menu by itself? Only a menu ServOS already sends.
 * conn: { status, catalog_pushed_at, auto_catalog, menu_fingerprint, ... } (the caller's view of
 * its connection row; menu_fingerprint must be present as a key, even when null).
 */
export function autoCatalogAllowed(conn) {
  return !!(conn && conn.status === 'connected'
    && conn.catalog_pushed_at && conn.auto_catalog !== false
    && Object.prototype.hasOwnProperty.call(conn, 'menu_fingerprint'));
}

/**
 * What the run does with the menu now.
 *   'off'    not allowed (autoCatalogAllowed) or no fingerprint
 *   'note'   the menu changed since the last look: record the fingerprint and its time, wait
 *   'wait'   changed, not still for QUIET_MS yet, or a failed push less than RETRY_MS ago
 *   'push'   still for QUIET_MS and not what was last pushed: push it
 *   'idle'   what the platforms have is this menu
 */
export function catalogSyncStep(conn, fingerprint, nowMs, { quietMs = QUIET_MS, retryMs = RETRY_MS } = {}) {
  if (!autoCatalogAllowed(conn) || !fingerprint) return 'off';
  if (conn.menu_fingerprint !== fingerprint) return 'note';
  if (conn.catalog_fingerprint === fingerprint) return 'idle';
  const since = Date.parse(conn.menu_fingerprint_at || '');
  if (!Number.isFinite(since) || nowMs - since < quietMs) return 'wait';
  const tried = Date.parse(conn.catalog_auto_tried_at || '');
  if (conn.catalog_push_error && Number.isFinite(tried) && nowMs - tried < retryMs) return 'wait';
  return 'push';
}

// FNV-1a over the UTF-16 code units, two seeds, as 16 hex characters. Deterministic everywhere.
function fnv(text, seed) {
  let h = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** A short key for the menu document a push would send (same document, same key). */
export function catalogPayloadKey(data) {
  const text = JSON.stringify(data ?? null);
  return fnv(text, 0x811c9dc5) + fnv(text, 0x01234567) + ':' + text.length;
}

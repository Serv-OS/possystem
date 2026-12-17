// menuAutoSync.test.js: when the delivery app reconcile run sends a venue's menu by itself
// (supabase/functions/_shared/menuAutoSync.js, used by urbanpiper-sync.ts autoMenu). Written for
// HubRise, kept when HubRise was removed. Run: node --test src/lib/menuAutoSync.test.js

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { catalogSyncStep, autoCatalogAllowed, catalogPayloadKey, QUIET_MS, RETRY_MS, MAX_PUSHES_PER_RUN } from '../../supabase/functions/_shared/menuAutoSync.js';

const now = Date.parse('2026-10-20T10:00:00Z');
const conn = {
  status: 'connected', catalog_pushed_at: '2026-10-01T00:00:00Z', auto_catalog: true,
  menu_fingerprint: 'A', menu_fingerprint_at: new Date(now - QUIET_MS - 1).toISOString(), catalog_fingerprint: 'A',
};

test('the menu follows a multi site publish or a Menu Manager save by itself, once it has been still', () => {
  assert.equal(catalogSyncStep(conn, 'A', now), 'idle', 'the platforms have this menu');
  assert.equal(catalogSyncStep(conn, 'B', now), 'note', 'a change is noted first');
  assert.equal(catalogSyncStep({ ...conn, menu_fingerprint: 'B', menu_fingerprint_at: new Date(now - 10_000).toISOString() }, 'B', now), 'wait', 'still being edited');
  assert.equal(catalogSyncStep({ ...conn, menu_fingerprint: 'B' }, 'B', now), 'push', 'still for 90 s: pushed once');
  assert.equal(catalogSyncStep({ ...conn, menu_fingerprint: 'B', catalog_push_error: 'x', catalog_auto_tried_at: new Date(now - 60_000).toISOString() }, 'B', now), 'wait', 'a failed push waits');
  assert.equal(catalogSyncStep({ ...conn, menu_fingerprint: 'B', catalog_push_error: 'x', catalog_auto_tried_at: new Date(now - RETRY_MS - 1).toISOString() }, 'B', now), 'push');
});

test('only a menu ServOS already sends, never one kept elsewhere, and never when switched off', () => {
  assert.equal(autoCatalogAllowed(conn), true);
  assert.equal(autoCatalogAllowed({ ...conn, catalog_pushed_at: null }), false, 'never pushed from ServOS: a menu kept on the platform is never overwritten');
  assert.equal(autoCatalogAllowed({ ...conn, auto_catalog: false }), false, 'switched off');
  assert.equal(autoCatalogAllowed({ ...conn, status: 'disconnected' }), false);
  const noColumn = { ...conn }; delete noColumn.menu_fingerprint;
  assert.equal(catalogSyncStep(noColumn, 'B', now), 'off', 'no fingerprint column: nothing');
  assert.equal(catalogSyncStep(conn, null, now), 'off', 'no fingerprint: nothing');
});

test('the same menu is never sent twice (a stable key per document)', () => {
  assert.equal(catalogPayloadKey({ a: 1 }), catalogPayloadKey({ a: 1 }));
  assert.notEqual(catalogPayloadKey({ a: 1 }), catalogPayloadKey({ a: 2 }));
  assert.match(catalogPayloadKey(null), /^[0-9a-f]{16}:4$/);
  assert.equal(MAX_PUSHES_PER_RUN, 2);
});

test('the module is pure and no longer named for HubRise; UrbanPiper uses it', () => {
  const src = readFileSync(new URL('../../supabase/functions/_shared/menuAutoSync.js', import.meta.url), 'utf8');
  assert.doesNotMatch(src, /^import /m, 'pure: node --test loads it');
  assert.doesNotMatch(src, /access_token|hubrise_catalog_id/, 'no HubRise connection fields');
  const sync = readFileSync(new URL('../../supabase/functions/_shared/urbanpiper-sync.ts', import.meta.url), 'utf8');
  assert.match(sync, /import \{ catalogPayloadKey, catalogSyncStep, MAX_PUSHES_PER_RUN \} from '\.\/menuAutoSync\.js';/);
});

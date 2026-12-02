// 5.12.192 (Coffee Boy, 2 Dec 2026): a site is never added twice, a repeat says so in one line, and
// the site columns fit with short names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sitesToAdd, addedSitesOf, collapseAlreadyAdded } from './msmPublishView.js';

const company = [{ id: 'L', name: 'Coffee Boy Leeds' }, { id: 'K', name: 'Coffee Boy Frenchgate Interchange Kiosk' }, { id: 'M', name: 'Coffee Boy Frenchgate Interchange Main' }];

test('Add a site leaves out sites in the menu now and sites waiting in a draft', () => {
  const live = { sites: [{ location_id: 'L' }] };
  assert.deepEqual(sitesToAdd(company, live).map((s) => s.id), ['K', 'M']);
  assert.deepEqual(sitesToAdd(company, live, { inMenuNow: ['K'] }).map((s) => s.id), ['M']);
  assert.deepEqual(sitesToAdd(company, live, { pending: new Map([['M', 'Add Main']]) }).map((s) => s.id), ['K']);
});

test('a draft that adds a site already in the menu says so in one line, not one per product', () => {
  const changes = [{ target: 'menu_site', op: 'create', location_id: 'K' }, { target: 'product_site', op: 'create', location_id: 'K' }];
  assert.deepEqual(addedSitesOf(changes), ['K']);
  const preview = { ok: false, sites: [
    { location_id: 'K', name: 'Coffee Boy Frenchgate Interchange Kiosk', health: { ok: false, blocking: Array.from({ length: 514 }, () => ({ code: 'site_has_product', words: 'x' })), warnings: [] } },
    { location_id: 'L', name: 'Coffee Boy Leeds', health: { ok: true, blocking: [], warnings: [] } },
  ] };
  const live = { sites: [{ location_id: 'L' }, { location_id: 'K' }] };
  const out = collapseAlreadyAdded(preview, live, changes);
  const k = out.sites.find((s) => s.location_id === 'K');
  assert.equal(k.health.blocking.length, 1);
  assert.match(k.health.blocking[0].words, /^Coffee Boy Frenchgate Interchange Kiosk is already in the Multi site menu/);
  assert.equal(out.sites.find((s) => s.location_id === 'L').health.ok, true);
  assert.equal(collapseAlreadyAdded(preview, { sites: [{ location_id: 'L' }] }, changes), preview, 'a new site is left alone');
});


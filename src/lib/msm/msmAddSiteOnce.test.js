// 5.12.192 (Coffee Boy, 2 Dec 2026): a site is never added twice, a repeat says so in one line, and
// the site columns fit with short names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sitesToAdd, addedSitesOf, collapseAlreadyAdded } from './msmPublishView.js';
import { shortSiteNames } from './msmGrid.js';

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

test('site column names drop the words every site starts with', () => {
  const m = shortSiteNames(company);
  assert.deepEqual([...m.values()], ['Leeds', 'Frenchgate Interchange Kiosk', 'Frenchgate Interchange Main']);
  assert.equal(shortSiteNames([{ id: 'a', name: 'Coffee Boy' }, { id: 'b', name: 'Coffee Boy Leeds' }]).get('a'), 'Coffee Boy');
  assert.equal(shortSiteNames([{ id: 'a', name: 'Mozz - Sandy' }]).get('a'), 'Mozz - Sandy');
  assert.equal(shortSiteNames([{ id: 'a', name: 'Coffee Boy   Headingley' }, { id: 'b', name: 'Coffee Boy  Preston' }]).get('a'), 'Headingley');
});

test('5.12.193: works for any company, and a separator left at the front goes too', () => {
  const m = shortSiteNames([{ id: 'p', name: 'Mozz Pizza - Provo' }, { id: 's', name: 'Mozz - Sandy' }, { id: 'w', name: 'Mozz Pizza - Woodbine' }]);
  assert.deepEqual([...m.values()], ['Pizza - Provo', 'Sandy', 'Pizza - Woodbine']);
  const n = shortSiteNames([{ id: 'a', name: 'The Crown' }, { id: 'b', name: 'Red Lion' }]);
  assert.deepEqual([...n.values()], ['The Crown', 'Red Lion'], 'nothing shared: full names');
});

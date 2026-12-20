import test from 'node:test';
import assert from 'node:assert/strict';
import { foodHallDraftCheck, foodHallStatusFrom, createFoodHallAdmin } from './foodHallAdmin.js';
import { readFoodHall } from './foodHallPublic.js';
import { hallBasketSummary, venuesInBasket } from './hallBasket.js';

test('admin card blocks the hall as a venue, doubles, and switching on with nothing picked', () => {
  assert.equal(foodHallDraftCheck({ on: false, hallId: 'h', venueIds: ['h'] }).ok, false);
  assert.equal(foodHallDraftCheck({ on: false, hallId: 'h', venueIds: ['a', 'a'] }).ok, false);
  assert.equal(foodHallDraftCheck({ on: true, hallId: '', venueIds: ['a'] }).ok, false);
  assert.equal(foodHallDraftCheck({ on: true, hallId: 'h', venueIds: [] }).ok, false);
  assert.equal(foodHallDraftCheck({ on: true, hallId: 'h', venueIds: ['a', 'b'] }).ok, true);
  assert.equal(foodHallDraftCheck({ on: false, hallId: '', venueIds: [] }).ok, true);
});

test('admin card reads the database answer, and says when the database file has not run', () => {
  assert.equal(foodHallStatusFrom({ error: { code: 'PGRST202', message: 'Could not find the function' } }).state, 'missing');
  assert.deepEqual(foodHallStatusFrom({ error: { message: 'Only ServOS staff can change this.' } }), { state: 'error', words: 'Only ServOS staff can change this.' });
  const s = foodHallStatusFrom({ data: { enabled: true, hall_location_id: 'h', venues: ['a', null], sites: [{ id: 'h', name: 'Hall' }, null] } });
  assert.deepEqual(s, { state: 'ready', enabled: true, hallId: 'h', venueIds: ['a'], sites: [{ id: 'h', name: 'Hall' }], tableService: true, counterCollect: true, showClosed: true, venueText: {}, rentReady: false, reportSites: [] });
});

test('admin card sends what the database function takes', async () => {
  const calls = [];
  const api = createFoodHallAdmin({ rpc: async (n, a) => { calls.push([n, a]); return { data: { enabled: true }, error: null }; } });
  await api.save('o', { on: true, hallId: 'h', venueIds: ['a'] });
  assert.deepEqual(calls[0], ['food_hall_admin_set', { p_org: 'o', p_on: true, p_hall: 'h', p_venues: ['a'] }]);
  const bad = await createFoodHallAdmin({ rpc: async () => { throw new Error('offline'); } }).status('o');
  assert.equal(bad.state, 'error');
});

test('customer page: fails closed to not a hall', async () => {
  assert.equal(await readFoodHall(null, 'x'), null);
  assert.equal(await readFoodHall({ rpc: async () => ({ data: null, error: { message: 'Could not find the function' } }) }, 'x'), null);
  assert.equal(await readFoodHall({ rpc: async () => ({ data: { hall: false }, error: null }) }, 'x'), null);
  assert.equal(await readFoodHall({ rpc: async () => { throw new Error('offline'); } }, 'x'), null);
  assert.equal(await readFoodHall({ rpc: async () => ({ data: { hall: true, venues: [] }, error: null }) }, 'x'), null);
  assert.deepEqual(await readFoodHall({ rpc: async () => ({ data: { hall: true, hall_location_id: 'h', venues: [{ location_id: 'a', name: 'Pizza' }] }, error: null }) }, 'h'),
    { hallLocationId: 'h', venues: [{ location_id: 'a', name: 'Pizza' }], tableService: true, counterCollect: true, showClosed: true });
  // 5.12.330: the hall's ways to order; at least one always on (an older database says both).
  const read = (d) => readFoodHall({ rpc: async () => ({ data: { hall: true, hall_location_id: 'h', venues: [{ location_id: 'a' }], ...d }, error: null }) }, 'h');
  assert.deepEqual(await read({ table_service: false, counter_collect: true, show_closed: false }).then((r) => [r.tableService, r.counterCollect, r.showClosed]), [false, true, false]);
  assert.deepEqual(await read({ table_service: true, counter_collect: false }).then((r) => [r.tableService, r.counterCollect]), [true, false]);
  assert.deepEqual(await read({ table_service: false, counter_collect: false }).then((r) => [r.tableService, r.counterCollect]), [false, true]);
});

test('5.12.330: admin settings read and save', async () => {
  const st = foodHallStatusFrom({ data: { enabled: true, venues: ['a'], table_service: false, counter_collect: true, show_closed: false,
    venue_text: [{ location_id: 'a', tagline: 'Wood fired', cuisine: 'Pizza' }, { tagline: 'x' }] } });
  assert.equal(st.tableService, false); assert.equal(st.showClosed, false);
  assert.deepEqual(st.venueText, { a: { tagline: 'Wood fired', cuisine: 'Pizza', rent: '' } });
  assert.equal(st.rentReady, false, 'the database has not sent rent_percent yet');
  let sent = null;
  const api = createFoodHallAdmin({ rpc: async (n, args) => { sent = [n, args]; return { data: {}, error: null }; } });
  await api.saveSettings('o', { tableService: true, counterCollect: false, showClosed: true, venueText: { a: { tagline: '  Hi ', cuisine: 'x'.repeat(50) } } });
  assert.equal(sent[0], 'food_hall_admin_settings');
  assert.deepEqual(sent[1].p_venue_text, [{ location_id: 'a', tagline: 'Hi', cuisine: 'x'.repeat(30) }]);
  assert.equal(sent[1].p_collect, false);
  // 20 Dec 2026: rent is sent only when the screen has the rent box (else the stored rent is kept)
  await api.saveSettings('o', { tableService: true, counterCollect: true, showClosed: true, venueText: { a: { tagline: 'Hi', cuisine: '', rent: ' 12.5 ' }, b: { tagline: '', cuisine: '', rent: '' } } });
  assert.deepEqual(sent[1].p_venue_text, [{ location_id: 'a', tagline: 'Hi', cuisine: '', rent_percent: '12.5' }, { location_id: 'b', tagline: '', cuisine: '', rent_percent: '' }]);
  const withRent = foodHallStatusFrom({ data: { venues: ['a'], rent_report_sites: ['h', null], venue_text: [{ location_id: 'a', tagline: null, cuisine: null, rent_percent: 15.5 }] } });
  assert.equal(withRent.rentReady, true);
  assert.deepEqual(withRent.reportSites, ['h'], 'the sites that show the report');
  await api.saveReportSites('o', ['h', 'h', '', 'k']);
  assert.deepEqual(sent, ['food_hall_admin_rent_sites', { p_org: 'o', p_sites: ['h', 'k'] }]);
  assert.equal(withRent.venueText.a.rent, '15.5');
});

test('customer page counts the basket across venues, combo picks not counted twice', () => {
  const venues = [{ opsId: 'a' }, { opsId: 'b' }, { opsId: 'c' }];
  const parts = {
    a: { cart: [{ price: 10, qty: 1, mods: [{ price: 2 }] }] },
    b: { cart: [{ price: 9, qty: 1, comboId: 'k', comboRole: 'parent' }, { price: 0, qty: 1, comboId: 'k', comboRole: 'pick' }] },
  };
  const s = hallBasketSummary(venues, parts);
  assert.equal(s.count, 2); assert.equal(s.goodsMinor, 2100); assert.equal(s.venueCount, 2);
  assert.deepEqual(venuesInBasket(venues, parts).map((v) => v.opsId), ['a', 'b']);
});

test('customer page: a slow database reads as not a hall', async () => {
  const slow = { rpc: () => new Promise((r) => setTimeout(() => r({ data: { hall: true, venues: [{ location_id: 'a' }] } }), 200)) };
  assert.equal(await readFoodHall(slow, 'h', 20), null);
});

import { venueOpenInfo } from './hallOpen.js';
test('a venue with no opening hours is closed: browse only, no order ahead', () => {
  const c = venueOpenInfo({ timezone: 'Europe/London', opening_hours: null });
  assert.equal(c.canOrderAhead, false);
});

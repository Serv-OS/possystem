// urbanpiper.parity.test.js: the UrbanPiper twin of every HubRise parity case (17 Dec 2026).
// Run: node --test src/lib/parity/urbanpiper.parity.test.js
//
// UrbanPiper replaces HubRise as the pipe to the delivery apps. A delivery app order from now on is
// source 'delivery_app' with customer.provider 'urbanpiper' and customer.channel the platform
// (supabase/functions/_shared/deliveryApp.js). Each HubRise case in prices, availability, charges,
// tax and loyalty has its twin here: the same basket, the same rule, the same figure as the POS.
// Where UrbanPiper differs on purpose (a pickup price per product, the platform's delivery fee
// and tip on a platform delivered order), the test says so.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MENU, MOD_GROUPS, STORE_MENU, UK_RATES, US_MENU, ctxUK, ctxUS, raw, storeRow, basket } from './fixtures.js';
import { posLine, posLines, posTotals, taxCtxFor } from './pos.js';
import { computeOrderTaxUnified } from '../taxCompute.js';
import { computeCheckTotals } from '../payments/checkTotals.js';
import { roundVat } from '../taxRule.js';
import { buildChannelCloseFields } from '../channelMoney.js';
import { resolveItemPrice } from '../menuPricing.js';
import { mapMenuItemRow } from '../rowMapping.js';
import { readRepo, between } from './src.js';

const vat = (t) => roundVat(t?.totalTax);
const CATS = [...new Set(MENU.map((m) => m.cat))].map((c) => ({ id: c, label: c }));

// The same order as each pipe writes it to order_queue: HubRise (the old shape, as the HubRise
// parity cases build it) and UrbanPiper (urbanpiper-map.ts upOrderToQueueRow: type, source
// 'delivery_app', customer.provider 'urbanpiper', customer.channel the platform).
const TYPE_OF = { delivery: 'delivery', collection: 'collection', eat_in: 'dine-in' };
const totalOf = (items) => items.reduce((s, i) => s + i.price * (i.qty || 1), 0);
const hubOrder = (items, { channel = 'delivery', customer = {} } = {}) =>
  ({ source: 'hubrise', channel, total: totalOf(items), items, customer: { payments: [], ...customer } });
const upOrder = (items, { channel = 'delivery', customer = {}, platform = 'Deliveroo' } = {}) =>
  ({ ref: 'UP-1', source: 'delivery_app', type: TYPE_OF[channel], total: totalOf(items), items,
    customer: { provider: 'urbanpiper', channel: platform, payments: [], ...customer } });
const twin = (items, opts, money) => ({
  hub: buildChannelCloseFields(hubOrder(items, opts), money),
  up: buildChannelCloseFields(upOrder(items, opts), money),
});
const hubLines = (lines) => lines.map((l, i) => ({ id: `h${i}`, itemId: l.itemId, name: l.name, price: l.price, qty: l.qty, mods: [] }));

// ── prices ─────────────────────────────────────────────────────────────────────────────────────
test('prices twin: an UrbanPiper order is booked at the price the platform charged, never repriced from our menu', async () => {
  const fs = await import('node:fs');
  const { upOrderToQueueRow } = await import('../../../supabase/functions/_shared/urbanpiper-map.ts');
  const payload = JSON.parse(fs.readFileSync(new URL('../urbanpiper/fixtures/hand_deliveroo_worked_example.json', import.meta.url), 'utf8'));
  const { row } = upOrderToQueueRow(payload, { locationId: 'loc-1', timeZone: 'Europe/London', phoneRegion: 'GB' });
  assert.equal(row.source, 'delivery_app');
  assert.equal(row.customer.provider, 'urbanpiper');
  // Our menu says something else for every item: the booked sale still carries the platform's prices.
  const dearMenu = row.items.map((it) => ({ id: it.itemId, name: it.name, price: 99, taxRateId: null, taxOverrides: {} }));
  const booked = buildChannelCloseFields(row, { menuItems: dearMenu, taxRates: UK_RATES });
  const plain = buildChannelCloseFields(row, { menuItems: [], taxRates: UK_RATES });
  assert.equal(booked.subtotal, plain.subtotal);
  assert.equal(booked.total, 11.5, 'the BUILD.md worked example books 11.50');
  // The POS copy of a channel order strips itemId whatever the pipe (OrdersHub), so no rule reprices it.
  assert.match(readRepo('src/surfaces/OrdersHub.jsx'), /const lock = \{ itemId: null, status: 'sent', fired: true, voided: false \};/);
});

test('prices twin: the UrbanPiper menu sends the delivery price HubRise sent, for every product, size, option and menu tier', async () => {
  const { buildCatalog } = await import('../../../supabase/functions/_shared/hubrise-map.ts');
  const { buildUpMenu } = await import('../../../supabase/functions/_shared/urbanpiper-map.ts');
  const money = (s) => Number(String(s).split(' ')[0]);
  for (const itemMenuId of [{}, { latte: 'lunch', beer: 'bar', shot: 'bar' }]) {
    const input = { categories: CATS, items: MENU, modifierGroups: MOD_GROUPS, currency: 'GBP', itemMenuId, channel: 'delivery' };
    const hub = buildCatalog(input);
    const up = buildUpMenu(input, { scope: 'master', platforms: ['deliveroo', 'ubereats', 'justeat'] }).payload;
    const upPrice = new Map([...up.items.map((i) => [i.ref_id, i.price]), ...up.options.map((o) => [o.ref_id, o.price])]);
    const skus = hub.products.flatMap((p) => p.skus || []);
    assert.ok(skus.length >= 10, 'the fixture reaches the catalog');
    for (const s of skus) {
      assert.equal(upPrice.get(s.ref), money(s.price), `${s.ref} ${JSON.stringify(itemMenuId)}`);
      // and both are the app's one resolver at the delivery price (the till's rule)
      const m = itemMenuId[s.ref] ?? itemMenuId[raw(s.ref)?.parent_id] ?? null;
      assert.equal(money(s.price), resolveItemPrice(raw(s.ref), 'delivery', m), `${s.ref} resolver`);
    }
    for (const o of (hub.option_lists || []).flatMap((l) => l.options || [])) assert.equal(upPrice.get(o.ref), money(o.price), `option ${o.ref}`);
  }
});

test('prices, allowed difference: UrbanPiper also sends a pickup price where the product has its own collection price', async () => {
  const { buildUpMenu } = await import('../../../supabase/functions/_shared/urbanpiper-map.ts');
  const input = { categories: CATS, items: MENU, modifierGroups: MOD_GROUPS, itemMenuId: {}, channel: 'delivery' };
  const items = buildUpMenu(input, { scope: 'master', platforms: ['ubereats'] }).payload.items;
  const latte = items.find((i) => i.ref_id === 'latte');
  assert.deepEqual(latte.fulfillment_mode_prices, [
    { fulfillment_mode: 'delivery', price: resolveItemPrice(raw('latte'), 'delivery') },
    { fulfillment_mode: 'pickup', price: resolveItemPrice(raw('latte'), 'collection') },
  ]);
  // No collection price of its own: one price, as HubRise.
  assert.equal(items.find((i) => i.ref_id === 'burger').fulfillment_mode_prices, undefined);
});

// ── availability ───────────────────────────────────────────────────────────────────────────────
test('availability twin: the "Visible on" switches send the same items to UrbanPiper as to HubRise (Online and Delivery)', async () => {
  const { channelVisible } = await import('../channelMenu.js');
  const { buildCatalog } = await import('../../../supabase/functions/_shared/hubrise-map.ts');
  const { buildUpMenu } = await import('../../../supabase/functions/_shared/urbanpiper-map.ts');
  const cases = [undefined, null, {}, { pos: false }, { kiosk: false }, { online: false }, { onlineDelivery: false },
    { pos: true, kiosk: true, online: true, onlineDelivery: true }];
  for (const v of cases) {
    const input = { categories: [{ id: 'c', label: 'C' }], items: [{ id: 'x', name: 'Xyz', cat: 'c', pricing: { base: 2 }, visibility: v }],
      modifierGroups: [], currency: 'GBP', itemMenuId: {}, channel: 'delivery' };
    const want = channelVisible({ id: 'x', visibility: v }, 'hubrise');
    assert.equal(buildCatalog(input).products.length === 1, want, `hubrise ${JSON.stringify(v)}`);
    assert.equal(buildUpMenu(input, { scope: 'master', platforms: ['deliveroo'] }).payload.items.length === 1, want, `urbanpiper ${JSON.stringify(v)}`);
  }
});

test('availability twin: an UrbanPiper prepaid sale books a closed check by the same writer, so central stock sees it', async () => {
  const { channelCheckId } = await import('../../../supabase/functions/_shared/deliveryApp.js');
  const store = readRepo('src/store/index.js');
  assert.match(between(store, 'bookChannelSale: async (o) => {', '\n  },\n'), /writeClosedCheckRow\(/, 'bookChannelSale');
  assert.equal(channelCheckId({ source: 'delivery_app', ref: 'UP-9', customer: { provider: 'urbanpiper' } }), 'chk-up-UP-9');
  assert.equal(channelCheckId({ source: 'hubrise', ref: 'HR-9' }), 'chk-hr-HR-9', 'a HubRise sale keeps its id');
});

test('availability twin: sold out items follow the POS as a difference only, never all at once on day one', async () => {
  const { stockDelta, stockTogglePayloads, stockResyncPayloads, buildUpMenu } = await import('../../../supabase/functions/_shared/urbanpiper-map.ts');
  const refs = { itemRefs: ['a', 'b', 'c'], optionRefs: ['oa'], optionRefsByItemId: { a: ['oa'] } };
  // an automatic 86 and an un 86 (as hubriseAutoSync inventoryDelta)
  const d = stockDelta(['a', 'b'], ['b', 'c'], refs);
  assert.deepEqual(d.disable, { items: ['c'], options: [] });
  assert.deepEqual(d.enable, { items: ['a'], options: ['oa'] }, 'a product back on brings the option that sells it');
  assert.deepEqual(stockDelta(['a'], ['a'], refs), { disable: { items: [], options: [] }, enable: { items: [], options: [] } });
  // only the difference goes: a toggle per action, never a replace of the whole list
  const p = stockTogglePayloads({ locationRefId: 'L', disable: d.disable, enable: d.enable });
  assert.deepEqual(p.map((x) => x.action), ['disable', 'enable', 'enable']);
  assert.ok(p.every((x) => x.action === 'disable' || x.action === 'enable'));
  // a full resync is asked for, never automatic on day one: every item back on, then the sold out set off
  assert.deepEqual(stockResyncPayloads('L', { items: ['c'] }).map((x) => x.action), ['enable_all', 'enable_all', 'disable']);
  // the first look only records the sold out set (urbanpiper-sync syncStock)
  const sync = readRepo('supabase/functions/_shared/urbanpiper-sync.ts');
  assert.match(between(sync, 'export async function syncStock(', '\n}\n'), /return 'recorded';/);
  // a store menu marks a sold out item unavailable, as the HubRise inventory did
  const input = { categories: CATS, items: MENU, modifierGroups: MOD_GROUPS, itemMenuId: {}, channel: 'delivery' };
  const st = buildUpMenu(input, { scope: 'store', platforms: ['deliveroo'], outOfStockIds: ['toastie'] }).payload;
  assert.equal(st.items.find((i) => i.ref_id === 'toastie').available, false);
  assert.equal(st.items.find((i) => i.ref_id === 'burger').available, true);
});

test('availability twin: the menu follows a multi site publish or a Menu Manager save by itself, only where ServOS sent it first and auto send is on', async () => {
  const { autoMenu } = await import('../../../supabase/functions/_shared/urbanpiper-sync.ts');
  const { QUIET_MS, MAX_PUSHES_PER_RUN } = await import('../../../supabase/functions/_shared/hubriseAutoSync.js');
  const patches = [];
  const sb = (fp) => ({
    rpc: async () => ({ data: fp, error: null }),
    from: () => ({ update: (patch) => ({ eq: async () => { patches.push(patch); return { error: null }; } }) }),
  });
  const old = new Date(Date.now() - QUIET_MS - 60_000).toISOString();
  const conn = { location_id: 'L', status: 'connected', auto_menu: true, menu_done_at: old, menu_state: 'done',
    menu_fingerprint: 'A', menu_fingerprint_at: old, menu_pushed_fingerprint: 'A' };
  const run = (c, fp, budget = { pushes: 0 }) => autoMenu(sb(fp), c, () => '', budget);
  assert.equal(await run(conn, 'A'), 'idle', 'UrbanPiper has this menu');
  assert.equal(await run(conn, 'B'), 'changed, waiting', 'a change is noted first');
  assert.equal(patches.at(-1).menu_fingerprint, 'B');
  assert.equal(await run({ ...conn, menu_fingerprint: 'B', menu_fingerprint_at: new Date().toISOString() }, 'B'), 'wait', 'still being edited');
  assert.equal(await run({ ...conn, menu_fingerprint: 'B' }, 'B', { pushes: MAX_PUSHES_PER_RUN }), 'next run', 'still: pushed, within the per run budget');
  assert.equal(await run({ ...conn, menu_done_at: null }, 'B'), 'off', 'never sent from ServOS: a menu kept in UrbanPiper is never overwritten');
  assert.equal(await run({ ...conn, auto_menu: false }, 'B'), 'off', 'switched off on the card');
  assert.equal(await run({ ...conn, menu_state: 'waiting' }, 'B'), 'busy', 'one menu at a time');
  assert.equal(await run(conn, null), 'off', 'no fingerprint (migration not run): nothing');
});

// ── charges ────────────────────────────────────────────────────────────────────────────────────
test('charges twin: a platform service fee is booked as service and adds no VAT, as on HubRise', () => {
  const items = [{ id: 'h1', itemId: 'burger', name: 'Burger', price: 9, qty: 2, mods: [] }];
  const money = { menuItems: STORE_MENU, taxRates: UK_RATES };
  const fee = twin(items, { customer: { charges: [{ name: 'Service fee', type: 'other', amount: 1.5 }] } }, money);
  const none = twin(items, {}, money);
  assert.equal(fee.up.service, 1.5);
  assert.equal(fee.up.taxAmount, none.up.taxAmount, 'no VAT on the fee');
  assert.equal(fee.up.taxAmount, fee.hub.taxAmount, 'the same VAT as HubRise');
  assert.equal(fee.up.taxAmount, roundVat(18 - 18 / 1.2), 'VAT on the goods only');
});

test('charges twin: a tip is booked as a tip and a small order fee as service, neither carries UK VAT', () => {
  const items = [{ id: 'h1', itemId: 'burger', name: 'Burger', price: 9, qty: 2, mods: [] }];
  const charges = [{ name: 'Tip', type: 'tip', amount: 2 }, { name: 'Small order fee', type: 'other', amount: 1.5 }];
  const { hub, up } = twin(items, { customer: { charges } }, { menuItems: STORE_MENU, taxRates: UK_RATES });
  assert.deepEqual({ tip: up.tip, service: up.service }, { tip: 2, service: 1.5 });
  assert.deepEqual({ tip: up.tip, service: up.service, tax: up.taxAmount }, { tip: hub.tip, service: hub.service, tax: hub.taxAmount });
  assert.equal(up.taxAmount, roundVat(18 - 18 / 1.2));
});

test('charges, allowed difference: the delivery fee and tip of a platform delivered UrbanPiper order are the platform\'s money, never booked', async () => {
  const { PARTNER_FEES_ARE_PLATFORM_MONEY, PARTNER_FEE_TYPES } = await import('../../../supabase/functions/_shared/urbanpiper-map.ts');
  assert.equal(PARTNER_FEES_ARE_PLATFORM_MONEY, true);
  assert.deepEqual([...PARTNER_FEE_TYPES], ['delivery', 'tip']);
  // They ride as customer.platformCharges, which the close never reads: the sale books the goods.
  const items = [{ id: 'h1', itemId: 'burger', name: 'Burger', price: 9, qty: 1, mods: [] }];
  const row = upOrder(items, { customer: { platformCharges: [{ name: 'Delivery', type: 'delivery', amount: 2.49 }, { name: 'Tip', type: 'tip', amount: 1 }] } });
  const f = buildChannelCloseFields(row, { menuItems: STORE_MENU, taxRates: UK_RATES });
  assert.deepEqual({ deliveryFee: f.deliveryFee, tip: f.tip, total: f.total }, { deliveryFee: 0, tip: 0, total: 9 });
});

// ── tax ────────────────────────────────────────────────────────────────────────────────────────
for (const [id, ot] of [['baby-l', 'collection'], ['baby-l', 'dine-in'], ['cake-slice', 'takeaway']]) {
  test(`tax twin: a size with no VAT of its own follows its product on UrbanPiper: ${id} ${ot}`, () => {
    const b = { orderType: ot, menuId: null, lines: [{ itemId: id, qty: 1 }] };
    const pos = vat(posTotals(b).tax);
    const price = posLine(b, b.lines[0]).price;
    const channel = ot === 'takeaway' ? 'collection' : ot === 'dine-in' ? 'eat_in' : 'collection';
    const { hub, up } = twin([{ id: 'h1', itemId: id, name: id, price, qty: 1, mods: [] }], { channel }, { menuItems: STORE_MENU, taxRates: UK_RATES });
    assert.deepEqual({ hub: hub.taxAmount, up: up.taxAmount }, { hub: pos, up: pos }, `till ${pos}`);
  });
}

test('tax twin: a platform discount on UrbanPiper takes the VAT off exactly as the till books a discounted bill', () => {
  const items = [{ id: 'h1', itemId: 'burger', name: 'Burger', price: 9, qty: 1, mods: [] }, { id: 'h2', itemId: 'sarnie', name: 'Sandwich', price: 4.5, qty: 1, mods: [] }];
  const { hub, up } = twin(items, { customer: { discounts: [{ name: 'Offer', amount: 3 }] } }, { menuItems: STORE_MENU, taxRates: UK_RATES });
  const till = computeCheckTotals({ items: items.map((i) => ({ ...i, taxRateId: storeRow(i.itemId).taxRateId, taxOverrides: storeRow(i.itemId).taxOverrides })),
    checkDiscounts: [{ type: 'amount', value: 3 }], covers: 1, orderType: 'delivery', taxCtx: ctxUK() });
  assert.equal(up.taxAmount, vat(till.tax), `till ${vat(till.tax)}`);
  assert.equal(up.taxAmount, hub.taxAmount);
});

test('tax twin, US: a bag fee is taxed where the profile taxes a service charge, and an offer lowers the added on tax, as the till', () => {
  const US_STORE = US_MENU.map(mapMenuItemRow);
  const items = [{ id: 'u1', itemId: 'burger', name: 'Burger', price: 17, qty: 1, mods: [] }, { id: 'u2', itemId: 'soda', name: 'Soda', price: 10, qty: 1, mods: [] }];
  const tillLines = items.map((i) => ({ ...i, uid: i.id, cat: US_STORE.find((m) => m.id === i.itemId).cat, taxRateId: null, taxOverrides: {} }));
  const money = { menuItems: US_STORE, taxCtx: ctxUS() };
  const fee = twin(items, { platform: 'DoorDash', customer: { charges: [{ name: 'Bag fee', type: 'other', amount: 1.5 }] } }, money);
  assert.equal(fee.up.taxAmount, vat(computeOrderTaxUnified(tillLines, ctxUS(), 'delivery', { discounts: [], service: 1.5, deliveryFee: 0 })), 'bag fee');
  assert.equal(fee.up.taxAmount, fee.hub.taxAmount);
  const off = twin(items, { platform: 'Grubhub', customer: { discounts: [{ name: 'Offer', amount: 5 }] } }, money);
  assert.equal(off.up.taxAmount, vat(computeOrderTaxUnified(tillLines, ctxUS(), 'delivery', { discounts: [{ type: 'amount', value: 5 }], service: 0, deliveryFee: 0 })), 'offer');
  assert.equal(off.up.taxAmount, off.hub.taxAmount);
});

for (const id of ['vat-by-order-type', 'order-type-delivery', 'zero-rate', 'options', 'us-stacked']) {
  test(`tax twin, regression: "${id}" books the same VAT on UrbanPiper as on the till and HubRise`, () => {
    const b = basket(id);
    const pos = vat(posTotals(b).tax);
    const lines = hubLines(posLines(b));
    if (b.region === 'us') {
      const ctx = taxCtxFor(b);
      const discounts = (b.checkDiscounts || []).map((d) => ({ name: d.label, amount: d.value }));
      const { hub, up } = twin(lines, { channel: 'collection', platform: 'DoorDash', customer: { discounts } }, { menuItems: US_MENU.map(mapMenuItemRow), taxCtx: ctx });
      assert.deepEqual({ hub: hub.taxAmount, up: up.taxAmount }, { hub: pos, up: pos });
    } else {
      const channel = b.orderType === 'takeaway' ? 'collection' : b.orderType === 'dine-in' ? 'eat_in' : 'delivery';
      const { hub, up } = twin(lines, { channel }, { menuItems: STORE_MENU, taxRates: UK_RATES });
      assert.deepEqual({ hub: hub.taxAmount, up: up.taxAmount }, { hub: pos, up: pos });
    }
  });
}

test('tax twin, US: a size with no tax profile of its own is taxed on UrbanPiper as on the till', async () => {
  const COLA = { id: 'cola', name: 'Cola', cat: 'drinks', parent_id: null, tax_rate_id: null, tax_profile_id: 'p-cola', pricing: { base: 0 } };
  const LARGE = { id: 'cola-l', name: 'Large', cat: 'drinks', parent_id: 'cola', tax_rate_id: null, tax_profile_id: null, pricing: { base: 4 } };
  const P_COLA = { id: 'p-cola', name: 'Cola levy', active: true, rounding: { mode: 'half_up', level: 'item' }, lines: [
    { id: 'c1', name: 'Reduced', lineType: 'rate', rate: 0.08, mode: 'exclusive', compound: false, taxable: false, orderTypes: ['all'], active: true }] };
  const base = ctxUS();
  const ctx = { ...base, profilesById: { ...base.profilesById, 'p-cola': P_COLA }, itemProfileIds: { ...base.itemProfileIds, cola: 'p-cola' } };
  const store = [...US_MENU, COLA, LARGE].map(mapMenuItemRow);
  const { hub, up } = twin([{ id: 'h', itemId: 'cola-l', name: 'Large', price: 4, qty: 1, mods: [] }], { channel: 'collection', platform: 'DoorDash' }, { menuItems: store, taxCtx: ctx });
  assert.deepEqual({ hub: hub.taxAmount, up: up.taxAmount }, { hub: 0.36, up: 0.36 }, 'the venue default 8.875%, never the product\'s 8%');
});

test('tax twin, US: a size with a stale category of its own is taxed by its product\'s category on UrbanPiper, as on the till', async () => {
  const MAIN = { id: 'main', name: 'Main', cat: 'food', parent_id: null, tax_rate_id: null, pricing: { base: 0 } };
  const MAIN_L = { id: 'main-l', name: 'Large', cat: 'drinks', parent_id: 'main', tax_rate_id: null, pricing: { base: 12 } };
  const store = [...US_MENU, MAIN, MAIN_L].map(mapMenuItemRow);
  const { tillLineTaxRefs, tillLineTaxFields } = await import('../tillLine.js');
  const size = store.find((r) => r.id === 'main-l');
  const till = vat(computeOrderTaxUnified([{ uid: 't', itemId: 'main-l', cat: 'food', price: 12, qty: 1, ...tillLineTaxFields(tillLineTaxRefs(size, store, [])) }], ctxUS(), 'collection'));
  const { hub, up } = twin([{ id: 'h', itemId: 'main-l', name: 'Large', price: 12, qty: 1, mods: [] }], { channel: 'collection', platform: 'Grubhub' }, { menuItems: store, taxCtx: ctxUS() });
  assert.deepEqual({ hub: hub.taxAmount, up: up.taxAmount }, { hub: till, up: till });
});

test('tax twin, US: an UrbanPiper order with no sales tax of the platform\'s own books the same tax record as HubRise', () => {
  const US_STORE = US_MENU.map(mapMenuItemRow);
  const items = [{ id: 'u1', itemId: 'burger', name: 'Burger', price: 17, qty: 1, mods: [] }];
  const plain = buildChannelCloseFields(upOrder(items, { platform: 'DoorDash' }), { menuItems: US_STORE, taxCtx: ctxUS() });
  const hub = buildChannelCloseFields(hubOrder(items), { menuItems: US_STORE, taxCtx: ctxUS() });
  assert.equal(plain.taxAmount, hub.taxAmount, 'no addedTax: the same record as HubRise');
});

// ── loyalty ────────────────────────────────────────────────────────────────────────────────────
test('loyalty twin: an UrbanPiper sale earns as a delivery app surface, under its own check id', async () => {
  const { earnChannelFor } = await import('../loyaltyEarnItems.js');
  assert.equal(earnChannelFor({ source: 'delivery_app', orderType: 'delivery' }), 'delivery_app');
  assert.equal(earnChannelFor({ source: 'hubrise', orderType: 'delivery' }), 'hubrise');
  const store = readRepo('src/store/index.js');
  // the earn carries the sale's own id and source (chk-up-<ref>, 'delivery_app') and never counts a second visit
  assert.match(store, /orderRecord: \{ id: channelCheckId\(o\), ref: o\.ref, items: f\.items, total: f\.total, source: o\.source \}, countOrder: false \}\)/);
});

test('loyalty twin, CRM: urbanpiper-ingest counts the visit once, as hubrise-ingest does, so the POS earn counts none', () => {
  const up = readRepo('supabase/functions/_shared/urbanpiper-ingest.ts');
  const hub = readRepo('supabase/functions/_shared/hubrise-ingest.ts');
  for (const [name, src] of [['urbanpiper', up], ['hubrise', hub]]) {
    assert.match(src, /from\('customer_locations'\)/, `${name}: the visit`);
    assert.match(src, /from\('customer_orders'\)\.insert\(/, `${name}: the order row`);
  }
  assert.match(up, /const source = `urbanpiper:\$\{channel\}`;/, 'CRM source urbanpiper:<platform>');
});

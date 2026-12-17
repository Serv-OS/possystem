/**
 * urbanpiperMenu.test.js: the UrbanPiper menu payload (supabase/functions/_shared/urbanpiper-map.ts
 * buildUpMenu). Run: `node --test src/lib/urbanpiper/` or `npm test`.
 *
 * Federated model: the master call ('-1') carries categories, items, option groups and options once;
 * each store call carries only what varies per store (price, availability, sort). Every key we send
 * must be one the docs' own request sample uses (fixtures/docs_menu_request.json).
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import {
  buildUpMenu, VARIANT_GROUP_PREFIX, OPTION_REF_SEPARATOR, MASTER_FLUSH_DEFAULT, STORE_FLUSH_DEFAULT, TITLE_MAX,
} from '../../../supabase/functions/_shared/urbanpiper-map.ts';
import { buildCatalog } from '../../../supabase/functions/_shared/hubrise-map.ts';
import { menuInput, ITEMS } from './menuFixture.js';

const fixture = (n) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${n}`, import.meta.url), 'utf8'));
const DOCS = fixture('docs_menu_request.json');
const UK = ['deliveroo', 'ubereats', 'justeat'];
const master = (opts = {}, input = {}) => buildUpMenu(menuInput(input), { scope: 'master', platforms: UK, alcoholCategoryIds: ['cat-bar'], ...opts });
const store = (opts = {}, input = {}) => buildUpMenu(menuInput(input), { scope: 'store', platforms: UK, alcoholCategoryIds: ['cat-bar'], ...opts });
const byRef = (list, ref) => list.find((x) => x.ref_id === ref);

// every key the docs' sample uses for an entity (plus its documented siblings that the sample leaves out)
const docKeys = (list, extra = []) => new Set([...list.flatMap((x) => Object.keys(x)), ...extra]);
const ITEM_KEYS = docKeys(DOCS.items);
const OG_KEYS = docKeys(DOCS.option_groups);
const OPT_KEYS = docKeys(DOCS.options);
const CAT_KEYS = docKeys(DOCS.categories);

test('master payload: only keys the docs sample uses, in the docs order (categories, items, option groups, options)', () => {
  const { payload } = master();
  assert.deepEqual(Object.keys(payload), ['flush_categories', 'categories', 'flush_items', 'items', 'flush_option_groups', 'option_groups', 'flush_options', 'options']);
  for (const k of Object.keys(payload)) assert.ok(k in DOCS, `${k} is a documented root key`);
  for (const c of payload.categories) for (const k of Object.keys(c)) assert.ok(CAT_KEYS.has(k), `category key ${k}`);
  for (const i of payload.items) for (const k of Object.keys(i)) assert.ok(ITEM_KEYS.has(k), `item key ${k}`);
  for (const g of payload.option_groups) for (const k of Object.keys(g)) assert.ok(OG_KEYS.has(k), `option group key ${k}`);
  for (const o of payload.options) for (const k of Object.keys(o)) assert.ok(OPT_KEYS.has(k), `option key ${k}`);
  // price is a number, never a money string
  for (const i of payload.items) assert.equal(typeof i.price, 'number');
  for (const o of payload.options) assert.equal(typeof o.price, 'number');
});

test('master flushes nothing by default; a store push flushes its own items and options', () => {
  assert.equal(MASTER_FLUSH_DEFAULT, false);
  assert.equal(STORE_FLUSH_DEFAULT, true);
  const m = master().payload;
  assert.equal(m.flush_items, false); assert.equal(m.flush_categories, false);
  assert.equal(master({ flush: true }).payload.flush_items, true);
  const s = store().payload;
  assert.equal(s.flush_items, true); assert.equal(s.flush_options, true);
});

test('ref_id is our own id: items, categories, option groups and options', () => {
  const { payload } = master();
  assert.ok(byRef(payload.items, 'item-flat-white'));
  assert.ok(byRef(payload.categories, 'cat-drinks'));
  assert.ok(byRef(payload.option_groups, 'grp-milk'));
  assert.ok(byRef(payload.options, 'o-soy'));
  // an option linked to a product carries the product's id, so an order maps back to it
  assert.ok(byRef(payload.options, 'item-oat-milk'));
});

test('publishes exactly what HubRise published: archived, Delivery off, not sold for delivery, Combo with steps and parts stay off', () => {
  const sent = new Set(master().payload.items.map((i) => i.ref_id));
  for (const id of ['item-archived', 'item-no-delivery', 'item-not-sold-delivery', 'item-combo', 'item-oat-milk', 'item-brown-sauce', 'item-latte-reg']) assert.ok(!sent.has(id), `${id} is not sent`);
  const hr = buildCatalog({ categories: menuInput().categories, items: ITEMS, modifierGroups: menuInput().modifierGroups, currency: 'GBP' });
  assert.equal(hr.products.length, sent.size, 'same number of products as the HubRise catalogue');
});

test('categories: one parent level only, specials and empty ones left out', () => {
  const { payload } = master();
  const refs = payload.categories.map((c) => c.ref_id);
  assert.ok(!refs.includes('cat-hidden'), 'special category left out');
  assert.ok(!refs.includes('cat-empty'), 'a category with nothing sent is left out');
  const toasties = byRef(payload.categories, 'cat-toasties');
  assert.equal(toasties.parent_ref_id, 'cat-food', 'two levels down is lifted to the top parent');
  for (const c of payload.categories) if (c.parent_ref_id) assert.ok(!byRef(payload.categories, c.parent_ref_id).parent_ref_id, 'a parent never has a parent');
});

test('sizes: one option group min 1 max 1 of the size rows, item price 0, each size its full price', () => {
  const { payload, refs } = master();
  const latte = byRef(payload.items, 'item-latte');
  assert.equal(latte.price, 0);
  const vg = byRef(payload.option_groups, `${VARIANT_GROUP_PREFIX}item-latte`);
  assert.equal(vg.min_selectable, 1);
  assert.equal(vg.max_selectable, 1);
  assert.deepEqual(vg.item_ref_ids, ['item-latte']);
  assert.equal(byRef(payload.options, 'item-latte-reg').price, 3.1);
  assert.equal(byRef(payload.options, 'item-latte-lg').price, 3.6);
  assert.deepEqual(byRef(payload.options, 'item-latte-lg').opt_grp_ref_ids, [`${VARIANT_GROUP_PREFIX}item-latte`]);
  assert.deepEqual(refs.optionRefsByItemId['item-latte-lg'], ['item-latte-lg']);
});

test('nesting: one level through nested_opt_grps, deeper levels flattened onto the item, loops guarded', () => {
  const { payload } = master();
  const white = byRef(payload.options, 'o-white');
  assert.deepEqual(white.nested_opt_grps, ['grp-toast'], 'White opens Toast level, one level down');
  const toast = byRef(payload.option_groups, 'grp-toast');
  assert.deepEqual(toast.item_ref_ids, [], 'a nested group hangs off its option, not the item (as the docs sample)');
  const butter = byRef(payload.option_groups, 'grp-butter');
  assert.deepEqual(butter.item_ref_ids, ['item-bacon-roll'], 'two levels down is a sibling group on the item');
  assert.deepEqual(byRef(payload.options, 'o-dark').nested_opt_grps, [], 'no second level of nesting is ever sent');
  // Butter loops back to Toast level: it is sent once, nothing repeats
  assert.equal(payload.option_groups.filter((g) => g.ref_id === 'grp-toast').length, 1);
  const roll = payload.option_groups.filter((g) => g.item_ref_ids.includes('item-bacon-roll')).map((g) => g.ref_id);
  assert.deepEqual(roll, ['grp-bread', 'grp-butter', 'grp-sauce', 'grp-sauce-paid', 'instr-egg']);
});

test('add on groups: max -1 (unlimited) normally; DoorDash never gets -1', () => {
  const uk = master().payload;
  assert.equal(byRef(uk.option_groups, 'grp-extras').max_selectable, -1);
  assert.equal(byRef(uk.option_groups, 'grp-extras').min_selectable, 0);
  const us = master({ platforms: ['doordash', 'ubereats'] }).payload;
  for (const g of us.option_groups) assert.ok(g.max_selectable > 0, `${g.ref_id} max is a positive number for DoorDash`);
  assert.equal(byRef(us.option_groups, 'grp-extras').max_selectable, 2, 'the number of options');
  // a single choice group is max 1 whatever is stored
  assert.equal(byRef(uk.option_groups, 'grp-milk').max_selectable, 1);
});

test('min never more than the options: clamped and named', () => {
  const { payload, warnings } = master();
  const dips = byRef(payload.option_groups, 'grp-sauce-paid');
  assert.equal(dips.min_selectable, 3);
  assert.ok(warnings.some((w) => w.code === 'min_over_options' && /Dips/.test(w.message)));
});

test('one option ref = one price: the same product at another price goes up as group~ref, and both get its 86', () => {
  const { payload, refs, warnings } = master();
  const split = `grp-sauce-paid${OPTION_REF_SEPARATOR}item-brown-sauce`;
  assert.equal(byRef(payload.options, 'item-brown-sauce').price, 0);
  assert.equal(byRef(payload.options, split).price, 0.3);
  assert.deepEqual(refs.optionRefsByItemId['item-brown-sauce'], ['item-brown-sauce', split]);
  assert.ok(warnings.some((w) => w.code === 'option_split'));
});

test('86 to available false: the item, a size and the options that sell a sold out product (store push)', () => {
  const { payload } = store({ outOfStockIds: ['item-bacon-roll', 'item-latte-lg', 'item-oat-milk', 'item-brown-sauce'], outOfStockOptionIds: ['o-shot'] });
  assert.equal(byRef(payload.items, 'item-bacon-roll').available, false);
  assert.equal(byRef(payload.items, 'item-flat-white').available, true);
  assert.equal(byRef(payload.options, 'item-latte-lg').available, false, 'a sold out size');
  assert.equal(byRef(payload.options, 'item-latte-reg').available, true);
  assert.equal(byRef(payload.options, 'item-oat-milk').available, false, 'a sold out product takes its option with it');
  assert.equal(byRef(payload.options, `grp-sauce-paid${OPTION_REF_SEPARATOR}item-brown-sauce`).available, false, 'in every group');
  assert.equal(byRef(payload.options, 'o-shot').available, false, 'an option sold out on its own');
  assert.equal(byRef(payload.options, 'o-syrup').available, true);
});

test('store push carries only what varies per store: price, availability, sort, the item to category link', () => {
  const { payload } = store();
  assert.deepEqual(Object.keys(payload), ['flush_items', 'items', 'flush_options', 'options']);
  for (const i of payload.items) assert.deepEqual(Object.keys(i).sort(), ['available', 'category_ref_ids', 'current_stock', 'platform_pricing', 'price', 'ref_id', 'sold_at_store', 'sort_order']);
  for (const o of payload.options) assert.deepEqual(Object.keys(o).sort(), ['available', 'price', 'ref_id', 'sold_at_store']);
  // the same refs as the master push
  assert.deepEqual(payload.items.map((i) => i.ref_id), master().payload.items.map((i) => i.ref_id));
  assert.deepEqual(payload.options.map((o) => o.ref_id), master().payload.options.map((o) => o.ref_id));
  // the store's own price from its own menu (a tier for this store)
  const tiered = store({}, { itemMenuId: { 'item-flat-white': 'm1' }, items: ITEMS.map((i) => (i.id === 'item-flat-white' ? { ...i, pricing: { ...i.pricing, menus: { m1: { delivery: 3.55 } } } } : i)) });
  assert.equal(byRef(tiered.payload.items, 'item-flat-white').price, 3.55);
});

test('platform pricing is always resent for every platform the item is on (a platform price is never overwritten by the base)', () => {
  const { payload } = master();
  const fw = byRef(payload.items, 'item-flat-white');
  assert.deepEqual(fw.platform_pricing, UK.map((platform) => ({ platform, price: 3.3 })));
  const toastie = byRef(payload.items, 'item-no-uber');
  assert.deepEqual(toastie.included_platforms, ['deliveroo', 'justeat'], 'turned off for one platform');
  assert.deepEqual(toastie.platform_pricing.map((p) => p.platform), ['deliveroo', 'justeat']);
});

test('alcohol tags: per platform vocabulary from the docs; unknown alcohol is named, not guessed', () => {
  const { payload } = master({ platforms: ['deliveroo', 'justeat', 'ubereats', 'doordash', 'grubhub'] });
  const beer = byRef(payload.items, 'item-beer');
  assert.deepEqual(beer.tags.deliveroo, ['alcohol-present']);
  assert.deepEqual(beer.tags.justeat, ['alcohol-PRESENT']);
  assert.deepEqual(beer.tags.ubereats, ['alcohol-PRESENT']);
  assert.deepEqual(beer.tags.doordash, ['alcohol-ALCOHOL_PRESENT']);
  assert.deepEqual(beer.tags.grubhub, ['miscellaneous-ALCOHOL']);
  const fw = byRef(payload.items, 'item-flat-white');
  assert.ok(fw.tags.deliveroo.includes('alcohol-absent'));
  assert.ok(fw.tags.justeat.includes('alcohol-ABSENT'));
  assert.equal(fw.tags.doordash, undefined, 'DoorDash has no absent tag');
  // the venue has not said which categories hold alcohol
  const unknown = buildUpMenu(menuInput(), { scope: 'master', platforms: ['deliveroo', 'justeat'] });
  assert.equal(byRef(unknown.payload.items, 'item-beer').tags, undefined);
  assert.ok(unknown.warnings.some((w) => w.code === 'alcohol_unknown' && w.platform === 'justeat' && /Pale ale/.test(w.message)));
});

test('allergens become Deliveroo and Uber Eats tags; nutrition and servings ride key_value_groups', () => {
  const { payload } = master();
  const roll = byRef(payload.items, 'item-bacon-roll');
  assert.ok(roll.tags.deliveroo.includes('allergy-gluten') && roll.tags.deliveroo.includes('allergy-mustard'));
  assert.ok(roll.tags.ubereats.includes('allergen-gluten'));
  assert.ok(!JSON.stringify(roll.tags).includes('Unknown'), 'an unknown allergen name sends nothing');
  assert.deepEqual(roll.key_value_groups, [
    { group: 'Nutrition', key_value_data: [{ key: 'kcal_range_min', value: '420' }, { key: 'kcal_range_max', value: '420' }] },
    { group: 'Servings', key_value_data: [{ key: 'serve_range_min', value: '1' }, { key: 'serve_range_max', value: '1' }] },
  ]);
});

test('warnings name every item that breaks a platform rule, in plain words', () => {
  const { warnings } = master();
  const codes = (c) => warnings.filter((w) => w.code === c);
  assert.ok(codes('title_length').some((w) => w.itemId === 'item-x'));
  assert.ok(codes('zero_price').some((w) => w.itemId === 'item-free-water'), 'a zero price item with no sizes');
  assert.ok(!codes('zero_price').some((w) => w.itemId === 'item-latte'), 'sizes carry the price');
  assert.ok(codes('platform_name_in_text').some((w) => w.itemId === 'item-promo'));
  assert.ok(codes('deliveroo_nutrition').some((w) => w.itemId === 'item-free-water'));
  assert.ok(!codes('deliveroo_nutrition').some((w) => w.itemId === 'item-flat-white'));
  assert.ok(codes('duplicate_option_title').length === 1);
  assert.ok(codes('item_in_parent_category').some((w) => w.itemId === 'item-parent-cat'));
  assert.ok(codes('subcategory_not_supported').some((w) => w.platform === 'deliveroo'));
  assert.ok(codes('subcategory_not_supported').some((w) => w.platform === 'justeat'));
  assert.ok(codes('deliveroo_hero').length === 1, 'no hero picture known');
  for (const w of warnings) {
    assert.ok(w.message && !/[–—]/.test(w.message), 'no long dashes');
    assert.ok(!/\btill\b/i.test(w.message), 'POS, never till');
  }
  // a long title
  const long = buildUpMenu(menuInput({ items: [{ id: 'l1', name: 'A'.repeat(TITLE_MAX + 1), cat: 'cat-drinks', pricing: { base: 1 } }] }), { scope: 'master', platforms: ['ubereats'] });
  assert.ok(long.warnings.some((w) => w.code === 'title_length'));
});

test('Deliveroo hero picture and Uber Eats item pictures are checked when the caller measured them', () => {
  const good = master({ heroImage: { format: 'jpg', width: 1200, height: 800, bytes: 500_000 } });
  assert.ok(!good.warnings.some((w) => w.code === 'deliveroo_hero'));
  const bad = master({ heroImage: { format: 'png', width: 1200, height: 800, bytes: 500_000 } });
  assert.ok(bad.warnings.some((w) => w.code === 'deliveroo_hero'));
  const pics = master({ imageInfo: { 'item-flat-white': { format: 'jpg', width: 400, height: 400, bytes: 10_000 }, 'item-latte': { format: 'jpg', width: 1100, height: 800, bytes: 10_000 } } });
  assert.ok(pics.warnings.some((w) => w.code === 'ubereats_image' && w.itemId === 'item-flat-white'));
  assert.ok(!pics.warnings.some((w) => w.code === 'ubereats_image' && w.itemId === 'item-latte'));
});

test('master links are reset each push (clear_items on groups, clear_opt_grps and clear_nested_opt_grps on options)', () => {
  const { payload } = master();
  for (const g of payload.option_groups) assert.equal(g.clear_items, true);
  for (const o of payload.options) { assert.equal(o.clear_opt_grps, true); assert.equal(o.clear_nested_opt_grps, true); }
  const off = master({ resetLinks: false }).payload;
  assert.equal(off.option_groups[0].clear_items, undefined);
});

test('UK sends no taxes; a US sales tax line only when asked (ST_P, "Sales Tax")', () => {
  assert.equal(master().payload.taxes, undefined);
  const us = master({ platforms: ['doordash'], usSalesTax: { rate: 7.25 } }).payload;
  assert.deepEqual(us.taxes, [{ code: 'ST_P', title: 'Sales Tax', active: true, structure: { value: 7.25 }, item_ref_ids: ['all'] }]);
});

test('an item off every platform is not sent, and says so', () => {
  const { payload, warnings } = master({ platforms: ['ubereats'] });
  assert.ok(!byRef(payload.items, 'item-no-uber'));
  assert.ok(warnings.some((w) => w.code === 'no_platform' && w.itemId === 'item-no-uber'));
});

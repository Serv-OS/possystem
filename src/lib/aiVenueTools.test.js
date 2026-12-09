// 5.12.256: the Back Office assistant on the server. The venue tools (_shared/aiVenueTools.js), the
// proposals for changes, and the wiring: Back Office asks ai-assistant, the screen makes the change.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  menuView, stockView, orderQueueView, recentOrdersView, activityView, waitlistView, searchSops, venueWhen, basePrice,
  venueTools, proposeTools, proposalFor, venueToolPromptLines, VENUE_TOOL_NAMES, PROPOSE_TOOL_NAMES,
} from '../../supabase/functions/_shared/aiVenueTools.js';
import { searchSops as screenSearchSops } from './ops/sopRules.js';
import { buildSystemPrompt, toolsFor } from '../../supabase/functions/_shared/aiAssistantCore.js';
import { askAi } from './askAi.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-09T15:00:00Z');
const menu = {
  categories: [{ id: 'c1', label: 'Pizza', sort_order: 1 }, { id: 'c2', label: 'Drinks', sort_order: 2 }, { id: 'c9', label: 'Quick', is_special: true }],
  groups: [{ id: 'g1', name: 'Crust' }],
  items: [
    { id: 'p1', name: 'Margherita', cat: 'c1', pricing: { base: 12 }, allergens: ['gluten', 'milk'], assigned_modifier_groups: [{ groupId: 'g1' }], description: 'Tomato, mozzarella.' },
    { id: 'p1s', name: 'Margherita Large', parent_id: 'p1', pricing: { base: 16 } },
    { id: 'p2', name: 'Pepperoni', cat: 'c1', pricing: { base: 14 }, allergens: [] },
    { id: 'd1', name: 'Latte', menu_name: 'Caffe Latte', cat: 'c2', pricing: { base: 3.5 } },
    { id: 'o1', name: 'Extra cheese', type: 'subitem', pricing: { base: 1 } },
    { id: 'x1', name: 'Old pizza', cat: 'c1', archived: true },
  ],
  eightySix: [{ item_id: 'p2', created_at: '2026-12-09T12:30:00Z' }],
  stock: [{ item_id: 'd1', par: 20, remaining: 2 }, { item_id: 'p1', par: 10, remaining: 8 }],
};

test('menu overview: categories with counts, options and sizes are not products, archived left out', () => {
  const r = menuView('overview', menu);
  assert.deepEqual(r.categories, [{ category: 'Pizza', category_id: 'c1', products: 2, sold_out: 1 }, { category: 'Drinks', category_id: 'c2', products: 1, sold_out: 0 }]);
  assert.equal(r.total_products, 3);
  assert.equal(r.total_86, 1);
});

test('menu item: price, allergens, sizes, option groups, 86 and stock; ids for a change', () => {
  const r = menuView('item', menu, { query: 'margherita', currency: 'GBP' });
  assert.equal(r.items[0].id, 'p1');
  assert.equal(r.items[0].price, '£12.00');
  assert.equal(r.items[0].allergens, 'gluten, milk');
  assert.equal(r.items[0].option_groups, 'Crust');
  assert.equal(r.items[0].sizes[0].price, '£16.00');
  assert.equal(r.items[0].stock_remaining, 8);
  assert.equal(menuView('item', menu, { query: 'pepperoni' }).items[0].sold_out_86, true);
  assert.equal(menuView('item', menu, { query: 'pepperoni' }).items[0].allergens, 'None declared');
  assert.equal(menuView('item', menu, { query: 'caffe' }).items[0].name, 'Caffe Latte', 'the menu name is searched too');
  assert.equal(menuView('item', menu, { query: 'cheese' }).items[0].kind, 'option');
  assert.equal(menuView('item', menu, { query: 'old pizza' }).found, false);
  assert.ok(menuView('item', menu, {}).error);
  assert.equal(basePrice({ price: 4 }), 4);
});

test('menu category: by name, US money, and an unknown category lists the real ones', () => {
  const r = menuView('category', menu, { query: 'drinks', currency: 'USD' });
  assert.deepEqual(r.items, [{ id: 'd1', name: 'Caffe Latte', price: '$3.50', category: 'Drinks' }]);
  assert.equal(menuView('category', menu, { query: 'sushi' }).found, false);
});

test('stock: what is 86 and since when, low counts, one item by name', () => {
  const r = stockView(menu, { clock: { timeZone: 'Europe/London' }, nowMs: NOW });
  assert.deepEqual(r.eighty_sixed, [{ item: 'Pepperoni', since: '12:30' }]);
  assert.deepEqual(r.low_or_out, [{ item: 'Caffe Latte', remaining: 2, par: 20, status: 'low' }]);
  assert.match(stockView(menu, { query: 'marg', nowMs: NOW }).note, /NOT 86'd/);
  assert.equal(stockView(menu, { query: 'pepp', nowMs: NOW }).eighty_sixed.length, 1);
});

test('times are on the venue clock, 12 hour at a US venue, with the day when not today', () => {
  assert.equal(venueWhen('2026-12-09T20:05:00Z', { timeZone: 'America/Denver', currency: 'USD', nowMs: Date.parse('2026-12-09T21:00:00Z') }), '1:05 pm');
  assert.equal(venueWhen('2026-12-08T12:30:00Z', { timeZone: 'Europe/London', nowMs: NOW }), '8 Dec, 12:30');
  assert.equal(venueWhen(null), null);
});

test('order queue, recent orders, activity, waiting list', () => {
  const q = orderQueueView([
    { ref: 'A1', source: 'online', status: 'received', total: 20, customer: { name: 'Sam' }, created_at: '2026-12-09T13:00:00Z' },
    { ref: 'A2', status: 'collected', created_at: '2026-12-09T14:00:00Z' },
  ], { clock: { timeZone: 'Europe/London' }, nowMs: NOW });
  assert.equal(q.active, 1);
  assert.equal(q.waiting_over_45_minutes, 1);
  assert.equal(q.orders[0].total, '£20.00');
  assert.equal(recentOrdersView([{ id: 'abcdefgh-1', total: 9, voided: true }, { id: 'zzzzzzzz-2', total: 5, closed_at: '2026-12-09T14:00:00Z' }], { nowMs: NOW }).orders.length, 1);
  const a = activityView([{ kind: 'stock', title: "Pepperoni 86'd", actor_name: 'Ana', created_at: '2026-12-09T12:30:00Z' }, { kind: 'void', title: 'Void' }], { query: 'pepperoni', nowMs: NOW });
  assert.equal(a.count, 1);
  assert.equal(a.events[0].by, 'Ana');
  const w = waitlistView([{ party_name: 'Jo Smith', party_size: 4, quoted_wait_min: 20, status: 'waiting', added_at: '2026-12-09T14:40:00Z' }, { party_name: 'X', status: 'seated' }], { nowMs: NOW });
  assert.equal(w.waiting, 1);
  assert.deepEqual([w.parties[0].name, w.parties[0].waiting_minutes], ['Jo', 20]);
});

test('SOP search is the same ranking as the screen (src/lib/ops/sopRules.js)', () => {
  const sops = [{ id: 1, title: 'Spillage', category: 'Safety', text: 'Put out the wet floor sign. Mop the spill.' }, { id: 2, title: 'Cash up', text: 'Count the drawer.' }, { id: 3, title: 'Empty', text: '' }];
  for (const q of ['what is our sop for a spill', 'cash', 'fire', '']) {
    const a = searchSops(sops, q), b = screenSearchSops(sops, q);
    assert.deepEqual({ count: a.count, sops: a.sops, titles: a.titles }, { count: b.count, sops: b.sops, titles: b.titles }, q);
  }
});

test('a change is only ever a proposal, checked first', () => {
  assert.deepEqual(proposalFor('update_item_price', { item_id: 'p1', new_price: '13.5', junk: 1 }).proposal, { name: 'update_item_price', input: { item_id: 'p1', new_price: 13.5 } });
  assert.equal(proposalFor('update_item_price', { item_id: 'p1', new_price: -1 }).ok, false);
  assert.equal(proposalFor('add_menu_item', { name: 'Truffle fries', price: 8 }).ok, false, 'needs a category');
  assert.equal(proposalFor('add_menu_item', { name: 'Truffle fries', price: 8, category_id: 'c1' }).ok, true);
  assert.equal(proposalFor('eighty_six_item', {}).ok, false);
  assert.match(proposalFor('eighty_six_item', { item_name: 'Pepperoni' }).said.note, /NOTHING has changed/);
  assert.equal(proposalFor('delete_everything', {}).ok, false);
});

test('tools and prompt: read tools for everyone, change tools and words only for Back Office', () => {
  assert.deepEqual(venueTools().map((t) => t.name), VENUE_TOOL_NAMES);
  assert.deepEqual(proposeTools().map((t) => t.name), PROPOSE_TOOL_NAMES);
  const phone = buildSystemPrompt({ venues: [], extraLines: venueToolPromptLines({}) });
  assert.match(phone, /You can only read/);
  assert.doesNotMatch(phone, /CHANGES:/);
  const office = buildSystemPrompt({ venues: [], office: true, mayPropose: true, extraLines: venueToolPromptLines({ office: true, mayPropose: true }) });
  assert.match(office, /in Back Office/);
  assert.match(office, /CHANGES:/);
  assert.doesNotMatch(office, /You can only read\. You cannot/);
  for (const text of [venueToolPromptLines({ office: true, mayPropose: true }).join(' '), JSON.stringify([...venueTools(), ...proposeTools()])]) { assert.doesNotMatch(text, /[–—]/); assert.doesNotMatch(text, /\btill\b/i); }
  assert.equal(toolsFor('none').length, 0);
});

test('the client sends surface office and reads proposals; a phone never sends it', async () => {
  let seen;
  const r = await askAi(async (n, o) => { seen = o.body; return { data: { reply: 'ok', proposals: [{ name: 'eighty_six_item', input: { item_name: 'x' } }, { bad: 1 }] } }; }, { messages: [{ role: 'user', content: 'q' }], opsLocationId: 'v1', surface: 'office' });
  assert.equal(seen.surface, 'office');
  assert.equal(r.proposals.length, 1);
  await askAi(async (n, o) => { seen = o.body; return { data: { reply: 'ok' } }; }, { messages: [{ role: 'user', content: 'q' }] });
  assert.equal('surface' in seen, false);
});

test('wiring: the server fences, never writes the menu; Back Office asks the server; the POS is unchanged', () => {
  const fn = read('supabase/functions/ai-assistant/index.ts');
  assert.match(fn, /const office = body\?\.surface === 'office' && caller\.kind === 'office'/);
  assert.match(fn, /const mayPropose = office && !!focusId && focusId === loc/);
  assert.match(fn, /mayPropose \? proposeTools\(\) : \[\]/);
  assert.doesNotMatch(fn, /\.(insert|update|upsert|delete)\(/, 'the assistant function only reads');
  for (const t of ['menu_items', 'eighty_six', 'stock_levels', 'order_queue', 'activity_events', 'waitlist_entries', 'ops_documents']) assert.ok(fn.includes(`from('${t}')`), t);
  const ui = read('src/components/AIChat.jsx');
  assert.match(ui, /if \(mode === 'boh'\) \{ await sendToServer\(newMessages\); return; \}/);
  assert.match(ui, /surface: 'office'/);
  assert.match(ui, /executeConfirmedAction\(action, getStoreActions\(\)\)/);
  assert.match(ui, /const API_ENDPOINT = '\/api\/ai'/, 'the POS assistant still uses its own route');
});

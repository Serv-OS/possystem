// supabase/functions/_shared/aiVenueTools.js (5.12.256: the Back Office assistant moves to the server)
//
// Peter, 9 Dec 2026: "move the back office assistant to the server". The Back Office assistant ran
// its tools in the browser (src/lib/aiTools.js, over the screen's own store), so the Owner app and
// Manager app could not answer menu, allergen, 86, stock, order, activity, waiting list or SOP
// questions. These are the same answers, shaped from database rows the ai-assistant function reads
// with the service role, AFTER the venue is checked against the caller's own list (pickVenues).
//
// PURE: rows in, a tool result out. No database, no clock but the nowMs handed in, so
// src/lib/aiVenueTools.test.js drives every view from node.
//
// WRITES. A Back Office login may also ask for three changes: add a product, change a price, 86 an
// item. The server NEVER makes them. Each comes back as a proposal ({ name, input }); the Back
// Office screen shows it with Confirm and Cancel and makes the change through its own menu code,
// as the person, exactly as it did before (src/lib/aiTools.js executeTool + executeConfirmedAction).

import { moneyText } from './aiAssistantCore.js';

const low = (s) => String(s || '').toLowerCase().trim();
const clip = (s, n = 200) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}...` : t; };

/** A time on the venue clock: '14:05' (or '2:05 pm' at a US venue), with the day when it is not today. */
export function venueWhen(ts, { timeZone = 'Europe/London', currency = 'GBP', nowMs = Date.now(), withDay = 'auto' } = {}) {
  const t = typeof ts === 'number' ? ts : Date.parse(ts || '');
  if (!Number.isFinite(t)) return null;
  const us = String(currency).toUpperCase() === 'USD';
  try {
    const day = (x) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(x));
    const time = new Intl.DateTimeFormat(us ? 'en-US' : 'en-GB', { timeZone, hour: us ? 'numeric' : '2-digit', minute: '2-digit', hour12: us }).format(new Date(t)).toLowerCase();
    const showDay = withDay === true || (withDay === 'auto' && day(t) !== day(nowMs));
    if (!showDay) return time;
    const d = new Intl.DateTimeFormat('en-GB', { timeZone, day: 'numeric', month: 'short' }).format(new Date(t));
    return `${d}, ${time}`;
  } catch {
    return new Date(t).toISOString().slice(0, 16).replace('T', ' ');
  }
}

// ── the menu ─────────────────────────────────────────────────────────────────────────────────

/** A menu row's base price (pricing.base, the figure the Menu manager shows). */
export const basePrice = (row) => {
  const p = row?.pricing;
  const n = Number(p && typeof p === 'object' ? (p.base ?? p.dineIn ?? 0) : row?.price);
  return Number.isFinite(n) ? n : 0;
};
const liveRow = (i) => i && i.archived !== true && i.type !== 'spacer';
const isOption = (i) => i?.type === 'subitem';
const nameOf = (i) => String(i?.menu_name || i?.name || '').trim();
const matches = (i, q) => low(i?.name).includes(q) || low(i?.menu_name).includes(q);
const allergenWords = (i) => (Array.isArray(i?.allergens) && i.allergens.length ? i.allergens.join(', ') : 'None declared');
const groupIds = (i) => (Array.isArray(i?.assigned_modifier_groups) ? i.assigned_modifier_groups : []).map((g) => (g && typeof g === 'object' ? g.groupId || g.id : g)).filter(Boolean);

export const MENU_VIEWS = ['overview', 'category', 'item'];

/**
 * The menu at one venue.
 *   overview  every category with how many products it holds and how many are 86'd
 *   category  the products in one category (query = the category name), ids and prices
 *   item      everything about the products matching a name: price, category, allergens, sizes,
 *             option groups, 86'd or not, stock left
 * @param d { items, categories, groups, eightySix: [{ item_id, created_at }], stock: [{ item_id, par, remaining }] }
 */
export function menuView(view, d, { query = '', currency = 'GBP', limit = 50 } = {}) {
  const m = (n) => moneyText(n, currency);
  const items = (d.items || []).filter(liveRow);
  const cats = d.categories || [];
  const catName = (id) => { const c = cats.find((x) => x.id === id); return c ? String(c.label || c.name || 'Unknown') : 'Unknown'; };
  const out86 = new Set((d.eightySix || []).map((e) => String(e.item_id)));
  const stock = new Map((d.stock || []).map((s) => [String(s.item_id), s]));
  const products = items.filter((i) => !i.parent_id && !isOption(i));
  const q = low(query);

  if (view === 'overview') {
    const rows = cats.filter((c) => !c.parent_id && c.is_special !== true)
      .sort((a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0))
      .map((c) => {
        const mine = products.filter((i) => i.cat === c.id || (Array.isArray(i.cats) && i.cats.includes(c.id)));
        return { category: String(c.label || 'Category'), category_id: c.id, products: mine.length, sold_out: mine.filter((i) => out86.has(String(i.id))).length };
      });
    return { categories: rows, total_products: products.length, total_86: [...out86].filter((id) => items.some((i) => String(i.id) === id)).length };
  }

  if (view === 'category') {
    let list = products;
    let chosen = null;
    if (q) {
      chosen = cats.find((c) => low(c.label) === q) || cats.find((c) => low(c.label).includes(q));
      if (!chosen) return { found: false, message: `No category matches "${query}".`, categories: cats.filter((c) => !c.parent_id).map((c) => c.label).slice(0, 60) };
      list = products.filter((i) => i.cat === chosen.id || (Array.isArray(i.cats) && i.cats.includes(chosen.id)));
    }
    const n = Math.max(1, Math.min(Number(limit) || 50, 80));
    return {
      ...(chosen ? { category: chosen.label, category_id: chosen.id } : {}),
      count: list.length,
      items: list.slice(0, n).map((i) => ({ id: i.id, name: nameOf(i), price: m(basePrice(i)), category: catName(i.cat), ...(out86.has(String(i.id)) ? { sold_out_86: true } : {}) })),
      ...(list.length > n ? { note: `Showing the first ${n} of ${list.length}. Name a category for the rest.` } : {}),
    };
  }

  if (view === 'item') {
    if (!q) return { error: 'Say which item to look up.' };
    const hit = items.filter((i) => matches(i, q));
    if (!hit.length) return { found: false, message: `No item matches "${query}".` };
    // Products first, then sizes, then options; an exact name before a part match.
    const rank = (i) => (low(i.name) === q || low(i.menu_name) === q ? 0 : 1) + (i.parent_id ? 2 : 0) + (isOption(i) ? 4 : 0);
    const groups = d.groups || [];
    return {
      found: true,
      items: hit.sort((a, b) => rank(a) - rank(b)).slice(0, 5).map((i) => {
        const sizes = items.filter((v) => v.parent_id === i.id).map((v) => ({ id: v.id, name: nameOf(v), price: m(basePrice(v)), ...(out86.has(String(v.id)) ? { sold_out_86: true } : {}) }));
        const mods = groupIds(i).map((id) => groups.find((g) => g.id === id)?.name).filter(Boolean);
        const parent = i.parent_id ? items.find((p) => p.id === i.parent_id) : null;
        const s = stock.get(String(i.id));
        return {
          id: i.id, name: nameOf(i),
          kind: isOption(i) ? 'option' : parent ? `size of ${nameOf(parent)}` : 'product',
          price: m(basePrice(i)),
          ...(isOption(i) ? {} : { category: catName(i.cat || parent?.cat), category_id: i.cat || parent?.cat || null }),
          ...(i.description ? { description: clip(i.description, 300) } : {}),
          allergens: allergenWords(i),
          sold_out_86: out86.has(String(i.id)),
          stock_remaining: s ? Number(s.remaining) : null,
          ...(sizes.length ? { sizes } : {}),
          ...(mods.length ? { option_groups: mods.join(', ') } : {}),
        };
      }),
      ...(hit.length > 5 ? { note: `${hit.length} items match. These are the closest 5: ask with a fuller name for another.` } : {}),
    };
  }
  return { error: `Unknown view "${view}". Use one of: ${MENU_VIEWS.join(', ')}.` };
}

/** What is 86'd now (with when), and what is low or out on the daily counts. Optional item name. */
export function stockView(d, { query = '', clock = {}, currency = 'GBP', nowMs = Date.now() } = {}) {
  const all = d.items || [];
  const byId = new Map(all.map((i) => [String(i.id), i]));
  const q = low(query);
  const out86 = (d.eightySix || []).map((e) => {
    const row = byId.get(String(e.item_id));
    const s = (d.stock || []).find((x) => String(x.item_id) === String(e.item_id));
    return { item: row ? nameOf(row) : `Item ${String(e.item_id).slice(0, 8)}`, since: venueWhen(e.created_at, { timeZone: clock.timeZone, currency, nowMs }), ...(s ? { stock_remaining: Number(s.remaining) } : {}) };
  });
  const ids86 = new Set((d.eightySix || []).map((e) => String(e.item_id)));
  const counts = (d.stock || []).map((s) => {
    const par = Number(s.par) || 0, rem = Number(s.remaining) || 0;
    const status = ids86.has(String(s.item_id)) ? "86'd" : rem <= 0 ? 'out' : rem <= Math.max(1, par * 0.2) ? 'low' : 'ok';
    const row = byId.get(String(s.item_id));
    return { item: row ? nameOf(row) : String(s.item_id), remaining: rem, par, status };
  });
  if (q) {
    const e = out86.filter((x) => low(x.item).includes(q));
    const c = counts.filter((x) => low(x.item).includes(q));
    const known = all.find((i) => liveRow(i) && matches(i, q));
    return {
      eighty_sixed: e, counts: c,
      note: e.length ? null : known ? `"${nameOf(known)}" is NOT 86'd now (it is available).` : `No item matches "${query}".`,
    };
  }
  return {
    eighty_sixed_count: out86.length, eighty_sixed: out86.slice(0, 60),
    tracked_items: counts.length, low_or_out: counts.filter((c) => c.status !== 'ok').slice(0, 60),
    ...(counts.length ? {} : { note: 'No items have daily stock counts set.' }),
  };
}

// ── orders, activity, the waiting list ───────────────────────────────────────────────────────

const QUEUE_DONE = new Set(['collected', 'completed', 'cancelled', 'delivered', 'refunded']);
export const STALE_ORDER_MS = 45 * 60 * 1000;

/** Orders in the queue now (online, collection, delivery, kiosk), and any waiting over 45 minutes. */
export function orderQueueView(rows, { clock = {}, currency = 'GBP', nowMs = Date.now() } = {}) {
  const active = (rows || []).filter((o) => !QUEUE_DONE.has(low(o.status)));
  const by = {};
  for (const o of active) { const k = o.status || 'pending'; by[k] = (by[k] || 0) + 1; }
  const stale = active.filter((o) => ['received', 'prep'].includes(low(o.status)) && nowMs - Date.parse(o.created_at || '') > STALE_ORDER_MS);
  return {
    active: active.length, by_status: by,
    ...(stale.length ? { waiting_over_45_minutes: stale.length } : {}),
    orders: active.slice(0, 30).map((o) => ({
      ref: o.ref, source: o.source || o.type || null, status: o.status,
      total: o.total != null ? moneyText(o.total, currency) : null,
      customer: o.customer?.name || o.customer?.firstName || null,
      time: venueWhen(o.created_at, { timeZone: clock.timeZone, currency, nowMs }),
    })),
  };
}

/** The last closed checks, newest first. */
export function recentOrdersView(rows, { clock = {}, currency = 'GBP', nowMs = Date.now() } = {}) {
  return {
    orders: (rows || []).filter((o) => o.voided !== true).map((o) => ({
      id: String(o.id || '').slice(0, 8), total: moneyText(o.total || 0, currency), covers: o.covers ?? null,
      method: o.method || null, server: o.server || null, tip: Number(o.tip) > 0 ? moneyText(o.tip, currency) : null,
      time: venueWhen(o.closed_at, { timeZone: clock.timeZone, currency, nowMs }),
    })),
  };
}

export const ACTIVITY_MAX_HOURS = 168;

/** The activity timeline (who did what, when), newest first, optionally filtered by words. */
export function activityView(rows, { query = '', clock = {}, currency = 'GBP', nowMs = Date.now() } = {}) {
  const q = low(query);
  const list = (rows || []).filter((r) => !q || low(r.title).includes(q) || low(r.body).includes(q));
  return {
    count: list.length,
    events: list.slice(0, 40).map((r) => ({
      kind: r.kind, what: clip(r.title, 160),
      ...(r.body ? { detail: clip(r.body, 240) } : {}),
      ...(r.actor_name ? { by: r.actor_name } : {}),
      when: venueWhen(r.created_at, { timeZone: clock.timeZone, currency, nowMs }),
    })),
  };
}

const WAIT_DONE = new Set(['seated', 'completed', 'cancelled', 'left', 'no_show']);

/** Parties on the waiting list now. First names only (it may be read on a shared screen). */
export function waitlistView(rows, { clock = {}, currency = 'GBP', nowMs = Date.now() } = {}) {
  const wl = (rows || []).filter((w) => !WAIT_DONE.has(low(w.status)));
  return {
    waiting: wl.length,
    parties: wl.slice(0, 30).map((w) => {
      const at = Date.parse(w.added_at || w.created_at || '');
      return {
        name: String(w.party_name || w.customer?.name || 'Guest').trim().split(/\s+/)[0],
        size: w.party_size ?? null, quoted_minutes: w.quoted_wait_min ?? null, status: w.status,
        since: venueWhen(at, { timeZone: clock.timeZone, currency, nowMs }),
        waiting_minutes: Number.isFinite(at) ? Math.max(0, Math.round((nowMs - at) / 60000)) : null,
      };
    }),
  };
}

// ── SOPs (the same ranking as src/lib/ops/sopRules.js searchSops: a test holds the two together) ──

export const SOP_RESULT_CHARS = 8000;
export const SOP_RESULT_LIMIT = 3;
export const SOP_NONE_WORDS = 'No SOPs are set up at this venue yet. A manager marks a document as an SOP in Back Office, Operations, Documents.';
const STOP = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'what', 'whats', 'our', 'we', 'do', 'does', 'how', 'i', 'it', 'this', 'that', 'sop', 'sops', 'procedure', 'policy', 'with', 'at', 'if', 'when', 'my', 'me', 'you', 'be', 'can', 'should']);
const terms = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
const stem = (w) => w.replace(/(ing|ers|er|es|s|ed)$/, '');
const count = (hay, needle) => { if (!needle) return 0; let n = 0, i = 0; for (;;) { i = hay.indexOf(needle, i); if (i < 0) return n; n++; i += needle.length; } };

export function searchSops(sops, query, { limit = SOP_RESULT_LIMIT, maxChars = SOP_RESULT_CHARS } = {}) {
  const live = (sops || []).filter((s) => s && String(s.text || '').trim());
  const titles = live.map((s) => s.title);
  const q = terms(query).map(stem);
  const scored = live.map((s) => {
    const title = String(s.title || '').toLowerCase();
    const body = String(s.text || '').toLowerCase();
    let score = 0;
    for (const t of q) { score += count(title, t) * 10 + Math.min(count(body, t), 20); }
    return { s, score };
  });
  const picked = (q.length ? scored.filter((x) => x.score > 0).sort((a, b) => b.score - a.score) : scored).slice(0, limit);
  const out = picked.map(({ s }) => {
    const text = String(s.text || '');
    const truncated = text.length > maxChars;
    return { title: s.title, category: s.category || null, text: truncated ? text.slice(0, maxChars) : text, chars: text.length, truncated };
  });
  return {
    count: out.length, sops: out, titles,
    note: !live.length ? SOP_NONE_WORDS : (q.length && !out.length ? `No SOP matches "${String(query || '').trim()}". The SOPs that exist are listed in titles.` : null),
  };
}

// ── the tool list ────────────────────────────────────────────────────────────────────────────

const VENUE_PROP = { type: 'string', description: 'The venue id from list_venues. Leave it out when there is only one venue.' };

export const VENUE_TOOL_NAMES = ['get_menu', 'get_stock_status', 'get_order_queue', 'get_recent_orders', 'search_activity', 'get_waitlist', 'search_sops'];
/** The three changes a Back Office login may ask for. The server only proposes them. */
export const PROPOSE_TOOL_NAMES = ['add_menu_item', 'update_item_price', 'eighty_six_item'];

/** The read tools every caller who may use the assistant gets (one venue each, fenced by pickVenues). */
export function venueTools() {
  return [
    {
      name: 'get_menu',
      description: 'The menu at one venue. view overview: every category, how many products and how many are 86\'d. view category: the products in a category (query = category name) with ids and prices. view item: everything about the items matching a name (query): price, category, description, allergens, sizes, option groups, whether it is 86\'d, stock left. THE tool for "does the burger have gluten?", "how much is the latte?", "what is on the menu?", "tell me about the glazed donut".',
      input_schema: { type: 'object', properties: { venue: VENUE_PROP, view: { type: 'string', enum: MENU_VIEWS }, query: { type: 'string', description: 'With item: the item name or part of it. With category: the category name.' } }, required: ['view'] },
    },
    {
      name: 'get_stock_status',
      description: 'What is 86\'d (sold out, switched off) right now and since when, and which items are low or out on their daily counts. Give item_name to ask about one item ("is the donut 86\'d?", "how many donuts left?").',
      input_schema: { type: 'object', properties: { venue: VENUE_PROP, item_name: { type: 'string' } }, required: [] },
    },
    {
      name: 'get_order_queue',
      description: 'Orders waiting now at one venue (online, collection, delivery, kiosk): how many by status, each order, and how many have waited over 45 minutes.',
      input_schema: { type: 'object', properties: { venue: VENUE_PROP }, required: [] },
    },
    {
      name: 'get_recent_orders',
      description: 'The last closed checks at one venue, newest first: total, covers, how it was paid, server, time.',
      input_schema: { type: 'object', properties: { venue: VENUE_PROP, limit: { type: 'number', description: 'How many (default 10, most 50).' } }, required: [] },
    },
    {
      name: 'search_activity',
      description: 'The activity timeline at one venue: who did what and when (86s, stock, voids, refunds, discounts, device and ops events). For "when did the donut get 86\'d and who by?", "what changed today?".',
      input_schema: { type: 'object', properties: { venue: VENUE_PROP, query: { type: 'string', description: 'Words to look for in the event.' }, kind: { type: 'string', description: 'Only this kind of event (e.g. stock).' }, hours_back: { type: 'number', description: 'How far back (default 24, most 168).' } }, required: [] },
    },
    {
      name: 'get_waitlist',
      description: 'Parties on the waiting list now at one venue: size, quoted wait, how long they have waited.',
      input_schema: { type: 'object', properties: { venue: VENUE_PROP }, required: [] },
    },
    {
      name: 'search_sops',
      description: 'Search one venue\'s SOPs (standard operating procedures, policies, how we do it) and get the best matches with their full text to quote from, plus the titles of every SOP. For "what is our SOP for a spill", "how do we cash up", "what is our policy on refunds". An empty query lists every SOP.',
      input_schema: { type: 'object', properties: { venue: VENUE_PROP, query: { type: 'string' } }, required: [] },
    },
  ];
}

/** The change tools, Back Office only. Each one only shows the person a Confirm card. */
export function proposeTools() {
  return [
    {
      name: 'add_menu_item',
      description: 'Propose a new product on the menu of the venue this person is looking at. Get the category id from get_menu (overview) first. Nothing is added until the person presses Confirm on their screen.',
      input_schema: { type: 'object', properties: { name: { type: 'string' }, price: { type: 'number', description: 'The price as a number, e.g. 8 or 8.5.' }, category_id: { type: 'string', description: 'A category_id from get_menu.' }, description: { type: 'string' } }, required: ['name', 'price', 'category_id'] },
    },
    {
      name: 'update_item_price',
      description: 'Propose a new price for one item at the venue this person is looking at. Get the item id from get_menu (item) first. Nothing changes until the person presses Confirm on their screen.',
      input_schema: { type: 'object', properties: { item_id: { type: 'string', description: 'The id from get_menu.' }, item_name: { type: 'string' }, new_price: { type: 'number' } }, required: ['item_id', 'new_price'] },
    },
    {
      name: 'eighty_six_item',
      description: 'Propose to 86 (mark sold out) a product, a size or an option at the venue this person is looking at. Give the id from get_menu when you have it, else the name. Nothing changes until the person presses Confirm on their screen.',
      input_schema: { type: 'object', properties: { item_id: { type: 'string' }, item_name: { type: 'string' } }, required: [] },
    },
  ];
}

/**
 * Check a change the model asked for and turn it into a proposal for the screen.
 * @returns {{ ok: true, proposal: { name: string, input: object }, said: object } | { ok: false, error: string }}
 */
export function proposalFor(name, input = {}) {
  const text = (v, n) => String(v ?? '').trim().slice(0, n);
  const price = (v) => { const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= 100000 ? Math.round(n * 100) / 100 : null; };
  const said = { shown_for_confirmation: true, note: 'A Confirm card is on the person\'s screen now. NOTHING has changed yet. Tell them, in one line, to press Confirm to go ahead.' };
  if (name === 'add_menu_item') {
    const p = price(input.price);
    if (!text(input.name, 80) || p == null || !text(input.category_id, 80)) return { ok: false, error: 'A new product needs a name, a price and a category_id from get_menu.' };
    return { ok: true, said, proposal: { name, input: { name: text(input.name, 80), price: p, category_id: text(input.category_id, 80), ...(text(input.description, 300) ? { description: text(input.description, 300) } : {}) } } };
  }
  if (name === 'update_item_price') {
    const p = price(input.new_price);
    if (!text(input.item_id, 80) || p == null) return { ok: false, error: 'A price change needs the item id from get_menu and the new price.' };
    return { ok: true, said, proposal: { name, input: { item_id: text(input.item_id, 80), ...(text(input.item_name, 80) ? { item_name: text(input.item_name, 80) } : {}), new_price: p } } };
  }
  if (name === 'eighty_six_item') {
    if (!text(input.item_id, 80) && !text(input.item_name, 80)) return { ok: false, error: 'Say which item to 86.' };
    return { ok: true, said, proposal: { name, input: { ...(text(input.item_id, 80) ? { item_id: text(input.item_id, 80) } : {}), ...(text(input.item_name, 80) ? { item_name: text(input.item_name, 80) } : {}) } } };
  }
  return { ok: false, error: `There is no tool called ${name}.` };
}

/** The extra prompt lines for the new tools, and for a Back Office login that may propose changes. */
export function venueToolPromptLines({ office = false, mayPropose = false } = {}) {
  const lines = [
    'For the menu, prices, allergens and what an item contains use get_menu. For what is 86\'d or low use get_stock_status. For orders waiting use get_order_queue; for who did what and when use search_activity. If one tool comes back empty, try another before saying you cannot help.',
    'ALLERGENS: only say what get_menu returns. If it says "None declared", say none are declared on the menu and that staff must check with the kitchen: never say an item is safe.',
    'SOPs: for "how do we", "what is the procedure", "what is our policy" call search_sops and answer in the SOP\'s OWN WORDS, steps in order, naming the SOP ("From the Cash up SOP: ..."). Never invent a step. If no SOP covers it, say so and list the titles that exist.',
  ];
  if (office) lines.push('This person is in Back Office on a computer: answers can run a little longer, and a short list is fine. Plain text only: no tables, no markdown.');
  if (mayPropose) {
    lines.push('CHANGES: you can propose three changes at the venue this person is looking at: add a product (add_menu_item), change a price (update_item_price), 86 an item (eighty_six_item). Look the item or category up with get_menu first so the id is real. Calling the tool only puts a Confirm card on their screen: nothing changes until they press Confirm. Never say a change is done. You cannot delete anything or change anything else: say they can do that in Back Office.');
  }
  return lines;
}

// supabase/functions/_shared/opsAgents.js (5.12.236, AI Manager release 4: Stock, Customers, Cards and cash)
//
// Pure rules, no database: ai-ops-agents reads the rows and passes them in. Every finding is a note
// (kind 'note'): it tells a manager something worth a look and links to the screen that fixes it.
// Nothing here changes a stock, review, booking or payment row. Reorders stay with the morning
// brief (po.raise), old apps with the Device doctor.
//
// Each finding carries a target_key; ai-ops-agents never asks the same key twice in 8 days, so a key
// holds a date or an id when the same thing may need asking again later.

import { venueClockParts, addDaysISO } from './bookingGuest.js';
import { clockShort, dayShort, hhmmText } from './venueDates.js';

export const STOCK_AGENT = 'stock_watch';
export const CUSTOMER_AGENT = 'customer_care';
export const MONEY_AGENT = 'cards_cash';
export const OPS_AGENTS = Object.freeze([STOCK_AGENT, CUSTOMER_AGENT, MONEY_AGENT]);
export const OPS_LEVELS = Object.freeze(['suggest', 'off']);
export const opsLevelOf = (v) => (v === 'off' ? 'off' : 'suggest');

export const PRICE_RISE_MIN = 0.08;          // 8% or more on the same item
export const WASTE_SPIKE = 1.5;              // this week at least 1.5 times the usual week
export const WASTE_MIN_VALUE = 25;           // and at least 25 (pounds, dollars, euros)
export const BAD_REVIEW_MAX = 3;             // 3 stars or fewer
export const REVIEW_WAIT_MS = 60 * 60 * 1000;
export const BIG_PARTY = 8;
export const CARD_STUCK_MS = 15 * 60 * 1000; // charged on the reader, not on a closed check
export const CARD_FAILS = 3;                 // reader errors on one reader in 30 minutes
export const CARD_FAIL_WINDOW_MS = 30 * 60 * 1000;
export const CASH_UP_AFTER_MS = 16 * 60 * 60 * 1000;
export const CASH_UP_LOOKBACK_MS = 3 * 24 * 60 * 60 * 1000;
export const RUNOUT_FROM_MIN = 5 * 60;       // run out notes from 05:00 at the venue, once a day
export const RUNOUT_LIST = 8;                // at most this many items named in one note
// Sites per stock_prep_runouts call. 20270127a: each prep plan now counts add ons, so a call of many
// busy sites takes longer (a rig of 50 busy sites: 17 s at worst); 10 keeps one call short.
export const RUNOUT_BATCH = 10;

/**
 * One stock_prep_runouts call failed: 'stop' when the database has no such function yet (PostgREST
 * PGRST202, Postgres 42883), so it is not asked again for every batch; 'next' for any other fault (a
 * slow call cut off by a time limit), so only that call's sites miss their note this hour.
 */
export function runOutBatchFault(error) {
  const code = String(error?.code ?? '');
  return code === 'PGRST202' || code === '42883' ? 'stop' : 'next';
}

const ms = (v) => { const t = Date.parse(v || ''); return Number.isFinite(t) ? t : null; };
const first = (name) => String(name || '').trim().split(/\s+/)[0] || '';
const clean = (s, n = 80) => String(s ?? '').replace(/[–—]/g, ',').replace(/\s+/g, ' ').trim().slice(0, n);
const SYMBOL = { GBP: '£', USD: '$', EUR: '€' };
export function money(v, currency = 'GBP') {
  const n = Number(v) || 0;
  const s = SYMBOL[String(currency || '').toUpperCase()] ?? '';
  return `${n < 0 ? '-' : ''}${s}${Math.abs(n).toFixed(2)}`;
}
/** The Monday of the week a day is in: one waste note a week at most. */
export const weekOf = (ymd) => { const d = new Date(`${ymd}T12:00:00Z`); return addDaysISO(ymd, -((d.getUTCDay() + 6) % 7)); };
const pct = (x) => `${Math.round(x * 100)}%`;

export function timeWords(t, timeZone = 'Europe/London', us = false) {
  try {
    return clockShort(new Date(t), timeZone, us ? 'USD' : 'GBP');
  } catch {
    return new Date(t).toISOString().slice(11, 16);
  }
}
const hhmm = (s, us) => {
  const [h, m] = String(s || '').slice(0, 5).split(':').map(Number);
  if (!Number.isFinite(h)) return '';
  if (!us) return `${String(h).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}`;
  return hhmmText(`${String(h).padStart(2, '0')}:${String(m || 0).padStart(2, '0')}`, 'USD');
};
const dateWords = (ymd, us) => {
  try { return dayShort(`${ymd}T12:00:00Z`, us ? 'USD' : 'GBP'); } catch { return ymd; }
};

// ── Stock: made items that run out (5.12.296, the stock forecast flow step 4) ──────────────────────

const qtyWords = (q) => { const v = Number(q) || 0; const r = Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10; return r.toLocaleString('en-GB', { maximumFractionDigits: 1 }); };
const unitWords = (u) => { const t = String(u || '').trim(); if (!/^[a-z]+_(us|uk|imp)$/i.test(t)) return t; const b = t.toLowerCase().replace(/_(us|uk|imp)$/, ''); return b === 'floz' ? 'fl oz' : b; };
/** How much to make, the way a kitchen says it: '2 batches (288 each)', or '37 each' with no batch size. */
export function makeWords(qty, batch, unit) {
  const q = Number(qty) || 0, b = Number(batch) || 0, u = unitWords(unit);
  const units = `${qtyWords(q)}${u ? ` ${u}` : ''}`;
  if (!(b > 1)) return units;
  const n = Math.round((q / b) * 100) / 100;
  return `${n.toLocaleString('en-GB', { maximumFractionDigits: 2 })} ${n === 1 ? 'batch' : 'batches'} (${units})`;
}

/**
 * ONE note a day for a site, never one an item: the made items whose stock on hand runs out today
 * or tomorrow and that need making TODAY, and the ones a new batch cannot reach in time.
 * @param rows  stock_prep_runouts' rows for the site: { recipe_id, name, unit, batch, runs_out_k,
 *              first_ready_k, late, make_today, done_today, short_today, short_tomorrow }
 * @param businessDay  the venue's business day (the note's key, so it is asked once a day)
 * Returns the finding, or null when nothing needs a manager today.
 */
export function runOutFinding({ rows = [], businessDay, nowMs }) {
  const when = (k) => (k === 0 ? 'today' : 'tomorrow');
  const list = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    const name = clean(r?.name || 'A made item', 50);
    const left = Math.max(0, (Number(r?.make_today) || 0) - (Number(r?.done_today) || 0));
    const short = Number(r?.short_today) > 0 ? 0 : Number(r?.short_tomorrow) > 0 ? 1 : null;
    const out = r?.runs_out_k == null || !(Number(r.runs_out_k) <= 1) ? null : Number(r.runs_out_k);
    const cannot = short != null && (r?.late === true || (r?.first_ready_k != null && short < Number(r.first_ready_k)));
    if (!cannot && !(left > 0 && out != null)) continue;      // made tomorrow in time, or already made: nothing to do today
    const make = left > 0 ? ` Make ${makeWords(left, r?.batch, r?.unit)} today.` : '';
    list.push({
      name, rank: cannot ? 0 : out === 0 ? 1 : 2,
      words: cannot ? `${name} runs out ${when(out ?? short)} and a new batch cannot be ready in time.${make}` : `${name} runs out ${when(out)}.${make}`,
    });
  }
  if (!list.length || !businessDay) return null;
  list.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  const more = list.length > 2 ? ` and ${list.length - 2} more` : '';
  return {
    kind: 'note', target_key: `runout:${businessDay}`,
    title: list.length === 1 ? list[0].words.split('. ')[0].replace(/\.$/, '') : `${list.length} made items run out soon: ${list.slice(0, 2).map((x) => x.name).join(', ')}${more}`,
    why: `${list.slice(0, 3).map((x) => x.words).join(' ')} Open the Prep list for the week.`,
    payload: { open: 'prep', display: list.slice(0, RUNOUT_LIST).map((x) => x.words) },
    expires_at: new Date(nowMs + 86400000).toISOString(),
  };
}

// ── Stock ────────────────────────────────────────────────────────────────────────────────────

/**
 * Price rises on supplier invoices, and waste well above the usual week.
 * @param lines      invoice lines from the last 7 days: { invoice_id, matched_item_id, description, unit, unit_price, created_at }
 * @param earlier    earlier lines for the same items: same shape
 * @param invoices   { id, supplier_name, invoice_number, invoice_date }
 * @param waste      waste events from the last 35 days: { item_name, cost_value, occurred_at }
 */
export function stockFindings({ lines = [], earlier = [], invoices = [], waste = [], nowMs, currency = 'GBP', today }) {
  const out = [];
  const inv = Object.fromEntries(invoices.map((i) => [i.id, i]));

  // Price rises: each line against the last price paid for the same item and unit before it.
  const rises = new Map();
  for (const l of lines) {
    const price = Number(l.unit_price);
    if (!l.matched_item_id || !(price > 0)) continue;
    const at = ms(l.created_at) ?? 0;
    const before = [...earlier, ...lines]
      .filter((e) => e !== l && e.matched_item_id === l.matched_item_id && (e.unit || '') === (l.unit || '') && e.invoice_id !== l.invoice_id && (ms(e.created_at) ?? 0) < at && Number(e.unit_price) > 0)
      .sort((a, b) => (ms(b.created_at) ?? 0) - (ms(a.created_at) ?? 0))[0];
    if (!before) continue;
    const was = Number(before.unit_price);
    const rise = (price - was) / was;
    if (rise < PRICE_RISE_MIN || price - was < 0.05) continue;
    const list = rises.get(l.invoice_id) || [];
    list.push({ name: clean(l.description || 'Item', 50), was, now: price, rise });
    rises.set(l.invoice_id, list);
  }
  for (const [invoiceId, list] of rises) {
    const i = inv[invoiceId] || {};
    const supplier = clean(i.supplier_name || 'a supplier', 50);
    list.sort((a, b) => b.rise - a.rise);
    const top = list[0];
    const more = list.length > 1 ? ` and ${list.length - 1} more` : '';
    out.push({
      kind: 'note', target_key: `price:${invoiceId}`,
      title: `${supplier} put prices up: ${top.name} ${pct(top.rise)}${more}`,
      why: `${list.slice(0, 3).map((x) => `${x.name} ${money(x.was, currency)} to ${money(x.now, currency)}`).join('; ')}. Check the invoice, ask the supplier, or look for another price.`,
      payload: { invoice_id: invoiceId, open: 'invoices', display: list.slice(0, 6).map((x) => `${x.name}: ${money(x.was, currency)} to ${money(x.now, currency)} (+${pct(x.rise)})`) },
      expires_at: new Date(nowMs + 3 * 86400000).toISOString(),
    });
  }

  // Waste: the last 7 days against the 4 weeks before.
  const weekAgo = nowMs - 7 * 86400000, fiveAgo = nowMs - 35 * 86400000;
  let thisWeek = 0, before4 = 0;
  const byItem = new Map();
  for (const w of waste) {
    const t = ms(w.occurred_at), v = Number(w.cost_value) || 0;
    if (t == null || t < fiveAgo || t > nowMs) continue;
    if (t >= weekAgo) {
      thisWeek += v;
      const k = clean(w.item_name || 'Item', 40);
      byItem.set(k, (byItem.get(k) || 0) + v);
    } else before4 += v;
  }
  const usual = before4 / 4;
  if (thisWeek >= WASTE_MIN_VALUE && usual > 0 && thisWeek >= usual * WASTE_SPIKE) {
    const top = [...byItem.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    out.push({
      kind: 'note', target_key: `waste:${weekOf(today || new Date(nowMs).toISOString().slice(0, 10))}`,
      title: `Waste is up: ${money(thisWeek, currency)} this week, usually ${money(usual, currency)}`,
      why: `Most of it: ${top.map(([n, v]) => `${n} ${money(v, currency)}`).join(', ')}. Check prep amounts and how these are stored.`,
      payload: { open: 'waste', this_week: Math.round(thisWeek * 100) / 100, usual: Math.round(usual * 100) / 100, display: top.map(([n, v]) => `${n}: ${money(v, currency)}`) },
      expires_at: new Date(nowMs + 2 * 86400000).toISOString(),
    });
  }
  return out;
}

// ── Customers ────────────────────────────────────────────────────────────────────────────────

/**
 * Bad reviews with no reply, and big bookings today or tomorrow.
 * @param reviews  { id, customer_name, rating, comment, status, created_at, source_platform }
 * @param replies  { feedback_id, status }
 * @param bookings { id, booking_date, start_time, covers, status, customer }
 */
export function customerFindings({ reviews = [], replies = [], bookings = [], nowMs, timeZone = 'Europe/London', us = false }) {
  const out = [];
  const answered = new Set(replies.filter((r) => ['approved', 'sent'].includes(r.status)).map((r) => r.feedback_id));
  for (const r of reviews) {
    const at = ms(r.created_at);
    if (at == null || !(Number(r.rating) > 0) || Number(r.rating) > BAD_REVIEW_MAX) continue;
    if (nowMs - at < REVIEW_WAIT_MS || nowMs - at > 7 * 86400000) continue;
    if (answered.has(r.id) || r.status === 'resolved') continue;
    const who = first(r.customer_name) || 'A guest';
    const stars = `${Number(r.rating)} star`;
    const where = r.source_platform ? ` on ${clean(r.source_platform, 20).replace(/^./, (c) => c.toUpperCase())}` : '';
    out.push({
      kind: 'note', target_key: `review:${r.id}`,
      title: `Reply to ${who}'s ${stars} review${where}`,
      why: `${r.comment ? `"${clean(r.comment, 140)}". ` : ''}A quick, kind reply wins people back. Open Reviews to send one; the AI can draft it.`,
      payload: { feedback_id: r.id, open: 'reviews', urgent: Number(r.rating) <= 1 },
      expires_at: new Date(at + 7 * 86400000).toISOString(),
    });
  }

  const today = venueClockParts(timeZone, nowMs).ymd;
  const tomorrow = addDaysISO(today, 1);
  for (const b of bookings) {
    if (!['confirmed', 'prepaid'].includes(b.status) || !(Number(b.covers) >= BIG_PARTY)) continue;
    if (b.booking_date !== today && b.booking_date !== tomorrow) continue;
    const name = clean(b.customer?.name || [b.customer?.first_name, b.customer?.last_name].filter(Boolean).join(' ') || '', 40);
    const when = b.booking_date === today ? 'today' : 'tomorrow';
    out.push({
      kind: 'note', target_key: `booking:${b.id}`,
      title: `Party of ${Number(b.covers)} ${when} at ${hhmm(b.start_time, us)}${name ? ` (${name})` : ''}`,
      why: `Check you have enough staff on and the kitchen knows. ${dateWords(b.booking_date, us)}.`,
      payload: { booking_id: b.id, open: 'bookings', covers: Number(b.covers) },
      expires_at: new Date(nowMs + 2 * 86400000).toISOString(),
    });
  }
  return out;
}

// ── Cards and cash ───────────────────────────────────────────────────────────────────────────

// Declines that are the guest or the staff (cancelled, no money, wrong PIN, card refused): not a reader fault.
const GUEST_DECLINE = /cancel|balance|insufficient|declined|refused|pin|expired card|not allowed|blocked|lost|stolen|limit/i;

/**
 * Card readers in trouble and cash ups not done.
 * @param jobs      terminal jobs from the last 2 hours: { id, target_terminal_id, status, decline_reason, charge_minor, currency, created_at, charged_at, closed_check_id, needs_human }
 * @param terminals { id, label, serial_number }
 * @param drawers   open drawer sessions: { id, drawer_id, cash_in_at, status }
 * @param drawerNames { [drawer_id]: name }
 */
export function moneyFindings({ jobs = [], terminals = [], drawers = [], drawerNames = {}, nowMs, timeZone = 'Europe/London', us = false }) {
  const out = [];
  const t = (x) => timeWords(x, timeZone, us);
  const label = (id) => {
    const r = terminals.find((x) => x.id === id || x.adyen_terminal_id === id);
    return clean(r?.label || (r?.serial_number ? `Reader ${String(r.serial_number).slice(-4)}` : 'A card reader'), 40);
  };

  // A card charged on the reader with no check closed: money taken, sale not recorded.
  for (const j of jobs) {
    const at = ms(j.charged_at) ?? ms(j.created_at);
    if (at == null) continue;
    const stuck = (j.status === 'approved' && !j.closed_check_id && nowMs - at >= CARD_STUCK_MS) || j.needs_human === true;
    if (!stuck) continue;
    const amt = Number(j.charge_minor) > 0 ? money(Number(j.charge_minor) / 100, j.currency) : 'A payment';
    out.push({
      kind: 'note', target_key: `cardstuck:${j.id}`,
      title: `${amt} card payment at ${t(at)} is not on a check`,
      why: `${label(j.target_terminal_id)} took the card but the POS did not close the check. Find the order and close it as card, or refund it, so the money matches.`,
      payload: { urgent: true, job_id: j.id, open: 'payments' },
      expires_at: new Date(nowMs + 24 * 3600000).toISOString(),
    });
  }

  // Reader errors (not the guest): several in 30 minutes on one reader.
  const fails = new Map();
  for (const j of jobs) {
    const at = ms(j.created_at);
    if (at == null || nowMs - at > CARD_FAIL_WINDOW_MS) continue;
    const readerFault = j.status === 'expired' || (j.status === 'declined' && j.decline_reason && !GUEST_DECLINE.test(String(j.decline_reason)));
    if (!readerFault) continue;
    const k = String(j.target_terminal_id || '');
    const f = fails.get(k) || { n: 0, last: 0, reason: '' };
    f.n += 1; if (at > f.last) { f.last = at; f.reason = clean(String(j.decline_reason || 'timed out').replace(/^\d+\s*/, ''), 60); }
    fails.set(k, f);
  }
  for (const [reader, f] of fails) {
    if (f.n < CARD_FAILS) continue;
    const hour = new Date(f.last).toISOString().slice(0, 13);
    out.push({
      kind: 'note', target_key: `cardfail:${reader}:${hour}`,
      title: `${label(reader)} failed ${f.n} card payments in 30 minutes`,
      why: `Last error: ${f.reason || 'timed out'}. Check it has power and network, then restart it. Use another reader meanwhile.`,
      payload: { urgent: true, terminal: reader, open: 'status' },
      expires_at: new Date(nowMs + 3 * 3600000).toISOString(),
    });
  }

  // Cash ups: a drawer opened in the last 3 days and still open after 16 hours.
  for (const d of drawers) {
    const at = ms(d.cash_in_at);
    if (d.status !== 'open' || at == null || nowMs - at < CASH_UP_AFTER_MS || nowMs - at > CASH_UP_LOOKBACK_MS) continue;
    const name = clean(drawerNames[d.drawer_id] || 'A cash drawer', 40);
    out.push({
      kind: 'note', target_key: `cashup:${d.id}`,
      title: `${name} was not cashed up`,
      why: `Opened ${dateWords(venueClockParts(timeZone, at).ymd, us)} at ${t(at)} and still open. Count it and cash up on the POS so the takings are right.`,
      payload: { drawer_session_id: d.id, open: 'cash' },
      expires_at: new Date(nowMs + 24 * 3600000).toISOString(),
    });
  }
  return out;
}

// ── Coming later, built 9 Dec 2026 (5.12.255): sold out everywhere, quiet day offers ─────────────

export const SOLD_OUT_MIN_SITES = 2;         // 86'd at 2 sites or more
export const SOLD_OUT_SHARE = 0.5;           // and at half or more of the sites that sell it
export const QUIET_DAY_RATIO = 0.7;          // tomorrow's weekday runs at 70% or less of a usual day
export const QUIET_MIN_WEEKS = 3;            // at least 3 of the last 4 same weekdays traded
export const QUIET_FROM_HOUR = 11;           // asked from 11:00 to 17:59 venue time, the day before
export const QUIET_TO_HOUR = 18;

/** One key for "the same product" across a company's sites: the Multi site menu link, else the name. */
export const productKey = (row) => {
  const m = String(row?.master_id || '').trim();
  if (m) return `m:${m}`;
  const n = String(row?.menu_name || row?.name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return n ? `n:${n}` : '';
};

/**
 * Products 86'd at several of a company's sites at once: a supply problem, not one kitchen.
 * One note at every site where it is 86'd, naming the others.
 * @param sites   { id, name } every site of the company (not demo)
 * @param items   menu rows of those sites: { id, location_id, name, menu_name, master_id, archived, type }
 * @param eightySix rows: { location_id, item_id, created_at }
 * @returns {{ [locationId]: Array<finding> }}
 */
export function soldOutFindings({ sites = [], items = [], eightySix = [], nowMs }) {
  const out = {};
  const siteName = Object.fromEntries(sites.map((s) => [String(s.id), clean(s.name || 'a site', 40)]));
  const live = items.filter((i) => i && !i.archived && i.type !== 'spacer' && siteName[String(i.location_id)]);
  const byId = new Map(live.map((i) => [`${i.location_id}|${i.id}`, i]));
  const sellers = new Map();   // key -> Set of sites that sell it
  for (const i of live) {
    const k = productKey(i);
    if (!k) continue;
    (sellers.get(k) || sellers.set(k, new Set()).get(k)).add(String(i.location_id));
  }
  const outAt = new Map();     // key -> Map(site -> row)
  for (const e of eightySix) {
    const row = byId.get(`${e.location_id}|${e.item_id}`);
    if (!row) continue;
    const k = productKey(row);
    if (!k) continue;
    (outAt.get(k) || outAt.set(k, new Map()).get(k)).set(String(e.location_id), row);
  }
  for (const [k, at] of outAt) {
    const selling = sellers.get(k)?.size || 0;
    if (at.size < SOLD_OUT_MIN_SITES || !selling || at.size / selling < SOLD_OUT_SHARE) continue;
    const anyRow = [...at.values()][0];
    const name = clean(anyRow.menu_name || anyRow.name || 'An item', 50);
    const names = [...at.keys()].map((s) => siteName[s]).sort();
    for (const site of at.keys()) {
      const others = names.filter((n) => n !== siteName[site]);
      (out[site] ||= []).push({
        kind: 'note', target_key: `soldout:${k}`,
        title: `${name} is sold out at ${at.size} of ${selling} sites`,
        why: `Also 86'd at ${others.slice(0, 4).join(', ')}${others.length > 4 ? ` and ${others.length - 4} more` : ''}. That looks like a supply problem: check with the supplier, and take it off online menus until it is back.`,
        payload: { open: 'menu', product_key: k, sites: names, display: names.map((n) => `86'd at ${n}`) },
        expires_at: new Date(nowMs + 2 * 86400000).toISOString(),
      });
    }
  }
  return out;
}

/**
 * 5.12.318: the same help for a company with ONE site, which has no other site to compare with: what has been
 * 86'd since yesterday or longer (and not for over two weeks: that one is off the menu). One note a day.
 * @param items, eightySix  that site's, as soldOutFindings takes them. @param today  the venue's day, YYYY-MM-DD
 * @returns the finding, or null
 */
export const STILL_OUT_FROM_MS = 20 * 3600000;   // marked the day before, not this shift
export const STILL_OUT_TO_MS = 14 * 86400000;
export function stillOutFinding({ items = [], eightySix = [], nowMs, today }) {
  const byId = new Map(items.filter((i) => i && !i.archived && i.type !== 'spacer').map((i) => [String(i.id), i]));
  const out = [];
  for (const e of eightySix) {
    const row = byId.get(String(e?.item_id));
    const age = nowMs - ms(e?.created_at);
    if (!row || !Number.isFinite(age) || age < STILL_OUT_FROM_MS || age > STILL_OUT_TO_MS) continue;
    out.push({ name: clean(row.menu_name || row.name || 'An item', 50), days: Math.max(1, Math.round(age / 86400000)) });
  }
  if (!out.length || !today) return null;
  out.sort((a, b) => b.days - a.days || a.name.localeCompare(b.name));
  const since = (n) => (n === 1 ? 'since yesterday' : `for ${n} days`);
  return {
    kind: 'note', target_key: `stillout:${today}`,
    title: out.length === 1 ? `${out[0].name} has been sold out ${since(out[0].days)}` : `${out.length} items are still sold out from before today`,
    why: `${out.slice(0, 4).map((x) => `${x.name} ${since(x.days)}`).join(', ')}${out.length > 4 ? ` and ${out.length - 4} more` : ''}. If it is back, put it back on sale. If not, check with the supplier.`,
    payload: { open: 'menu', display: out.slice(0, 12).map((x) => `${x.name}: sold out ${since(x.days)}`) },
    expires_at: new Date(nowMs + 86400000).toISOString(),
  };
}

const WEEKDAY = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/**
 * Tomorrow looks quiet: its weekday has traded well under a usual day lately. Suggest an offer.
 * @param days      day sums of the last 28 business days: { business_day, net_sales }
 * @param bookings  tomorrow's bookings: { booking_date, covers, status }
 */
export function quietDayFinding({ days = [], bookings = [], nowMs, timeZone = 'Europe/London' }) {
  const parts = venueClockParts(timeZone, nowMs);
  const hour = Math.floor(parts.min / 60);
  if (hour < QUIET_FROM_HOUR || hour >= QUIET_TO_HOUR) return null;
  const today = parts.ymd;
  const tomorrow = addDaysISO(today, 1);
  const dow = new Date(`${tomorrow}T12:00:00Z`).getUTCDay();
  const traded = days.filter((d) => d.business_day < today && d.business_day >= addDaysISO(today, -28) && Number(d.net_sales) > 0);
  if (traded.length < 10) return null;
  const avg = traded.reduce((s, d) => s + Number(d.net_sales), 0) / traded.length;
  const same = traded.filter((d) => new Date(`${d.business_day}T12:00:00Z`).getUTCDay() === dow);
  if (same.length < QUIET_MIN_WEEKS || !(avg > 0)) return null;
  const sameAvg = same.reduce((s, d) => s + Number(d.net_sales), 0) / same.length;
  const ratio = sameAvg / avg;
  if (ratio > QUIET_DAY_RATIO) return null;
  const covers = bookings.filter((b) => b.booking_date === tomorrow && ['confirmed', 'prepaid', 'seated'].includes(b.status))
    .reduce((s, b) => s + (Number(b.covers) || 0), 0);
  const day = WEEKDAY[dow];
  return {
    kind: 'note', target_key: `quiet:${tomorrow}`,
    title: `Tomorrow looks quiet: send a ${day} offer?`,
    why: `${day}s have run at ${pct(ratio)} of a usual day over the last 4 weeks${covers ? `, and ${covers} covers are booked` : ''}. A short offer to your customers today can fill it. Open Marketing to send one.`,
    payload: { open: 'marketing', day: tomorrow, ratio: Math.round(ratio * 100) / 100, booked_covers: covers },
    expires_at: new Date(nowMs + 30 * 3600000).toISOString(),
  };
}

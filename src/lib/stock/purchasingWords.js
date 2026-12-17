/**
 * stock/purchasingWords.js: the words and pills of the multi site Purchasing screens (multi site
 * stock Drop 3, v5.11.96, contract 4.1 and 4.2). Pure: the only import is the shared purchasing
 * rules (dayWords, moneyWords) and lib/currency.js, so node --test drives every word here. Plain words,
 * never a dash. 5.12.57: every money word takes the symbol of the site shown; a missing one is the
 * active venue's (currencySymbol()), never a typed pound sign.
 *
 * Pill tones are the stockUi Pill tones: good, neutral, warn, bad, blue.
 */
import { dayWords, moneyWords, hmWords } from './purchasingRules.js';
import { ACCEPT_MAX_C } from './deliveryTempRule.js';
import { zoneOrActive } from './venueZone.js';
import { currencySymbol } from '../currency.js';
import { activeText, activeWord } from '../venueWords.js';   // 5.12.314: UK and US words

const pill = (text, tone) => Object.freeze({ text, tone });

/** stock_due_to_order statuses (map 4.3, mockup scrDue). */
export const DUE_PILLS = Object.freeze({
  ordered: pill('Ordered', 'good'),
  not_yet: pill('Not yet', 'neutral'),
  waiting_approval: pill('Waiting approval', 'warn'),
  missed: pill('Missed cut off', 'bad'),
  standing: pill('Standing order', 'blue'),
  held: pill('Held by supplier', 'blue'),
});
export const duePill = (status) => DUE_PILLS[status] || pill('Not yet', 'neutral');

/** stock_po_approvals statuses. */
export const APPROVAL_PILLS = Object.freeze({
  waiting: pill('Waiting approval', 'warn'),
  approved: pill('Approved', 'good'),
  sent_back: pill('Sent back', 'neutral'),
  sent_anyway: pill('Sent anyway', 'warn'),
  sent_unapproved: pill('Sent unapproved', 'warn'),
  missed: pill('Missed cut off', 'bad'),
  get cancelled() { return pill(activeWord('Cancelled'), 'neutral'); },
});
export const approvalPill = (status) => APPROVAL_PILLS[status] || null;

/** purchase_orders.status in words. */
export const ORDER_STATUS_WORDS = Object.freeze({ DRAFT: 'Draft', SENT: 'Sent', PARTIAL: 'Part received', RECEIVED: 'Received', get CANCELLED() { return activeWord('Cancelled'); } });
export const ORDER_STATUS_TONES = Object.freeze({ DRAFT: 'neutral', SENT: 'blue', PARTIAL: 'warn', RECEIVED: 'good', CANCELLED: 'neutral' });
export const orderStatusPill = (status) => pill(ORDER_STATUS_WORDS[status] || String(status || ''), ORDER_STATUS_TONES[status] || 'neutral');

/** supplier_invoices.match_status (H7). */
export const MATCH_PILLS = Object.freeze({
  matched: pill('Matched', 'good'),
  price_issue: pill('Price issue', 'warn'),
  qty_issue: pill('Quantity issue', 'warn'),
  both: pill('Both', 'bad'),
  by_hand: pill('Approved by hand', 'neutral'),
});
export const matchPill = (status) => MATCH_PILLS[status] || null;
export const LOCKED_PILL = pill('Locked', 'neutral');

/** stock_credit_requests.status and reason. */
export const CREDIT_PILLS = Object.freeze({ asked: pill('Asked', 'warn'), received: pill('Received', 'good'), written_off: pill('Written off', 'neutral') });
export const creditPill = (status) => CREDIT_PILLS[status] || pill('Asked', 'warn');
export const CREDIT_TABS = Object.freeze([['asked', 'Asked'], ['received', 'Received'], ['written_off', 'Written off']]);
export const CREDIT_REASONS = Object.freeze([['overcharge', 'Overcharge'], ['short', 'Short delivery'], ['not_coming', 'Not coming'], ['damaged', 'Damaged'], ['other', 'Other']]);
export const creditReasonWords = (r) => (CREDIT_REASONS.find(([id]) => id === r) || [null, 'Other'])[1];

/** Forecast reasons (4.2): the stored word and what the screen says. */
export const FORECAST_REASONS = Object.freeze([['weather', 'Weather'], ['local_event', 'Local event'], ['booking', 'Pre order or booking'], ['promotion', 'Promotion'], ['closure', 'Closure'], ['other', 'Other']]);
export const forecastReasonWords = (r) => (FORECAST_REASONS.find(([id]) => id === r) || [null, ''])[1];

/** The other pills of 4.1 used by more than one screen. */
export const PILLS = Object.freeze({
  overBudget: pill('Over budget', 'bad'),
  sentUnapproved: pill('Sent unapproved', 'warn'),
  priceRose: pill('Price rose', 'warn'),
  coming: pill('Coming', 'blue'),
  ourKitchen: pill('Our kitchen', 'blue'),
  partReceived: pill('Part received', 'warn'),
});
export const needsApprovalPill = (limit, symbol = currencySymbol()) => pill(`Needs approval: over ${moneyWords(limit, symbol)}`, 'warn');

/** 'Standing order 6 a day' (every day of the week) or 'Standing order 6'. */
export function standingPillWords(qty, everyDay = false) {
  const q = Math.round((Number(qty) || 0) * 1000) / 1000;
  return everyDay ? `Standing order ${q} a day` : `Standing order ${q}`;
}

const LONG_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** 'every day', 'every Monday and Thursday', 'every Mon, Wed and Fri' for delivery_dows. */
export function dowsWords(dows) {
  const ds = [...new Set((dows || []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
  if (!ds.length) return 'no days';
  if (ds.length === 7) return 'every day';
  const names = ds.length > 2 ? ds.map((d) => LONG_DAYS[d].slice(0, 3)) : ds.map((d) => LONG_DAYS[d]);
  return `every ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`}`;
}

/**
 * One standing order line on the supplier page (4.2): '<site>: 6 x 2 L whole milk every day. Sent by
 * us at the order by time, changeable until then.' or, for a supplier who holds it, 'Held by the
 * supplier, no email.'
 */
export function standingRowWords({ siteName = '', lines = [], dows = [], held = false } = {}) {
  const what = (lines || []).map((l) => `${Math.round((Number(l.qty_packs) || 0) * 1000) / 1000} x ${l.label || l.name || 'item'}`).join(', ') || 'nothing yet';
  const tail = held ? 'Held by the supplier, no email.' : 'Sent by us at the order by time, changeable until then.';
  return `${siteName ? `${siteName}: ` : ''}${what} ${dowsWords(dows)}. ${tail}`;
}

/**
 * The Order pad's budget card (4.2): null when there is no budget (the card is not drawn).
 * { title, rule, right, over }: '$2,140 spent + $320 basket of $2,600' (in the site's symbol).
 */
export function budgetWords(budget, basketTotal = 0, symbol = currencySymbol()) {
  if (!budget || budget.budget === null || budget.budget === undefined) return null;
  const spent = Number(budget.spent) || 0;
  const basket = Number(basketTotal) || 0;
  const total = Number(budget.budget) || 0;
  return {
    title: 'Budget this week',
    rule: budget.rule === 'fixed' ? '(fixed)' : '(a % of forecast sales)',
    right: `${moneyWords(spent, symbol)} spent + ${moneyWords(basket, symbol)} ${activeWord('basket')} of ${moneyWords(total, symbol)}`,
    over: spent + basket > total + 0.004,
  };
}

/** The Budgets screen's rule words. */
export const BUDGET_RULES = Object.freeze([['pct_of_forecast', '% of forecast'], ['fixed', 'Fixed']]);
export const budgetRuleWords = (b) => (b?.rule === 'fixed' ? 'Fixed' : b?.rule === 'pct_of_forecast' ? `${Number(b.pct)}% of forecast` : 'No budget');

/** A timestamp in the venue's time as 'Tue 14:00' (and 'Tue 22 Oct 14:00' with withDate); 'Tue 2:00 PM' at a US venue. */
export function atWords(iso, tz = null, { withDate = false, venue = null } = {}) {
  if (!iso) return '';
  const t = new Date(iso);
  if (Number.isNaN(t.getTime())) return '';
  const zone = zoneOrActive(tz); // 5.12.57: the venue's zone, never London for a US venue ('' until it is known)
  if (!zone) return '';
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(t); // batch 8 ok: parts only
    const g = (k) => parts.find((p) => p.type === k)?.value;
    const ymd = `${g('year')}-${g('month')}-${g('day')}`;
    const words = dayWords(ymd, venue);
    return `${withDate ? words : words.slice(0, 3)} ${hmWords(`${g('hour')}:${g('minute')}`, venue)}`;
  } catch { return ''; }
}

/** 'Coming 1 Nov' for a dated price that has not started. */
export function comingWords(ymd) {
  const w = dayWords(ymd);
  return w ? `Coming ${w.slice(4)}` : 'Coming';
}

/** A percentage change as '+6.2%' or '-3%'; '' when unknown. Over 5% is a "Price rose" pill. */
export function pctWords(pct) {
  const p = Number(pct);
  if (pct === null || pct === undefined || !Number.isFinite(p)) return '';
  const r = Math.round(p * 10) / 10;
  return `${r > 0 ? '+' : ''}${r}%`;
}
export const priceRose = (pct) => Number(pct) > 5;

/** The split total check (stock_invoice_split's words): ok within 1p. */
export function splitCheck(splits, total, symbol = currencySymbol()) {
  const sum = Math.round((splits || []).reduce((s, x) => s + (Number(x.amount) || 0), 0) * 100) / 100;
  const t = Math.round((Number(total) || 0) * 100) / 100;
  const ok = Math.round(Math.abs(sum - t) * 100) <= 1;
  return { ok, sum, words: ok ? '' : `The splits add up to ${moneyWords(sum, symbol)}, the invoice is ${moneyWords(t, symbol)}.` };
}

/**
 * The goods in temperature rule in C: over 8 C is turned away. 14 Dec 2026: the figure is the one in
 * deliveryTempRule.js (shared with the Manager app and its server); a venue's own rule, F at a US venue,
 * is deliveryTempRule(currency).
 */
export { ACCEPT_MAX_C };
export function tempCheck(tempC, dryGoods = false) {
  if (dryGoods) return { known: true, tooWarm: false };
  const n = tempC === '' || tempC === null || tempC === undefined ? null : Number(tempC);
  const known = n !== null && Number.isFinite(n);
  return { known, tooWarm: known && n > ACCEPT_MAX_C };
}

/** A receive line that is not the product ordered needs its allergens checked (4.2). */
export const SUBSTITUTE_NOTICE = 'This is a different product. Check its allergens before it goes on the shelf.';

/** The Order pad and Orders words of 4.2. */
export const PAD_WORDS = Object.freeze({
  noSiteTitle: 'Order pad',
  noSiteSub: 'An order belongs to one site.',
  whichSite: 'Which site?',
  manyNoteBefore: 'Head office can also order for many sites at once (launch allocations, central cups and beans) from ',
  manyButton: 'Order for many sites',
  manyNoteAfter: '.',
  approvalsNoticeBold: 'Approvals never cost a delivery.',
  approvalsNotice: ' The approver is told at once. 60 minutes before the order by time it passes to the area manager; 30 minutes before, head office gets ',
  approvalsNoticeSend: 'Send anyway',
  approvalsNoticeEnd: '; at the order by time it is sent and marked "sent unapproved".',
  sentForApprovalBold: 'Sent for approval.',
  sentForApproval: ' The approver is told now; it passes up 60 and 30 minutes before the cut off.',
  orderSentBold: 'Order sent',
  orderSent: ' to the site\'s order email with CC, account number and a CSV attached.',
  sendOrder: 'Send order',
  savedLists: 'Saved lists',
  get saveAsList() { return activeText('Save this [[basket]] as a list'); },
  repeatLast: 'Repeat last order',
});
// 5.12.57: the money heading is in the site's own symbol ('Line $ (ex VAT)' at a US site).
// 5.12.57: exTax is the site's words ('before tax' at a US site)
export const HEADERS_MULTI_OF = (deliveryDow, symbol = currencySymbol(), exTax = 'ex VAT') => ['Item', 'On hand', 'Forecast use', `Par (${deliveryDow == null ? 'next' : ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][deliveryDow]})`, 'Suggested', 'Order', 'Supplier', `Line ${symbol} (${exTax})`];

/**
 * 5.12.318: the same words for a company with one site. Nobody is called head office or an area manager
 * there. An order over the approval limit waits for a second person: any other login that opens Purchasing
 * at the site (the database never lets someone approve the order they raised), told at once and again 60 and
 * 30 minutes before the order by time; then it is sent, marked "sent unapproved". One person on their own
 * has nobody to ask, so every place that says it is waiting also says how to send it now.
 */
export const ONE_SITE_WORDS = Object.freeze({
  approvalsNoticeBold: 'An order over the approval limit needs a second person.',
  approvalsNotice: ' Everyone else who can approve it is told at once, and again 60 and 30 minutes before the order by time. At the order by time it is sent and marked "sent unapproved".',
  approvalHint: 'An order over this waits for a second person to approve it: anyone else who opens Purchasing here. Nobody can approve their own order. Leave it empty if one person does the ordering.',
  orderSent: ' to the supplier, with your account number and a CSV attached.',
  reminded: ' The people who can approve it were reminded.',
  ownOrder: 'Nobody can approve their own order, so somebody else has to approve it. To send it now, press Change order and take it under the limit, or raise the approval limit on the supplier, then send it again.',
});

/** Who can approve, after an order was held back: the names the database gave, or how to send it alone. */
export function oneSiteApprovalWords({ approvers = [], orderBy = '' } = {}) {
  const names = (Array.isArray(approvers) ? approvers : []).map((n) => String(n ?? '').trim()).filter(Boolean);
  if (names.length) {
    const who = names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} or ${names[names.length - 1]}`;
    return `Waiting for approval. ${who} can approve it in Orders.`;
  }
  return `Waiting for approval, and nobody else here can approve it. ${orderBy ? `It is sent at the order by time (${orderBy}). ` : ''}To send it now, raise the approval limit on the supplier, then send it again from Orders.`;
}

/** What the database says with "head office" in it, for a company with one site. Anything else as it was. */
export function oneSiteSaid(text) {
  if (typeof text !== 'string') return text;
  return text
    .replace(/^(Over the maximum .*)\. Split the order or ask head office\.$/, '$1. Split the order, or change the maximum on the supplier.')
    .replace(/\. Ask head office to set it, or order it by hand for approval\.$/, '. Ask the owner to set it up, or order it by hand for approval.');
}

// ── the lists that show more than one status (5.12.318) ─────────────────────────────────────────
/** Orders still to do: not sent, sent, or part received. The list the owner works from, as it always was. */
export const OPEN_ORDER_STATUSES = Object.freeze(['DRAFT', 'SENT', 'PARTIAL']);

/**
 * One page of several statuses, from a reader that takes one. fetchOne(status, after) answers stockApi's
 * { data: { rows, next }, error }. `after` is this function's own next ({ status: cursor }): a status with no
 * more pages is left out. Rows come back sorted by `sort`. Any error is the page's error.
 */
export async function pageOfStatuses(fetchOne, statuses, after = null, sort = null) {
  const ask = after ? statuses.filter((s) => after[s]) : statuses;
  const got = await Promise.all(ask.map((s) => fetchOne(s, after ? after[s] : null)));
  const bad = got.find((g) => g?.error);
  if (bad) return bad;
  const rows = got.flatMap((g) => g?.data?.rows || []);
  const next = {};
  ask.forEach((s, i) => { if (got[i]?.data?.next) next[s] = got[i].data.next; });
  return { data: { rows: sort ? rows.slice().sort(sort) : rows, next: Object.keys(next).length ? next : null }, error: null };
}

const newest = (a, b, k) => String(b?.[k] || '').localeCompare(String(a?.[k] || ''));
/** Orders as stock_orders_page sorts them: waiting for approval, then the newest; one never sent is on top. */
export const byOrderedAt = (a, b) => {
  const g = (r) => (r?.approval?.status === 'waiting' ? 0 : 1);
  const d = (r) => (r?.ordered_at ? 1 : 0);
  return g(a) - g(b) || d(a) - d(b) || newest(a, b, 'ordered_at') || String(a?.id).localeCompare(String(b?.id));
};
/** Inbox files, newest first. */
export const byCreatedAt = (a, b) => newest(a, b, 'created_at') || String(a?.id).localeCompare(String(b?.id));

/** The line of who and what an order holds: '12 lines'. */
export const linesWords = (n) => (Number.isFinite(Number(n)) && n !== null && n !== undefined ? `${Number(n)} line${Number(n) === 1 ? '' : 's'}` : '');

export const noRulesWords = (supplier) => `No delivery days set for ${supplier || 'this supplier'}.`;
export const sendBackToast = (name) => `Sent back to ${name || 'the person who raised it'} to change.`;
export const manyOrdersWords = (orders, suppliers) => `${orders} order${orders === 1 ? '' : 's'} to ${suppliers} supplier${suppliers === 1 ? '' : 's'}`;

/** Plain words for the toast after submitOrder answered, per order. */
export function submitToast({ approvals = 0, sent = 0, internal = 0, failed = 0 } = {}) {
  const parts = [];
  if (sent) parts.push(`${sent} order${sent === 1 ? '' : 's'} sent`);
  if (internal) parts.push(`${internal} sent to the central kitchen`);
  if (approvals) parts.push(`${approvals} sent for approval`);
  if (failed) parts.push(`${failed} could not be sent`);
  return parts.length ? `${parts.join(', ')}.` : 'Nothing was sent.';
}

// supabase/functions/_shared/qboPlan.js
//
// QuickBooks Online, slice 1 (5.12.131) and D1 (5.12.137): the pure rules behind Connect and Setup. No network,
// no database: qbo-connect, qbo-config and the Back Office screen all use these, and
// src/lib/accounting/qboPlan.test.js drives them under node --test.
//
// What Intuit's own pages say (read 28 Nov 2026):
//   - Authorize https://appcenter.intuit.com/connect/oauth2 with client_id, scope (space
//     separated), redirect_uri (exact match), response_type=code, state. The redirect back
//     carries code, state and realmId (the company id used in every API URL).
//     https://developer.intuit.com/app/developer/qbo/docs/develop/authentication-and-authorization/oauth-2.0
//   - Production base https://quickbooks.api.intuit.com, sandbox base
//     https://sandbox-quickbooks.api.intuit.com (CompanyInfo and Preferences reference pages).
//   - Query: GET /v3/company/<realmId>/query?query=<select>, at most 1,000 rows a reply,
//     100 when MAXRESULTS is not given; no OR. (data-queries page)
//   - Account create needs Name plus AccountType or AccountSubType; Name unique, at most 100
//     characters, no double quote or colon. (account reference, via research_sales.md)
//   - AccountType and AccountSubType strings from Intuit's SDK enum pages:
//     "Other Current Asset"/OtherCurrentAssets, "Other Current Liability"/OtherCurrentLiabilities,
//     "Expense"/BankCharges, "Income"/DiscountsRefundsGiven.
//     https://static.developer.intuit.com/sdkdocs/qbv3doc/ipp-v3-java-devkit-javadoc/com/intuit/ipp/data/AccountSubTypeEnum.html
//   - Department is the API name of a Location; Preferences.AccountingInfoPrefs.TrackDepartments
//     says Track locations is on, DepartmentTerminology holds the word the company uses.

export const QBO_SCOPES = 'com.intuit.quickbooks.accounting';
export const QBO_AUTHORIZE = 'https://appcenter.intuit.com/connect/oauth2';
export const QBO_TOKEN_URL = 'https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer';
export const QBO_REVOKE_URL = 'https://developer.api.intuit.com/v2/oauth2/tokens/revoke';
export const QBO_MINOR_VERSION = '75';

export const ENVIRONMENTS = ['production', 'sandbox'];
export function apiBase(environment) {
  return environment === 'sandbox' ? 'https://sandbox-quickbooks.api.intuit.com' : 'https://quickbooks.api.intuit.com';
}
export function appBase(environment) {
  // Where a person opens a live company in a browser. A sandbox company opens from the
  // Intuit developer dashboard, so there is no link for it.
  return environment === 'sandbox' ? null : 'https://qbo.intuit.com';
}

/** The authorize URL. Built by hand with %20 (the Xero lesson: some servers refuse '+'). */
export function authorizeUrl(clientId, redirectUri, state, scope = QBO_SCOPES) {
  const params = [['client_id', clientId], ['response_type', 'code'], ['scope', scope], ['redirect_uri', redirectUri], ['state', state]];
  return `${QBO_AUTHORIZE}?${params.map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&')}`;
}

/** Which environments have keys. env: a getter (name) => string. */
export function keysFor(env) {
  const prod = { clientId: env('QBO_CLIENT_ID') || '', clientSecret: env('QBO_CLIENT_SECRET') || '' };
  const sandbox = { clientId: env('QBO_SANDBOX_CLIENT_ID') || '', clientSecret: env('QBO_SANDBOX_CLIENT_SECRET') || '' };
  return {
    production: prod.clientId && prod.clientSecret ? prod : null,
    sandbox: sandbox.clientId && sandbox.clientSecret ? sandbox : null,
  };
}

/** May this person start a connect in this environment? 5.12.133: any account with the site may connect a test company (sandbox), Peter 28 Nov. */
export function mayConnect(environment, keys, _isSuper, tokenKeySet) {
  if (!tokenKeySet) return { ok: false, why: 'ServOS cannot store QuickBooks sign ins yet (QBO_TOKEN_KEY is not set).' };
  if (!ENVIRONMENTS.includes(environment)) return { ok: false, why: 'Unknown QuickBooks environment.' };
  if (!keys[environment]) return { ok: false, why: environment === 'sandbox' ? 'No QuickBooks test keys are set up yet.' : 'QuickBooks is not switched on for live companies yet.' };
  return { ok: true };
}

/** The return address after QuickBooks: only a ServOS page (or local development) is allowed. */
export function safeReturnUrl(raw, fallback) {
  try {
    const u = new URL(String(raw || ''));
    const host = u.hostname.toLowerCase();
    // 5.12.154: our own app only. Any *.vercel.app was allowed, and since the sign in code now comes back
    // to the page, a page someone else hosts there could have finished a sign in as its own user.
    const ok = (u.protocol === 'https:' && (host === 'serv-os.app' || host.endsWith('.serv-os.app')))
      || ((u.protocol === 'http:' || u.protocol === 'https:') && (host === 'localhost' || host === '127.0.0.1'));
    return ok ? u.toString() : fallback;
  } catch { return fallback; }
}

export function withParam(u, k, v) {
  return u + (u.includes('?') ? '&' : '?') + `${k}=${encodeURIComponent(v)}`;
}

/** Token times from Intuit's token reply, as ISO strings. now in ms. */
export function tokenTimes(t, now = Date.now()) {
  const secs = (v, d) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    access_expires_at: new Date(now + secs(t?.expires_in, 3600) * 1000).toISOString(),
    refresh_expires_at: t?.x_refresh_token_expires_in ? new Date(now + secs(t.x_refresh_token_expires_in, 0) * 1000).toISOString() : null,
    refresh_hard_expires_at: t?.x_refresh_token_hard_expires_in ? new Date(now + secs(t.x_refresh_token_hard_expires_in, 0) * 1000).toISOString() : null,
  };
}

/** The access token is used while it has more than 5 minutes left. */
export function accessFresh(expiresAt, now = Date.now()) {
  const t = new Date(expiresAt || 0).getTime();
  return Number.isFinite(t) && t > now + 5 * 60 * 1000;
}

/** Intuit's Fault in plain words. body: the parsed reply. Returns null when there is no Fault. */
export function faultWords(body) {
  const f = body?.Fault || body?.fault || body?.QueryResponse?.Fault;
  if (!f) return null;
  const errs = Array.isArray(f.Error) ? f.Error : Array.isArray(f.error) ? f.error : [];
  const first = errs[0] || {};
  const code = String(first.code ?? first.Code ?? '');
  const msg = String(first.Message ?? first.message ?? '').trim();
  const detail = String(first.Detail ?? first.detail ?? '').trim();
  const plain = {
    '6240': 'QuickBooks already has something with that name (it may be inactive). Make it active in QuickBooks, or rename it there.',
    '6190': 'This QuickBooks company\'s subscription has ended, so QuickBooks refuses changes.',
    '6200': 'That date is in a closed period in QuickBooks.',
    '6210': 'That date is in a closed period in QuickBooks.',
    '2500': 'QuickBooks could not find something ServOS refers to (it may have been deleted or made inactive). Check Setup.',
    '610': 'Something ServOS refers to is inactive in QuickBooks. Make it active, or choose another in Setup.',
    '5010': 'Someone changed this in QuickBooks a moment ago. Press again.',
    '6430': 'That QuickBooks account is the wrong type for this.',
  }[code];
  return { code, type: f.type || null, message: plain || [msg, detail].filter(Boolean).join(': ') || 'QuickBooks refused the request.', raw: [msg, detail].filter(Boolean).join(': ') };
}

// ── The money accounts a site needs (D1, 5.12.137: the US daily sales model) ───────────────
// One balanced Daily Sales journal entry per site per day (report "US QuickBooks daily sales
// model", proven on a test company 29 Nov 2026): sales by category, service charges, discounts
// and comps as minus sales, sales tax / tips / gift cards / deposits owed, every kind of payment
// to its own clearing account, cash over and short. Then each Adyen payout is a deposit from
// card clearing into the bank, with its fees.
// type: AccountType strings; sub: AccountSubType (Intuit's enum). allow: account types the row
// may use. make: false = ServOS never makes it (a real bank account is chosen, not made).
export const ACCOUNT_ROLES = [
  { key: 'otherSales', label: 'Sales (everything else)', name: 'ServOS Sales', type: 'Income', sub: 'SalesOfProductIncome',
    allow: ['Income'], why: 'Sales in a category with no account of its own (see Sales categories).' },
  { key: 'serviceCharge', label: 'Service charges', name: 'ServOS Service Charges', type: 'Income', sub: 'ServiceFeeIncome',
    allow: ['Income', 'Other Income'], why: 'Service charges added to checks. Not tips.' },
  { key: 'discounts', label: 'Discounts', name: 'ServOS Discounts Given', type: 'Income', sub: 'DiscountsRefundsGiven',
    allow: ['Income', 'Other Income'], why: 'Customer, staff, loyalty and promo discounts, as a minus against sales.' },
  { key: 'comps', label: 'Comps', name: 'ServOS Comps', type: 'Income', sub: 'DiscountsRefundsGiven',
    allow: ['Income', 'Other Income', 'Expense', 'Cost of Goods Sold'], why: 'Food and drink given away (comp and waste discounts).' },
  { key: 'salesTax', label: 'Sales tax owed', name: 'ServOS Sales Tax Payable', type: 'Other Current Liability', sub: 'OtherCurrentLiabilities',
    allow: ['Other Current Liability'], why: 'The sales tax the POS charged, owed to the state. Filed from the ServOS tax report.' },
  { key: 'tipsPayable', label: 'Tips owed to staff', name: 'ServOS Tips Payable', type: 'Other Current Liability', sub: 'OtherCurrentLiabilities',
    allow: ['Other Current Liability'], why: 'Card tips owed to staff, never sales. Payroll pays them out.' },
  { key: 'giftCards', label: 'Gift cards', name: 'ServOS Gift Cards', type: 'Other Current Liability', sub: 'OtherCurrentLiabilities',
    allow: ['Other Current Liability'], why: 'Gift cards sold (owed to the holder) and used.' },
  { key: 'deposits', label: 'Customer deposits', name: 'ServOS Customer Deposits', type: 'Other Current Liability', sub: 'OtherCurrentLiabilities',
    allow: ['Other Current Liability'], why: 'Booking and catering deposits taken before the meal.' },
  { key: 'overShort', label: 'Cash over and short', name: 'ServOS Cash Over and Short', type: 'Expense', sub: 'OtherMiscellaneousServiceCost',
    allow: ['Expense', 'Other Expense', 'Income', 'Other Income'], why: 'The difference between the cash counted and the cash the POS expected.' },
  { key: 'cardFees', label: 'Card fees', name: 'ServOS Card Fees', type: 'Expense', sub: 'BankCharges',
    allow: ['Expense', 'Other Expense', 'Cost of Goods Sold'], why: 'Adyen\'s fees, taken from each payout. Sales stay at the full amount.' },
  { key: 'payoutBank', label: 'Bank Adyen pays into', name: null, make: false, gap: 'Choose the bank account Adyen pays into.',
    allow: ['Bank'], why: 'Your real bank account. Each Adyen payout lands here, equal to the bank line.' },
  // 5.12.355: a food hall OFFICE SITE only (its takings are the rent from its kitchens). optional:
  // never a setup gap and never made; a site with rent and no account gets a "map Rent income" note.
  { key: 'rentIncome', label: 'Rent income (food hall office site)', name: null, make: false, optional: true,
    allow: ['Income', 'Other Income'], why: 'Food hall office site only: the rent from the kitchens, each kitchen\'s net sales times its rent %. Leave empty at any other site.' },
  { key: 'rentDue', label: 'Rent due from kitchens (food hall office site)', name: null, make: false, optional: true,
    allow: ['Other Current Asset'], why: 'Food hall office site only: the rent the kitchens owe until it is paid (an Other Current Asset: a QuickBooks journal cannot post to Accounts Receivable without a customer).' },
];

import { MONEY_KINDS } from './accountingDay.js';

const CLEARING = { type: 'Other Current Asset', sub: 'OtherCurrentAssets' };
export const CARD_CLEARING = { key: 'cardClearing', name: 'ServOS Card Clearing', ...CLEARING };
export const CASH_CLEARING = { key: 'cashClearing', name: 'ServOS Cash Clearing', ...CLEARING };

/**
 * The account a kind of payment lands in before anyone chooses. Cards (and older split bills)
 * share card clearing, which each Adyen payout empties; cash has its own; a gift card used is
 * paid from the gift card liability, a deposit used from customer deposits. Any OTHER method
 * (DoorDash, Uber Eats, a house account) gets a clearing account of its own, so each partner's
 * payout can be matched apart.
 */
export function tenderDefault(method, kind) {
  if (kind === 'gift_card') return { role: 'giftCards' };
  if (kind === 'deposit') return { role: 'deposits' };
  if (kind === 'cash') return CASH_CLEARING;
  if (kind === 'card' || kind === 'unallocated') return CARD_CLEARING;
  const label = methodLabel(method).replace(/[:"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Other';
  return { key: `clear:${String(method).slice(0, 60)}`, name: `ServOS ${label} Clearing`, ...CLEARING };
}
export const TENDER_ALLOW = ['Bank', 'Other Current Asset', 'Other Current Liability'];

/**
 * 5.12.140 (Peter, 29 Nov: "there will be more than this for example door dash"): the payment
 * methods that took money on this day and have no account yet. The day is never stopped for
 * them: ServOS finds or makes each one's clearing account when it sends (tenderDefault), and
 * Check figures shows the account it will make.
 */
export function newMethods(summary, mapping) {
  const ten = mapping?.tenders || {};
  const out = new Map();
  for (const side of [summary?.sales, summary?.refunds]) {
    for (const r of side?.byMethod || []) if (MONEY_KINDS.has(r.kind) && r.gross && !ten[r.method] && !out.has(r.method)) out.set(r.method, r.kind);
  }
  return [...out].map(([method, kind]) => ({ method, kind }));
}

/** Check figures: the new methods on stand in accounts ("new:<key>"), named "... (made when sent)". */
export function previewTenders(mapping, missing) {
  const tenders = { ...(mapping?.tenders || {}) };
  const names = {};
  for (const { method, kind } of missing || []) {
    const d = tenderDefault(method, kind);
    if (d.role) { if (mapping?.accounts?.[d.role]) tenders[method] = mapping.accounts[d.role]; continue; }   // no role account: the day says so
    const id = `new:${d.key}`;
    names[id] = `${d.name} (made when sent)`;
    tenders[method] = id;
  }
  return { mapping: { ...(mapping || {}), tenders }, names };
}
export const CATEGORY_ALLOW = ['Income'];

/** Every account ServOS may make for these payment kinds, by key, once each. */
export function makeableAccounts(methodKinds = {}) {
  const out = new Map();
  for (const r of ACCOUNT_ROLES) if (r.make !== false) out.set(r.key, { key: r.key, name: r.name, type: r.type, sub: r.sub });
  out.set('purchases', { key: 'purchases', name: 'ServOS Purchases', type: 'Cost of Goods Sold', sub: 'SuppliesMaterialsCogs' });
  out.set('inventory', { key: 'inventory', name: 'ServOS Stock on Hand', type: 'Other Current Asset', sub: 'Inventory' });
  out.set(CARD_CLEARING.key, { ...CARD_CLEARING });
  out.set(CASH_CLEARING.key, { ...CASH_CLEARING });
  for (const [method, kind] of Object.entries(methodKinds || {})) {
    const d = tenderDefault(method, kind);
    if (d.key && !out.has(d.key)) out.set(d.key, { key: d.key, name: d.name, type: d.type, sub: d.sub });
  }
  return [...out.values()];
}

/** An account's name is safe for QuickBooks: at most 100 characters, no colon or double quote. */
export function validAccountName(n) {
  const s = String(n || '').trim();
  return s.length > 0 && s.length <= 100 && !/[:"]/.test(s);
}

/** A QuickBooks Account reduced to what the screen needs. */
export function slimAccount(a) {
  return {
    id: String(a.Id), name: a.Name, fullName: a.FullyQualifiedName || a.Name, type: a.AccountType, sub: a.AccountSubType || null,
    number: a.AcctNum || null, active: a.Active !== false, currency: a.CurrencyRef?.value || null,
  };
}
export function slimDepartment(d) {
  return { id: String(d.Id), name: d.Name, fullName: d.FullyQualifiedName || d.Name, active: d.Active !== false, parent: d.ParentRef?.value || null };
}

/** Accounts a role may use, active only, sorted by name. */
export function accountsForRole(accounts, allow) {
  return (accounts || []).filter((a) => a.active && allow.includes(a.type)).sort((a, b) => a.fullName.localeCompare(b.fullName));
}

/** Matching a site to a Location by name: exact (case and spaces ignored), else null. */
export function suggestLocation(siteName, departments) {
  const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  const want = norm(siteName);
  if (!want) return null;
  return (departments || []).find((d) => d.active && (norm(d.name) === want || norm(d.fullName) === want)) || null;
}

/** The Location name ServOS would make: the site's name, made safe (100 characters, no colon). */
export function locationNameFor(siteName) {
  return String(siteName || 'ServOS site').replace(/[:"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) || 'ServOS site';
}

const CAT_ID_RE = /^[A-Za-z0-9_.:-]{1,120}$/;

/**
 * Clean a mapping sent by the screen against what QuickBooks holds.
 * mapping: { accounts: { [roleKey]: id }, tenders: { [method]: id }, categories: { [menuCategoryId]: id } }.
 * Unknown ids, inactive accounts and the wrong account type are refused with a reason.
 * categoryNames: { [id]: label } for the words only.
 */
export function cleanMapping(mapping, accounts, categoryNames = {}) {
  const byId = new Map((accounts || []).map((a) => [a.id, a]));
  const errors = [];
  const out = { accounts: {}, tenders: {}, categories: {} };
  const check = (label, id, allow, words) => {
    const a = byId.get(String(id));
    if (!a) { errors.push(`${label}: that account is not in QuickBooks any more.`); return null; }
    if (!a.active) { errors.push(`${label}: ${a.name} is inactive in QuickBooks.`); return null; }
    if (!allow.includes(a.type)) { errors.push(`${label}: ${a.name} is ${an(a.type)} ${a.type} account; ${words}.`); return null; }
    return a.id;
  };
  for (const r of ACCOUNT_ROLES) {
    const id = mapping?.accounts?.[r.key];
    if (!id) continue;
    const ok = check(r.label, id, r.allow, `this needs ${r.allow.join(' or ')}`);
    if (ok) out.accounts[r.key] = ok;
  }
  for (const [method, id] of Object.entries(mapping?.tenders || {})) {
    if (!id) continue;
    const m = String(method).slice(0, 60);
    const ok = check(methodLabel(m), id, TENDER_ALLOW, 'payments need a Bank, Other Current Asset or Other Current Liability account');
    if (ok) out.tenders[m] = ok;
  }
  // D5 (5.12.141): Supplier bills: the Purchases account, a cost account per company stock category,
  // and (for the month end count) the Stock on hand account.
  const COST = ['Cost of Goods Sold', 'Expense', 'Other Expense'];
  const bills = mapping?.bills || {};
  out.bills = { categories: {} };
  if (bills.purchases) { const ok = check('Purchases', bills.purchases, COST, 'this needs a Cost of Goods Sold or Expense account'); if (ok) out.bills.purchases = ok; }
  if (bills.inventory) { const ok = check('Stock on hand', bills.inventory, ['Other Current Asset'], 'this needs an Other Current Asset account'); if (ok) out.bills.inventory = ok; }
  for (const [catId, id] of Object.entries(bills.categories || {}).filter(([, v]) => v).slice(0, 500)) {
    if (!CAT_ID_RE.test(String(catId))) { errors.push('A stock category is not valid.'); continue; }
    const ok = check(categoryNames[`stock:${catId}`] || 'A stock category', id, COST, 'costs need a Cost of Goods Sold or Expense account');
    if (ok) out.bills.categories[String(catId)] = ok;
  }
  const cats = Object.entries(mapping?.categories || {}).filter(([, id]) => id);
  if (cats.length > 2000) errors.push('There are too many category choices.');
  else for (const [catId, id] of cats) {
    if (!CAT_ID_RE.test(String(catId))) { errors.push('A sales category is not valid.'); continue; }
    const ok = check(categoryNames[catId] || 'A sales category', id, CATEGORY_ALLOW, 'sales need an Income account');
    if (ok) out.categories[String(catId)] = ok;
  }
  return { mapping: out, errors };
}

const an = (t) => (/^[AEIOU]/i.test(String(t)) ? 'an' : 'a');

const METHOD_NAMES = { doordash: 'DoorDash', door_dash: 'DoorDash', uber_eats: 'Uber Eats', ubereats: 'Uber Eats', grubhub: 'Grubhub', ezcater: 'ezCater', postmates: 'Postmates', just_eat: 'Just Eat', deliveroo: 'Deliveroo' };
export function methodLabel(m) {
  if (m === 'unallocated') return 'Unallocated (older split bills)';
  if (METHOD_NAMES[m]) return METHOD_NAMES[m];
  const t = String(m || '').replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Fill the empty rows of a mapping from the accounts ServOS made or found (made: { key: id }).
 * A row someone already chose is never changed. Categories are left alone: with no account of
 * their own they post to Sales (everything else).
 */
export function fillFromMade(mapping, made, methodKinds = {}) {
  const bills = { categories: {}, ...(mapping?.bills || {}) };
  if (!bills.purchases && made.purchases) bills.purchases = made.purchases;
  if (!bills.inventory && made.inventory) bills.inventory = made.inventory;
  const out = { accounts: { ...(mapping?.accounts || {}) }, tenders: { ...(mapping?.tenders || {}) }, categories: { ...(mapping?.categories || {}) }, bills };
  for (const r of ACCOUNT_ROLES) if (!out.accounts[r.key] && made[r.key]) out.accounts[r.key] = made[r.key];
  for (const [method, kind] of Object.entries(methodKinds)) {
    if (out.tenders[method]) continue;
    const d = tenderDefault(method, kind);
    const id = d.role ? (out.accounts[d.role] || made[d.role]) : made[d.key];
    if (id) out.tenders[method] = id;
  }
  return out;
}

/** Which accounts ServOS makes for these payment kinds (the roles it may make, card and cash clearing, each other method's clearing). */
export function accountsToMake(methodKinds = {}) {
  return makeableAccounts(methodKinds);
}

// ── Sales by category (D1) ─────────────────────────────────────────────────────────────────
// The day is summed by the Xero code's sales groups (_shared/accountingGroups.js
// makeGroupResolver): a menu category's group comes from mapping.categoryGroups, walking up to
// its parents. QuickBooks keeps { categories: { [menuCategoryId]: accountId } }, turned here
// into groups named after the account ("a123"), so a sub category follows its parent's account
// unless it has its own. Every other group (Menu Manager's accounting group text, Other sales)
// posts to Sales (everything else): no sale is ever left without an account.
const ACCOUNT_GROUP_RE = /^a([0-9]{1,30})$/;
export function resolverMapping(mapping) {
  const categoryGroups = {};
  for (const [cat, id] of Object.entries(mapping?.categories || {})) if (/^[0-9]{1,30}$/.test(String(id))) categoryGroups[cat] = `a${id}`;
  return { categoryGroups };
}
/** The QuickBooks account a sales group posts to. */
export function salesAccountFor(groupKey, mapping) {
  const m = ACCOUNT_GROUP_RE.exec(String(groupKey || ''));
  return m ? m[1] : (mapping?.accounts?.otherSales || null);
}

// ── Can this site post? (D1) ───────────────────────────────────────────────────────────────
/** QuickBooks' close date, or null. Intuit's "no close date" can come back as 1900-01-01. */
export function closeDateOf(prefs) {
  const d = String(prefs?.bookCloseDate || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && d > '1900-12-31' ? d : null;
}

/**
 * May ServOS post a record dated ymd? Test 11 (29 Nov 2026): QuickBooks ACCEPTS a post dated on
 * or before its close date through the API, so ServOS refuses it itself.
 */
export function mayPostDate(ymd, prefs) {
  const close = closeDateOf(prefs);
  if (close && String(ymd) <= close) return { ok: false, why: `QuickBooks books are closed up to ${close}. ServOS does not post ${ymd}. Ask the bookkeeper to reopen that period, or post it by hand.` };
  return { ok: true };
}

/** The site takes money in one currency; the QuickBooks company keeps its books in another. */
export function currencyGap(siteCurrency, homeCurrency) {
  const a = String(siteCurrency || '').toUpperCase(), b = String(homeCurrency || '').toUpperCase();
  if (!a || !b || a === b) return null;
  return `This site takes ${a}, but this QuickBooks company keeps its books in ${b}. ServOS will not post here. Connect a QuickBooks company in ${a}.`;
}

/** The words a TEST company shows when the site's currency is not the company's (posting is allowed there). */
export function sandboxCurrencyNote(ctx = {}) {
  const a = String(ctx.siteCurrency || '').toUpperCase(), b = String(ctx.homeCurrency || '').toUpperCase();
  if (!ctx.sandbox || !a || !b || a === b) return null;
  return `Test company only: this site takes ${a} and the company is in ${b}. The figures go in as they are, as if they were ${b}, so you can try real days. A live company in ${b} would refuse this site.`;
}

export const TRACK_LOCATIONS_STEPS = 'In QuickBooks: gear icon, Account and settings, Advanced, Categories, switch on Track locations, Save, Done.';

/**
 * Is the site ready to post? Returns what is missing, in plain words (empty = ready).
 * link: the site's row; methods: payment methods seen; prefs: companyFacts().prefs;
 * ctx: { siteCurrency, homeCurrency, sharedSites } (sharedSites: other sites on this company).
 * Nothing posts while anything is listed: no line is ever sent without an account.
 */
export function setupGaps(link, methods, prefs = {}, ctx = {}) {
  const gaps = [];
  if (!link?.connection_id) return ['Connect this site to a QuickBooks company.'];
  // 5.12.139 (Peter, 29 Nov: "I only want to run tests on my dev account"): a TEST company takes a
  // site in another currency, figures as they are, so the dev site (Provo, GBP) can try real days.
  // A live company always refuses it.
  const cur = currencyGap(ctx.siteCurrency, ctx.homeCurrency);
  if (cur && !ctx.sandbox) gaps.push(cur);
  if (prefs.trackLocations && !link.qbo_location_id) gaps.push('Choose this site\'s QuickBooks Location.');
  if (!prefs.trackLocations && Number(ctx.sharedSites) > 0) gaps.push(`Another site posts to this QuickBooks company too, so each needs its own Location. ${TRACK_LOCATIONS_STEPS}`);
  const acc = link.mapping?.accounts || {};
  for (const r of ACCOUNT_ROLES) if (!r.optional && !acc[r.key]) gaps.push(r.gap || `Choose the ${r.label.toLowerCase()} account.`);
  const ten = link.mapping?.tenders || {};
  for (const m of methods || []) if (!ten[m]) gaps.push(`Choose where ${methodLabel(m).toLowerCase()} payments go.`);
  return gaps;
}

/** The connection as the browser may see it: never a token. */
export function publicConnection(c, now = Date.now()) {
  if (!c) return null;
  const refreshAt = c.refresh_expires_at ? new Date(c.refresh_expires_at).getTime() : null;
  const daysLeft = refreshAt ? Math.floor((refreshAt - now) / 86400000) : null;
  return {
    id: c.id, realmId: c.realm_id, environment: c.environment, sandbox: c.environment === 'sandbox',
    companyName: c.company_name || null, legalName: c.legal_name || null, country: c.country || null, currency: c.home_currency || null,
    connectedAt: c.created_at, signInGoodUntil: c.refresh_expires_at || null, signInDaysLeft: daysLeft,
    lastError: c.last_error || null, lastErrorAt: c.last_error_at || null,
    openUrl: appBase(c.environment),
  };
}

/**
 * A site may link to a company only when that company belongs to the same ServOS company
 * (org) as the site, or has no org yet. Super admin follows the same rule: a QuickBooks
 * company is never shared across two ServOS customers.
 */
export function sameCompany(connOrgId, siteOrgId) {
  return !connOrgId || !siteOrgId || String(connOrgId) === String(siteOrgId);
}

/**
 * 5.12.133: a QuickBooks company already connected to ANOTHER ServOS customer.
 * A live company is refused (never shared). A test company (sandbox) moves to the customer
 * connecting it now, so one Intuit test company can be tried on any account (Peter 28 Nov).
 * @returns {'same' | 'move' | 'refuse'}
 */
export function companyClaim(environment, connOrgId, siteOrgId) {
  if (sameCompany(connOrgId, siteOrgId)) return 'same';
  return environment === 'sandbox' ? 'move' : 'refuse';
}

// ── 5.12.134: the US model's test day (used by qboSandboxTests.ts) ──────────────────────────────
const round2 = (n) => Math.round(n * 100) / 100;

/** The worked day from the report, as journal lines (sign: + debit, - credit). Balances to 0.00. */
export function dailyLines() {
  const credits = [
    ['food', 3000, 'Food sales'], ['svc', 50, 'Service charge'], ['tax', 245.88, 'Sales tax the POS charged'],
    ['tips', 400, 'Card tips (owed to staff)'], ['gift', 100, 'Gift cards sold'], ['deposits', 200, 'Catering deposit taken'],
  ];
  const debits = [
    ['discounts', 100, 'Discounts'], ['comps', 50, 'Comps'], ['gift', 60, 'Gift cards redeemed'],
    ['dd', 300, 'DoorDash orders'], ['cash', 443.73, 'Cash counted'], ['overshort', 2, 'Cash short'],
  ];
  const card = round2(credits.reduce((s, c) => s + c[1], 0) - debits.reduce((s, d) => s + d[1], 0));
  debits.push(['card', card, 'Card payments (gross, tips included)']);
  return { credits, debits, card };
}

export function jeLine(amount, posting, accountId, description, depId) {
  return {
    Amount: round2(amount), DetailType: 'JournalEntryLineDetail', Description: description,
    JournalEntryLineDetail: { PostingType: posting, AccountRef: { value: accountId }, ...(depId ? { DepartmentRef: { value: depId } } : {}) },
  };
}

/** A bank line file (CSV) a person uploads in QuickBooks Banking to try the Match (test 5). */
export function bankCsv(rows) {
  const us = (d) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`;
  return 'Date,Description,Amount\n' + rows.map((r) => `${us(r.date)},${r.desc.replace(/,/g, ' ')},${r.amount.toFixed(2)}`).join('\n') + '\n';
}

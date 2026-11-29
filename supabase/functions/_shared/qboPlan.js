// supabase/functions/_shared/qboPlan.js
//
// QuickBooks Online, slice 1 (5.12.131): the pure rules behind Connect and Setup. No network,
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
    const ok = (u.protocol === 'https:' && (host === 'serv-os.app' || host.endsWith('.serv-os.app') || host.endsWith('.vercel.app')))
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

// ── The money accounts a site needs (slice 1 sets them up; slice 2 posts to them) ─────────
// type: AccountType strings; sub: AccountSubType. allow: account types the role may use.
export const ACCOUNT_ROLES = [
  { key: 'takingsClearing', label: 'Takings clearing', name: 'ServOS Takings Clearing', type: 'Other Current Asset', sub: 'OtherCurrentAssets',
    allow: ['Other Current Asset', 'Bank'], why: 'Each day\'s sales go in and the money out; it ends every day at 0.00.' },
  { key: 'tipsPayable', label: 'Tips payable', name: 'ServOS Tips Payable', type: 'Other Current Liability', sub: 'OtherCurrentLiabilities',
    allow: ['Other Current Liability'], why: 'Card tips owed to staff, never sales.' },
  { key: 'giftCards', label: 'Gift cards', name: 'ServOS Gift Cards', type: 'Other Current Liability', sub: 'OtherCurrentLiabilities',
    allow: ['Other Current Liability'], why: 'Gift cards sold (owed to the holder) and used.' },
  { key: 'deposits', label: 'Customer deposits', name: 'ServOS Customer Deposits', type: 'Other Current Liability', sub: 'OtherCurrentLiabilities',
    allow: ['Other Current Liability'], why: 'Booking deposits taken before the meal.' },
  { key: 'cardFees', label: 'Card fees', name: 'ServOS Card Fees', type: 'Expense', sub: 'BankCharges',
    allow: ['Expense', 'Other Expense', 'Cost of Goods Sold'], why: 'The card processor\'s fees, taken from each payout.' },
  { key: 'discounts', label: 'Discounts given', name: 'ServOS Discounts Given', type: 'Income', sub: 'DiscountsRefundsGiven',
    allow: ['Income', 'Other Income'], why: 'Shows each discount and comp on the profit and loss.' },
];

// The clearing account each kind of payment lands in, before anyone chooses.
export const TENDER_DEFAULTS = {
  card: { key: 'cardClearing', name: 'ServOS Card Clearing', type: 'Other Current Asset', sub: 'OtherCurrentAssets' },
  other: { key: 'cardClearing', name: 'ServOS Card Clearing', type: 'Other Current Asset', sub: 'OtherCurrentAssets' },
  cash: { key: 'cashClearing', name: 'ServOS Cash Clearing', type: 'Other Current Asset', sub: 'OtherCurrentAssets' },
  unallocated: { key: 'cardClearing', name: 'ServOS Card Clearing', type: 'Other Current Asset', sub: 'OtherCurrentAssets' },
  gift_card: { role: 'giftCards' },
  deposit: { role: 'deposits' },
};
export const TENDER_ALLOW = ['Bank', 'Other Current Asset', 'Other Current Liability'];

/** Every account ServOS may make, by key, once each. */
export function makeableAccounts() {
  const out = new Map();
  for (const r of ACCOUNT_ROLES) out.set(r.key, { key: r.key, name: r.name, type: r.type, sub: r.sub });
  for (const d of Object.values(TENDER_DEFAULTS)) if (d.key) out.set(d.key, { key: d.key, name: d.name, type: d.type, sub: d.sub });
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

/**
 * Clean a mapping sent by the screen against what QuickBooks holds.
 * mapping: { accounts: { [roleKey]: id }, tenders: { [method]: id } }.
 * Unknown ids, inactive accounts and the wrong account type are refused with a reason.
 */
export function cleanMapping(mapping, accounts, methodKinds = {}) {
  const byId = new Map((accounts || []).map((a) => [a.id, a]));
  const errors = [];
  const out = { accounts: {}, tenders: {} };
  for (const r of ACCOUNT_ROLES) {
    const id = mapping?.accounts?.[r.key];
    if (!id) continue;
    const a = byId.get(String(id));
    if (!a) { errors.push(`${r.label}: that account is not in QuickBooks any more.`); continue; }
    if (!a.active) { errors.push(`${r.label}: ${a.name} is inactive in QuickBooks.`); continue; }
    if (!r.allow.includes(a.type)) { errors.push(`${r.label}: ${a.name} is ${an(a.type)} ${a.type} account; this needs ${r.allow.join(' or ')}.`); continue; }
    out.accounts[r.key] = a.id;
  }
  for (const [method, id] of Object.entries(mapping?.tenders || {})) {
    if (!id) continue;
    const m = String(method).slice(0, 60);
    const a = byId.get(String(id));
    if (!a) { errors.push(`${methodLabel(m)}: that account is not in QuickBooks any more.`); continue; }
    if (!a.active) { errors.push(`${methodLabel(m)}: ${a.name} is inactive in QuickBooks.`); continue; }
    if (!TENDER_ALLOW.includes(a.type)) { errors.push(`${methodLabel(m)}: ${a.name} is ${an(a.type)} ${a.type} account; payments need a Bank, Other Current Asset or Other Current Liability account.`); continue; }
    out.tenders[m] = a.id;
  }
  void methodKinds;
  return { mapping: out, errors };
}

const an = (t) => (/^[AEIOU]/i.test(String(t)) ? 'an' : 'a');

export function methodLabel(m) {
  if (m === 'unallocated') return 'Unallocated (older split bills)';
  const t = String(m || '').replace(/_/g, ' ');
  return t.charAt(0).toUpperCase() + t.slice(1);
}

/**
 * Fill the empty rows of a mapping from the accounts ServOS made or found (made: { key: id }).
 * A row someone already chose is never changed.
 */
export function fillFromMade(mapping, made, methodKinds = {}) {
  const out = { accounts: { ...(mapping?.accounts || {}) }, tenders: { ...(mapping?.tenders || {}) } };
  for (const r of ACCOUNT_ROLES) if (!out.accounts[r.key] && made[r.key]) out.accounts[r.key] = made[r.key];
  for (const [method, kind] of Object.entries(methodKinds)) {
    if (out.tenders[method]) continue;
    const d = TENDER_DEFAULTS[kind] || TENDER_DEFAULTS.other;
    const id = d.role ? (out.accounts[d.role] || made[d.role]) : made[d.key];
    if (id) out.tenders[method] = id;
  }
  return out;
}

/** Which makeable accounts are needed for these payment kinds (always the roles, plus their clearing accounts). */
export function accountsToMake(methodKinds = {}) {
  const keys = new Set(ACCOUNT_ROLES.map((r) => r.key));
  for (const kind of Object.values(methodKinds)) {
    const d = TENDER_DEFAULTS[kind] || TENDER_DEFAULTS.other;
    if (d.key) keys.add(d.key);
  }
  keys.add('cardClearing'); keys.add('cashClearing');
  return makeableAccounts().filter((a) => keys.has(a.key));
}

/**
 * Is the site set up? Returns a list of what is missing, in plain words (empty = ready for
 * sales posting, slice 2). link: the site's row; prefs: { trackLocations }.
 */
export function setupGaps(link, methods, prefs = {}) {
  const gaps = [];
  if (!link?.connection_id) return ['Connect this site to a QuickBooks company.'];
  if (prefs.trackLocations && !link.qbo_location_id) gaps.push('Choose this site\'s QuickBooks Location.');
  const acc = link.mapping?.accounts || {};
  for (const r of ACCOUNT_ROLES) if (!acc[r.key]) gaps.push(`Choose the ${r.label.toLowerCase()} account.`);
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

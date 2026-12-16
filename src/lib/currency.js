// src/lib/currency.js
//
// v5.5.326: multi-currency support. A single source of truth for money
// formatting + lowercase ISO currency codes, resolved from the active location's
// currency setting.
//
// KEY PROPERTY: money(n) returns exactly `£${n.toFixed(2)}` for GBP — the same
// string the codebase used inline before this change. So the codebase-wide
// sweep that replaced `£${x.toFixed(2)}` with `money(x)` is a NO-OP for GBP
// venues; it only changes the symbol/code for USD/EUR locations. That's what
// makes a 600+ site sweep safe to ship next to a GBP launch customer.

export const CURRENCIES = {
  GBP: { code: 'GBP', iso: 'gbp', symbol: '£', locale: 'en-GB', label: 'British Pound (£)' },
  USD: { code: 'USD', iso: 'usd', symbol: '$', locale: 'en-US', label: 'US Dollar ($)' },
  EUR: { code: 'EUR', iso: 'eur', symbol: '€', locale: 'en-IE', label: 'Euro (€)' },
};

const DEFAULT_CURRENCY = 'GBP';
const STORAGE_KEY = 'rpos-active-currency';

// 5.12.311: THIS TAB'S OWN SITE, while a screen that belongs to one site is open (Workforce). The saved
// currency below is shared by every tab of the browser, so opening a US site in one tab made a UK tab
// publish its rota with US words, dates and phone numbers. Held in memory, so no other tab sees it; null
// (every other screen) reads the saved one, as always.
let tabCurrency = null;
export function setTabCurrency(code) {
  const c = String(code || '').toUpperCase();
  tabCurrency = CURRENCIES[c] ? c : null;
}

// Resolve the active currency CODE synchronously (render-safe), mirroring the
// getActiveLocationSync() pattern. The location/config loader calls
// setActiveCurrency() when a location resolves; until then we fall back to GBP.
export function getActiveCurrencyCode() {
  if (tabCurrency) return tabCurrency;
  try {
    const c = (localStorage.getItem(STORAGE_KEY) || '').toUpperCase();
    if (c && CURRENCIES[c]) return c;
  } catch { /* no localStorage (SSR / sandbox) */ }
  return DEFAULT_CURRENCY;
}

// Persist the active currency so money() resolves it synchronously everywhere.
// Accepts a currency code ('GBP'|'USD'|'EUR'); unknown values are ignored.
export function setActiveCurrency(code) {
  try {
    const c = String(code || '').toUpperCase();
    if (CURRENCIES[c]) localStorage.setItem(STORAGE_KEY, c);
  } catch { /* ignore */ }
}

export function currencyConfig(code) {
  const c = String(code || getActiveCurrencyCode()).toUpperCase();
  return CURRENCIES[c] || CURRENCIES[DEFAULT_CURRENCY];
}

// The currency symbol for the active (or given) currency: '£' | '$' | '€'.
export function currencySymbol(code) {
  return currencyConfig(code).symbol;
}

// Lowercase ISO code for the venue's currency ('gbp' | 'usd' | 'eur'), the form the payment
// functions take.
export function venueCurrency(code) {
  return currencyConfig(code).iso;
}

// Format a MAJOR-unit amount as a money string: "£12.34" / "$12.34" / "€12.34".
// Intentionally matches the old `£${n.toFixed(2)}` output (symbol + 2dp, no
// thousands separators) so the sweep is byte-for-byte for GBP.
export function money(amount, code) {
  const n = Number(amount);
  return `${currencySymbol(code)}${(Number.isFinite(n) ? n : 0).toFixed(2)}`;
}

// v5.11.65: a negative amount reads "-£19.63", the sign before the symbol. money() itself keeps
// "£-19.63": the till, receipts and payments print it that way and are outside the stock work;
// the Back Office stock screens and the report kit (Back Office only) use this one.
export function signedMoney(amount, code) {
  const n = Number(amount);
  const v = Number.isFinite(n) ? n : 0;
  return v < 0 ? `-${money(-v, code)}` : money(v, code);
}

// Format a MINOR-unit amount (pence/cents) as money: moneyMinor(1234) -> "£12.34".
export function moneyMinor(minor, code) {
  const n = Number(minor);
  return money((Number.isFinite(n) ? n : 0) / 100, code);
}

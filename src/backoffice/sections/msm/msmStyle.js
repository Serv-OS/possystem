// src/backoffice/sections/msm/msmStyle.js
//
// MULTI SITE MENU (v5.11.75): the shared styles and the money format for the screens (kept out of
// msmUi.jsx so that file holds components only).

import { currencySymbol } from '../../../lib/currency.js';

export const ui = {
  page: { padding: '22px 26px 40px', maxWidth: 'none', color: 'var(--t1)' },
  card: { background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 14, padding: 18, boxShadow: 'var(--sh)' },
  // 5.12.263: every page that uses these is now in the new look, so the base sizes are the new look's
  // (15px floor, no capitals labels, 44px boxes). Before, the small sizes leaked into help lines.
  h2: { fontSize: 17, fontWeight: 700, color: 'var(--t1)', margin: '0 0 4px' },
  sub: { fontSize: 15, color: 'var(--t3)', lineHeight: 1.5 },
  label: { fontSize: 15, fontWeight: 600, color: 'var(--t2)', marginBottom: 6, display: 'block' },
  input: { width: '100%', padding: '8px 12px', minHeight: 44, borderRadius: 10, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 16, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' },
  row: { display: 'flex', alignItems: 'center', gap: 8 },
  err: { fontSize: 15, color: 'var(--red)', lineHeight: 1.5 },
};

// v5.12.213: the Multi site menu shows the SITES' currency, not the last venue this browser opened
// (a US company showed £ when the browser's active venue was a UK one). MultiSiteMenu sets it from
// the sites' currency when they all share one; otherwise it falls back to the active venue's.
let msmCurrency = null;
export function setMsmCurrency(code) { msmCurrency = code ? String(code).toUpperCase() : null; }
export function msmCurrencyOf(sites) {
  const cs = [...new Set((sites || []).map((s) => String(s?.currency || '').toUpperCase()).filter(Boolean))];
  return cs.length === 1 ? cs[0] : null;
}

export const money = (v) => (v == null || !Number.isFinite(Number(v)) ? '' : `${currencySymbol(msmCurrency || undefined)}${Number(v).toFixed(2)}`);

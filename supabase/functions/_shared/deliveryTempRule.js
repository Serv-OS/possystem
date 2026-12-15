// supabase/functions/_shared/deliveryTempRule.js
//
// THE ONE GOODS IN TEMPERATURE RULE (14 Dec 2026). Every screen that receives a supplier delivery reads
// and checks its temperature with this file:
//   - Back Office, Purchasing > Deliveries and Orders (ReceivePanel.jsx, through src/lib/stock/receiveRules.js);
//   - the Manager app phone, Kitchen > Incoming (src/surfaces/manager/ManagerKitchen.jsx);
//   - the server behind the phone (manager-approve, po.receive), so a phone cannot book a warm delivery.
// Before this the phone and its server checked a Celsius figure against 8 C at every venue: a US kitchen
// typing 38 F was told to turn a cold delivery away, and 46 F typed as 7.8 C was booked.
//
// The rule follows the venue's currency (regionPack.regionOf: USD is the US):
//   - a US venue reads and types F, and turns a chilled delivery away above 45 F (the Food Code delivery
//     rule, src/lib/ops/temp.js US_TYPE_DEFAULTS.delivery: '41°F, reject above 45°F');
//   - every other venue types C and turns it away over 8 C, exactly as before.
// deliveries.temperature_c keeps C at every venue (the Ops tablet, the phone and the food safety pages read
// it), so a reading typed in F is stored as C (readingToC) and shown again in the venue's unit (readingIn).
//
// PURE: imports only regionPack.js, so the browser, the edge functions and node --test run one copy
// (src/lib/stock/deliveryTempRule.js re exports it; deliveryTempRule.test.js tests every case).

import { regionOf } from './regionPack.js';

/** Every venue but a US one turns a chilled delivery away over this many C. */
export const ACCEPT_MAX_C = 8;
/** A US venue turns a chilled delivery away above this many F. */
export const ACCEPT_MAX_F = 45;

const fToC = (f) => ((Number(f) - 32) * 5) / 9;
const cToF = (c) => (Number(c) * 9) / 5 + 32;
const blank = (v) => v === '' || v === undefined || v === null || String(v).trim() === '';
const round = (n, dp) => { const k = 10 ** dp; return Math.round(Number(n) * k) / k; };

/** The rule of one venue: { unit: 'F' | 'C', max, label }. A USD venue is a US venue. */
export function deliveryTempRule(currency) {
  return regionOf(currency || null) === 'US'
    ? Object.freeze({ unit: 'F', max: ACCEPT_MAX_F, label: 'Temperature (F)' })
    : Object.freeze({ unit: 'C', max: ACCEPT_MAX_C, label: 'Temperature (C)' });
}

/**
 * A reading typed in the venue's unit against its rule: { known, tooWarm }. Dry goods need no reading.
 * The reading is checked in the unit it was typed in, so 45 F is never turned away by a rounding.
 */
export function deliveryTempCheck(temp, dry = false, currency = null) {
  if (dry) return { known: true, tooWarm: false };
  const rule = deliveryTempRule(currency);
  const n = blank(temp) ? null : Number(temp);
  const known = n !== null && Number.isFinite(n);
  return { known, tooWarm: known && n > rule.max };
}

/** The words under the box when it is too warm: 'Over 8 C: turn it away.' ('Over 45 F' at a US venue). */
export const tooWarmHint = (currency) => { const r = deliveryTempRule(currency); return `Over ${r.max} ${r.unit}: turn it away.`; };

/** The words when a too warm delivery is not booked: 'Over 45 F: turn the delivery away. Nothing is booked.' */
export const tooWarmWords = (currency) => { const r = deliveryTempRule(currency); return `Over ${r.max} ${r.unit}: turn the delivery away. Nothing is booked.`; };

/** The goods in record's reason for a delivery turned away: 'Over 8 C on arrival' ('Over 45 F on arrival'). */
export const rejectionReason = (currency) => { const r = deliveryTempRule(currency); return `Over ${r.max} ${r.unit} on arrival`; };

/** A reading typed in unit ('F' or 'C') as the C the goods in record keeps (2 places), else null. */
export function readingToC(value, unit = 'C') {
  if (blank(value)) return null;
  const n = Number(value);
  if (!Number.isFinite(n)) return null;
  return round(String(unit).toUpperCase() === 'F' ? fToC(n) : n, 2);
}

/** A kept C reading in the venue's unit, to one place (38.5 at a US venue for 3.61 C), else null. */
export function readingIn(tempC, currency = null) {
  if (blank(tempC)) return null;
  const n = Number(tempC);
  if (!Number.isFinite(n)) return null;
  return round(deliveryTempRule(currency).unit === 'F' ? cToF(n) : n, 1);
}

/**
 * The reading a phone sent the server (manager-approve po.receive), against the venue's rule.
 * body: { temperature, temperature_unit: 'C' | 'F' } from a phone with this file (the figure as typed, and
 * its unit), or { temperature_c } from an older phone (C only). Both are read; the figure as typed wins.
 * Answer { ok: true, tempC, value, tooWarm } (value in the venue's unit; no reading: tempC and value null,
 * not too warm), or { ok: false } when the figure is not a number.
 */
export function deliveryReading(body, currency = null) {
  const rule = deliveryTempRule(currency);
  const sentUnit = String(body?.temperature_unit || '').trim().toUpperCase();
  const typed = (sentUnit === 'C' || sentUnit === 'F') && !blank(body?.temperature);
  const raw = typed ? body.temperature : body?.temperature_c;
  const unit = typed ? sentUnit : 'C';
  if (blank(raw)) return { ok: true, tempC: null, value: null, tooWarm: false };
  const n = Number(raw);
  if (!Number.isFinite(n)) return { ok: false, tempC: null, value: null, tooWarm: false };
  const value = unit === rule.unit ? n : rule.unit === 'F' ? cToF(n) : fToC(n);
  return { ok: true, tempC: readingToC(n, unit), value: round(value, 2), tooWarm: value > rule.max };
}

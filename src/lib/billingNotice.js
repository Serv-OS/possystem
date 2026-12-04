// src/lib/billingNotice.js: the "your ServOS invoice is overdue" warning, pure rules.
//
// Billing lock, part 1: WARNING ONLY (Peter, 4 Dec 2026). Billing is per site. A site is paused
// 14 days after an invoice goes overdue; part 1 only warns, nothing is locked or blocked.
// The CRM sends what each site owes to ServOS (payments-admin, crm_plan_sync), and the database
// function location_billing_notice (20270104a_OPS_billing_warning.sql) answers for one site with
// { overdue_since, days_overdue, pause_in_days, amount, currency } or null.
//
// Shown on staff screens only (POS shell, KDS, Back Office, manager app), NEVER on a customer
// screen (online ordering, kiosk, QR, customer display, menu boards).
// FAIL OPEN: anything missing, odd or failed = no warning. A billing bug must never get in the
// way of service.

export const CACHE_MS = 30 * 60 * 1000;      // one read per site every 30 minutes
export const FOCUS_MIN_MS = 5 * 60 * 1000;   // coming back to the app reads again, at most every 5 minutes
export const FETCH_TIMEOUT_MS = 15000;

/** The database answer, checked. Anything not quite right is null (no warning). */
export function cleanNotice(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const days = Number(raw.days_overdue);
  const pause = Number(raw.pause_in_days);
  if (typeof raw.days_overdue !== 'number' || typeof raw.pause_in_days !== 'number') return null;
  if (!Number.isInteger(days) || days < 1 || days > 3650) return null;
  if (!Number.isInteger(pause) || pause < 0 || pause > 14) return null;
  const amount = Number(raw.amount);
  const cur = String(raw.currency ?? '').trim().toUpperCase();
  return {
    overdue_since: typeof raw.overdue_since === 'string' ? raw.overdue_since.slice(0, 10) : null,
    days_overdue: days,
    pause_in_days: pause,
    amount: Number.isFinite(amount) && amount > 0 ? amount : null,
    currency: /^[A-Z]{3}$/.test(cur) ? cur : null,
  };
}

const dayWord = (n) => `${n} ${n === 1 ? 'day' : 'days'}`;

/**
 * The words, plain and calm. `where` is how to reach Billing; the Back Office turns "Billing"
 * into a link. Returns { lead, pause, where } so a screen can link the last word.
 */
export function noticeWords(notice) {
  const n = cleanNotice(notice);
  if (!n) return null;
  const lead = `Your ServOS invoice is ${dayWord(n.days_overdue)} overdue.`;
  const pause = n.pause_in_days > 0
    ? `ServOS pauses on this site in ${dayWord(n.pause_in_days)}.`
    : 'ServOS is due to pause on this site today.';
  return { lead, pause, where: 'An owner can pay in Back Office, Settings, ', link: 'Billing', end: '.' };
}

/** The whole sentence, for screens that show it as plain text. */
export function noticeText(notice) {
  const w = noticeWords(notice);
  return w ? `${w.lead} ${w.pause} ${w.where}${w.link}${w.end}` : '';
}

/** Is the cached answer for a site still good? */
export function cacheFresh(entry, now, maxAge = CACHE_MS) {
  return !!entry && Number.isFinite(entry.at) && now - entry.at < maxAge;
}

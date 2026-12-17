// _shared/crmPlanSyncRules.js: the CRM sets each venue's ServOS plan (v5.12.181, 1 Dec 2026).
//
// Peter: "once a site goes live and starts raising invoices can it update this?" The ServOS CRM
// (posupject) holds each venue's monthly invoice. Once a day, and whenever that invoice is saved,
// the CRM sends ServOS what it bills: { venue_code, plan, extra_devices, delivery_apps, currency }.
// The Delivery apps add on was the HubRise add on: a CRM that still sends `hubrise` is read the
// same (delivery_apps wins when both are sent), and the stored column stays subscriptions.hubrise.
// payments-admin (action crm_plan_sync, the shared secret CRM_BILLING_SECRET) finds the venue by
// its code and writes the plan with the same catalog and fee sum the admin Plan box uses.
//
// The CRM is the source of truth: a plan picked by hand in the admin is replaced at the next sync
// when the CRM bills something else. Nothing is ever lowered to "no plan": a venue the CRM sends
// nothing for is left exactly as it is.
//
// PURE: node tests load it and the edge function imports it under Deno.

import { crmLink } from './boBillingRules.js';

export const MAX_VENUES = 500;

/** Constant time string compare, so the secret cannot be guessed a character at a time. */
export function sameSecret(a, b) {
  const x = String(a ?? ''), y = String(b ?? '');
  if (!x || !y || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

/**
 * What to do for one venue.
 *   entry    what the CRM bills: { plan, extra_devices, delivery_apps (or the old name hubrise), currency }
 *   venueCur the venue's own SaaS currency ('GBP' | 'USD')
 *   catalog  that currency's catalog (payments-admin SAAS_CATALOGS[cur])
 *   current  the venue's subscriptions row, or null (its hubrise column is the Delivery apps add on)
 * @returns {{ action: 'skip', reason: string } | { action: 'unchanged' } | { action: 'set', plan, extra_devices, delivery_apps }}
 */
export function decideCrmPlan(entry, venueCur, catalog, current) {
  if (!entry || typeof entry !== 'object') return { action: 'skip', reason: 'bad_entry' };
  const sent = String(entry.currency ?? '').trim().toUpperCase();
  if (sent && sent !== venueCur) return { action: 'skip', reason: 'currency' };
  // What the CRM really bills a month (v5.12.183, Peter 1 Dec 2026: Mozz is
  // billed $349, which is no list price). When sent, it IS the monthly fee.
  const f = Number(entry.monthly_fee);
  const monthly_fee = Number.isFinite(f) && f > 0 ? Math.round(f * 100) / 100 : null;
  let plan = String(entry.plan ?? '');
  const def = catalog?.plans?.[plan];
  if (!def || def.legacy) {
    if (monthly_fee == null) return { action: 'skip', reason: 'plan' };
    // No plan named: the list plan nearest the real price (the lower on a tie),
    // so devices and bands still read sensibly; the fee stays the real one.
    plan = Object.entries(catalog?.plans ?? {}).filter(([, p]) => !p.legacy)
      .sort((a, b) => Math.abs(a[1].monthly - monthly_fee) - Math.abs(b[1].monthly - monthly_fee) || a[1].monthly - b[1].monthly)[0]?.[0] || '';
    if (!plan) return { action: 'skip', reason: 'plan' };
  }
  const n = Number(entry.extra_devices);
  const extra_devices = Number.isInteger(n) && n >= 0 && n <= 500 ? n : 0;
  // A catalog with no Delivery apps price never gets it switched on.
  const asked = typeof entry.delivery_apps === 'boolean' ? entry.delivery_apps : entry.hubrise === true;
  const delivery_apps = asked === true && catalog.delivery_apps_monthly != null;
  const sameFee = monthly_fee == null || Number(current?.monthly_fee) === monthly_fee;
  if (current && current.plan === plan && Number(current.extra_devices ?? 0) === extra_devices && !!current.hubrise === delivery_apps && sameFee) {
    return { action: 'unchanged' };
  }
  return { action: 'set', plan, extra_devices, delivery_apps, monthly_fee };
}

// ── Billing warning, part 1 (v5.12.217, 4 Dec 2026) ─────────────────────────────────────────
// The CRM also says what each venue owes: overdue_since (due date of its oldest unpaid overdue
// invoice, or null), overdue_amount, billing_currency, billing_exempt. Plan entries carry them;
// venues with no licence line come in the separate body.billing list, which never touches a plan.
// Written to that site's subscriptions row (billing_* columns, 20270104a_OPS_billing_warning.sql)
// with billing_checked_at, so a site the CRM stops talking about goes stale and shows nothing.
// A site with no subscriptions row has no plan, and is never warned, so nothing is written there.

const BILLING_KEYS = ['overdue_since', 'overdue_amount', 'billing_exempt', 'billing_currency'];

// Billing lock parts 2 and 3 (v5.12.218): the CRM also sends pay_url, the public pay page of the
// site's oldest overdue invoice, shown on the pause screen as Pay now and a QR code. Kept only
// when it is an https link on the CRM's own address (boBillingRules CRM_SITES) and the site is
// overdue. Written to billing_pay_url (20270105a_OPS_billing_pause.sql) only when the CRM sent the
// key, so an older CRM never clears it and a ServOS database without the column is not asked to
// write it (writeBilling also drops it and carries on if the column is missing).

/** A real calendar date 'YYYY-MM-DD', else null. */
export function billingDate(v) {
  const s = String(v ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

/**
 * The subscriptions columns to write for one CRM entry, or null when the entry says nothing
 * about billing (an older CRM). Nothing overdue = every overdue field null; free of charge =
 * never overdue, whatever else was sent.
 */
export function billingPatch(entry, nowIso) {
  if (!entry || typeof entry !== 'object' || !BILLING_KEYS.some((k) => k in entry)) return null;
  const exempt = entry.billing_exempt === true;
  const since = exempt ? null : billingDate(entry.overdue_since);
  const n = Number(entry.overdue_amount);
  const amount = since && Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : null;
  const cur = String(entry.billing_currency ?? entry.currency ?? '').trim().toUpperCase();
  const out = {
    billing_overdue_since: since,
    billing_overdue_amount: amount,
    billing_currency: since && /^[A-Z]{3}$/.test(cur) ? cur : null,
    billing_exempt: exempt,
    billing_checked_at: nowIso,
  };
  if ('pay_url' in entry) out.billing_pay_url = since ? payLink(entry.pay_url) : null;
  return out;
}

/** The pay page link, or null: https, on the CRM's own address, a plain path, at most 300 characters. */
export function payLink(url) {
  const u = crmLink(url);
  if (!u || u.length > 300 || !/^https:\/\/[a-z0-9.-]+\/[A-Za-z0-9/_\-.?=&%]*$/.test(u)) return null;
  return u;
}

/** Every entry with billing fields, plan entries first then body.billing, one per venue code. */
export function billingEntries(venues, billing, normalize) {
  const out = new Map();
  for (const list of [venues, billing]) {
    for (const v of Array.isArray(list) ? list.slice(0, MAX_VENUES) : []) {
      const code = normalize(v?.venue_code);
      if (code && !out.has(code) && billingPatch(v, 'x')) out.set(code, v);
    }
  }
  return out;
}

/** The same days the database function location_billing_notice works out (for tests and the UI). */
export function billingDays(overdueSince, today, pauseAfter = 14) {
  const a = billingDate(overdueSince), b = billingDate(today);
  if (!a || !b) return null;
  const days = Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
  if (days < 1) return null;
  return { days_overdue: days, pause_in_days: Math.max(0, pauseAfter - days) };
}

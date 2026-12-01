// _shared/crmPlanSyncRules.js: the CRM sets each venue's ServOS plan (v5.12.181, 1 Dec 2026).
//
// Peter: "once a site goes live and starts raising invoices can it update this?" The ServOS CRM
// (posupject) holds each venue's monthly invoice. Once a day, and whenever that invoice is saved,
// the CRM sends ServOS what it bills: { venue_code, plan, extra_devices, hubrise, currency }.
// payments-admin (action crm_plan_sync, the shared secret CRM_BILLING_SECRET) finds the venue by
// its code and writes the plan with the same catalog and fee sum the admin Plan box uses.
//
// The CRM is the source of truth: a plan picked by hand in the admin is replaced at the next sync
// when the CRM bills something else. Nothing is ever lowered to "no plan": a venue the CRM sends
// nothing for is left exactly as it is.
//
// PURE: node tests load it and the edge function imports it under Deno.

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
 *   entry    what the CRM bills: { plan, extra_devices, hubrise, currency }
 *   venueCur the venue's own SaaS currency ('GBP' | 'USD')
 *   catalog  that currency's catalog (payments-admin SAAS_CATALOGS[cur])
 *   current  the venue's subscriptions row, or null
 * @returns {{ action: 'skip', reason: string } | { action: 'unchanged' } | { action: 'set', plan, extra_devices, hubrise }}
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
  // HubRise is UK only: a catalog with no HubRise price never gets it switched on.
  const hubrise = entry.hubrise === true && catalog.hubrise_monthly != null;
  const sameFee = monthly_fee == null || Number(current?.monthly_fee) === monthly_fee;
  if (current && current.plan === plan && Number(current.extra_devices ?? 0) === extra_devices && !!current.hubrise === hubrise && sameFee) {
    return { action: 'unchanged' };
  }
  return { action: 'set', plan, extra_devices, hubrise, monthly_fee };
}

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
  const plan = String(entry.plan ?? '');
  const def = catalog?.plans?.[plan];
  if (!def || def.legacy) return { action: 'skip', reason: 'plan' };
  const n = Number(entry.extra_devices);
  const extra_devices = Number.isInteger(n) && n >= 0 && n <= 500 ? n : 0;
  // HubRise is UK only: a catalog with no HubRise price never gets it switched on.
  const hubrise = entry.hubrise === true && catalog.hubrise_monthly != null;
  if (current && current.plan === plan && Number(current.extra_devices ?? 0) === extra_devices && !!current.hubrise === hubrise) {
    return { action: 'unchanged' };
  }
  return { action: 'set', plan, extra_devices, hubrise };
}

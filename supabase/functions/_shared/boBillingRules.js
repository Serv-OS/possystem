// _shared/boBillingRules.js: the rules of Back Office, Settings, Billing (v5.12.180, 1 Dec 2026).
//
// Peter: venues see their ServOS invoices and the card that pays them inside the Back Office,
// found by the venue code (SV-1012), with the code shown to them. The invoices live in the
// ServOS CRM (posupject). The bo-billing edge function checks the signed in user really holds
// the venue, reads the venue's code from OUR locations row (never from the browser: codes are
// short and guessable) and asks the CRM's servos-billing function, server to server, with the
// shared secret CRM_BILLING_SECRET.
//
// PURE: no imports beyond the shared reach and section rules, so node tests load it and the
// edge function imports it under Deno.

import { officeReachesVenue } from './stockOfficeReach.js';
import { allowedKeys } from './boSectionRules.js';

/** Who may see a venue's bills and change its card: owners and managers (and ServOS staff). */
export const BILLING_ROLES = Object.freeze(['owner', 'manager', 'super_admin']);

/** The CRM's own site: the only place an invoice or card link may point. */
export const CRM_SITE = 'https://posupject.vercel.app';
/** 1 Dec 2026: the CRM moved to billing.serv-os.app (customers) and crm.serv-os.app (staff).
 *  The old address still serves the same app, so links on either are trusted. */
export const CRM_SITES = Object.freeze([CRM_SITE, 'https://billing.serv-os.app', 'https://crm.serv-os.app']);

/** "sv-1012 " -> "SV-1012". "" when it is not a venue code at all. */
export function normalizeVenueCode(raw) {
  const c = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
  return /^[A-Z]{1,6}-?[0-9]{1,10}$/.test(c) ? c : '';
}

/**
 * May this login see this venue's billing?
 * facts = { user, profile: { role, org_id, bo_sections }, linked, venueOrgId }
 *   1. it reaches the venue (a link row, the owner of the venue's company, or ServOS staff:
 *      officeReachesVenue, the database's user_accessible_locations());
 *   2. its role is owner, manager or super admin (never staff or an anonymous till);
 *   3. its Back Office sections include Settings (where the page lives), or it opens everything.
 * @returns {{ ok: boolean, reason: null | 'venue' | 'role' | 'section' }}
 */
export function decideBillingAccess(facts = {}) {
  const { user = null, profile = null, linked = false, venueOrgId = null } = facts || {};
  const reach = officeReachesVenue({ user, profile, linked, venueOrgId });
  if (!reach.ok) return { ok: false, reason: 'venue' };
  const role = String(profile?.role || '').toLowerCase();
  if (!BILLING_ROLES.includes(role)) return { ok: false, reason: 'role' };
  const allowed = allowedKeys({ role, sections: profile && 'bo_sections' in profile ? profile.bo_sections : null });
  if (allowed !== null && !allowed.includes('settings')) return { ok: false, reason: 'section' };
  return { ok: true, reason: null };
}

/** A link from the CRM, kept only when it points at the CRM's own site over https. */
export function crmLink(url, site = CRM_SITES) {
  const u = typeof url === 'string' ? url.trim() : '';
  const bases = (Array.isArray(site) ? site : [site]).map((x) => String(x || '').replace(/\/+$/, '')).filter(Boolean);
  return bases.some((base) => u.startsWith(`${base}/`)) ? u : null;
}

const num = (v) => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 100) / 100 : 0);
const str = (v, max = 120) => (v === null || v === undefined ? null : String(v).slice(0, max));
const STATUSES = ['open', 'overdue', 'paid'];

/**
 * The CRM's answer for one venue, cut down to exactly what the page shows. Anything else the
 * CRM sends is dropped; links that do not point at the CRM are dropped.
 */
export function shapeVenueBilling(venue, site = CRM_SITES) {
  if (!venue || typeof venue !== 'object') return null;
  const card = venue.card && typeof venue.card === 'object' ? {
    brand: str(venue.card.brand, 30),
    last4: /^\d{4}$/.test(String(venue.card.last4 || '')) ? String(venue.card.last4) : null,
    expiry: str(venue.card.expiry, 5) || '',
    companyWide: venue.card.company_wide === true,
  } : null;
  const invoices = (Array.isArray(venue.invoices) ? venue.invoices : []).slice(0, 500).map((i) => ({
    id: str(i?.id, 64),
    number: str(i?.number, 40),
    issueDate: str(i?.issue_date, 10),
    dueDate: str(i?.due_date, 10),
    total: num(i?.total),
    balance: num(i?.balance),
    currency: str(i?.currency, 3) || 'GBP',
    status: STATUSES.includes(i?.status) ? i.status : 'open',
    siteWide: i?.site_wide === true,
    payUrl: crmLink(i?.pay_url, site),
  })).filter((i) => i.id);
  return {
    locationName: str(venue.location_name),
    companyName: str(venue.company_name),
    currency: str(venue.currency, 3) || 'GBP',
    free: venue.free === true,
    cardsOn: venue.cards_on === true,
    card,
    invoices,
  };
}

/** The money still owed across the open invoices, per currency. */
export function amountDue(invoices) {
  const out = {};
  for (const i of invoices || []) {
    if (i.status === 'paid' || !(i.balance > 0)) continue;
    out[i.currency] = Math.round(((out[i.currency] || 0) + i.balance) * 100) / 100;
  }
  return out;
}

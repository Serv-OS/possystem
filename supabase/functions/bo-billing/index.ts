// supabase/functions/bo-billing/index.ts
//
// Back Office, Settings, Billing (v5.12.180, 1 Dec 2026). A venue's ServOS invoices and the card
// that pays them, from the ServOS CRM, found by the venue's code (SV-1012).
//
//   POST { location_id, action?: 'load' | 'change_card' }, the Back Office login's token in the
//   Authorization header.
//     load         { ok, venue_code, billing }   billing null when the code is not in the CRM yet
//     change_card  { ok, url }                   a fresh card page on the CRM for this venue
//
// THE FENCE (_shared/boBillingRules.js decideBillingAccess): a real login that reaches the venue
// (link row, owner of the venue's company, ServOS staff), whose role is owner, manager or super
// admin, and whose Back Office sections include Settings. The venue code is read HERE from the
// Ops locations row, never taken from the browser, and only then sent to the CRM with the shared
// secret CRM_BILLING_SECRET (set on both Supabase projects). verify_jwt is off like every function
// here; this one checks the token itself.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { decideBillingAccess, normalizeVenueCode, shapeVenueBilling, crmLink, CRM_SITES } from '../_shared/boBillingRules.js';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const admin = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });
const CRM_URL = Deno.env.get('CRM_BILLING_URL') || 'https://yuevuqvldtmjwwzjrddo.supabase.co/functions/v1/servos-billing';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The profile facts the fence reads. bo_sections arrived 8 Oct 2026; before it, role and org only. */
async function readProfile(userId: string) {
  const first = await admin.from('user_profiles').select('role, org_id, bo_sections').eq('id', userId).maybeSingle();
  if (!first.error) return first.data || null;
  const again = await admin.from('user_profiles').select('role, org_id').eq('id', userId).maybeSingle();
  return again.error ? null : (again.data || null);
}

async function askCrm(body: Record<string, unknown>) {
  const secret = Deno.env.get('CRM_BILLING_SECRET') || '';
  if (!secret) return { status: 503, data: { error: 'Billing is not switched on yet. Please contact ServOS.' } };
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15_000);
  try {
    const res = await fetch(CRM_URL, {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'x-servos-billing-secret': secret },
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  } catch (e) {
    console.error(`bo-billing: CRM not reached: ${(e as Error).message}`);
    return { status: 502, data: { error: 'We could not reach ServOS billing just now. Please try again.' } };
  } finally {
    clearTimeout(t);
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  try {
    const body = await req.json().catch(() => ({}));
    const locationId = typeof body?.location_id === 'string' ? body.location_id.trim() : '';
    const action = body?.action === 'change_card' ? 'change_card' : 'load';
    if (!UUID.test(locationId)) return json({ error: 'Pick a venue first.' }, 400);

    const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
    if (!token) return json({ error: 'Please sign in again.' }, 401);
    const { data: { user } } = await admin.auth.getUser(token);
    if (!user) return json({ error: 'Please sign in again.' }, 401);

    const [{ data: link }, profile, { data: venue, error: venueErr }] = await Promise.all([
      admin.from('user_locations').select('location_id').eq('user_id', user.id).eq('location_id', locationId).maybeSingle(),
      readProfile(user.id),
      admin.from('locations').select('id, org_id, venue_code').eq('id', locationId).maybeSingle(),
    ]);
    if (venueErr) return json({ error: 'Could not read the venue. Please try again.' }, 500);
    if (!venue) return json({ error: 'Venue not found.' }, 404);
    const access = decideBillingAccess({ user, profile, linked: !!link, venueOrgId: venue.org_id || null });
    if (!access.ok) {
      return json({ error: access.reason === 'venue' ? 'This venue is not one of yours.' : 'Only an owner or manager can see billing.', reason: access.reason }, 403);
    }

    const code = normalizeVenueCode(venue.venue_code);
    if (!code) return json({ ok: true, venue_code: null, billing: null });

    if (action === 'change_card') {
      const by = String(user.email || user.user_metadata?.full_name || '').slice(0, 200);
      const r = await askCrm({ action: 'change_card', code, by });
      const url = crmLink(r.data?.url, CRM_SITES);
      if (r.status !== 200 || !url) return json({ error: r.data?.error || 'We could not open the card page. Please try again.' }, r.status === 200 ? 502 : r.status);
      return json({ ok: true, url });
    }

    const r = await askCrm({ action: 'load', codes: [code] });
    if (r.status !== 200) return json({ error: r.data?.error || 'We could not load your billing. Please try again.' }, r.status);
    const found = (Array.isArray(r.data?.venues) ? r.data.venues : []).find((v: any) => normalizeVenueCode(v?.venue_code) === code) || null;
    return json({ ok: true, venue_code: code, billing: shapeVenueBilling(found, CRM_SITES) });
  } catch (e) {
    console.error(`bo-billing: ${(e as Error).message}`);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});

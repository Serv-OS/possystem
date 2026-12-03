// supabase/functions/provision-location/index.ts
//
// Mirrors an Ops DB location into the Platform DB so all platform-backed
// features (loyalty, gift cards, online ordering, QR, Challenge 21, message
// templates, location settings) can resolve the location's company.
//
// Without this, a location created in the Ops DB has no platform.locations row
// (ops_location_id → company_id), so resolveCompanyForLocation() returns null
// and every platform feature errors with "No platform row found".
//
// Idempotent: safe to call repeatedly. Find-or-creates the platform company
// for the location's org, then upserts the platform location.
//
// Body: { ops_location_id: string }
// Returns: { ok, company_id, platform_location_id, created_company, created_location, service }
//
// 22 Oct 2026 (v5.11.94): once the Platform row exists, the
// venue's own Twilio Verify service (the name in its loyalty code texts) is made here, so a new
// venue is ready before its first customer signs in. `service` carries the result in plain words.
// Best effort: a Twilio refusal never fails the provision (the nightly audit and Back Office's Fix
// button pick it up).
//
// Who may call (22 Oct 2026, review): a signed in, NOT anonymous login (an anonymous session is
// what the kiosk, online and QR surfaces hold, and anyone can make one with the public key). The
// text service step, and the `service` answer, need more: a login that may write at this venue
// (isVenueWriter: a user_locations link, a super admin, an owner inside their own organisation)
// or staff of it (callerIsStaffFor: also a Platform company role). Anyone else gets the provision
// as before and `service: null`: no Twilio call, and no service facts handed back.
// Every venue is in scope now, whatever its company's loyalty switch says (otpService.ts).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { ensureVenueService } from '../_shared/otpService.ts';
import { createCallerFacts } from '../_shared/callerFacts.ts';
import { isVenueWriter } from '../_shared/venueWriter.js';
import { mirrorLocationToPlatform } from '../_shared/platformMirror.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const opsAdmin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);
const platformAdmin = createClient(
  Deno.env.get('PLATFORM_SUPABASE_URL') ?? '',
  Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);
const facts = createCallerFacts({
  ops: opsAdmin, platform: platformAdmin, env: (name: string) => Deno.env.get(name),
  otpSecret: Deno.env.get('OTP_HMAC_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', json,
});

/** May this login set up the venue's text service (a Twilio write) and read its facts? */
async function mayEnsureService(caller: any, opsLocationId: string, companyId: string | null): Promise<boolean> {
  if (!caller || caller.is_anonymous) return false;
  if (await isVenueWriter(opsAdmin, caller, opsLocationId)) return true;
  try { return await facts.callerIsStaffFor(caller, opsLocationId, companyId); } catch { return false; }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  // Auth: any authenticated user (owner provisioning their own location, or
  // super_admin). The function only mirrors existing Ops data to the Platform
  // DB — it cannot create arbitrary tenants.
  const authHeader = req.headers.get('Authorization');
  if (!authHeader) return json({ error: 'Unauthorized' }, 401);
  const { data: { user: caller } } = await opsAdmin.auth.getUser(authHeader.replace('Bearer ', ''));
  if (!caller) return json({ error: 'Invalid token' }, 401);
  // Provisioning is done from Back Office (an owner adding a venue) or the admin portal (a super
  // admin), both real logins. An anonymous session never provisions anything.
  if (caller.is_anonymous) return json({ error: 'Sign in to set up a location.' }, 403);

  let body: { ops_location_id?: string };
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const opsLocationId = body.ops_location_id;
  if (!opsLocationId) return json({ error: 'ops_location_id required' }, 400);

  // 1 to 3. Mirror the Ops location into the Platform DB (_shared/platformMirror.ts).
  const mirror = await mirrorLocationToPlatform(opsAdmin, platformAdmin, opsLocationId);
  if (!mirror.ok) return json({ error: mirror.error }, mirror.status);
  const { companyId, platformLocationId, createdCompany, createdLocation } = mirror;

  // 4. The venue's code text service. Best effort, and only for a login that may write at this
  //    venue (see the header): anyone else gets service null, with no Twilio call.
  let service: unknown = null;
  if (await mayEnsureService(caller, opsLocationId, companyId)) {
    try {
      service = await ensureVenueService({ ops: opsAdmin, platform: platformAdmin, opsLocationId, companyId, fix: true });
    } catch (e) {
      console.error('[provision-location] text service', String((e as Error)?.message || e));
    }
  } else {
    console.warn('[provision-location] text service skipped: the caller may not write at this venue', JSON.stringify({ user: caller.id, ops_location_id: opsLocationId }));
  }

  return json({
    ok: true,
    company_id: companyId,
    platform_location_id: platformLocationId,
    created_company: createdCompany,
    created_location: createdLocation,
    service,
  });
});

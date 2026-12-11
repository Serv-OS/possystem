// supabase/functions/signup-provision/index.ts
//
// Website self serve sign up, the ServOS side (stage 2, 3 Dec 2026).
//
// The ServOS CRM takes the order and the payment, then calls this ONCE per sign up to create the
// customer's account. Server to server only: the caller must send x-servos-billing-secret equal to
// CRM_BILLING_SECRET (the same trust as payments-admin crm_plan_sync). No login can call it.
//
// What it makes, in order (the same rows Back Office's Company admin makes by hand):
//   1. the owner login: auth.admin.createUser with NO password (the signup gate does not run for
//      it, see _shared/signupGate.js), and a checked user_profiles row, role owner
//   2. the organisation (created_by = the owner, so they can add sites and edit it later)
//      or, for an existing company, a check that this email is one of its owners
//   3. each site: locations (venue_code comes from its default, SV-xxxx; the UK VAT rates, central
//      stock and multi site triggers fire as for any venue), its subscriptions row (the plan and
//      fee the CRM bills), US sales tax rows when a rate is sent, a user_locations link, and the
//      Platform mirror (_shared/platformMirror.ts) plus the venue's text service, best effort
//   4. a "set your password" email to a new owner (a recovery link, which BOLogin already handles)
//
// Body: see _shared/signupProvisionRules.js validateSignup.
// Answer: { ok, org_id, owner_user_id, sites: [{ key, location_id, venue_code }], password_email_sent }
//
// Safe to call again with the same request_id: signup_provisions remembers what was made, a
// finished sign up answers with the same result, and a half finished one carries on from where
// it stopped (migration 20270102a).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { sameSecret } from '../_shared/crmPlanSyncRules.js';
import { validateSignup, ownerFits, slugify, passwordEmail } from '../_shared/signupProvisionRules.js';
import { findAuthUserByEmail } from '../_shared/authUserLookup.js';
import { mirrorLocationToPlatform } from '../_shared/platformMirror.ts';
import { ensureVenueService } from '../_shared/otpService.ts';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ops = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { autoRefreshToken: false, persistSession: false } });
const platform = createClient(
  Deno.env.get('PLATFORM_SUPABASE_URL') ?? '',
  Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);
const BACK_OFFICE_URL = Deno.env.get('BACK_OFFICE_URL') || 'https://app.serv-os.app/?mode=office';
const RESEND_KEY = Deno.env.get('RESEND_API_KEY') ?? '';
const EMAIL_FROM = Deno.env.get('SIGNUP_EMAIL_FROM') || Deno.env.get('RECEIPT_EMAIL_FROM') || 'hello@posup.co.uk';

const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const expected = Deno.env.get('CRM_BILLING_SECRET') ?? '';
  if (!expected) return json({ error: 'CRM_BILLING_SECRET is not set on ServOS.' }, 503);
  if (!sameSecret(req.headers.get('x-servos-billing-secret'), expected)) return json({ error: 'Unauthorized' }, 401);

  let body: unknown;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const v = validateSignup(body);
  if (!v.ok) return json({ error: v.error }, 400);
  const input = v.input;

  // The sign up's own row: a repeat call picks up what was already made.
  const { data: had, error: readErr } = await ops.from('signup_provisions').select('*').eq('request_id', input.requestId).maybeSingle();
  if (readErr) return json({ error: `Sign up record could not be read: ${readErr.message}` }, 500);
  if (had?.status === 'done') return json(resultOf(had, input));
  let rec: any = had;
  if (!rec) {
    const { data, error } = await ops.from('signup_provisions')
      .insert({ request_id: input.requestId, existing_org: !!input.orgId, org_id: input.orgId })
      .select().single();
    if (error) {
      // Two calls at once: the other one made the row. Read it.
      const { data: again } = await ops.from('signup_provisions').select('*').eq('request_id', input.requestId).maybeSingle();
      if (!again) return json({ error: `Sign up record could not be saved: ${error.message}` }, 500);
      rec = again;
    } else rec = data;
  }
  const save = async (patch: Record<string, unknown>) => {
    Object.assign(rec, patch);
    const { error } = await ops.from('signup_provisions').update({ ...patch, updated_at: new Date().toISOString() }).eq('request_id', input.requestId);
    if (error) throw new Error(`Sign up record could not be updated: ${error.message}`);
  };

  try {
    const existingCompany = !!input.orgId;

    // ── 1. The owner ────────────────────────────────────────────────────────
    let user = await findAuthUserByEmail({
      supabaseUrl: SUPABASE_URL, serviceKey: SERVICE_KEY, email: input.ownerEmail,
      listUsers: (o: any) => ops.auth.admin.listUsers(o).then((r: any) => ({ data: r.data })),
    });
    let profile: any = null;
    if (user) {
      const { data } = await ops.from('user_profiles').select('id, org_id, role').eq('id', user.id).maybeSingle();
      profile = data;
    }
    const fits = ownerFits(profile, existingCompany ? input.orgId : rec.org_id, existingCompany);
    if (!fits.ok) {
      await save({ status: 'failed', error: fits.error });
      return json({ error: fits.error }, fits.status);
    }
    let newOwner = false;
    if (!user) {
      // No password: the owner sets their own from the email below.
      const { data, error } = await ops.auth.admin.createUser({
        email: input.ownerEmail, email_confirm: true,
        user_metadata: { full_name: input.fullName || input.ownerEmail, source: 'website_signup' },
      });
      if (error || !data?.user) throw new Error(`The owner login could not be made: ${error?.message || 'unknown'}`);
      user = data.user;
      newOwner = true;
    }
    if (!rec.owner_user_id) await save({ owner_user_id: user.id });

    // ── 2. The company ──────────────────────────────────────────────────────
    let orgId: string = rec.org_id;
    let orgName = input.orgName;
    if (existingCompany) {
      const { data: org } = await ops.from('organisations').select('id, name').eq('id', input.orgId).maybeSingle();
      if (!org) { await save({ status: 'failed', error: 'company not found' }); return json({ error: 'That ServOS company was not found.' }, 404); }
      orgId = org.id; orgName = org.name;
    } else if (!orgId) {
      const { data: org, error } = await ops.from('organisations')
        .insert({ name: input.orgName, slug: slugify(input.orgName), status: 'active', created_by: user.id })
        .select('id, name').single();
      if (error || !org) throw new Error(`The company could not be made: ${error?.message || 'unknown'}`);
      orgId = org.id;
      await save({ org_id: orgId });
    }

    // The owner's profile, checked (as create-user does): owner of this company.
    if (!existingCompany) {
      const { data: saved, error } = await ops.from('user_profiles').upsert({
        id: user.id, email: input.ownerEmail, org_id: orgId, role: 'owner',
        // 5.12.286: written, never assumed. A new login now starts with Back Office OFF.
        bo_access: true,
        full_name: input.fullName || input.ownerEmail,
      }, { onConflict: 'id' }).select('id, role, org_id');
      if (error || !saved?.length || saved[0].role !== 'owner' || saved[0].org_id !== orgId) {
        throw new Error(`The owner's profile could not be saved: ${error?.message || 'role or company did not land'}`);
      }
    }

    // ── 3. Each site ────────────────────────────────────────────────────────
    const sites: Record<string, any> = { ...(rec.sites || {}) };
    for (const s of input.sites) {
      let made = sites[s.key];
      if (!made?.location_id) {
        const { data: loc, error } = await ops.from('locations')
          .insert({ org_id: orgId, name: s.name, address: s.address, timezone: s.timezone, currency: s.currency, status: 'active', created_by: user.id })
          .select('id, venue_code').single();
        if (error || !loc) throw new Error(`Site "${s.name}" could not be made: ${error?.message || 'unknown'}`);
        made = { location_id: loc.id, venue_code: loc.venue_code, name: s.name };
        sites[s.key] = made;
        await save({ sites });   // saved at once, so a retry never makes this site twice
      }
      const locId = made.location_id;

      // The plan the CRM bills (one row per site).
      const { error: subErr } = await ops.from('subscriptions').upsert({
        org_id: orgId, location_id: locId, plan: s.plan, monthly_fee: s.monthly_fee, extra_devices: 0,
        gmv_this_month: 0, billing_period_start: new Date().toISOString().slice(0, 10),
      }, { onConflict: 'location_id' });
      if (subErr) throw new Error(`The plan for "${s.name}" could not be saved: ${subErr.message}`);

      // US sales tax, when the CRM sent a rate and the site has none yet.
      if (s.taxRows) {
        const { data: haveTax } = await ops.from('tax_rates').select('id').eq('location_id', locId).limit(1);
        if (!haveTax?.length) {
          const { error: taxErr } = await ops.from('tax_rates').insert(s.taxRows.map((r: any) => ({ ...r, location_id: locId })));
          if (taxErr) throw new Error(`Sales tax for "${s.name}" could not be saved: ${taxErr.message}`);
        }
      }

      // The owner's link to the site (an owner reaches every site of the company anyway).
      const { error: linkErr } = await ops.from('user_locations')
        .upsert({ user_id: user.id, location_id: locId, role: 'owner' }, { onConflict: 'user_id,location_id' });
      if (linkErr) throw new Error(`The owner could not be linked to "${s.name}": ${linkErr.message}`);

      // The Platform mirror (loyalty, gift cards, online ordering need it).
      if (!made.platform_location_id) {
        const mirror = await mirrorLocationToPlatform(ops, platform, locId);
        if (!mirror.ok) throw new Error(`"${s.name}" could not be set up for online features: ${mirror.error}`);
        made.platform_location_id = mirror.platformLocationId;
        await save({ sites });
        // The venue's own text service. Best effort, as in provision-location.
        try { await ensureVenueService({ ops, platform, opsLocationId: locId, companyId: mirror.companyId, fix: true }); }
        catch (e) { console.error('[signup-provision] text service', String((e as Error)?.message || e)); }
      }
    }

    // The site Back Office opens on, for a new owner.
    const first = sites[input.sites[0].key];
    if (!existingCompany && first?.location_id) {
      await ops.from('user_profiles').update({ location_id: first.location_id }).eq('id', user.id).is('location_id', null);
    }

    // ── 4. Set your password (a new owner only) ─────────────────────────────
    if (newOwner || (!existingCompany && !rec.password_email_sent)) {
      const sent = await sendPasswordEmail(input.ownerEmail, input.fullName, orgName, input.sites.map((s) => s.name));
      await save({ password_email_sent: sent });
    }

    await save({ status: 'done', error: null });
    return json(resultOf(rec, input));
  } catch (e) {
    const msg = String((e as Error)?.message || e);
    console.error('[signup-provision]', input.requestId, msg);
    try { await save({ status: 'failed', error: msg }); } catch { /* the answer below still says it */ }
    // 500 so the CRM tries again later: the next call carries on from here.
    return json({ error: msg, retry: true }, 500);
  }
});

function resultOf(rec: any, input: any) {
  return {
    ok: true,
    org_id: rec.org_id,
    owner_user_id: rec.owner_user_id,
    existing_company: !!rec.existing_org,
    sites: input.sites.map((s: any) => ({ key: s.key, location_id: rec.sites?.[s.key]?.location_id || null, venue_code: rec.sites?.[s.key]?.venue_code || null })),
    password_email_sent: !!rec.password_email_sent,
  };
}

/** A recovery link for the new owner, emailed by us. false = not sent (they can use "Forgot password"). */
async function sendPasswordEmail(email: string, fullName: string, company: string, siteNames: string[]): Promise<boolean> {
  try {
    const { data, error } = await ops.auth.admin.generateLink({ type: 'recovery', email, options: { redirectTo: BACK_OFFICE_URL } });
    const link = (data as any)?.properties?.action_link;
    if (error || !link) { console.error('[signup-provision] no password link', error?.message); return false; }
    if (!RESEND_KEY) { console.error('[signup-provision] RESEND_API_KEY not set: password email not sent'); return false; }
    const mail = passwordEmail({ fullName, company, link, siteNames });
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: `ServOS <${EMAIL_FROM}>`, to: [email], subject: mail.subject, html: mail.html }),
    });
    if (!r.ok) console.error('[signup-provision] password email refused', r.status, (await r.text()).slice(0, 200));
    return r.ok;
  } catch (e) {
    console.error('[signup-provision] password email', String((e as Error)?.message || e));
    return false;
  }
}

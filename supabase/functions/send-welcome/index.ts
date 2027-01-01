// send-welcome — Branded welcome SMS + email when a customer is first created.
//
// Called fire-and-forget from:
//   - loyalty-otp (new customer on first OTP login)
//   - customerLookup.js attributeOnlineOrder (new customer on first online order)
//
// Body: {
//   customer_id:  string  — ops customers.id
//   company_id:   string  — platform companies.id
//   location_id:  string  — ops locations.id (for slug + branding lookup)
// }
//
// Sends:
//   1. SMS with welcome message + portal signup link
//   2. Email (if customer has email) with branded HTML welcome
//
// v5.5.293: Now uses resolveAndRender() for customisable templates.
// Operators can edit these messages in Back Office → Messages → Loyalty.
//
// Deduplication: checks customers.welcome_sent_at — only sends once.
//
// Required secrets:
//   TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER
//   OPS_SUPABASE_URL, OPS_SERVICE_KEY (ops DB)
//   PLATFORM_SUPABASE_URL, PLATFORM_SERVICE_KEY (platform DB)
//   CUSTOMER_DOMAIN (defaults to 'serv-os.app')
//   RECEIPT_EMAIL_PROVIDER, RESEND_API_KEY / POSTMARK_API_TOKEN (optional)
//   RECEIPT_EMAIL_FROM (defaults to 'hello@posup.co.uk')

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { toE164 as regionE164 } from '../_shared/regionPack.js';
import { withStopWords, regionOf } from '../_shared/regionPack.js';
import { venueWord } from '../_shared/venueWords.js';
import { logSms } from '../_shared/smsLog.js';
import { usTextAllowed, US_TEXT_WORDS } from '../_shared/usTexts.js';
import { smsFrom, SMS_FROM_US } from '../_shared/smsSender.ts';
import { resolveSenderFrom, callerCanBrandForLocation, type Sender } from '../_shared/sending-domain.ts';
import { resolveAndRender } from '../_shared/template-resolver.ts';
import { wrapInEmailHtml } from '../_shared/template-resolver.ts';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { platformAdmin } from '../_shared/gift-card-utils.ts';
// @ts-ignore plain JS shared with node tests
import { welcomePortalUrl, dropEmptyLinkLines, welcomeVenueName, fitWelcomeSms } from '../_shared/welcomeLink.js';

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const PLATFORM_URL = Deno.env.get('PLATFORM_SUPABASE_URL') ?? '';
const PLATFORM_KEY = Deno.env.get('PLATFORM_SERVICE_KEY') ?? '';
const CUSTOMER_DOMAIN = Deno.env.get('CUSTOMER_DOMAIN') ?? 'serv-os.app';

const TWILIO_SID = Deno.env.get('TWILIO_ACCOUNT_SID') ?? '';
const TWILIO_TOKEN = Deno.env.get('TWILIO_AUTH_TOKEN') ?? '';
const TWILIO_FROM = Deno.env.get('TWILIO_FROM_NUMBER') ?? '';

const EMAIL_PROVIDER = (Deno.env.get('RECEIPT_EMAIL_PROVIDER') || 'log').toLowerCase();
const EMAIL_FROM = Deno.env.get('RECEIPT_EMAIL_FROM') || 'hello@posup.co.uk';
const RESEND_KEY = Deno.env.get('RESEND_API_KEY') ?? '';
const POSTMARK_KEY = Deno.env.get('POSTMARK_API_TOKEN') ?? '';

const opsAdmin = createClient(SUPABASE_URL, SERVICE_ROLE);

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), {
    status: s,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });

// ── Phone normalization ──────────────────────────────────────────────
// 5.12.57: read with the venue's country (its currency: USD is the US) through the one region
// reader. The old reader was UK only: a US (801) 555-1234 became +(801)555-1234, which Twilio
// refuses. No currency reads as the UK; what cannot be read is sent as before.
function toE164(phone: string, currency?: string | null): string {
  const clean = phone.replace(/\s/g, '');
  // 5.12.212: a number the venue's country cannot read is not texted. The old fallback made a US
  // venue's 555-1234 into +5551234 and any 0 number into a UK one.
  return regionE164(clean, currency || 'GBP') || '';
}

// ── SMS via Twilio ───────────────────────────────────────────────────
type SmsResult = { ok: boolean; from: string; sid: string | null; segments: string | null; error: string | null };
async function sendSms(to: string, message: string, currency?: string | null): Promise<SmsResult> {
  // 5.12.212: a US venue's welcome text goes from the US number, every other venue's from the UK one.
  const from = smsFrom(currency ?? null, to) || TWILIO_FROM;
  const out: SmsResult = { ok: false, from: from || '', sid: null, segments: null, error: null };
  if (!TWILIO_SID || !TWILIO_TOKEN || !from || !to) return { ...out, error: 'texting is not set up' };
  // the US number is registered for online order texts only
  if (!usTextAllowed({ from, usFrom: SMS_FROM_US, type: 'welcome' })) return { ...out, error: US_TEXT_WORDS };
  try {
    const url = `https://api.twilio.com/2010-04-01/Accounts/${TWILIO_SID}/Messages.json`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Authorization': 'Basic ' + btoa(`${TWILIO_SID}:${TWILIO_TOKEN}`),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ To: to, From: from, Body: message }),
    });
    const r = await res.json().catch(() => ({}));
    if (!res.ok) return { ...out, error: r?.message || `Twilio HTTP ${res.status}` };
    return { ...out, ok: true, sid: r?.sid || null, segments: r?.num_segments ?? null };
  } catch (e) {
    return { ...out, error: (e as Error)?.message || String(e) };
  }
}

// ── Email via Resend / Postmark ──────────────────────────────────────
async function sendEmail(to: string, subject: string, html: string, sender: Sender): Promise<boolean> {
  try {
    if (EMAIL_PROVIDER === 'resend' && RESEND_KEY) {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': `Bearer ${RESEND_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from: sender.from, to: [to], subject, html, ...(sender.replyTo ? { reply_to: sender.replyTo } : {}) }),
      });
      return res.ok;
    }
    if (EMAIL_PROVIDER === 'postmark' && POSTMARK_KEY) {
      const res = await fetch('https://api.postmarkapp.com/email', {
        method: 'POST',
        headers: { 'X-Postmark-Server-Token': POSTMARK_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ From: sender.from, To: to, Subject: subject, HtmlBody: html, ...(sender.replyTo ? { ReplyTo: sender.replyTo } : {}) }),
      });
      return res.ok;
    }
    // 'log' provider — just audit, no real send
    return false;
  } catch {
    return false;
  }
}

// ═════════════════════════════════════════════════════════════════════
// MAIN HANDLER
// ═════════════════════════════════════════════════════════════════════
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  // Auth gate (was missing): service-role for internal callers (loyalty-otp, wifi-capture) OR any valid
  // Supabase session — kiosk/online/POS use anon/device sessions and pass their access token. Closes the
  // unauthenticated trigger; the welcome_sent_at atomic dedup already bounds repeat sends.
  {
    const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim();
    let ok = !!token && token === SERVICE_ROLE;
    if (!ok && token) { try { const { data: { user } } = await opsAdmin.auth.getUser(token); ok = !!user; } catch { ok = false; } }
    if (!ok) return json({ error: 'unauthorized' }, 401);
  }

  let body: { customer_id: string; company_id: string; location_id: string };
  try { body = await req.json(); } catch { return json({ error: 'invalid JSON' }, 400); }

  const { customer_id, company_id, location_id } = body || {};
  if (!customer_id || !company_id || !location_id) {
    return json({ error: 'missing: customer_id, company_id, location_id' }, 400);
  }

  // ── 1. Atomic dedup: try to claim this customer's welcome slot ──────
  // Uses update-where-null pattern to prevent race conditions.
  const { data: claimed, error: claimErr } = await opsAdmin
    .from('customers')
    .update({ welcome_sent_at: new Date().toISOString() })
    .eq('id', customer_id)
    .is('welcome_sent_at', null)
    .select('id, name, phone, email')
    .maybeSingle();

  if (claimErr) return json({ error: claimErr.message }, 500);
  if (!claimed) return json({ skipped: true, reason: 'already sent or not found' });

  const customer = claimed;

  if (!customer.phone && !customer.email) {
    return json({ skipped: true, reason: 'no phone or email' });
  }

  // ── 2. Fetch venue info for branding ───────────────────────────────
  // v5.9.85 (Peter, 27 Sep 2026: the welcome said "our venue" and "View your account:" with no
  // link): online_slug lives on PLATFORM locations; asking OPS for it failed the whole read.
  const { data: loc } = await opsAdmin
    .from('locations')
    .select('name, currency')
    .eq('id', location_id)
    .maybeSingle();
  const { data: pLoc } = await platformAdmin
    .from('locations')
    .select('name, online_slug')
    .or(`ops_location_id.eq.${location_id},id.eq.${location_id}`)
    .limit(1)
    .maybeSingle();

  const venueName = welcomeVenueName(loc?.name, pLoc?.name);
  const portalUrl = welcomePortalUrl(pLoc?.online_slug, CUSTOMER_DOMAIN);

  // ── 3. Build merge tag data ────────────────────────────────────────
  const firstName = customer.name ? customer.name.split(' ')[0] : '';
  const mergeData: Record<string, string> = {
    customer_name: firstName || 'there',
    venue_name: venueName,
    portal_url: portalUrl,
  };

  let smsSent = false;
  let emailSent = false;

  // ── 4. Send SMS (uses custom template if operator edited it) ───────
  if (customer.phone) {
    const e164 = toE164(customer.phone, loc?.currency ?? null);

    // Resolve template: custom → default from message-types registry
    const rendered = await resolveAndRender(company_id, 'loyalty_welcome', 'sms', mergeData, { country: regionOf(loc) });
    // 16 Dec 2026: a US venue's welcome text ends with how to opt out, as every send-sms text does.
    const finish = (t: string) => withStopWords(t, loc?.currency ?? null);
    // 1 Jan 2027: the default welcome is sent in ONE text part (it was 2). A company's own saved
    // welcome is sent as they wrote it; an empty {{portal_url}} never leaves a dangling
    // "View your account:" line (v5.9.85).
    const text = rendered?.isCustom
      ? finish(dropEmptyLinkLines(rendered.body))
      : fitWelcomeSms({ firstName, venueName, portalUrl, finish });
    const sms = await sendSms(e164, text, loc?.currency ?? null);
    smsSent = sms.ok;

    // Into the text log (it was refused before: the row named a column the table does not have).
    await logSms(opsAdmin, {
      locationId: location_id, to: e164, from: sms.from, message: text, type: 'welcome', referenceId: customer_id,
      ok: sms.ok, sid: sms.sid, segments: sms.segments, error: sms.error,
    });
  }

  // ── 5. Send email (uses custom template if operator edited it) ─────
  if (customer.email) {
    const rendered = await resolveAndRender(company_id, 'loyalty_welcome', 'email', mergeData, { country: regionOf(loc) });

    let subject: string;
    let html: string;

    if (rendered) {
      subject = rendered.subject || `Welcome to ${venueName}!`;
      html = wrapInEmailHtml(rendered.body, { venueName });
    } else {
      // Hardcoded fallback — should never hit if message-types.ts is up to date
      subject = `Welcome to ${venueName}!`;
      html = wrapInEmailHtml(
        `Hi ${firstName || 'there'},\n\nThanks for joining the ${venueName} loyalty ${venueWord('programme', loc)}! Earn points on every order, unlock rewards, and track gift cards.\n\n${portalUrl ? `View your account: ${portalUrl}` : ''}`,
        { venueName },
      );
    }

    // Branded From only for trusted callers (service-role / user with location access), else platform default.
    const branded = await callerCanBrandForLocation(req, opsAdmin, location_id, SERVICE_ROLE);
    const sender = await resolveSenderFrom(opsAdmin, branded ? location_id : null, EMAIL_FROM);
    emailSent = await sendEmail(customer.email, subject, html, sender);

    // Audit log
    try {
      await opsAdmin.from('receipt_emails').insert({
        location_id,
        to_email: customer.email,
        subject,
        status: emailSent ? 'sent' : 'failed',
        provider: EMAIL_PROVIDER,
      });
    } catch {}
  }

  return json({ sent: true, sms: smsSent, email: emailSent });
});

// send-sms — Twilio SMS dispatcher for transactional messages.
//
// Sends SMS via Twilio REST API. Used for:
//   - Order ready for collection
//   - Order status updates
//   - Gift card delivery (alternative to email)
//   - Table-ready notifications
//
// Body: {
//   to:           string   — E.164 phone number (e.g. "+447700900123")
//   message:      string   — SMS body text (max 1600 chars, auto-segmented)
//   location_id:  string   — for audit trail
//   type?:        string   — 'order_ready' | 'gift_card' | 'status_update' | 'custom'
//   reference_id?: string  — order/card/check id for linking
// }
//
// Required secrets:
//   TWILIO_ACCOUNT_SID
//   TWILIO_AUTH_TOKEN
//   TWILIO_FROM_NUMBER   — E.164 format, e.g. "+447576584620" (every venue that is not in the US)
//   TWILIO_FROM_NUMBER_US — 5.12.212: the US number a US venue's texts go out from
//
// Deploys to Ops DB project (tbetcegmszzotrwdtqhi).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { smsFrom, opsVenueCurrency, SMS_FROM_US } from '../_shared/smsSender.ts';
import { usTextAllowed, usTextRefusal, US_STAFF_TEXTS_ON, TWILIO_STOPPED, STAFF_STOPPED_WORDS, STAFF_STOPPED_CODE } from '../_shared/usTexts.js';
import { isStaffText, staffTextBody, staffTextConsent, saveStopped } from '../_shared/staffTexts.js';
import { withStopWords } from '../_shared/regionPack.js';
import { toE164 as regionE164 } from '../_shared/regionPack.js';

const ACCOUNT_SID = Deno.env.get('TWILIO_ACCOUNT_SID') ?? '';
const AUTH_TOKEN = Deno.env.get('TWILIO_AUTH_TOKEN') ?? '';
const FROM_NUMBER = Deno.env.get('TWILIO_FROM_NUMBER') ?? '';
const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

const sb = createClient(SUPABASE_URL, SERVICE_ROLE);

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), {
    status: s,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });

interface SmsRequest {
  to: string;
  message: string;
  location_id: string;
  type?: string;
  reference_id?: string;
  order_source?: string;   // where the order was placed; read only from our own server (service role)
}

// Caller must be authenticated: the service-role key (internal edge-fn calls)
// or a valid signed-in Supabase user (back office / paired POS session). Closes
// the open relay — previously anyone could POST here and burn the venue's Twilio
// balance / spam its customers.
async function authorize(req: Request): Promise<boolean> {
  const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim();
  if (!token) return false;
  if (token === SERVICE_ROLE) return true;
  try { const { data: { user } } = await sb.auth.getUser(token); return !!user; } catch { return false; }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
  if (!(await authorize(req))) return json({ error: 'unauthorized' }, 401);

  if (!ACCOUNT_SID || !AUTH_TOKEN || !FROM_NUMBER) {
    return json({ error: 'Twilio not configured — set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER' }, 500);
  }

  let body: SmsRequest;
  try { body = await req.json(); } catch { return json({ error: 'invalid JSON' }, 400); }

  if (!body?.to || !body?.message || !body?.location_id) {
    return json({ error: 'missing required fields: to, message, location_id' }, 400);
  }

  // 5.12.212: the venue's country reads a number typed without its code ((801) 555-1234 at a US
  // venue is +18015551234, 07700 900123 at a UK one +447700900123). Callers that sent the number as
  // the guest typed it (booking reminders, review texts) were refused before. The venue's currency
  // also picks the From number: a US venue's texts go from the US number, every other venue's from
  // the UK one.
  const venueCurrency = await opsVenueCurrency(sb, body.location_id);
  const typed = String(body.to).replace(/\s/g, '');
  const phone = regionE164(typed, venueCurrency || 'GBP') || typed;
  if (!/^\+[1-9]\d{6,14}$/.test(phone)) {
    // 5.12.57: no UK example in the words: a US venue reads the same refusal.
    return json({ error: 'invalid phone number: it must be E.164, a + then the country code and the number, no spaces' }, 400);
  }

  // Truncate message to Twilio max (1600 chars)
  // 5.12.262: a US venue's text ends with how to opt out (room is kept for it inside the 1600).
  let message = withStopWords(body.message.slice(0, 1570), venueCurrency);

  // 5.12.212: a US venue's texts go out from the US number, every other venue's from the UK one.
  const fromNumber = smsFrom(venueCurrency, phone) || FROM_NUMBER;

  // The US number is registered for online order texts, and for staff who checked the box in the staff app once
  // that part is approved (_shared/usTexts.js). Anything else is not sent, costs nothing, and is in the log
  // with why. The order's source counts only from our own server; a person's yes is read here, never sent in.
  const staffText = !!SMS_FROM_US && fromNumber === SMS_FROM_US && isStaffText(body.type);
  if (staffText) message = withStopWords(staffTextBody(body.message.slice(0, 1550)), venueCurrency || 'USD');
  const staffConsent = staffText && US_STAFF_TEXTS_ON ? await staffTextConsent(sb, body.location_id, phone) : false;
  const fromServer = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim() === SERVICE_ROLE;
  if (!usTextAllowed({ from: fromNumber, usFrom: SMS_FROM_US, type: body.type || 'custom', source: fromServer ? (body.order_source || null) : null, staffConsent })) {
    const no = usTextRefusal({ type: body.type || 'custom' });
    const { error: logErr } = await sb.from('sms_messages').insert({
      location_id: body.location_id, to_number: phone, from_number: fromNumber, message, type: body.type || 'custom',
      reference_id: body.reference_id || null, status: 'failed', error: no.error,
    });
    if (logErr) console.error('[send-sms] audit insert error:', logErr);
    return json(no, 409);
  }

  // Insert audit row
  const { data: row, error: insertErr } = await sb
    .from('sms_messages')
    .insert({
      location_id: body.location_id,
      to_number: phone,
      from_number: fromNumber,
      message,
      type: body.type || 'custom',
      reference_id: body.reference_id || null,
      status: 'pending',
    })
    .select('id')
    .single();

  // If the sms_messages table doesn't exist yet, still send the SMS
  const auditId = row?.id || null;
  if (insertErr && !insertErr.message.includes('does not exist')) {
    console.error('[send-sms] audit insert error:', insertErr);
  }

  try {
    // Call Twilio REST API
    const twilioUrl = `https://api.twilio.com/2010-04-01/Accounts/${ACCOUNT_SID}/Messages.json`;
    const formData = new URLSearchParams();
    formData.append('To', phone);
    formData.append('From', fromNumber);
    formData.append('Body', message);

    const res = await fetch(twilioUrl, {
      method: 'POST',
      headers: {
        'Authorization': 'Basic ' + btoa(`${ACCOUNT_SID}:${AUTH_TOKEN}`),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formData.toString(),
    });

    const result = await res.json();

    if (!res.ok) {
      const errorMsg = result?.message || `Twilio HTTP ${res.status}`;
      if (auditId) {
        await sb.from('sms_messages').update({
          status: 'failed',
          error: errorMsg,
        }).eq('id', auditId);
      }
      // A member of staff replied STOP: their yes becomes a no, so the staff app and the manager see it.
      if (staffText && Number(result?.code) === TWILIO_STOPPED) {
        await saveStopped(sb, phone);
        return json({ error: STAFF_STOPPED_WORDS, code: STAFF_STOPPED_CODE, id: auditId }, 409);
      }
      return json({ error: `SMS send failed: ${errorMsg}`, id: auditId }, 502);
    }

    // Update audit row with success
    if (auditId) {
      await sb.from('sms_messages').update({
        status: 'sent',
        sent_at: new Date().toISOString(),
        provider_message_id: result.sid || null,
        segments: result.num_segments ? parseInt(result.num_segments) : null,
      }).eq('id', auditId);
    }

    return json({
      ok: true,
      id: auditId,
      twilio_sid: result.sid,
      segments: result.num_segments,
    });
  } catch (e) {
    if (auditId) {
      await sb.from('sms_messages').update({
        status: 'failed',
        error: (e as Error)?.message || String(e),
      }).eq('id', auditId);
    }
    return json({ error: `SMS send error: ${(e as Error)?.message || e}`, id: auditId }, 502);
  }
});

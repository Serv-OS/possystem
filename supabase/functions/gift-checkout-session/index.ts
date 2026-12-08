// supabase/functions/gift-checkout-session/index.ts
//
// PUBLIC (no auth required) — starts an online gift card purchase at the venue's
// own Adyen store. The customer then pays IN-PAGE through AdyenPaymentForm.
//
// Body: {
//   company_id, location_id, amount_minor,
//   sender_name, sender_email, sender_phone?,
//   recipient_name, recipient_email, message?,
//   delivery_type, // 'email' | 'self'
//   success_url?, cancel_url?,   // accepted and ignored (an older page contract)
// }
//
// Returns: { processor: 'adyen', purchase_id, reference, location_id, currency, amount_minor }
//
// The purchase record is created in gift_card_purchases with status='pending'.
// On AUTHORISATION adyen-webhook reads the reference `gift:<purchase id>` and calls
// gift-fulfill, which proves the money against the adyen_payments ledger row.
//
// 29 Oct 2026 (Drop D): ServOS works with Adyen only. The Stripe Checkout Session path
// and the Ryft in-page session path are gone with those processors.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { giftReference } from '../_shared/giftAdyenRules.js';
import { giftChargeCurrency } from '../_shared/giftCurrency.js';
import { quotePromo, publicPromo, cardTerms, normPromoCode } from '../_shared/giftPromo.js';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), {
    status: s,
    headers: { ...cors, 'Content-Type': 'application/json' },
  });

const platformAdmin = createClient(
  Deno.env.get('PLATFORM_SUPABASE_URL') ?? '',
  Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }

  // 5.12.229: promo codes. { action: 'quote', company_id, location_id, promo_code, amount_minor? }
  // answers whether the code works and the price, before any purchase row exists.
  if (body.action === 'quote') return quote(body as any);

  const {
    promo_code,
    company_id, location_id, amount_minor,
    sender_name, sender_email, sender_phone,
    recipient_name, recipient_email, message,
    delivery_type = 'email',
  } = body as any;

  // Validate required fields
  if (!company_id) return json({ error: 'company_id required' }, 400);
  if (!location_id) return json({ error: 'location_id required' }, 400);
  if (!amount_minor || Number(amount_minor) < 500)
    return json({ error: 'amount_minor must be at least 500 (5.00 in the venue\'s money)' }, 400);
  if (!sender_name || !sender_email)
    return json({ error: 'sender_name and sender_email required' }, 400);
  if (!recipient_name || !recipient_email)
    return json({ error: 'recipient_name and recipient_email required' }, 400);

  // Check gift cards are enabled for this company
  const { data: config } = await platformAdmin
    .from('gift_brand_config')
    .select('*')
    .eq('company_id', company_id)
    .maybeSingle();

  if (!config || !config.enabled) {
    return json({ error: 'Gift cards not enabled for this venue' }, 403);
  }

  const amt = Number(amount_minor);
  if (amt < (config.min_card_value_minor || 500)) {
    return json({ error: `Amount below minimum` }, 400);
  }
  if (amt > (config.max_card_value_minor || 50000)) {
    return json({ error: `Amount exceeds maximum` }, 400);
  }

  // 5.12.229: a promo code lowers what the customer PAYS; the card is still worth `amt`.
  const code = normPromoCode(promo_code);
  let chargeMinor = amt;
  if (code) {
    const q = quotePromo(config.promos, code, amt, await venueToday(location_id));
    if (!q.ok) return json({ error: q.message, reason: q.reason, tiers: q.tiers || null }, 400);
    chargeMinor = q.charge_minor;
  }

  // ── Adyen (29 Oct 2026, Drop D: the only processor) ──────────────────────
  // The venue's own Adyen store takes the money (the store id rides on the payment, so it
  // settles to that venue's balance account, as every online order does).
  const { data: maa } = await platformAdmin
    .from('merchant_adyen_accounts')
    .select('merchant_account, store_id, receive_payments_ok')
    .eq('location_id', location_id)
    .maybeSingle();
  if (!maa?.merchant_account || maa.receive_payments_ok === false) {
    return json({ error: 'Payments not configured for this venue' }, 400);
  }
  // 5.12.57: charged in the selling venue's own currency (_shared/giftCurrency.js), never a GBP default.
  const { data: venueRow } = await platformAdmin.from('locations').select('currency').eq('id', location_id).maybeSingle();
  const chargeCurrency = giftChargeCurrency({ venueCurrency: venueRow?.currency, configCurrency: config.currency });

  const { data: aPurchase, error: aErr } = await platformAdmin
    .from('gift_card_purchases')
    .insert({
      company_id, location_id, amount_minor: amt,
      currency: chargeCurrency,
      sender_name, sender_email, sender_phone: sender_phone || null,
      recipient_name, recipient_email, message: message || null,
      delivery_type, status: 'pending', processor: 'adyen',
      ...(code ? { promo_code: code, charge_minor: chargeMinor } : {}),
    })
    .select('id')
    .single();
  if (aErr) return json({ error: `Failed to create purchase record: ${aErr.message}` }, 500);

  // The customer pays IN-PAGE through AdyenPaymentForm (the same form online and QR use), which
  // runs the payment through adyen-checkout with THIS reference as Adyen's merchantReference.
  // THAT REFERENCE IS THE WHOLE FULFILMENT CONTRACT: adyen-webhook reads it on AUTHORISATION
  // and calls gift-fulfill, which proves the money against the ledger row for it. The amount
  // the browser sends is fenced twice (webhook and proof) against this row's amount_minor.
  return json({
    processor: 'adyen',
    purchase_id: aPurchase.id,
    reference: giftReference(aPurchase.id),
    location_id,
    currency: chargeCurrency,
    // What the customer pays (the card value less any promo). The card is worth card_value_minor.
    amount_minor: chargeMinor,
    card_value_minor: amt,
    promo_code: code || null,
  });
});

// The venue's date (YYYY-MM-DD) for promo start and end dates. Falls back to UTC.
async function venueToday(locationId: string): Promise<string> {
  let tz = '';
  try {
    const { data } = await platformAdmin.from('locations').select('*').eq('id', locationId).maybeSingle();
    tz = String((data as any)?.timezone || '');
  } catch { /* UTC */ }
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

async function quote(b: any): Promise<Response> {
  if (!b.company_id || !b.location_id) return json({ error: 'company_id and location_id required' }, 400);
  const code = normPromoCode(b.promo_code);
  if (!code) return json({ ok: false, error: 'Enter a promo code.' }, 400);
  const { data: config } = await platformAdmin.from('gift_brand_config').select('*').eq('company_id', b.company_id).maybeSingle();
  if (!config || !config.enabled) return json({ error: 'Gift cards not enabled for this venue' }, 403);
  const today = await venueToday(b.location_id);
  // Check the code without a value first, then the value if one was sent.
  const anyValue = (config.promos || []).find((p: any) => normPromoCode(p?.code) === code)?.tiers?.[0]?.value_minor ?? 0;
  const q = quotePromo(config.promos, code, b.amount_minor || anyValue, today);
  if (!q.ok && q.reason !== 'wrong_value') return json({ ok: false, error: q.message, reason: q.reason });
  const promo = q.ok ? q.promo : (config.promos || []).find((p: any) => normPromoCode(p?.code) === code);
  return json({
    ok: true,
    promo: publicPromo(promo),
    // The terms the card will carry: the promo's own, then the venue's gift card terms.
    terms: cardTerms(config.terms, promo),
    fits_amount: b.amount_minor ? q.ok : null,
  });
}

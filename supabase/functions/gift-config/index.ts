// supabase/functions/gift-config/index.ts
//
// v5.5.200: Manages gift_brand_config via edge function.
// Back office users authenticate on Ops DB but gift_brand_config lives on
// Platform DB where they have no auth session. This function bridges the gap
// using service_role access to Platform DB.
//
// Body: { action, ...data }
// Actions:
//   'get'      → returns current config
//   'enable'   → creates or enables gift_brand_config
//   'disable'  → sets enabled=false
//   'settings' → updates min/max/expiry/currency
//   'branding' → updates branding JSONB
//   'promos'   → 5.12.229: saves the online promo code list (checked by _shared/giftPromo.js)
//   'terms'    → 5.12.229: saves the venue's gift card terms and conditions

import {
  cors, json, platformAdmin, authenticateCaller, resolveCompanyForLocation, generateHmacSecret,
} from '../_shared/gift-card-utils.ts';
import { requireStaff } from '../_shared/loyalty-utils.ts';
import { companyGiftCurrency } from '../_shared/giftCurrency.js';
import { cleanPromos, findPromo, PROMO_TERMS_MAX } from '../_shared/giftPromo.js';

// The per company HMAC secret gift codes are looked up with never leaves the server
// (INVARIANTS: "Never log or expose these"). Back Office never read it.
function withoutSecret(c: any) {
  if (!c || typeof c !== 'object') return c;
  const { hmac_secret: _drop, ...rest } = c;
  return rest;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  const authResult = await authenticateCaller(req);
  if (authResult instanceof Response) return authResult;
  const caller = authResult.user;

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }

  // v5.5.207: resolve company via location_id (reliable) with user fallback
  const companyResult = await resolveCompanyForLocation(caller.id, body.location_id as string);
  if (companyResult instanceof Response) return companyResult;
  const companyId = companyResult;

  // ── Staff only, every action (18 Sep 2026, round three, enforced now) ──
  // Any session could switch a venue's gift cards off, change the card value limits or the
  // branding, and 'get' returned the whole row (including the HMAC secret the codes are looked
  // up with). The only caller is Back Office (GiftCards.jsx). Customer pages read
  // gift-branding-public instead.
  const refused = await requireStaff({
    fn: 'gift-config', caller, locationId: (body.location_id as string) || null, companyId,
    what: 'change gift card settings', body,
  });
  if (refused) return refused;

  const action = body.action as string;

  // ── GET — return current config ──────────────────────────────────────
  if (action === 'get') {
    const { data } = await platformAdmin
      .from('gift_brand_config')
      .select('*')
      .eq('company_id', companyId)
      .maybeSingle();
    return json({ config: withoutSecret(data) });
  }

  // ── ENABLE — create or enable ────────────────────────────────────────
  if (action === 'enable') {
    let { data: config } = await platformAdmin
      .from('gift_brand_config')
      .select('*')
      .eq('company_id', companyId)
      .maybeSingle();

    if (config) {
      const { error } = await platformAdmin
        .from('gift_brand_config')
        .update({ enabled: true })
        .eq('company_id', companyId);
      if (error) return json({ error: error.message }, 500);
      config.enabled = true;
    } else {
      const hmacSecret = generateHmacSecret();
      // 5.12.57: start in the company's own currency (its venues'), not the column's 'gbp' default.
      const { data: venueRows } = await platformAdmin.from('locations').select('currency').eq('company_id', companyId);
      const startCurrency = companyGiftCurrency((venueRows ?? []).map((r: any) => r.currency));
      const { data: newConfig, error } = await platformAdmin
        .from('gift_brand_config')
        .insert({ company_id: companyId, enabled: true, hmac_secret: hmacSecret, ...(startCurrency ? { currency: startCurrency } : {}) })
        .select('*')
        .single();
      if (error) return json({ error: error.message }, 500);
      config = newConfig;
    }
    return json({ config: withoutSecret(config) });
  }

  // ── DISABLE ──────────────────────────────────────────────────────────
  if (action === 'disable') {
    const { data: config } = await platformAdmin
      .from('gift_brand_config')
      .select('*')
      .eq('company_id', companyId)
      .maybeSingle();
    if (config) {
      const { error } = await platformAdmin
        .from('gift_brand_config')
        .update({ enabled: false })
        .eq('company_id', companyId);
      if (error) return json({ error: error.message }, 500);
    }
    return json({ config: config ? withoutSecret({ ...config, enabled: false }) : null });
  }

  // ── SETTINGS — update min/max/expiry/currency ────────────────────────
  if (action === 'settings') {
    const updates: Record<string, unknown> = {};
    if (body.min_card_value_minor !== undefined) updates.min_card_value_minor = body.min_card_value_minor;
    if (body.max_card_value_minor !== undefined) updates.max_card_value_minor = body.max_card_value_minor;
    if (body.default_expiry_months !== undefined) updates.default_expiry_months = body.default_expiry_months;
    if (body.currency !== undefined) updates.currency = body.currency;

    const { error } = await platformAdmin
      .from('gift_brand_config')
      .update(updates)
      .eq('company_id', companyId);
    if (error) return json({ error: error.message }, 500);

    // Return updated config
    const { data: config } = await platformAdmin
      .from('gift_brand_config')
      .select('*')
      .eq('company_id', companyId)
      .maybeSingle();
    return json({ config: withoutSecret(config) });
  }

  // ── BRANDING — update branding JSONB ─────────────────────────────────
  if (action === 'branding') {
    const { error } = await platformAdmin
      .from('gift_brand_config')
      .update({ branding: body.branding })
      .eq('company_id', companyId);
    if (error) return json({ error: error.message }, 500);

    const { data: config } = await platformAdmin
      .from('gift_brand_config')
      .select('*')
      .eq('company_id', companyId)
      .maybeSingle();
    return json({ config: withoutSecret(config) });
  }

  // ── PROMOS (5.12.229) — online promo codes ───────────────────────────
  // A promo that has been saved is never dropped: one missing from the new list is kept as
  // archived, so a purchase paid under it can still be priced and issued.
  if (action === 'promos') {
    const { data: cur, error: readErr } = await platformAdmin.from('gift_brand_config').select('*').eq('company_id', companyId).maybeSingle();
    if (readErr) return json({ error: readErr.message }, 500);
    if (!cur) return json({ error: 'Turn gift cards on first.' }, 400);
    if (!('promos' in cur)) return json({ error: 'Promo codes need a database update first. Ask ServOS support.' }, 409);
    const c = cleanPromos(body.promos);
    if (!c.ok) return json({ error: c.error }, 400);
    const kept = c.promos;
    for (const old of (Array.isArray(cur.promos) ? cur.promos : [])) {
      if (!findPromo(kept, old?.code)) kept.push({ ...old, active: false, archived: true });
    }
    const { error } = await platformAdmin.from('gift_brand_config').update({ promos: kept }).eq('company_id', companyId);
    if (error) return json({ error: error.message }, 500);
    const { data: config } = await platformAdmin.from('gift_brand_config').select('*').eq('company_id', companyId).maybeSingle();
    return json({ config: withoutSecret(config) });
  }

  // ── TERMS (5.12.229) — gift card terms and conditions ────────────────
  if (action === 'terms') {
    const terms = String(body.terms ?? '').trim();
    if (terms.length > PROMO_TERMS_MAX) return json({ error: 'The terms are too long.' }, 400);
    const { error } = await platformAdmin.from('gift_brand_config').update({ terms: terms || null }).eq('company_id', companyId);
    if (error) return json({ error: /terms/.test(error.message) ? 'Terms need a database update first. Ask ServOS support.' : error.message }, 500);
    const { data: config } = await platformAdmin.from('gift_brand_config').select('*').eq('company_id', companyId).maybeSingle();
    return json({ config: withoutSecret(config) });
  }

  return json({ error: `Unknown action: ${action}` }, 400);
});

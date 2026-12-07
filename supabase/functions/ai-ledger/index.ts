// supabase/functions/ai-ledger/index.ts
//
// 5.12.222 (AI Wave 1): the AI spend meter's front door.
//
// TWO KINDS OF CALLER:
//   1. The Vercel AI routes (api/ai.js and the rest), server to server, with the shared secret in
//      x-ai-ledger-secret (AI_LEDGER_SECRET, set on both sides). They hold no service key, so they
//      book and settle each call here:
//        reserve { location_id, user_id, feature, model, worst_usd } -> { ok, id, api_key?, reason, words }
//        settle  { id, ok, cost_usd, usage }                         -> { ok }
//   2. Back Office (a signed in owner or admin of the venue, Bearer token), for Settings, AI:
//        summary    { location_id } -> this month: spent, limit, by feature, by site, by day; the key
//        save_key   { location_id, api_key } -> checks the key with Anthropic (free call), stores it
//                   encrypted; only the last 4 characters can ever be read back
//        remove_key { location_id }
//        set_enabled { location_id, enabled }
//      A manager may read the summary; only an owner of the company changes anything. The monthly limit on
//      the ServOS key is set by ServOS (ai_settings.monthly_cap_usd, or AI_COMPANY_MONTHLY_USD), never
//      from Back Office, so a company cannot raise its own allowance.
//
// Deploy with --no-verify-jwt (it checks callers itself).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { aiReserve, aiSettle, aiLimits, encryptSecret } from '../_shared/aiMeter.ts';
import { featureLabel, resetsOn } from '../_shared/aiSpend.js';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) =>
  new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const admin = createClient(
  Deno.env.get('SUPABASE_URL') ?? '',
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  { auth: { autoRefreshToken: false, persistSession: false } },
);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;

/** Constant time compare, so the secret cannot be guessed a character at a time. */
function sameSecret(a: string, b: string): boolean {
  if (!a || !b) return false;
  const x = new TextEncoder().encode(a);
  const y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

/** The caller's role at the venue ('' when none). A super admin is 'admin'. */
async function roleAt(userId: string, loc: string): Promise<string> {
  const [{ data: ul }, { data: prof }] = await Promise.all([
    admin.from('user_locations').select('role').eq('user_id', userId).eq('location_id', loc).limit(1),
    admin.from('user_profiles').select('role').eq('id', userId).maybeSingle(),
  ]);
  if ((prof as any)?.role === 'super_admin') return 'admin';
  return String((ul as any)?.[0]?.role || '').toLowerCase();
}

/** Is this a working Anthropic key? (Listing models is free.) */
async function keyWorks(key: string): Promise<{ ok: boolean; why?: string }> {
  try {
    const res = await fetch('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      signal: AbortSignal.timeout(10000),
    });
    if (res.ok) return { ok: true };
    if (res.status === 401 || res.status === 403) return { ok: false, why: 'Anthropic did not accept that key. Check it was copied in full.' };
    return { ok: false, why: `Anthropic could not check the key just now (${res.status}). Try again.` };
  } catch {
    return { ok: false, why: 'Could not reach Anthropic to check the key. Try again.' };
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const action = String(body.action || '');

  // ── 1. The Vercel AI routes (shared secret) ───────────────────────────────
  if (action === 'reserve' || action === 'settle') {
    if (!sameSecret(req.headers.get('x-ai-ledger-secret') || '', Deno.env.get('AI_LEDGER_SECRET') || '')) {
      return json({ error: 'forbidden' }, 403);
    }
    if (action === 'reserve') {
      const loc = UUID.test(String(body.location_id || '')) ? String(body.location_id) : null;
      const user = UUID.test(String(body.user_id || '')) ? String(body.user_id) : null;
      const worst = Number(body.worst_usd);
      if (!Number.isFinite(worst) || worst < 0) return json({ error: 'worst_usd required' }, 400);
      const r = await aiReserve(admin, { locationId: loc, userId: user, feature: String(body.feature || 'other'), model: String(body.model || ''), worstUsd: worst });
      return json(r.ok ? { ok: true, id: r.id, key_mode: r.keyMode, api_key: r.apiKey || null } : { ok: false, reason: r.reason, words: r.words });
    }
    if (!UUID.test(String(body.id || ''))) return json({ error: 'id required' }, 400);
    await aiSettle(admin, { id: String(body.id), ok: !!body.ok, usage: body.usage || null, costUsd: Number(body.cost_usd) || 0 });
    return json({ ok: true });
  }

  // ── 2. Back Office (a signed in person) ───────────────────────────────────
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: { user } } = await admin.auth.getUser(token);
  if (!user || (user as any).is_anonymous) return json({ error: 'Sign in to Back Office to see AI settings.' }, 401);
  const loc = String(body.location_id || '');
  if (!UUID.test(loc)) return json({ error: 'location_id required' }, 400);
  const role = await roleAt(user.id, loc);
  if (!['owner', 'admin', 'manager'].includes(role)) return json({ error: 'Only an owner, admin or manager can see AI settings.' }, 403);
  const { data: venue } = await admin.from('locations').select('org_id').eq('id', loc).maybeSingle();
  const org = (venue as any)?.org_id;
  if (!org) return json({ error: 'Venue not found' }, 404);
  // Company wide changes (the key, switching AI off) are for an owner of the company: the owner
  // role at this venue AND a profile in this company, or a super admin (roleAt answers 'admin').
  const { data: prof } = await admin.from('user_profiles').select('org_id').eq('id', user.id).maybeSingle();
  const canChange = role === 'admin' || (role === 'owner' && String((prof as any)?.org_id || '') === String(org));

  try {
    if (action === 'summary') {
      const lim = aiLimits();
      const [{ data: set }, { data: month }, { data: sites }] = await Promise.all([
        admin.from('ai_settings').select('enabled, monthly_cap_usd, own_key_last4, own_key_added_at').eq('org_id', org).maybeSingle(),
        admin.rpc('ai_month_summary', { p_org: org }),
        admin.from('locations').select('id, name').eq('org_id', org),
      ]);
      const names = new Map(((sites as any[]) || []).map((s) => [s.id, s.name]));
      const m = (month as any) || {};
      const ownKey = !!(set as any)?.own_key_last4;
      return json({
        enabled: (set as any)?.enabled !== false,
        key_mode: ownKey ? 'own' : 'servos',
        own_key_last4: (set as any)?.own_key_last4 || null,
        own_key_added_at: (set as any)?.own_key_added_at || null,
        cap_usd: round2((set as any)?.monthly_cap_usd ?? lim.companyMonthlyUsd),
        servos_usd: round2(m.servos_usd), own_usd: round2(m.own_usd), calls: Number(m.calls) || 0,
        by_feature: (m.by_feature || []).map((f: any) => ({ feature: f.feature, label: featureLabel(f.feature), usd: round2(f.usd), calls: f.calls })),
        by_location: (m.by_location || []).map((l: any) => ({ location_id: l.location_id, name: names.get(l.location_id) || 'Other', usd: round2(l.usd), calls: l.calls })),
        by_day: (m.by_day || []).map((d: any) => ({ day: d.day, usd: round2(d.usd) })),
        resets_on: resetsOn(),
        calls_per_minute: lim.callsPerMinute,
        can_change: canChange,
      });
    }

    if (!canChange) return json({ error: 'Only an owner of the company can change AI settings.' }, 403);

    if (action === 'save_key') {
      const key = String(body.api_key || '').trim();
      if (!/^sk-ant-[A-Za-z0-9_\-]{20,}$/.test(key)) return json({ error: 'That does not look like an Anthropic key. It starts with sk-ant-.' }, 400);
      const check = await keyWorks(key);
      if (!check.ok) return json({ error: check.why }, 400);
      const enc = await encryptSecret(key);
      const { error } = await admin.from('ai_settings').upsert({
        org_id: org, own_key_enc: enc, own_key_last4: key.slice(-4), own_key_added_at: new Date().toISOString(),
        own_key_added_by: user.id, updated_at: new Date().toISOString(), updated_by: user.id,
      }, { onConflict: 'org_id' });
      if (error) throw error;
      return json({ ok: true, own_key_last4: key.slice(-4) });
    }

    if (action === 'remove_key') {
      const { error } = await admin.from('ai_settings').upsert({
        org_id: org, own_key_enc: null, own_key_last4: null, own_key_added_at: null, own_key_added_by: null,
        updated_at: new Date().toISOString(), updated_by: user.id,
      }, { onConflict: 'org_id' });
      if (error) throw error;
      return json({ ok: true });
    }

    if (action === 'set_enabled') {
      const { error } = await admin.from('ai_settings').upsert({
        org_id: org, enabled: body.enabled !== false, updated_at: new Date().toISOString(), updated_by: user.id,
      }, { onConflict: 'org_id' });
      if (error) throw error;
      return json({ ok: true, enabled: body.enabled !== false });
    }

    return json({ error: `unknown action ${action}` }, 400);
  } catch (e) {
    return json({ error: (e as Error)?.message || 'AI settings failed' }, 500);
  }
});

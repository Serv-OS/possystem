// supabase/functions/_shared/aiMeter.ts
//
// 5.12.222: the AI spend meter for edge functions (menu-translate, team-chat, ai-ledger). The rules
// and the metered fetch are in aiSpend.js; this file supplies the two database steps (ai_reserve,
// ai_settle, service role) and opens a company's own key when it has one.

import { meteredFetch, refusalWords, usageFigures, DEFAULTS } from './aiSpend.js';
import { decryptSecret, encryptSecret } from './wifi-crypto.ts';

export { encryptSecret, decryptSecret };

const num = (name: string, dflt: number) => {
  const v = Number(Deno.env.get(name));
  return Number.isFinite(v) && v >= 0 && Deno.env.get(name) !== '' && Deno.env.get(name) != null ? v : dflt;
};

/** The limits, from the function environment (Supabase secrets) or the defaults. */
export function aiLimits() {
  return {
    companyMonthlyUsd: num('AI_COMPANY_MONTHLY_USD', DEFAULTS.companyMonthlyUsd),
    globalMonthlyUsd: num('AI_GLOBAL_MONTHLY_USD', DEFAULTS.globalMonthlyUsd),
    callsPerMinute: num('AI_CALLS_PER_MINUTE', DEFAULTS.callsPerMinute),
  };
}

/** Book a call. Answers { ok, id, apiKey?, keyMode, reason?, words? }. */
export async function aiReserve(admin: any, a: { locationId: string | null; orgId?: string | null; userId: string | null; feature: string; model: string; worstUsd: number }) {
  const lim = aiLimits();
  const { data, error } = await admin.rpc('ai_reserve', {
    p_location: a.locationId, p_user: a.userId, p_feature: a.feature, p_model: a.model, p_worst: a.worstUsd,
    p_default_cap: lim.companyMonthlyUsd, p_global_cap: lim.globalMonthlyUsd, p_rate: lim.callsPerMinute,
    p_org: a.orgId ?? null,
  });
  // Before 20270108a is run the meter does not exist yet: the call runs as it did before (unmetered),
  // so deploying the functions first never stops a feature. Any other failure refuses the call.
  const code = String((error as any)?.code || '');
  if (error && (code === 'PGRST202' || code === '42883')) return { ok: true, id: null, keyMode: 'servos', apiKey: '' };
  if (error || !data) return { ok: false, reason: 'unreachable', words: refusalWords('unreachable') };
  if (!data.ok) return { ok: false, reason: data.reason, words: refusalWords(data.reason) };
  let apiKey = '';
  if (data.key_mode === 'own') {
    apiKey = await decryptSecret(data.own_key_enc);
    // A key that cannot be opened is not used: the call is not made on the ServOS key instead.
    if (!apiKey) {
      await aiSettle(admin, { id: data.id, ok: false, usage: null, costUsd: 0 });
      return { ok: false, reason: 'own_key', words: 'Your own AI key could not be read. An owner can add it again in Back Office, AI Assistant, Usage and key.' };
    }
  }
  return { ok: true, id: data.id, keyMode: data.key_mode, apiKey };
}

export async function aiSettle(admin: any, s: { id: string; ok: boolean; usage: any; costUsd: number }) {
  if (!s?.id) return;
  const u = usageFigures(s.usage);
  await admin.rpc('ai_settle', {
    p_id: s.id, p_ok: !!s.ok, p_cost: s.costUsd || 0,
    p_input: u.input_tokens, p_output: u.output_tokens, p_cache_read: u.cache_read_tokens, p_cache_write: u.cache_write_tokens, p_web: u.web_uses,
  });
}

/** A fetch that meters calls to Anthropic for one feature at one venue. */
export function aiFetch(admin: any, ctx: { feature: string; locationId: string | null; orgId?: string | null; userId?: string | null }) {
  return meteredFetch({
    feature: ctx.feature,
    reserve: ({ feature, model, worstUsd }: any) => aiReserve(admin, { locationId: ctx.locationId, orgId: ctx.orgId ?? null, userId: ctx.userId ?? null, feature, model, worstUsd }),
    settle: (s: any) => aiSettle(admin, s),
    fetchImpl: fetch,
  });
}

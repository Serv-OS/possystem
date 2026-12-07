// supabase/functions/_shared/aiSpend.js
//
// 5.12.222 (Peter, 7 Dec 2026): "we need to make sure our AI bill is limited". Until each company
// brings its own Anthropic key, every AI call is paid on the ServOS key, so every call now goes
// through one meter:
//
//   1. RESERVE before the call: the worst it can cost (every input token counted high, every output
//      token it is allowed to write) is booked against the company's monthly limit and the limit for
//      all companies together. Over either limit, or too many calls in a minute: the call is never
//      made and the person reads why.
//   2. CALL Anthropic, with the company's own key when it has added one (then the ServOS limits do
//      not apply: it is their bill).
//   3. SETTLE with what the call really cost (Anthropic's usage figures). A call whose result is
//      unknown (the line dropped) stays booked at its worst cost, so the meter can only over count.
//
// This file is the rules and the meter, with no network and no database of its own: the reserve and
// settle steps are passed in (Vercel routes reach them through the ai-ledger edge function with a
// shared secret; edge functions call the database directly). Tested from src/lib/aiSpend.test.js.

/** US dollars per million tokens. An unknown model is priced as the dearest one, so it counts high. */
export const PRICES = {
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125, longIn: 0.5, longOut: 2.5, longAt: 100000 },
  'claude-haiku-4-5': { in: 1, out: 5, cacheRead: 0.1, cacheWrite: 1.25 },
  'claude-sonnet-5-5': { in: 2, out: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  'claude-sonnet-5': { in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  'claude-sonnet-4-6': { in: 3, out: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  'claude-opus-5-5': { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 },
  'claude-opus-5': { in: 5, out: 25, cacheRead: 0.5, cacheWrite: 6.25 },
  'claude-fable-5-2': { in: 8, out: 40, cacheRead: 0.2, cacheWrite: 10 },
};
const DEAREST = { in: 10, out: 50, cacheRead: 1, cacheWrite: 12.5 };
/** One web search or fetch by the model: $10 per 1,000. */
export const WEB_USE_USD = 0.01;

export const priceOf = (model) => PRICES[String(model || '')] || DEAREST;

/** Every AI feature, its words, and the most it may ask the model to write in one call. */
export const FEATURES = {
  assistant: { label: 'Shift assistant and Back Office assistant', maxTokens: 4000 },
  rota: { label: 'Build rota with AI', maxTokens: 8000 },
  review_draft: { label: 'Review reply drafts', maxTokens: 800 },
  invoice_scan: { label: 'Invoice scan', maxTokens: 8000 },
  sop_text: { label: 'SOP reader', maxTokens: 16000 },
  menu_import: { label: 'Menu import', maxTokens: 16000 },
  voice_order: { label: 'Voice orders', maxTokens: 2000 },
  website_designer: { label: 'Website designer', maxTokens: 32000 },
  menu_translate: { label: 'Menu translation', maxTokens: 16000 },
  team_chat: { label: 'Team chat translation and checks', maxTokens: 400 },
  // 5.12.225: the morning brief (one call per venue per morning; it proposes action items, never acts)
  morning_brief: { label: 'Morning brief and action items', maxTokens: 2000 },
};
export const featureLabel = (k) => FEATURES[k]?.label || 'Other AI';

/** The defaults when nothing is set (the edge function reads overrides from its environment). */
export const DEFAULTS = {
  companyMonthlyUsd: 20,     // each company, per calendar month, on the ServOS key
  globalMonthlyUsd: 300,     // every company together, per calendar month, on the ServOS key
  callsPerMinute: 40,        // each company, any key: stops a stuck loop
};

const round6 = (n) => Math.round((Number(n) || 0) * 1e6) / 1e6;

/** What a call cost, from Anthropic's usage block. */
export function costOf(model, usage) {
  const p = priceOf(model);
  const u = usage || {};
  const input = Number(u.input_tokens) || 0;
  const output = Number(u.output_tokens) || 0;
  const cRead = Number(u.cache_read_input_tokens) || 0;
  const cWrite = Number(u.cache_creation_input_tokens) || 0;
  const long = p.longAt && input + cRead + cWrite > p.longAt;
  const pin = long ? p.longIn : p.in;
  const pout = long ? p.longOut : p.out;
  const web = (Number(u.server_tool_use?.web_search_requests) || 0) + (Number(u.server_tool_use?.web_fetch_requests) || 0);
  return round6((input * pin + output * pout + cRead * p.cacheRead + cWrite * p.cacheWrite) / 1e6 + web * WEB_USE_USD);
}

/** The usage figures we keep, as whole numbers. */
export function usageFigures(usage) {
  const u = usage || {};
  return {
    input_tokens: Number(u.input_tokens) || 0,
    output_tokens: Number(u.output_tokens) || 0,
    cache_read_tokens: Number(u.cache_read_input_tokens) || 0,
    cache_write_tokens: Number(u.cache_creation_input_tokens) || 0,
    web_uses: (Number(u.server_tool_use?.web_search_requests) || 0) + (Number(u.server_tool_use?.web_fetch_requests) || 0),
  };
}

// Counting input high: a picture at 5,000 tokens (above a high resolution photo), each PDF page at
// 3,000 tokens (Anthropic reads every page as a picture plus its text), and text at one token for
// every 3 characters (real text is nearer 4). The pages are counted in the file itself; a file whose
// pages cannot be counted is taken as one page for every 4 KB.
const IMAGE_TOKENS = 5000;
const PDF_PAGE_TOKENS = 3000;

/** Pages in a base64 PDF (its /Type /Page objects), else one for every 4 KB. */
export function pdfPages(b64) {
  const s = String(b64 || '');
  let text = '';
  try { text = typeof atob === 'function' ? atob(s) : Buffer.from(s, 'base64').toString('latin1'); } catch { text = ''; }
  const found = (text.match(/\/Type\s*\/Page(?![s\w])/g) || []).length;
  const bytes = text.length || Math.ceil(s.length * 0.75);
  return found > 0 ? found : Math.max(1, Math.ceil(bytes / 4096));
}

function countBlocks(v, acc) {
  if (v == null) return;
  if (typeof v === 'string') { acc.chars += v.length; return; }
  if (Array.isArray(v)) { for (const x of v) countBlocks(x, acc); return; }
  if (typeof v !== 'object') { acc.chars += String(v).length; return; }
  if ((v.type === 'image' || v.type === 'document') && v.source && typeof v.source === 'object') {
    const data = typeof v.source.data === 'string' ? v.source.data : '';
    if (v.type === 'image') acc.tokens += IMAGE_TOKENS;
    else if (v.source.type === 'text') acc.chars += data.length;
    else acc.tokens += pdfPages(data) * PDF_PAGE_TOKENS;
    for (const [k, x] of Object.entries(v)) if (k !== 'source') countBlocks(x, acc);
    return;
  }
  for (const [k, x] of Object.entries(v)) { acc.chars += k.length; countBlocks(x, acc); }
}

/** Input tokens of a request, counted high. */
export function estimateInputTokens(body) {
  const acc = { chars: 0, tokens: 0 };
  countBlocks({ system: body?.system, messages: body?.messages, tools: body?.tools }, acc);
  return acc.tokens + Math.ceil(acc.chars / 3);
}

/** The most web searches or fetches a request allows (each server tool's max_uses, else 10). */
export function maxWebUses(body) {
  let n = 0;
  for (const t of Array.isArray(body?.tools) ? body.tools : []) {
    if (t && typeof t.type === 'string' && /^web_(search|fetch)_/.test(t.type)) n += Number(t.max_uses) > 0 ? Number(t.max_uses) : 10;
  }
  return n;
}

/** Input tokens the model can pull in by reading web pages (each fetch up to its max_content_tokens). */
export function maxFetchedTokens(body) {
  let n = 0;
  for (const t of Array.isArray(body?.tools) ? body.tools : []) {
    if (t && typeof t.type === 'string' && /^web_fetch_/.test(t.type)) {
      n += (Number(t.max_uses) > 0 ? Number(t.max_uses) : 10) * (Number(t.max_content_tokens) > 0 ? Number(t.max_content_tokens) : 100000);
    }
  }
  return n;
}

/** The most a request can cost. */
export function worstCaseUsd(body) {
  const input = estimateInputTokens(body) + maxFetchedTokens(body);
  const output = Number(body?.max_tokens) || 4096;
  return costOf(body?.model, { input_tokens: input, output_tokens: output, server_tool_use: { web_search_requests: maxWebUses(body) } });
}

/** max_tokens no higher than the feature allows. */
export function clampMaxTokens(feature, n) {
  const cap = FEATURES[feature]?.maxTokens || 4000;
  const v = Number(n) || cap;
  return Math.max(1, Math.min(v, cap));
}

/** The first day of next month, in words ("1 January"). */
export function resetsOn(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
  return `1 ${d.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })}`;
}

/** What the person reads when a call is refused. */
export function refusalWords(reason, now = new Date()) {
  const when = resetsOn(now);
  switch (reason) {
    case 'company_limit':
      return `Your AI allowance for this month is used up. It resets on ${when}. An owner can add your own AI key in Back Office, AI Assistant, Usage and key to keep going.`;
    case 'global_limit':
      return `AI is paused for everyone on the ServOS AI allowance until ${when}. An owner can add your own AI key in Back Office, AI Assistant, Usage and key to keep going.`;
    case 'rate':
      return 'Too many AI requests in the last minute. Wait a minute and try again.';
    case 'off':
      return 'AI is switched off for your company. An owner can switch it on in Back Office, AI Assistant, Usage and key.';
    case 'no_venue':
      return 'AI could not tell which venue this is for. Open the venue and try again.';
    default:
      return 'AI is paused: the AI allowance could not be checked. Try again in a minute.';
  }
}

/**
 * The decision the database makes, written here too so it is tested in one place.
 * s: { enabled, keyMode: 'servos'|'own', companySpent, companyCap, globalSpent, globalCap, callsLastMinute, rate }
 */
export function decideReserve(s, worst) {
  if (s.enabled === false) return { ok: false, reason: 'off' };
  if ((Number(s.callsLastMinute) || 0) >= (Number(s.rate) || DEFAULTS.callsPerMinute)) return { ok: false, reason: 'rate' };
  if (s.keyMode === 'own') return { ok: true };
  if ((Number(s.companySpent) || 0) + worst > (Number(s.companyCap) || 0)) return { ok: false, reason: 'company_limit' };
  if ((Number(s.globalSpent) || 0) + worst > (Number(s.globalCap) || 0)) return { ok: false, reason: 'global_limit' };
  return { ok: true };
}

const ANTHROPIC_HOST = 'api.anthropic.com';
const isMessagesCall = (url) => {
  try { const u = new URL(String(url)); return u.hostname === ANTHROPIC_HOST && /\/v1\/messages\/?$/.test(u.pathname); }
  catch { return false; }
};

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

/**
 * A fetch that meters every call to Anthropic's messages endpoint (any other address passes
 * straight through). The routes keep their own code: they swap fetch for this.
 *
 *   feature   a key of FEATURES
 *   reserve   async ({ feature, model, worstUsd }) => { ok, id?, apiKey?, reason?, words? }
 *   settle    async ({ id, model, usage, costUsd, ok }) => void   (never throws to the caller)
 *   fetchImpl the real fetch
 *
 * A refusal answers like Anthropic's own errors ({ error: { message } }, 429), so every route shows
 * the words without a change.
 */
export function meteredFetch({ feature, reserve, settle, fetchImpl }) {
  const f = fetchImpl || fetch;
  return async (url, init = {}) => {
    if (!isMessagesCall(url)) return f(url, init);
    let body;
    try { body = JSON.parse(String(init.body || '{}')); } catch { body = null; }
    if (!body || typeof body !== 'object') return f(url, init);
    body.max_tokens = clampMaxTokens(feature, body.max_tokens);
    const worstUsd = worstCaseUsd(body);
    let r;
    try { r = await reserve({ feature, model: body.model, worstUsd }); }
    catch { r = { ok: false, reason: 'unreachable' }; }
    if (!r || !r.ok) {
      const words = r?.words || refusalWords(r?.reason);
      return jsonResponse(r?.reason === 'unreachable' ? 503 : 429, { type: 'error', error: { type: 'ai_limit', message: words }, code: 'ai_limit', reason: r?.reason || 'unreachable' });
    }
    const headers = new Headers(init.headers || {});
    if (r.apiKey) headers.set('x-api-key', r.apiKey);
    let res;
    try {
      res = await f(url, { ...init, headers, body: JSON.stringify(body) });
    } catch (e) {
      // The line dropped: the call may have run. It stays booked at its worst cost.
      throw e;
    }
    if (!res.ok) {
      // Anthropic does not charge a refused or failed request.
      await Promise.resolve(settle({ id: r.id, model: body.model, usage: null, costUsd: 0, ok: false })).catch(() => {});
      return res;
    }
    // Read the usage from a copy, so the route reads the reply as before.
    let usage = null;
    try { usage = (await res.clone().json())?.usage || null; } catch { usage = null; }
    if (usage) await Promise.resolve(settle({ id: r.id, model: body.model, usage, costUsd: costOf(body.model, usage), ok: true })).catch(() => {});
    return res;
  };
}

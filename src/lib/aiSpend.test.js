// 5.12.222: the AI spend meter (Peter, 7 Dec 2026: "we need to make sure our AI bill is limited").
// Rules in supabase/functions/_shared/aiSpend.js, the Vercel side in api/_lib/aiMeter.js.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  costOf, worstCaseUsd, estimateInputTokens, clampMaxTokens, decideReserve, meteredFetch, refusalWords,
  resetsOn, priceOf, FEATURES, DEFAULTS, pdfPages,
} from '../../supabase/functions/_shared/aiSpend.js';
import { aiFetch, venueFor, meterOn } from '../../api/_lib/aiMeter.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const URL_MSG = 'https://api.anthropic.com/v1/messages';

describe('what a call costs', () => {
  it('prices input, output and cache reads per million tokens', () => {
    assert.equal(costOf('claude-sonnet-5', { input_tokens: 1_000_000, output_tokens: 0 }), 2);
    assert.equal(costOf('claude-sonnet-5', { input_tokens: 0, output_tokens: 1_000_000 }), 10);
    assert.equal(costOf('claude-sonnet-4-6', { input_tokens: 1000, output_tokens: 500 }), 0.0105);
    assert.equal(costOf('claude-haiku-5-5', { input_tokens: 1000, output_tokens: 1000, cache_read_input_tokens: 10000 }), 0.0007);
  });
  it('an unknown model is priced as the dearest, so it counts high', () => {
    assert.ok(priceOf('claude-made-up').out >= 50);
  });
  it('web searches cost a cent each', () => {
    assert.equal(costOf('claude-sonnet-5', { server_tool_use: { web_search_requests: 3 } }), 0.03);
  });
});

describe('the worst a call can cost', () => {
  it('counts every output token it may write and input high', () => {
    const body = { model: 'claude-sonnet-5', max_tokens: 1000, system: 'x'.repeat(300), messages: [{ role: 'user', content: 'y'.repeat(300) }] };
    assert.ok(estimateInputTokens(body) >= 200);   // 600 characters is about 150 real tokens
    assert.ok(worstCaseUsd(body) >= costOf('claude-sonnet-5', { input_tokens: 150, output_tokens: 1000 }));
  });
  it('a picture and a PDF are counted by size, not by their base64 text', () => {
    const img = { model: 'claude-sonnet-5', max_tokens: 10, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', data: 'A'.repeat(2_000_000) } }] }] };
    assert.ok(estimateInputTokens(img) >= 5000 && estimateInputTokens(img) < 6000);
    const pdf = { model: 'claude-sonnet-5', max_tokens: 10, messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'base64', data: 'A'.repeat(400_000) } }] }] };
    assert.ok(estimateInputTokens(pdf) >= 6 * 3000);
  });
  it('a PDF is counted page by page (review: 3,000 per 50 KB under counted a long text PDF)', () => {
    const pdf200 = Buffer.from('%PDF-1.4 ' + '<< /Type /Page /Parent 2 0 R >> '.repeat(200) + '<< /Type /Pages /Count 200 >>', 'latin1').toString('base64');
    assert.equal(pdfPages(pdf200), 200);
    const body = { model: 'claude-sonnet-5', max_tokens: 10, messages: [{ role: 'user', content: [{ type: 'document', source: { type: 'base64', data: pdf200 } }] }] };
    assert.ok(estimateInputTokens(body) >= 200 * 3000);
    assert.equal(pdfPages(Buffer.alloc(40960).toString('base64')), 10);   // pages not countable: one per 4 KB
  });
  it('a page the model may read counts as input', () => {
    const body = { model: 'claude-sonnet-5', max_tokens: 10, messages: [], tools: [{ type: 'web_fetch_20260209', name: 'web_fetch', max_uses: 2, max_content_tokens: 40000 }] };
    assert.ok(worstCaseUsd(body) >= costOf('claude-sonnet-5', { input_tokens: 80000 }));
  });
  it('no feature may ask for more output than its cap', () => {
    assert.equal(clampMaxTokens('review_draft', 100000), FEATURES.review_draft.maxTokens);
    assert.equal(clampMaxTokens('review_draft', 300), 300);
    assert.equal(clampMaxTokens('nope', undefined), 4000);
  });
});

describe('the limits', () => {
  const base = { enabled: true, keyMode: 'servos', companySpent: 5, companyCap: 20, globalSpent: 100, globalCap: 300, callsLastMinute: 0, rate: 40 };
  it('a call that fits goes ahead', () => assert.deepEqual(decideReserve(base, 1), { ok: true }));
  it('over the company allowance: refused', () => assert.equal(decideReserve({ ...base, companySpent: 19.5 }, 1).reason, 'company_limit'));
  it('over the overall allowance: refused', () => assert.equal(decideReserve({ ...base, globalSpent: 299.9 }, 1).reason, 'global_limit'));
  it('too many calls in a minute: refused, even on its own key', () => assert.equal(decideReserve({ ...base, keyMode: 'own', callsLastMinute: 40 }, 1).reason, 'rate'));
  it('its own key: no ServOS allowance', () => assert.deepEqual(decideReserve({ ...base, keyMode: 'own', companySpent: 999 }, 5), { ok: true }));
  it('switched off: refused', () => assert.equal(decideReserve({ ...base, enabled: false }, 0).reason, 'off'));
  it('the defaults are small', () => { assert.ok(DEFAULTS.companyMonthlyUsd <= 50); assert.ok(DEFAULTS.globalMonthlyUsd <= 500); });
  it('people read why, and when it resets', () => {
    assert.match(refusalWords('company_limit', new Date('2026-12-07T10:00:00Z')), /resets on 1 January/);
    assert.match(refusalWords('company_limit'), /own AI key/);
    assert.equal(resetsOn(new Date('2026-01-31T23:00:00Z')), '1 February');
  });
});

function fakeAnthropic({ status = 200, usage = { input_tokens: 100, output_tokens: 50 }, throws = false } = {}) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url, init });
    if (throws) throw new Error('socket hang up');
    if (!String(url).includes('anthropic')) return new Response('{"other":true}', { status: 200 });
    return new Response(JSON.stringify(status === 200 ? { content: [{ type: 'text', text: 'hi' }], usage } : { error: { message: 'overloaded' } }), { status, headers: { 'content-type': 'application/json' } });
  };
  return { f, calls };
}
const req = (extra = {}) => ({ method: 'POST', headers: { 'x-api-key': 'servos-key' }, body: JSON.stringify({ model: 'claude-sonnet-5', max_tokens: 99999, messages: [{ role: 'user', content: 'hi' }], ...extra }) });

describe('the metered fetch', () => {
  it('refused: Anthropic is never called, and the route reads the words as an error', async () => {
    const { f, calls } = fakeAnthropic();
    const m = meteredFetch({ feature: 'assistant', fetchImpl: f, reserve: async () => ({ ok: false, reason: 'company_limit' }), settle: async () => {} });
    const res = await m(URL_MSG, req());
    assert.equal(res.status, 429);
    assert.equal(calls.length, 0);
    const j = await res.json();
    assert.match(j.error.message, /allowance for this month is used up/);
  });
  it('the meter cannot be reached: refused (503), never run unmetered', async () => {
    const { f, calls } = fakeAnthropic();
    const m = meteredFetch({ feature: 'assistant', fetchImpl: f, reserve: async () => { throw new Error('down'); }, settle: async () => {} });
    const res = await m(URL_MSG, req());
    assert.equal(res.status, 503);
    assert.equal(calls.length, 0);
  });
  it('a call goes ahead with max_tokens capped, and is settled at its real cost; the route still reads the reply', async () => {
    const { f, calls } = fakeAnthropic();
    let booked; let settled;
    const m = meteredFetch({ feature: 'assistant', fetchImpl: f, reserve: async (r) => { booked = r; return { ok: true, id: 'u1' }; }, settle: async (s) => { settled = s; } });
    const res = await m(URL_MSG, req());
    assert.equal(JSON.parse(calls[0].init.body).max_tokens, FEATURES.assistant.maxTokens);
    assert.ok(booked.worstUsd >= costOf('claude-sonnet-5', { output_tokens: FEATURES.assistant.maxTokens }));
    assert.equal(settled.id, 'u1');
    assert.equal(settled.costUsd, costOf('claude-sonnet-5', { input_tokens: 100, output_tokens: 50 }));
    assert.equal((await res.json()).content[0].text, 'hi');
  });
  it('a company with its own key: its key is sent, not ours', async () => {
    const { f, calls } = fakeAnthropic();
    const m = meteredFetch({ feature: 'assistant', fetchImpl: f, reserve: async () => ({ ok: true, id: 'u2', apiKey: 'their-key' }), settle: async () => {} });
    await m(URL_MSG, req());
    assert.equal(new Headers(calls[0].init.headers).get('x-api-key'), 'their-key');
  });
  it('Anthropic refused or failed: settled at nothing (it charges nothing)', async () => {
    const { f } = fakeAnthropic({ status: 529 });
    let settled;
    const m = meteredFetch({ feature: 'assistant', fetchImpl: f, reserve: async () => ({ ok: true, id: 'u3' }), settle: async (s) => { settled = s; } });
    const res = await m(URL_MSG, req());
    assert.equal(res.status, 529);
    assert.deepEqual([settled.ok, settled.costUsd], [false, 0]);
  });
  it('the line dropped: not settled, so it stays booked at its worst cost', async () => {
    const { f } = fakeAnthropic({ throws: true });
    let settled = null;
    const m = meteredFetch({ feature: 'assistant', fetchImpl: f, reserve: async () => ({ ok: true, id: 'u4' }), settle: async (s) => { settled = s; } });
    await assert.rejects(() => m(URL_MSG, req()));
    assert.equal(settled, null);
  });
  it('any other address passes straight through', async () => {
    const { f, calls } = fakeAnthropic();
    const m = meteredFetch({ feature: 'assistant', fetchImpl: f, reserve: async () => { throw new Error('must not book'); }, settle: async () => {} });
    const res = await m('https://example.supabase.co/rest/v1/x', { method: 'GET' });
    assert.equal(res.status, 200);
    assert.equal(calls.length, 1);
  });
});

describe('the Vercel side', () => {
  it('until AI_LEDGER_SECRET is set, the routes run as before', () => {
    const f = async () => new Response('{}');
    assert.equal(meterOn({ SUPABASE_URL: 'https://x.supabase.co' }), false);
    assert.equal(aiFetch({ feature: 'assistant', locationId: null, env: { SUPABASE_URL: 'https://x.supabase.co' }, fetchImpl: f }), f);
  });
  it('with the secret, each call books through ai-ledger with the secret and the venue', async () => {
    const seen = [];
    const f = async (url, init) => {
      seen.push({ url: String(url), init });
      if (String(url).endsWith('/functions/v1/ai-ledger')) {
        const b = JSON.parse(init.body);
        return new Response(JSON.stringify(b.action === 'reserve' ? { ok: true, id: 'r1' } : { ok: true }), { status: 200 });
      }
      return new Response(JSON.stringify({ content: [], usage: { input_tokens: 10, output_tokens: 10 } }), { status: 200 });
    };
    const m = aiFetch({ feature: 'review_draft', locationId: '11111111-1111-1111-1111-111111111111', userId: 'u', env: { SUPABASE_URL: 'https://x.supabase.co', AI_LEDGER_SECRET: 's3cret' }, fetchImpl: f });
    await m(URL_MSG, req());
    const reserve = JSON.parse(seen[0].init.body);
    assert.equal(seen[0].init.headers['x-ai-ledger-secret'], 's3cret');
    assert.deepEqual([reserve.action, reserve.feature, reserve.location_id], ['reserve', 'review_draft', '11111111-1111-1111-1111-111111111111']);
    assert.equal(JSON.parse(seen[2].init.body).action, 'settle');
  });
  it('the venue is the one named, else the first the login reaches', () => {
    assert.equal(venueFor('11111111-1111-1111-1111-111111111111', {}), '11111111-1111-1111-1111-111111111111');
    assert.equal(venueFor(null, { reached: ['22222222-2222-2222-2222-222222222222'] }), '22222222-2222-2222-2222-222222222222');
    assert.equal(venueFor(null, {}), null);
  });
});

describe('wiring: nothing reaches Anthropic around the meter', () => {
  const root = new URL('../../', import.meta.url).pathname;
  const files = [];
  const walk = (d) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(js|ts)$/.test(n) && !/\.test\./.test(n)) files.push(p);
    }
  };
  walk(join(root, 'api'));
  walk(join(root, 'supabase/functions'));
  it('no plain fetch to the messages endpoint is left in any route or function', () => {
    const bad = files.filter((p) => /[^a-zA-Z]fetch\(\s*['"`]https:\/\/api\.anthropic\.com\/v1\/messages/.test(readFileSync(p, 'utf8')));
    assert.deepEqual(bad, []);
  });
  it('every AI route and function uses the meter', () => {
    for (const p of ['../../api/ai.js', '../../api/review-draft.js', '../../api/voice-order.js', '../../api/stock-invoice-scan.js', '../../api/sop-text.js', '../../api/ai/menu-import.js']) {
      assert.match(read(p), /aiFetch\(\{ feature: /, p);
    }
    assert.match(read('../../api/website-designer.js'), /fetchImpl: aiFetchImpl/);
    assert.match(read('../../supabase/functions/menu-translate/index.ts'), /aiFetch\(opsAdmin, \{ feature: 'menu_translate'/);
    assert.match(read('../../supabase/functions/team-chat/index.ts'), /aiFetch\(admin, \{ feature: 'team_chat'/);
    // 5.12.224: the phone apps' assistant runs on the server.
    assert.match(read('../../supabase/functions/ai-assistant/index.ts'), /aiFetch\(ops, \{ feature: 'assistant'/);
  });
  it('review drafts and voice orders now need a sign in (they were open to anyone)', () => {
    assert.match(read('../../api/review-draft.js'), /await requireUser\(req/);
    assert.match(read('../../api/voice-order.js'), /await requireUser\(req/);
    assert.match(read('../backoffice/sections/review/ReviewQueue.jsx'), /fetch\('\/api\/review-draft', await aiRequestInit\(/);
    assert.match(read('../surfaces/mpos/MVoiceOrder.jsx'), /fetch\('\/api\/voice-order', await aiRequestInit\(/);
  });
  it('the ledger is closed to browsers and settling needs the secret', () => {
    const sql = read('../../supabase/migrations/20270108a_OPS_ai_spend.sql');
    assert.match(sql, /revoke all on public\.ai_usage from anon, authenticated/);
    assert.match(sql, /revoke all on public\.ai_settings from anon, authenticated/);
    assert.doesNotMatch(sql, /create policy/i);
    assert.match(sql, /pg_advisory_xact_lock/);
    const fn = read('../../supabase/functions/ai-ledger/index.ts');
    assert.match(fn, /sameSecret\(req\.headers\.get\('x-ai-ledger-secret'\)/);
    assert.match(fn, /own_key_last4: key\.slice\(-4\)/);
    assert.doesNotMatch(fn, /monthly_cap_usd: body/);   // a company never raises its own allowance
    // review: company wide changes need an owner of THAT company, not a role at one site
    assert.match(fn, /role === 'owner' && String\(\(prof as any\)\?\.org_id \|\| ''\) === String\(org\)/);
  });
  it('team chat safety checks are never dropped by the per minute limit', () => {
    assert.match(read('../../supabase/migrations/20270108a_OPS_ai_spend.sql'), /coalesce\(p_feature, ''\) <> 'team_chat' and v_calls >=/);
  });
  it('the website designer charges the website\'s own company', () => {
    const src = read('../../api/website-designer.js');
    assert.match(src, /locations\?company_id=eq\.\$\{site\.company_id\}/);
    assert.match(src, /locationId: aiVenue/);
  });
  it('menu import shows the allowance words, not a raw reply', () => {
    assert.match(read('../../api/ai/menu-import.js'), /JSON\.parse\(errBody\)\?\.error\?\.message/);
  });
});

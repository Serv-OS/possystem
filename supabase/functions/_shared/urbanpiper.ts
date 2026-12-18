// supabase/functions/_shared/urbanpiper.ts
//
// UrbanPiper API client for the edge functions (plain fetch). Every request carries
//   Authorization: apikey <username>:<api_key>
//   X-UPR-Biz-Id: <biz id>
// Credentials and the base URL are passed in, never read from the environment here: the function
// decides (the connection row's own key, else the function secrets; staging
// https://pos-int.urbanpiper.com until certification gives the production URL).
//
// Rules from the docs (export of 25 Nov 2026):
//   - 429 comes with an empty body and no Retry-After. We wait the lockout the endpoint's page gives
//     (menu 5 s, most others 1 min, order reference 2 min) and try again, 3 tries at most ("A maximum
//     of 3 retry attempts to our system are allowed"). A wait longer than the call's budget is not
//     slept: the error says when to try again, for the reconcile run to pick up.
//   - A 5xx or a network failure is tried again (3 tries at most) only where a repeat is harmless.
//     Creating a webhook and the order retry API (2 calls an hour) are never repeated.
//   - Every other error is thrown with UrbanPiper's own message. The key never appears in an error.
//   - Status updates are idempotent: "already in this status" is a success.
//
// Pure apart from fetch and the sleep, both of which can be passed in (node tests use a fake).

export const UP_STAGING_URL = 'https://pos-int.urbanpiper.com';
export const MAX_ATTEMPTS = 3;
/** The longest we sleep for rate limits inside one call. Past it the caller gets the error. */
export const DEFAULT_RATE_LIMIT_BUDGET_MS = 70_000;
export const DEFAULT_TIMEOUT_MS = 20_000;
const SERVER_RETRY_WAIT_MS = 1_500;

/** Lockout after a 429, per endpoint (docs: Constraints & Expectations on each page). */
export const LOCKOUT_MS = {
  menu: 5_000,
  stores: 60_000,
  storeToggle: 60_000,
  itemToggle: 60_000,
  orderStatus: 60_000,
  prepTime: 60_000,
  orderRef: 120_000,
  webhooks: 60_000,
  webhookRetry: 60 * 60_000,
} as Record<string, number>;

export class UrbanPiperError extends Error {
  status: number;
  code: string | null;
  body: unknown;
  retryAfterMs: number | null;
  constructor(message: string, status: number, code: string | null, body: unknown, retryAfterMs: number | null = null) {
    super(message);
    this.name = 'UrbanPiperError';
    this.status = status;
    this.code = code;
    this.body = body;
    this.retryAfterMs = retryAfterMs;
  }
}

export type UpCredentials = { baseUrl: string; username: string; apiKey: string; bizId: string | number };
export type UpClientOptions = {
  fetch?: (url: string, init: any) => Promise<any>;
  sleep?: (ms: number) => Promise<void>;
  rateLimitBudgetMs?: number;
  timeoutMs?: number;
};

async function readBody(res: any): Promise<unknown> {
  let text = '';
  try { text = await res.text(); } catch { return null; }
  if (!text) return null;
  try { return JSON.parse(text); } catch { return text; }
}

/** UrbanPiper's message for an error answer, in a sentence that never carries our key. */
function messageOf(status: number, body: any, secrets: string[]): string {
  let msg = '';
  if (body && typeof body === 'object') {
    msg = String(body.message || body.err_msg || body.error?.message || '');
    if (!msg && Array.isArray(body.messages)) msg = body.messages.join('; ');
  } else if (typeof body === 'string') {
    msg = body.slice(0, 300);
  }
  if (!msg) {
    if (status === 401) msg = 'UrbanPiper refused the API key or the business id';
    else if (status === 429) msg = 'UrbanPiper asked us to slow down';
    else if (status === 404) msg = 'UrbanPiper does not know this address';
    else msg = 'UrbanPiper could not do this';
  }
  for (const s of secrets) if (s && s.length >= 4) msg = msg.split(s).join('***');
  return `UrbanPiper ${status}: ${msg}`;
}

/** True when an error is UrbanPiper saying the order is already in (or past) that status. */
export const isAlreadyInStatus = (e: unknown) => e instanceof UrbanPiperError && e.code === 'err_order_already_in_status';

export function createUrbanPiperClient(creds: UpCredentials, options: UpClientOptions = {}) {
  const base = String(creds?.baseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https:\/\//i.test(base) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(base)) {
    throw new Error('The UrbanPiper address must start with https://');
  }
  if (!creds.username || !creds.apiKey) throw new Error('UrbanPiper needs an API user name and key.');
  if (creds.bizId == null || String(creds.bizId).trim() === '') throw new Error('UrbanPiper needs the business id (Biz Id).');
  const doFetch = options.fetch || ((url: string, init: any) => fetch(url, init));
  const sleep = options.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const budget = options.rateLimitBudgetMs ?? DEFAULT_RATE_LIMIT_BUDGET_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const headers = {
    'Authorization': `apikey ${creds.username}:${creds.apiKey}`,
    'X-UPR-Biz-Id': String(creds.bizId),
    'Content-Type': 'application/json',
    'Accept': 'application/json',
  };
  const secrets = [String(creds.apiKey), `${creds.username}:${creds.apiKey}`];

  async function call(method: string, path: string, body: unknown, kind: string, opts: { retryServer?: boolean; retry429?: boolean } = {}): Promise<any> {
    const retryServer = opts.retryServer !== false;
    const retry429 = opts.retry429 !== false;
    let slept = 0;
    let lastErr: unknown = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      let res: any;
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
      try {
        res = await doFetch(`${base}${path}`, {
          method, headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          ...(ctrl ? { signal: ctrl.signal } : {}),
        });
      } catch (e) {
        lastErr = new UrbanPiperError(`UrbanPiper could not be reached: ${e instanceof Error && e.name === 'AbortError' ? 'no answer in time' : 'network error'}`, 0, 'network', null);
        if (retryServer && attempt < MAX_ATTEMPTS) { await sleep(SERVER_RETRY_WAIT_MS * attempt); continue; }
        throw lastErr;
      } finally {
        if (timer) clearTimeout(timer);
      }
      const parsed: any = await readBody(res);
      if (res.status === 429) {
        const wait = LOCKOUT_MS[kind] ?? 60_000;
        lastErr = new UrbanPiperError(messageOf(429, parsed, secrets), 429, 'rate_limited', parsed, wait);
        if (retry429 && attempt < MAX_ATTEMPTS && slept + wait <= budget) { slept += wait; await sleep(wait); continue; }
        throw lastErr;
      }
      if (res.status >= 500) {
        lastErr = new UrbanPiperError(messageOf(res.status, parsed, secrets), res.status, null, parsed);
        if (retryServer && attempt < MAX_ATTEMPTS) { await sleep(SERVER_RETRY_WAIT_MS * attempt); continue; }
        throw lastErr;
      }
      if (res.status < 200 || res.status >= 300 || (parsed && typeof parsed === 'object' && parsed.status === 'error')) {
        const code = parsed && typeof parsed === 'object' ? (parsed.err_code || parsed.error?.code || null) : null;
        throw new UrbanPiperError(messageOf(res.status, parsed, secrets), res.status, code, parsed);
      }
      return parsed;
    }
    throw lastErr;
  }

  const id = (v: unknown) => encodeURIComponent(String(v));

  return {
    // Stores (async: answer has `reference`, the store_creation callback follows)
    upsertStores: (stores: any[]) => call('POST', '/external/api/v1/stores/', { stores }, 'stores'),

    // Menu ingest per location; '-1' is the master catalogue (async: inventory_update callback)
    pushMenu: (locationRefId: string, payload: any) =>
      call('POST', `/external/api/v1/inventory/locations/${id(locationRefId)}/`, payload, 'menu'),

    // Store toggle: enable, disable (pause with turn_on_at), publish, verify, publish_timings ...
    storeAction: (payload: any) => call('POST', '/hub/api/v1/location/', payload, 'storeToggle'),
    publishMenu: (locationRefId: string, platforms: string[]) =>
      call('POST', '/hub/api/v1/location/', { location_ref_id: String(locationRefId), platforms, action: 'publish' }, 'storeToggle'),

    // Item and option enable / disable (async: one callback per platform)
    toggleStock: (payload: any) => call('POST', '/hub/api/v1/items/', payload, 'itemToggle'),

    // Orders. A repeat of a status the order already has is a success.
    async updateOrderStatus(upOrderId: string | number, body: any): Promise<any> {
      try {
        // ONE try per call: the reconcile run makes the others, PUSH_MAX_ATTEMPTS in all (urbanpiper-status.ts),
        // so a status push is never tried more than the docs' 3 times
        return await call('PUT', `/external/api/v1/orders/${id(upOrderId)}/status/`, body, 'orderStatus', { retryServer: false, retry429: false });
      } catch (e) {
        if (isAlreadyInStatus(e)) return { status: 'success', already: true, message: (e as Error).message };
        if (e instanceof UrbanPiperError && e.status === 400 && /state updated ignored/i.test(e.message)) return { status: 'success', ignored: true, message: e.message };
        throw e;
      }
    },
    /** Uber Eats, Talabat, Careem, foodora: move the pickup time by `deltaMins` (never 0). */
    updatePrepTime: async (upOrderId: string | number, deltaMins: number) => {
      const n = Math.round(Number(deltaMins));
      if (!Number.isFinite(n) || n === 0) throw new Error('The prep time change must be a number of minutes, not 0.');
      return call('PUT', `/external/api/v1/orders/${id(upOrderId)}/prep-time/`, { prep_time_mins: n }, 'prepTime', { retryServer: false, retry429: false });
    },
    /** Register our order id on UrbanPiper's order (External Order Reference Update). */
    setOrderReference: (upOrderId: string | number, referenceId: string) =>
      call('PUT', `/external/api/v1/orders/${id(upOrderId)}/`, { reference_id: String(referenceId) }, 'orderRef'),

    // Webhooks (5 calls a minute). There is no DELETE in the docs: a webhook is turned off with
    // PUT active false.
    createWebhook: (body: any) => call('POST', '/external/api/v1/webhooks/', body, 'webhooks', { retryServer: false }),
    listWebhooks: () => call('GET', '/external/api/v1/webhooks/', undefined, 'webhooks'),
    getWebhook: (webhookId: string | number) => call('GET', `/external/api/v1/webhooks/${id(webhookId)}/`, undefined, 'webhooks'),
    updateWebhook: (webhookId: string | number, body: any) => call('PUT', `/external/api/v1/webhooks/${id(webhookId)}/`, body, 'webhooks'),
    deactivateWebhook: (webhookId: string | number, current: any) =>
      call('PUT', `/external/api/v1/webhooks/${id(webhookId)}/`, { ...(current || {}), active: false }, 'webhooks'),

    // Replay missed order_placed webhooks (2 calls an hour, 24 hours at most, never repeated here)
    retryOrderWebhooks: (body: { event_type: number; start_time: number; end_time: number }) =>
      call('POST', '/external/api/v1/webhooks/retry/', body, 'webhookRetry', { retryServer: false, retry429: false }),
  };
}

export type UrbanPiperClient = ReturnType<typeof createUrbanPiperClient>;

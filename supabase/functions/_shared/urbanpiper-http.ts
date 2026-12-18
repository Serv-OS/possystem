// supabase/functions/_shared/urbanpiper-http.ts
//
// The HTTP bits every urbanpiper-* edge function shares: CORS, JSON answers, the environment, the
// service role client and the background task runner. Kept apart from urbanpiper-sync.ts so the
// shared logic stays free of Deno globals and remote imports.

export const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

export const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });

/** Read an environment variable (Deno in the edge runtime). */
export const env = (name: string): string | undefined => {
  try { return (globalThis as any).Deno?.env?.get(name) ?? undefined; } catch { return undefined; }
};

/** Run work after the answer has gone (EdgeRuntime.waitUntil); never throws into the caller. */
export function background(p: Promise<unknown>) {
  const safe = p.catch((e) => console.warn('[urbanpiper] background work failed:', e instanceof Error ? e.message : e));
  const rt = (globalThis as any).EdgeRuntime;
  if (rt && typeof rt.waitUntil === 'function') rt.waitUntil(safe);
  return safe;
}

/** The ops location id a body names. */
export const bodyLocation = (body: any) => String(body?.ops_location_id || body?.location_id || '').trim();

/** An error as an answer: a plain sentence for the screen (UpUserError carries its own status). */
export function errorAnswer(e: unknown, fallbackStatus = 500) {
  const status = (e as any)?.name === 'UpUserError' ? Number((e as any).status) || 400 : fallbackStatus;
  const msg = e instanceof Error ? e.message : String(e);
  return json({ ok: false, error: msg }, status);
}

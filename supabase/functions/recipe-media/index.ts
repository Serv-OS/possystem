// supabase/functions/recipe-media/index.ts
// MARKER 5.12.317 recipe-media
//
// The photos and videos on a recipe's steps (20270202a). The bucket is private and no login can reach it;
// this function hands out links, and the DATABASE decides who gets one, asked as the CALLER (their own
// token), never as the service role:
//   links   { location_id, menu_item_id? | recipe_id? }  stock_recipe_card: a login that reaches the site, or
//                                                        a POS, kitchen screen or Manager app at its own site
//           { recipe_id }                                stock_recipe_detail: the recipe page in Back Office
//           answers { ok, urls: { path: link } } for exactly the files on that recipe's steps, 2 hours each
//   upload  { recipe_id, ext }                           stock_recipe_media_path: who may change the recipe
//           answers { ok, path, token } for one new file, written straight to storage
// The service role is used only to sign a path the database has just given this caller.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const URL_ = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const ANON = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const BUCKET = 'recipe-media';
const LINK_SECONDS = 7200;
const FILE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:jpg|png|webp|mp4|mov|webm)$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const uuid = (v: unknown) => (typeof v === 'string' && UUID.test(v) ? v : null);
const opts = { auth: { autoRefreshToken: false, persistSession: false } };

const refusal = (error: any) => {
  const missing = /PGRST202|42883|could not find the function/i.test(`${error?.code || ''} ${error?.message || ''}`);
  return json({ ok: false, error: missing ? 'Photos and videos need a database update first (20270202a).' : (error?.message || 'Not allowed.') }, missing ? 503 : 403);
};

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false, error: 'POST only' }, 405);
  try {
    const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
    if (!token || token === ANON || token === SERVICE_ROLE) return json({ ok: false, error: 'Sign in first.' }, 401);
    const body: any = await req.json().catch(() => ({}));
    const caller = createClient(URL_, ANON, { ...opts, global: { headers: { Authorization: `Bearer ${token}` } } });
    const admin = createClient(URL_, SERVICE_ROLE, opts);
    const recipe = uuid(body?.recipe_id);

    if (body?.action === 'upload') {
      if (!recipe) return json({ ok: false, error: 'Which recipe?' }, 400);
      const { data: path, error } = await caller.rpc('stock_recipe_media_path', { p_recipe: recipe, p_ext: String(body.ext || '').toLowerCase() });
      if (error) return refusal(error);
      if (typeof path !== 'string' || !FILE.test(path)) return json({ ok: false, error: 'No place for that file.' }, 500);
      const { data, error: e2 } = await admin.storage.from(BUCKET).createSignedUploadUrl(path);
      if (e2 || !data?.token) throw new Error(e2?.message || 'no upload link');
      return json({ ok: true, path, token: data.token });
    }

    if (body?.action === 'links') {
      const loc = uuid(body.location_id);
      const menu = typeof body.menu_item_id === 'string' && body.menu_item_id ? body.menu_item_id : null;
      if (!recipe && !(loc && menu)) return json({ ok: false, error: 'Which recipe?' }, 400);
      const { data, error } = loc
        ? await caller.rpc('stock_recipe_card', { p_loc: loc, p_menu_item_id: menu, p_recipe: recipe })
        : await caller.rpc('stock_recipe_detail', { p_recipe: recipe });
      if (error) return refusal(error);
      const steps = loc ? (data as any)?.steps : (data as any)?.recipe?.steps;
      const paths = [...new Set((Array.isArray(steps) ? steps : []).map((s: any) => s?.media?.path).filter((p: unknown): p is string => typeof p === 'string' && FILE.test(p)))];
      const urls: Record<string, string> = {};
      if (paths.length) {
        const { data: signed, error: e2 } = await admin.storage.from(BUCKET).createSignedUrls(paths, LINK_SECONDS);
        if (e2) throw new Error(e2.message);
        for (const x of signed || []) if (x?.path && x.signedUrl && !x.error) urls[x.path] = x.signedUrl;
      }
      return json({ ok: true, urls });
    }
    return json({ ok: false, error: 'unknown action' }, 400);
  } catch (e) {
    console.error('[recipe-media]', (e as Error)?.message ?? e);
    return json({ ok: false, error: 'The photos and videos are not available right now. Try again.' }, 500);
  }
});

// supabase/functions/marketing-segments/index.ts
//
// Slice 3 — back-office segmentation. Auth mirrors marketing-admin (BO user w/ location access or
// super_admin; service-role bearer for internal/cron). Segments are org-scoped; membership for
// dynamic segments is computed on demand via the injection-safe marketing_resolve_segment() RPC over
// the customer_rfm view (RFM already materialised in customer_locations). Actions:
//   list_segments    { ops_location_id }                          → saved segments + prebuilt catalogue
//   save_segment     { ops_location_id, segment:{...} }           → upsert (recomputes member_count)
//   delete_segment   { ops_location_id, id }
//   preview_segment  { ops_location_id, definition, sample? }     → { count, sample:[customers] }
//   resolve_segment  { ops_location_id, id? | definition, limit? }→ { customer_ids:[...] }   (slice 4)
//   menu_catalogue   { ops_location_id }                          → { items:[{label, ids}], categories:[{label, ids}], venues, tiers, programs }  (5.12.67)
//   venues           { ops_location_id }                          → { venues:[{id, name}] }  (5.12.68: the organisation's sites, for the venue rules and site scope pickers)

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { PREBUILT } from '../_shared/segments-prebuilt.ts';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { resolveAudience } from '../_shared/segmentAudience.ts';
import { withSiteScope } from '../_shared/venueScope.js';
import { scopeForOrg } from '../_shared/orgVenues.ts';
import { companyLoyalty } from '../_shared/loyaltyMergeRead.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const opsAdmin = createClient(Deno.env.get('SUPABASE_URL') ?? '', SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

// Prebuilt audience catalogue is shared with the campaign/workflow pickers (see _shared/segments-prebuilt.ts).
const SEGMENT_FIELDS = ['name', 'description', 'kind', 'prebuilt_key', 'definition', 'active'];

import { isVenueWriter } from '../_shared/venueWriter.js';

async function authed(req: Request, opsLocationId: string): Promise<boolean> {
  const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim();
  if (!token) return false;
  if (token === SERVICE_ROLE) return true;
  const { data: { user } } = await opsAdmin.auth.getUser(token);
  if (!user) return false;
  // One rule, shared with the database (migration 20260921u): a link row, a super
  // admin, or an owner acting inside their own organisation.
  return await isVenueWriter(opsAdmin, user, opsLocationId);
}
async function orgFor(opsLocationId: string): Promise<string | null> {
  const { data } = await opsAdmin.from('locations').select('org_id').eq('id', opsLocationId).maybeSingle();
  return data?.org_id ?? null;
}

// 6 Nov 2026 (5.12.67): one shared resolver (loyalty rules decided on the Platform, groups and item
// rules on Ops, paged past the 1,000 row cap) for every caller. See _shared/segmentAudience.ts.
const resolveIds = (org_id: string, definition: any, limit?: number) => resolveAudience(opsAdmin, org_id, definition ?? { match: 'all', rules: [] }, limit ?? null);

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any; try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const action = String(body?.action ?? '').trim();
  const ops = String(body?.ops_location_id ?? '').trim();
  if (!action || !ops) return json({ error: 'action and ops_location_id required' }, 400);
  if (!(await authed(req, ops))) return json({ error: 'no access to this location' }, 403);
  const org_id = await orgFor(ops);
  if (!org_id) return json({ error: 'location not provisioned (no org)' }, 400);

  // 5.12.67: what the rule builder's pickers show. Items and categories across EVERY venue of the
  // organisation, grouped by name, so "Pizza" is one choice whose ids cover each site's own row (the
  // multi site menu publishes a product into each venue under that venue's id). Sizes (child rows)
  // are folded into their product: the resolver matches a size line by parent_id.
  if (action === 'menu_catalogue') {
    const { data: locs } = await opsAdmin.from('locations').select('id, name').eq('org_id', org_id).limit(100);
    const locIds = (locs ?? []).map((l: any) => l.id);
    const items: Map<string, { label: string; ids: string[]; venues: Set<string> }> = new Map();
    const cats: Map<string, { label: string; ids: string[]; venues: Set<string> }> = new Map();
    if (locIds.length) {
      const PAGE = 1000;
      for (let from = 0; ; from += PAGE) {
        const { data } = await opsAdmin.from('menu_items').select('id, name, location_id, parent_id, archived').in('location_id', locIds).eq('archived', false).order('id').range(from, from + PAGE - 1);
        const rows = data ?? [];
        for (const r of rows as any[]) {
          if (r.parent_id) continue;                       // a size: folded into its product
          const key = String(r.name || '').trim().toLowerCase();
          if (!key) continue;
          const e = items.get(key) || { label: String(r.name).trim(), ids: [], venues: new Set<string>() };
          e.ids.push(r.id); e.venues.add(r.location_id); items.set(key, e);
        }
        if (rows.length < PAGE) break;
      }
      const { data: cs } = await opsAdmin.from('menu_categories').select('id, label, location_id').in('location_id', locIds).limit(2000);
      for (const r of (cs ?? []) as any[]) {
        const key = String(r.label || '').trim().toLowerCase();
        if (!key) continue;
        const e = cats.get(key) || { label: String(r.label).trim(), ids: [], venues: new Set<string>() };
        e.ids.push(r.id); e.venues.add(r.location_id); cats.set(key, e);
      }
    }
    const pack = (m: Map<string, { label: string; ids: string[]; venues: Set<string> }>) =>
      [...m.values()].map((e) => ({ label: e.label, ids: e.ids, venues: e.venues.size })).sort((a, b) => a.label.localeCompare(b.label));
    // tiers and stamp programs, for the loyalty rules' pickers (blank when the company runs no loyalty)
    let tiers: any[] = [], programs: any[] = [];
    try { const co = await companyLoyalty(opsAdmin, org_id); tiers = co?.tiers ?? []; programs = (co?.programs ?? []).map((p: any) => ({ id: p.id, name: p.name, stamps_required: p.stamps_required })); } catch { /* blank */ }
    return json({ items: pack(items), categories: pack(cats), venues: locs ?? [], tiers, programs });
  }

  if (action === 'venues') {
    const { data: locs } = await opsAdmin.from('locations').select('id, name').eq('org_id', org_id).order('name').limit(200);
    return json({ venues: locs ?? [] });
  }

  // ── 5.12.271: HAND PICKED PEOPLE (segment_members, migration 20270117a) ──────────────────────
  //   customer_search { q }                 → { customers:[{id, name, phone, email}] } (this org, 10 at most)
  //   members         { id }                → { members:[{customer_id, name, phone, email, added_at, source}] }
  //   member_add      { id, customer_id }   → { ok }
  //   member_remove   { id, customer_id }   → { ok }  (their automatic offer codes for this segment stop working at once)
  if (action === 'customer_search') {
    const q = String(body.q ?? '').trim().slice(0, 80);
    if (q.length < 2) return json({ customers: [] });
    const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const digits = q.replace(/[^0-9]/g, '');
    const cols = 'id, name, first_name, last_name, phone, email';
    const base = () => opsAdmin.from('customers').select(cols).eq('org_id', org_id).is('deleted_at', null).limit(10);
    const found = new Map<string, any>();
    for (const run of [base().ilike('name', like), base().ilike('email', like), ...(digits.length >= 3 ? [base().ilike('phone', `%${digits}%`)] : [])]) {
      const { data } = await run;
      for (const c of (data ?? []) as any[]) if (found.size < 10) found.set(c.id, c);
    }
    return json({ customers: [...found.values()].map((c) => ({ id: c.id, name: c.name || [c.first_name, c.last_name].filter(Boolean).join(' ') || '(no name)', phone: c.phone || null, email: c.email || null })) });
  }

  if (action === 'members' || action === 'member_add' || action === 'member_remove') {
    const id = String(body.id ?? '').trim();
    if (!id) return json({ error: 'id required' }, 400);
    const { data: seg } = await opsAdmin.from('segments').select('id').eq('id', id).eq('org_id', org_id).maybeSingle();
    if (!seg) return json({ error: 'Save the segment first, then add people to it.' }, 404);

    if (action === 'members') {
      const { data: rows, error } = await opsAdmin.from('segment_members').select('customer_id, added_at, source').eq('org_id', org_id).eq('segment_id', id).order('added_at', { ascending: false }).limit(1000);
      if (error) return json({ error: /segment_members/.test(error.message) ? 'This needs the database update 20270117a (segment offers).' : error.message }, 500);
      const ids = (rows ?? []).map((r: any) => r.customer_id);
      const byId = new Map<string, any>();
      for (let i = 0; i < ids.length; i += 200) {
        const { data: cs } = await opsAdmin.from('customers').select('id, name, first_name, last_name, phone, email, deleted_at').in('id', ids.slice(i, i + 200));
        for (const c of (cs ?? []) as any[]) byId.set(c.id, c);
      }
      return json({ members: (rows ?? []).map((r: any) => {
        const c = byId.get(r.customer_id) || {};
        return { customer_id: r.customer_id, name: c.name || [c.first_name, c.last_name].filter(Boolean).join(' ') || '(no name)', phone: c.phone || null, email: c.email || null, gone: !byId.has(r.customer_id) || !!c.deleted_at, added_at: r.added_at, source: r.source };
      }) });
    }

    const customerId = String(body.customer_id ?? '').trim();
    if (!customerId) return json({ error: 'customer_id required' }, 400);
    const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim();
    let userId: string | null = null;
    if (token && token !== SERVICE_ROLE) { try { userId = (await opsAdmin.auth.getUser(token)).data.user?.id ?? null; } catch { /* unknown */ } }

    if (action === 'member_add') {
      const { data: cust } = await opsAdmin.from('customers').select('id').eq('id', customerId).eq('org_id', org_id).is('deleted_at', null).maybeSingle();
      if (!cust) return json({ error: 'That customer is not in this organisation.' }, 404);
      const { error } = await opsAdmin.from('segment_members').upsert({ segment_id: id, customer_id: customerId, org_id, source: 'manual', added_by: userId }, { onConflict: 'segment_id,customer_id', ignoreDuplicates: true });
      if (error) return json({ error: /segment_members/.test(error.message) ? 'This needs the database update 20270117a (segment offers).' : error.message }, 500);
      return json({ ok: true });
    }

    const { error } = await opsAdmin.from('segment_members').delete().eq('org_id', org_id).eq('segment_id', id).eq('customer_id', customerId);
    if (error) return json({ error: error.message }, 500);
    // Their own codes for offers given to this segment stop now (the till and the online checks
    // also ask again each time; this closes the gap for a code already in someone's hands).
    try {
      const { data: offs } = await opsAdmin.from('offers').select('id').eq('org_id', org_id).eq('auto_segment_id', id);
      const offerIds = (offs ?? []).map((o: any) => o.id);
      if (offerIds.length) await opsAdmin.from('promo_codes').update({ status: 'voided', voided_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('org_id', org_id).eq('customer_id', customerId).in('offer_id', offerIds).neq('status', 'voided');
    } catch (e) { console.error('[segments] could not stop codes on removal:', (e as Error)?.message || e); }
    return json({ ok: true });
  }

  if (action === 'list_segments') {
    const { data } = await opsAdmin.from('segments').select('*').eq('org_id', org_id).order('created_at', { ascending: false });
    return json({ segments: data ?? [], prebuilt: PREBUILT });
  }

  if (action === 'save_segment') {
    const incoming = body.segment || {};
    const row: Record<string, unknown> = { org_id, updated_at: new Date().toISOString() };
    for (const k of SEGMENT_FIELDS) if (k in incoming) row[k] = incoming[k];
    if (incoming.id) row.id = incoming.id;
    if (!row.name) return json({ error: 'name required' }, 400);
    // recompute cached member_count at save time (advisory; live count via preview)
    try { row.member_count = (await resolveIds(org_id, row.definition)).length; row.last_computed_at = new Date().toISOString(); } catch (_e) { /* leave null */ }
    const { data, error } = await opsAdmin.from('segments').upsert(row, { onConflict: 'id' }).select('*').maybeSingle();
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true, segment: data });
  }

  if (action === 'delete_segment') {
    const id = String(body.id ?? '').trim();
    if (!id) return json({ error: 'id required' }, 400);
    // 5.12.271: a segment that gives an offer automatically is not deleted from under it (the
    // offer would quietly turn into an ordinary one). Before migration 20270117a the read fails
    // and the delete goes ahead as it always did.
    const { data: tied } = await opsAdmin.from('offers').select('name').eq('org_id', org_id).eq('auto_segment_id', id).limit(3);
    if (tied?.length) return json({ error: `This segment gives an offer automatically (${tied.map((o: any) => o.name).join(', ')}). In Promotions, set that offer to "No: people need a code" or pick another segment, then delete this one.` }, 409);
    const { error } = await opsAdmin.from('segments').delete().eq('id', id).eq('org_id', org_id);
    if (error) return json({ error: error.message }, 500);
    return json({ ok: true });
  }

  if (action === 'preview_segment') {
    let def = body.definition;
    if (!def && body.id) { const { data } = await opsAdmin.from('segments').select('definition').eq('id', String(body.id)).eq('org_id', org_id).maybeSingle(); def = data?.definition; }
    // 5.12.69: the Sites control on the page: count the audience at these venues only (one more rule
    // through the same resolver, never a second path). A foreign list or a failed check is an error,
    // never a quiet company wide number under a site's name.
    if (Array.isArray(body.location_ids) && body.location_ids.length) {
      const sc = await scopeForOrg(opsAdmin, org_id, body.location_ids);
      if (!sc.ok) return json({ error: sc.error }, sc.status);
      if (def) def = withSiteScope(def, sc.ids);   // no audience stays no audience (0), never 'everyone who visited'
    }
    let ids: string[];
    try { ids = await resolveIds(org_id, def); } catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
    const sampleN = Math.min(Number(body.sample) || 8, 50);
    let sample: any[] = [];
    if (ids.length) {
      const { data } = await opsAdmin.from('customers').select('id, first_name, last_name, name, email, phone, birthday, marketing_opt_in').in('id', ids.slice(0, sampleN));
      sample = data ?? [];
    }
    return json({ count: ids.length, sample });
  }

  if (action === 'resolve_segment') {
    let def = body.definition;
    if (!def && body.id) { const { data } = await opsAdmin.from('segments').select('definition').eq('id', String(body.id)).eq('org_id', org_id).maybeSingle(); def = data?.definition; }
    try { const ids = await resolveIds(org_id, def, Number(body.limit) || undefined); return json({ customer_ids: ids, count: ids.length }); }
    catch (e) { return json({ error: e instanceof Error ? e.message : String(e) }, 400); }
  }

  return json({ error: 'unknown action' }, 400);
});

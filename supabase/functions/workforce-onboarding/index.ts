// supabase/functions/workforce-onboarding
//
// Candidate-facing contract signing for the Workforce onboarding flow. The
// candidate is NOT a logged-in user — access is gated by an unguessable token
// stored on the onboarding record (meta.signToken). Runs as service-role.
//
// Actions { action, token, name? }:
//   sign.get     → offer + contract details + a short-lived signed URL
//   sign.submit  → record the typed-name signature (name, timestamp, IP) and
//                  mark the contract onboarding step complete (idempotent)
//   offer.accept → record the candidate's acceptance of the offer letter
//                  (timestamp + IP; idempotent)
//
// 5.12.350: when they accept or sign, a PDF copy is kept on their file (Signed offer letter / Signed
// contract in their documents), openable any time. A Back Office login can also ask for the copy:
//   copy.save { onboarding_id, kind } with the login's own token: only for a case their login can see.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { contractPathFor } from '../_shared/docPaths.js';
import { saveSignedCopy } from '../_shared/signedCopy.ts';
import { secondStepRefusal } from '../_shared/second-step.ts';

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

async function findByToken(token: string) {
  const { data } = await admin.from('wf_onboarding').select('*').eq('meta->>signToken', token).maybeSingle();
  return data;
}

/** The signed copy, kept when they sign. Made AFTER the answer goes back (EdgeRuntime.waitUntil), so a big
 *  uploaded contract can never make the signing page show an error. A failure is logged, and Back Office
 *  makes the copy when the manager presses Signed copy. */
function keepCopy(onb: any, kind: 'offer' | 'contract'): void {
  const p = saveSignedCopy(admin, onb, kind).then(() => undefined)
    .catch((e) => console.warn('[workforce-onboarding] signed copy', kind, onb?.id, String((e as Error)?.message || e)));
  const rt = (globalThis as any).EdgeRuntime;
  if (rt && typeof rt.waitUntil === 'function') rt.waitUntil(p);
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);

  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const { action, token } = body;

  // 5.12.350: Back Office asks for the signed copy (cases signed before copies were kept, or an offer a
  // manager marked as accepted). The case is read with the caller's own login, so only a case at a site
  // they can open is found.
  if (action === 'copy.save') {
    const kind = body.kind === 'offer' ? 'offer' : body.kind === 'contract' ? 'contract' : null;
    const auth = req.headers.get('Authorization') || '';
    if (!kind || !body.onboarding_id) return json({ ok: false, error: 'onboarding_id and kind required' }, 400);
    const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock;   // docs/SECOND_STEP.md
    if (!/^Bearer\s+\S+/.test(auth)) return json({ ok: false, error: 'Sign in again' }, 401);
    const asUser = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_ANON_KEY') ?? '',
      { global: { headers: { Authorization: auth } }, auth: { autoRefreshToken: false, persistSession: false } });
    const { data: who } = await asUser.auth.getUser();
    if (!who?.user) return json({ ok: false, error: 'Sign in again' }, 401);
    const { data: seen } = await asUser.from('wf_onboarding').select('id').eq('id', String(body.onboarding_id)).maybeSingle();
    if (!seen) return json({ ok: false, error: 'Onboarding not found' }, 404);
    const { data: c } = await admin.from('wf_onboarding').select('*').eq('id', seen.id).maybeSingle();
    if (!c) return json({ ok: false, error: 'Onboarding not found' }, 404);
    try {
      const r = await saveSignedCopy(admin, c, kind);
      if (!r.path) return json({ ok: false, error: kind === 'offer' ? 'There is no accepted offer letter to keep.' : 'There is no signed contract to keep.' });
      return json({ ok: true, path: r.path });
    } catch (e) { return json({ ok: false, error: String((e as Error)?.message || e) }, 500); }
  }

  if (!action || !token) return json({ error: 'action and token required' }, 400);

  const onb = await findByToken(String(token));
  if (!onb) return json({ ok: false, error: 'This signing link is invalid or has expired.' });
  const meta = onb.meta || {};

  try {
    if (action === 'sign.get') {
      const [{ data: staff }, { data: loc }] = await Promise.all([
        admin.from('wf_staff').select('name, role_key').eq('id', onb.staff_id).maybeSingle(),
        admin.from('locations').select('name, currency').eq('id', onb.location_id).maybeSingle(),
      ]);
      let contractUrl: string | null = null;
      // 5.12.349: only this case's own uploaded contract, never another file the path was pointed at.
      const contractPath = contractPathFor(meta.contractPath, onb.location_id, onb.staff_id);
      if (contractPath) {
        const { data: signed } = await admin.storage.from('wf-documents').createSignedUrl(contractPath, 600);
        contractUrl = signed?.signedUrl ?? null;
      }
      return json({
        ok: true,
        staffName: staff?.name ?? 'there',
        position: onb.role_key || staff?.role_key || '',
        businessName: loc?.name ?? 'the team',
        currency: loc?.currency ?? null,   // 5.12.311: the page writes its dates the venue's way
        contractUrl,
        contractHtml: meta.contractHtml ?? null,
        signed: !!meta.signature,
        signature: meta.signature ?? null,
        offerHtml: meta.offerHtml ?? null,
        offerAccepted: meta.offerAccepted ?? null,
      });
    }

    if (action === 'offer.accept') {
      if (meta.offerAccepted) return json({ ok: true, alreadyAccepted: true, offerAccepted: meta.offerAccepted });
      const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || null;
      const offerAccepted = { acceptedAt: new Date().toISOString(), ip, via: 'link' };
      const steps = Array.isArray(onb.steps) ? onb.steps.map((s: any) => s.key === 'offer' ? { ...s, status: 'complete', completedAt: offerAccepted.acceptedAt } : s) : onb.steps;
      const { error } = await admin.from('wf_onboarding')
        .update({ meta: { ...meta, offerAccepted }, steps }).eq('id', onb.id);
      if (error) return json({ error: error.message }, 500);
      keepCopy({ ...onb, meta: { ...meta, offerAccepted } }, 'offer');
      return json({ ok: true, offerAccepted });
    }

    if (action === 'sign.submit') {
      const name = String(body.name || '').trim();
      if (name.length < 2) return json({ ok: false, error: 'Please type your full name to sign.' });
      if (meta.signature) return json({ ok: true, alreadySigned: true, signature: meta.signature });
      const ip = (req.headers.get('x-forwarded-for') || '').split(',')[0].trim() || null;
      const signature = { name, signedAt: new Date().toISOString(), ip };
      const steps = Array.isArray(onb.steps) ? onb.steps.map((s: any) => s.key === 'contract' ? { ...s, status: 'complete', completedAt: signature.signedAt } : s) : onb.steps;
      const { error } = await admin.from('wf_onboarding')
        .update({ meta: { ...meta, signature }, steps }).eq('id', onb.id);
      if (error) return json({ error: error.message }, 500);
      keepCopy({ ...onb, meta: { ...meta, signature } }, 'contract');
      return json({ ok: true, signature });
    }

    return json({ error: `unknown action "${action}"` }, 400);
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});

// supabase/functions/workforce-exit
//
// 5.12.220 (HR feedback, 5 Dec 2026): exit surveys. Rules and words live in _shared/exitSurvey.js.
//
// Actions { action, ... }:
//   get     { token }               PUBLIC. The leaver's survey page: their first name, the venue, and
//                                    whether it can still be answered.
//   submit  { token, answers }      PUBLIC. Saves the answers once, then emails them to the owner (and
//                                    managers when the site chooses, and any head office emails).
//   send    { staff_id, auto? }     BACK OFFICE (owner, admin or manager of the site). Sends a leaver
//                                    the survey: email, text and app push. auto: true is the call made
//                                    straight after archiving, and does nothing when the site has
//                                    exit surveys switched off. Sending again refreshes the same link.
//   list    { location_id }         BACK OFFICE. Every survey at the site. Answers and the summary only
//                                    for logins allowed to read them (owners always; managers when the
//                                    site ticks it).
//
// The public page has nothing but the link: the token is 64 random hex characters, stored hashed.

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { cleanAnswers, exitSurveyCfg, answerRecipients, canReadAnswers, surveyState, exitSummary, inviteMessages, answersEmail, EXIT_LINK_DAYS } from '../_shared/exitSurvey.js';
import { notifyStaff } from '../_shared/staffNotify.ts';
import { localeDateString } from '../_shared/venueDates.js';
import { venueText } from '../_shared/venueWords.js';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const APP_BASE = (Deno.env.get('PUBLIC_APP_BASE') ?? 'https://app.serv-os.app').replace(/\/+$/, '');
const admin = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });

async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(d)).map((b) => b.toString(16).padStart(2, '0')).join('');
}
const newToken = () => { const b = new Uint8Array(32); crypto.getRandomValues(b); return Array.from(b).map((x) => x.toString(16).padStart(2, '0')).join(''); };
const TOKEN_RE = /^[a-f0-9]{64}$/;

/** The Back Office caller, if they are an owner, admin or manager at the site (or ServOS support). */
async function caller(req: Request, locationId: string): Promise<{ ok: boolean; id?: string; name?: string; role?: string }> {
  const jwt = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!jwt || !locationId) return { ok: false };
  const { data, error } = await admin.auth.getUser(jwt);
  if (error || !data?.user || (data.user as any).is_anonymous) return { ok: false };
  const uid = data.user.id;
  const { data: prof } = await admin.from('user_profiles').select('role, full_name, email').eq('id', uid).maybeSingle();
  const name = prof?.full_name || prof?.email || 'Manager';
  if (prof?.role === 'super_admin') return { ok: true, id: uid, name, role: 'super_admin' };
  const { data: ul } = await admin.from('user_locations').select('role').eq('user_id', uid).eq('location_id', locationId).limit(1);
  if (!ul?.length) return { ok: false };
  const siteRole = String(ul[0].role || '').toLowerCase();
  if (!['owner', 'admin', 'manager'].includes(siteRole)) return { ok: false };
  // The profile role decides owner or manager (most owners have a 'manager' row at each site).
  const role = ['owner', 'admin'].includes(String(prof?.role || '').toLowerCase()) || siteRole === 'owner' ? 'owner' : 'manager';
  return { ok: true, id: uid, name, role };
}

async function venueOf(locationId: string) {
  const { data } = await admin.from('locations').select('id, name, currency, org_id').eq('id', locationId).maybeSingle();
  return data;
}
async function cfgOf(locationId: string) {
  const { data } = await admin.from('wf_venue_settings').select('settings').eq('location_id', locationId).maybeSingle();
  return exitSurveyCfg(data?.settings || null);
}

async function sendEmail(locationId: string, to: string, msg: { subject: string; html: string; text: string }): Promise<boolean> {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/send-receipt`, {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${SERVICE_ROLE}` },
      body: JSON.stringify({ location_id: locationId, to, subject: msg.subject, html: msg.html, text: msg.text }),
    });
    return res.ok;
  } catch { return false; }
}

const dayText = (iso: string | null, currency: string | null = null) => {
  if (!iso) return '';
  const d = new Date(`${String(iso).slice(0, 10)}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? '' : localeDateString(d, { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }, currency as string);
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: Record<string, any>;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const action = String(body?.action || '');

  try {
    // ── PUBLIC: the survey page ────────────────────────────────────────────────────────────────────
    if (action === 'get' || action === 'submit') {
      const token = String(body.token || '');
      if (!TOKEN_RE.test(token)) return json({ ok: true, state: 'missing' });
      const { data: row } = await admin.from('wf_exit_surveys').select('*').eq('token_hash', await sha256(token)).maybeSingle();
      if (!row) return json({ ok: true, state: 'missing' });
      const [{ data: staff }, venue] = await Promise.all([
        admin.from('wf_staff').select('id, name, leaver_date').eq('id', row.staff_id).maybeSingle(),
        venueOf(row.location_id),
      ]);
      const state = surveyState(row);
      const firstName = String(staff?.name || '').trim().split(/\s+/)[0] || '';
      if (action === 'get') return json({ ok: true, state, firstName, venueName: venue?.name || '', currency: venue?.currency || null });

      if (state !== 'sent') return json({ ok: false, state, error: state === 'answered' ? 'This survey has already been answered. Thank you.' : 'This link has expired.' }, 409);
      const checked = cleanAnswers(body.answers);
      if (!checked.ok) return json({ ok: false, error: checked.error }, 400);
      // Only an unanswered row is written, so two taps can never save twice.
      const { data: saved, error } = await admin.from('wf_exit_surveys')
        .update({ completed_at: new Date().toISOString(), answers: checked.answers })
        .eq('id', row.id).is('completed_at', null).select('id').maybeSingle();
      if (error) return json({ ok: false, error: 'Your answers could not be saved. Please try again.' }, 500);
      if (!saved) return json({ ok: false, state: 'answered', error: 'This survey has already been answered. Thank you.' }, 409);

      // Tell the owner (and the others the site chose). Never fails the leaver's submit.
      let emailed = 0;
      try {
        const cfg = await cfgOf(row.location_id);
        const { data: links } = await admin.from('user_locations').select('user_id').eq('location_id', row.location_id).limit(200);
        const ids = (links || []).map((l: any) => l.user_id);
        const { data: profs } = ids.length ? await admin.from('user_profiles').select('email, role').in('id', ids) : { data: [] };
        const to = answerRecipients(profs || [], cfg);
        const msg = answersEmail({ name: staff?.name || venueText('A [[leaver]]', venue?.currency || null), venueName: venue?.name || '', leftOn: dayText(staff?.leaver_date || null, venue?.currency || null), answers: checked.answers, boUrl: APP_BASE, venue: venue?.currency || null });
        const sent = await Promise.all(to.map((e) => sendEmail(row.location_id, e, msg)));
        emailed = sent.filter(Boolean).length;
      } catch (e) { console.warn('[workforce-exit] answers email:', (e as Error)?.message); }
      return json({ ok: true, state: 'answered', emailed });
    }

    // ── BACK OFFICE: send the survey to a leaver ──────────────────────────────────────────────────
    if (action === 'send') {
      const { data: staff } = await admin.from('wf_staff').select('id, name, email, mobile, status, location_id, org_id').eq('id', String(body.staff_id || '')).maybeSingle();
      if (!staff) return json({ error: 'Team member not found' }, 404);
      const who = await caller(req, staff.location_id);
      if (!who.ok) return json({ error: 'Only an owner or manager of this site can send an exit survey' }, 403);
      const cfg = await cfgOf(staff.location_id);
      if (body.auto && !cfg.enabled) return json({ ok: true, skipped: 'off' });
      if (staff.status !== 'leaver') return json({ error: 'An exit survey can only be sent to someone who has left' }, 409);
      if (!staff.email && !staff.mobile) return json({ ok: true, skipped: 'no_contact' });

      const { data: answered } = await admin.from('wf_exit_surveys').select('id').eq('staff_id', staff.id).not('completed_at', 'is', null).limit(1);
      if (answered?.length) return json({ ok: true, skipped: 'answered' });

      const token = newToken();
      const fields = { token_hash: await sha256(token), sent_at: new Date().toISOString(), expires_at: new Date(Date.now() + EXIT_LINK_DAYS * 86400000).toISOString(), sent_by: who.name || null };
      const { data: open } = await admin.from('wf_exit_surveys').select('id').eq('staff_id', staff.id).is('completed_at', null).maybeSingle();
      const write = open
        ? await admin.from('wf_exit_surveys').update(fields).eq('id', open.id).select('id').single()
        : await admin.from('wf_exit_surveys').insert({ ...fields, org_id: staff.org_id || null, location_id: staff.location_id, staff_id: staff.id }).select('id').single();
      if (write.error) {
        const missing = /relation .*wf_exit_surveys.* does not exist|wf_exit_surveys/i.test(write.error.message || '') && /exist/i.test(write.error.message || '');
        return json({ error: missing ? 'Exit surveys need a database update first (20270106a_OPS_wf_exit_surveys.sql).' : write.error.message }, 500);
      }

      const venue = await venueOf(staff.location_id);
      const url = `${APP_BASE}/exit/${token}`;
      const msg = inviteMessages({ name: staff.name, venueName: venue?.name || '', url });
      const via: string[] = [];
      if (staff.email && await sendEmail(staff.location_id, staff.email, msg)) via.push('email');
      if (staff.mobile && venue) {
        const r = await notifyStaff({ id: venue.id, name: venue.name, currency: venue.currency }, [{ id: staff.id, name: staff.name, mobile: staff.mobile }], msg.sms, { type: 'exit_survey', ref: write.data.id, limit: 1 });
        if (r.sent > 0) via.push('text');
      }
      await admin.from('wf_exit_surveys').update({ sent_via: via }).eq('id', write.data.id);
      return json({ ok: true, via, resent: !!open });
    }

    // ── BACK OFFICE: the site's surveys ──────────────────────────────────────────────────────────
    if (action === 'list') {
      const locationId = String(body.location_id || '');
      const who = await caller(req, locationId);
      if (!who.ok) return json({ error: 'Only an owner or manager of this site can see exit surveys' }, 403);
      const cfg = await cfgOf(locationId);
      const read = canReadAnswers(who.role, cfg);
      const { data: rows, error } = await admin.from('wf_exit_surveys')
        .select('id, staff_id, sent_at, sent_via, sent_by, expires_at, completed_at, answers')
        .eq('location_id', locationId).order('sent_at', { ascending: false }).limit(1000);
      if (error) return json({ ok: true, needsSql: /exist/i.test(error.message || ''), canRead: read, surveys: [], summary: null });
      const surveys = (rows || []).map((r: any) => ({
        id: r.id, staffId: r.staff_id, sentAt: r.sent_at, sentVia: r.sent_via || [], sentBy: r.sent_by, expiresAt: r.expires_at,
        completedAt: r.completed_at, state: surveyState(r), answers: read ? (r.answers || null) : null,
      }));
      return json({ ok: true, canRead: read, surveys, summary: read ? exitSummary(rows || [], (await venueOf(locationId))?.currency || null) : null });
    }

    return json({ error: 'unknown action' }, 400);
  } catch (e) {
    console.error('[workforce-exit]', (e as Error)?.message || e);
    return json({ error: 'Something went wrong. Please try again.' }, 500);
  }
});

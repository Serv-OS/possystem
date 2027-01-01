// supabase/functions/_shared/staffNotify.ts
//
// v5.11.101: tell members of staff something about their shifts (an open shift is up, a shift was
// offered to them, a manager decided). Used by staff-portal and manager-approve.
//
// TODAY: a text message through send-sms (the same sender as rota publish texts), the number read
// with the VENUE's country (_shared/regionPack.js toE164: a US venue's 801 555 1234 is +1, never +44).
// A person with no usable mobile is skipped and counted, never an error.
//
// PUSH AS WELL (5.11.102, review decision S5): each person with the staff app on their phone
// (push_devices, through their chat profile) also gets an app push. The text still goes to everyone
// as before: an accepted push is not a seen push. The push runs beside the texts, is never awaited
// and is given at most PUSH_CAP_MS in all, so it can never slow a shift change down. sent counts
// texts, as before; pushed is not reported (it finishes after the answer).
//
// Never throws: a text that did not go is reported in the answer, and the shift change it is about
// has already happened.

// 5.12.357 (1 Jan 2027, from the Twilio bill): A TEXT ABOUT A SHIFT (the caller passes `shift`) follows
// the one a day rule in _shared/staffTextDigest.js. The app alert goes FIRST and is waited for (at most
// PUSH_CAP_MS): a person it reached gets no text. Everyone else is texted at once when the shift starts
// within 24 hours, else the line waits in wf_staff_text_queue for the 6pm text (staff-texts-digest). A
// US member of staff who has not turned texts on is named in `refused` and not texted (send-sms would
// refuse it too). If the waiting list cannot be written (the SQL has not run yet), the text goes now,
// as before. A text NOT about a shift (no `shift`: the exit survey) is sent exactly as before.
import { toE164, regionPack } from './regionPack.js';
import { sendPushMany, restRpc, type PushDevice } from './push.ts';
import { shiftStartMs, textNow } from './staffTextDigest.js';
import { newestChoices } from './staffTexts.js';
import { US_STAFF_TEXTS_ON, STAFF_NOT_ON_WORDS, STAFF_STOPPED_WORDS } from './usTexts.js';
import { SMS_FROM_US } from './smsSender.ts';

export type NotifyPerson = { id?: string; name?: string | null; mobile?: string | null };
export type Refused = { name: string; error: string };
export type NotifyResult = { sent: number; skipped: number; failed: number; pushed?: number; texted?: number; queued?: number; told?: number; refused?: Refused[]; toldIds?: string[] };
export type NotifyShift = { date: string; start?: string | null };
export type NotifyOpts = {
  type?: string; ref?: string | null; limit?: number;
  // 5.12.357: a text about a shift. shift: its date and start (the venue's clock). kind 'open' for an
  // open shift (left out of the 6pm text once it is taken), topic: only the newest line per topic is sent
  // (a request id, 'week:<monday>', 'open:<shift id>'), shiftId / requestId: what the 6pm check reads.
  shift?: NotifyShift | null; kind?: string | null; topic?: string | null; shiftId?: string | null; requestId?: string | null;
};

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const PUSH_CAP_MS = 3000;

async function sendOne(to: string, message: string, locationId: string, type: string, ref: string | null): Promise<boolean> {
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/send-sms`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${SERVICE_ROLE}` },
      body: JSON.stringify({ to, message, location_id: locationId, type, reference_id: ref }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Text each person the same message. venue: the locations row (currency, and country if one is
 * ever added) so numbers read the venue's way. At most `limit` texts (an open shift at a big venue
 * must not text 300 people).
 */
export async function notifyStaff(
  venue: { id: string; currency?: string | null; country?: string | null },
  people: NotifyPerson[],
  message: string,
  opts: NotifyOpts = {},
): Promise<NotifyResult> {
  const { type = 'rota_notification', ref = null, limit = 60 } = opts;
  if (opts.shift && opts.shift.date) return notifyAboutShift(venue, people, message, { ...opts, type, ref, limit });
  // MARKER 5.11.102 staffNotify notifyStaff push beside the text (review fix S5)
  const out: NotifyResult = { sent: 0, skipped: 0, failed: 0, pushed: 0, texted: 0 };
  const started = Date.now();
  const pushing = pushStaff((people || []).map((p) => p?.id).filter((x): x is string => typeof x === 'string'),
    { title: (venue as any)?.name || 'ServOS', body: message, data: { type } }).catch(() => new Set<string>());
  const seen = new Set<string>();
  const targets: string[] = [];
  for (const p of people || []) {
    const to = toE164(p?.mobile || '', { currency: venue.currency || 'GBP', country: venue.country || undefined });
    if (!to || seen.has(to)) { out.skipped++; continue; }
    seen.add(to);
    targets.push(to);
  }
  const results = await Promise.all(targets.slice(0, limit).map((to) => sendOne(to, message, venue.id, type, ref)));
  for (const r of results) { if (r) out.texted!++; else out.failed++; }
  out.skipped += Math.max(0, targets.length - limit);
  out.sent = out.texted!;
  // MARKER 5.11.102 staffNotify re-review fix R3: never awaited. The push finishes after the answer
  // (EdgeRuntime.waitUntil), at most PUSH_CAP_MS from the start, and never delays a text or the reply.
  const capped = Promise.race([pushing, new Promise<Set<string>>((r) => setTimeout(() => r(new Set()), Math.max(0, PUSH_CAP_MS - (Date.now() - started))))]);
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(capped); else capped.catch(() => {});
  return out;
}

// ── 5.12.357 A TEXT ABOUT A SHIFT: app first, now when it is soon, else the 6pm text ─────────────────
// MARKER 5.12.357 staffNotify notifyAboutShift
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REST_MS = 4000;

/** A PostgREST call as the service role. Never throws: { ok, data }. */
async function rest(path: string, init: RequestInit = {}): Promise<{ ok: boolean; data: any; error?: string }> {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
      ...init,
      signal: AbortSignal.timeout(REST_MS),
      headers: { apikey: SERVICE_ROLE, authorization: `Bearer ${SERVICE_ROLE}`, 'content-type': 'application/json', ...(init.headers || {}) },
    });
    const text = await res.text();
    let data: any = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return res.ok ? { ok: true, data } : { ok: false, data: null, error: `${res.status} ${typeof data === 'object' ? (data?.message || '') : String(data || '')}`.trim() };
  } catch (e) {
    return { ok: false, data: null, error: (e as Error)?.message || 'network' };
  }
}

/**
 * US staff texts: for each number, 'on' when the person turned texts on at this venue, 'stopped' when their
 * newest choice came from replying STOP, else 'off'. One read for every number. Any doubt is 'off' (as
 * send-sms reads it). null when it could not be read.
 */
async function textChoices(locationId: string, phones: string[]): Promise<Map<string, 'on' | 'off' | 'stopped'> | null> {
  const out = new Map<string, 'on' | 'off' | 'stopped'>();
  for (const ph of phones) out.set(ph, 'off');
  if (!phones.length) return out;
  const rows: any[] = [];
  // A hundred numbers a read, so the address stays short.
  for (let i = 0; i < phones.length; i += 100) {
    const list = phones.slice(i, i + 100).map((p) => `"${p.replace(/"/g, '')}"`).join(',');
    const r = await rest(`wf_staff_text_consents?select=staff_id,consented,phone,source,id&location_id=eq.${encodeURIComponent(locationId)}&phone=in.(${encodeURIComponent(list)})&order=id.desc&limit=2000`);
    // Not read: nobody is named as refused here; send-sms still applies its own check to each text.
    if (!r.ok || !Array.isArray(r.data)) return null;
    rows.push(...r.data);
  }
  for (const ph of phones) {
    const newest = [...newestChoices(rows.filter((x: any) => x.phone === ph)).values()] as any[];
    if (newest.some((x) => x.consented === true)) out.set(ph, 'on');
    else if (newest.some((x) => x.source === 'stopped')) out.set(ph, 'stopped');
  }
  return out;
}

/** A newer line about the same thing went now (a text or the app): the older waiting ones are not sent. */
async function dropOlderWaiting(locationId: string, staffIds: string[], topic: string | null | undefined) {
  const ids = staffIds.filter((x) => UUID_RE.test(x));
  if (!topic || !ids.length) return;
  const r = await rest(`wf_staff_text_queue?location_id=eq.${encodeURIComponent(locationId)}&status=eq.waiting&topic=eq.${encodeURIComponent(topic)}&staff_id=in.(${ids.join(',')})`,
    { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ status: 'dropped', done_at: new Date().toISOString() }) });
  // Before the SQL has run there is no waiting list: nothing to drop.
  if (!r.ok && !/42P01|PGRST205|does not exist|schema cache/i.test(r.error || '')) console.error('[staffNotify] older lines not dropped:', r.error);
}

/** The venue's clock and company, read once when the caller did not pass them. */
async function venueClock(venue: any): Promise<{ tz: string; orgId: string | null; currency: string }> {
  let tz = venue?.timezone || '';
  let orgId = venue?.org_id || null;
  let currency = venue?.currency || '';
  if (!tz || !orgId || !currency) {
    const r = UUID_RE.test(String(venue?.id || '')) ? await rest(`locations?select=timezone,org_id,currency&id=eq.${venue.id}&limit=1`) : { ok: false, data: null };
    const row = r.ok && Array.isArray(r.data) ? r.data[0] : null;
    tz = tz || row?.timezone || '';
    orgId = orgId || row?.org_id || null;
    currency = currency || row?.currency || '';
  }
  return { tz: tz || 'Europe/London', orgId, currency: currency || 'GBP' };
}

/** The app alert, waited for at most PUSH_CAP_MS. The staff ids it reached. */
async function pushFirst(ids: string[], msg: { title: string; body: string; data?: Record<string, unknown> }): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const capped = new Promise<Set<string>>((r) => setTimeout(() => r(new Set()), PUSH_CAP_MS));
  return Promise.race([pushStaff(ids, msg).catch(() => new Set<string>()), capped]);
}

async function notifyAboutShift(venue: any, people: NotifyPerson[], message: string, opts: NotifyOpts & { type: string; ref: string | null; limit: number }): Promise<NotifyResult> {
  const out: NotifyResult = { sent: 0, skipped: 0, failed: 0, pushed: 0, texted: 0, queued: 0, told: 0, refused: [] };
  const { tz, orgId, currency } = await venueClock(venue);
  const list = (people || []).filter(Boolean);
  const reached = await pushFirst(list.map((p) => p?.id).filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)),
    { title: venue?.name || 'ServOS', body: message, data: { type: opts.type, ...(opts.kind ? { kind: opts.kind } : {}) } });
  out.pushed = reached.size;
  const us = regionPack({ currency }).country === 'US' && !!SMS_FROM_US;
  const startMs = shiftStartMs(opts.shift, tz);
  const now = textNow(startMs);
  const seen = new Set<string>();
  const wants: { p: NotifyPerson; to: string }[] = [];
  for (const p of list) {
    if (p?.id && reached.has(p.id)) continue;
    const to = toE164(p?.mobile || '', { currency, country: venue?.country || undefined });
    if (!to || seen.has(to)) { out.skipped++; continue; }
    seen.add(to);
    wants.push({ p, to });
  }
  // A US member of staff gets a work text only once they turned texts on in the staff app. Those who have
  // not are named, and send-sms is still asked so its log shows the refusal (it costs nothing).
  const choice = us ? await textChoices(venue.id, wants.map((w) => w.to)) : null;
  const toText: { to: string; id: string | null }[] = [];
  const refusedTo: string[] = [];
  const toQueue: any[] = [];
  for (const { p, to } of wants) {
    if (choice && !(US_STAFF_TEXTS_ON && choice.get(to) === 'on')) {
      out.refused!.push({ name: String(p?.name || 'A member of staff'), error: choice.get(to) === 'stopped' ? STAFF_STOPPED_WORDS : STAFF_NOT_ON_WORDS });
      refusedTo.push(to);
      continue;
    }
    if (now || !p?.id || !UUID_RE.test(p.id)) { toText.push({ to, id: p?.id || null }); continue; }
    toQueue.push({
      org_id: orgId, location_id: venue.id, staff_id: p.id, mobile: to, message, type: opts.type, kind: opts.kind || null,
      topic: opts.topic || null, shift_id: opts.shiftId && UUID_RE.test(opts.shiftId) ? opts.shiftId : null,
      request_id: opts.requestId && UUID_RE.test(opts.requestId) ? opts.requestId : null,
      shift_start_at: startMs != null ? new Date(startMs).toISOString() : null, ref: opts.ref,
    });
  }
  const told = new Set<string>(reached);
  if (toQueue.length) {
    const w = await rest('wf_staff_text_queue', { method: 'POST', headers: { prefer: 'return=minimal' }, body: JSON.stringify(toQueue) });
    if (w.ok) { out.queued = toQueue.length; for (const q of toQueue) told.add(q.staff_id); }
    else {
      console.error('[staffNotify] waiting list not written, texting now:', w.error);
      for (const q of toQueue) toText.push({ to: q.mobile, id: q.staff_id });
    }
  }
  const capped = toText.slice(0, opts.limit);
  out.skipped += toText.length - capped.length;
  const [results] = await Promise.all([
    Promise.all(capped.map((t) => sendOne(t.to, message, venue.id, opts.type, opts.ref))),
    Promise.all(refusedTo.slice(0, opts.limit).map((to) => sendOne(to, message, venue.id, opts.type, opts.ref))),
  ]);
  const wentNow = new Set<string>(reached);
  results.forEach((r, i) => {
    if (r) { out.texted!++; const id = capped[i].id; if (id) { told.add(id); wentNow.add(id); } } else out.failed++;
  });
  // What went now (the app, or a text that went) is the newest word on this topic: that person's older
  // waiting lines are not sent. Someone whose text did not go keeps theirs.
  await dropOlderWaiting(venue.id, [...wentNow], opts.topic);
  out.sent = out.texted!;
  out.told = out.pushed! + out.texted! + out.queued!;
  out.toldIds = [...told];
  return out;
}

/**
 * Push to some staff members' phones. Returns the staff ids at least one push reached ON THE STAFF APP
 * (5.12.357: a native staff app device; a browser alert also goes, but is not counted as the app, so
 * that person is still texted). Never throws.
 */
export async function pushStaff(staffIds: string[], msg: { title: string; body: string; data?: Record<string, unknown> }): Promise<Set<string>> {
  const reached = new Set<string>();
  try {
    const ids = [...new Set(staffIds)].filter((x) => /^[0-9a-f-]{36}$/i.test(x)).slice(0, 500);
    if (!ids.length) return reached;
    const r = await restRpc('chat_push_staff_devices', { p_staff_ids: ids });
    const all: PushDevice[] = [];
    const owner = new Map<string, string>();
    for (const row of r?.staff || []) for (const d of (row.devices || []) as PushDevice[]) { all.push(d); owner.set(d.id, row.staff_id); }
    if (!all.length) return reached;
    const { landed } = await sendPushMany(all, { title: msg.title, body: msg.body, data: msg.data });
    const native = new Set(all.filter((d) => d.app === 'staff' && d.platform === 'apns').map((d) => d.id));
    for (const id of landed) { const sid = owner.get(id); if (sid && native.has(id)) reached.add(sid); }
  } catch { /* the text still goes */ }
  return reached;
}

// ── TEAM CHAT PUSH (5.11.102) ────────────────────────────────────────────────
// MARKER 5.11.102 staffNotify chat push
// team-chat calls this after a message is stored (never awaited by the sender). The database decides
// who it reaches (public.chat_push_targets: not the sender, not chat off, mutes and quiet when off
// shift kept, @mentions by a manager and urgent announcements through). An urgent announcement is
// texted to each staff member no push reached, when the company has the text backup on.
export type ChatPushPayload = {
  orgId: string;
  conversationId: string;
  conversationKind: string;
  messageId: number | string;
  senderMemberId: string;
  senderName?: string | null;
  preview?: string | null;
  urgent?: boolean;
  mentions?: string[];
};
export async function pushChatMessage(payload: ChatPushPayload): Promise<{ sent: number; skipped: number; texted: number; reason?: string }> {
  const out = { sent: 0, skipped: 0, texted: 0 } as { sent: number; skipped: number; texted: number; reason?: string };
  try {
    const t = await restRpc('chat_push_targets', { p_message: Number(payload.messageId) });
    if (!t?.ok) return { ...out, reason: 'no targets' };
    const msg = { title: String(t.title || 'ServOS'), body: String(t.body || ''), threadId: String(t.conversation_id), urgent: t.urgent === true,
      data: { type: 'chat', conversation_id: t.conversation_id, message_id: payload.messageId, url: '/?mode=staff&chat=' + t.conversation_id } };
    const all: PushDevice[] = [];
    const owner = new Map<string, string>();
    for (const target of t.targets || []) for (const d of target.devices || []) { all.push(d); owner.set(d.id, target.member_id); }
    const { landed, skipped } = await sendPushMany(all, msg);
    out.skipped = skipped;
    const reached = new Set<string>([...landed].map((id) => owner.get(id)!).filter(Boolean));
    out.sent = reached.size;
    if (t.urgent) {
      const texts: Promise<boolean>[] = [];
      const seen = new Set<string>();
      for (const target of t.targets || []) {
        if (reached.has(target.member_id) || !target.sms?.mobile) continue;
        const to = toE164(target.sms.mobile, { currency: target.sms.currency || 'GBP' });
        if (!to || seen.has(to) || texts.length >= 300) continue;
        seen.add(to);
        texts.push(sendOne(to, `${msg.title}: ${msg.body}`.slice(0, 320), target.sms.location_id, 'chat_urgent', String(payload.messageId)));
      }
      out.texted = (await Promise.all(texts)).filter(Boolean).length;
    }
  } catch (e) {
    out.reason = (e as Error)?.message || 'error';
  }
  return out;
}

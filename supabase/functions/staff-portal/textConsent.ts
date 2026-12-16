// supabase/functions/staff-portal/textConsent.ts
//
// The text box in the ServOS Staff app, US venues only (Peter, 16 Dec 2026): what it shows and what it saves.
// The words and the rule are in _shared/staffTexts.js. A person linked at several US sites (wf_staff.person_id)
// is asked once, for all of them, in words that name each. No US site, no mobile, or no table yet: no box.

import { regionOf, toE164, formatPhone } from '../_shared/regionPack.js';
import { staffTextWords, newestChoices, phoneEnd } from '../_shared/staffTexts.js';
import { US_STAFF_TEXTS_ON } from '../_shared/usTexts.js';

// The number a person texts START to after STOP: ours, the one the texts come from.
const US_NUMBER = (globalThis as any).Deno?.env?.get('TWILIO_FROM_NUMBER_US') ?? '';

type Rec = { id: string; org_id: string; location_id: string; phone: string; site: string };

async function usRecords(admin: any, staff: any): Promise<Rec[]> {
  let recs: any[] = [staff];
  if (staff.person_id && staff.org_id) {
    const { data } = await admin.from('wf_staff').select('id, org_id, location_id, mobile').eq('org_id', staff.org_id)
      .eq('person_id', staff.person_id).neq('status', 'leaver').limit(50);
    recs = [staff, ...(data ?? []).filter((r: any) => r.id !== staff.id)];
  }
  const { data: locs } = await admin.from('locations').select('id, name, currency').in('id', [...new Set(recs.map((r) => r.location_id))]);
  const at = Object.fromEntries((locs ?? []).map((l: any) => [l.id, l]));
  const us = recs.filter((r) => at[r.location_id]?.currency && regionOf(at[r.location_id].currency) === 'US')
    .map((r) => ({ id: r.id, org_id: r.org_id, location_id: r.location_id, phone: toE164(r.mobile || '', 'USD') || '', site: at[r.location_id].name || 'your venue' }))
    .filter((r) => r.phone);
  return us.filter((r) => r.phone === us[0].phone);   // one number, one yes
}

/** What the box shows, or null for no box. choice: 'on', 'off', or null when they have not chosen for this number. */
export async function textBox(admin: any, staff: any) {
  try {
    const recs = await usRecords(admin, staff);
    if (!recs.length) return null;
    const { data, error } = await admin.from('wf_staff_text_consents').select('staff_id, consented, phone, source')
      .in('staff_id', recs.map((r) => r.id)).order('id', { ascending: false }).limit(500);
    if (error) return null;
    const newest = newestChoices(data);
    const here = recs.map((r) => ({ r, c: newest.get(r.id) as any })).map(({ r, c }) => (c && c.phone === r.phone && (c.source === 'staff_app' || c.source === 'stopped') ? c : null));
    const picks = here.map((c) => (c ? c.consented === true : null));
    return { phone: formatPhone(recs[0].phone, 'USD'), phoneEnd: phoneEnd(recs[0].phone), words: staffTextWords(recs.map((r) => r.site)),
      choice: picks.includes(null) ? null : picks.every(Boolean) ? 'on' : 'off', live: US_STAFF_TEXTS_ON,
      startTo: here.some((c) => c?.source === 'stopped') ? formatPhone(US_NUMBER, 'USD') : null };   // they replied STOP: the number to text START to
  } catch { return null; }
}

/** Save their choice, one row per site. shown: the words and the last 4 digits their screen said. A yes is
 *  saved only for exactly what they saw: if the words or the number have changed since, nothing is saved. */
export async function saveTextChoice(admin: any, staff: any, on: boolean, shown: { words?: string; phoneEnd?: string } = {}): Promise<{ error?: string }> {
  const recs = await usRecords(admin, staff);
  if (!recs.length) return { error: 'Texts are for staff at US venues with a mobile on file. Ask your manager to add your number.' };
  const words = staffTextWords(recs.map((r) => r.site));
  if (on && shown.phoneEnd !== phoneEnd(recs[0].phone)) return { error: `Your mobile on file has changed. It now ends ${phoneEnd(recs[0].phone)}. Nothing was saved: check the number and choose again.` };
  if (on && shown.words !== words) return { error: 'This has changed since you opened it. Nothing was saved: read it again and choose again.' };
  const { error } = await admin.from('wf_staff_text_consents').insert(recs.map((r) => ({
    staff_id: r.id, org_id: r.org_id, location_id: r.location_id, phone: r.phone, consented: on, words, source: 'staff_app',
  })));
  return error ? { error: 'That did not save. Try again.' } : {};
}

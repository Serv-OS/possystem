// US staff texts: the words beside the box in the ServOS Staff app, and who has said yes (Peter, 16 Dec 2026).
//
// The Twilio campaign quotes these words. If they change here, the proof page on www.serv-os.app/sms and the
// campaign change with them. The box is never checked for anyone, and the app works the same without it.
// The choice is kept in wf_staff_text_consents (20270131a): who, when, which number, the exact words.

export const STAFF_TEXT_TICK = 'Text me my schedule and shift changes';
export const STAFF_TEXT_PRIVACY_URL = 'https://www.serv-os.app/legal/privacy';
export const STAFF_TEXT_TERMS_URL = 'https://www.serv-os.app/legal/terms';

/** "Sandy", "Sandy and Provo", "Sandy, Provo and Daybreak". */
const list = (names) => (names.length < 2 ? names[0] || 'your venue' : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** The words under the box, without the Privacy and Terms links that follow them. venues: a name, or several. */
export function staffTextWords(venues) {
  const names = [...new Set((Array.isArray(venues) ? venues : [venues]).map((v) => String(v || '').trim()).filter(Boolean))];
  return `By checking this box you agree to get texts from ServOS Staff about your schedule, shift changes, shift swaps and team messages at ${list(names)}. Message frequency varies. Msg & data rates may apply. Reply STOP to opt out, HELP for help.`;
}

// Exactly what those words name: schedules and shifts, swaps and open shifts, team messages. Not a PIN, not an
// exit survey, not an alert.
const STAFF_TEXTS = new Set(['rota_notification', 'open_shift', 'announcement', 'chat_urgent']);
export const isStaffText = (type) => STAFF_TEXTS.has(String(type || ''));

export const STAFF_TEXT_FROM = 'ServOS Staff: ';
/** Every US staff text says who it is from. */
export const staffTextBody = (message) => (String(message || '').startsWith(STAFF_TEXT_FROM) ? String(message) : `${STAFF_TEXT_FROM}${message || ''}`);

/** The last 4 digits of a number as a person sees them, to check a yes is for the number they were shown. */
export const phoneEnd = (phone) => String(phone || '').replace(/\D/g, '').slice(-4);

/**
 * Twilio refused a staff text because this person replied STOP (error 21610). Save a no for everyone on that
 * number who had said yes, so the app and the manager see texts as off. Never throws.
 */
export async function saveStopped(sb, phone) {
  try {
    const { data, error } = await sb.from('wf_staff_text_consents').select('staff_id, org_id, location_id, phone, consented, words')
      .eq('phone', phone).order('id', { ascending: false }).limit(200);
    if (error) return 0;
    const on = [...newestChoices(data).values()].filter((r) => r.consented === true);
    if (!on.length) return 0;
    const { error: no } = await sb.from('wf_staff_text_consents').insert(on.map(({ staff_id, org_id, location_id, words }) => ({ staff_id, org_id, location_id, phone, consented: false, words, source: 'stopped' })));
    return no ? 0 : on.length;
  } catch { return 0; }
}

/** The newest choice per person from rows newest first. */
export function newestChoices(rows) {
  const by = new Map();
  for (const r of rows || []) if (r?.staff_id && !by.has(r.staff_id)) by.set(r.staff_id, r);
  return by;
}

/** Has the person on this number at this venue said yes? Any doubt (a failed read, no table yet) is no. */
export async function staffTextConsent(sb, locationId, phone) {
  if (!locationId || !phone) return false;
  try {
    const { data, error } = await sb.from('wf_staff_text_consents').select('staff_id, consented, phone')
      .eq('location_id', locationId).eq('phone', phone).order('id', { ascending: false }).limit(200);
    if (error) return false;
    return [...newestChoices(data).values()].some((r) => r.consented === true);
  } catch { return false; }
}

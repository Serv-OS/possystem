// supabase/functions/_shared/aiNotify.js (5.12.234)
//
// AI ALERTS. AI Manager release 2 (Peter, 8 Dec 2026: build the full AI Manager from the votes; the
// votes asked for the AI to tap you on the shoulder, without nagging). When the AI has something
// that needs a person, the phone or computer that asked for alerts gets ONE short summary:
//   "3 things need you at Preston"   body: the newest item's words, "and 2 more"
//
// THE RULES (pure, tested from node: src/lib/aiNotify.test.js)
//   * Only NEW items: an item is told about once per device (last_item_at moves past it).
//   * At most one alert every 15 minutes per device. Items that arrive inside the 15 minutes wait
//     and go in the next summary. An urgent item (the Device doctor: printers, network, card
//     readers) is never held back.
//   * Only while the venue is open (Platform opening hours). A venue with no hours set counts as
//     open. Outside hours only urgent items are sent; the rest wait for opening and go in one
//     summary then.
//   * Level per device: all | urgent (only urgent items) | off.
//   * Manager app devices are SHARED venue devices: their alert is about the venue, never one
//     person's private thing (chat privacy rule A3). Office logins (Owner app in a browser, Back
//     Office) get alerts for every venue they reach.
// Nothing here sends; ai-notify does. No Deno, no network.

export const ALERT_LEVELS = Object.freeze(['all', 'urgent', 'off']);
export const ALERT_APPS = Object.freeze(['manager', 'office']);
export const THROTTLE_MS = 15 * 60 * 1000;
// A device that just turned alerts on hears only about items from the last hour (no flood of old ones).
export const FIRST_LOOK_MS = 60 * 60 * 1000;

export const LEVEL_WORDS = Object.freeze({
  all: 'Everything that needs you',
  urgent: 'Only urgent things',
  off: 'Off',
});

export const alertLevelOf = (v) => (ALERT_LEVELS.includes(v) ? v : 'all');

/** Urgent: the Device doctor's items (a printer, the network, a card reader), or an item marked urgent. */
export function isUrgent(item) {
  return item?.agent === 'device_doctor' || item?.payload?.urgent === true;
}

const ms = (v) => { const t = Date.parse(v || ''); return Number.isFinite(t) ? t : null; };

/** Only a path on our own site may be opened from an alert. */
export function cleanOpenUrl(v) {
  const s = String(v || '').trim();
  if (!/^\/(?!\/)[\w\-./?=&%]*$/.test(s) || s.length > 200) return '/';
  return s;
}

/**
 * What to send to one device now, or null.
 * @param {object} a
 * @param {{ level?: string, last_sent_at?: string|null, last_item_at?: string|null, created_at?: string|null, open_url?: string }} a.device
 * @param {Array<{ id, location_id, agent, title, created_at, expires_at, status, payload? }>} a.items  pending items in the venues this device covers
 * @param {Record<string, 'open'|'closed'|'unknown'>} a.venueStatus
 * @param {Record<string, string>} a.names  venue names
 * @param {number} a.nowMs
 * @returns {null | { title: string, body: string, urgent: boolean, newest: string, count: number, ids: string[] }}
 */
export function planAlert({ device, items, venueStatus = {}, names = {}, nowMs }) {
  const level = alertLevelOf(device?.level);
  if (level === 'off') return null;
  const live = (items || []).filter((i) => i && i.status === 'pending' && (ms(i.expires_at) ?? Infinity) > nowMs);
  if (!live.length) return null;

  const firstLook = nowMs - FIRST_LOOK_MS;
  const since = ms(device?.last_item_at) ?? Math.max(ms(device?.created_at) ?? firstLook, firstLook);
  let fresh = live.filter((i) => (ms(i.created_at) ?? 0) > since);
  if (level === 'urgent') fresh = fresh.filter(isUrgent);
  // Outside opening hours only urgent items go out; the rest wait for opening.
  fresh = fresh.filter((i) => isUrgent(i) || venueStatus[i.location_id] !== 'closed');
  if (!fresh.length) return null;

  const urgent = fresh.some(isUrgent);
  const lastSent = ms(device?.last_sent_at);
  if (!urgent && lastSent != null && nowMs - lastSent < THROTTLE_MS) return null;

  // The count is everything waiting that this device would be told about (level and hours applied).
  const shown = live.filter((i) => (level === 'urgent' ? isUrgent(i) : true) && (isUrgent(i) || venueStatus[i.location_id] !== 'closed'));
  const count = shown.length;
  const venues = [...new Set(shown.map((i) => i.location_id))];
  const where = venues.length === 1 && names[venues[0]] ? ` at ${names[venues[0]]}` : '';
  const things = count === 1 ? '1 thing needs you' : `${count} things need you`;
  const sorted = [...fresh].sort((a, b) => (isUrgent(b) - isUrgent(a)) || ((ms(b.created_at) ?? 0) - (ms(a.created_at) ?? 0)));
  const lead = sorted[0];
  const more = count - 1;
  const leadVenue = venues.length > 1 && names[lead.location_id] ? `${names[lead.location_id]}: ` : '';
  const body = `${leadVenue}${String(lead.title || '').slice(0, 140)}${more > 0 ? ` and ${more} more` : ''}`;
  const newest = fresh.reduce((m, i) => ((ms(i.created_at) ?? 0) > (ms(m) ?? 0) ? i.created_at : m), fresh[0].created_at);
  return { title: urgent ? `Urgent: ${things}${where}` : `${things}${where}`, body, urgent, newest, count, ids: fresh.map((i) => i.id) };
}

/** Check what a screen sends to turn alerts on. Returns { ok, row } or { ok: false, error }. */
export function cleanAlertDevice(body) {
  const platform = String(body?.platform || '');
  const level = String(body?.level || 'all');
  if (!ALERT_LEVELS.includes(level)) return { ok: false, error: 'Choose Everything, Only urgent or Off.' };
  if (platform === 'apns') {
    const token = String(body?.token || '').trim();
    if (!/^[0-9a-fA-F]{32,200}$/.test(token)) return { ok: false, error: 'This phone did not give a notification token. Try again.' };
    return { ok: true, row: { platform, token: token.toLowerCase(), subscription: null, environment: body?.environment === 'sandbox' ? 'sandbox' : 'production', level } };
  }
  if (platform === 'webpush') {
    const sub = body?.subscription || {};
    const endpoint = String(sub.endpoint || '');
    if (!/^https:\/\/[^\s]{10,800}$/.test(endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return { ok: false, error: 'This browser did not give a notification address. Try again.' };
    const keys = { p256dh: String(sub.keys.p256dh).slice(0, 200), auth: String(sub.keys.auth).slice(0, 100) };
    return { ok: true, row: { platform, token: endpoint, subscription: { endpoint, keys }, environment: null, level } };
  }
  return { ok: false, error: 'This phone or browser cannot show notifications.' };
}

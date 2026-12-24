// 5.12.345 Close ordering early. A manager closes the kiosks, online orders or QR orders of their
// own site from the POS (Status drawer) for the rest of the trading day, with their manager PIN. It
// opens again by itself when the next trading day starts, or a manager opens it again by hand.
// Opening hours are never touched.
//
// The database (Ops, migration 20270212a) keeps one row per site and channel while it is closed:
//   set_ordering_closed(p_location_id, p_channels, p_close, p_pin, p_day_start)   the POS door
//   ordering_closed_state(p_location_id) -> { kiosk?: iso, online?: iso, qr?: iso }  what is closed now
//
// The kiosk and the customer pages fold the closed time into the opening hours they already use
// (withClosedUntil), so "We're closed", "Opens at" and the order ahead times all follow it.

export const ORDERING_CHANNELS = ['kiosk', 'online', 'qr'];

export const CHANNEL_WORDS = {
  kiosk: 'Kiosks',
  online: 'Online orders',
  qr: 'QR orders',
};

/** The channel a customer page belongs to. Counter collect is ordered from a QR code. */
export function channelForMode(mode) {
  if (mode === 'online') return 'online';
  if (mode === 'qr' || mode === 'counter') return 'qr';
  return null;
}

/** Keep only well formed, future closed times. Anything else reads as open. */
export function cleanClosedState(raw, now = new Date()) {
  const out = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const ch of ORDERING_CHANNELS) {
    const t = Date.parse(raw[ch]);
    if (Number.isFinite(t) && t > now.getTime()) out[ch] = new Date(t).toISOString();
  }
  return out;
}

// A read that hangs on a weak phone signal must not hold the page or a Pay button: after this
// long it counts as failed (open), as the food hall read does.
export const ORDERING_CLOSED_READ_MS = 4000;

/** What is closed now at a site, or null when the read failed or took too long. Never throws. */
export async function fetchOrderingClosed(client, opsLocationId, now = new Date(), timeoutMs = ORDERING_CLOSED_READ_MS) {
  if (!client || !opsLocationId) return null;
  let timer;
  try {
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, error: { message: 'timeout' } }), timeoutMs); });
    const { data, error } = await Promise.race([client.rpc('ordering_closed_state', { p_location_id: opsLocationId }), late]);
    if (error) return null;
    return cleanClosedState(data, now);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What is closed now at a site. Never throws: a failed read means open, so a slow network can
 * never close a site by itself (the same as opening hours that fail to load).
 */
export async function readOrderingClosed(client, opsLocationId, now = new Date(), timeoutMs = ORDERING_CLOSED_READ_MS) {
  return (await fetchOrderingClosed(client, opsLocationId, now, timeoutMs)) || {};
}

/** The closed until time of one channel, as a Date, or null when it is open. */
export function closedUntilFor(state, channel, now = new Date()) {
  const t = Date.parse(state?.[channel]);
  return Number.isFinite(t) && t > now.getTime() ? new Date(t) : null;
}

/**
 * The opening hours with the closed time folded in. isOpenNow, nextOpensAt and
 * buildCollectionSlots (lib/openingHours.js, lib/online/collectionSlots.js) read closedUntil.
 * Hours that are not set stay not set.
 */
export function withClosedUntil(hours, until) {
  if (!until) return hours;
  const iso = until instanceof Date ? until.toISOString() : String(until);
  if (!Number.isFinite(Date.parse(iso))) return hours;
  return { ...(hours || {}), closedUntil: iso };
}

/** Is the folded in closed time still running? */
export function closedEarlyActive(hours, now = new Date()) {
  const t = Date.parse(hours?.closedUntil);
  return Number.isFinite(t) && t > now.getTime();
}

/** HH:MM for the database: the site's day start, or 06:00. */
export function dayStartText(v) {
  const s = String(v || '').trim();
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(s) ? s : '06:00';
}

/**
 * Close or open channels again. Returns { ok, error?, pin?, by?, state }.
 * pin is 'missing' | 'wrong' | 'locked' when the PIN was the problem.
 */
export async function setOrderingClosed(client, { opsLocationId, channels, close, pin, dayStart }) {
  if (!client || !opsLocationId) return { ok: false, error: 'This POS is not paired to a site.' };
  try {
    const { data, error } = await client.rpc('set_ordering_closed', {
      p_location_id: opsLocationId,
      p_channels: channels,
      p_close: !!close,
      p_pin: String(pin || ''),
      p_day_start: dayStartText(dayStart),
    });
    if (error) {
      const missing = /set_ordering_closed|function .* does not exist|PGRST202/i.test(error.message || '') || error.code === 'PGRST202';
      return { ok: false, error: missing ? 'This needs an update to the database first. Ask ServOS support.' : (error.message || 'Could not save. Try again.') };
    }
    if (!data?.ok) return { ok: false, error: data?.error || 'Could not save. Try again.', pin: data?.pin || null };
    return { ok: true, by: data.by || '', state: cleanClosedState(data.state) };
  } catch (e) {
    return { ok: false, error: e?.message || 'Could not save. Try again.' };
  }
}

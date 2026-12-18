// src/backoffice/sections/urbanpiperCardModel.js
//
// The words and rules of the UrbanPiper card (UrbanPiperCard.jsx), kept pure so node tests run
// them. The card itself only draws what these return. Words follow the house rules: short plain
// English, the item's own name in every menu sentence, no dashes.

export const UP_PLATFORMS = Object.freeze([
  Object.freeze({ code: 'deliveroo', name: 'Deliveroo' }),
  Object.freeze({ code: 'ubereats', name: 'Uber Eats' }),
  Object.freeze({ code: 'justeat', name: 'Just Eat' }),
  Object.freeze({ code: 'doordash', name: 'DoorDash' }),
  Object.freeze({ code: 'grubhub', name: 'Grubhub' }),
]);

/** The delivery apps a venue in this country is offered first. */
export function platformsForCountry(country) {
  return String(country || '').toUpperCase() === 'US'
    ? ['doordash', 'ubereats', 'grubhub']
    : ['deliveroo', 'ubereats', 'justeat'];
}

/** Accepted on their own tablet unless the venue says otherwise (BUILD.md decision 5). */
export const TABLET_DEFAULT = Object.freeze(['deliveroo', 'justeat']);

export function platformName(code) {
  const k = String(code || '').trim().toLowerCase();
  const hit = UP_PLATFORMS.find((p) => p.code === k);
  if (hit) return hit.name;
  if (!k) return 'Delivery app';
  return k.split(/[_\s-]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
}

/** "Deliveroo, Uber Eats and Just Eat". */
export function namesList(codes) {
  const n = (codes || []).map(platformName);
  if (n.length <= 1) return n[0] || '';
  return `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

/** One sentence: what UrbanPiper does for this venue. */
export function introSentence(country) {
  return `UrbanPiper brings your ${namesList(platformsForCountry(country))} orders into ServOS, and sends them your menu and stock.`;
}

// ── Delivery app states ──────────────────────────────────────────────────────

/** The four platform states the server reports (urbanpiper-sync PLATFORM_STATES). */
export const PLATFORM_STATE_WORDS = Object.freeze({
  waiting: Object.freeze({ words: 'Waiting for UrbanPiper to link it', tone: 'quiet' }),
  live: Object.freeze({ words: 'Live', tone: 'good' }),
  paused: Object.freeze({ words: 'Paused', tone: 'warn' }),
  not_linked: Object.freeze({ words: 'Not ordering', tone: 'bad' }),
});

/**
 * A platform's state in words. tone: good (green), warn (amber), bad (red), quiet.
 * pausedNow: the venue has paused this platform from ServOS and UrbanPiper has not said so yet.
 * Anything but the four states reads as waiting.
 */
export function platformStateWords(state, { pausedNow = false } = {}) {
  const s = String(state || '').trim().toLowerCase();
  if (pausedNow && s !== 'not_linked') return { ...PLATFORM_STATE_WORDS.paused };
  return { ...(PLATFORM_STATE_WORDS[s] || PLATFORM_STATE_WORDS.waiting) };
}

/**
 * Rows for the Delivery apps list: every platform UrbanPiper reports, plus any picked in Store
 * details that UrbanPiper has not reported yet (those wait for linking).
 */
export function platformRows(status) {
  const reported = Array.isArray(status?.platforms) ? status.platforms : [];
  const picked = Array.isArray(status?.store?.platforms) ? status.store.platforms : [];
  const paused = status?.paused || null;
  const pausedCodes = paused ? (Array.isArray(paused.platforms) && paused.platforms.length ? paused.platforms : null) : [];
  const isPaused = (code) => (pausedCodes === null ? true : pausedCodes.includes(code));
  const rows = [];
  const seen = new Set();
  for (const p of reported) {
    const code = String(p?.code || '').toLowerCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    const words = platformStateWords(p.state, { pausedNow: !!paused && isPaused(code) });
    // Why the last change did not happen, in UrbanPiper's words, and whether only the app's own
    // support can turn it back on.
    const why = [
      p.last_action_ok === false ? (String(p.reason || '').trim() || 'UrbanPiper could not make the last change.') : '',
      p.editable === false && words.tone !== 'good' ? `Only ${platformName(code)} support can turn it back on.` : '',
    ].filter(Boolean).join(' ');
    rows.push({ code, name: p.name || platformName(code), updatedAt: p.updated_at || null, why, ...words });
  }
  for (const c of picked) {
    const code = String(c || '').toLowerCase();
    if (!code || seen.has(code)) continue;
    seen.add(code);
    rows.push({ code, name: platformName(code), updatedAt: null, why: '', ...platformStateWords(null) });
  }
  return rows;
}

// ── Menu ─────────────────────────────────────────────────────────────────────

/** "12 categories, 80 items and 40 options". */
export function countsWords(counts) {
  if (!counts || typeof counts !== 'object') return '';
  const parts = [];
  const add = (n, one, many) => { const v = Number(n); if (Number.isFinite(v) && v > 0) parts.push(`${v} ${v === 1 ? one : many}`); };
  add(counts.categories, 'category', 'categories');
  add(counts.items, 'item', 'items');
  add(counts.option_groups, 'option group', 'option groups');
  add(counts.options, 'option', 'options');
  if (parts.length <= 1) return parts[0] || '';
  return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

/**
 * Where the last menu send stands, in words. fmt formats a time.
 * state: none | sending | waiting | done | failed
 */
export function menuStateWords(menu, fmt = (t) => String(t)) {
  const m = menu || {};
  const errs = Array.isArray(m.errors) ? m.errors.length : 0;
  switch (String(m.state || 'none')) {
    case 'sending':
      return { words: 'Sending the menu to UrbanPiper.', tone: 'quiet', busy: true };
    case 'waiting':
      return { words: 'Sent. UrbanPiper is checking it. This can take up to 10 minutes.', tone: 'quiet', busy: true };
    case 'done':
      return errs
        ? { words: `Sent${m.done_at ? ` ${fmt(m.done_at)}` : ''}, but UrbanPiper could not take ${errs === 1 ? '1 thing' : `${errs} things`}. Fix them and send again.`, tone: 'warn', busy: false }
        : { words: `Done. UrbanPiper took the menu${m.done_at ? ` ${fmt(m.done_at)}` : ''}.`, tone: 'good', busy: false };
    case 'failed':
      return { words: errs ? 'UrbanPiper could not take the menu. Fix these and send again.' : 'The menu did not go through. Send it again.', tone: 'bad', busy: false };
    default:
      return { words: 'The menu has not been sent yet.', tone: 'quiet', busy: false };
  }
}

/** Where a send is up to (menu.step). */
export function menuStepWords(step) {
  switch (String(step || '')) {
    case 'master': return 'Step 1 of 3: the shared menu.';
    case 'store': return "Step 2 of 3: this site's prices and stock.";
    case 'publish': return 'Step 3 of 3: putting it live on the delivery apps.';
    default: return '';
  }
}

/** menu.publish { code: { state: sent | done | failed | unknown, message } } as one line per app. */
export function publishLines(publish) {
  const out = [];
  for (const [code, p] of Object.entries(publish && typeof publish === 'object' ? publish : {})) {
    const name = code === 'all' ? 'The delivery apps' : platformName(code);
    const st = String(p?.state || '');
    if (st === 'done') out.push({ tone: 'good', text: `${name}: live.` });
    else if (st === 'failed') out.push({ tone: 'bad', text: `${name}: not put live.${p?.message ? ` ${String(p.message).trim()}` : ''}` });
    else if (st === 'sent') out.push({ tone: 'quiet', text: `${name}: waiting for UrbanPiper to put it live.` });
    else out.push({ tone: 'quiet', text: `${name}: UrbanPiper has not said yet.` });
  }
  return out;
}

/** The warning code buildUpMenu gives every item while the alcohol categories are not set. */
export const ALCOHOL_UNKNOWN = 'alcohol_unknown';

/**
 * Splits the "does it contain alcohol" warnings off: until the venue picks its alcohol categories
 * every item gets one, so the card says it once instead of listing every item.
 * -> { others, alcoholItems } (alcoholItems = how many items asked)
 */
export function splitAlcoholWarnings(warnings) {
  const others = [];
  const items = new Set();
  for (const w of Array.isArray(warnings) ? warnings : []) {
    if (w?.code === ALCOHOL_UNKNOWN) items.add(String(w.ref || w.itemId || w.name || items.size));
    else others.push(w);
  }
  return { others, alcoholItems: items.size };
}

/** The one sentence for the alcohol warnings, or null. */
export function alcoholSentence(alcoholItems, alcoholIds) {
  if (alcoholIds == null) return 'The delivery apps need to know which items contain alcohol. Pick your alcohol categories in Settings; until then every item gets a warning.';
  if (alcoholItems > 0) return `The delivery apps need to know if ${alcoholItems === 1 ? '1 item contains' : `${alcoholItems} items contain`} alcohol. Check your alcohol categories in Settings.`;
  return null;
}

/** A stock error [{ ref, platform, platform_name, message, at }] as one sentence. */
export function stockErrorSentence(e) {
  if (typeof e === 'string') return e.trim();
  // Round 4: the server now sends the whole sentence, naming the app and the item. Never prefix it again.
  const said = String(e?.message || '').trim();
  const appName = String(e?.platform_name || (e?.platform ? platformName(e.platform) : '')).trim();
  if (said && appName && said.toLowerCase().startsWith(appName.toLowerCase())) return said;
  const app = String(e?.platform_name || (e?.platform ? platformName(e.platform) : '')).trim();
  const msg = String(e?.message || '').trim() || 'not changed';
  const what = e?.name ? String(e.name) : (e?.ref ? `item ${e.ref}` : 'an item');
  return `${app ? `${app} did not change ${what}` : `UrbanPiper did not change ${what}`}: ${msg}`;
}

/** Whose UrbanPiper key the site uses. */
export function keyWords(ownKey) {
  return ownKey ? "Uses this site's own UrbanPiper key" : 'Uses the ServOS key';
}

const lowerHas = (hay, needle) => !!needle && String(hay || '').toLowerCase().includes(String(needle).toLowerCase());

/** A warning as one sentence that names the item. */
export function warningSentence(w) {
  const msg = String(w?.message || '').trim();
  const name = String(w?.name || '').trim();
  if (!msg) return name ? `${name} needs a look.` : '';
  if (!name || lowerHas(msg, name)) return msg;
  return `${name}: ${msg}`;
}

const ENTITY_WORDS = { item: 'Item', items: 'Item', category: 'Category', categories: 'Category', option: 'Option', options: 'Option', option_group: 'Option group', option_groups: 'Option group', store: 'Site', location: 'Site' };

/** A callback error as one sentence that names the thing it is about. */
export function errorSentence(e) {
  const msg = String(e?.message || '').trim() || 'UrbanPiper refused it.';
  const name = String(e?.name || '').trim();
  const who = name || (e?.ref ? `${ENTITY_WORDS[String(e?.entity || '').toLowerCase()] || 'Item'} ${e.ref}` : '');
  if (!who || lowerHas(msg, who)) return msg;
  return `${who}: ${msg}`;
}

/** Sentences, one per line, deduped, longest list cut with "and N more". */
export function sentenceList(list, toSentence, max = 30) {
  const out = [];
  const seen = new Set();
  for (const x of Array.isArray(list) ? list : []) {
    const s = toSentence(x);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
  }
  if (out.length > max) return { lines: out.slice(0, max), more: out.length - max };
  return { lines: out, more: 0 };
}

// ── Store details ────────────────────────────────────────────────────────────

export const DAYS = Object.freeze([
  ['monday', 'Monday'], ['tuesday', 'Tuesday'], ['wednesday', 'Wednesday'], ['thursday', 'Thursday'],
  ['friday', 'Friday'], ['saturday', 'Saturday'], ['sunday', 'Sunday'],
]);

const hhmm = (v) => {
  const m = String(v || '').match(/^(\d{1,2}):(\d{2})/);
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
};

/** Server timings [{ day, slots: [{ start, end }] }] (start_time / end_time read too) to the form. */
export function timingsToForm(timings) {
  const byDay = {};
  for (const t of Array.isArray(timings) ? timings : []) {
    const d = String(t?.day || '').toLowerCase();
    if (!d) continue;
    byDay[d] = (Array.isArray(t.slots) ? t.slots : [])
      .map((s) => ({ start: hhmm(s?.start ?? s?.start_time), end: hhmm(s?.end ?? s?.end_time) }))
      .filter((s) => s.start || s.end);
  }
  return DAYS.map(([day]) => ({ day, slots: byDay[day] || [] }));
}

/** The form back to the server shape; closed days are left out. */
export function timingsFromForm(form) {
  return (Array.isArray(form) ? form : [])
    .map((d) => ({ day: d.day, slots: (d.slots || []).filter((s) => s.start && s.end).map((s) => ({ start: s.start, end: s.end })) }))
    .filter((d) => d.slots.length);
}

const minutesOrNull = (v) => {
  if (v === '' || v == null) return null;
  const n = Math.round(Number(v));
  return Number.isFinite(n) && n >= 0 ? n : null;
};

/** The Store details form from the status (country picks the first delivery apps). */
export function storeFormFrom(status, country) {
  const st = status?.store || {};
  return {
    name: st.name || '',
    address: st.address || '',
    city: st.city || '',
    zip: st.zip || '',
    phone: st.phone || '',
    email: st.email || '',
    timings: timingsToForm(st.timings),
    min_pickup_minutes: st.min_pickup_minutes ?? '',
    min_delivery_minutes: st.min_delivery_minutes ?? '',
    platforms: Array.isArray(st.platforms) && st.platforms.length ? st.platforms.map((p) => String(p).toLowerCase()) : platformsForCountry(country),
  };
}

/** Problems that stop a save, as sentences. Empty when it can go. */
export function storeFormProblems(form) {
  const out = [];
  if (!String(form?.name || '').trim()) out.push('Type the site name.');
  if (!String(form?.city || '').trim()) out.push('Type the town or city.');
  if (!(form?.platforms || []).length) out.push('Pick at least one delivery app.');
  for (const d of form?.timings || []) {
    for (const s of d.slots || []) {
      if (!s.start || !s.end) { out.push(`Give ${dayLabel(d.day)} an opening and a closing time.`); break; }
      if (s.end <= s.start && s.end !== '00:00') { out.push(`${dayLabel(d.day)} closes before it opens. For hours past midnight, close at 23:59 and open again on the next day.`); break; }
    }
  }
  const p = minutesOrNull(form?.min_pickup_minutes), dm = minutesOrNull(form?.min_delivery_minutes);
  if (form?.min_pickup_minutes !== '' && form?.min_pickup_minutes != null && p == null) out.push('Pickup minutes must be a number.');
  if (form?.min_delivery_minutes !== '' && form?.min_delivery_minutes != null && dm == null) out.push('Delivery minutes must be a number.');
  const opens = (form?.timings || []).some((d) => (d.slots || []).length);
  if (!opens && (form?.platforms || []).some((x) => x === 'justeat' || x === 'ubereats')) out.push('Just Eat and Uber Eats need opening times.');
  return out;
}

export function dayLabel(day) {
  const hit = DAYS.find(([d]) => d === day);
  return hit ? hit[1] : String(day || '');
}

/** The save_store body from the form. */
export function storeBodyFrom(form) {
  const body = {
    name: String(form.name || '').trim(),
    address: String(form.address || '').trim(),
    city: String(form.city || '').trim(),
    zip: String(form.zip || '').trim(),
    phone: String(form.phone || '').trim(),
    email: String(form.email || '').trim(),
    timings: timingsFromForm(form.timings),
    platforms: [...new Set((form.platforms || []).map((p) => String(p).toLowerCase()))],
  };
  const p = minutesOrNull(form.min_pickup_minutes), d = minutesOrNull(form.min_delivery_minutes);
  if (p != null) body.min_pickup_minutes = p;
  if (d != null) body.min_delivery_minutes = d;
  return body;
}

/** Monday's hours on every day. */
export function copyMondayToAll(timings) {
  const mon = (timings || []).find((d) => d.day === 'monday');
  const slots = (mon?.slots || []).map((s) => ({ ...s }));
  return (timings || []).map((d) => ({ day: d.day, slots: slots.map((s) => ({ ...s })) }));
}

// ── Connect ──────────────────────────────────────────────────────────────────

/** A problem with the connect boxes as a sentence, or null. configured: ServOS holds a key. */
export function connectProblem({ biz_id, api_username, api_key } = {}, { configured = true } = {}) {
  if (!String(biz_id || '').trim()) return 'Type your UrbanPiper business id.';
  const u = String(api_username || '').trim(), k = String(api_key || '').trim();
  if (!!u !== !!k) return 'Type both the API user and the API key, or leave both empty.';
  if (!u && !configured) return 'ServOS has no UrbanPiper key yet. Type the API user and key you were given.';
  return null;
}

// ── Settings ─────────────────────────────────────────────────────────────────

/**
 * Round 3 (guide 11): Deliveroo and Just Eat ignore our Accept and refuse our Reject (urbanpiper-map
 * PLATFORM_IGNORES), so their orders are always accepted on their own tablet: not a choice.
 */
export const TABLET_ONLY = TABLET_DEFAULT;
export const isTabletOnly = (code) => TABLET_ONLY.includes(String(code || '').toLowerCase());
export function tabletOnlyReason(code) {
  const name = platformName(code);
  return `${name} does not take Accept or Reject from the POS, so ${name} orders are accepted on the ${name} tablet.`;
}

/** Accepted on the platform's own tablet (true) or in ServOS (false), per platform. Tablet only apps are always true. */
export function acceptsFor(policy, codes) {
  const saved = policy?.platform_accepts && typeof policy.platform_accepts === 'object' ? policy.platform_accepts : {};
  const out = {};
  for (const c of codes || []) out[c] = isTabletOnly(c) ? true : (c in saved ? !!saved[c] : false);
  return out;
}

/** Store details offers the country's apps, plus any already picked. */
export function storePlatformChoices(country, picked) {
  const list = platformsForCountry(country);
  for (const p of picked || []) if (!list.includes(p)) list.push(p);
  return list;
}

/** Which platforms the Settings tab lists: the store's, else the country's. */
export function settingsPlatforms(status, country) {
  const picked = Array.isArray(status?.store?.platforms) ? status.store.platforms.map((p) => String(p).toLowerCase()) : [];
  const reported = Array.isArray(status?.platforms) ? status.platforms.map((p) => String(p?.code || '').toLowerCase()) : [];
  const all = [...new Set([...picked, ...reported].filter(Boolean))];
  return all.length ? all : platformsForCountry(country);
}

export function prepMinutesProblem(v) {
  const n = Number(v);
  if (v === '' || v == null || !Number.isFinite(n)) return 'Type the prep time in minutes.';
  if (n < 1 || n > 180) return 'Prep time must be between 1 and 180 minutes.';
  return null;
}

// ── Menu refs (CSV) ──────────────────────────────────────────────────────────

/**
 * Every ref UrbanPiper knows our menu by (our own ids), as CSV text: categories, items, option
 * groups and options. Like the HubRise download.
 */
export function refsCsv({ categories = [], items = [], groups = [] } = {}) {
  const rows = [['Type', 'Name', 'UrbanPiper ref']];
  for (const c of categories || []) rows.push(['Category', c.label || c.name || '', c.id]);
  for (const it of (items || []).filter((x) => !x.archived)) rows.push([it.parent_id ? 'Size' : 'Item', it.menu_name || it.name || '', it.id]);
  for (const g of groups || []) {
    rows.push(['Option group', g.name || '', g.id]);
    for (const o of g.options || []) rows.push(['Option', o.name || '', o.itemId || o.id]);
  }
  const csv = rows.map((r) => r.map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  return { csv, count: rows.length - 1 };
}

/**
 * Round 2: the refs CSV from what was last sent (urbanpiper-connect menu_refs rows
 * [{ kind, name, ref, local_id }]). Right for a Multi site menu too, where the ref is not our own id.
 */
const KIND_WORDS = { category: 'Category', categories: 'Category', item: 'Item', items: 'Item', option_group: 'Option group', option_groups: 'Option group', option: 'Option', options: 'Option', size: 'Size' };
export function refsCsvFromRows(rows) {
  const out = [['Type', 'Name', 'UrbanPiper ref', 'ServOS id']];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !r.ref) continue;
    const k = String(r.kind || '').toLowerCase();
    out.push([KIND_WORDS[k] || (k ? k[0].toUpperCase() + k.slice(1).replace(/_/g, ' ') : ''), r.name || '', r.ref, r.local_id || '']);
  }
  const csv = out.map((r) => r.map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
  return { csv, count: out.length - 1 };
}

/** Round 2: auto accept per platform (policy.auto_accept, default off). Only for apps accepted in ServOS. */
export function autoAcceptFor(policy, codes) {
  const saved = policy?.auto_accept && typeof policy.auto_accept === 'object' ? policy.auto_accept : {};
  const out = {};
  for (const c of codes || []) out[c] = saved[c] === true;
  return out;
}

// ── Times ────────────────────────────────────────────────────────────────────

/** "14:02" today, "Mon 14:02" this week, else "3 Dec 14:02". */
export function whenWords(ts, nowMs = Date.now(), locale) {
  if (!ts) return 'never';
  const d = new Date(ts);
  if (!Number.isFinite(d.getTime())) return 'never';
  const now = new Date(nowMs);
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `today at ${time}`;
  const days = Math.abs(nowMs - d.getTime()) / 86_400_000;
  if (days < 6) return `${d.toLocaleDateString(locale, { weekday: 'long' })} at ${time}`;
  return `${d.toLocaleDateString(locale, { day: 'numeric', month: 'short' })} at ${time}`;
}

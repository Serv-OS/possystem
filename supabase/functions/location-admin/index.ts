// supabase/functions/location-admin/index.ts
// MARKER 5.11.101 location-admin ops currency sync
//
// Back-office writes to the PLATFORM DB `locations` row.
//
// WHY THIS EXISTS
//   Migration 20260805c section B dropped `locations_anon_update` (which was
//   USING(true) WITH CHECK(true)) and revoked anon's UPDATE grant on the
//   platform `locations` table. That policy let any holder of the public anon
//   key — which ships in the browser bundle — rewrite every column of every
//   venue: switch off age verification, change the QR service charge, or
//   repoint `ops_location_id` so a venue's online orders land in another
//   tenant's database. Closing it was right; it also broke nine Back Office
//   screens that wrote the row directly from the browser. Those writes now
//   come through here, under the service role, behind an explicit fence.
//
// THE FENCE (in this order — do not reorder)
//   1. A bearer token is required, and it must belong to a REAL signed-in user
//      (anonymous sessions are refused — a BO writer is never an anon session).
//   2. The caller must have user_locations access to the OPS location id in the
//      body, or be a super_admin.
//   3. Only then is the ops id mapped to the platform row, SERVER-side. The
//      body carries the ops id ONLY: if it carried the platform id we would be
//      trusting the client's claim about which ops location it maps to, which
//      is the exact pivot this work closes.
//
// THE COLUMN WHITELIST
//   LOCATION_FIELDS is the union of what the nine BO screens actually write.
//   Anything else is REJECTED with 400, never silently dropped — a silent drop
//   is how an operator ends up believing a setting saved when it didn't.
//   DENIED is a second, explicit list on top, so a future careless append to
//   LOCATION_FIELDS cannot reopen the hole. Every browser-side clamp is
//   re-applied here: once the write is remote, the client's clamp is advisory.
//
//   save_location             { ops_location_id, patch:{...} }  → whitelisted cols
//   patch_branding            { ops_location_id, patch:{...} }  → online_branding MERGE
//                                                                (BRANDING_FIELDS, same discipline)
//   reset_challenge21_counter { ops_location_id }               → counter = 0
//   save_reader_settings      { ops_location_id, patch:{...} }  → location_reader_settings upsert
//                                                                (six columns, database fence stage 1 P2)
//
// THE VENUE CLOCK (v5.11.84, multi site stock Drop 0, plan 7.3 step 15)
//   The Ops database keeps its own copy of each venue's clock (venue_clock: timezone and business
//   day start), because stock day totals are bucketed in the Ops database and it cannot read the
//   Platform. After save_location changes timezone or business_day_start on the Platform row, the
//   new clock is sent to Ops (venue_clock_sync, service role, keyed by the Platform row's
//   ops_location_id). A failure there is logged and never fails the save: the stock-nightly run
//   copies every venue's clock again each night.
//
// Requires migration 20260806_PLATFORM_location_rpcs.sql on the platform DB
// (location_branding_merge / challenge21_reset).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { cleanReaderSettingsPatch } from '../_shared/readerSettingsPatch.js';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { ensureVenueService } from '../_shared/otpService.ts';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const opsAdmin = createClient(Deno.env.get('SUPABASE_URL') ?? '', SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
const platformAdmin = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });

// ── Whitelist ───────────────────────────────────────────────────────────────
// Union of the nine BO platform-write sites. online_branding is listed because
// it IS a legitimate BO column, but save_location refuses it — it is reachable
// only via patch_branding, which merges server-side (see below).
const LOCATION_FIELDS = new Set([
  // LocationSettings.jsx:284-292
  'timezone', 'currency', 'business_day_start', 'shifts',
  'collection_lead_minutes', 'opening_hours',
  'online_slug', 'online_enabled', 'qr_enabled',
  // OnlineOrdering.jsx:249-251
  'online_menu_id', 'online_collection_lead_min', 'online_delivery_enabled',
  // v5.7.99 busy prep rule: add N minutes for every M live orders, capped.
  'online_busy_step_orders', 'online_busy_step_minutes', 'online_busy_max_minutes',
  // v5.8.18: allow orders in advance (0 = today only, null = 7)
  'online_advance_days',
  // v5.8.8 tipping on the module: {online:{on,pct,default,custom}, qr:{...}}
  'tipping_config',
  // OnlineOrdering.jsx:264-266  (QR core)
  'qr_payment_mode', 'qr_table_mode', 'qr_service_charge_pct',
  // OnlineOrdering.jsx:279-283  (QR tab)
  'qr_tab_pre_auth_amount', 'qr_tab_warning_message',
  'qr_tab_left_open_surcharge_pct', 'qr_tab_left_open_surcharge_fixed',
  'qr_tab_force_close_after_minutes',
  // Challenge21.jsx:137-139
  'challenge_21_enabled', 'challenge_21_alcohol_category_ids', 'challenge_21_trigger_every',
  // MenuAppearance.jsx:169 + review/ReviewCard.jsx:157 — patch_branding only
  'online_branding',
  // MultiLocation.jsx:67
  'name',
]);

// Never settable by a caller, whatever LOCATION_FIELDS grows to say.
//   id / company_id / ops_location_id / ops_db_url — the tenant pivots the
//     dropped policy exposed: retarget the write, move the venue into another
//     tenant, or point it at an attacker's database.
//   payment_processor — routes money; owned by payments-admin (super_admin).
//   challenge_21_counter — a licensing control; only reset_challenge21_counter
//     (here) and the till's own challenge21-counter function may move it.
//   created_at / updated_at — audit fields.
//   latitude / longitude — real columns with no BO writer. Off the list on
//     purpose; do not add "for convenience".
const DENIED = new Set([
  'id', 'company_id', 'ops_location_id', 'ops_db_url', 'payment_processor',
  'challenge_21_counter', 'created_at', 'updated_at', 'latitude', 'longitude',
]);

// ── online_branding whitelist ───────────────────────────────────────────────
// online_branding is PUBLICLY READABLE by design and every /online/<slug> page
// load pulls it on the critical path, so it is not a free-form bag: an unbounded
// jsonb here lets ONE Back Office account push megabytes into the page weight of
// every customer of that venue. Unknown keys are REJECTED, not dropped — same
// reason as LOCATION_FIELDS: a silent drop is how an operator ends up believing
// a setting saved when it didn't.
//
// 's' = string (null or '' clears it), 'b' = boolean. Values are deliberately NOT
// enum-checked: every reader already falls back on an unrecognised value
// (menuTheme.js readTheme, giftHelpers.js buildGiftTheme), and a function that
// rejected a value the UI offers would be a silent save failure.
//
// Maps, not object literals — `BRANDING_FIELDS['constructor']` on a literal
// returns an inherited function and would sail through as a known key.
const BRANDING_FIELDS = new Map<string, 's' | 'b'>([
  // menuTheme.js THEME_DEFAULTS / readTheme  (MenuAppearance.jsx:207-256)
  ['brand_color', 's'], ['header_style', 's'], ['hero_url', 's'], ['logo_url', 's'],
  ['logo_shape', 's'], ['show_open_status', 'b'], ['background', 's'],
  // giftHelpers.js buildGiftTheme — loyalty portal + gift pages
  ['display_name', 's'], ['show_powered_by', 'b'],
  // review/ReviewCard.jsx:171
  ['review_logo_url', 's'],
  // Pre-MenuTheme keys still read as fallbacks (OnlineSurface.jsx:353,
  // ReviewSurface.jsx:33, WaitlistJoinSurface.jsx:63/171). MenuAppearance re-sends
  // whatever it loaded, so rejecting these would break Save outright on any venue
  // branded before v5.5.744.
  ['accent_color', 's'], ['primary_color', 's'], ['foreground', 's'], ['bg_image_url', 's'],
]);

// The only nested objects. A two-level whitelist IS the depth cap — nothing
// deeper is reachable, so there is no recursion to bound.
const BRANDING_SUBFIELDS = new Map<string, Map<string, 's' | 'b'>>([
  // MenuAppearance.jsx:265-279
  ['portal', new Map<string, 's' | 'b'>([['scheme', 's'], ['background', 's'], ['show_hero', 'b']])],
  // MenuAppearance.jsx:287-291
  ['gift', new Map<string, 's' | 'b'>([['card_art_url', 's']])],
  // v5.11.95 Counter collect (src/lib/counterOrder.js): the kiosk tile and the counter QR link,
  // switched on per channel, with the venue's name for it. OnlineOrdering.jsx Counter collect box.
  ['collection', new Map<string, 's' | 'b'>([['kiosk', 'b'], ['qr', 'b'], ['label', 's']])],
]);

const BRANDING_MAX_BYTES = 64 * 1024;   // whole patch, serialised
const BRANDING_MAX_STR = 2048;          // one value — asset URLs are storage URLs, never data: URIs

/** '' when the leaf is acceptable, else why it isn't. */
function badLeaf(t: 's' | 'b', v: unknown): string {
  if (v === null) return '';
  if (t === 'b') return typeof v === 'boolean' ? '' : 'expected true or false';
  if (typeof v !== 'string') return 'expected a string';
  return v.length > BRANDING_MAX_STR ? `longer than ${BRANDING_MAX_STR} characters` : '';
}

/** null when the branding patch is acceptable, else the 400 body. */
function checkBranding(patch: Record<string, unknown>): Record<string, unknown> | null {
  const bytes = new TextEncoder().encode(JSON.stringify(patch)).length;
  if (bytes > BRANDING_MAX_BYTES) {
    return { error: 'branding_too_large', detail: `${bytes} bytes, limit ${BRANDING_MAX_BYTES}` };
  }
  for (const [k, v] of Object.entries(patch)) {
    const sub = BRANDING_SUBFIELDS.get(k);
    if (sub) {
      if (v === null) continue;
      if (!isPlainObject(v)) return { error: 'invalid_value', field: k, detail: 'expected an object' };
      for (const [sk, sv] of Object.entries(v)) {
        const st = sub.get(sk);
        if (!st) return { error: 'unknown_field', field: `${k}.${sk}` };
        const why = badLeaf(st, sv);
        if (why) return { error: 'invalid_value', field: `${k}.${sk}`, detail: why };
      }
      continue;
    }
    const t = BRANDING_FIELDS.get(k);
    if (!t) return { error: 'unknown_field', field: k };
    const why = badLeaf(t, v);
    if (why) return { error: 'invalid_value', field: k, detail: why };
  }
  return null;
}

// Same shape the BO validates against (src/lib/customerUrl.js:216): lowercase
// a-z / digits / hyphens, 3-40 chars, no leading or trailing hyphen.
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])?$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const CURRENCIES = new Set(['GBP', 'USD', 'EUR']);          // src/lib/currency.js:13
const QR_PAYMENT_MODES = new Set(['pay_now', 'open_tab', 'both']);   // OnlineOrdering.jsx:531-533
const QR_TABLE_MODES = new Set(['fixed', 'confirm', 'free']);        // OnlineOrdering.jsx:544-546
const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

// IANA rather than the BO's 16-entry dropdown: the dropdown grows, and a
// function that rejected a zone the UI offers would be a silent save failure.
function isTimezone(v: string): boolean {
  try { Intl.DateTimeFormat('en-GB', { timeZone: v }); return true; } catch { return false; }
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Finite number in [min, max], accepting the numeric strings PostgREST returns. */
function num(v: unknown, min: number, max: number): number | null {
  const n = typeof v === 'string' ? Number(v) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) return null;
  return n;
}
function int(v: unknown, min: number, max: number): number | null {
  const n = num(v, min, max);
  return n === null || !Number.isInteger(n) ? null : n;
}

// Ported from LocationSettings.jsx:274-279 — strip fields the JSONB column
// doesn't expect and coerce times to HH:MM strings.
function cleanShifts(v: unknown): Array<Record<string, string>> | null {
  if (!Array.isArray(v) || v.length > 50) return null;
  return v.map((sh: any) => ({
    id: String(sh?.id || `shift-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`).slice(0, 64),
    name: String(sh?.name || 'Shift').slice(0, 60),
    start: String(sh?.start || '00:00').slice(0, 5),
    end: String(sh?.end || '00:00').slice(0, 5),
  }));
}

// Ported from LocationSettings.jsx:39-56. Days that aren't a valid weekday key
// are dropped; windows missing an open or close are dropped.
function sanitiseOpeningHours(oh: any): Record<string, unknown> | null {
  if (!isPlainObject(oh)) return null;
  const weekly: Record<string, Array<{ open: string; close: string }>> = {};
  for (const d of DAYS) {
    const arr = Array.isArray(oh?.weekly?.[d]) ? oh.weekly[d] : [];
    weekly[d] = arr
      .filter((w: any) => w && typeof w.open === 'string' && typeof w.close === 'string')
      .slice(0, 12)
      .map((w: any) => ({ open: String(w.open).slice(0, 5), close: String(w.close).slice(0, 5) }));
  }
  const closedDates = Array.isArray(oh?.closedDates)
    ? oh.closedDates.filter((d: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(d))).slice(0, 200)
    : [];
  return { weekly, closedDates };
}

/**
 * Coerce one whitelisted column. Returns the value to persist, or an error
 * string. `menus` is on the OPS db, so online_menu_id needs the async check.
 */
async function coerce(key: string, v: unknown, opsLocationId: string): Promise<{ value: unknown } | { err: string }> {
  switch (key) {
    case 'timezone': {
      const s = String(v ?? '');
      return isTimezone(s) ? { value: s } : { err: 'not an IANA timezone' };
    }
    case 'currency': {
      const s = String(v ?? '').toUpperCase();
      return CURRENCIES.has(s) ? { value: s } : { err: 'expected GBP, USD or EUR' };
    }
    case 'business_day_start': {
      const s = String(v ?? '');
      return TIME_RE.test(s) ? { value: s } : { err: 'expected HH:MM' };
    }
    case 'tipping_config': {
      // {online:{on,pct[],default,custom}, qr:{...}, kiosk:{...}}. Keys beyond the
      // three modules are dropped; pct is capped at 12 values in (0,100].
      // kiosk (the new kiosk design, src/lib/tipping.js normaliseKioskTipRule): at most
      // the three lowest percentages and never a custom amount.
      if (v === null) return { value: null };
      if (!isPlainObject(v)) return { err: 'expected an object keyed by module' };
      const out: Record<string, unknown> = {};
      for (const mod of ['online', 'qr', 'kiosk']) {
        const r = (v as Record<string, unknown>)[mod];
        if (!isPlainObject(r)) continue;
        const pctRaw = Array.isArray(r.pct) ? r.pct.slice(0, 12) : [];
        const cleaned = [...new Set(pctRaw.map(Number).filter(n => Number.isFinite(n) && n > 0 && n <= 100).map(n => Math.round(n * 100) / 100))].sort((a, b) => a - b);
        const pct = mod === 'kiosk' ? cleaned.slice(0, 3) : cleaned;
        const def = Number(r.default);
        out[mod] = {
          on: r.on === true,
          pct,
          default: Number.isFinite(def) && pct.includes(def) ? def : null,
          custom: mod === 'kiosk' ? false : r.custom !== false,
        };
      }
      return { value: out };
    }
    case 'shifts': {
      const s = cleanShifts(v);
      return s ? { value: s } : { err: 'expected an array of at most 50 shifts' };
    }
    case 'opening_hours': {
      const o = sanitiseOpeningHours(v);
      return o ? { value: o } : { err: 'expected { weekly, closedDates }' };
    }
    case 'online_slug': {
      if (v === null || v === '') return { value: null };
      const s = String(v).toLowerCase();
      return SLUG_RE.test(s) ? { value: s } : { err: 'invalid_slug' };
    }
    case 'online_enabled':
    case 'qr_enabled':
    case 'online_delivery_enabled':
    case 'challenge_21_enabled':
      return typeof v === 'boolean' ? { value: v } : { err: 'expected a boolean' };
    case 'online_menu_id': {
      if (v === null || v === '') return { value: null };
      const id = String(v);
      // The menu must belong to THIS location — otherwise a BO user could point
      // their online surface at another venue's menu.
      const { data } = await opsAdmin.from('menus').select('id').eq('id', id).eq('location_id', opsLocationId).maybeSingle();
      return data ? { value: id } : { err: 'no such menu at this location' };
    }
    case 'collection_lead_minutes':
    case 'online_advance_days': {
      if (v === null || v === undefined || v === '') return { value: null };
      const n = int(v, 0, 60);
      return n === null ? { err: 'expected a whole number of days, 0 to 60' } : { value: n };
    }
    case 'online_collection_lead_min':
    case 'qr_tab_force_close_after_minutes': {
      const n = int(v, 0, 100_000);
      return n === null ? { err: 'expected a whole number of minutes >= 0' } : { value: n };
    }
    // The busy rule. Empty means "no rule", which is why null is allowed here
    // and a 0 step is treated as off rather than as a divide by zero later.
    case 'online_busy_step_orders':
    case 'online_busy_step_minutes':
    case 'online_busy_max_minutes': {
      if (v === null || v === '' || v === undefined) return { value: null };
      // A step of 500 orders or 500 added minutes is a typo, not a policy.
      const n = int(v, 0, 500);
      return n === null ? { err: 'expected a whole number between 0 and 500' } : { value: n };
    }
    case 'qr_payment_mode': {
      const s = String(v ?? '');
      return QR_PAYMENT_MODES.has(s) ? { value: s } : { err: 'expected pay_now, open_tab or both' };
    }
    case 'qr_table_mode': {
      const s = String(v ?? '');
      return QR_TABLE_MODES.has(s) ? { value: s } : { err: 'expected fixed, confirm or free' };
    }
    // 0-50 mirrors the DB CHECKs added by 20260805c B3, which stay the backstop.
    case 'qr_service_charge_pct':
    case 'qr_tab_left_open_surcharge_pct': {
      const n = num(v, 0, 50);
      return n === null ? { err: 'expected a percentage between 0 and 50' } : { value: n };
    }
    case 'qr_tab_pre_auth_amount':
    case 'qr_tab_left_open_surcharge_fixed': {
      const n = num(v, 0, 100_000);
      return n === null ? { err: 'expected an amount >= 0' } : { value: n };
    }
    case 'qr_tab_warning_message': {
      if (v === null || v === '') return { value: null };
      if (typeof v !== 'string') return { err: 'expected a string' };
      return { value: v.trim().slice(0, 2000) || null };
    }
    case 'challenge_21_trigger_every': {
      const n = int(v, 1, 1000);
      return n === null ? { err: 'expected a whole number between 1 and 1000' } : { value: n };
    }
    case 'challenge_21_alcohol_category_ids': {
      if (!Array.isArray(v) || v.length > 500) return { err: 'expected an array of category ids' };
      if (!v.every((x) => typeof x === 'string')) return { err: 'category ids must be strings' };
      return { value: v };
    }
    case 'name': {
      const s = String(v ?? '').trim();
      return s ? { value: s.slice(0, 120) } : { err: 'name cannot be empty' };
    }
    default:
      // Unreachable: every LOCATION_FIELDS member has a case above. A new column
      // added without a validator must fail closed, not fall through unchecked.
      return { err: 'no validator for this field' };
  }
}

// ── Fence ───────────────────────────────────────────────────────────────────
import { isVenueWriter } from '../_shared/venueWriter.js';

async function authed(req: Request, opsLocationId: string): Promise<boolean> {
  const token = (req.headers.get('Authorization') ?? '').replace('Bearer ', '').trim();
  if (!token) return false;
  if (token === SERVICE_ROLE) return true;
  const { data: { user } } = await opsAdmin.auth.getUser(token);
  if (!user) return false;
  // A BO writer is never an anonymous session. Kiosk / QR / online / menu-board
  // all hold a valid auth.uid() under signInAnonymously(), so without this the
  // check below would be the only thing standing between the public bundle and
  // this function — and an anon user has no user_locations row anyway, so this
  // is belt-and-braces rather than the load-bearing arm.
  if (user.is_anonymous) return false;
  // One rule, shared with the database (migration 20260921u): a link row, a super
  // admin, or an owner acting inside their own organisation. This function saves
  // venue settings, so it is the first thing a new venue's owner touches — it
  // must not be stricter than the policies that let them in.
  return await isVenueWriter(opsAdmin, user, opsLocationId);
}

// ops id → platform row. ops_location_id FIRST, id as the legacy fallback —
// the same order every BO screen uses to READ the row (LocationSettings.jsx:160/167,
// OnlineOrdering.jsx:118/121, MenuAppearance.jsx:141/142). Resolving differently
// from the screen that read it would write a different tenant's row. Sequential,
// not .or(): with .or() a row whose id equals another row's ops_location_id makes
// maybeSingle() error or pick arbitrarily.
async function resolvePlatformLocation(opsLocationId: string) {
  let { data } = await platformAdmin.from('locations')
    .select('id, company_id, ops_location_id, name')
    .eq('ops_location_id', opsLocationId).maybeSingle();
  if (!data) {
    const fb = await platformAdmin.from('locations')
      .select('id, company_id, ops_location_id, name')
      .eq('id', opsLocationId).maybeSingle();
    data = fb.data;
  }
  return data;
}

// v5.11.84: send the venue's clock to the Ops copy (venue_clock_sync, 20261021a). Never throws and
// never fails the caller: a missing function (before 20261021a) or any error is logged only.
// 'HH:MM' or null; a Platform time column reads back as 'HH:MM:SS'.
const clockTime = (v: unknown): string | null => {
  const m = /^\s*(\d{1,2}):(\d{2})/.exec(String(v ?? ''));
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
};
async function syncVenueClock(loc: { id: string; ops_location_id?: string | null }, ops: string): Promise<void> {
  try {
    const { data: cur, error: readErr } = await platformAdmin.from('locations')
      .select('timezone, business_day_start').eq('id', loc.id).maybeSingle();
    if (readErr || !cur) { console.error('[location-admin] venue clock: could not read the saved clock', readErr?.message || 'no row'); return; }
    // venue_clock.timezone is required: a venue with none on the Platform keeps its Ops clock row
    // (or the nightly lists it as having no clock), never a guessed zone
    if (!(cur as any).timezone) { console.error('[location-admin] venue clock: the venue has no timezone, nothing sent'); return; }
    const row = {
      ops_location_id: loc.ops_location_id || ops,
      platform_location_id: loc.id,
      timezone: (cur as any).timezone || null,
      business_day_start: clockTime((cur as any).business_day_start),
    };
    const { error } = await opsAdmin.rpc('venue_clock_sync', { p_rows: [row] });
    if (error) console.error('[location-admin] venue clock: venue_clock_sync', error.message);
  } catch (e) {
    console.error('[location-admin] venue clock', String((e as Error)?.message || e));
  }
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  let body: any;
  try { body = await req.json(); } catch { return json({ error: 'invalid json' }, 400); }
  const action = String(body?.action ?? '').trim();
  const ops = String(body?.ops_location_id ?? '').trim();
  if (!action || !ops) return json({ error: 'action and ops_location_id required' }, 400);
  if (!(await authed(req, ops))) return json({ error: 'no access to this location' }, 403);

  const loc = await resolvePlatformLocation(ops);
  if (!loc) return json({ error: 'location not found in platform DB' }, 404);

  // ── save_location ─────────────────────────────────────────────────────────
  if (action === 'save_location') {
    const patch = body.patch;
    if (!isPlainObject(patch)) return json({ error: 'patch must be an object' }, 400);
    const keys = Object.keys(patch);
    if (!keys.length) return json({ error: 'patch is empty' }, 400);

    const row: Record<string, unknown> = {};
    for (const k of keys) {
      // Deny-list first, so a denied column can never be shadowed by a
      // whitelist entry. Reject on the FIRST bad key — never filter and carry on.
      if (DENIED.has(k) || !LOCATION_FIELDS.has(k)) return json({ error: 'unknown_field', field: k }, 400);
      if (k === 'online_branding') {
        return json({ error: 'use_patch_branding', field: k }, 400);
      }
      const got = await coerce(k, patch[k], ops);
      if ('err' in got) {
        if (got.err === 'invalid_slug') return json({ error: 'invalid_slug' }, 400);
        return json({ error: 'invalid_value', field: k, detail: got.err }, 400);
      }
      row[k] = got.value;
    }

    // tipping_config is MERGED one module at a time into what is stored, so the kiosk
    // tipping editor and Online Ordering can never wipe each other's modules (mirrored in
    // src/lib/tipping.js mergeTippingConfig). null still clears everything.
    if (isPlainObject(row.tipping_config)) {
      const { data: cur } = await platformAdmin.from('locations')
        .select('tipping_config').eq('id', loc.id).maybeSingle();
      const stored = (cur as Record<string, unknown> | null)?.tipping_config;
      row.tipping_config = {
        ...(isPlainObject(stored) ? stored : {}),
        ...(row.tipping_config as Record<string, unknown>),
      };
    }

    // Device lock (stage 4, 3 Dec 2026): online ordering and QR ordering each count as one device
    // on the plan. Switching one ON at a full site is refused; switching off, or saving it on when it
    // already was, is never refused. Fails open: no usage figures = allowed.
    if (row.online_enabled === true || row.qr_enabled === true) {
      try {
        const { data: cur } = await platformAdmin.from('locations')
          .select('online_enabled, qr_enabled').eq('id', loc.id).maybeSingle();
        const adding = (row.online_enabled === true && !(cur as any)?.online_enabled ? 1 : 0)
          + (row.qr_enabled === true && !(cur as any)?.qr_enabled ? 1 : 0);
        if (adding > 0) {
          const { data: u, error: uErr } = await opsAdmin.rpc('location_device_usage', { p_location: ops });
          const allow = u && (u as any).allowance != null ? Number((u as any).allowance) : null;
          if (!uErr && allow != null && Number((u as any).used) + adding > allow) {
            return json({
              code: 'device_limit',
              error: `Online and QR ordering each count as one device on your plan. This site has used ${(u as any).used} of its ${allow} devices. Remove a device, or ask us to move you to a bigger plan.`,
              used: (u as any).used, allowance: allow,
            }, 409);
          }
        }
      } catch (e) { console.error('[location-admin] device limit check:', String((e as Error)?.message || e)); }
    }

    // .select() forces a round-trip on the actual mutated row: a PostgREST
    // UPDATE that matches nothing RESOLVES with 0 rows rather than erroring, so
    // without this the caller cannot tell "saved" from "silently dropped".
    // Echo only the patched columns — selecting the whole whitelist would fail
    // the save outright on a DB where one column's migration hasn't been run.
    const { data, error } = await platformAdmin.from('locations')
      .update(row).eq('id', loc.id)
      .select(['id', ...Object.keys(row)].join(', ')).maybeSingle();
    if (error) {
      // online_slug is UNIQUE platform-wide (20260508_online_slug.sql:14).
      if ((error as any).code === '23505' && 'online_slug' in row) return json({ error: 'slug_taken' }, 409);
      return json({ error: error.message }, 500);
    }
    if (!data) return json({ error: 'update matched 0 rows' }, 500);
    if ('timezone' in row || 'business_day_start' in row) await syncVenueClock(loc, ops);
    // v5.11.101: the Ops copy of the venue's currency follows the Platform one. The region pack
    // (US sites: dollars, US phone numbers, US payroll) reads it on the server (staff-portal,
    // workforce-compute, manager-approve, workforce-clock), so a venue switched to USD here must be
    // a US venue there too. Never fails the save (the Platform row is the record).
    // Device lock: the Ops copy of the channel switches, which the pairing check counts. Never fails the save.
    if ('online_enabled' in row || 'qr_enabled' in row) {
      try {
        const copy: Record<string, unknown> = {};
        if ('online_enabled' in row) copy.online_enabled = !!row.online_enabled;
        if ('qr_enabled' in row) copy.qr_enabled = !!row.qr_enabled;
        const { error: chErr } = await opsAdmin.from('locations').update(copy).eq('id', ops);
        if (chErr) console.error('[location-admin] ops channel copy:', chErr.message);
      } catch (e) { console.error('[location-admin] ops channel copy:', String((e as Error)?.message || e)); }
    }
    if ('currency' in row && row.currency) {
      try {
        const { error: curErr } = await opsAdmin.from('locations').update({ currency: row.currency }).eq('id', ops);
        if (curErr) console.error('[location-admin] ops currency sync:', curErr.message);
      } catch (e) { console.error('[location-admin] ops currency sync:', String((e as Error)?.message || e)); }
    }
    // 22 Oct 2026 (v5.11.94): a renamed venue's loyalty code texts must carry the new name at
    // once. The venue's own Twilio Verify service is renamed (or made) now, through the one
    // shared repair; the answer carries the result for the screen to show. It never fails the
    // save: the nightly audit and the next send try again, and Back Office has a Fix button.
    let service: unknown = null;
    if ('name' in row) {
      try {
        service = await ensureVenueService({ ops: opsAdmin, platform: platformAdmin, opsLocationId: loc.ops_location_id || ops, companyId: loc.company_id || null, fix: true });
      } catch (e) {
        console.error('[location-admin] text service after rename', String((e as Error)?.message || e));
      }
    }
    return json({ ok: true, location: data, service });
  }

  // ── patch_branding ────────────────────────────────────────────────────────
  // Menu appearance and the Review card both write online_branding. Replacing
  // the whole object from a stale snapshot is how one screen wipes the other's
  // edit, so the column is not settable as a whole — only merged, server-side.
  // The patch is whitelisted and size-capped first: this column is public and on
  // every storefront page load's critical path (see BRANDING_FIELDS).
  if (action === 'patch_branding') {
    const patch = body.patch;
    if (!isPlainObject(patch)) return json({ error: 'patch must be an object' }, 400);
    const bad = checkBranding(patch);
    if (bad) return json(bad, 400);
    const { data, error } = await platformAdmin.rpc('location_branding_merge', { p_location_id: loc.id, p_patch: patch });
    if (error) return json({ error: error.message }, 500);
    if (!data) return json({ error: 'update matched 0 rows' }, 500);
    return json({ ok: true, online_branding: data });
  }

  // ── save_reader_settings ──────────────────────────────────────────────────
  // Database fence stage 1 (contract P2). The card reader tipping and idle screen settings
  // on Platform location_reader_settings, written for the venue the fence above allowed.
  // Only the six columns in READER_SETTINGS_FIELDS; the Stripe configuration fields stay
  // server only. Upsert on location_id (the Platform id, resolved server side).
  if (action === 'save_reader_settings') {
    const got = cleanReaderSettingsPatch(body.patch);
    if (!got.ok) return json({ error: got.error, field: got.field ?? null }, 400);
    const { data, error } = await platformAdmin.from('location_reader_settings')
      .upsert({ location_id: loc.id, ...got.row }, { onConflict: 'location_id' })
      .select(['location_id', ...Object.keys(got.row)].join(', ')).maybeSingle();
    if (error) return json({ error: error.message }, 500);
    if (!data) return json({ error: 'update matched 0 rows' }, 500);
    return json({ ok: true, settings: data });
  }

  // ── reset_challenge21_counter ─────────────────────────────────────────────
  // Forced to 0. The caller cannot supply a value: an arbitrary counter is a
  // licensing knob — set it high and the prompt fires early, low and it never
  // fires at all.
  if (action === 'reset_challenge21_counter') {
    const { data, error } = await platformAdmin.rpc('challenge21_reset', { p_location_id: loc.id });
    if (error) return json({ error: error.message }, 500);
    if (!data?.ok) return json({ error: 'update matched 0 rows' }, 500);
    return json({ ok: true, counter: 0 });
  }

  return json({ error: `unknown action: ${action}` }, 400);
});

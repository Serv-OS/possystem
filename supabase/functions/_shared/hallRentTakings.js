// hallRentTakings.js: a food hall's OFFICE SITE takes the rent of its kitchens (31 Dec 2026).
//
// Owner request, 31 Dec 2026: the hall's office site (food_hall_company.hall_location_id) "earns its money
// from the rent %, this location will have staff associated with it for labour but the % of the
// rent is the takings not whats processed through the sales channels", "everywhere, and into Xero
// and QuickBooks as rent income".
//
// The figure is worked out ONCE, in the database (20270215a: food_hall_office_rent, from
// food_hall_rent_days): each kitchen's net sales that business day (the Daily trading net the rent
// report uses) x its rent % that day (dated rates), rounded to the penny once a day and never below
// 0, added across the kitchens. Every screen and edge function reads that answer through this
// file, so the rent report, the Owner app, Daily trading, Head office, Workforce and the accounts
// agree to the penny. The office site's own sales (normally none) stay as they are; the rent is
// added on top as net sales (no VAT is worked out on it) and named `rent` beside them.
//
// Worked example (one day): Pizza 1,000.00, Tacos 800.00, Bar 1,200.00 net, all at 15%:
// 150.00 + 120.00 + 180.00 = 450.00 of takings at the office site. Office staff 2 x 8 h x 12.00 =
// 192.00 of labour, so labour is 42.67% of takings (about 43%).
//
// RULES
//   1. A company with no food hall is unchanged: the database answers {} after one cheap look, and
//      nothing is added anywhere.
//   2. Before 20270215a is run the function is missing (42883, PGRST202, naming the function): the
//      answer is "no office sites", so every figure is exactly what it was.
//   3. Any other failure is never shown as rent of 0 at a hall office: the caller gets `error`
//      and decides (screens say so; reports carry on with the sales they have).
//
// PURE apart from the client handed in: runs under node --test, in Deno and in the browser.

export const OFFICE_RENT_RPC = 'food_hall_office_rent';
export const RENT_DAYS_RPC = 'food_hall_rent_days';
export const RATES_ADMIN_RPC = 'food_hall_rent_rates_admin';
/** Said wherever the rent could not be read (review 31 Dec 2026): never shown as rent of 0. */
export const HALL_RENT_UNREAD = 'Hall rent could not be read';
const RENT_FUNCTIONS = [OFFICE_RENT_RPC, RENT_DAYS_RPC, RATES_ADMIN_RPC];
const MISSING_CODES = new Set(['42883', 'PGRST202']);
const MAX_DAYS = 400;

const YMD = /^\d{4}-\d{2}-\d{2}$/;
// Only real site ids are asked about (a demo id such as 'loc-demo' would make the database refuse the list).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/**
 * Is this error "the SQL has not run yet": ONE of these rent functions itself is missing (review 31
 * Dec: a function or table missing INSIDE them, or any other failure, is a real failure and is said).
 */
export function rentSqlMissing(error, names = RENT_FUNCTIONS) {
  if (!error) return false;
  const text = `${error.message || ''} ${error.details || ''} ${error.hint || ''}`;
  const ours = names.some((n) => new RegExp(`\\b(public\\.)?${n}\\b`).test(text));
  if (!ours) return false;
  if (MISSING_CODES.has(String(error.code || ''))) return true;
  return /could not find the function|function .* does not exist/i.test(text);
}

function addDaysYmd(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * One office site's answer from the database, in pence and plain keys.
 * @returns {{ orgId: string|null, currency: string|null, rentPence: number, days: Record<string, { rentPence: number, kitchens: number }> }}
 */
export function officeFromRow(row) {
  const days = {};
  let total = 0;
  for (const [day, v] of Object.entries(row?.days && typeof row.days === 'object' ? row.days : {})) {
    if (!YMD.test(day)) continue;
    const rentPence = Math.round(num(v?.rent_pence));
    // The rent total only (review 31 Dec: no kitchen's sales); kitchens: those paying rent that day.
    days[day] = { rentPence, kitchens: Math.round(num(v?.kitchens)) };
    total += rentPence;
  }
  return {
    orgId: row?.org_id || null, currency: row?.currency ? String(row.currency).toUpperCase() : null, rentPence: total, days,
    // second review: the office's first day, and the earliest day still open at any kitchen (a day
    // before it is final everywhere); null when the database does not say.
    since: YMD.test(String(row?.since || '')) ? String(row.since) : null,
    kitchensToday: YMD.test(String(row?.kitchens_today || '')) ? String(row.kitchens_today) : null,
  };
}

/** Merge two answers for the same office (a long range asked in parts). */
function mergeOffice(a, b) {
  if (!a) return b;
  return { ...a, orgId: a.orgId || b.orgId, currency: a.currency || b.currency, rentPence: a.rentPence + b.rentPence, days: { ...a.days, ...b.days }, since: a.since || b.since, kitchensToday: a.kitchensToday || b.kitchensToday };
}

/**
 * The office sites among `locationIds` and their rent per business day. Never throws.
 * @param {{ rpc: Function }} client  an Ops client (service role in edge functions, the signed in person in the browser)
 * @param {string[]} locationIds  Ops location ids
 * @param {string} fromDay  'YYYY-MM-DD'
 * @param {string} toDay    'YYYY-MM-DD'
 * @returns {Promise<{ offices: Record<string, ReturnType<typeof officeFromRow>>, missing: boolean, error: string|null }>}
 */
export async function fetchOfficeRent(client, locationIds, fromDay, toDay) {
  const ids = [...new Set((Array.isArray(locationIds) ? locationIds : []).map((x) => String(x || '').trim()).filter((x) => UUID.test(x)))];
  const none = { offices: {}, missing: false, error: null };
  if (!ids.length || !client || typeof client.rpc !== 'function' || !YMD.test(String(fromDay)) || !YMD.test(String(toDay)) || toDay < fromDay) return none;
  const offices = {};
  try {
    for (let from = fromDay; from <= toDay; from = addDaysYmd(from, MAX_DAYS + 1)) {
      const end = addDaysYmd(from, MAX_DAYS);
      const to = end < toDay ? end : toDay;
      const { data, error } = await client.rpc(OFFICE_RENT_RPC, { p_locations: ids, p_from: from, p_to: to });
      if (error) {
        if (rentSqlMissing(error)) return { offices: {}, missing: true, error: null };
        return failedRead(client, ids, error.message || 'Could not read the food hall rent.');
      }
      for (const [id, row] of Object.entries(data && typeof data === 'object' && !Array.isArray(data) ? data : {})) {
        if (!ids.includes(id)) continue;   // never a site nobody asked about
        offices[id] = mergeOffice(offices[id], officeFromRow(row));
      }
    }
  } catch (e) {
    return failedRead(client, ids, e?.message || 'Could not read the food hall rent.');
  }
  return { offices, missing: false, error: null };
}

/**
 * Second review (31 Dec 2026): is any of these sites, or was it ever, a food hall office site?
 * One light read of food_hall_office_periods (the service role, or a login that can open the site).
 * true / false, or null when it could not be read. A table that is not there yet is false.
 */
export async function isHallOffice(client, locationIds) {
  const ids = [...new Set((Array.isArray(locationIds) ? locationIds : []).map((x) => String(x || '').trim()).filter((x) => UUID.test(x)))];
  if (!ids.length) return false;
  if (!client || typeof client.from !== 'function') return null;
  try {
    const { data, error } = await client.from('food_hall_office_periods').select('office_location_id').in('office_location_id', ids).limit(1);
    if (error) {
      const code = String(error.code || '');
      if (code === '42P01' || code === 'PGRST205' || /food_hall_office_periods/.test(String(error.message || '')) && /does not exist|could not find/i.test(String(error.message || ''))) return false;
      return null;
    }
    return Array.isArray(data) && data.length > 0;
  } catch { return null; }
}

// The rent read failed. Said ("error") only for a site that is or was a hall office: a company with
// no food hall is never warned or held. When even that cannot be told, `unsure` carries the words:
// screens stay quiet, and the accounts treat it as a failed read of the day (tried again).
async function failedRead(client, ids, message) {
  const office = await isHallOffice(client, ids);
  if (office === false) return { offices: {}, missing: false, error: null };
  if (office === true) return { offices: {}, missing: false, error: message };
  return { offices: {}, missing: false, error: null, unsure: message };
}

/** An office's rent on one business day, major units (0 when none or not an office). */
export function rentOnDay(office, day) {
  return office?.days?.[day] ? office.days[day].rentPence / 100 : 0;
}

/** An office's rent over business days from..to (inclusive), in pence. */
export function rentPenceBetween(office, from, to) {
  let p = 0;
  for (const [day, v] of Object.entries(office?.days || {})) if ((!from || day >= from) && (!to || day <= to)) p += v.rentPence;
  return p;
}

/**
 * Add the rent to a day's sales figure in place: net and gross go up by the rent (rent is
 * takings; no tax is worked out on it), and `rent` says how much of them it is. Returns `agg`.
 */
export function addRentInto(agg, rentMajor) {
  const r = num(rentMajor);
  if (!agg || !r) return agg;
  agg.net = num(agg.net) + r;
  agg.gross = num(agg.gross) + r;
  agg.rent = Math.round((num(agg.rent) + r) * 100) / 100;
  return agg;
}

/**
 * Add an office's rent into a map of day -> sales figure, making a day that is not there with
 * `make()` (an office site usually sells nothing, so most days are new). Only days from..to.
 * Returns the map.
 */
export function addRentToDays(byDay, office, { make = () => ({ net: 0, gross: 0 }), from = null, to = null } = {}) {
  if (!byDay || !office) return byDay;
  for (const [day, v] of Object.entries(office.days || {})) {
    if (!v.rentPence) continue;
    if ((from && day < from) || (to && day > to)) continue;
    addRentInto((byDay[day] ??= make()), v.rentPence / 100);
  }
  return byDay;
}

/**
 * Labour as a percent of takings, the way every screen shows it (2 places), or null with no takings.
 * The worked example: 192.00 of labour on 450.00 of rent is 42.67.
 */
export function labourPct(labour, takings) {
  const t = num(takings);
  return t > 0 ? Math.round((num(labour) / t) * 10000) / 100 : null;
}

// -- Review 31 Dec 2026: rent is posted to the books only when the office site has its own ---------
// When the office site and any kitchen of the hall post to the SAME Xero organisation or QuickBooks
// company, the rent is money inside one company (the kitchens' sales are already in those books),
// so it is never posted there. food_hall_office_books (20270215a) answers for one office site:
// { xero_shared, qbo_shared } (true: shares the books with at least one kitchen).
export const OFFICE_BOOKS_RPC = 'food_hall_office_books';
export const SHARED_BOOKS_WORDS = 'Rent is not posted: the hall and its kitchens share these books, so the rent is inside one company.';
export const RENT_NOT_FINAL_WORDS = 'This day waits until every food hall kitchen\'s business day for it has ended, so the rent sent is the whole day\'s. The next run sends it.';
export const BOOKS_UNKNOWN_WORDS = 'Rent is not posted yet: ServOS could not check whether the hall and its kitchens share these books. It tries again on the next run.';

/**
 * Do the office site's books (system 'xero' | 'qbo') hold any kitchen of its hall too?
 * Returns { shared: boolean|null, error } (shared null: could not tell, so do NOT post).
 */
export async function officeSharesBooks(sb, officeId, system) {
  try {
    const { data, error } = await sb.rpc(OFFICE_BOOKS_RPC, { p_office: officeId });
    if (error) return { shared: null, error: error.message || 'could not read' };
    const v = data && typeof data === 'object' ? data[system === 'qbo' ? 'qbo_shared' : 'xero_shared'] : undefined;
    if (typeof v !== 'boolean') return { shared: null, error: 'no answer' };
    return { shared: v, error: null };
  } catch (e) {
    return { shared: null, error: e?.message || String(e) };
  }
}

/** True when the office site shares these books (system 'xero' | 'qbo') with a kitchen (the card note). */
export function sharesBooksFrom(data, system) {
  if (!data || typeof data !== 'object' || !data.office) return false;
  return data[system === 'qbo' ? 'qbo_shared' : 'xero_shared'] === true;
}

/** The rent decision for the books: 'post', 'shared' (never posted) or 'unknown' (wait, try again). */
export function rentBooksVerdict(books) {
  if (books?.shared === false) return 'post';
  if (books?.shared === true) return 'shared';
  return 'unknown';
}

/**
 * Review 31 Dec 2026 (Xero): the rent journal goes only where the day's own post went through: ok,
 * already in Xero, or a day with no sales (an office site sells little). A held day (sign in), a
 * refused or failed day, a day still trading, a busy day or a replace in flight sends no rent.
 * A dry run previews it whenever the preview itself answered.
 */
export function dayLetsRentGo(status, body, dryRun = false) {
  if (!body || typeof body !== 'object') return false;
  if (Number(status) >= 400 || body.error || body.held || body.busy) return false;
  if (dryRun) return !!body.dryRun || !!body.empty;
  return body.ok === true;
}

/**
 * Review 31 Dec 2026 (QuickBooks): why the day waits for the rent, or null. A hold found before the
 * plan (rent unread, books unknown) wins; else a plan whose rent accounts are not chosen holds the
 * day (its warning's words), so an office site's day is never logged 'empty' or 'ok' without its
 * rent: once the accounts are chosen the nightly catch up and a re-send post it.
 */
export function qboRentHold(before, warnings = []) {
  if (before) return before;
  const w = (warnings || []).find((x) => x?.code === 'rent_not_mapped');
  return w ? w.message : null;
}

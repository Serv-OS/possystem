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
//   2. Before 20270215a is run the function is missing (42883, 42P01, PGRST202, PGRST205): the
//      answer is "no office sites", so every figure is exactly what it was.
//   3. Any other failure is never shown as rent of 0 at a hall office: the caller gets `error`
//      and decides (screens say so; reports carry on with the sales they have).
//
// PURE apart from the client handed in: runs under node --test, in Deno and in the browser.

export const OFFICE_RENT_RPC = 'food_hall_office_rent';
export const RENT_DAYS_RPC = 'food_hall_rent_days';
const MISSING_CODES = new Set(['42883', '42P01', 'PGRST202', 'PGRST205']);
const MAX_DAYS = 400;

const YMD = /^\d{4}-\d{2}-\d{2}$/;
// Only real site ids are asked about (a demo id such as 'loc-demo' would make the database refuse the list).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** Is this error "the SQL has not run yet" (the function or table is missing)? */
export function rentSqlMissing(error) {
  if (!error) return false;
  const code = String(error.code || '');
  if (MISSING_CODES.has(code)) return true;
  const text = `${error.message || ''} ${error.details || ''} ${error.hint || ''}`;
  return /could not find the function|function .* does not exist|relation .* does not exist|could not find the table/i.test(text);
}

function addDaysYmd(ymd, n) {
  const d = new Date(`${ymd}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * One office site's answer from the database, in pence and plain keys.
 * @returns {{ orgId: string|null, currency: string|null, rentPence: number, days: Record<string, { rentPence: number, netPence: number, kitchens: number }> }}
 */
export function officeFromRow(row) {
  const days = {};
  let total = 0;
  for (const [day, v] of Object.entries(row?.days && typeof row.days === 'object' ? row.days : {})) {
    if (!YMD.test(day)) continue;
    const rentPence = Math.round(num(v?.rent_pence));
    days[day] = { rentPence, netPence: Math.round(num(v?.net_pence)), kitchens: Math.round(num(v?.kitchens)) };
    total += rentPence;
  }
  return { orgId: row?.org_id || null, currency: row?.currency ? String(row.currency).toUpperCase() : null, rentPence: total, days };
}

/** Merge two answers for the same office (a long range asked in parts). */
function mergeOffice(a, b) {
  if (!a) return b;
  return { orgId: a.orgId || b.orgId, currency: a.currency || b.currency, rentPence: a.rentPence + b.rentPence, days: { ...a.days, ...b.days } };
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
        return { offices: {}, missing: false, error: error.message || 'Could not read the food hall rent.' };
      }
      for (const [id, row] of Object.entries(data && typeof data === 'object' && !Array.isArray(data) ? data : {})) {
        if (!ids.includes(id)) continue;   // never a site nobody asked about
        offices[id] = mergeOffice(offices[id], officeFromRow(row));
      }
    }
  } catch (e) {
    return { offices: {}, missing: false, error: e?.message || 'Could not read the food hall rent.' };
  }
  return { offices, missing: false, error: null };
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

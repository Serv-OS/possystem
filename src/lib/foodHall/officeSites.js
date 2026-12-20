// src/lib/foodHall/officeSites.js
// Peter, 20 Dec 2026: a food hall's hall site is its OFFICE site. It "doesnt actually sell
// anything ... make sure this site doesnt show up as a site you can order from". Head office
// staff still sign in there for the reports, and the table QR codes still open the hall page.
//
// Every customer list of a company's sites (the company order page, the Change location sheet,
// the company website) asks the database which of its sites are office sites and leaves them
// out. If the database cannot be asked (an old database, a slow answer) the list shows as it
// always did: a customer page never fails or empties over this.

export const OFFICE_READ_MS = 1500;

const opsIdOf = (v) => String(v?.ops_location_id || v?.id || '');

/** The office site ids (Ops ids) among these sites, as a Set. Empty on any failure. */
export async function readOfficeSites(client, opsIds, timeoutMs = OFFICE_READ_MS) {
  const ids = [...new Set((opsIds || []).map(String).filter((x) => /^[0-9a-f-]{36}$/i.test(x)))].slice(0, 200);
  if (!client || !ids.length) return new Set();
  let timer;
  try {
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ data: null, error: { message: 'timeout' } }), timeoutMs); });
    const { data, error } = await Promise.race([client.rpc('food_hall_office_sites', { p_locations: ids }), late]);
    if (error || !Array.isArray(data)) return new Set();
    return new Set(data.filter(Boolean).map(String));
  } catch {
    return new Set();
  } finally {
    clearTimeout(timer);
  }
}

/** The list without its office sites. Rows carry ops_location_id (Platform rows) or id (Ops ids). */
export function withoutOfficeSites(list, office) {
  if (!Array.isArray(list)) return [];
  if (!office || !office.size) return list;
  return list.filter((v) => !office.has(opsIdOf(v)));
}

/** Read and filter in one go. */
export async function dropOfficeSites(client, list, timeoutMs = OFFICE_READ_MS) {
  if (!Array.isArray(list) || !list.length) return Array.isArray(list) ? list : [];
  const office = await readOfficeSites(client, list.map(opsIdOf), timeoutMs);
  return withoutOfficeSites(list, office);
}

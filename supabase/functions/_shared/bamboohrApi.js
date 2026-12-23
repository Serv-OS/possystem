// supabase/functions/_shared/bamboohrApi.js  (5.12.338, the BambooHR link)
//
// The calls ServOS makes to BambooHR. Plain JS with the fetch passed in, so the tests can run the
// whole link against a fake BambooHR. Read from BambooHR's own reference (documentation.bamboohr.com,
// 22 Dec 2026):
//   base        https://{companyDomain}.bamboohr.com/api   Basic auth: API key as user, "x" as password
//   people      GET  /v1/employees/directory (403 when the directory is off) else
//               POST /v2/datasets/employee/data
//   lists       GET  /v1/meta/lists        tables GET /v1/meta/tables      time off types GET /v1/meta/time_off/types
//   rows        GET  /v1/employees/{id}/tables/{table}     add POST /v1_1/employees/{id}/tables/{table} (200, no body)
//               change a row POST /v1/employees/{id}/tables/{table}/{rowId}
//   time off    PUT  /v1/employees/{id}/time_off/request   (201, body id)  cancel PUT /v1/time_off/requests/{id}/status
//   files       GET  /v1/employees/{id}/files/view         upload POST /v1/employees/{id}/files/ (multipart, 20 MB)
//   new person  POST /v1/employees (201, body id or Location)
//   429 or 503: wait Retry-After (at most 10 s) and try once more.
// The key is only ever in the Authorization header: never logged, never in an error.

export class BambooError extends Error {
  constructor(message, status = 0, detail = null) {
    super(message);
    this.status = status;
    this.detail = detail;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** btoa that works in Deno, browsers and Node. */
function basic(key) {
  const s = `${key}:x`;
  if (typeof btoa === 'function') return btoa(s);
  return Buffer.from(s).toString('base64');   // eslint-disable-line no-undef
}

/** In plain words for the Back Office card. */
function wordsFor(status, message) {
  if (status === 401) return 'BambooHR refused the API key. Make a new key in BambooHR and connect again.';
  if (status === 403) return message ? `BambooHR said no: ${message}` : 'BambooHR said this key may not do that. The key must belong to a BambooHR admin.';
  if (status === 404) return message ? `BambooHR could not find it: ${message}` : 'BambooHR could not find it.';
  if (status === 406) return message ? `BambooHR refused a value: ${message}` : 'BambooHR refused one of the values sent.';
  if (status === 409) return message ? `BambooHR refused it: ${message}` : 'BambooHR refused it as a clash with what it already holds.';
  if (status === 412) return message ? `BambooHR needs something set up first: ${message}` : 'BambooHR needs something set up first (for pay, a pay schedule).';
  if (status === 413) return 'The file is too big for BambooHR (20 MB at most).';
  if (status === 429) return 'BambooHR asked ServOS to slow down. It will try again shortly.';
  if (status >= 500) return 'BambooHR is not answering just now. It will try again shortly.';
  return message || `BambooHR answered ${status}`;
}

/**
 * A client for one BambooHR company.
 *   { domain, key, fetch }   fetch defaults to the global fetch
 */
export function bambooClient({ domain, key, fetch: f = globalThis.fetch, waitMs = 10000 }) {
  const base = `https://${domain}.bamboohr.com/api`;
  async function call(method, path, { json, form, accept = 'application/json' } = {}, retried = false) {
    const headers = { Authorization: `Basic ${basic(key)}`, Accept: accept };
    let body;
    if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    if (form) body = form;
    let res;
    try { res = await f(`${base}${path}`, { method, headers, body }); }
    catch (e) { throw new BambooError(`Could not reach BambooHR: ${String(e?.message || e)}`, 0); }
    if ((res.status === 429 || res.status === 503) && !retried) {
      const wait = Math.min(waitMs, Math.max(1000, (Number(res.headers.get('retry-after')) || 2) * 1000));
      await sleep(wait);
      return call(method, path, { json, form, accept }, true);
    }
    const text = await res.text();
    let data = null;
    if (text) { try { data = JSON.parse(text); } catch { data = null; } }
    if (!res.ok) {
      const msg = res.headers.get('x-bamboohr-error-message') || (data && (data.message || data.error?.message || data.error)) || '';
      throw new BambooError(wordsFor(res.status, String(msg || '').slice(0, 300)), res.status, { path, method });
    }
    return { status: res.status, data, location: res.headers.get('location') || null };
  }
  return { call, base };
}

const idFrom = (r) => {
  if (r?.data && (r.data.id != null)) return String(r.data.id);
  const m = String(r?.location || '').match(/(\d+)\/?$/) || String(r?.location || '').match(/[?&]id=(\d+)/);
  return m ? m[1] : null;
};

/**
 * 5.12.343: every employee, active or not, for the new starter check (someone who left and comes back
 * must not be added twice). Falls back to the current employees when the dataset cannot be read.
 */
export async function readEveryone(c) {
  try {
    const out = [];
    for (let page = 1; page <= 20; page++) {
      const r = await c.call('POST', '/v2/datasets/employee/data', { json: { fields: ['employeeId', 'firstName', 'lastName', 'email', 'homeEmail', 'status'], page, pageSize: 1000 } });
      for (const row of r.data?.data || []) {
        const f = row.fields || row;
        const id = f.employeeId ?? f.eeid ?? f.id;
        if (id == null) continue;
        out.push({ id: String(id), firstName: f.firstName || '', lastName: f.lastName || '', displayName: `${f.firstName || ''} ${f.lastName || ''}`.trim(), workEmail: f.email || f.workEmail || null, homeEmail: f.homeEmail || null });
      }
      const meta = r.data?.meta || {};
      if (!meta.totalPages || page >= Number(meta.totalPages)) break;
    }
    if (out.length) return out;
  } catch (e) {
    if (!(e instanceof BambooError) || ![400, 403, 404].includes(e.status)) throw e;
  }
  return readEmployees(c);
}

/** Every current employee: [{ id, firstName, lastName, displayName, workEmail, homeEmail }]. */
export async function readEmployees(c) {
  try {
    const r = await c.call('GET', '/v1/employees/directory');
    const list = Array.isArray(r.data?.employees) ? r.data.employees : [];
    if (list.length && list.some((e) => e.workEmail != null || e.firstName != null)) {
      return list.map((e) => ({
        id: String(e.id), firstName: e.firstName || '', lastName: e.lastName || '', displayName: e.displayName || `${e.firstName || ''} ${e.lastName || ''}`.trim(),
        workEmail: e.workEmail || null, homeEmail: e.homeEmail || null,
      }));
    }
  } catch (e) {
    if (!(e instanceof BambooError) || ![403, 404].includes(e.status)) throw e;
  }
  // The directory is off for this company (or shows no names): ask the employee dataset.
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const r = await c.call('POST', '/v2/datasets/employee/data', {
      json: { fields: ['employeeId', 'firstName', 'lastName', 'email', 'homeEmail', 'status'], filter: "status in ('Active')", page, pageSize: 1000 },
    });
    for (const row of r.data?.data || []) {
      const f = row.fields || row;
      const id = f.employeeId ?? f.eeid ?? f.id;
      if (id == null) continue;
      out.push({ id: String(id), firstName: f.firstName || '', lastName: f.lastName || '', displayName: `${f.firstName || ''} ${f.lastName || ''}`.trim(), workEmail: f.email || f.workEmail || null, homeEmail: f.homeEmail || null });
    }
    const meta = r.data?.meta || {};
    if (!meta.totalPages || page >= Number(meta.totalPages)) break;
  }
  return out;
}

/** Location and job title options, and the field ids behind them. */
export async function readLists(c) {
  const r = await c.call('GET', '/v1/meta/lists');
  const lists = Array.isArray(r.data) ? r.data : [];
  const pick = (alias, name) => lists.find((l) => l.alias === alias) || lists.find((l) => String(l.name || '').toLowerCase() === name);
  const names = (l) => (l?.options || []).filter((o) => String(o.archived || 'no') !== 'yes').map((o) => String(o.name)).filter(Boolean);
  const loc = pick('location', 'location'), job = pick('jobTitle', 'job title');
  // 5.12.343: for leavers. The termination lists are sent by option id; their aliases vary, so the name is tried too.
  const opts = (l) => (l?.options || []).filter((o) => String(o.archived || 'no') !== 'yes' && o.name).map((o) => ({ id: String(o.id), name: String(o.name) }));
  const status = pick('employmentHistoryStatus', 'employment status');
  const ttype = pick('terminationTypeId', 'termination type') || pick('terminationType', 'termination type');
  const treason = pick('terminationReasonId', 'termination reason') || pick('terminationReason', 'termination reason');
  return { locations: names(loc), jobTitles: names(job), employmentStatuses: names(status), terminationTypes: opts(ttype), terminationReasons: opts(treason) };
}

export async function readTables(c) {
  const r = await c.call('GET', '/v1/meta/tables');
  return Array.isArray(r.data) ? r.data : [];
}

export async function readTimeOffTypes(c) {
  const r = await c.call('GET', '/v1/meta/time_off/types');
  return (r.data?.timeOffTypes || []).map((t) => ({ id: String(t.id), name: t.name, units: t.units || 'hours' }));
}

/** File folders, read through one employee (BambooHR lists them per employee). */
export async function readFileCategories(c, employeeId) {
  if (!employeeId) return [];
  const r = await c.call('GET', `/v1/employees/${encodeURIComponent(employeeId)}/files/view`);
  return (r.data?.categories || []).filter((x) => x.canUploadFiles !== false).map((x) => ({ id: String(x.id), name: x.name }));
}

export async function readRows(c, employeeId, table) {
  try {
    const r = await c.call('GET', `/v1/employees/${encodeURIComponent(employeeId)}/tables/${encodeURIComponent(table)}`);
    return Array.isArray(r.data) ? r.data : [];
  } catch (e) {
    if (e instanceof BambooError && e.status === 404) return [];
    throw e;
  }
}

export async function addRow(c, employeeId, table, row) {
  await c.call('POST', `/v1_1/employees/${encodeURIComponent(employeeId)}/tables/${encodeURIComponent(table)}`, { json: row });
}

export async function changeRow(c, employeeId, table, rowId, row) {
  await c.call('POST', `/v1/employees/${encodeURIComponent(employeeId)}/tables/${encodeURIComponent(table)}/${encodeURIComponent(rowId)}`, { json: row });
}

export async function addTimeOff(c, employeeId, body) {
  const r = await c.call('PUT', `/v1/employees/${encodeURIComponent(employeeId)}/time_off/request`, { json: body });
  const id = idFrom(r);
  if (!id) throw new BambooError('BambooHR took the time off but did not say its number. Check BambooHR', 0);
  return id;
}

export async function cancelTimeOff(c, requestId) {
  await c.call('PUT', `/v1/time_off/requests/${encodeURIComponent(requestId)}/status`, { json: { status: 'cancelled', note: 'Cancelled in ServOS' } });
}

export async function uploadFile(c, employeeId, { bytes, fileName, category }) {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'application/pdf' }), fileName);
  form.append('fileName', fileName);
  form.append('category', String(category));
  form.append('share', 'no');
  const r = await c.call('POST', `/v1/employees/${encodeURIComponent(employeeId)}/files/`, { form });
  return idFrom(r);
}

/** The employee number of the person's manager (BambooHR's table rows give Reports to as a name). */
export async function readSupervisorId(c, employeeId) {
  // A failed read throws (the person is tried again), so a new row never goes without their manager.
  let r;
  try { r = await c.call('GET', `/v1/employees/${encodeURIComponent(employeeId)}?fields=supervisorEId`); }
  catch (e) { if (answeredNo(e)) return null; throw e; }   // a key that may not read it: as before; a dropped line: try again
  const v = r.data?.supervisorEId;
  return v != null && /^\d+$/.test(String(v)) ? String(v) : null;
}

/** BambooHR answered, and said no: nothing was made there, so it is safe to try again. */
export const answeredNo = (e) => e instanceof BambooError && e.status >= 400 && e.status < 500;

export async function createEmployee(c, body) {
  const r = await c.call('POST', '/v1/employees', { json: body });
  const id = idFrom(r);
  if (!id) throw new BambooError('BambooHR made the person but did not say their number. Pick them in the list', 0);
  return id;
}

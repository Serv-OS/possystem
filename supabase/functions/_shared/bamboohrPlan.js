// supabase/functions/_shared/bamboohrPlan.js  (5.12.338, the BambooHR link)
//
// ServOS keeps BambooHR up to date: each person's main position, location and pay, their other
// sites, approved time off and signed onboarding documents. ONE WAY, ServOS to BambooHR.
// Spec: Google Doc "BambooHR link: spec (22 Dec 2026)".
//
// Pure rules only (no network, no database), shared by the bamboohr edge function and its tests.
// Every plan compares what ServOS holds with what BambooHR shows NOW, so nothing is sent twice
// and a row HR already typed by hand is not added again.

import { payOf } from './qboPayrollPlan.js';

export const LEAVE_TYPES = ['holiday', 'sick', 'unpaid', 'parental'];
export const MODES = ['off', 'preview', 'on'];
export const HOURS_PER_DAY = 8;

export const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const money2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
// BambooHR shows an empty date as 0000-00-00: that is no date.
const ymd = (s) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}/.test(s) && !s.startsWith('0000') ? s.slice(0, 10) : null);

/** "mozz", "mozz.bamboohr.com" or "https://mozz.bamboohr.com/home" -> "mozz". Null if not a BambooHR name. */
export function companyDomain(input) {
  let s = String(input || '').trim().toLowerCase();
  s = s.replace(/^https?:\/\//, '').split(/[/?#]/)[0];
  if (s.endsWith('.bamboohr.com')) s = s.slice(0, -'.bamboohr.com'.length);
  return /^[a-z0-9][a-z0-9-]{0,62}$/.test(s) ? s : null;
}

// ── PEOPLE ───────────────────────────────────────────────────────────────────────────────────

/**
 * ServOS people of a company: one per person_id (or per record when not linked across sites).
 *   staff: wf_staff rows { id, person_id, location_id, name, email, status, start_date, primary_venue_id, ... }
 * Returns [{ key, name, email, records, active, startDate }] sorted by name.
 */
export function groupPeople(staff = []) {
  const by = new Map();
  for (const r of staff) {
    const key = String(r.person_id || r.id);
    const p = by.get(key) || { key, name: r.name || '', email: null, records: [], active: false, startDate: null, createdAt: null, leaverDate: null };
    p.records.push(r);
    if (!p.email && r.email) p.email = String(r.email).trim();
    if (!p.name && r.name) p.name = r.name;
    if (r.status !== 'leaver') p.active = true;
    const sd = ymd(r.start_date);
    if (sd && (!p.startDate || sd < p.startDate)) p.startDate = sd;
    // 5.12.343: when the person was first added to ServOS, and their last day (the latest of their sites).
    const ca = r.created_at ? new Date(r.created_at).toISOString() : null;
    if (ca && (!p.createdAt || ca < p.createdAt)) p.createdAt = ca;
    const ld = r.status === 'leaver' ? ymd(r.leaver_date) : null;
    // Two sites ended the same day: the record that has a type wins (one archived before 5.12.354 has none).
    if (ld && (!p.leaverDate || ld > p.leaverDate || (ld === p.leaverDate && !p.leaverType && r.leaver_type))) {
      p.leaverDate = ld;
      // 5.12.354: why they left, as the manager picked it when archiving (the latest site's record).
      p.leaverType = r.leaver_type ? String(r.leaver_type) : null;
      p.leaverReason = r.leaver_reason ? String(r.leaver_reason) : null;
    }
    by.set(key, p);
  }
  return [...by.values()].sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

/** First and last name from one name box: "Jordan Lee" -> Jordan / Lee; "Cher" -> Cher / Cher. */
export function splitName(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: '', lastName: '' };
  if (parts.length === 1) return { firstName: parts[0], lastName: parts[0] };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

/**
 * Which BambooHR employee is this ServOS person? Work or home email first, then the full name when
 * exactly one employee has it. Never two ServOS people on one BambooHR employee (taken).
 *   employees: [{ id, firstName, lastName, displayName, workEmail, homeEmail }]
 * Returns { id, by: 'email'|'name' } or null.
 */
export function suggestMatch(person, employees = [], taken = new Set()) {
  const email = norm(person?.email);
  const free = employees.filter((e) => !taken.has(String(e.id)));
  if (email) {
    const hit = free.filter((e) => norm(e.workEmail) === email || norm(e.homeEmail) === email);
    if (hit.length === 1) return { id: String(hit[0].id), by: 'email' };
  }
  const name = norm(person?.name);
  if (!name) return null;
  const emailsDiffer = (e) => email && (e.workEmail || e.homeEmail) && norm(e.workEmail) !== email && norm(e.homeEmail) !== email;
  const hit = free.filter((e) => !emailsDiffer(e) && (norm(e.displayName) === name || norm(`${e.firstName || ''} ${e.lastName || ''}`) === name));
  return hit.length === 1 ? { id: String(hit[0].id), by: 'name' } : null;
}

// ── POSITIONS AND PAY ────────────────────────────────────────────────────────────────────────

/** The record of the person's main site: the one at their primary location, else the only or oldest. */
export function mainRecord(records = []) {
  const live = records.filter((r) => r.status !== 'leaver');
  if (!live.length) return null;
  const prim = live.find((r) => r.primary_venue_id && String(r.location_id) === String(r.primary_venue_id));
  if (prim) return prim;
  return [...live].sort((a, b) => String(ymd(a.start_date) || '9999').localeCompare(String(ymd(b.start_date) || '9999')) || String(a.id).localeCompare(String(b.id)))[0];
}

/**
 * The person's jobs: { main, others }, each job { recordId, locationId, site, roleKey, job, kind, amount, startDate }.
 *   rolesByLoc: { [locationId]: { [roleKey]: wf_roles row } }, siteNames: { [locationId]: name }
 */
export function personJobs(records = [], rolesByLoc = {}, siteNames = {}) {
  const main = mainRecord(records);
  const toJob = (r) => {
    const role = (rolesByLoc[r.location_id] || {})[r.role_key] || null;
    return {
      recordId: String(r.id), locationId: String(r.location_id), site: siteNames[r.location_id] || '',
      roleKey: r.role_key || null, job: role?.label || r.role_key || '', ...payOf(r, role), startDate: ymd(r.start_date),
    };
  };
  const others = records.filter((r) => r.status !== 'leaver' && (!main || r.id !== main.id)).map(toJob)
    .sort((a, b) => `${a.site}|${a.job}`.localeCompare(`${b.site}|${b.job}`));
  return { main: main ? toJob(main) : null, others };
}

/**
 * The day a pay change took effect: the newest APPLIED scheduled change for this record (its own,
 * or its job's at that site) on or before today. Null when none.
 *   changes: wf_rate_changes rows { target_kind, staff_id, role_key, location_id, effective_from, status }
 */
export function payEffectiveDate(job, changes = [], today) {
  let best = null;
  for (const c of changes) {
    if (c.status !== 'applied') continue;
    const d = ymd(c.effective_from);
    if (!d || d > today) continue;
    const mine = (c.target_kind === 'staff' && String(c.staff_id) === String(job.recordId))
      || (c.target_kind === 'role' && c.role_key === job.roleKey && String(c.location_id) === String(job.locationId));
    // Only a change that set the pay the person has now dates it (a later hand edit is dated today).
    const amt = job.kind === 'salary' ? c.new_salary_annual : c.new_rate;
    if (amt == null || job.amount == null || money2(amt) !== money2(job.amount)) continue;
    if (mine && (!best || d > best)) best = d;
  }
  return best;
}

/** The row BambooHR treats as current: the newest dated on or before today. */
export function currentRow(rows = [], dateKey, today) {
  const dated = rows.filter((r) => ymd(r?.[dateKey]) && ymd(r[dateKey]) <= today);
  if (!dated.length) return null;
  return dated.sort((a, b) => ymd(b[dateKey]).localeCompare(ymd(a[dateKey])) || (Number(b.id) || 0) - (Number(a.id) || 0))[0];
}

// Fields HR keeps in BambooHR that ServOS does not hold: carried onto each new dated row, so a
// new row never blanks them. Reports to only when BambooHR gives it as an employee number.
const CARRY = { jobInfo: ['department', 'division', 'reportsTo'], compensation: ['paySchedule', 'exempt', 'overtimeStatus'] };
function carry(table, cur) {
  const out = {};
  for (const k of CARRY[table]) {
    const v = cur?.[k];
    if (v == null || v === '' || typeof v === 'object') continue;
    if (k === 'reportsTo' && !/^\d+$/.test(String(v))) continue;
    out[k] = String(v);
  }
  return out;
}

/** Date for a new row: the wanted date, unless BambooHR's current row is as new or newer (then today). */
function rowDate(wanted, current, dateKey, today) {
  const cur = ymd(current?.[dateKey]);
  if (cur && wanted <= cur) return today > cur ? today : null;   // null: cannot add a row that would not be current
  return wanted;
}

/** "15.00", "15.00 USD", { value: '15.00', currency: 'USD' } -> 15 */
export function rateValue(rate) {
  if (rate == null) return null;
  if (typeof rate === 'object') return rateValue(rate.value);
  const m = String(rate).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
  return m ? money2(m[0]) : null;
}

/** Pick a BambooHR list option for a ServOS name: the saved choice, else the one with the same name. */
export function pickOption(name, saved, options = []) {
  if (saved && options.some((o) => o === saved)) return saved;
  if (saved && !options.length) return saved;
  const hit = options.find((o) => norm(o) === norm(name));
  return hit || null;
}

/**
 * Job information: main position and location. Returns null (BambooHR already shows it),
 * { blocked } (a match is missing) or { table: 'jobInfo', row, summary }.
 *   ctx: { siteMap: {[locationId]: name}, jobMap: {[norm(job)]: title}, locationOptions, jobTitleOptions, today, startDate }
 */
export function jobInfoPlan(main, rows = [], ctx) {
  if (!main) return null;
  const location = pickOption(main.site, ctx.siteMap?.[main.locationId], ctx.locationOptions || []);
  if (!location) return { blocked: `Pick the BambooHR location for ${main.site || 'this site'}` };
  const jobTitle = pickOption(main.job, ctx.jobMap?.[norm(main.job)], ctx.jobTitleOptions || []);
  if (!jobTitle) return { blocked: `Pick the BambooHR job title for ${main.job || 'this position'}` };
  const cur = currentRow(rows, 'date', ctx.today);
  if (cur && norm(cur.location) === norm(location) && norm(cur.jobTitle) === norm(jobTitle)) return null;
  const wanted = rows.length ? ctx.today : (ctx.startDate && ctx.startDate <= ctx.today ? ctx.startDate : ctx.today);
  const date = rowDate(wanted, cur, 'date', ctx.today);
  const row = { ...carry('jobInfo', cur), date: date || ymd(cur.date), location, jobTitle };
  // BambooHR's current row is already dated today (a second change the same day): correct that row.
  if (!date) return cur?.id ? { table: 'jobInfo', change: String(cur.id), row, summary: `Job information: ${jobTitle} at ${location} (today's row corrected)`, date: row.date } : { blocked: 'BambooHR already has a job information row dated today; check it there' };
  return { table: 'jobInfo', row, summary: `Job information: ${jobTitle} at ${location}`, date };
}

/**
 * Compensation: main pay. Returns null, { blocked } or { table: 'compensation', row, summary }.
 *   ctx: { today, startDate, currency, effective (payEffectiveDate or null) }
 */
export function compensationPlan(main, rows = [], ctx) {
  if (!main || main.kind === 'none') return null;
  const type = main.kind === 'salary' ? 'Salary' : 'Hourly';
  const cur = currentRow(rows, 'startDate', ctx.today);
  if (cur && rateValue(cur.rate) === money2(main.amount) && norm(cur.type) === norm(type)) return null;
  const wanted = !rows.length ? (ctx.startDate && ctx.startDate <= ctx.today ? ctx.startDate : ctx.today)
    : (ctx.effective && ctx.effective <= ctx.today ? ctx.effective : ctx.today);
  const date = rowDate(wanted, cur, 'startDate', ctx.today);
  const amount = money2(main.amount).toFixed(2);
  const row = { ...carry('compensation', cur), startDate: date || ymd(cur.startDate), rate: { value: amount, currency: ctx.currency || 'USD' }, type, paidPer: type === 'Salary' ? 'Year' : 'Hour' };
  const summary = `Pay: ${amount} ${ctx.currency || ''} ${type === 'Salary' ? 'a year' : 'an hour'}`.replace(/\s+/g, ' ').trim();
  // BambooHR's current pay row is already dated today (a second change the same day): correct that row.
  if (!date) return cur?.id ? { table: 'compensation', change: String(cur.id), row, summary: `${summary} (today's row corrected)`, date: row.startDate } : { blocked: 'BambooHR already has a pay row dated today; check it there' };
  return { table: 'compensation', row, summary, date };
}

/**
 * The ServOS positions table HR adds in BambooHR: found by its field NAMES (Position, Site, Rate,
 * Start date, End date), since BambooHR names custom tables customN.
 *   tables: GET /v1/meta/tables -> [{ alias, fields: [{ id, name, alias, type }] }]
 * Returns { alias, fields: { position, site, rate, start, end }, types: {...} } or null.
 */
export function findPositionsTable(tables = []) {
  const want = { position: ['position', 'job', 'job title'], site: ['site', 'location'], rate: ['rate', 'pay rate', 'pay'], start: ['start date', 'start', 'from'], end: ['end date', 'end', 'to'] };
  for (const t of tables) {
    if (!/^custom/i.test(String(t?.alias || ''))) continue;
    const fields = {}, types = {};
    for (const [k, names] of Object.entries(want)) {
      const f = (t.fields || []).find((x) => names.includes(norm(x.name)));
      if (f) { fields[k] = f.alias; types[k] = f.type || 'text'; }
    }
    if (fields.position && fields.site && fields.start) return { alias: t.alias, fields, types };
  }
  return null;
}

function fieldValue(type, value, currency) {
  if (norm(type) === 'currency') return { value: money2(value).toFixed(2), currency: currency || 'USD' };
  return value;
}

/**
 * Other sites: one open row per other job in the ServOS positions table. A job that is new (or whose
 * position or rate changed) gets a new row; an open row with no job behind it gets an end date.
 *   rows: the table's rows [{ id, [alias]: value }]
 * Returns { blocked } or [{ add: row, summary } | { end: rowId, row, summary }].
 */
export function otherSitesPlan(others = [], table, rows = [], ctx) {
  if (!table) return others.length ? { blocked: 'Add the ServOS positions table in BambooHR (Position, Site, Rate, Start date, End date)' } : [];
  const f = table.fields;
  const rateWords = (j) => (j.kind === 'none' ? '' : j.kind === 'salary' ? `${money2(j.amount).toFixed(2)} a year` : `${money2(j.amount).toFixed(2)} an hour`);
  const keyOf = (site, job, rate) => `${norm(site)}|${norm(job)}|${rate == null ? '' : money2(rate)}`;
  const open = rows.filter((r) => !ymd(r[f.end || '__none']));
  const wantKeys = new Map(others.map((j) => [keyOf(j.site, j.job, f.rate ? (j.kind === 'none' ? null : j.amount) : null), j]));
  const haveKeys = new Map(open.map((r) => [keyOf(r[f.site], r[f.position], f.rate ? rateValue(r[f.rate]) : null), r]));
  const ops = [];
  for (const [k, j] of wantKeys) {
    if (haveKeys.has(k)) continue;
    const start = rows.length || !j.startDate || j.startDate > ctx.today ? ctx.today : j.startDate;
    const row = { [f.position]: j.job, [f.site]: j.site, [f.start]: start };
    if (f.rate && j.kind !== 'none') row[f.rate] = norm(table.types?.rate) === 'currency' ? fieldValue('currency', j.amount, ctx.currency) : rateWords(j);
    ops.push({ add: row, summary: `Other site: ${j.job} at ${j.site}${rateWords(j) ? `, ${rateWords(j)}` : ''}`, date: start });
  }
  if (f.end) {
    for (const [k, r] of haveKeys) {
      if (wantKeys.has(k)) continue;
      ops.push({ end: String(r.id), row: { [f.end]: ctx.today }, summary: `Other site ended: ${r[f.position] || ''} at ${r[f.site] || ''}`.trim(), date: ctx.today });
    }
  }
  return ops;
}

// ── TIME OFF ─────────────────────────────────────────────────────────────────────────────────

/** Amount in the BambooHR type's units. */
export function timeOffAmount(req, units) {
  const days = Number(req.days) || 0;
  if (norm(units) === 'days') return money2(days || 0);
  const hours = req.deducted_hours != null ? Number(req.deducted_hours) : days * HOURS_PER_DAY;
  return money2(hours);
}

const timeOffPrint = (req, typeId, amount) => `${typeId}|${ymd(req.start_date)}|${ymd(req.end_date)}|${amount}`;
/** What a request looks like to BambooHR now (null if its type is not matched): for HR's "done in BambooHR". */
export function timeOffPrintFor(req, typeMap = {}) {
  const t = typeMap[req?.type];
  return t?.id ? timeOffPrint(req, t.id, timeOffAmount(req, t.units)) : null;
}

/**
 * Approved time off decided on or after the day sending went live goes to BambooHR, approved.
 * A change (dates, type, amount) replaces the BambooHR request; no longer approved cancels it.
 *   requests: the person's wf_time_off rows; sent: { [timeOffId]: { bamboo_id, state, detail: { print } } }
 *   typeMap: { holiday: { id, units }, ... } from the card; goLive: when sending was switched On (ISO time)
 * Returns [{ create | replace | cancel, ... }] and blocked lines.
 */
export function timeOffPlan(requests = [], sent = {}, typeMap = {}, goLive) {
  const ops = [], blocked = [];
  const byId = new Map(requests.map((r) => [String(r.id), r]));
  for (const r of requests) {
    if (r.status !== 'approved') continue;
    const decided = r.decided_at || r.created_at || null;   // never updated_at: any later edit moves it
    const was = sent[String(r.id)];
    if (!was && (!goLive || !decided || String(decided) < String(goLive))) continue;
    if (was?.state === 'sending') { blocked.push(`Time off ${ymd(r.start_date)} may already be in BambooHR (the last send was cut off). Check BambooHR: if it is there press It is in BambooHR, if not press Send again`); continue; }
    const t = typeMap[r.type];
    if (!t?.id) { if (!was) blocked.push(`Pick the BambooHR time off type for ${r.type}`); continue; }
    const amount = timeOffAmount(r, t.units);
    const print = timeOffPrint(r, t.id, amount);
    const words = `${ymd(r.start_date)}${ymd(r.end_date) !== ymd(r.start_date) ? ` to ${ymd(r.end_date)}` : ''}, ${amount} ${norm(t.units) === 'days' ? 'days' : 'hours'}`;
    const body = { status: 'approved', start: ymd(r.start_date), end: ymd(r.end_date), timeOffTypeId: String(t.id), amount, notes: [{ from: 'manager', note: 'Approved in ServOS' }] };
    if (!was || was.state === 'cancelled') ops.push({ create: String(r.id), body, print, summary: `Time off: ${words}` });
    else if (was.detail?.print !== print && !was.bamboo_id) blocked.push(`Time off ${words} changed: BambooHR's copy has no number in ServOS, so change it in BambooHR by hand`);
    else if (was.detail?.print !== print) ops.push({ create: String(r.id), body: { ...body, previousRequest: String(was.bamboo_id) }, print, summary: `Time off changed: ${words}` });
  }
  for (const [id, was] of Object.entries(sent)) {
    const r = byId.get(String(id));
    const gone = !r || r.status !== 'approved';
    if (was.state === 'sending' && gone) { blocked.push('A time off request that was cancelled may already be in BambooHR (its send was cut off). Check BambooHR and cancel it there, then press It is in BambooHR'); continue; }
    if (was.state !== 'sent') continue;
    if (gone && !was.bamboo_id) { blocked.push(`Time off cancelled (was ${was.detail?.words || 'sent before'}): cancel it in BambooHR by hand`); continue; }
    if (gone) ops.push({ cancel: String(id), bambooId: String(was.bamboo_id), summary: `Time off cancelled (was ${was.detail?.words || 'sent before'})` });
  }
  return { ops, blocked };
}

// ── SIGNED DOCUMENTS ─────────────────────────────────────────────────────────────────────────

/**
 * Signed onboarding documents not yet in BambooHR: an accepted offer letter, a signed contract.
 *   onboardings: wf_onboarding rows { id, meta }; sent: { [ref]: {...} }
 */
export function documentsPlan(onboardings = [], sent = {}, category, person) {
  const ops = [];
  for (const o of onboardings) {
    const m = o?.meta || {};
    const items = [];
    if (m.offerAccepted && m.offerHtml) items.push({ kind: 'offer', date: ymd(m.offerAccepted.acceptedAt), label: 'Offer letter' });
    if (m.signature && (m.contractHtml || m.contractPath)) items.push({ kind: 'contract', date: ymd(m.signature.signedAt), label: 'Contract' });
    for (const it of items) {
      const ref = `${o.id}:${it.kind}`;
      if (sent[ref]) continue;
      if (!category) return { blocked: 'Pick the BambooHR file folder for signed documents', ops: [] };
      const fileName = `${it.label} - ${person?.name || 'staff'} - signed ${it.date || ''}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() + '.pdf';
      ops.push({ upload: ref, onboardingId: String(o.id), kind: it.kind, fileName, summary: `Signed document: ${it.label}` });
    }
  }
  return { ops };
}

/** HTML from a letter or contract template as plain paragraphs (no tags), for the PDF. */
export function htmlToParagraphs(html) {
  let s = String(html || '');
  s = s.replace(/<(script|style)[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<li[^>]*>/gi, '\n- ').replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|table|ul|ol|section|article)>/gi, '\n\n').replace(/<[^>]+>/g, '');
  s = s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
  return s.split(/\n{2,}/).map((p) => p.split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trim()).filter(Boolean).join('\n')).filter(Boolean);
}

/** Only characters the plain PDF font can draw. */
export function pdfSafe(text) {
  return String(text ?? '')
    .replace(/[\u2018\u2019\u201B]/g, "'").replace(/[\u201C\u201D\u201F]/g, '"').replace(/[\u2013\u2014\u2212]/g, '-')
    .replace(/\u2026/g, '...').replace(/[\u2022\u25CF]/g, '-').replace(/\u00A0/g, ' ')
    .replace(/[^\x20-\x7E\n\u00A1-\u00FF\u20AC]/g, '');
}

/**
 * Break text into lines no wider than maxWidth, using the PDF font's width (widthOf(text) in points).
 * A single word wider than the line is cut.
 */
export function wrapText(text, maxWidth, widthOf) {
  const out = [];
  for (const para of String(text).split('\n')) {
    let line = '';
    for (const word of para.split(' ').filter(Boolean)) {
      const tryLine = line ? `${line} ${word}` : word;
      if (widthOf(tryLine) <= maxWidth) { line = tryLine; continue; }
      if (line) out.push(line);
      let w = word;
      while (widthOf(w) > maxWidth && w.length > 1) {
        let cut = w.length - 1;
        while (cut > 1 && widthOf(w.slice(0, cut)) > maxWidth) cut--;
        out.push(w.slice(0, cut)); w = w.slice(cut);
      }
      line = w;
    }
    out.push(line);
  }
  return out;
}

/** The record printed at the end of a signed document. */
export function signatureLines(kind, meta = {}, person = {}, siteName = '') {
  if (kind === 'offer') {
    const a = meta.offerAccepted || {};
    // 5.12.350: an offer a manager marked as accepted was not accepted online, so the record says so.
    if (a.via === 'manual') return ['Offer marked as accepted by a manager in ServOS', `Name: ${person.name || ''}`, `Marked: ${a.acceptedAt || ''} (UTC)`, ...(siteName ? [`Site: ${siteName}`] : [])];
    return ['Offer accepted online through ServOS', `Name: ${person.name || ''}`, `Accepted: ${a.acceptedAt || ''} (UTC)`, ...(a.ip ? [`From IP address: ${a.ip}`] : []), ...(siteName ? [`Site: ${siteName}`] : [])];
  }
  const s = meta.signature || {};
  return ['Signed online through ServOS', `Signed by: ${s.name || ''}`, `Signed: ${s.signedAt || ''} (UTC)`, ...(s.ip ? [`From IP address: ${s.ip}`] : []), ...(siteName ? [`Site: ${siteName}`] : [])];
}

// ── THE WHOLE PERSON ─────────────────────────────────────────────────────────────────────────

/** One line that changes whenever the plan changes: Preview logs only a new plan. */
export function planPrint(ops = [], blocked = []) {
  return JSON.stringify([ops.map((o) => o.summary + '|' + (o.date || '')), blocked]);
}

/** Wait before trying a failed person again: 5 min, 30 min, 2 h, then the nightly check. */
export function retryDelayMinutes(attempts) {
  return [5, 30, 120][Math.max(0, Number(attempts || 1) - 1)] ?? 24 * 60;
}


// ── NEW STARTERS AND LEAVERS (5.12.343) ──────────────────────────────────────────────────────

/** Minutes a new starter waits for a BambooHR match (a hire made in BambooHR, a typo fixed) before being added. */
export const NEW_STARTER_WAIT_MIN = 30;
/** The note on employment status rows ServOS writes, so a rehire only ever undoes ServOS's own row. */
export const LEFT_NOTE = 'Left in ServOS';
export const BACK_NOTE = 'Back at work in ServOS';

/**
 * Should an unmatched person be added to BambooHR by themselves? Only people first added to ServOS
 * after sending was switched On (everyone there before is matched or added by hand), and only after
 * NEW_STARTER_WAIT_MIN minutes. Returns { add: true } | { wait: iso } | { no: reason }.
 */
export function autoAddDecision(person, { autoAdd = true, goLiveAt = null, goLiveDate = null, now = new Date().toISOString() } = {}) {
  if (autoAdd === false) return { no: 'off' };
  if (!person?.active) return { no: 'leaver' };
  if (norm(person.name).length < 2) return { no: 'name' };
  if (!goLiveAt || !person.createdAt) return { no: 'before' };
  if (new Date(person.createdAt).getTime() < new Date(goLiveAt).getTime()) return { no: 'before' };
  // Staff brought in with an old start date (a new site's team imported after going On) are not new starters.
  if (person.startDate && goLiveDate && person.startDate < goLiveDate) return { no: 'before' };
  const ready = new Date(new Date(person.createdAt).getTime() + NEW_STARTER_WAIT_MIN * 60_000).toISOString();
  return new Date(now).getTime() < new Date(ready).getTime() ? { wait: ready } : { add: true };
}

const isEnded = (status, chosen = null) => /terminat/i.test(String(status || '')) || (!!chosen && norm(status) === norm(chosen));

/**
 * Before a new starter is added by themselves: anyone in BambooHR (matched or not, active or not) or
 * another ServOS record with the same email or full name means they may already be there, so HR
 * decides. Returns the note for the card, or null when it is safe to add.
 */
export function autoAddClash(person, everyone = [], others = []) {
  const email = norm(person?.email), name = norm(person?.name);
  for (const e of everyone) {
    if (email && (norm(e.workEmail) === email || norm(e.homeEmail) === email)) return 'BambooHR already has someone with this email. If they left before, rehire them in BambooHR, then pick them in the list. If this is a different person, switch sending On and press Add to BambooHR';
    if (name && (norm(e.displayName) === name || norm(`${e.firstName || ''} ${e.lastName || ''}`) === name)) return `BambooHR already has someone called ${person.name}. If it is them, pick them in the list (rehire them in BambooHR first if they left). If not, press Add to BambooHR`;
  }
  for (const o of others) {
    if (o.key === person.key) continue;
    if ((email && norm(o.email) === email) || (name && norm(o.name) === name)) return 'Another ServOS record has the same name or email: link them across sites, or press Add to BambooHR';
  }
  return null;
}
/** BambooHR employment status rows, latest last (by date, then the order BambooHR gave). */
function byDate(rows = []) {
  return rows.map((r, i) => ({ r, i, d: ymd(r?.date) || '' })).sort((a, b) => (a.d < b.d ? -1 : a.d > b.d ? 1 : a.i - b.i)).map((x) => x.r);
}

/** A BambooHR option's id from its name (case and spaces ignored); null when there is no such option. */
export function optionId(options, name) {
  const want = String(name || '').trim().toLowerCase().replace(/\s+/g, ' ');
  if (!want) return null;
  const hit = (options || []).find((o) => String(o?.name || '').trim().toLowerCase().replace(/\s+/g, ' ') === want);
  return hit && hit.id != null ? String(hit.id) : null;
}

/**
 * A leaver: end their employment in BambooHR, dated their last day in ServOS.
 *   rows: the person's employmentStatus rows; ctx: { today, goLiveDate, statusOptions, leaverStatus, terminationType, terminationReason,
 *   typeOptions, reasonOptions } (the options are BambooHR's termination lists, [{ id, name }])
 * Returns null (BambooHR already shows them ended) | { skip } | { blocked } | { table, row, summary, date }.
 */
export function leaverPlan(person, rows = [], ctx = {}) {
  const list = byDate(rows);
  const last = list[list.length - 1];
  if (last && (isEnded(last.employmentStatus, ctx.leaverStatus) || String(last.comment || '').trim() === LEFT_NOTE)) return null;
  const date = person?.leaverDate || ctx.today;
  if (ctx.goLiveDate && date < ctx.goLiveDate) return { skip: 'Left before sending was On: not ended in BambooHR. End them there by hand if needed.' };
  const status = ctx.leaverStatus || (ctx.statusOptions || []).find(isEnded) || null;
  if (!status) return { blocked: 'Pick the BambooHR employment status for leavers' };
  const row = { date, employmentStatus: status, comment: LEFT_NOTE };
  // 5.12.354: the type and reason the manager picked when archiving, matched to BambooHR's own options by
  // name; the card's fixed choice (if any) when the person has none or it is not in BambooHR's list.
  const type = optionId(ctx.typeOptions, person?.leaverType) || (ctx.terminationType ? String(ctx.terminationType) : null);
  const reason = optionId(ctx.reasonOptions, person?.leaverReason) || (ctx.terminationReason ? String(ctx.terminationReason) : null);
  if (type) row.terminationTypeId = type;
  if (reason) row.terminationReasonId = reason;
  const why = [person?.leaverType, person?.leaverReason].filter(Boolean).join(', ');
  return { table: 'employmentStatus', row, summary: `Ended in BambooHR: last day ${date}${why ? ` (${why})` : ''}`, date };
}

/**
 * Back at work in ServOS after ServOS ended them in BambooHR: their status before that row comes back,
 * dated today. A row HR typed by hand is never undone. Returns null | { blocked } | { table, row, summary, date }.
 */
export function rehirePlan(rows = [], ctx = {}) {
  const list = byDate(rows);
  const last = list[list.length - 1];
  // Decided by ServOS's own note alone, so any leaver status HR picked is undone the same way.
  if (!last || String(last.comment || '').trim() !== LEFT_NOTE) return null;
  const before = list.slice(0, -1).reverse().find((r) => r.employmentStatus && String(r.comment || '').trim() !== LEFT_NOTE && !isEnded(r.employmentStatus, ctx.leaverStatus));
  if (!before) return { blocked: 'Back at work in ServOS but ended in BambooHR: rehire them in BambooHR' };
  return { table: 'employmentStatus', row: { date: ctx.today, employmentStatus: before.employmentStatus, comment: BACK_NOTE }, summary: `Back at work: ${before.employmentStatus} from ${ctx.today}`, date: ctx.today };
}

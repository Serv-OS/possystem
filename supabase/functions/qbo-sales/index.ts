// supabase/functions/qbo-sales/index.ts
//
// QuickBooks Online, D2 (5.12.138): each business day of a site as ONE Daily Sales journal entry
// (_shared/qboDailyPlan.js), the Xero way (Peter, 29 Nov 2026: "yes build D2 the xero way"):
// the same day, sales groups and card fees as the Xero daily invoice; every payment into its
// clearing account; the bookkeeper records each Adyen bank payout as a Transfer from card
// clearing until the Adyen payout feed lets ServOS post the deposit (step D3).
//
//   POST { action, locationId, date? }
//     preview   the day's entry as it would be sent (accounts named), what stops it, and what
//               was sent before (and whether the day changed since). Touches nothing.
//     post      sends the day (a person: any finished day; the nightly run: auto true, the
//               venue's last day that ended at least 4 hours ago, from the start date, once).
//               A day already sent is CHANGED in place (Send again), never sent twice: the
//               journal number, Intuit's request id and the log row each guard it.
//     history   the days sent (qbo_sync_log kind daily_je), and the site's auto settings
//     settings  { autoDaily, startDate } a person switches the morning post on or off
//     tax_report { from, to } D4 (5.12.144): the sales tax report for filing (_shared/salesTaxReport.js),
//               each tax line by name, place and rate, and each day beside the entry sent. Reads only.
//
// Never posts: a day not ended; a site Not ready (setupGaps: currency, Location, any account);
// a day on or before QuickBooks' close date (QuickBooks itself lets it through, test 11); a day
// with a tax hold or a payment method with no account; on a guess of card fees (a fee read that
// fails stops the day; a fee still on its way makes the NIGHTLY run wait, up to 16 hours, as Xero).
//
// Deploy with --no-verify-jwt (the function checks the caller itself).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { buildGroupedDay, makeGroupResolver } from '../_shared/accountingGroups.js';
import { venueClock, venueCategories, venueSite, loadAccountingDay, salesRows, refundRows, venueTaxRates } from '../_shared/accountingData.ts';
import { leaveOutDemo } from '../_shared/demoHistory.js';
import { salesTaxReport, daysAgainstSent } from '../_shared/salesTaxReport.js';
import { currentBusinessDay, businessDayWindow, addDays, isYmd } from '../_shared/businessDay.js';
import { loadCardFees, cardFeesWait } from '../_shared/xeroCardFees.ts';
import { setupGaps, resolverMapping, mayPostDate, closeDateOf, sandboxCurrencyNote, newMethods, previewTenders, tenderDefault, validAccountName } from '../_shared/qboPlan.js';
import { planJournalDay, autoDay, shortHash, dayWords } from '../_shared/qboDailyPlan.js';
import { loadOnlineGiftDay } from '../_shared/onlineGiftDay.ts';
import { fetchOfficeRent, HALL_RENT_UNREAD, officeSharesBooks, rentBooksVerdict, SHARED_BOOKS_WORDS, BOOKS_UNKNOWN_WORDS, qboRentHold, RENT_NOT_FINAL_WORDS } from '../_shared/hallRentTakings.js';
import { rentDayFinal, rentDaysDue, rentCatchUpFrom, rentGaps, noticeRentGaps, RENT_CATCHUP_DAYS } from '../_shared/hallRentCatchUp.js';
import { accessFor, qboApi, qboQueryAll, companyFacts, QboError } from '../_shared/qbo.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
const platform = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });
const KIND = 'daily_je';
const LOCK_MS = 3 * 60 * 1000;
const TAX_REPORT_MAX_DAYS = 92;

async function requireAccess(req: Request, locationId: string): Promise<{ ok: true; userId: string | null; service: boolean } | { ok: false; res: Response }> {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false, res: json({ error: 'Unauthorized' }, 401) };
  if (token === SERVICE_ROLE) return { ok: true, userId: null, service: true };
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return { ok: false, res: json({ error: 'Invalid token' }, 401) };
  const [{ data: ul }, { data: prof }] = await Promise.all([
    sb.from('user_locations').select('location_id').eq('user_id', user.id).eq('location_id', locationId).maybeSingle(),
    sb.from('user_profiles').select('role').eq('id', user.id).maybeSingle(),
  ]);
  if (!ul && prof?.role !== 'super_admin') return { ok: false, res: json({ error: 'No access to this site' }, 403) };
  return { ok: true, userId: user.id, service: false };
}

async function siteLink(locationId: string) {
  const { data: link, error } = await sb.from('qbo_site_links').select('*').eq('location_id', locationId).maybeSingle();
  if (error) throw new Error(`Could not read this site's QuickBooks setup: ${error.message}`);
  if (!link?.connection_id) throw new QboError('This site is not connected to QuickBooks.', { status: 400 });
  return link;
}

async function logRow(locationId: string, date: string) {
  const { data } = await sb.from('qbo_sync_log').select('*').eq('location_id', locationId).eq('kind', KIND).eq('ref_date', date).maybeSingle();
  return data || null;
}

// Everything one day needs, read once: the site, the company, the day, its card fees and the plan.
// 5.12.140: find or make the clearing account of each payment method new on this day (DoorDash...),
// and keep it in the site's Setup, so the day is never stopped for it.
async function ensureTenders(locationId: string, conn: any, token: string, link: any, missing: { method: string; kind: string }[], userId: string | null) {
  const mapping = { ...(link.mapping || {}), tenders: { ...(link.mapping?.tenders || {}) } };
  const all = await qboQueryAll(conn, token, 'Account', 'Active IN (true, false)');
  const created: string[] = [], found: string[] = [];
  for (const { method, kind } of missing) {
    const d: any = tenderDefault(method, kind);
    if (d.role) { if (mapping.accounts?.[d.role]) mapping.tenders[method] = mapping.accounts[d.role]; continue; }
    if (!validAccountName(d.name)) continue;
    const same = all.find((a: any) => String(a.Name).toLowerCase() === d.name.toLowerCase() && !a.ParentRef);
    if (same && same.Active !== false && same.AccountType === d.type) { mapping.tenders[method] = String(same.Id); found.push(d.name); continue; }
    if (same) continue;   // inactive or another type: left for a person, the day says so
    const r = await qboApi(conn, token, '/account', { method: 'POST', body: { Name: d.name, AccountType: d.type, AccountSubType: d.sub }, requestId: `acc-${conn.realm_id}-${d.key}`.slice(0, 50) });
    if (r?.Account?.Id) { mapping.tenders[method] = String(r.Account.Id); all.push(r.Account); created.push(d.name); }
  }
  if (created.length || found.length) {
    const at = new Date().toISOString();
    await sb.from('qbo_site_links').update({ mapping, updated_at: at }).eq('location_id', locationId);
    await sb.from('qbo_sync_log').insert({ location_id: locationId, realm_id: conn.realm_id, kind: 'accounts_made', ref_id: `${at}-${crypto.randomUUID().slice(0, 8)}`, status: 'ok', detail: { by: userId, created, found, why: 'new payment methods on a day sent', at }, updated_at: at });
  }
  return mapping;
}

async function planDay(locationId: string, date: string, link: any, opts: { nowMs: number; makeTenders?: boolean; userId?: string | null }) {
  const { token, conn } = await accessFor(sb, link.connection_id);
  const [venue, facts, site, { count: shared }] = await Promise.all([
    venueClock(platform, locationId),
    companyFacts(conn, token),
    venueSite(platform, locationId).catch(() => ({ name: '', platformId: null } as any)),
    sb.from('qbo_site_links').select('location_id', { count: 'exact', head: true }).eq('connection_id', link.connection_id).neq('location_id', locationId),
  ]);
  const ctx = { siteCurrency: venue.found ? venue.currency : null, homeCurrency: conn.home_currency || facts.home_currency || null, sharedSites: shared || 0, sandbox: conn.environment === 'sandbox' };
  const gaps = setupGaps(link, [], facts.prefs, ctx);
  const closed = mayPostDate(date, facts.prefs);
  const today = currentBusinessDay(opts.nowMs, venue.timezone, venue.dayStart);
  const ended = date < today;
  let mapping = link.mapping || {};
  const loaded: any = await loadAccountingDay(sb, platform, locationId, date, venue, { withItems: true, keepRows: true });
  const missing = newMethods(loaded.summary, mapping);
  let madeNames: Record<string, string> = {};
  if (missing.length) {
    if (opts.makeTenders && ended && !gaps.length && closed.ok) mapping = await ensureTenders(locationId, conn, token, link, missing, opts.userId ?? null);
    else { const v = previewTenders(mapping, missing); mapping = v.mapping; madeNames = v.names; }
  }
  const rows = loaded.rows || { sale: [], refund: [] };
  const categories = await venueCategories(sb, locationId, [...rows.sale, ...rows.refund]);
  const grouped = buildGroupedDay({ day: loaded.day, saleRows: rows.sale, refundRows: rows.refund, venue, taxRates: loaded.taxRates, resolver: makeGroupResolver(resolverMapping(mapping), categories) });
  // 5.12.231: gift cards sold online that day go into the same entry (Gift cards account).
  grouped.groups.onlineGift = await loadOnlineGiftDay(platform, locationId, date, loaded.day, site.platformId || null);
  let cardFees: any = null, wait: any = null;
  if (mapping.accounts?.cardFees) {
    // The card money the fees are read for: every card tender of the day ('card' is only a marker
    // here, so loadCardFees counts card payments of any processor; the plan checks the sums agree).
    cardFees = await loadCardFees(platform, locationId, { day: loaded.day, rows, clearing: { card: 'card' }, platformId: site.platformId || null });
    wait = cardFeesWait(cardFees, { dayEndMs: loaded.day.toMs, nowMs: opts.nowMs, timezone: venue.timezone });
  }
  // 5.12.355: a food hall office site's takings are the rent from its kitchens that day, sent as
  // Rent income (_shared/hallRentTakings.js; {} for any other site, and before the SQL runs).
  // Review 31 Dec 2026: the day is HELD (never logged ok or empty) when the rent cannot be read, when
  // ServOS cannot tell whether the office shares its books with a kitchen, or while the Rent
  // accounts are not chosen; the nightly catch up and a re-send post it once that is fixed. Office
  // and kitchens in the same QuickBooks company: the rent is inside one company and never posted.
  const rentRead = await fetchOfficeRent(sb, [locationId], date, date);
  const { rent, hold: holdBefore, shared: rentShared } = await qboRentFor(locationId, rentRead, date);
  const plan = planJournalDay(grouped, { mapping, date, siteName: site.name || '', locationId, qboLocationId: link.qbo_location_id || null, cardFees, rent });
  if (rentShared) plan.warnings.push({ code: 'rent_shared_books', message: SHARED_BOOKS_WORDS });
  const rentHold = qboRentHold(holdBefore, plan.warnings);
  const note = sandboxCurrencyNote(ctx);
  if (note) plan.warnings.unshift({ code: 'sandbox_currency', message: note });
  if (Object.keys(madeNames).length) plan.warnings.push({ code: 'new_methods', message: `New payment methods on this day: ${missing.map((m) => m.method.replace(/_/g, ' ')).join(', ')}. ServOS makes their clearing accounts in QuickBooks when the day is sent, and adds them to Setup.` });
  return { conn, token, venue, facts, gaps, closed, ended, plan, wait, closeDate: closeDateOf(facts.prefs), today, madeNames, rentHold };
}

// The rent already in QuickBooks for a posted day (its entry's totals), in pence.
const qboRentSent = (r: any) => Math.round((Number(r?.detail?.totals?.rent) || 0) * 100);

// The rent for planJournalDay at a food hall office site, and why the day waits (or null).
// Second review: only a site that is (or was) a hall office is ever held for the rent (fetchOfficeRent
// says `error` only then); when even that cannot be told the day fails like any other failed read.
async function qboRentFor(locationId: string, rentRead: any, date: string) {
  if (rentRead.unsure) throw new Error(`The food hall rent check could not be made (${rentRead.unsure}). Nothing was posted; the next run tries again.`);
  if (rentRead.error) return { rent: null, hold: `${HALL_RENT_UNREAD}, so this day is held: it is not sent without the rent. The next run tries again.`, shared: false };
  const office = rentRead.offices[locationId];
  if (!office) return { rent: null, hold: null, shared: false };
  // Second review: a kitchen whose business day ends after the office's is still adding rent.
  if (!rentDayFinal(office, date)) return { rent: null, hold: RENT_NOT_FINAL_WORDS, shared: false };
  const rentDay = office.days?.[date] || null;
  if (!rentDay) return { rent: null, hold: null, shared: false };
  const books = rentBooksVerdict(await officeSharesBooks(sb, locationId, 'qbo'));
  if (books === 'shared') return { rent: null, hold: null, shared: rentDay.rentPence > 0 };
  if (books === 'unknown') return { rent: null, hold: BOOKS_UNKNOWN_WORDS, shared: false };
  return { rent: { pence: rentDay.rentPence, kitchens: rentDay.kitchens }, hold: null, shared: false };
}

// Why a day cannot be sent, in order, or null.
function stopWords(d: any): string | null {
  if (!d.ended) return `${dayWords(d.plan.payload.TxnDate)} has not ended yet at this site. A day is sent once it is over.`;
  if (d.gaps.length) return `This site is not ready: ${d.gaps.join(' ')} Nothing was posted.`;
  if (!d.closed.ok) return d.closed.why;
  if (d.plan.blocked.length) return d.plan.blocked.map((b: any) => b.message).join(' ');
  if (d.rentHold) return d.rentHold;
  if (d.plan.empty) return `No sales or refunds on ${dayWords(d.plan.payload.TxnDate)}. Nothing to post.`;
  return null;
}

function view(d: any, names: Map<string, string>) {
  return {
    number: d.plan.number, memo: d.plan.memo, hash: d.plan.hash,
    lines: d.plan.lines.map((l: any) => ({ kind: l.kind, description: l.description, account: l.account, accountName: names.get(String(l.account)) || null, debit: l.amount < 0 ? -l.amount / 100 : 0, credit: l.amount > 0 ? l.amount / 100 : 0 })),
    totals: Object.fromEntries(Object.entries(d.plan.totals).map(([k, v]) => [k, Number(v) / 100])),
    warnings: d.plan.warnings, blocked: d.plan.blocked, gaps: d.gaps, closeDate: d.closeDate, ended: d.ended,
    wait: d.wait ? { message: d.wait.message, until: new Date(d.wait.untilMs).toISOString() } : null,
    fee: d.plan.fee ? { line: d.plan.fee.line, reason: d.plan.fee.reason, net: d.plan.fee.net / 100 } : null,
    stop: stopWords(d),
  };
}

// The log row as Back Office shows it.
const rowView = (r: any) => r && ({
  date: r.ref_date, status: r.status, qboId: r.qbo_id, tid: r.intuit_tid, at: r.updated_at,
  number: r.detail?.number || null, hash: r.detail?.hash || null, totals: r.detail?.totals || null, message: r.detail?.message || null,
  auto: !!r.detail?.auto, version: r.detail?.version || 0, realmId: r.realm_id,
});

// Hold the day's row while it is sent: a new row, or the old one if nobody holds it now.
async function claim(locationId: string, realmId: string, date: string, prior: any): Promise<{ ok: boolean; row?: any }> {
  const at = new Date().toISOString();
  if (!prior) {
    const { data, error } = await sb.from('qbo_sync_log').insert({ location_id: locationId, realm_id: realmId, kind: KIND, ref_date: date, status: 'sending', detail: { startedAt: at }, updated_at: at }).select('*').maybeSingle();
    if (error) return { ok: false };
    return { ok: true, row: data };
  }
  if (prior.status === 'sending' && Date.now() - Date.parse(prior.updated_at) < LOCK_MS) return { ok: false };
  const { data } = await sb.from('qbo_sync_log').update({ status: 'sending', updated_at: at }).eq('id', prior.id).eq('updated_at', prior.updated_at).select('*');
  return data?.length ? { ok: true, row: data[0] } : { ok: false };
}

async function record(row: any, patch: { status: string; qbo_id?: string | null; intuit_tid?: string | null; detail: Record<string, unknown> }) {
  const at = new Date().toISOString();
  await sb.from('qbo_sync_log').update({ status: patch.status, ...(patch.qbo_id !== undefined ? { qbo_id: patch.qbo_id } : {}), ...(patch.intuit_tid !== undefined ? { intuit_tid: patch.intuit_tid } : {}), detail: { ...(row.detail || {}), ...patch.detail, at }, updated_at: at }).eq('id', row.id);
}

// A not ready or waiting day the nightly run looked at, on its row (never over a sent one).
async function noteDay(locationId: string, realmId: string, date: string, prior: any, status: string, message: string) {
  const at = new Date().toISOString();
  if (prior?.qbo_id) return;
  if (!prior) await sb.from('qbo_sync_log').insert({ location_id: locationId, realm_id: realmId, kind: KIND, ref_date: date, status, detail: { message, auto: true, at }, updated_at: at });
  else if (prior.status !== 'sending') await sb.from('qbo_sync_log').update({ status, detail: { ...(prior.detail || {}), message, auto: true, at }, updated_at: at }).eq('id', prior.id);
}

// Send the planned entry: change the one sent before, adopt one found by its number, or make it.
async function send(d: any, locationId: string, row: any) {
  const { conn, token, plan } = d;
  const h = shortHash(locationId);
  const version = Number(row.detail?.version || 0) + 1;
  let current: any = null;
  if (row.qbo_id && row.realm_id === conn.realm_id) {
    try { current = (await qboApi(conn, token, `/journalentry/${encodeURIComponent(row.qbo_id)}`))?.JournalEntry || null; }
    catch (e) { if (!(e instanceof QboError) || (e.code !== '610' && e.code !== '2500' && e.status !== 404)) throw e; }
  }
  if (!current) {
    // A crash after QuickBooks took the entry, before the log row was written: find it by number.
    const found = await qboQueryAll(conn, token, 'JournalEntry', `DocNumber = '${plan.number}'`);
    current = found.find((j: any) => String(j.PrivateNote || '').startsWith('ServOS daily sales')) || null;
  }
  if (current) {
    // 5.12.153: request ids follow the CONTENT and the record's SyncToken. QuickBooks answers a
    // request id it has seen with its FIRST answer (sandbox test 10), so the old id (the version,
    // raised only on success) could record new figures QuickBooks never took after a lost reply.
    const r = await qboApi(conn, token, '/journalentry', { method: 'POST', body: { ...plan.payload, Id: current.Id, SyncToken: current.SyncToken, sparse: false }, requestId: `jeu-${plan.payload.TxnDate}-${h}-${current.SyncToken}-${plan.hash}` });
    return { je: r?.JournalEntry, tid: r?._tid || null, version, changed: true };
  }
  // A new entry: content plus this claim (a lost reply is found by its number above, never made twice).
  const r = await qboApi(conn, token, '/journalentry', { method: 'POST', body: plan.payload, requestId: `jec-${plan.payload.TxnDate}-${h}-${plan.hash}-${shortHash(row.updated_at)}` });
  return { je: r?.JournalEntry, tid: r?._tid || null, version, changed: false };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  const block = await secondStepRefusal(req); if (block) return block;
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  let body: any = {};
  try { body = await req.json(); } catch { return json({ error: 'Bad request' }, 400); }
  const locationId = String(body.locationId || '');
  if (!locationId) return json({ error: 'locationId required' }, 400);
  const acc = await requireAccess(req, locationId);
  if (!acc.ok) return acc.res;
  const action = String(body.action || (body.auto ? 'post' : ''));
  const nowMs = Date.now();

  // 5.12.153: what the morning post was doing when it failed, so the failure is on the day's row.
  let autoDate: string | null = null; let autoPrior: any = null; let claimed = false; let realmRef: string | null = null; let rentFix = false;
  try {
    const link = await siteLink(locationId);
    realmRef = link.realm_id || null;

    if (action === 'history') {
      const { data } = await sb.from('qbo_sync_log').select('*').eq('location_id', locationId).eq('kind', KIND).order('ref_date', { ascending: false }).limit(60);
      return json({ ok: true, days: (data || []).map(rowView), autoDaily: !!link.auto_daily, startDate: link.start_date || null });
    }

    if (action === 'tax_report') {
      const from = String(body.from || ''), to = String(body.to || '');
      if (!isYmd(from) || !isYmd(to) || to < from) return json({ error: 'Choose the first and last day of the period.' }, 400);
      const ymds: string[] = [];
      for (let d = from; d <= to && ymds.length <= TAX_REPORT_MAX_DAYS; d = addDays(d, 1)) ymds.push(d);
      if (ymds.length > TAX_REPORT_MAX_DAYS) return json({ error: `Choose ${TAX_REPORT_MAX_DAYS} days or fewer (a quarter). For a year, run each quarter.` }, 400);
      const [venue, site] = await Promise.all([venueClock(platform, locationId), venueSite(platform, locationId).catch(() => ({ name: '' } as any))]);
      const days = ymds.map((ymd) => ({ ymd, ...businessDayWindow(ymd, venue.timezone, venue.dayStart) }));
      const window = { fromMs: days[0].fromMs, toMs: days[days.length - 1].toMs };
      const fromIso = new Date(window.fromMs).toISOString(), toIso = new Date(window.toMs).toISOString();
      const [sale, refund, taxRates, sent] = await Promise.all([
        salesRows(sb, locationId, fromIso, toIso),
        refundRows(sb, locationId, fromIso, toIso),
        venueTaxRates(sb, locationId),
        sb.from('qbo_sync_log').select('ref_date,status,qbo_id,detail').eq('location_id', locationId).eq('kind', KIND).gte('ref_date', from).lte('ref_date', to),
      ]);
      if (sent.error) throw new Error(`Could not read the days sent: ${sent.error.message}`);
      const rep: any = salesTaxReport({ saleRows: leaveOutDemo(sale).rows, refundRows: leaveOutDemo(refund).rows, window, days, taxRates });
      rep.daysSent = daysAgainstSent(rep.days, sent.data || []);
      return json({ ok: true, from, to, siteName: site.name || '', currency: venue.currency, timezone: venue.timezone, report: rep });
    }

    if (action === 'settings') {
      if (acc.service) return json({ error: 'Only a person can change this.' }, 403);
      const autoDaily = !!body.autoDaily;
      const startDate = body.startDate ? String(body.startDate) : null;
      if (startDate && !isYmd(startDate)) return json({ error: 'The start date is not a date.' }, 400);
      if (autoDaily && !startDate && !link.start_date) return json({ error: 'Choose the first day to send before switching the morning post on.' }, 400);
      const patch: any = { auto_daily: autoDaily, updated_at: new Date().toISOString() };
      if (startDate) patch.start_date = startDate;
      const { error } = await sb.from('qbo_site_links').update(patch).eq('location_id', locationId);
      if (error) throw new Error(error.message);
      await sb.from('qbo_sync_log').insert({ location_id: locationId, realm_id: link.realm_id, kind: 'daily_settings', ref_id: `${patch.updated_at}-${crypto.randomUUID().slice(0, 8)}`, status: 'ok', detail: { by: acc.userId, autoDaily, startDate: startDate || link.start_date }, updated_at: patch.updated_at });
      return json({ ok: true, autoDaily, startDate: startDate || link.start_date || null });
    }

    if (action === 'preview' || action === 'post') {
      let date = String(body.date || '');
      if (body.auto) {
        if (!acc.service) return json({ error: 'Only the nightly run posts by itself.' }, 403);
        if (!link.auto_daily) return json({ ok: true, skipped: 'auto_off' });
        const venue = await venueClock(platform, locationId);
        const cur = currentBusinessDay(nowMs, venue.timezone, venue.dayStart);
        const newest = autoDay(nowMs, cur, businessDayWindow(cur, venue.timezone, venue.dayStart).fromMs, addDays);
        if (link.start_date && newest < link.start_date) return json({ ok: true, skipped: 'before_start', date: newest });
        // 5.12.153: catch up. The oldest of the last 7 days (never before the start day) that is not
        // in QuickBooks and was not looked at in the last 50 minutes, so days missed while the
        // connection was down go in by themselves, and a day that is not ready never holds up the rest.
        let first = addDays(newest, -6);
        if (link.start_date && link.start_date > first) first = link.start_date;
        // Second review (31 Dec 2026): a food hall office site also looks back over its rent days,
        // from the start of its office history (at most 60 days): a rent day not in QuickBooks, or
        // in it for an amount that has changed since (late checks or refunds at a kitchen), is due.
        const hall = await fetchOfficeRent(sb, [locationId], addDays(newest, -(RENT_CATCHUP_DAYS - 1)), newest);
        // Shared books (or not known): the rent is never posted here, so no rent day is ever due.
        const office = hall.offices[locationId] && rentBooksVerdict(await officeSharesBooks(sb, locationId, 'qbo')) === 'post' ? hall.offices[locationId] : null;
        let rentFirst = office ? rentCatchUpFrom(office, newest) : first;
        if (link.start_date && link.start_date > rentFirst) rentFirst = link.start_date;
        const readFrom = rentFirst < first ? rentFirst : first;
        const { data: seenRows, error: seenErr } = await sb.from('qbo_sync_log').select('ref_date, status, qbo_id, updated_at, detail').eq('location_id', locationId).eq('kind', KIND).gte('ref_date', readFrom).lte('ref_date', newest);
        if (seenErr) throw new Error(`Could not read the days sent: ${seenErr.message}`);
        const seen = new Map((seenRows || []).map((r: any) => [r.ref_date, r]));
        date = '';
        for (let d = first; d <= newest; d = addDays(d, 1)) {
          const r: any = seen.get(d);
          if (r && ((r.status === 'ok' && r.qbo_id) || r.status === 'empty')) continue;
          if (r && nowMs - Date.parse(r.updated_at) < 50 * 60000) continue;
          date = d; break;
        }
        if (office) {
          const rows = (seenRows || []).filter((r: any) => r.ref_date >= rentFirst).map((r: any) => ({ ...r, status: r.status === 'ok' && !r.qbo_id ? 'sending' : r.status }));
          const [due] = rentDaysDue({ office, rows, sentOf: qboRentSent, lastDay: newest, nowMs, perRun: 1 });
          if (due && (!date || due < date)) date = due;
          // The rent days older than two days that are not in QuickBooks, as a venue notice.
          await noticeRentGaps(sb, locationId, '', rentGaps({ office, rows: rows.filter((r: any) => r.ref_date >= rentFirst), lastDay: newest }), { currency: office.currency || 'GBP', system: 'QuickBooks' });
        }
        if (!date) return json({ ok: true, already: true, date: newest });
        autoDate = date;
        rentFix = !!office && seen.get(date)?.status === 'ok' && !!seen.get(date)?.qbo_id;
      }
      if (!isYmd(date)) return json({ error: 'Choose a day.' }, 400);
      const prior = await logRow(locationId, date);
      autoPrior = prior;
      // A rent day whose rent changed after it was sent (rentFix) is sent again: the entry is updated.
      if (body.auto && prior?.qbo_id && prior.status === 'ok' && !rentFix) return json({ ok: true, already: true, date });

      const d = await planDay(locationId, date, link, { nowMs, makeTenders: action === 'post', userId: acc.userId });

      if (action === 'preview') {
        const accounts = await qboQueryAll(d.conn, d.token, 'Account', 'Active IN (true, false)').catch(() => []);
        const names = new Map(accounts.map((a: any) => [String(a.Id), `${a.AcctNum ? `${a.AcctNum} ` : ''}${a.FullyQualifiedName || a.Name}`]));
        for (const [id, n] of Object.entries(d.madeNames || {})) names.set(id, n as string);
        const v = view(d, names);
        const sent = rowView(prior);
        return json({ ok: true, date, entry: v, sent, changed: !!(sent?.qboId && sent.hash && sent.hash !== v.hash) });
      }

      // post
      const stop = stopWords(d);
      if (stop) {
        // A day held for the food hall rent is never 'empty': the catch up comes back to it.
        const empty = d.plan.empty && !d.rentHold;
        if (body.auto) await noteDay(locationId, d.conn.realm_id, date, prior, empty ? 'empty' : 'not_ready', stop);
        return json({ ok: false, date, error: stop, blocked: d.plan.blocked, gaps: d.gaps, ...(d.rentHold ? { rentHold: true } : {}) }, empty ? 200 : 400);
      }
      if (body.auto && d.wait) {
        await noteDay(locationId, d.conn.realm_id, date, prior, 'waiting', d.wait.message);
        return json({ ok: true, waiting: true, date, message: d.wait.message });
      }
      if (!body.auto && prior?.qbo_id && prior.status === 'ok' && prior.detail?.hash === d.plan.hash && prior.realm_id === d.conn.realm_id) {
        return json({ ok: true, date, already: true, sent: rowView(prior), message: `${dayWords(date)} is already in QuickBooks with these figures.` });
      }
      const held = await claim(locationId, d.conn.realm_id, date, prior);
      if (!held.ok) return json({ error: 'This day is being sent right now. Wait a minute, then look again.' }, 409);
      claimed = true;
      const row = held.row;
      try {
        const r = await send(d, locationId, row);
        if (!r.je?.Id) throw new Error('QuickBooks did not return the journal entry.');
        await record(row, { status: 'ok', qbo_id: String(r.je.Id), intuit_tid: r.tid, detail: {
          by: acc.userId, auto: !!body.auto, number: d.plan.number, hash: d.plan.hash, version: r.version, changed: r.changed, message: null,
          totals: Object.fromEntries(Object.entries(d.plan.totals).map(([k, v]) => [k, Number(v) / 100])),
          lines: d.plan.lines.map((l: any) => [l.kind, l.account, l.amount]), warnings: d.plan.warnings.map((w: any) => w.code),
          ...(d.plan.fee ? { cardFees: { net: d.plan.fee.net, line: d.plan.fee.line, reason: d.plan.fee.reason } } : {}),
        } });
        return json({ ok: true, date, qboId: String(r.je.Id), number: d.plan.number, changed: r.changed, tid: r.tid, warnings: d.plan.warnings });
      } catch (e) {
        const qe = e instanceof QboError ? e : null;
        await record(row, { status: 'error', intuit_tid: qe?.tid ?? null, detail: { by: acc.userId, auto: !!body.auto, message: (e as Error).message, code: qe?.code || null } });
        throw e;
      }
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (e) {
    const qe = e instanceof QboError ? e : null;
    if (body.auto && autoDate && !claimed && realmRef) {
      try { await noteDay(locationId, realmRef, autoDate, autoPrior, 'error', (e as Error).message || 'QuickBooks request failed'); } catch { /* the reply below still says it */ }
    }
    return json({ error: (e as Error).message || 'QuickBooks request failed', reconnect: qe?.reconnect || false, tid: qe?.tid || null }, qe?.status && qe.status < 500 ? qe.status : 500);
  }
});

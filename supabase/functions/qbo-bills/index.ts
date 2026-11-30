// supabase/functions/qbo-bills/index.ts
//
// QuickBooks Online, D5 part 1 (5.12.141): supplier bills and supplier credits, the same records
// xero-bills sends to Xero (rules in _shared/qboBillPlan.js).
//   POST { action, locationId }
//     list           the site's posted supplier invoices and credit notes of the last 120 days, each
//                    with its QuickBooks state (qbo_sync_log kinds 'bill' / 'vendor_credit'), and
//                    the automatic sending switch
//     send_bill      { invoiceId } -> one Bill; the supplier is found or made as a Vendor; the scan is
//                    attached (best effort); the invoice is then locked, as after Xero
//     send_credit    { noteId } -> one Vendor Credit
//     settings       { autoBills } a person switches automatic sending on (from now) or off
//     stock_preview  { month: 'YYYY-MM' } D5 part 2 (5.12.142): the month end stock journal of a LOCKED month
//                    (stock_report_month_end read AS THE LOGIN, its rules apply), as it would be sent
//     stock_send     { month } posts it (QuickBooks has no draft journal); Send again changes it in place
//     auto           the 15 minute job (SQL 20261221a): sends what is not in QuickBooks yet, posted
//                    since the switch went on, 10 of each a run; a refused one is tried again after 2
//                    hours, 6 times at most
// Never twice: one log row per document (claimed while sending); before making a bill, QuickBooks is
// searched for the same number from the same supplier (QuickBooks itself takes a duplicate, test 13):
// ours is adopted, one keyed in by hand is refused with plain words.
// Deploy with --no-verify-jwt (the function checks the caller itself).

import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { secondStepRefusal } from '../_shared/second-step.ts';
import { officeReachesVenue, stockOfficeReachesVenue, readOfficeReachFacts } from '../_shared/stockOfficeReach.js';
import { planBill, planVendorCredit, billGaps, vendorName, sameNumberVerdict, docNumberFor, billMemo, creditMemo, planStockJournal, monthWindow } from '../_shared/qboBillPlan.js';
import { shortHash } from '../_shared/qboDailyPlan.js';
import { apiBase, QBO_MINOR_VERSION, mayPostDate, currencyGap } from '../_shared/qboPlan.js';
import { accessFor, qboApi, qboQueryAll, companyFacts, QboError } from '../_shared/qbo.ts';
import { venueClock } from '../_shared/accountingData.ts';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const sb = createClient(SUPABASE_URL, SERVICE_ROLE, { auth: { autoRefreshToken: false, persistSession: false } });
const ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const platform = createClient(Deno.env.get('PLATFORM_SUPABASE_URL') ?? '', Deno.env.get('PLATFORM_SUPABASE_SERVICE_ROLE_KEY') ?? '', { auth: { autoRefreshToken: false, persistSession: false } });
const LOCK_MS = 5 * 60 * 1000;
const q = (s: string) => String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'");

// Who may send: the stock reach of xero-bills (a supplier bill is stock work), or the nightly key.
async function requireAccess(req: Request, locationId: string): Promise<{ ok: true; userId: string | null; service: boolean } | { ok: false; res: Response }> {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
  if (!token) return { ok: false, res: json({ error: 'Unauthorized' }, 401) };
  if (token === SERVICE_ROLE) return { ok: true, userId: null, service: true };
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return { ok: false, res: json({ error: 'Invalid token' }, 401) };
  const facts = await readOfficeReachFacts(sb, user, locationId);
  const office = officeReachesVenue(facts);
  const reach = office.ok ? office : stockOfficeReachesVenue(facts);
  if (!reach.ok) return { ok: false, res: json({ error: 'No access to this site' }, 403) };
  return { ok: true, userId: user.id, service: false };
}

async function siteLink(locationId: string) {
  const { data: link, error } = await sb.from('qbo_site_links').select('*').eq('location_id', locationId).maybeSingle();
  if (error) throw new Error(`Could not read this site's QuickBooks setup: ${error.message}`);
  if (!link?.connection_id) throw new QboError('This site is not connected to QuickBooks.', { status: 400 });
  return link;
}

// item id -> company stock category id; category id -> name (the org's categories).
async function categoriesOf(itemIds: string[]) {
  const ids = [...new Set(itemIds.filter(Boolean))].slice(0, 1000);
  const catOfItem: Record<string, string> = {};
  const catNames: Record<string, string> = {};
  if (!ids.length) return { catOfItem, catNames };
  const { data: items } = await sb.from('inventory_items').select('id, company_ref').in('id', ids);
  const refs = [...new Set((items || []).map((i: any) => i.company_ref).filter(Boolean))];
  if (!refs.length) return { catOfItem, catNames };
  const { data: cos } = await sb.from('stock_co_items').select('id, category_id').in('id', refs);
  const catOfCo: Record<string, string> = {};
  for (const c of cos || []) if (c.category_id) catOfCo[c.id] = c.category_id;
  const catIds = [...new Set(Object.values(catOfCo))];
  if (catIds.length) {
    const { data: cats } = await sb.from('stock_co_categories').select('id, name').in('id', catIds);
    for (const c of cats || []) catNames[c.id] = c.name;
  }
  for (const i of items || []) if (catOfCo[i.company_ref]) catOfItem[i.id] = catOfCo[i.company_ref];
  return { catOfItem, catNames };
}

// The supplier as a QuickBooks Vendor: found by name, else made. A name another kind of record holds
// (a customer of the same name) is made as "<name> (supplier)".
async function vendorFor(conn: any, token: string, name: string): Promise<string> {
  const want = vendorName(name);
  for (const n of [want, `${want.slice(0, 89)} (supplier)`]) {
    const hit = await qboQueryAll(conn, token, 'Vendor', `DisplayName = '${q(n)}'`);
    if (hit[0]?.Id) return String(hit[0].Id);
    try {
      const r = await qboApi(conn, token, '/vendor', { method: 'POST', body: { DisplayName: n } });
      if (r?.Vendor?.Id) return String(r.Vendor.Id);
    } catch (e) { if (!(e instanceof QboError) || e.code !== '6240') throw e; }
  }
  throw new Error(`QuickBooks would not take the supplier ${want}. Add it in QuickBooks as a Vendor, then send again.`);
}

async function logRow(locationId: string, kind: string, refId: string) {
  const { data } = await sb.from('qbo_sync_log').select('*').eq('location_id', locationId).eq('kind', kind).eq('ref_id', refId).maybeSingle();
  return data || null;
}
async function claim(locationId: string, realmId: string, kind: string, refId: string, prior: any) {
  const at = new Date().toISOString();
  if (!prior) {
    const { data, error } = await sb.from('qbo_sync_log').insert({ location_id: locationId, realm_id: realmId, kind, ref_id: refId, status: 'sending', detail: { startedAt: at, tries: 0 }, updated_at: at }).select('*').maybeSingle();
    return error ? null : data;
  }
  if (prior.status === 'ok') return null;
  if (prior.status === 'sending' && Date.now() - Date.parse(prior.updated_at) < LOCK_MS) return null;
  const { data } = await sb.from('qbo_sync_log').update({ status: 'sending', realm_id: realmId, updated_at: at }).eq('id', prior.id).eq('updated_at', prior.updated_at).select('*');
  return data?.[0] || null;
}
// The month's row, held while it is sent (one row per site per month, by its last day).
async function claimDate(locationId: string, realmId: string, kind: string, date: string, prior: any) {
  const at = new Date().toISOString();
  if (!prior) {
    const { data, error } = await sb.from('qbo_sync_log').insert({ location_id: locationId, realm_id: realmId, kind, ref_date: date, status: 'sending', detail: { startedAt: at, tries: 0 }, updated_at: at }).select('*').maybeSingle();
    return error ? null : data;
  }
  if (prior.status === 'sending' && Date.now() - Date.parse(prior.updated_at) < LOCK_MS) return null;
  const { data } = await sb.from('qbo_sync_log').update({ status: 'sending', realm_id: realmId, updated_at: at }).eq('id', prior.id).eq('updated_at', prior.updated_at).select('*');
  return data?.[0] || null;
}
async function finish(row: any, status: string, patch: Record<string, unknown>, qboId: string | null = null, tid: string | null = null) {
  const at = new Date().toISOString();
  const tries = Number(row.detail?.tries || 0) + 1;
  await sb.from('qbo_sync_log').update({ status, ...(qboId ? { qbo_id: qboId } : {}), ...(tid ? { intuit_tid: tid } : {}), detail: { ...(row.detail || {}), ...patch, tries, at }, updated_at: at }).eq('id', row.id);
}

// The scan of the invoice on the bill (QuickBooks upload, multipart). Best effort: the bill stands either way.
async function attachScan(conn: any, token: string, entity: string, id: string, path: string | null, name: string) {
  if (!path) return false;
  try {
    const dl = await sb.storage.from('invoice-scans').download(path);
    if (!dl.data) return false;
    const ext = (path.split('.').pop() || 'jpg').toLowerCase();
    const type = ({ jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', pdf: 'application/pdf', webp: 'image/webp', heic: 'image/heic' } as Record<string, string>)[ext] || 'application/octet-stream';
    const fileName = `${name.replace(/[^\w.-]+/g, '_')}.${ext}`;
    const form = new FormData();
    form.append('file_metadata_01', new Blob([JSON.stringify({ AttachableRef: [{ EntityRef: { type: entity, value: id } }], FileName: fileName, ContentType: type })], { type: 'application/json' }), 'attachment.json');
    form.append('file_content_01', new Blob([await dl.data.arrayBuffer()], { type }), fileName);
    const res = await fetch(`${apiBase(conn.environment)}/v3/company/${encodeURIComponent(conn.realm_id)}/upload?minorversion=${QBO_MINOR_VERSION}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, body: form });
    return res.ok;
  } catch (e) { console.warn('[qbo-bills] attach failed:', (e as Error)?.message); return false; }
}

// 5.12.152 review: bills, supplier credits and the stock journal obey the same two rules as the
// daily entry. QuickBooks ACCEPTS a post dated on or before its close date (sandbox test 11), so
// ServOS refuses it itself; and a live company in another currency never takes a site's money.
async function postRefusal(conn: any, token: string, locationId: string, txnDate: string): Promise<string | null> {
  const [facts, venue] = await Promise.all([companyFacts(conn, token), venueClock(platform, locationId)]);
  const closed = mayPostDate(txnDate, facts.prefs);
  if (!closed.ok) return closed.why;
  if (conn.environment !== 'sandbox') {
    const gap = currencyGap(venue.found ? venue.currency : null, conn.home_currency || facts.home_currency || null);
    if (gap) return gap;
  }
  return null;
}

// A document that cannot be sent (blocked by its plan or by the rules above) gets a row with a try
// count, so the 15 minute job backs off it (it used to retry it every run and use up the slots).
async function noteBlocked(locationId: string, realmId: string, kind: string, refId: string, prior: any, message: string) {
  const at = new Date().toISOString();
  if (prior && (prior.status === 'ok' && prior.realm_id === realmId)) return;
  if (prior && prior.status === 'sending' && Date.now() - Date.parse(prior.updated_at) < LOCK_MS) return;
  const tries = Number(prior?.detail?.tries || 0) + 1;
  if (!prior) await sb.from('qbo_sync_log').insert({ location_id: locationId, realm_id: realmId, kind, ref_id: refId, status: 'error', detail: { error: message, blocked: true, tries, at }, updated_at: at });
  else await sb.from('qbo_sync_log').update({ status: 'error', realm_id: realmId, detail: { ...(prior.detail || {}), error: message, blocked: true, tries, at }, updated_at: at }).eq('id', prior.id);
}

async function sendBill(locationId: string, invoiceId: string, link: any, by: string | null, auto: boolean) {
  const { token, conn } = await accessFor(sb, link.connection_id);
  const prior = await logRow(locationId, 'bill', invoiceId);
  if (prior?.status === 'ok' && prior.realm_id === conn.realm_id) return { ok: true, already: true, qboId: prior.qbo_id };
  const { data: inv } = await sb.from('supplier_invoices').select('*').eq('id', invoiceId).eq('location_id', locationId).maybeSingle();
  if (!inv) throw new QboError('Invoice not found.', { status: 404 });
  const [{ data: lines }, { data: supplier }] = await Promise.all([
    sb.from('supplier_invoice_lines').select('*').eq('invoice_id', invoiceId).order('sort_order'),
    inv.supplier_id ? sb.from('suppliers').select('name,payment_terms_days').eq('id', inv.supplier_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const { catOfItem, catNames } = await categoriesOf((lines || []).map((l: any) => l.matched_item_id));
  const plan = planBill({ inv, lines: lines || [], catOfItem, catNames, mapping: link.mapping || {}, qboLocationId: link.qbo_location_id || null, dueDays: supplier?.payment_terms_days || 30 });
  const refusedB = plan.blocked.length ? plan.blocked.join(' ') : await postRefusal(conn, token, locationId, String(plan.payload?.TxnDate || inv.invoice_date || ''));
  if (refusedB) { await noteBlocked(locationId, conn.realm_id, 'bill', invoiceId, prior, refusedB); throw new QboError(refusedB, { status: 400 }); }
  const row = await claim(locationId, conn.realm_id, 'bill', invoiceId, prior?.realm_id === conn.realm_id ? prior : (prior ? { ...prior, status: 'error' } : null));
  if (!row) return { ok: false, busy: true, error: 'This bill is being sent right now. Look again in a minute.' };
  try {
    const vendorId = await vendorFor(conn, token, supplier?.name || 'Unknown supplier');
    let bill: any = null;
    const doc = docNumberFor(inv.invoice_number);
    if (doc) {
      const found = await qboQueryAll(conn, token, 'Bill', `DocNumber = '${q(doc)}'`);
      const same = found.find((b: any) => String(b.VendorRef?.value) === vendorId) || null;
      const verdict = sameNumberVerdict(same, billMemo(inv.id, null));
      if (verdict === 'theirs') throw new QboError(`QuickBooks already has bill ${doc} from ${supplier?.name || 'this supplier'}, not sent by ServOS (keyed in by hand?). It was not sent a second time.`, { status: 409 });
      if (verdict === 'ours') bill = same;
    }
    let tid: string | null = null;
    if (!bill) {
      const r = await qboApi(conn, token, '/bill', { method: 'POST', body: { ...plan.payload, VendorRef: { value: vendorId } }, requestId: `bill-${invoiceId}` });
      bill = r?.Bill; tid = r?._tid || null;
    }
    if (!bill?.Id) throw new Error('QuickBooks did not return the bill.');
    const attached = await attachScan(conn, token, 'Bill', String(bill.Id), inv.image_path || null, `invoice-${inv.invoice_number || String(invoiceId).slice(0, 8)}`);
    if (!inv.locked_at) await sb.from('supplier_invoices').update({ locked_at: new Date().toISOString() }).eq('id', invoiceId).eq('location_id', locationId);
    await finish(row, 'ok', { by, auto, supplier: supplier?.name || null, number: inv.invoice_number || null, total: plan.total, attached, error: null, byAccount: plan.byAccount }, String(bill.Id), tid);
    return { ok: true, qboId: String(bill.Id), total: plan.total, attached };
  } catch (e) {
    await finish(row, 'error', { by, auto, error: (e as Error).message, code: (e as any)?.code || null }, null, (e as any)?.tid || null);
    throw e;
  }
}

async function sendCredit(locationId: string, noteId: string, link: any, by: string | null, auto: boolean) {
  const { token, conn } = await accessFor(sb, link.connection_id);
  const prior = await logRow(locationId, 'vendor_credit', noteId);
  if (prior?.status === 'ok' && prior.realm_id === conn.realm_id) return { ok: true, already: true, qboId: prior.qbo_id };
  const { data: note } = await sb.from('stock_credit_notes').select('*').eq('id', noteId).eq('location_id', locationId).maybeSingle();
  if (!note) throw new QboError('Credit note not found.', { status: 404 });
  const [{ data: request }, { data: supplier }] = await Promise.all([
    note.request_id ? sb.from('stock_credit_requests').select('reason,invoice_id').eq('id', note.request_id).maybeSingle() : Promise.resolve({ data: null }),
    note.supplier_id ? sb.from('suppliers').select('name').eq('id', note.supplier_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  const inv = request?.invoice_id ? (await sb.from('supplier_invoices').select('invoice_number').eq('id', request.invoice_id).maybeSingle()).data : null;
  const REASON: Record<string, string> = { overcharge: 'overcharge', short: 'short delivery', not_coming: 'not coming', damaged: 'damaged', other: 'other' };
  const plan = planVendorCredit({ note, mapping: link.mapping || {}, qboLocationId: link.qbo_location_id || null, reason: REASON[request?.reason] || null, invoiceNumber: inv?.invoice_number || null });
  const refusedC = plan.blocked.length ? plan.blocked.join(' ') : await postRefusal(conn, token, locationId, String(plan.payload?.TxnDate || note.note_date || ''));
  if (refusedC) { await noteBlocked(locationId, conn.realm_id, 'vendor_credit', noteId, prior, refusedC); throw new QboError(refusedC, { status: 400 }); }
  const row = await claim(locationId, conn.realm_id, 'vendor_credit', noteId, prior?.realm_id === conn.realm_id ? prior : (prior ? { ...prior, status: 'error' } : null));
  if (!row) return { ok: false, busy: true, error: 'This credit is being sent right now. Look again in a minute.' };
  try {
    const vendorId = await vendorFor(conn, token, supplier?.name || 'Unknown supplier');
    let vc: any = null;
    const doc = docNumberFor(note.number);
    if (doc) {
      const found = await qboQueryAll(conn, token, 'VendorCredit', `DocNumber = '${q(doc)}'`);
      const same = found.find((b: any) => String(b.VendorRef?.value) === vendorId) || null;
      const verdict = sameNumberVerdict(same, creditMemo(note.id, null));
      if (verdict === 'theirs') throw new QboError(`QuickBooks already has supplier credit ${doc} from ${supplier?.name || 'this supplier'}, not sent by ServOS. It was not sent a second time.`, { status: 409 });
      if (verdict === 'ours') vc = same;
    }
    let tid: string | null = null;
    if (!vc) {
      const r = await qboApi(conn, token, '/vendorcredit', { method: 'POST', body: { ...plan.payload, VendorRef: { value: vendorId } }, requestId: `vcr-${noteId}` });
      vc = r?.VendorCredit; tid = r?._tid || null;
    }
    if (!vc?.Id) throw new Error('QuickBooks did not return the supplier credit.');
    const attached = await attachScan(conn, token, 'VendorCredit', String(vc.Id), note.image_path || null, `credit-note-${note.number || String(noteId).slice(0, 8)}`);
    await finish(row, 'ok', { by, auto, supplier: supplier?.name || null, number: note.number || null, total: plan.total, attached, error: null }, String(vc.Id), tid);
    return { ok: true, qboId: String(vc.Id), total: plan.total, attached };
  } catch (e) {
    await finish(row, 'error', { by, auto, error: (e as Error).message, code: (e as any)?.code || null }, null, (e as any)?.tid || null);
    throw e;
  }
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
  const action = String(body.action || '');

  try {
    const link = await siteLink(locationId);

    if (action === 'list') {
      const since = new Date(Date.now() - 120 * 86400000).toISOString().slice(0, 10);
      const [{ data: invs }, { data: notes }] = await Promise.all([
        sb.from('supplier_invoices').select('id, supplier_id, invoice_number, invoice_date, total, status').eq('location_id', locationId).gte('invoice_date', since).order('invoice_date', { ascending: false }).limit(200),
        sb.from('stock_credit_notes').select('id, supplier_id, number, note_date, amount').eq('location_id', locationId).gte('note_date', since).order('note_date', { ascending: false }).limit(200),
      ]);
      // 5.12.153: the log rows of the documents shown (a read of the first 1000 rows lost newer ones).
      const docIds = [...(invs || []).map((i: any) => i.id), ...(notes || []).map((n: any) => n.id)];
      const logs: any[] = [];
      for (let i = 0; i < docIds.length; i += 200) {
        const { data, error } = await sb.from('qbo_sync_log').select('kind, ref_id, status, qbo_id, detail, updated_at, realm_id').eq('location_id', locationId).in('kind', ['bill', 'vendor_credit']).in('ref_id', docIds.slice(i, i + 200));
        if (error) throw new Error(`Could not read the send log: ${error.message}`);
        logs.push(...(data || []));
      }
      const supIds = [...new Set([...(invs || []), ...(notes || [])].map((r: any) => r.supplier_id).filter(Boolean))];
      const { data: sups } = supIds.length ? await sb.from('suppliers').select('id, name').in('id', supIds) : { data: [] as any[] };
      const supName: Record<string, string> = Object.fromEntries((sups || []).map((s: any) => [s.id, s.name]));
      const state = (kind: string, id: string) => {
        const r = (logs || []).find((l: any) => l.kind === kind && l.ref_id === id && l.realm_id === link.realm_id);
        return r ? { status: r.status, qboId: r.qbo_id, at: r.updated_at, error: r.detail?.error || null, attached: !!r.detail?.attached, auto: !!r.detail?.auto } : null;
      };
      const docs = [
        ...(invs || []).map((i: any) => ({ kind: 'bill', id: i.id, date: i.invoice_date, number: i.invoice_number, supplier: supName[i.supplier_id] || 'Unknown supplier', total: Number(i.total) || 0, posted: String(i.status || '').toUpperCase() === 'POSTED', qbo: state('bill', i.id) })),
        ...(notes || []).map((n: any) => ({ kind: 'vendor_credit', id: n.id, date: n.note_date, number: n.number, supplier: supName[n.supplier_id] || 'Unknown supplier', total: Number(n.amount) || 0, posted: true, qbo: state('vendor_credit', n.id) })),
      ].sort((a, b) => String(b.date).localeCompare(String(a.date)));
      return json({ ok: true, docs, gaps: billGaps(link.mapping || {}), autoBills: !!link.detail?.autoBills, autoBillsSince: link.detail?.autoBillsSince || null });
    }

    if (action === 'settings') {
      if (acc.service) return json({ error: 'Only a person can change this.' }, 403);
      const on = !!body.autoBills;
      const at = new Date().toISOString();
      const detail = { ...(link.detail || {}), autoBills: on, autoBillsSince: on ? (link.detail?.autoBills ? link.detail.autoBillsSince : at) : null };
      const { error } = await sb.from('qbo_site_links').update({ detail, updated_at: at }).eq('location_id', locationId);
      if (error) throw new Error(error.message);
      return json({ ok: true, autoBills: on, autoBillsSince: detail.autoBillsSince });
    }

    if (action === 'stock_preview' || action === 'stock_send') {
      if (acc.service) return json({ error: 'A person sends the month end stock journal.' }, 403);
      const ym = String(body.month || '');
      const w = monthWindow(ym);
      if (!w) return json({ error: 'Choose a month.' }, 400);
      const userToken = (req.headers.get('Authorization') || '').replace('Bearer ', '').trim();
      const asUser = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: `Bearer ${userToken}` } }, auth: { persistSession: false } });
      const { data: loc } = await sb.from('locations').select('id,name,org_id').eq('id', locationId).maybeSingle();
      const { data: rep, error: repErr } = await asUser.rpc('stock_report_month_end', { p_org: loc?.org_id, p_sites: [locationId], p_from: w.from, p_to: w.to });
      if (repErr) return json({ error: repErr.message || 'Could not read the month.' }, repErr.code === '42501' ? 403 : 400);
      const site = (Array.isArray(rep?.totals) ? rep.totals : []).find((t: any) => String(t?.location_id) === locationId) || null;
      const plan = planStockJournal({ site, ym, mapping: link.mapping || {}, qboLocationId: link.qbo_location_id || null, siteName: loc?.name || '', locationHash: shortHash(locationId) });
      const prior = (await sb.from('qbo_sync_log').select('*').eq('location_id', locationId).eq('kind', 'stock_journal').eq('ref_date', w.to).maybeSingle()).data;
      const sent = prior?.status === 'ok' && prior.realm_id === link.realm_id ? { qboId: prior.qbo_id, at: prior.updated_at, movement: prior.detail?.movement ?? null } : null;
      const view = { month: ym, words: w.words, locked: site?.locked === true, opening: plan.opening, closing: plan.closing, movement: plan.movement, blocked: plan.blocked, sent };
      if (action === 'stock_preview') return json({ ok: true, ...view });
      if (plan.blocked.length || !plan.payload) return json({ ok: false, error: plan.blocked.join(' ') || 'Nothing to send.', ...view }, 400);
      if (sent && Number(sent.movement) === plan.movement) return json({ ok: true, already: true, ...view });
      const { token, conn } = await accessFor(sb, link.connection_id);
      const refusedS = await postRefusal(conn, token, locationId, String(plan.payload.TxnDate || w.to));
      if (refusedS) return json({ ok: false, error: refusedS, ...view }, 400);
      const row = await claimDate(locationId, conn.realm_id, 'stock_journal', w.to, prior);
      if (!row) return json({ error: 'This journal is being sent right now. Look again in a minute.' }, 409);
      try {
        let current: any = null;
        if (row.qbo_id && row.realm_id === conn.realm_id) {
          try { current = (await qboApi(conn, token, `/journalentry/${encodeURIComponent(row.qbo_id)}`))?.JournalEntry || null; }
          catch (e) { if (!(e instanceof QboError) || (e.code !== '610' && e.code !== '2500' && e.status !== 404)) throw e; }
        }
        if (!current) current = (await qboQueryAll(conn, token, 'JournalEntry', `DocNumber = '${q(plan.payload.DocNumber)}'`)).find((j: any) => String(j.PrivateNote || '').startsWith('ServOS closing stock')) || null;
        const version = Number(row.detail?.version || 0) + 1;
        const r = current
          // 5.12.153: the request id follows the CONTENT (QuickBooks replays the first answer for an id
          // it has seen, so a reused id could record new figures that QuickBooks never took).
          ? await qboApi(conn, token, '/journalentry', { method: 'POST', body: { ...plan.payload, Id: current.Id, SyncToken: current.SyncToken, sparse: false }, requestId: `stu-${w.to}-${shortHash(locationId)}-${current.SyncToken}-${shortHash(JSON.stringify(plan.payload))}` })
          : await qboApi(conn, token, '/journalentry', { method: 'POST', body: plan.payload, requestId: `stc-${w.to}-${shortHash(locationId)}-${shortHash(JSON.stringify(plan.payload))}-${shortHash(row.updated_at)}` });
        const je = r?.JournalEntry;
        if (!je?.Id) throw new Error('QuickBooks did not return the journal entry.');
        await finish(row, 'ok', { by: acc.userId, version, movement: plan.movement, opening: plan.opening, closing: plan.closing, number: plan.payload.DocNumber, error: null }, String(je.Id), r?._tid || null);
        return json({ ok: true, qboId: String(je.Id), changed: !!current, ...view });
      } catch (e) {
        await finish(row, 'error', { by: acc.userId, error: (e as Error).message }, null, (e as any)?.tid || null);
        throw e;
      }
    }

    if (action === 'send_bill') return json(await sendBill(locationId, String(body.invoiceId || ''), link, acc.userId, false));
    if (action === 'send_credit') return json(await sendCredit(locationId, String(body.noteId || ''), link, acc.userId, false));

    if (action === 'auto') {
      if (!acc.service) return json({ error: 'Only the 15 minute job sends by itself.' }, 403);
      if (!link.detail?.autoBills || !link.detail?.autoBillsSince || billGaps(link.mapping || {}).length) return json({ ok: true, skipped: true });
      const since = link.detail.autoBillsSince;
      // 5.12.153: oldest first, paged, and each page checked against ITS OWN log rows (the old read
      // took 200 unordered rows and 1000 log rows, so a busy site stopped sending without a word).
      const due = (r: any) => {
        if (!r || r.realm_id !== link.realm_id) return true;
        if (r.status === 'ok') return false;
        if (r.status === 'sending') return Date.now() - Date.parse(r.updated_at) > LOCK_MS;   // a send cut off mid way
        return Number(r.detail?.tries || 0) < 6 && Date.now() - Date.parse(r.updated_at) > 2 * 3600 * 1000;
      };
      const dueIds = async (table: string, dateCol: string, kind: string, filter: (row: any) => boolean) => {
        const out: string[] = [];
        for (let off = 0; off < 20000 && out.length < 10; off += 500) {
          const { data, error } = await sb.from(table).select(`id, ${dateCol}${table === 'supplier_invoices' ? ', status' : ''}`).eq('location_id', locationId).gte(dateCol, since)
            .order(dateCol, { ascending: true }).order('id', { ascending: true }).range(off, off + 499);
          if (error) throw new Error(`Could not read ${table}: ${error.message}`);
          const rows = (data || []).filter(filter);
          if (rows.length) {
            const { data: logs, error: lErr } = await sb.from('qbo_sync_log').select('ref_id, status, updated_at, detail, realm_id').eq('location_id', locationId).eq('kind', kind).in('ref_id', rows.map((r: any) => r.id));
            if (lErr) throw new Error(`Could not read the send log: ${lErr.message}`);
            const byId = new Map((logs || []).map((l: any) => [l.ref_id, l]));
            for (const r of rows) if (out.length < 10 && due(byId.get(r.id))) out.push(r.id);
          }
          if (!data || data.length < 500) break;
        }
        return out;
      };
      const [billIds, creditIds] = await Promise.all([
        dueIds('supplier_invoices', 'posted_at', 'bill', (x: any) => String(x.status || '').toUpperCase() === 'POSTED'),
        dueIds('stock_credit_notes', 'created_at', 'vendor_credit', () => true),
      ]);
      const results: any[] = [];
      for (const id of billIds) {
        try { results.push({ id, ...(await sendBill(locationId, id, link, null, true)) }); } catch (e) { results.push({ id, error: (e as Error).message }); }
      }
      for (const id of creditIds) {
        try { results.push({ id, ...(await sendCredit(locationId, id, link, null, true)) }); } catch (e) { results.push({ id, error: (e as Error).message }); }
      }
      return json({ ok: true, results });
    }

    return json({ error: 'Unknown action' }, 400);
  } catch (e) {
    const qe = e instanceof QboError ? e : null;
    return json({ error: (e as Error).message || 'QuickBooks request failed', reconnect: qe?.reconnect || false, tid: qe?.tid || null }, qe?.status && qe.status < 500 ? qe.status : 500);
  }
});

/**
 * Invoices: scan a supplier invoice / delivery note, review, and post to stock.
 * Slice 7. Snap/upload → Claude vision extracts lines → match to stock items →
 * confirm → posts PURCHASE_RECEIPT + updates cost. Always human-reviewed before posting.
 *
 * v5.11.96 (multi site stock Drop 3, contract 3.2): moved here whole from sections/Invoices.jsx. The
 * router (sections/Invoices.jsx) shows this screen for a one site company, exactly as before.
 *
 * 5.12.318 (one set of screens): this is Invoices > Scan or upload for EVERY company (InvoicesCompany.jsx gives
 * it `inTab`: no second page title, and `from`: an inbox file to read straight away, { inboxId, file }). On its
 * own, with its title, it is only for a scope that could not be read.
 */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { photoInputProps } from '../../../lib/cameraCapture';
import { useStore } from '../../../store';
import { supabase, getActiveLocationSync, getLocationId } from '../../../lib/supabase';
import { getLocationConfig } from '../../../lib/locationTime';
import { useSiteMoney } from '../stock/useSiteCurrency';
import { fmtYmd, fmtVenueDate } from '../../../lib/venueDate';
import { dateNumeric } from '../../../lib/venueDates';
import NumberField from '../../../components/NumberField';
import { Icon } from '../../../components/ServOSIcons';
import { formatRateLabel, purchaseNet } from '../../../lib/tax';
import { convert } from '../../../lib/stock/conversion';
import { fetchSuppliers, fetchInventoryItems } from '../../../lib/stock/data';
import { scanInvoice, postInvoice, fetchInvoices, fetchPurchaseOrders } from '../../../lib/stock/purchasing';
import { findDuplicateInvoice, duplicateInvoiceText, receivedOrdersOverlapping } from '../../../lib/stock/purchasingRules';
import { areasReady, fetchAreas } from '../../../lib/stock/areas';
import { pickSupplierProduct } from '../../../lib/stock/costing';
import { matchScannedLine } from '../../../lib/stock/purchasingRules';
import { newUuid } from '../../../lib/stock/phase0Rules';
import { xeroStatus, xeroPushBill, xeroDocuments, xeroDocState } from '../../../lib/xero';
import { PageHeader, ReportTable, useSort, sortRows, SubToolbar, Tag } from '../reports/reportKit';
import { Money } from '../stock/SiteMoney';
import { useSiteStockContext } from '../../../lib/stock/siteContext';
import { stockTaxWords, purchaseRateDec } from '../../../lib/stock/stockRegion';
import { knownCode } from '../../../lib/stock/siteMoney';

const SCAN_WORDS = 'Snap or upload an invoice or delivery note. It is read for you, you check it, then it updates stock and costs.';
const field = { width: '100%', background: 'var(--bg2)', color: 'var(--t1)', border: '1px solid var(--bdr)', borderRadius: 6, padding: '8px 10px', fontSize:16, outline: 'none', boxSizing: 'border-box' };
const lbl = { display: 'block', fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 5 };

// v5.11.64: a read line is matched by the supplier's product code first, then our SKU, then the
// name (the old scoring, unchanged). The rule lives in purchasingRules.matchScannedLine and is
// shared with the Manager app's Receive. The supplier SKU comes from the pack of the supplier the
// header matched (else the item's chosen pack), so a note from Bakehouse matches Bakehouse's codes.
const candidatesFor = (items, supplierId) => items.filter(it => !it.archivedAt).map(it => {
  const packs = it.supplierProducts || [];
  const sp = (supplierId && packs.find(p => p.supplierId === supplierId)) || pickSupplierProduct(it);
  return { key: it.id, name: it.name, itemSku: it.sku || null, supplierSku: sp?.supplierSku || null, item: it };
});
const guessMatch = (line, cands) => matchScannedLine(line, cands).match?.item || null;

// v5.11.89 (multi site stock Drop 1): siteId is the picker's site (the signed in venue for a one site
// company). Another site's invoice is worked out on THAT site's tax rates (siteContext.js), never the
// signed in venue's: their ids never match and every line would post at 0% VAT.
export default function InvoicesSite({ siteId = null, inTab = false, from = null, onPosted = null } = {}) {
  const showToast = useStore(s => s.showToast);
  const { taxRates } = useSiteStockContext(siteId);
  // 5.12.57: this site's money (its own currency, not the signed in venue's), in place of the imports.
  const { money, currencySymbol, code: cur } = useSiteMoney(siteId);
  const ratesById = useMemo(() => { const m = {}; taxRates.forEach(r => { m[r.id] = r; }); return m; }, [taxRates]);
  // 5.12.57 (US basics batch 7): a US site's words ('tax', 'before tax'), and no purchase rate there:
  // the tax on a line is a plain percent (taxPct) that stays IN the cost (a US venue usually cannot
  // claim it back), never one of the site's sales tax rates. A UK site works exactly as before.
  const tw = stockTaxWords(cur);
  const lineRateDec = useCallback((l) => purchaseRateDec(cur, ratesById[l.purchaseTaxRateId]?.rate || 0), [ratesById, cur]);
  const rawLineOf = (l) => (l.lineTotal != null ? Number(l.lineTotal) : Number(l.qty) * Number(l.unitPrice));
  // NET line total: strip VAT only when the operator flagged the line inc-VAT.
  const netLineOf = useCallback((l) => purchaseNet(rawLineOf(l), l.priceIncludesTax === true, lineRateDec(l)) ?? 0, [lineRateDec]);
  const usPctOf = (l) => (tw.keptInCost && Number(l.taxPct) > 0 ? Number(l.taxPct) / 100 : 0);
  const lineTaxDec = (l) => (tw.keptInCost ? usPctOf(l) : lineRateDec(l));
  // the line's cost: the net line, plus a US line's tax (which stays in the cost)
  const costLineOf = (l) => netLineOf(l) * (1 + usPctOf(l));
  const [locId, setLocId] = useState(siteId || getActiveLocationSync());
  const [suppliers, setSuppliers] = useState([]);
  const [items, setItems] = useState([]);
  const [history, setHistory] = useState([]);
  const [ready, setReady] = useState(false);              // the suppliers and items are in: a file can be matched
  const [scanning, setScanning] = useState(false);
  const [review, setReview] = useState(null);   // { header, lines }
  const [posting, setPosting] = useState(false);
  const [pendingFile, setPendingFile] = useState(null);   // the scanned file, stored + attached to the Xero bill
  const [xeroOn, setXeroOn] = useState(false);
  const [xeroPush, setXeroPush] = useState({});            // invoiceId -> 'busy' | {link} | {error}
  const [venueTz, setVenueTz] = useState(null);
  // 16 Oct 2026 (stock areas): where the invoice's stock lands. '' = the database decides (the
  // receiving area, else each item's own area). No areas before the migration.
  const [areas, setAreas] = useState([]);
  const [landArea, setLandArea] = useState('');
  // Sorting is applied ONLY to the read-only posted-invoice history (real row ids).
  // The review grid below is addressed by array index and must never be reordered.
  const [histSort, onHistSort] = useSort('date', 'desc');

  const reload = useCallback(async () => {
    const loc = locId || getActiveLocationSync() || await getLocationId().catch(() => null);
    if (loc && loc !== locId) setLocId(loc);
    getLocationConfig(loc).then(c => setVenueTz(c?.timezone || null)).catch(() => {});
    const areasOn = await areasReady(loc);
    const [{ data: s }, { data: it }, { data: h }, areaRes] = await Promise.all([
      fetchSuppliers(loc), fetchInventoryItems(loc), fetchInvoices(loc),
      areasOn ? fetchAreas(loc) : Promise.resolve({ data: [] }),
    ]);
    setSuppliers(s || []); setItems(it || []); setHistory(h || []); setReady(true);
    setAreas(areaRes.data || []); setLandArea((areaRes.data || []).find(a => a.isReceiving)?.id || '');
    // 5.12.73: bills the 15 minute job sent (or could not) show their mark here too, not only
    // the ones pushed from this screen in this visit.
    if (loc) xeroStatus(loc).then(async (st) => {
      setXeroOn(!!st?.connected);
      if (!st?.connected) return;
      const ids = (h || []).filter(i => (i.status || '').toUpperCase() === 'POSTED').map(i => i.id).filter(Boolean);
      if (!ids.length) return;
      const d = await xeroDocuments(loc, 'bill', ids).catch(() => null);
      if (d?.docs) setXeroPush(p => ({ ...xeroDocState(d.docs), ...p }));
    }).catch(() => {});
  }, [locId]);
  useEffect(() => { reload(); /* eslint-disable-next-line */ }, []);

  const pushToXero = async (invId) => {
    setXeroPush(p => ({ ...p, [invId]: 'busy' }));
    try {
      const r = await xeroPushBill(locId, invId);
      setXeroPush(p => ({ ...p, [invId]: { link: r.link || (r.detail && r.detail.link) || null } }));
      showToast?.(r.already ? 'Already in Xero' : 'Sent to Xero', 'success');
    } catch (e) {
      setXeroPush(p => ({ ...p, [invId]: { error: e.message } }));
      showToast?.(e.message || 'Xero push failed', 'error');
    }
  };

  const onFile = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    readFile(f);
    e.target.value = '';
  };
  // inboxId: the file came from the invoice inbox, which is marked Posted when this invoice is
  const readFile = (f, inboxId = null) => {
    setPendingFile(f);
    const reader = new FileReader();
    reader.onload = async () => {
      const b64 = String(reader.result).split(',')[1];
      setScanning(true);
      const { data, error } = await scanInvoice(b64, f.type, locId, { currency: cur }); // 5.12.57: read as this site's country, currency and dates
      setScanning(false);
      // v5.11.65: scanInvoice answers { error: '<text>' }; reading .message off a string gave an empty toast
      if (error) { showToast?.(typeof error === 'string' ? error : (error.message || 'Could not read the invoice'), 'error'); return; }
      const sup = suppliers.find(s => (s.name || '').toLowerCase() === (data.supplier_name || '').toLowerCase());
      const cands = candidatesFor(items, sup?.id || null);
      setReview({
        // v5.11.79: this invoice's own id, made once per scan, so a retry after a lost answer is a repeat, never a second posting
        header: { clientId: newUuid(), ...(inboxId ? { inboxId } : {}), supplierId: sup?.id || '', supplierName: data.supplier_name, invoiceNumber: data.invoice_number || '', invoiceDate: data.invoice_date || '', subtotal: data.subtotal, tax: data.tax, total: data.total, ocrConfidence: data.confidence != null ? Math.round(Number(data.confidence) * 100) : null, rawJson: data },
        lines: (data.lines || []).map(l => {
          const m = guessMatch(l, cands);
          return { matchedItemId: m?.id || '', description: l.description || '', qty: Number(l.qty) || 0, unit: l.unit || (m?.baseUnit) || 'each', unitPrice: Number(l.unit_price) || 0, lineTotal: l.line_total != null ? Number(l.line_total) : null, purchaseTaxRateId: tw.keptInCost ? '' : (m?.purchaseTaxRateId || ''), priceIncludesTax: false, ...(tw.keptInCost ? { taxPct: '' } : {}) };
        }),
      });
    };
    reader.readAsDataURL(f);
  };
  // 5.12.318: Post on an inbox file reads it here at once, when the suppliers and items are in (it used to open
  // this tab empty, and the same file had to be picked again).
  const fromRef = useRef(false);
  useEffect(() => {
    if (!from?.file || !ready || fromRef.current) return;
    fromRef.current = true;
    readFile(from.file, from.inboxId || null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [from, ready]);

  const itemById = useCallback((id) => items.find(i => i.id === id), [items]);
  const updLine = (i, k, v) => setReview(r => ({ ...r, lines: r.lines.map((l, j) => j === i ? { ...l, [k]: v } : l) }));
  const updHeader = (k, v) => setReview(r => ({ ...r, header: { ...r.header, [k]: v } }));
  const rmLine = (i) => setReview(r => ({ ...r, lines: r.lines.filter((_, j) => j !== i) }));

  // per-line derived unit cost (per base) + price-change flag vs current cost
  const lineInfo = (l) => {
    const it = itemById(l.matchedItemId);
    if (!it) return { newCost: null, flag: l.matchedItemId ? null : 'NEW' };
    let qtyBase;
    try { qtyBase = convert(Number(l.qty), l.unit || it.baseUnit, it.baseUnit, { itemConversions: (it.conversions || []).map(c => ({ fromQty: c.fromQty, fromUnit: c.fromUnit, toQty: c.toQty, toUnit: c.toUnit })) }); }
    catch { return { newCost: null, flag: 'UNIT?' }; }
    const total = costLineOf(l);   // NET (VAT stripped if the line is inc-VAT); a US line's tax stays in
    const newCost = qtyBase > 0 ? total / qtyBase : null;
    let flag = null;
    if (newCost != null && it.currentCost != null && it.currentCost > 0) {
      const chg = (newCost - it.currentCost) / it.currentCost;
      if (chg > 0.05) flag = `↑ ${(chg * 100).toFixed(0)}%`;
      else if (chg < -0.05) flag = `↓ ${(Math.abs(chg) * 100).toFixed(0)}%`;
    }
    return { newCost, flag, wasCost: it.currentCost > 0 ? Number(it.currentCost) : null };
  };

  const post = async () => {
    const matched = review.lines.filter(l => l.matchedItemId && Number(l.qty) > 0);
    if (!matched.length) { showToast?.('Match at least one line to a stock item', 'error'); return; }
    // v5.11.79 (stock plan 4.9): the same invoice number from the same supplier is posted already.
    // The database refuses it too; saying so here keeps the scan from being uploaded twice.
    const dup = findDuplicateInvoice(history, { supplierId: review.header.supplierId || null, invoiceNumber: review.header.invoiceNumber });
    if (dup) { showToast?.(duplicateInvoiceText(review.header.invoiceNumber, suppliers.find(x => x.id === review.header.supplierId)?.name || ''), 'error'); return; }
    // v5.11.79: an order from this supplier received in the last 14 days with these items is probably
    // this delivery. Posting the invoice as its own delivery would count that stock twice.
    let poId = null;
    if (review.header.supplierId) {
      const { data: pos } = await fetchPurchaseOrders(locId, 100);
      const overlap = receivedOrdersOverlapping(pos || [], { supplierId: review.header.supplierId, itemIds: matched.map(l => l.matchedItemId) });
      if (overlap.length) {
        const o = overlap[0];
        const when = (o.receivedAt && dateNumeric(o.receivedAt, cur, venueTz)) || 'recently'; // 5.12.57: the site's day and words, not the laptop's
        if (window.confirm(`Order ${o.reference || ''} from this supplier was received on ${when} with ${o.overlap} of these items.\n\nOK: keep this invoice as the paperwork for that order (its stock is in already, nothing is counted twice).\nCancel: post it as a separate delivery.`)) poId = o.id;
      }
    }
    setPosting(true);
    // Keep the scanned file: upload to the private invoice-scans bucket so it can be
    // re-viewed later and attached to the Xero bill. Best-effort — posting continues.
    let imagePath = null;
    if (pendingFile && supabase && locId) {
      try {
        const ext = (pendingFile.name?.split('.').pop() || (pendingFile.type === 'application/pdf' ? 'pdf' : 'jpg')).toLowerCase();
        const path = `${locId}/${crypto.randomUUID()}.${ext}`;
        const up = await supabase.storage.from('invoice-scans').upload(path, pendingFile, { contentType: pendingFile.type || 'image/jpeg' });
        if (!up.error) imagePath = path;
      } catch { /* non-fatal */ }
    }
    // Store the VAT computed from the (reviewed) lines, net of any inc-VAT entries.
    const net = review.lines.reduce((s, l) => s + netLineOf(l), 0);
    const vat = review.lines.reduce((s, l) => s + netLineOf(l) * lineTaxDec(l), 0);
    // 5.12.57: a US line goes with its tax in its total (the cost), and no rate
    const sent = (l) => (tw.keptInCost ? { ...l, lineTotal: Math.round(costLineOf(l) * 100) / 100, purchaseTaxRateId: null, priceIncludesTax: false } : l);
    const { error, text } = await postInvoice({
      ...review.header, imagePath, poId,
      subtotal: Math.round(net * 100) / 100, tax: Math.round(vat * 100) / 100, total: Math.round((net + vat) * 100) / 100,
      flags: undefined,
    }, review.lines.map(l => ({ ...sent(l), flags: lineInfo(l).flag ? [lineInfo(l).flag] : [] })), locId, { areaId: landArea || null });
    setPosting(false);
    if (error) { showToast?.(error.message, 'error'); return; }
    showToast?.(text || `Posted invoice, ${matched.length} line${matched.length === 1 ? '' : 's'} received`, 'success');
    setReview(null); setPendingFile(null); await reload();
    onPosted?.();
  };

  const supplierNameOf = useCallback((inv) => suppliers.find(s => s.id === inv.supplierId)?.name || '', [suppliers]);

  // Read-only history — safe to sort (each row carries its own invoice id).
  const historyRows = useMemo(() => sortRows(history, histSort, {
    date: (inv) => inv.invoiceDate || inv.createdAt || '',
    supplier: supplierNameOf,
    number: (inv) => inv.invoiceNumber || '',
    total: (inv) => (inv.total == null ? null : Number(inv.total)),
    status: (inv) => inv.status || '',
  }), [history, histSort, supplierNameOf]);

  const historyCols = useMemo(() => [
    { key: 'date', label: 'Date', sortable: true, render: (inv) => <span style={{ color: 'var(--t3)', whiteSpace: 'nowrap' }}>{inv.invoiceDate ? fmtYmd(inv.invoiceDate) : fmtVenueDate(inv.createdAt, venueTz)}</span> },
    { key: 'supplier', label: 'Supplier', sortable: true, render: (inv) => <span style={{ color: 'var(--t1)' }}>{supplierNameOf(inv) || '—'}</span> },
    { key: 'number', label: 'Invoice #', sortable: true, render: (inv) => inv.invoiceNumber || '—' },
    { key: 'total', label: 'Total', align: 'right', sortable: true, render: (inv) => <Money v={inv.total} code={cur} /> },
    { key: 'status', label: 'Status', sortable: true, render: (inv) => <Tag label={inv.status} tone={(inv.status || '').toUpperCase() === 'POSTED' ? 'good' : 'neutral'} /> },
    ...(xeroOn ? [{
      key: 'xero', label: 'Xero', render: (inv) => {
        // v5.5.923 — ONLY a POSTED invoice may go to Xero. PO-attached paperwork rows are
        // status REVIEW with a null total; pushing one created an AUTHORISED £0 bill in the
        // venue's accounts AND the sync-log dedupe then blocked the real push forever.
        if ((inv.status || '').toUpperCase() !== 'POSTED') return <span style={{ color: 'var(--t4)', fontSize:15 }} title="Attached paperwork, post the invoice before sending it to Xero">not posted</span>;
        const st = xeroPush[inv.id];
        if (st === 'busy') return <span style={{ color: 'var(--t3)', fontSize:15 }}>Sending…</span>;
        if (st && st.link) return <a href={st.link} target="_blank" rel="noreferrer" style={{ color: 'var(--acc)', fontWeight: 700, fontSize:15, textDecoration: 'none' }}>✓ In Xero ↗</a>;
        if (st && !st.link && !st.error) return <span style={{ color: 'var(--grn)', fontSize:15, fontWeight: 700 }}>✓ In Xero</span>;
        return <button onClick={() => pushToXero(inv.id)} style={{ padding: '5px 11px', borderRadius: 9, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontSize:15, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>Push to Xero</button>;
      },
    }] : []),
    /* eslint-disable-next-line react-hooks/exhaustive-deps */
  ], [supplierNameOf, xeroOn, xeroPush, venueTz, cur]);

  return (
    <div style={inTab ? undefined : { height: '100%', overflowY: 'auto', background: 'var(--bg0)', padding: '28px 32px 48px', boxSizing: 'border-box' }}>
      {inTab ? <div style={{ fontSize: 17, color: 'var(--t2)', marginBottom: 14 }}>{SCAN_WORDS}</div> : <PageHeader title="Supplier invoices" subtitle={SCAN_WORDS} />}

      {!review && (
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 10, padding: '11px 18px', borderRadius: 12, background: 'var(--acc)', color: '#0b0c10', fontSize:17, fontWeight: 700, cursor: scanning ? 'default' : 'pointer', opacity: scanning ? 0.6 : 1 }}>
          {scanning ? 'Scanning…' : <><Icon name="camera" size={16} />Scan / upload invoice</>}
          <input {...photoInputProps(undefined, 'image/*,application/pdf')} onChange={onFile} disabled={scanning} style={{ display: 'none' }} />
        </label>
      )}

      {review && (
        <div style={{ background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 16, padding: 18, marginBottom: 24 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
            <div style={{ fontSize:17, fontWeight: 700, color: 'var(--t1)' }}>Review invoice {review.header.ocrConfidence != null && <span style={{ fontSize:15, color: 'var(--t3)', fontWeight: 500 }}>· {review.header.ocrConfidence}% confidence</span>}</div>
            <button onClick={() => setReview(null)} style={{ background: 'transparent', border: '1px solid var(--bdr)', borderRadius: 9, padding: '5px 11px', color: 'var(--t3)', cursor: 'pointer', fontSize:17, fontWeight: 600, fontFamily: 'inherit' }}>Discard</button>
          </div>
          {(() => {
            // 5.12.57: the reader says the invoice is in another currency than this site's
            const read = knownCode(review.header.rawJson?.currency);
            return read && read !== cur ? <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize:16, color: 'var(--amber)', marginBottom: 12 }}><Icon name="warn" size={13} />This invoice reads in {read}, but this site is in {cur}. Check every amount before posting.</div> : null;
          })()}
          <div style={{ display: 'grid', gridTemplateColumns: '2fr 1fr 1fr', gap: 12, marginBottom: 14 }}>
            <div><label style={lbl}>Supplier {review.header.supplierName ? `(read: ${review.header.supplierName})` : ''}</label>
              <select value={review.header.supplierId} onChange={e => updHeader('supplierId', e.target.value)} style={field}>
                <option value="">— match supplier —</option>
                {suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <div><label style={lbl}>Invoice #</label><input value={review.header.invoiceNumber} onChange={e => updHeader('invoiceNumber', e.target.value)} style={field} /></div>
            <div><label style={lbl}>Date</label><input type="date" value={review.header.invoiceDate || ''} onChange={e => updHeader('invoiceDate', e.target.value)} style={field} /></div>
          </div>

          {/* Review grid — rows are addressed by ARRAY INDEX (updLine/rmLine), so this
              table is intentionally never sorted or reordered. Presentation only. */}
          <div style={{ border: '1px solid var(--bdr)', borderRadius: 12, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize:16 }}>
            <thead><tr style={{ textAlign: 'left' }}>
              {['On invoice', 'Match to stock item', 'Qty', 'Unit', 'Line total', tw.Tax, tw.keptInCost ? 'New unit cost (tax in)' : 'New unit cost (ex VAT)', ''].map(h => <th key={h} style={{ padding: '10px 10px', background: 'var(--bg2)', borderBottom: '1px solid var(--bdr)', color: 'var(--t3)', fontSize:15, fontWeight: 600, whiteSpace: 'nowrap' }}>{h}</th>)}
            </tr></thead>
            <tbody>
              {review.lines.map((l, i) => {
                const info = lineInfo(l);
                return (
                  <tr key={i}>
                    <td style={{ padding: '7px 10px', borderBottom: '1px solid var(--bdr)' }}><input value={l.description} onChange={e => updLine(i, 'description', e.target.value)} style={{ ...field, width: 200 }} /></td>
                    <td style={{ padding: '7px 10px', borderBottom: '1px solid var(--bdr)' }}>
                      <select value={l.matchedItemId} onChange={e => { const it = itemById(e.target.value); updLine(i, 'matchedItemId', e.target.value); if (it && (!l.unit)) updLine(i, 'unit', it.baseUnit); updLine(i, 'purchaseTaxRateId', it?.purchaseTaxRateId || ''); }} style={{ ...field, width: 200, color: l.matchedItemId ? 'var(--t1)' : 'var(--red)', borderColor: l.matchedItemId ? 'var(--bdr)' : 'var(--red-b)' }}>
                        <option value="">— unmatched —</option>
                        {items.filter(it => !it.archivedAt).map(it => <option key={it.id} value={it.id}>{it.name}</option>)}
                      </select>
                    </td>
                    <td style={{ padding: '7px 10px', borderBottom: '1px solid var(--bdr)' }}><NumberField width={96} value={l.qty} onChange={v => updLine(i, 'qty', v)} /></td>
                    <td style={{ padding: '7px 10px', borderBottom: '1px solid var(--bdr)' }}><input value={l.unit} onChange={e => updLine(i, 'unit', e.target.value)} style={{ ...field, width: 64 }} /></td>
                    <td style={{ padding: '7px 10px', borderBottom: '1px solid var(--bdr)' }}><NumberField width={112} value={l.lineTotal ?? ''} onChange={v => updLine(i, 'lineTotal', v === '' ? null : v)} placeholder={money(Number(l.qty) * Number(l.unitPrice))} /></td>
                    <td style={{ padding: '7px 10px', borderBottom: '1px solid var(--bdr)', whiteSpace: 'nowrap' }}>
                      {tw.keptInCost ? <NumberField width={78} unit="%" value={l.taxPct ?? ''} onChange={v => updLine(i, 'taxPct', v)} placeholder="0" title="Sales tax on this line, as a percent. It stays in the cost." /> : <>
                      <select value={l.purchaseTaxRateId || ''} onChange={e => updLine(i, 'purchaseTaxRateId', e.target.value)} style={{ ...field, width: 78, display: 'inline-block' }}>
                        <option value="">No VAT</option>
                        {taxRates.filter(r => r.active !== false).map(r => <option key={r.id} value={r.id}>{Math.round(Number(r.rate) * 100)}%</option>)}
                      </select>
                      {lineRateDec(l) > 0 && (
                        <label title="Check the box if the line total above already includes VAT" style={{ display: 'inline-flex', gap: 3, alignItems: 'center', fontSize:15, color: 'var(--t3)', marginLeft: 5, cursor: 'pointer' }}>
                          <input type="checkbox" checked={l.priceIncludesTax === true} onChange={e => updLine(i, 'priceIncludesTax', e.target.checked)} /> inc
                        </label>
                      )}
                      </>}
                    </td>
                    <td style={{ padding: '7px 10px', borderBottom: '1px solid var(--bdr)', whiteSpace: 'nowrap' }}>
                      {info.newCost == null ? '—' : currencySymbol() + info.newCost.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}
                      {info.flag && <span style={{ marginLeft: 6, fontSize:15, fontWeight: 700, color: info.flag.startsWith('↑') || info.flag === 'NEW' ? 'var(--red)' : info.flag.startsWith('↓') ? 'var(--grn)' : 'var(--t3)' }}>{info.flag === 'NEW' ? 'new item' : info.flag === 'UNIT?' ? 'unit?' : info.flag}</span>}
                      {info.flag && info.wasCost != null && info.flag !== 'NEW' && info.flag !== 'UNIT?' && <span style={{ marginLeft: 5, fontSize:15, color: 'var(--t4)' }} title="cost before this invoice">was {currencySymbol()}{info.wasCost.toFixed(4).replace(/0+$/, '').replace(/\.$/, '')}</span>}
                    </td>
                    <td style={{ padding: '7px 10px', borderBottom: '1px solid var(--bdr)' }}><button onClick={() => rmLine(i)} style={{ background: 'transparent', border: 0, color: 'var(--t3)', cursor: 'pointer', fontSize: 15 }}>×</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          </div>

          {(() => {
            const net = review.lines.reduce((s, l) => s + netLineOf(l), 0);
            const vat = review.lines.reduce((s, l) => s + netLineOf(l) * lineTaxDec(l), 0);
            const gross = net + vat;
            const read = review.header.total;
            const mismatch = read != null && Math.abs(gross - Number(read)) > 0.01;
            return (
              <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 16, flexWrap: 'wrap' }}>
                <div style={{ fontSize:16, color: 'var(--t1)', marginRight: 'auto' }}>
                  Subtotal ({tw.exTax}): <b>{money(net)}</b> · {tw.Tax}: <b>{money(vat)}</b>{tw.keptInCost ? ' (stays in the cost)' : ''} · Total: <b>{money(gross)}</b>
                  {read != null && <span style={{ fontSize:15, color: mismatch ? 'var(--amber)' : 'var(--t3)', marginLeft: 10 }}>{mismatch ? <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Icon name="warn" size={12} />read total {money(read)}, check {tw.tax}/lines</span> : `✓ matches read total`}</span>}
                </div>
                {areas.length > 0 && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize:15, color: 'var(--t3)', fontWeight: 700 }}>
                    Lands in
                    <select value={landArea} onChange={e => setLandArea(e.target.value)} style={{ ...field, width: 'auto', minWidth: 170, fontWeight: 400 }} title="The stock area this delivery goes into. Move it on with a transfer.">
                      {!areas.some(a => a.isReceiving) && <option value="">Each item's own area</option>}
                      {areas.map(a => <option key={a.id} value={a.id}>{a.name}{a.isReceiving ? ' (receiving)' : ''}</option>)}
                    </select>
                  </label>
                )}
                <button onClick={post} disabled={posting} style={{ padding: '9px 18px', borderRadius: 12, background: 'var(--grn)', color: '#0b0c10', border: 0, fontFamily: 'inherit', fontSize:17, fontWeight: 700, cursor: posting ? 'default' : 'pointer', opacity: posting ? 0.5 : 1 }}>{posting ? 'Posting…' : 'Post to stock'}</button>
              </div>
            );
          })()}
        </div>
      )}

      {/* History — read-only, real row ids, so sorting is safe here. */}
      <div>
        <div style={{ fontSize: 15, fontWeight: 600, color: 'var(--t1)', letterSpacing: '-.3px', margin: '8px 0 8px' }}>Posted invoices</div>
        <SubToolbar count={`${history.length} invoice${history.length === 1 ? '' : 's'}`} />
        <ReportTable
          columns={historyCols}
          rows={historyRows}
          sort={histSort}
          onSort={onHistSort}
          empty="No invoices posted yet."
        />
      </div>
    </div>
  );
}

// purchasing/OrdersCompany.jsx: Purchasing > Orders, every company (multi site stock Drop
// 3, v5.11.96, contract 3.2 and 4.2). The Site column, the orders waiting for approval on top with
// Approve and Send back (and Send anyway for head office from 30 minutes before the order by time),
// status and value; 100 a page (stock_orders_page). A row opens OrderDetailPane at its own site.
//
// 5.12.318 (one set of screens): the Orders list of every company, one site or many. What the older one site
// screen could do is here for everyone: + New order (the order form with the supplier's own items), Change
// order on a draft, Accept delivery, Cancel, the expected date, the supplier's invoice, Receive with no order
// and Shop buy, and Awaiting (every order still to do, in one list). With one site there is no Site column,
// it starts on Awaiting as that screen did, and nobody is called head office.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { useStockScope } from '../../StockScope';
import { useSiteSymbolOf } from '../stock/useSiteCurrency';
import { stockApi } from '../../../lib/stock/stockApi';
import { listSites } from '../../../lib/stock/supplierListRules';
import { dayWords, moneyWords } from '../../../lib/stock/purchasingRules';
import { orderStatusPill, approvalPill, sendBackToast, atWords, linesWords, oneSiteSaid, pageOfStatuses, byOrderedAt, OPEN_ORDER_STATUSES, PILLS } from '../../../lib/stock/purchasingWords';
import { fetchOrderLineCounts } from '../../../lib/stock/purchasing';
import { PageHead, TableWrap, Th, Td, Pill, Btn, Segmented, ShowMore, ErrorLine, EmptyLine, uiSv as ui } from '../stock/stockUi';
import { usePaged, useSiteZones } from './usePaged';
import { sendOrderEmail } from './orderActions';
import OrderDetailPane from './OrderDetailPane';
import PurchaseOrdersSite from './PurchaseOrdersSite';
import ReceivePanel from './ReceivePanel';
import ReceiveNoOrder from './ReceiveNoOrder';
import { activeWord } from '../../../lib/venueWords.js';   // 5.12.314: UK and US words

const STATUSES = [{ value: 'open', label: 'Awaiting', title: 'Every order still to do: drafts, sent, and part received' }, { value: 'all', label: 'All' }, { value: 'DRAFT', label: 'Draft' }, { value: 'SENT', label: 'Sent' }, { value: 'PARTIAL', label: 'Part received' }, { value: 'RECEIVED', label: 'Received' }, { value: 'CANCELLED', get label() { return activeWord('Cancelled'); } }];

export default function OrdersCompany({ orgCtx = null }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  // 5.12.57: each order in its own site's currency, not the signed in venue's.
  const symbolOf = useSiteSymbolOf();
  void orgCtx; // the contract's prop; the list needs only the scope
  const one = !sc.multi; // one site: no Site column, words for one site
  const [status, setStatus] = useState(one ? 'open' : 'all');
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(null);
  const [busy, setBusy] = useState(null);
  const [form, setForm] = useState(null);           // the order form: { siteId, id, approval, raisedBy } (no id: a new order)
  const [receiving, setReceiving] = useState(null); // the one receive panel's order
  const sites = useMemo(() => listSites({ isAll: sc.isAll, scopeSites: sc.scopeSites }), [sc.isAll, sc.scopeSites]);
  const [term, setTerm] = useState('');
  useEffect(() => { const t = setTimeout(() => setTerm(search.trim()), 300); return () => clearTimeout(t); }, [search]);
  const key = `${sc.orgId}|${sites ? sites.join(',') : 'all'}|${status}|${term}`;
  const fetchPage = useCallback((after) => {
    const read = (st, from) => stockApi.ordersPage({ orgId: sc.orgId, sites, status: st, filters: term ? { search: term } : null, after: from });
    return status === 'open' ? pageOfStatuses(read, OPEN_ORDER_STATUSES, after, byOrderedAt) : read(status === 'all' ? null : status, after);
  }, [sc.orgId, sites, status, term]);
  const p = usePaged(fetchPage, key);
  const zones = useSiteZones(useMemo(() => [...new Set(p.rows.map((r) => r.location_id))], [p.rows]));
  // how many lines each order has (its own small read: the list never waits for it)
  const [lineCounts, setLineCounts] = useState({});
  const idsKey = p.rows.map((r) => r.id).join(',');
  useEffect(() => {
    if (!idsKey) return undefined;
    let on = true;
    fetchOrderLineCounts(idsKey.split(',')).then((c) => { if (on) setLineCounts(c); }).catch(() => {});
    return () => { on = false; };
  }, [idsKey]);
  // Send anyway is head office passing over a site's manager; the database takes it from level 'all' only.
  // With one site there is nobody to pass over: Approve does the same thing at any time.
  const editor = !one && sc.canEditCompany('purchasing');
  const newOrder = async () => {
    const siteId = sc.oneSite?.id || await sc.askWhichSite('A new order');
    if (siteId) setForm({ siteId });
  };
  const changeOrder = (r) => { setOpen(null); setForm({ siteId: r.location_id, id: r.id, approval: r.approval?.status || null, raisedBy: r.approval?.raised_by_name || null }); };
  const acceptDelivery = (r) => { setOpen(null); setReceiving({ po_id: r.id, location_id: r.location_id, reference: r.reference || '', supplier_name: r.supplier_name, site_name: one ? null : r.site_name || sc.siteName(r.location_id) }); };
  const waiting = p.rows.filter((r) => r.approval?.status === 'waiting');
  const others = p.rows.filter((r) => r.approval?.status !== 'waiting');

  const decide = async (row, decision) => {
    setBusy(row.id);
    const r = await stockApi.decideOrder(row.id, decision);
    if (r.error) { setBusy(null); showToast?.(one ? oneSiteSaid(r.error.message) : r.error.message, 'error'); return; }
    if (r.data?.send) {
      const s = await sendOrderEmail(row.id, row.location_id);
      showToast?.(s.error ? `Approved. The email did not send: ${s.error.message}. It is tried again in 2 minutes, or open the order and press Send to supplier.` : 'Approved and sent to the supplier.', s.error ? 'error' : 'success');
    } else if (decision === 'send_back') showToast?.(sendBackToast(row.approval?.raised_by_name), 'success');
    setBusy(null);
    p.reload();
  };

  const row = (r) => {
    const st = orderStatusPill(r.status);
    const ap = r.approval?.status ? approvalPill(r.approval.status) : null;
    const wait = r.approval?.status === 'waiting';
    return (
      <tr key={r.id} onClick={() => setOpen(r)} style={{ cursor: 'pointer' }}>
        {!one && <Td strong>{r.site_name || sc.siteName(r.location_id)}</Td>}
        <Td strong={one}>{r.supplier_name}{r.internal && <> <Pill tone={PILLS.ourKitchen.tone}>{PILLS.ourKitchen.text}</Pill></>}</Td>
        <Td grey>{r.reference || ''}{lineCounts[r.id] != null ? <div style={{ ...ui.sub, fontSize: 15 }}>{linesWords(lineCounts[r.id])}</div> : null}</Td>
        <Td><Pill tone={st.tone}>{st.text}</Pill>{ap && <> <Pill tone={ap.tone}>{ap.text}</Pill></>}</Td>
        <Td grey>{wait && r.approval.order_by_at ? `Order by ${atWords(r.approval.order_by_at, zones[r.location_id])}` : r.expected_date ? dayWords(String(r.expected_date).slice(0, 10)) : ''}</Td>
        <Td num>{moneyWords((Number(r.subtotal) || 0) + (Number(r.delivery_fee) || 0), symbolOf(r.location_id, r.currency))}</Td>
        <Td right>
          {wait && (
            <span style={{ display: 'inline-flex', gap: 6 }} onClick={(e) => e.stopPropagation()}>
              {r.approval.can_decide && <Btn small kind="primary" disabled={busy === r.id} onClick={() => decide(r, 'approve')}>Approve</Btn>}
              {r.approval.can_decide && <Btn small disabled={busy === r.id} onClick={() => decide(r, 'send_back')}>Send back</Btn>}
              {editor && Number(r.approval.step) >= 2 && <Btn small disabled={busy === r.id} onClick={() => decide(r, 'send_anyway')}>Send anyway</Btn>}
            </span>
          )}
        </Td>
      </tr>
    );
  };
  const head = <thead><tr>{!one && <Th>Site</Th>}<Th>Supplier</Th><Th>Reference</Th><Th>Status</Th><Th>Delivery</Th><Th right>Value</Th><Th> </Th></tr></thead>;
  if (form) {
    const siteName = sc.siteName(form.siteId);
    return (
      <div style={ui.page}>
        <PageHead title={form.id ? 'Change order' : 'New order'} sub={one || !siteName ? "Type how many packs you want beside each of the supplier's items." : `For ${siteName}. Type how many packs you want beside each of the supplier's items.`} />
        <PurchaseOrdersSite key={form.id || 'new'} siteId={form.siteId} start={form} onBack={(changed) => { setForm(null); if (changed) p.reload(); }} />
      </div>
    );
  }
  return (
    <div style={ui.page}>
      <PageHead title="Orders" sub={one ? 'Orders to your suppliers: waiting to be sent, on their way, and received.' : "Every site's orders. Orders waiting for approval are on top."}>
        <ReceiveNoOrder />
        <Btn kind="primary" onClick={newOrder}>+ New order</Btn>
      </PageHead>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <Segmented value={status} options={STATUSES} onChange={setStatus} small />
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search reference or supplier" style={{ ...ui.input, width: 240 }} aria-label="Search orders" />
      </div>
      <ErrorLine error={p.error} />
      {p.loading ? <EmptyLine>Loading…</EmptyLine> : !p.rows.length && !p.error ? <EmptyLine>{term ? 'No order matches that search.' : status === 'open' ? 'Nothing waiting: every order is in. Press + New order, or use the Order pad.' : 'No orders here yet.'}</EmptyLine> : (
        <>
          {waiting.length > 0 && (
            <>
              <div style={{ fontSize:17, fontWeight: 700, margin: '4px 0 8px' }}>Waiting approval</div>
              <TableWrap minWidth={one ? 720 : 860}>{head}<tbody>{waiting.map(row)}</tbody></TableWrap>
              <div style={{ height: 16 }} />
            </>
          )}
          {others.length > 0 && <TableWrap minWidth={one ? 720 : 860}>{head}<tbody>{others.map(row)}</tbody></TableWrap>}
        </>
      )}
      <ShowMore next={p.next} busy={p.more} onMore={p.showMore} />
      {receiving && <ReceivePanel po={receiving} onDone={() => { setReceiving(null); p.reload(); }} onClose={() => setReceiving(null)} />}
      {open && <OrderDetailPane order={open} onChange={changeOrder} onReceive={acceptDelivery} tz={zones[open.location_id]} onChanged={(changed = true) => { setOpen(null); if (changed) p.reload(); }} onClose={() => setOpen(null)} />}
    </div>
  );
}

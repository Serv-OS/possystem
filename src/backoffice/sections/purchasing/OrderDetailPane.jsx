// purchasing/OrderDetailPane.jsx: one order of the company Orders list (multi site stock Drop 3,
// v5.11.96, contract 3.2). Everything acts on the order's own site (order.location_id): the lines,
// the approval with who raised it, Approve, Send back, Send anyway (head office, 30 minutes before the
// order by time), Cancel, Resend to supplier, and for a central kitchen order its transfer.
//
// 5.12.318 (one set of screens): everything the older one site screen did with one order, for every company:
// Change order and Send to supplier or Mark sent on a draft, the expected date on an order already sent,
// Accept delivery (the one receive panel), Cancel up to the moment it is received, the pack and the tax, what
// was received, and the supplier's invoice attached to it.

import { useEffect, useState } from 'react';
import { useStore } from '../../../store';
import { supabase } from '../../../lib/supabase';
import { useStockScope } from '../../StockScope';
import { useSiteMoney } from '../stock/useSiteCurrency';
import { stockTaxWords } from '../../../lib/stock/stockRegion';
import { stockApi } from '../../../lib/stock/stockApi';
import { dayWords, moneyWords } from '../../../lib/stock/purchasingRules';
import { setPOExpectedDate, attachInvoiceToPO, fetchPOInvoices } from '../../../lib/stock/purchasing';
import { reportSave } from '../../../lib/saveHealth';
import { Icon } from '../../../components/ServOSIcons';
import { orderStatusPill, approvalPill, sendBackToast, atWords, oneSiteApprovalWords, oneSiteSaid, ONE_SITE_WORDS, PAD_WORDS, PILLS } from '../../../lib/stock/purchasingWords';
import { Sheet, Btn, Pill, Field, TableWrap, Th, Td, ErrorLine, EmptyLine, useConfirm, uiSv as ui } from '../stock/stockUi';
import { sendOrderEmail, submitAndSend, cancelOrder } from './orderActions';
import { activeText } from '../../../lib/venueWords.js';   // 5.12.314: UK and US words

export default function OrderDetailPane({ order, onChanged, onClose = null, tz = null, onChange = null, onReceive = null }) {
  const sc = useStockScope();
  // 5.12.57: the order's own site currency, not the signed in venue's.
  const { symbol, code } = useSiteMoney(order?.location_id || null);
  const tw = stockTaxWords(code); // 5.12.57: 'before tax' at a US site
  const showToast = useStore((s) => s.showToast);
  const one = !sc.multi; // one site: no site named, nobody called head office
  const [lines, setLines] = useState(null);
  const [head, setHead] = useState(null);         // the order's supplier row, tax and notes
  const [invoices, setInvoices] = useState([]);
  const [due, setDue] = useState(String(order?.expected_date || '').slice(0, 10));
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [dueChanged, setDueChanged] = useState(false); // the list behind shows the date: read it again on close
  const [confirm, dialog] = useConfirm();
  useEffect(() => {
    let on = true;
    if (!supabase || !order?.id) return undefined;
    supabase.from('po_lines').select('id, description, qty_packs, pack_qty, inner_qty, inner_unit, unit_price, qty_received, sort_order')
      .eq('location_id', order.location_id).eq('po_id', order.id).order('sort_order').limit(300)
      .then(({ data, error: e }) => { if (on) { setLines(data || []); setError(e || null); } });
    supabase.from('purchase_orders').select('supplier_id, tax, notes').eq('location_id', order.location_id).eq('id', order.id).maybeSingle()
      .then(({ data }) => { if (on) setHead(data || null); });
    fetchPOInvoices(order.id, order.location_id).then(({ data }) => { if (on) setInvoices(data || []); });
    return () => { on = false; };
  }, [order?.id, order?.location_id]);
  if (!order) return null;
  const ap = order.approval || null;
  const editor = !one && sc.canEditCompany('purchasing'); // Send anyway: see OrdersCompany.jsx
  const said = (e) => (one ? oneSiteSaid(e?.message) : e?.message);
  const siteName = order.site_name || sc.siteName(order.location_id);
  const draft = order.status === 'DRAFT';
  const onItsWay = order.status === 'SENT' || order.status === 'PARTIAL';
  const held = ap?.status === 'waiting' || ap?.status === 'sent_back';
  const released = ['approved', 'sent_anyway', 'sent_unapproved'].includes(ap?.status);
  const decide = async (decision) => {
    setBusy(true);
    const r = await stockApi.decideOrder(order.id, decision);
    if (r.error) { setBusy(false); showToast?.(said(r.error), 'error'); return; }
    if (r.data?.send) {
      const s = await sendOrderEmail(order.id, order.location_id);
      showToast?.(s.error ? `Approved. The email did not send: ${s.error.message}. It is tried again in 2 minutes, or open the order and press Send to supplier.` : 'Approved and sent to the supplier.', s.error ? 'error' : 'success');
    } else if (decision === 'send_back') showToast?.(sendBackToast(ap?.raised_by_name), 'success');
    setBusy(false);
    onChanged?.();
  };
  const cancel = async () => {
    const name = order.reference || 'This order';
    const words = onItsWay
      ? `${name} comes off what is on order. ServOS does not tell ${order.supplier_name || 'the supplier'}: let them know yourself.`
      : one ? `${name} will not be sent.` : `${name} for ${siteName} will not be sent.`;
    if (!(await confirm({ title: 'Cancel this order?', words, yes: 'Cancel order', danger: true }))) return;
    setBusy(true);
    const { error: e } = await cancelOrder({ poId: order.id, locationId: order.location_id, held });
    setBusy(false);
    reportSave('purchase order status', e);
    // A cancel that did not land leaves a live order the supplier will still deliver.
    if (e) { showToast?.(`${activeText('Order NOT [[cancelled]]. It is still open.')} ${said(e)}`, 'error'); return; }
    showToast?.(activeText('Order [[cancelled]].'), 'success');
    onChanged?.();
  };
  // a draft that nobody has to say yes to: the database's rules first, then the email (or no email: Mark sent)
  const sendDraft = async (email) => {
    setBusy(true);
    const r = await submitAndSend({ poId: order.id, locationId: order.location_id, email });
    setBusy(false);
    if (r.state === 'refused') { showToast?.(`Not sent: ${said(r.error)}`, 'error'); return; }
    if (r.state === 'approval') showToast?.(one ? oneSiteApprovalWords({ approvers: r.approvers, orderBy: atWords(r.orderBy, tz) }) : `${PAD_WORDS.sentForApprovalBold}${PAD_WORDS.sentForApproval}`, 'info');
    else if (r.state === 'not_emailed') showToast?.(`On the books as sent, but the email did not go: ${said(r.error)}. Use Resend to supplier once the address is fixed.`, 'error');
    else if (r.state === 'internal') showToast?.('Sent to the central kitchen.', 'success');
    else showToast?.(email ? `Order emailed to ${r.to || 'the supplier'}.` : 'Marked sent.', 'success');
    onChanged?.();
  };
  // one column, never the whole order: a full save would write the lines again and break receiving
  const changeDue = async (value) => {
    const was = due;
    setDue(value);
    const { error: e } = await setPOExpectedDate(order.id, value || null, order.location_id);
    reportSave('purchase order date', e);
    if (e) { setDue(was); showToast?.('Expected date NOT saved', 'error'); return; }
    setDueChanged(true);
    showToast?.(value ? `Expected ${dayWords(value)}.` : 'Expected date cleared.', 'success');
  };
  const attach = async (file) => {
    if (!file) return;
    setBusy(true);
    const { error: e } = await attachInvoiceToPO(order.id, file, { supplierId: head?.supplier_id || null }, order.location_id);
    setBusy(false);
    reportSave('purchase invoice', e);
    if (e) { showToast?.(e.message, 'error'); return; }
    showToast?.('Invoice attached.', 'success');
    fetchPOInvoices(order.id, order.location_id).then(({ data }) => setInvoices(data || []));
  };
  const resend = async () => {
    setBusy(true);
    const s = await sendOrderEmail(order.id, order.location_id);
    setBusy(false);
    showToast?.(s.error ? said(s.error) : order.status === 'DRAFT' ? 'Sent to the supplier.' : 'Sent to the supplier again.', s.error ? 'error' : 'success');
    if (!s.error && order.status === 'DRAFT') onChanged?.();
  };
  const st = orderStatusPill(order.status);
  const apPill = ap ? approvalPill(ap.status) : null;
  const total = (Number(order.subtotal) || 0) + (Number(order.delivery_fee) || 0);
  const tax = Number(head?.tax) || 0;
  // a received order's money is what was accepted, not what was ordered (the order's own total says the same)
  const received = order.status === 'RECEIVED';
  const packsOf = (l) => Number(received ? l.qty_received : l.qty_packs) || 0;
  const canCancel = (draft || onItsWay) && !order.internal && (!held || sc.level === 'all' || !ap.can_decide);
  const close = () => { if (dueChanged) onChanged?.(); else if (onClose) onClose(); else onChanged?.(false); };
  return (
    <Sheet title={`${order.reference || 'Order'} · ${order.supplier_name || ''}`} sub={one ? null : siteName} onClose={close} width={640}
      footer={<>
        {ap?.status === 'waiting' && ap.can_decide && <Btn kind="primary" disabled={busy} onClick={() => decide('approve')}>Approve</Btn>}
        {ap?.status === 'waiting' && ap.can_decide && <Btn disabled={busy} onClick={() => decide('send_back')}>Send back</Btn>}
        {ap?.status === 'waiting' && editor && Number(ap.step) >= 2 && <Btn disabled={busy} onClick={() => decide('send_anyway')}>Send anyway</Btn>}
        {onItsWay && !order.internal && onReceive && <Btn kind="primary" disabled={busy} onClick={() => onReceive(order)}>Accept delivery</Btn>}
        {onItsWay && !order.internal && <Btn disabled={busy} onClick={resend}>Resend to supplier</Btn>}
        {draft && !order.internal && released && <Btn kind="primary" disabled={busy} onClick={resend}>Send to supplier</Btn>}
        {draft && !order.internal && !ap && <Btn kind="primary" disabled={busy || !lines?.length} onClick={() => sendDraft(true)}>Send to supplier</Btn>}
        {draft && !order.internal && !ap && <Btn disabled={busy || !lines?.length} title="Sent another way, by phone for example: no email goes" onClick={() => sendDraft(false)}>Mark sent</Btn>}
        {draft && !order.internal && !released && onChange && <Btn disabled={busy} onClick={() => onChange(order)}>Change order</Btn>}
        {order.transfer_id && <Btn onClick={() => sc.go('stock-transfers', { open: { transferId: order.transfer_id } })}>Open the transfer</Btn>}
        <span style={{ marginLeft: 'auto' }} />
        {canCancel && <Btn kind="danger" disabled={busy} onClick={cancel}>Cancel order</Btn>}
      </>}>
      {dialog}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
        <Pill tone={st.tone}>{st.text}</Pill>
        {apPill && <Pill tone={apPill.tone}>{apPill.text}</Pill>}
        {order.internal && <Pill tone={PILLS.ourKitchen.tone}>{PILLS.ourKitchen.text}</Pill>}
        {!onItsWay && due && <span style={ui.sub}>Expected {dayWords(due)}</span>}
      </div>
      {onItsWay && !order.internal && (
        <Field label="Expected date" hint="Saved as soon as you pick a day.">
          <input type="date" value={due} disabled={busy} onChange={(e) => changeDue(e.target.value)} style={{ ...ui.input, width: 200 }} aria-label="Expected date" />
        </Field>
      )}
      {head?.notes && <div style={{ ...ui.sub, marginBottom: 12, whiteSpace: 'pre-line' }}>{head.notes}</div>}
      {ap && (
        <div style={{ ...ui.sub, marginBottom: 12 }}>
          Raised by {ap.raised_by_name || 'a manager'}{ap.order_by_at ? `; order by ${atWords(ap.order_by_at, tz, { withDate: true })}` : ''}.
          {Number(ap.step) >= 1 ? (one ? ONE_SITE_WORDS.reminded : ' Passed up to head office.') : ''}
          {one && ap.status === 'waiting' && !ap.can_decide ? <div style={{ marginTop: 6 }}>{ONE_SITE_WORDS.ownOrder}</div> : null}
        </div>
      )}
      <ErrorLine error={error} />
      {lines === null ? <EmptyLine>Loading…</EmptyLine> : !lines.length ? <EmptyLine>No lines.</EmptyLine> : (
        <TableWrap>
          <thead><tr><Th>Item</Th><Th right>Packs</Th><Th right>Received</Th><Th right>Price</Th><Th right>Line</Th></tr></thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <Td>{l.description}<div style={{ ...ui.sub, fontSize: 15 }}>{Number(l.pack_qty) || 1} x {Number(l.inner_qty) || 1} {l.inner_unit || ''}</div></Td>
                <Td num>{Number(l.qty_packs)}</Td>
                <Td num grey>{Number(l.qty_received) || ''}</Td>
                <Td num>{moneyWords(l.unit_price, symbol)}</Td>
                <Td num>{moneyWords(packsOf(l) * (Number(l.unit_price) || 0), symbol)}</Td>
              </tr>
            ))}
          </tbody>
        </TableWrap>
      )}
      <div style={{ marginTop: 10, fontSize:16, textAlign: 'right' }}>
        Goods {moneyWords(order.subtotal, symbol)}{Number(order.delivery_fee) > 0 ? ` + delivery ${moneyWords(order.delivery_fee, symbol)}` : ''} = <b>{moneyWords(total, symbol)}</b> {tw.exTax}
        {tax > 0.005 && <div style={{ ...ui.sub, fontSize: 15 }}>{tw.Tax} {moneyWords(tax, symbol)} · pay <b>{moneyWords(total + tax, symbol)}</b></div>}
      </div>
      {received && <div style={{ ...ui.sub, color: 'var(--grn)', marginTop: 12 }}>Received into stock, costs updated. Short packs are on their own order.</div>}
      {(received || invoices.length > 0) && !order.internal && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
          {invoices.length > 0 && <span style={{ ...ui.sub, display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="paperclip" size={15} />{invoices.length} invoice{invoices.length === 1 ? '' : 's'} attached</span>}
          {received && (
            <label style={{ minHeight: 44, display: 'inline-flex', alignItems: 'center', gap: 6, padding: '0 14px', borderRadius: 12, border: '1px solid var(--bdr2)', color: 'var(--t2)', fontSize: 16, fontWeight: 700, cursor: busy ? 'default' : 'pointer' }}>
              <Icon name="paperclip" size={15} />{invoices.length ? 'Add another' : "Attach the supplier's invoice"}
              <input type="file" accept="image/*,application/pdf" disabled={busy} style={{ display: 'none' }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; attach(f); }} />
            </label>
          )}
          {received && <span style={{ ...ui.sub, fontSize: 15 }}>Paperwork only, the stock is already in.</span>}
        </div>
      )}
    </Sheet>
  );
}

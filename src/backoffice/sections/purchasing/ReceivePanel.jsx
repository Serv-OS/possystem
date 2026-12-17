// purchasing/ReceivePanel.jsx: receive one supplier delivery (multi site stock Drop 3, v5.11.96, contract
// 3.2 and 4.2). Lines with ordered, received (typed) and price; the temperature (over 8 C is turned away,
// as the phone does); a photo of the note (kept on the order, paperwork only); "Save for later" keeps what
// was typed without booking anything (savePartReceive); "Finish" books it (receivePurchaseOrder: stock,
// cost and a balance order for short lines). "Add a line" for a missed or substitute product (with the
// allergen notice); "Not coming" on a short line raises a credit request. Everything acts on the order's
// own site.
//
// 14 Dec 2026 (owner's rule: no feature only for many sites): the ONE way to receive. Purchasing >
// Deliveries (Receive) and Purchasing > Orders (Accept delivery) both open this panel, with the same props
// and the same rules, for a one site company and a many sites company alike (lib/stock/receiveRules.js
// lists them; oneWayToReceive.test.js fails if a screen receives any other way). From the old Orders panel
// it took: the Lands in choice (the receiving area picked first), the short and changed price marks, the
// photo kept as soon as it is picked, and the save health report. A kitchen order is found here too, so
// the screen that opens the panel need not know.
//
// Review fixes (14 Dec 2026), for one site and many sites alike:
//   - the temperature is in the site's own unit: F at a US site (turned away above 45 F), C everywhere
//     else (over 8 C), from the site's currency (receiveRules.receiveTempRule);
//   - the packs, price and temperature boxes are NumberField (a comma is read as a point, other characters
//     are dropped), and Finish says which line is not a number rather than book 0 packs or no price;
//   - Not coming is asked once a line: the packs already asked on this order are read when the panel
//     opens, the line then says "Credit asked" in place of the button, and Finish leaves those packs off
//     the balance order (receivePurchaseOrder, notComingPacks).
//
// Round 3 (14 Dec 2026): the temperature rule is lib/stock/deliveryTempRule.js, the one file the Manager
// app phone and its server use too. A Finish whose stock is booked but whose order lines or order did not
// save says so in the panel (receivePurchaseOrder, stockBooked) and the panel stays open with the same
// figures, so Finish again finishes it with no stock booked twice. A balance order that did not save is
// a warning toast that says the short lines are not on order (receivedWords, receivedTone).
//
// Review fixes (15 Dec 2026): after a Finish that booked the stock but did not finish the order, every box,
// Not coming, Add a line and Save for later are locked and Finish again sends exactly the receipts of that
// try (retry), so the order can never disagree with the stock. A panel opened afresh on such an order reads
// what each line already has in stock (bookedOnOrder) and starts those lines with it, locked, where they
// used to start at 0 and be written as 0 received with their packs on a balance order.
//
// Review fixes (15 Dec 2026, round 2): on such an order a line that is not booked was counted as none by
// that Finish (one stock call books every line counted above 0), so it starts at 0, locked (HELD_LINE_WORDS),
// where it started at everything still to come and Finish booked it in full; Add a line is off too. A line
// booked by its stock movement starts at the price it was booked at. An order received already or
// cancelled (a stale Deliveries or Orders row) says so in place of its lines, and Finish is off.
//
// Review fixes (16 Dec 2026, round 3): on an order part booked already no temperature is asked again (the
// goods are in stock and cannot be turned away; a warm reading used to grey out Finish and say "turn it
// away"). A stale row of an order received already says its stock is in (orderClosedPanelWords), never
// "Nothing was booked", which read as if the earlier receive had booked nothing.

import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { supabase } from '../../../lib/supabase';
import { reportSave } from '../../../lib/saveHealth';
import { stockApi } from '../../../lib/stock/stockApi';
import { fetchInventoryItems } from '../../../lib/stock/data';
import { pickSupplierProduct } from '../../../lib/stock/costing';
import { receivePurchaseOrder, savePartReceive, attachInvoiceToPO, supplierIsInternal, bookedOnOrder, KITCHEN_RECEIVE_WORDS } from '../../../lib/stock/purchasing';
import { areasReady, fetchAreas } from '../../../lib/stock/areas';
import { moneyWords } from '../../../lib/stock/purchasingRules';
import { SUBSTITUTE_NOTICE } from '../../../lib/stock/purchasingWords';
import {
  receiveSeed, landingChoice, areaIdOf, receiveBlock, lineMarks, receiptsOf, receivedWords, receivedTone, receiveTempRule, receiveTempCheck, tooWarmHint,
  askedByLine, notComingLeft, notComingOf, RECEIVE_INTRO, LANDS_IN_HINT, BOOKED_LINE_WORDS, HELD_LINE_WORDS, BOOKED_ORDER_WORDS, RETRY_LOCKED_WORDS,
  canReceiveStatus, orderClosedPanelWords, BOOKED_NO_TEMP_WORDS,
} from '../../../lib/stock/receiveRules';
import NumberField from '../../../components/NumberField';
import { Sheet, Btn, Field, TableWrap, Th, Td, Notice, ErrorLine, EmptyLine, uiSv as ui } from '../stock/stockUi';
import { useSiteMoney } from '../stock/useSiteCurrency';
import { stockTaxWords } from '../../../lib/stock/stockRegion';

const LINE_COLS = 'id, inventory_item_id, supplier_product_id, description, qty_packs, pack_qty, inner_qty, inner_unit, unit_price, qty_received, sort_order';
const WARN = 'var(--amber, #F5A623)';
const packsWords = (n) => `${n} pack${Number(n) === 1 ? '' : 's'}`;

// po: { po_id, location_id, reference, supplier_name, site_name, internal }. internal may be left out: the
// panel then asks whether the supplier is the central kitchen itself. site_name is left out by a company with
// one site (5.12.318): the panel then names the supplier alone.
export default function ReceivePanel({ po, onDone, onClose }) {
  const showToast = useStore((s) => s.showToast);
  const loc = po?.location_id;
  // 5.12.57: the order's own site currency, not the signed in venue's.
  const { symbol, code } = useSiteMoney(loc || null);
  const tw = stockTaxWords(code); // 5.12.57: 'before tax' at a US site
  const tempRule = receiveTempRule(code); // F at a US site, C everywhere else
  const [lines, setLines] = useState(null);
  const [supplierId, setSupplierId] = useState(null);
  const [internal, setInternal] = useState(po?.internal === true); // a central kitchen order: Transfers only
  const [got, setGot] = useState({});          // line id -> { qty, price }
  const [temp, setTemp] = useState('');
  const [dry, setDry] = useState(false);
  const [photos, setPhotos] = useState(0);     // photos of the note kept on the order from this panel
  const [items, setItems] = useState(null);    // for Add a line
  const [adding, setAdding] = useState('');
  const [subs, setSubs] = useState(new Set()); // line ids added here as substitutes
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [areas, setAreas] = useState([]);      // the site's stock areas (none before the areas migration)
  const [asked, setAsked] = useState({});      // line id -> packs already asked as not coming (a credit request)
  const raising = useRef(new Set());           // lines whose Not coming is being saved (a second tap does nothing)
  const [landArea, setLandArea] = useState(''); // where it lands; '' = each item's own area
  const [retry, setRetry] = useState(null);     // the receipts of a Finish that booked the stock but did not finish: Finish again sends these
  const [status, setStatus] = useState(null);   // the order's status as read now: received or cancelled cannot be received again

  // Lands in: the site's areas, the receiving area picked first, for every company. Before the areas
  // migration, or when the read fails, there is no choice and the database decides, as before.
  useEffect(() => {
    if (!loc) return undefined;
    let on = true;
    (async () => {
      const ready = await areasReady(loc).catch(() => false);
      const r = ready ? await fetchAreas(loc).catch(() => ({ data: [] })) : { data: [] };
      if (!on) return;
      const list = r?.data || [];
      setAreas(list);
      setLandArea(landingChoice(list).initial);
    })();
    return () => { on = false; };
  }, [loc]);

  useEffect(() => {
    let on = true;
    if (!supabase || !po?.po_id) return undefined;
    (async () => {
      const head = await supabase.from('purchase_orders').select('supplier_id, status').eq('location_id', loc).eq('id', po.po_id).maybeSingle();
      let r = await supabase.from('po_lines').select(`${LINE_COLS}, qty_draft`).eq('location_id', loc).eq('po_id', po.po_id).order('sort_order').limit(300);
      if (r.error && /qty_draft/.test(r.error.message || '')) r = await supabase.from('po_lines').select(LINE_COLS).eq('location_id', loc).eq('po_id', po.po_id).order('sort_order').limit(300);
      if (!on) return;
      const sid = head.data?.supplier_id || null;
      setSupplierId(sid);
      setStatus(head.data?.status || null);
      // a line booked by an earlier Finish starts with the packs and price booked then, locked, and every
      // other line of that order at 0, locked (a failed read: the lines' own qty_received still marks the
      // ones that saved)
      const booked = r.error ? { packs: {}, prices: {} } : await bookedOnOrder(po.po_id, loc, r.data || []);
      if (!on) return;
      setLines(r.data || []); setError(r.error || null);
      setGot(receiveSeed(r.data, booked.packs, booked.prices));
      // a screen that did not say whether this is a central kitchen order: ask once
      if (po.internal == null && sid) supplierIsInternal(sid).then((k) => { if (on && k) setInternal(true); }).catch(() => {});
      // the packs already asked as not coming on this order (the panel opened again, after Save for later):
      // their button is gone and Finish leaves them off the balance order. A failed read marks nothing.
      const cr = await supabase.from('stock_credit_requests').select('reason, stock_credit_request_lines(inventory_item_id, description, qty)')
        .eq('location_id', loc).eq('po_id', po.po_id).eq('reason', 'not_coming').limit(100);
      if (on && !cr.error) setAsked(askedByLine(r.data, cr.data));
    })();
    return () => { on = false; };
  }, [po?.po_id, po?.internal, loc]);

  const t = receiveTempCheck(temp, dry, code);
  const land = useMemo(() => landingChoice(areas), [areas]);
  const marks = (l) => lineMarks(l, got[l.id]);
  const total = useMemo(() => (lines || []).reduce((s, l) => s + (Number(got[l.id]?.qty) || 0) * (Number(got[l.id]?.price) || 0), 0), [lines, got]);
  const set = (id, k, v) => setGot((g) => ({ ...g, [id]: { ...g[id], [k]: v } }));
  // a box that cannot change: every box once a Finish booked the stock (retry), and a line booked before
  const fixed = (id) => !!retry || !!got[id]?.booked;
  const anyBooked = (lines || []).some((l) => got[l.id]?.booked);
  const closed = status != null && !canReceiveStatus(status);   // received already or cancelled: nothing to receive
  // 16 Dec 2026 (review, round 3): part of the delivery is in stock already (a booked line, or a Finish that
  // booked the stock but did not finish the order): no temperature is asked again. The goods cannot be
  // turned away now, so a warm reading could only grey out Finish (BOOKED_NO_TEMP_WORDS).
  const noTemp = anyBooked || !!retry;
  const warmStop = t.tooWarm && !noTemp;

  const saveLater = async () => {
    setBusy(true);
    const r = await savePartReceive(po.po_id, Object.fromEntries(Object.entries(got).map(([id, x]) => [id, x.qty === '' ? null : Number(x.qty)])), loc);
    setBusy(false);
    if (r.error) { showToast?.(r.error.message, 'error'); return; }
    showToast?.('Saved for later. Nothing is in stock until you press Finish.', 'success');
    onDone?.();
  };
  const finish = async () => {
    const block = receiveBlock({ internal, temp, dry, currency: code, lines, got, booked: noTemp });
    if (block?.code === 'kitchen') { showToast?.(KITCHEN_RECEIVE_WORDS, 'error'); return; }
    if (block) { setError(new Error(block.words)); return; }
    setBusy(true); setError(null);
    // Finish again after the stock was booked: exactly the receipts of that try, never the boxes as changed since
    const receipts = retry || receiptsOf(lines, got, asked);
    const { error: e, data } = await receivePurchaseOrder(po.po_id, loc, receipts, { areaId: areaIdOf(landArea) });
    reportSave('goods receipt', e);
    setBusy(false);
    // the stock booked but the order not updated (e.stockBooked): the panel stays open with the same
    // figures, locked, and Finish again sends them
    if (e) { if (e.stockBooked) setRetry(receipts); setError(e); return; }
    showToast?.(receivedWords(data), receivedTone(data), receivedTone(data) === 'warning' ? 12000 : undefined);
    onDone?.();
  };
  // The photo of the note is kept on the order as soon as it is picked (paperwork only, never stock), so
  // Save for later, Finish or a delivery turned away all keep it.
  const keepPhoto = async (file) => {
    if (!file) return;
    setBusy(true);
    const { error: e } = await attachInvoiceToPO(po.po_id, file, { supplierId }, loc);
    setBusy(false);
    reportSave('purchase invoice', e);
    if (e) { showToast?.(`The photo was not kept: ${e.message || e}. Try again.`, 'error'); return; }
    setPhotos((n) => n + 1);
    showToast?.('Photo of the note kept on the order.', 'success');
  };
  // Once a line: the packs short that were not asked yet. A second tap while it saves does nothing.
  const notComing = async (l) => {
    const qty = notComingLeft(l, got[l.id], asked[l.id]);
    if (!(qty > 0) || raising.current.has(l.id)) return;
    raising.current.add(l.id);
    setBusy(true);
    const price = Number(got[l.id]?.price ?? l.unit_price) || 0;
    const r = await stockApi.saveCreditRequest({ location_id: loc, supplier_id: supplierId, po_id: po.po_id, reason: 'not_coming', note: null,
      lines: [{ inventory_item_id: l.inventory_item_id, description: l.description, qty, unit_price_charged: price, unit_price_agreed: null, amount: Math.round(qty * price * 100) / 100 }] });
    raising.current.delete(l.id);
    setBusy(false);
    if (r.error) { showToast?.(r.error.message, 'error'); return; }
    setAsked((a) => ({ ...a, [l.id]: (Number(a[l.id]) || 0) + qty }));
    showToast?.(`Credit request raised for ${packsWords(qty)} of ${l.description}. They are not put on a balance order.`, 'success');
  };
  const openAdd = async () => { if (!items) { const r = await fetchInventoryItems(loc); setItems((r.data || []).filter((i) => !i.archivedAt && i.kind !== 'MADE')); } setAdding(' '); };
  const addLine = async (itemId) => {
    const it = (items || []).find((i) => i.id === itemId);
    if (!it) return;
    const sp = (it.supplierProducts || []).find((p) => p.supplierId === supplierId) || pickSupplierProduct(it);
    const row = { location_id: loc, po_id: po.po_id, inventory_item_id: it.id, supplier_product_id: sp?.id || null, description: it.name, qty_packs: 0,
      pack_qty: Number(sp?.packQty) || 1, inner_qty: Number(sp?.innerQty) || 1, inner_unit: sp?.innerUnit || it.baseUnit, unit_price: sp ? Number(sp.netPackPrice ?? sp.packPrice ?? 0) : 0, qty_received: 0, sort_order: (lines || []).length };
    const { data, error: e } = await supabase.from('po_lines').insert(row).select(LINE_COLS).single();
    if (e) { showToast?.(e.message, 'error'); return; }
    setLines((ls) => [...(ls || []), data]);
    setGot((g) => ({ ...g, [data.id]: { qty: '1', price: String(data.unit_price ?? '') } }));
    setSubs((s) => new Set([...s, data.id]));
    setAdding('');
  };

  return (
    <Sheet title={`Receive ${po.reference || 'order'}`} sub={po.site_name ? `${po.supplier_name || ''} at ${po.site_name}` : po.supplier_name || ''} onClose={onClose} width={780}
      footer={<>
        <span style={{ fontSize:16 }}>Received value <b>{moneyWords(total, symbol)}</b> {tw.exTax}</span>
        <span style={{ marginLeft: 'auto' }} />
        <Btn disabled={busy || !!retry || anyBooked || closed} onClick={saveLater}>Save for later</Btn>
        <Btn kind="primary" disabled={busy || !lines?.length || warmStop || closed} onClick={finish}>{busy ? 'Saving…' : 'Finish'}</Btn>
      </>}>
      {internal && <div style={{ marginBottom: 12 }}><Notice tone="warn">{KITCHEN_RECEIVE_WORDS}</Notice></div>}
      <div style={{ ...ui.sub, marginBottom: 12 }}>{RECEIVE_INTRO}</div>
      <ErrorLine error={error} />
      {retry && <div style={{ marginBottom: 12 }}><Notice tone="warn">{RETRY_LOCKED_WORDS}</Notice></div>}
      {!retry && anyBooked && !closed && <div style={{ marginBottom: 12 }}><Notice tone="warn">{BOOKED_ORDER_WORDS}</Notice></div>}
      {closed ? <Notice tone="warn">{orderClosedPanelWords(status)}</Notice> : lines === null ? <EmptyLine>Loading…</EmptyLine> : (
        <TableWrap minWidth={680}>
          <thead><tr><Th>Item</Th><Th right>Ordered</Th><Th right>Received (packs)</Th><Th right>Price a pack</Th><Th> </Th></tr></thead>
          <tbody>
            {lines.map((l) => {
              const m = marks(l);
              const left = subs.has(l.id) || retry ? 0 : notComingLeft(l, got[l.id], asked[l.id]);
              const gone = notComingOf(l, got[l.id], asked[l.id]);
              return (
                <tr key={l.id}>
                  <Td>{l.description}{subs.has(l.id) && <div style={{ fontSize:15, color: WARN, marginTop: 3 }}>{SUBSTITUTE_NOTICE}</div>}</Td>
                  <Td num grey>{packsWords(Number(l.qty_packs))}</Td>
                  <Td right>
                    <NumberField width={104} unit="packs" value={got[l.id]?.qty ?? ''} onChange={(v) => set(l.id, 'qty', v)} disabled={fixed(l.id)} tone={m.short > 0 && !subs.has(l.id) ? 'warn' : undefined} ariaLabel={`Received packs, ${l.description}`} title="Packs received" />
                    {m.short > 0 && !subs.has(l.id) && <div style={{ fontSize:15, color: WARN, marginTop: 3 }}>{packsWords(m.short)} short</div>}
                    {got[l.id]?.booked && <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 3 }}>{got[l.id]?.held ? HELD_LINE_WORDS : BOOKED_LINE_WORDS}</div>}
                  </Td>
                  <Td right>
                    <NumberField width={112} unit="a pack" value={got[l.id]?.price ?? ''} onChange={(v) => set(l.id, 'price', v)} disabled={fixed(l.id)} tone={m.priceChanged ? 'warn' : undefined} ariaLabel={`Price a pack ${tw.exTax}, ${l.description}`} title={`The pack price on the delivery note, ${tw.exTax}`} />
                    {m.priceChanged && <div style={{ fontSize:15, color: WARN, marginTop: 3 }}>Was {moneyWords(l.unit_price, symbol)}</div>}
                  </Td>
                  <Td right>
                    {left > 0 && <Btn small disabled={busy} onClick={() => notComing(l)}>Not coming</Btn>}
                    {gone > 0 && <div style={{ fontSize:15, color: 'var(--t3)', marginTop: left > 0 ? 3 : 0 }}>Credit asked for {packsWords(gone)}</div>}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      )}
      <div style={{ marginTop: 10 }}>
        {adding ? (
          <select autoFocus defaultValue="" onChange={(e) => addLine(e.target.value)} style={{ ...ui.input, width: 320 }} aria-label="Add a line">
            <option value="" disabled>Pick the product that came</option>
            {(items || []).map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
          </select>
        ) : <Btn small disabled={!!retry || anyBooked || closed} onClick={openAdd}>Add a line</Btn>}
      </div>
      <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-end', marginTop: 16 }}>
        {land.show && (
          <Field label="Lands in" hint={LANDS_IN_HINT} style={{ marginBottom: 0 }}>
            <select value={landArea} onChange={(e) => setLandArea(e.target.value)} style={{ ...ui.input, width: 220 }} aria-label="Lands in">
              {land.options.map((o) => <option key={o.id || 'own'} value={o.id}>{o.label}</option>)}
            </select>
          </Field>
        )}
        {noTemp ? <div style={{ ...ui.sub, maxWidth: 360 }}>{BOOKED_NO_TEMP_WORDS}</div> : (
          <>
            <Field label={tempRule.label} hint={t.tooWarm ? tooWarmHint(code) : null} style={{ marginBottom: 0 }}>
              <NumberField allowNegative width={100} unit={tempRule.unit} placeholder="" value={temp} onChange={setTemp} disabled={dry} ariaLabel="Temperature" />
            </Field>
            <label style={{ fontSize:16, display: 'inline-flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={dry} onChange={(e) => setDry(e.target.checked)} /> Dry goods (no temperature)</label>
          </>
        )}
        <Field label="Photo of the note" hint={photos ? `${photos} photo${photos === 1 ? '' : 's'} kept on this order.` : 'Kept on the order as soon as you pick it. Paperwork only.'} style={{ marginBottom: 0 }}>
          <input type="file" accept="image/*,application/pdf" disabled={busy} onChange={(e) => { const f = e.target.files?.[0] || null; e.target.value = ''; keepPhoto(f); }} aria-label="Photo of the note" />
        </Field>
      </div>
    </Sheet>
  );
}

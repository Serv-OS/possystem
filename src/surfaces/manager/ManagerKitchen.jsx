// ManagerKitchen — stock to order (below par/reorder, grouped by supplier) + incoming deliveries
// (open POs: tap one to see every line and receive it on the phone) + batch cooks today (scheduled
// prep, tap to Record). Reads the shared snapshot; the pure decisions live in src/lib/manager/kitchen.js
// and src/lib/stock/purchasingRules.js. Recording a cook writes prep_log (training-gated, RLS-fenced).
// Raising and receiving an order go through manager-approve (device fence + PIN + audit): the phone is
// an anonymous paired session and purchase_orders / po_lines are RLS-fenced to Back Office users, so
// the Ops Deliveries screen could never show or receive an order here. NOT the KDS rail.
//
// v5.11.64: Raise order counts in the supplier's PACKS and shows the pack, the net price, the order
// value and the expected delivery day before the PIN (it used to send the par gap in base units,
// 32 eggs, which the server wrote as 32 packs at a price of 0). Incoming orders open into a sheet:
// type what arrived, or photograph the delivery note and the lines are matched by supplier SKU,
// then our SKU, then name; differences are highlighted; a temperature over 8 C turns Receive into
// Reject; PIN to confirm. Stock, costs, the goods in record and the order status update exactly as
// Back Office receiving does.
//
// 14 Dec 2026 (round 3): the temperature follows the venue, with the Back Office receive panel's rule
// from ONE shared file (lib/stock/deliveryTempRule.js, the server checks it again): a US venue types F
// and a delivery above 45 F turns Receive into Reject; every other venue types C, over 8 C, as before.
// The figure goes up as typed with its unit, and in C for the goods in record (and an older server).
// A receive whose stock is booked but whose order could not be updated says so, and Receive again
// finishes the same goods in record (deliveryId), never a second one.
//
// 15 Dec 2026 (review): after such a try the sheet is locked and Receive again sends exactly its receipts
// (sent), so the order can never disagree with the stock. A sheet opened afresh starts a line already
// booked (packs received on the still open order) with the packs booked then, locked (phoneReceiveSeed),
// where it used to start at 0 and be written as 0 received with its packs on a balance order. Such an
// order shows Not finished, never Arrived. Round 2: a line with no packs in on such an order was counted
// as none by that try, so it starts at 0, locked (HELD_LINE_WORDS), never at everything still to come. A
// made to order cook shows no time line (batchSubWords): it is never due.
//
// v5.11.96 (multi site stock Drop 3, contract 3.4): the order sheet shows the order by line and the
// server's answer (sent, sent for approval, gone to the central kitchen); the expected day is the next
// delivery by the order by rule (nextDelivery: after the cut off it is the following delivery). New
// buttons open Transfers, Shop buy, End of day and Forecast, and at a central kitchen Orders in,
// Production plan and Pick and send. A central kitchen order arrives as a transfer, so it is never
// received here as a delivery.
import { useRef, useState } from 'react';
import { belowPar, bySupplier, groupBatches, qtyText, orderPacksFor, orderValue, orderByLine, raiseWords, approvalsLine, phoneReceiveSeed, recvFromReceipts, batchSubWords, HELD_LINE_WORDS, phoneNotFinished, NOT_FINISHED_NO_TEMP_WORDS } from '../../lib/manager/kitchen';
import { nextDelivery, rulesFromDeliveryDays, matchScannedLine } from '../../lib/stock/purchasingRules';
import { localToUtcMs } from '../../lib/venueDate';
import { scanInvoice } from '../../lib/stock/purchasing';
import { photoInputProps, photoButtonLabel } from '../../lib/cameraCapture';
import { recordPrep } from '../../lib/prep';
import { isTrainingMode } from '../../lib/trainingMode';
import { stockDayNow, ensureTodaysPlannedBatches, completePlannedBatch, produceBatch, plannedForItem } from '../../lib/stock/production';
import { recordPrepLine } from '../../lib/stock/prepRecord';
import { planFromServer, makeParts, fromParts, unitsWords, boxValue, boxToQty, boxUnit, madeToday, unreadableWords, followingOf } from '../../lib/stock/prepPlan';
import { TO_ORDER_QUEUE, prepTickNote } from '../../lib/stock/batchHowRules';
import { managerRaisePO, managerReceivePO } from '../../lib/manager/data';
import { deliveryTempRule, deliveryTempCheck, readingToC, readingIn } from '../../lib/stock/deliveryTempRule';
import { money } from '../../lib/currency';
import { taxWords } from '../../lib/taxWords';   // 5.12.57: the snapshot venue's own tax words
import { localeDateString, localeTimeString } from '../../../supabase/functions/_shared/venueDates.js';
import { Header, Stat, SectionTitle, mono } from './ui';
import { Icon } from '../../components/ServOSIcons';
import { useLayout } from './useLayout';
// v5.11.84 (multi site stock Drop 0, plan 4.23): count by area and log waste on the phone.
import ManagerStock from './ManagerStock';
// v5.11.93 (multi site stock Drop 2): recipe cards for staff on the phone.
import ManagerRecipeCard from './ManagerRecipeCard';
import BatchLabelButton from '../../components/BatchLabelButton';   // 5.12.318: a label for what was just made
import StepsButton from '../../components/StepsButton';   // 5.12.317: the steps, from a Prep today line
import { supabase } from '../../lib/supabase';
// v5.11.96 (multi site stock Drop 3): the new phone sheets.
import ManagerTransfers from './ManagerTransfers';
import ManagerShopBuy from './ManagerShopBuy';
import ManagerCloseDown from './ManagerCloseDown';
import ManagerForecastEdit from './ManagerForecastEdit';
import ManagerKitchenCentral from './ManagerKitchenCentral';
import { venueWordsIn } from '../../lib/venueWords.js';

// accepted: the snapshot lists open orders only, so an accepted goods in record on one is a receive whose stock
// is booked but whose order did not finish (15 Dec 2026, review: it said Arrived, as if it were done)
const DEL_PILL = { pending: ['Expected', 'var(--orn)'], overdue: ['Overdue', 'var(--red)'], accepted: ['Not finished', 'var(--orn)'], rejected: ['Rejected', 'var(--red)'] };
const BOOKED_LINE_WORDS = 'Already booked into stock. It cannot change.';
const RECEIVE_LOCKED_WORDS = 'The figures are locked: Receive again sends exactly what was booked.';
const NOT_FINISHED_WORDS = 'This delivery is booked into stock, but the order is not finished. Press Receive to finish it: nothing is booked twice.';
// 5.12.57 (batch 8): dates and times in the snapshot venue's words (a US venue 'Tue, Nov 03' and
// '2:05 PM') and on its clock (snap.tz), never the phone's; no zone yet reads '' for a time.
const snapCur = (snap) => snap?.currency || snap?.money?.currency;
const shortDate = (s, snap) => {
  if (!s) return null;
  const plainDay = /^\d{4}-\d{2}-\d{2}$/.test(s);
  const d = new Date(plainDay ? `${s}T00:00:00` : s);
  if (!Number.isFinite(d.getTime())) return null;
  const opts = { weekday: 'short', day: '2-digit', month: 'short' };
  return localeDateString(d, plainDay || !snap?.tz ? opts : { ...opts, timeZone: snap.tz }, snapCur(snap));
};
const timeOf = (ms, snap) => (ms && snap?.tz ? localeTimeString(new Date(ms), { hour: '2-digit', minute: '2-digit', timeZone: snap.tz }, snapCur(snap)) : '');
const qtyLbl = (b) => [b.plannedQty != null ? b.plannedQty : null, b.unit].filter((x) => x != null && x !== '').join(' ');   // '10 l', never '10l'
const packText = (p) => (p ? `${p.packQty || 1} x ${p.innerQty} ${p.innerUnit || ''}`.trim() : '');
const r2 = (v) => Math.round((Number(v) || 0) * 100) / 100;
// The venue's calendar day: the snapshot says it (v5.11.64); an older snapshot gets the tz reading.
// 5.12.57: with no venue zone either, no day (never London's).
const venueDay = (snap) => snap?.today || (snap?.tz ? new Intl.DateTimeFormat('en-CA', { timeZone: snap.tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date()) : '');
const isPinErr = (msg) => /pin|not allowed|approve/i.test(msg || '');
const fileToBase64 = (f) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1] || ''); r.onerror = () => rej(new Error('Could not read the photo')); r.readAsDataURL(f); });

/** The batch of a Prep today line made last, for its label, and its amount in the item's own unit, tidied. */
const lastMade = (row) => [...(row?.made?.batches || [])].sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))[0] || null;
const labelQty = (qty) => Math.round(Number(qty) * 100) / 100;

export default function ManagerKitchen({ ctx }) {
  const { snap, snapErr: err, loc, operator, refreshSnap } = ctx;
  const L = useLayout();   // style values only (manager/layout.js)
  const [recording, setRecording] = useState(null);
  const [recErr, setRecErr] = useState('');
  const [recQty, setRecQty] = useState({});      // batchId -> what was actually made (v5.11.65; the planned figure used to be logged as made)
  const [prepQty, setPrepQty] = useState({});    // 5.12.308 Prep today: recipeId -> what was made (typed)
  const [prepBusy, setPrepBusy] = useState(null);
  const [prepErr, setPrepErr] = useState('');
  const prepLock = useRef(false);                // a second tap while recording does nothing (set before any await)
  const [recNote, setRecNote] = useState({});    // batchId -> { tone, words }: 'bad' a batch that failed (red, once hidden behind a green tick), 'warn' a made to order cook (amber)
  // Raise PO (per supplier) — secure write path: manager-approve po.raise (device fence + PIN + audit).
  const [poFor, setPoFor] = useState(null);      // supplier group whose order sheet is open
  const [poQty, setPoQty] = useState({});        // itemId -> PACKS (0 = removed from this order)
  const [poPin, setPoPin] = useState('');        // manager PIN, validated server-side, cached for the session
  const [poEntry, setPoEntry] = useState('');
  const [poErr, setPoErr] = useState('');
  const [poBusy, setPoBusy] = useState(false);
  const [poDone, setPoDone] = useState({});      // supplier -> { reference, expectedDate, subtotal } (raised this session)
  // Receive (one open order) — manager-approve po.receive.
  const [delOpen, setDelOpen] = useState(null);  // the order (snapshot deliveries row) whose sheet is open
  const [recv, setRecv] = useState({});          // lineId -> { qtyPacks, unitPrice }
  const [recipesOpen, setRecipesOpen] = useState(false);   // v5.11.93: the Recipe cards sheet
  const [temp, setTemp] = useState('');          // typed in the venue's unit (deliveryTempRule: F at a US venue, else C)
  const [dryGoods, setDryGoods] = useState(false);
  const [scan, setScan] = useState(null);        // { header, matched: { [lineId]: { readQty, readPrice, diffQty, diffPrice } }, unmatched: [] }
  const [scanFile, setScanFile] = useState(null);  // { b64, type }
  const [scanBusy, setScanBusy] = useState(false);
  const [recvErr, setRecvErr] = useState('');
  const [recvBusy, setRecvBusy] = useState(false);
  const [recvDone, setRecvDone] = useState({});  // poId -> message (received this session)
  const [booked, setBooked] = useState({});      // poId -> goods in record id: stock booked, the order not updated yet (Receive again finishes it)
  const [sent, setSent] = useState({});          // poId -> the receipts of that try: Receive again sends exactly these (the sheet is locked)
  const [stockOpen, setStockOpen] = useState(false);
  const [sheet, setSheet] = useState(null);       // v5.11.96: 'transfers' | 'shop' | 'closedown' | 'forecast' | 'orders' | 'plan' | 'pick'

  const today = venueDay(snap);
  const cur = snapCur(snap);
  const tRule = deliveryTempRule(cur);   // { unit: 'F', max: 45 } at a US venue, { unit: 'C', max: 8 } elsewhere
  const exTax = taxWords(snap?.currency || snap?.money?.currency).exTax;   // 'ex VAT' (UK, as before) or 'before tax'
  const unlockPin = (fail) => { if (poEntry.length >= 4) setPoPin(poEntry); else fail?.('Enter your 4 to 6 digit PIN'); };

  // ── Raise order ──────────────────────────────────────────────────────────────
  const openPoSheet = (sup, lines) => {
    setPoFor(sup); setPoErr('');
    // the par gap in whole supplier packs (never fewer than one); an item with no pack starts at 0 and is left out
    setPoQty(Object.fromEntries(lines.map((i) => [i.itemId, orderPacksFor(i)])));
  };
  const stepQty = (id, d) => setPoQty((q) => ({ ...q, [id]: Math.max(0, (Number(q[id]) || 0) + d) }));
  const submitPO = async (sup, lines) => {
    const order = lines.filter((i) => i.pack && (Number(poQty[i.itemId]) || 0) > 0)
      .map((i) => ({ inventory_item_id: i.itemId, description: i.name, qty_packs: Number(poQty[i.itemId]) }));
    if (!order.length) { setPoErr('Nothing left on this order. Set a quantity.'); return; }
    setPoBusy(true); setPoErr('');
    const r = await managerRaisePO(loc, poPin, { supplierId: lines[0]?.supplierId || null, supplierName: sup, lines: order });
    setPoBusy(false);
    if (r?.ok) { setPoDone((d) => ({ ...d, [sup]: { reference: r.reference, expectedDate: r.expected_date || null, subtotal: r.subtotal, words: raiseWords(r, { supplier: sup }), waiting: !!r.needs_approval } })); setPoFor(null); refreshSnap?.(); }
    else if (isPinErr(r?.error)) { setPoPin(''); setPoEntry(''); setPoErr(venueWordsIn(r?.error || 'PIN not recognised', ['recognised'], snap?.money?.currency)); }
    else setPoErr(r?.error || 'Could not raise the order');
  };

  // ── Receive ──────────────────────────────────────────────────────────────────
  const outstandingOf = (l) => Math.max(0, (Number(l.qtyPacks) || 0) - (Number(l.qtyReceived) || 0));
  // a line booked by an earlier try starts with the packs booked then, locked; after a try whose stock was
  // booked in this session, the sheet starts with exactly its receipts
  const openDelivery = (d) => {
    setDelOpen(d); setRecvErr('');
    setRecv(sent[d.id] ? recvFromReceipts(sent[d.id], d.orderLines) : phoneReceiveSeed(d.orderLines));
    setScan(null); setScanFile(null); setTemp(''); setDryGoods(false);
  };
  const lineLocked = (d, l) => !!sent[d.id] || !!recv[l.id]?.booked;
  const setRecvLine = (id, k, v) => setRecv((m) => ({ ...m, [id]: { ...(m[id] || {}), [k]: v } }));
  const stepRecv = (l, d) => setRecv((m) => ({ ...m, [l.id]: { ...(m[l.id] || {}), qtyPacks: Math.max(0, (Number(m[l.id]?.qtyPacks) || 0) + d) } }));
  const asOrdered = (d) => { if (sent[d.id]) return; setRecv(phoneReceiveSeed(d.orderLines)); setScan(null); };

  const onScanFile = async (e, d) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    setScanBusy(true); setRecvErr('');
    try {
      const b64 = await fileToBase64(f);
      const { data, error } = await scanInvoice(b64, f.type, loc);
      if (error) { setRecvErr(`Could not read the note: ${typeof error === 'string' ? error : error.message || 'try a clearer photo'}. You can still type what arrived.`); return; }
      setScanFile({ b64, type: f.type || 'image/jpeg' });
      // match every read line to this order: supplier SKU, then our SKU, then the name
      const cands = (d.orderLines || []).map((l) => ({ key: l.id, name: l.description, supplierSku: l.supplierSku, itemSku: l.itemSku }));
      const matched = {}; const unmatched = [];
      const next = { ...recv };
      for (const rl of (data.lines || [])) {
        const { match } = matchScannedLine(rl, cands.filter((c) => !matched[c.key]));
        if (!match) { unmatched.push(rl); continue; }
        if (next[match.key]?.booked) { matched[match.key] = { readQty: Number(rl.qty) || 0, readPrice: null, diffQty: 0, diffPrice: 0 }; continue; }   // booked already: it keeps its figure
        const line = d.orderLines.find((l) => l.id === match.key);
        const readQty = Number(rl.qty) || 0;
        const readPrice = rl.unit_price != null && Number.isFinite(Number(rl.unit_price)) ? Number(rl.unit_price) : null;
        matched[match.key] = { readQty, readPrice, diffQty: r2(readQty - outstandingOf(line)), diffPrice: readPrice != null ? r2(readPrice - (Number(line.unitPrice) || 0)) : 0 };
        next[match.key] = { qtyPacks: readQty, unitPrice: readPrice != null ? readPrice : line.unitPrice };
      }
      setRecv(next);
      setScan({ header: { invoiceNumber: data.invoice_number || null, invoiceDate: data.invoice_date || null, total: data.total ?? null, raw: data }, matched, unmatched });
    } catch (ex) { setRecvErr(ex?.message || 'Could not read the photo'); }
    finally { setScanBusy(false); }
  };

  const tempNum = temp === '' ? null : Number(temp);
  const { known: tempKnown, tooWarm } = deliveryTempCheck(temp, dryGoods, cur);
  const overWords = `over ${tRule.max} ${tRule.unit}`;   // 'over 45 F' at a US venue, the C limit elsewhere

  const submitReceive = async (d) => {
    // 16 Dec 2026 (review, round 3): an order part booked already asks no temperature and cannot be turned
    // away (the server refuses it): Receive finishes it, whatever was typed before
    const nf = phoneNotFinished(d, sent[d.id]);
    const accept = nf || !tooWarm;
    // Receive again after the stock was booked: exactly the receipts of that try, never the sheet as changed since
    const receipts = sent[d.id] || (d.orderLines || []).map((l) => ({ line_id: l.id, qty_packs: Number(recv[l.id]?.qtyPacks) || 0, unit_price: recv[l.id]?.unitPrice === '' || recv[l.id]?.unitPrice == null ? null : Number(recv[l.id].unitPrice) }));
    if (accept && !receipts.some((r) => r.qty_packs > 0)) { setRecvErr(`Nothing marked as arrived. Set a quantity, or set the temperature ${overWords} to reject the delivery.`); return; }
    setRecvBusy(true); setRecvErr('');
    const scanBody = scan ? { invoice_number: scan.header.invoiceNumber, invoice_date: scan.header.invoiceDate, total: scan.header.total, raw: scan.header.raw, image_base64: scanFile?.b64 || null, media_type: scanFile?.type || null } : null;
    const args = {
      poId: d.id, accept, receipts, scan: scanBody, deliveryId: booked[d.id] || null,
      temperature: dryGoods || nf ? null : tempNum, temperatureUnit: tRule.unit, temperatureC: dryGoods || nf ? null : readingToC(tempNum, tRule.unit),
    };
    let r = await managerReceivePO(loc, poPin, args);
    // a large photo can be refused by the function body limit: the receive is the thing that matters,
    // so send it once more without the picture (the note can be attached again in Back Office)
    if (!r?.ok && scanBody?.image_base64 && /413|too large|payload/i.test(r?.error || '')) {
      r = await managerReceivePO(loc, poPin, { ...args, scan: { ...scanBody, image_base64: null } });
    }
    setRecvBusy(false);
    // the stock is booked but the order could not be updated: keep its goods in record for Receive again
    if (r?.stock_booked && r?.delivery_id) { setBooked((m) => ({ ...m, [d.id]: r.delivery_id })); setSent((m) => ({ ...m, [d.id]: receipts })); }
    if (r?.ok) {
      setBooked((m) => { const next = { ...m }; delete next[d.id]; return next; });
      setSent((m) => { const next = { ...m }; delete next[d.id]; return next; });
      const msg = r.rejected
        ? `Delivery from ${d.supplier || 'the supplier'} rejected (${overWords}). Nothing booked into stock; the order stays open.`
        : `Received ${r.received} line${r.received === 1 ? '' : 's'}: stock and costs updated${r.shorted && r.balance_reference ? `, balance order ${r.balance_reference} raised for ${r.shorted} short line${r.shorted === 1 ? '' : 's'}` : ''}${r.invoice_id ? ', note kept on the order' : ''}.${r.balance_error ? ` ${r.balance_error}` : ''}${r.not_coming_count ? ' The packs not coming are on a credit request, not on order.' : ''}${r.kept_words ? ` ${r.kept_words}` : ''}`;
      setRecvDone((m) => ({ ...m, [d.id]: msg })); setDelOpen(null); refreshSnap?.();
    } else if (r?.stock_booked) setRecvErr(r.error || 'The stock is booked but the order is not updated. Press Receive again now.');   // never read as a PIN refusal (a line may be called Spinach)
    else if (isPinErr(r?.error)) { setPoPin(''); setPoEntry(''); setRecvErr(venueWordsIn(r?.error || 'PIN not recognised', ['recognised'], snap?.money?.currency)); }
    else setRecvErr(r?.error || 'Could not receive the order');
  };

  const items = snap?.kitchen?.items || [];
  const incoming = (snap?.kitchen?.deliveries || []).filter((d) => !recvDone[d.id]);
  const short = belowPar(items);
  const groups = bySupplier(items);
  const supplierNames = Object.keys(groups).sort((a, b) => (a === 'Unassigned' ? 1 : b === 'Unassigned' ? -1 : a.localeCompare(b)));

  // Batch cooks: the snapshot passes the raw dueDate + dueTime; dueAtMs is that wall clock time in the
  // VENUE's timezone (snap.tz). v5.11.65: Date.parse read it in the device's zone, so a 10:00 UK cook
  // viewed from California turned overdue at 10:00 Pacific, eight hours late.
  // 5.12.308: Prep today, the same list as Back Office > Produce > Prep. A cook whose made item is on it is
  // left out of Batch cooks below, so nothing is listed (or made) twice; tasks with no item stay there.
  const prepPlan = snap?.kitchen?.prepPlan ? planFromServer(snap.kitchen.prepPlan) : null;
  const prepRows = prepPlan ? prepPlan.rows.filter((r) => r.make[0] > 0.0001 || r.changed[0] || r.made.qty > 0 || r.unreadable.length > 0) : [];
  const onPrep = new Set(prepRows.map((r) => r.outputItemId).filter(Boolean));
  // a cook whose unit cannot be read is not in the Prep today amounts: it stays on Batch cooks, named on its line
  const unreadCooks = new Set(prepRows.flatMap((r) => r.unreadable.map((u) => u.scheduleId)).filter(Boolean));
  const allCooks = snap?.kitchen?.batches || [];
  // every cook the snapshot marks made to order: the daily plan leaves them out on this device too
  const toOrderIds = allCooks.filter((x) => x.madeToOrder === true && x.scheduleId).map((x) => x.scheduleId);
  const recordPrepRow = async (row) => {
    if (prepLock.current) return;
    const typed = prepQty[row.recipeId];
    const qty = typed == null || typed === '' ? madeToday(row).left : boxToQty(typed, row);
    if (!(qty > 0)) { setPrepErr(`${row.name}: enter how much was made.`); return; }
    prepLock.current = true;
    setPrepBusy(row.recipeId); setPrepErr('');
    try {
      const r = await recordPrepLine({ siteId: loc, row, qty, today: prepPlan.businessDay, staffId: operator?.id || null, skipScheduleIds: toOrderIds },
        { stockDayNow, ensureTodaysPlannedBatches, plannedForItem, completePlannedBatch, produceBatch, isTraining: isTrainingMode });
      if (!r.ok) setPrepErr(r.error || 'Could not record');
      if (r.ok || r.reload) {
        setPrepQty((m) => { const next = { ...m }; delete next[row.recipeId]; return next; });
        await refreshSnap?.();   // what is left and who made it come back from the done batches
      }
    } catch (e) {
      setPrepErr(e?.message || 'Could not record');
    } finally {
      prepLock.current = false;
      setPrepBusy(null);
    }
  };
  const batches = allCooks.filter((b) => !(b.outputItemId && onPrep.has(b.outputItemId) && !unreadCooks.has(b.scheduleId))).map((b) => ({ ...b, dueAtMs: b.dueTime ? localToUtcMs(b.dueDate, b.dueTime, snap?.tz) : null }));
  const grp = groupBatches(batches);
  // gap C: a made to order cook is listed on its own and never counted as due, overdue or done
  const batchTotal = grp.counts.done + grp.counts.overdue + grp.counts.due;
  const batchListed = batchTotal + grp.counts.toOrder;

  const doRecord = async (b) => {
    // what was ACTUALLY made (defaults to the plan); a 38 of 40 batch is not a 100% yield
    const made = recQty[b.id] === undefined ? b.plannedQty : recQty[b.id];
    const n = Number(made);
    if (!(n > 0)) { setRecErr(`${b.name}: enter how much was made before recording.`); return; }
    setRecording(b.id); setRecErr('');
    // gap C: the snapshot marks a cook whose made item is Made to order here; the cook is logged, no batch
    const r = await recordPrep({ scheduleId: b.scheduleId, name: b.name, prepDate: b.dueDate, actualQty: n, unit: b.unit, operator, madeToOrder: b.madeToOrder === true, skipScheduleIds: toOrderIds }, loc);
    setRecording(null);
    if (!r?.ok) { setRecErr(r?.error || 'Could not record'); return; }
    // recordPrep logs the cook even when the batch could not move stock; that used to vanish behind the tick.
    // A made to order cook is said in amber (no batch was needed), a real batch failure in red.
    const note = prepTickNote(r, b.name);
    if (note) setRecNote((m) => ({ ...m, [b.id]: note }));
    else setRecNote((m) => { const next = { ...m }; delete next[b.id]; return next; });
    refreshSnap?.();
  };

  const batchRow = (b, state) => {
    const busy = recording === b.id;
    const tone = state === 'overdue' ? 'var(--red)' : state === 'done' ? 'var(--grn)' : 'var(--t3)';   // 'toOrder' is quiet: no batch to make
    const note = recNote[b.id];
    // a made to order cook ('toOrder') has no time line: it is never due (batchSubWords)
    const sub = batchSubWords(b, state, state === 'done' ? timeOf(b.completedAtMs, snap) : '');
    return (
      <div key={b.id} className="sv-glass" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14, flexWrap: 'wrap', border: state === 'overdue' ? '1px solid var(--red-b)' : '1px solid var(--bdr)' }}>
        {state === 'done'
          ? <span style={{ width: 22, height: 22, borderRadius: 6, background: 'var(--grn)', display: 'grid', placeItems: 'center', flexShrink: 0 }}><Icon name="check" size={14} style={{ color: '#06130C' }} /></span>
          : <Icon name="fire" size={16} style={{ color: tone, flexShrink: 0 }} />}
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 700 }}>{b.name}{qtyLbl(b) ? <span style={{ color: 'var(--t3)', fontWeight: 600 }}> · {qtyLbl(b)}</span> : null}</div>
          {sub ? <div style={{ fontSize: 11, color: tone, ...mono }}>{sub}</div> : null}
          {note && <div style={{ fontSize: 11, color: note.tone === 'warn' ? 'var(--amb,#e8a020)' : 'var(--red)', fontWeight: 700, marginTop: 3, lineHeight: 1.4 }}>{note.words}</div>}
          {!note && b.madeToOrder === true && state !== 'done' && <div style={{ fontSize: 11, color: 'var(--amb,#e8a020)', fontWeight: 700, marginTop: 3, lineHeight: 1.4 }}>{TO_ORDER_QUEUE}</div>}
        </div>
        {b.recipeId && <StepsButton client={supabase} locationId={loc} recipeId={b.recipeId} title={b.name} make={{ qty: recQty[b.id] ?? b.plannedQty, unit: b.unit }} />}
        {state === 'done' && b.recipeId && <BatchLabelButton client={supabase} locationId={loc} recipeId={b.recipeId} name={b.name} qty={b.actualQty ?? b.plannedQty} unit={b.unit} madeAt={b.completedAtMs ? new Date(b.completedAtMs).toISOString() : null} />}
        {state !== 'done' && (
          <>
            {numInput(recQty[b.id] ?? (b.plannedQty ?? ''), (v) => setRecQty((m) => ({ ...m, [b.id]: v })), 64)}
            {b.unit ? <span style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>{b.unit}</span> : null}
            <button onClick={() => doRecord(b)} disabled={busy} className="sv-glass"
              style={{ padding: '8px 14px', borderRadius: 999, border: '1px solid var(--grn-b)', cursor: busy ? 'default' : 'pointer', color: 'var(--grn)', fontWeight: 800, fontSize: 12.5, fontFamily: 'inherit', flexShrink: 0 }}>
              {busy ? '…' : 'Record'}
            </button>
          </>
        )}
      </div>
    );
  };

  // The manager PIN box, shared by Raise order and Receive (one PIN a session, verified server side).
  const pinBox = (setErr) => (!poPin && (
    <div style={{ marginTop: 12 }}>
      <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--t2)', marginBottom: 6 }}>Manager PIN to confirm</div>
      <input value={poEntry} type="password" inputMode="numeric" placeholder="PIN"
        onChange={(e) => { setErr(''); setPoEntry(e.target.value.replace(/\D/g, '').slice(0, 6)); }}
        onKeyDown={(e) => { if (e.key === 'Enter') unlockPin(setErr); }}
        style={{ width: 130, padding: '10px 12px', borderRadius: 11, border: '1px solid var(--bdr)', background: 'var(--inset, transparent)', color: 'var(--t1)', fontSize: 16, letterSpacing: '0.3em', fontFamily: 'var(--font-mono)', outline: 'none' }} />
      <button onClick={() => unlockPin(setErr)} className="sv-glass" style={{ marginLeft: 8, padding: '10px 16px', borderRadius: 11, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t1)', fontWeight: 800, fontSize: 13, fontFamily: 'inherit' }}>Unlock</button>
    </div>
  ));
  const stepBtn = (onClick, label, disabled) => (
    <button onClick={onClick} disabled={disabled} className="sv-glass" style={{ width: 32, height: 32, borderRadius: 10, border: '1px solid var(--bdr)', cursor: disabled ? 'default' : 'pointer', color: disabled ? 'var(--t4)' : 'var(--t2)', fontSize: 16, fontWeight: 800, fontFamily: 'inherit', ...L.s.hit }}>{label}</button>
  );
  const numInput = (value, onChange, width = 72, extra = {}, disabled = false) => (
    <input type="number" inputMode="decimal" min="0" step="any" value={value ?? ''} onChange={(e) => onChange(e.target.value)} disabled={disabled}
      style={{ width, padding: '8px 9px', borderRadius: 10, border: '1px solid var(--bdr)', background: 'var(--inset, transparent)', color: 'var(--t1)', fontSize: 14, fontWeight: 700, textAlign: 'right', fontFamily: 'var(--font-mono)', outline: 'none', opacity: disabled ? 0.6 : 1, ...extra }} />
  );

  if (stockOpen) return <ManagerStock ctx={ctx} onClose={() => setStockOpen(false)} />;
  if (sheet === 'transfers') return <ManagerTransfers ctx={ctx} onClose={() => setSheet(null)} />;
  if (sheet === 'shop') return <ManagerShopBuy ctx={ctx} onClose={() => setSheet(null)} />;
  if (sheet === 'closedown') return <ManagerCloseDown ctx={ctx} onClose={() => setSheet(null)} />;
  if (sheet === 'forecast') return <ManagerForecastEdit ctx={ctx} onClose={() => setSheet(null)} />;
  if (sheet === 'orders' || sheet === 'plan' || sheet === 'pick') return <ManagerKitchenCentral ctx={ctx} tab={sheet} onClose={() => setSheet(null)} />;
  if (recipesOpen) return <ManagerRecipeCard ctx={ctx} onClose={() => setRecipesOpen(false)} />;
  // only where there is stock to count: the snapshot's head count, else (an older snapshot) any item with a par
  const hasStock = snap?.kitchen?.trackedItems != null ? snap.kitchen.trackedItems > 0 : items.length > 0;
  // v5.11.93: only where a till product has a live recipe link (the snapshot lists them)
  const recipeCount = (snap?.kitchen?.recipes?.length || 0) + (snap?.kitchen?.madeRecipes?.length || 0);
  // v5.11.96 (Drop 3): the new sheets show once the snapshot carries the Drop 3 blocks (a server before
  // Drop 3 sends none, so an older server shows exactly today's tab)
  const d3 = Array.isArray(snap?.kitchen?.orderBy);
  const orderByOf = (supplierId) => (snap?.kitchen?.orderBy || []).find((x) => x.supplierId === supplierId) || null;
  const generatedMs = snap?.generated_at ? Date.parse(snap.generated_at) : null;
  const atKitchen = !!snap?.kitchen?.ordersIn;
  const waitingWords = approvalsLine(snap?.kitchen?.approvals);
  const transfersIn = (snap?.kitchen?.transfers?.incoming || []).length;
  const closedownCount = Number(snap?.kitchen?.closedown) || 0;
  const sheetBtn = (key, title, sub, testId) => (
    <button key={key} onClick={() => setSheet(key)} className="sv-glass" data-testid={testId}
      style={{ marginTop: 12, width: '100%', padding: '14px 16px', borderRadius: 14, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t1)', fontWeight: 800, fontSize: 14, fontFamily: 'inherit', textAlign: 'left', ...L.s.span }}>
      {title}
      <div style={{ fontSize: 12, color: 'var(--t3)', fontWeight: 500 }}>{sub}</div>
    </button>
  );

  return (
    <div style={L.s.page2}>
      <Header title="Kitchen" sub="Stock · deliveries · prep" />
      {hasStock && <button onClick={() => setStockOpen(true)} className="sv-glass" data-testid="manager-stock-open"
        style={{ marginTop: 12, width: '100%', padding: '14px 16px', borderRadius: 14, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t1)', fontWeight: 800, fontSize: 14, fontFamily: 'inherit', textAlign: 'left', ...L.s.span }}>
        Count stock or log waste
        <div style={{ fontSize: 12, color: 'var(--t3)', fontWeight: 500 }}>By area, with the barcode, saved as you go; approve with a manager PIN</div>
      </button>}
      {recipeCount > 0 && <button onClick={() => setRecipesOpen(true)} className="sv-glass" data-testid="manager-recipes-open"
        style={{ marginTop: 12, width: '100%', padding: '14px 16px', borderRadius: 14, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t1)', fontWeight: 800, fontSize: 14, fontFamily: 'inherit', textAlign: 'left', ...L.s.span }}>
        Recipe cards
        <div style={{ fontSize: 12, color: 'var(--t3)', fontWeight: 500 }}>Search a product and see its build, method and allergens</div>
      </button>}
      {d3 && atKitchen && sheetBtn('orders', 'Orders in', `${snap.kitchen.ordersIn.orders || 0} site order${snap.kitchen.ordersIn.orders === 1 ? '' : 's'} today${snap.kitchen.ordersIn.toPick ? `, ${snap.kitchen.ordersIn.toPick} to pick` : ''}`, 'manager-kitchen-orders-in')}
      {d3 && atKitchen && sheetBtn('plan', 'Production plan', 'What to make today, with Done check marks', 'manager-kitchen-plan')}
      {d3 && atKitchen && sheetBtn('pick', 'Pick and send', 'Amounts sent per site order, then Send', 'manager-kitchen-pick')}
      {d3 && ((snap?.kitchen?.transfers?.sites || []).length > 0 || transfersIn > 0) && sheetBtn('transfers', 'Transfers', transfersIn ? `${transfersIn} waiting to be received` : 'Receive, send or request stock', 'manager-transfers-open')}
      {d3 && sheetBtn('shop', 'Shop buy', 'Bought at a shop: book it into stock with the receipt', 'manager-shop-buy-open')}
      {d3 && closedownCount > 0 && sheetBtn('closedown', 'End of day', `${closedownCount} short life item${closedownCount === 1 ? '' : 's'} to close down`, 'manager-closedown-open')}
      {d3 && sheetBtn('forecast', 'Forecast', 'The sales forecast for the next 7 days', 'manager-forecast-open')}
      {d3 && waitingWords && <div className="sv-glass" style={{ marginTop: 12, padding: '12px 14px', borderRadius: 14, border: '1px solid var(--orn)', color: 'var(--orn)', fontWeight: 700, fontSize: 13, ...L.s.span }}>{waitingWords}</div>}
      {!snap && !err && <div style={{ color: 'var(--t3)', padding: 16, ...mono, ...L.s.span }}>Loading…</div>}
      {err && <div className="sv-glass" style={{ padding: 16, marginTop: 12, color: 'var(--t3)', fontSize: 13, ...L.s.span }}>Couldn’t load stock ({err}).</div>}

      {snap && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 12, ...L.s.kitchenStats }}>
            <Stat label="To order" value={short.length} tone={short.length ? 'var(--red)' : 'var(--grn)'} />
            <Stat label="Incoming" value={incoming.length} tone={incoming.length ? 'var(--orn)' : 'var(--t1)'} />
          </div>

          <div style={L.s.pane}>
          {short.length === 0 && (
            <div className="sv-glass" style={{ padding: 20, marginTop: 12, textAlign: 'center' }}>
              <Icon name="check" size={24} style={{ color: 'var(--grn)' }} />
              <div style={{ fontSize: 14, fontWeight: 700, marginTop: 6 }}>Everything’s at par</div>
              <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 2 }}>No tracked item is below par or its reorder point.</div>
            </div>
          )}

          {supplierNames.map((sup) => {
            const lines = groups[sup];
            const sheetValue = orderValue(lines, poQty);
            // v5.11.96 (Drop 3): the server's next delivery for this supplier, else the order by rule over
            // its delivery days (an older snapshot): after the cut off it is the following delivery
            const ob = orderByOf(lines[0]?.supplierId);
            // 5.12.57: the venue's clock only (no zone, no guess)
            const expected = ob?.deliveryDay || (snap?.tz ? nextDelivery({ rules: rulesFromDeliveryDays(lines[0]?.deliveryDays, null), nowVenue: { ymd: today, hm: new Intl.DateTimeFormat('en-GB', { timeZone: snap.tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date()) } })?.deliveryYmd : null) || null; // batch 8 ok: a machine HH:MM on the venue clock
            const obWords = orderByLine(ob, { generatedMs });
            const lineCount = lines.filter((i) => i.pack && (Number(poQty[i.itemId]) || 0) > 0).length;
            const canRaise = sup !== 'Unassigned' && lines.some((i) => i.pack);
            return (
            <div key={sup}>
              <SectionTitle right={`${lines.length} item${lines.length === 1 ? '' : 's'}`}>{sup}</SectionTitle>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {lines.map((i) => (
                  <div key={i.itemId} className="sv-glass" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14, border: i.belowReorder ? '1px solid var(--red-b)' : '1px solid var(--bdr)' }}>
                    <Icon name="inventory" size={16} style={{ color: i.belowReorder ? 'var(--red)' : 'var(--t3)', flexShrink: 0 }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 700 }}>{i.name}</div>
                      <div style={{ fontSize: 11, color: i.belowReorder ? 'var(--red)' : 'var(--t3)', ...mono }}>
                        {qtyText(i.onHand, i.unit)} on hand · par {i.par != null ? qtyText(i.par, i.unit) : '—'}{i.belowReorder ? ' · below reorder' : ''}
                      </div>
                    </div>
                    {i.shortfall > 0 && <span style={{ fontSize: 12.5, fontWeight: 800, color: 'var(--orn)', ...mono }}>+{qtyText(i.shortfall, i.unit)}</span>}
                  </div>
                ))}

                {/* Raise order — per supplier. Sheet: packs per line (default = the par gap in whole packs),
                    the pack and its price under each name, the order value and expected day, then PIN → send. */}
                {poDone[sup] ? (
                  <div className="sv-glass" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', borderRadius: 14, border: '1px solid var(--grn-b)' }}>
                    <Icon name="check" size={15} style={{ color: 'var(--grn)', flexShrink: 0 }} />
                    <div style={{ fontSize: 12.5, color: 'var(--grn)', fontWeight: 700 }}>
                      {poDone[sup].words || `Order ${poDone[sup].reference} raised.`}
                      <div style={{ fontWeight: 500, marginTop: 2 }}>{[poDone[sup].subtotal != null ? `${money(poDone[sup].subtotal)} ${exTax}` : '', poDone[sup].expectedDate ? `expected ${shortDate(poDone[sup].expectedDate, snap)}` : '', poDone[sup].waiting ? '' : 'under On order · incoming'].filter(Boolean).join(' · ')}</div>
                    </div>
                  </div>
                ) : poFor === sup ? (
                  <div className="sv-glass" style={{ padding: 14, borderRadius: 14, border: '1px solid var(--acc-b, var(--bdr))', ...L.s.orderSheet }}>
                    <div style={{ fontSize: 13, fontWeight: 800, marginBottom: obWords ? 2 : 10 }}>Order from {sup}</div>
                    {obWords && <div style={{ fontSize: 11.5, color: 'var(--t3)', marginBottom: 10, ...mono }}>{obWords}</div>}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {lines.map((i) => {
                        const q = Number(poQty[i.itemId]) || 0;
                        const noPack = !i.pack;
                        return (
                          <div key={i.itemId} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                            <div style={{ flex: 1, minWidth: 0 }}>
                              <div style={{ fontSize: 13, fontWeight: 600, textDecoration: q === 0 && !noPack ? 'line-through' : 'none', color: q === 0 || noPack ? 'var(--t4)' : 'var(--t1)' }}>{i.name}</div>
                              <div style={{ fontSize: 11, color: noPack ? 'var(--red)' : 'var(--t3)', ...mono }}>
                                {noPack ? 'No supplier pack in Back Office' : `${packText(i.pack)} · ${money(i.pack.packPrice)} a pack`}
                              </div>
                            </div>
                            {!noPack && (
                              <>
                                {stepBtn(() => stepQty(i.itemId, -1), '−', false)}
                                <span style={{ width: 28, textAlign: 'center', fontSize: 14, fontWeight: 800, ...mono }}>{q}</span>
                                {stepBtn(() => stepQty(i.itemId, 1), '+', false)}
                                <span style={{ width: 64, textAlign: 'right', fontSize: 12.5, fontWeight: 700, color: q ? 'var(--t1)' : 'var(--t4)', ...mono }}>{q ? money(q * (Number(i.pack.packPrice) || 0)) : ''}</span>
                              </>
                            )}
                          </div>
                        );
                      })}
                    </div>
                    <div style={{ marginTop: 12, fontSize: 12.5, fontWeight: 700, color: 'var(--t2)', ...mono }}>
                      Order value {money(sheetValue)} {exTax}{expected ? ` · expected ${shortDate(expected, snap)}` : ''}
                    </div>
                    {pinBox(setPoErr)}
                    {poErr && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 8 }}>{poErr}</div>}
                    <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                      <button onClick={() => setPoFor(null)} className="sv-glass" style={{ flex: 1, padding: '12px 0', borderRadius: 12, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t2)', fontWeight: 800, fontSize: 13, fontFamily: 'inherit' }}>Cancel</button>
                      <button onClick={() => submitPO(sup, lines)} disabled={poBusy || !poPin || !lineCount} className="sv-glass"
                        style={{ flex: 2, padding: '12px 0', borderRadius: 12, border: '1px solid var(--grn-b)', cursor: poBusy || !poPin || !lineCount ? 'default' : 'pointer', color: poPin && lineCount ? 'var(--grn)' : 'var(--t4)', fontWeight: 800, fontSize: 13, fontFamily: 'inherit' }}>
                        {poBusy ? 'Sending…' : `Send order (${lineCount} line${lineCount === 1 ? '' : 's'} · ${money(sheetValue)})`}
                      </button>
                    </div>
                  </div>
                ) : canRaise ? (
                  <button onClick={() => openPoSheet(sup, lines)} className="sv-glass"
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, padding: '12px 0', borderRadius: 12, border: '1px solid var(--grn-b)', cursor: 'pointer', color: 'var(--grn)', fontWeight: 800, fontSize: 13, fontFamily: 'inherit', ...L.s.cta }}>
                    <Icon name="delivery" size={14} /> Raise order · {sup}
                  </button>
                ) : (
                  <div style={{ fontSize: 11, color: 'var(--t3)', lineHeight: 1.5, ...mono }}>
                    {sup === 'Unassigned' ? 'No supplier on these items. Add a supplier pack in Back Office, Stock, to order them here.' : 'No supplier pack in Back Office for these items yet.'}
                  </div>
                )}
              </div>
            </div>
            );
          })}
          </div>

          <div style={L.s.pane}>
          {(incoming.length > 0 || Object.keys(recvDone).length > 0) && (
            <>
              <SectionTitle right={`${incoming.length} ${incoming.length === 1 ? 'order' : 'orders'}`}>On order · incoming</SectionTitle>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...L.s.paneRows }}>
                {Object.entries(recvDone).map(([id, msg]) => (
                  <div key={id} className="sv-glass" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', borderRadius: 14, border: '1px solid var(--grn-b)' }}>
                    <Icon name="check" size={15} style={{ color: 'var(--grn)', flexShrink: 0 }} />
                    <div style={{ fontSize: 12.5, color: 'var(--grn)', fontWeight: 700 }}>{msg}</div>
                  </div>
                ))}
                {incoming.map((d) => {
                  const key = d.status === 'pending' && d.expectedDate && d.expectedDate < today ? 'overdue' : d.status;
                  const [pillLabel, pillCol] = DEL_PILL[key] || DEL_PILL.pending;
                  const when = d.expectedDate ? (d.expectedDate === today ? 'due today' : (key === 'overdue' ? `was due ${shortDate(d.expectedDate, snap)}` : shortDate(d.expectedDate, snap))) : 'no date set';
                  const open = delOpen?.id === d.id;
                  const nf = phoneNotFinished(d, sent[d.id]);   // part booked already: no temperature, no turning away
                  const needTemp = !nf && !tempKnown;
                  const warm = !nf && tooWarm;
                  return (
                    <div key={d.id} style={{ display: 'contents' }}>
                    <button onClick={() => (d.internal ? setSheet('transfers') : open ? setDelOpen(null) : openDelivery(d))} className="sv-glass"
                      style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14, border: open ? '1px solid var(--acc-b, var(--bdr))' : '1px solid var(--bdr)', cursor: 'pointer', textAlign: 'left', color: 'var(--t1)', fontFamily: 'inherit', width: '100%' }}>
                      <Icon name="delivery" size={16} style={{ color: 'var(--t3)', flexShrink: 0 }} />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 14, fontWeight: 700 }}>{d.supplier || 'Supplier'}{d.reference ? <span style={{ color: 'var(--t3)', fontWeight: 600 }}> · {d.reference}</span> : null}</div>
                        <div style={{ fontSize: 11, color: key === 'overdue' ? 'var(--red)' : 'var(--t3)', ...mono }}>
                          {d.lines} line{d.lines === 1 ? '' : 's'} · {when}{d.value ? ` · ${money(d.value)}` : ''}
                        </div>
                      </div>
                      <span style={{ fontSize: 11, fontWeight: 700, color: pillCol, ...mono }}>{d.internal ? 'Arrives as a transfer' : pillLabel}</span>
                    </button>

                    {open && (
                      <div className="sv-glass" style={{ padding: 14, borderRadius: 14, border: '1px solid var(--acc-b, var(--bdr))', ...L.s.orderSheet }}>
                        <div style={{ fontSize: 13, fontWeight: 800 }}>Order {d.reference || ''} from {d.supplier || 'the supplier'}</div>
                        <div style={{ fontSize: 11, color: key === 'overdue' ? 'var(--red)' : 'var(--t3)', marginTop: 2, ...mono }}>
                          {key === 'overdue' ? `Overdue since ${shortDate(d.expectedDate, snap)}` : d.expectedDate ? `Expected ${shortDate(d.expectedDate, snap)}` : 'No expected date set'}{d.value ? ` · ordered ${money(d.value)} ${exTax}` : ''}
                        </div>

                        {sent[d.id] ? <div style={{ fontSize: 12, color: 'var(--orn)', fontWeight: 700, marginTop: 8, lineHeight: 1.4 }}>{RECEIVE_LOCKED_WORDS}</div>
                          : d.status === 'accepted' ? <div style={{ fontSize: 12, color: 'var(--orn)', fontWeight: 700, marginTop: 8, lineHeight: 1.4 }}>{NOT_FINISHED_WORDS}</div> : null}
                        {(!d.orderLines || d.orderLines.length === 0) && (
                          <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 10, lineHeight: 1.5 }}>The order lines did not come through. Update the app, or receive this order in Back Office, Orders.</div>
                        )}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginTop: 12 }}>
                          {(d.orderLines || []).map((l) => {
                            const rv = recv[l.id] || {};
                            const m = scan?.matched?.[l.id];
                            const differs = m && (Math.abs(m.diffQty) > 0.001 || Math.abs(m.diffPrice) > 0.004);
                            const outstanding = outstandingOf(l);
                            const locked = lineLocked(d, l);
                            return (
                              <div key={l.id} style={{ display: 'flex', flexDirection: 'column', gap: 6, padding: differs ? '8px 10px' : 0, borderRadius: 10, background: differs ? 'color-mix(in srgb, var(--orn) 14%, transparent)' : 'transparent' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                                  <div style={{ flex: 1, minWidth: 0 }}>
                                    <div style={{ fontSize: 13, fontWeight: 600 }}>{l.description || 'Line'}</div>
                                    <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>
                                      {packText(l)} · ordered {outstanding}{l.qtyReceived ? ` (of ${l.qtyPacks}, ${l.qtyReceived} in)` : ''} · {money(l.unitPrice)} a pack
                                    </div>
                                    {rv.booked && <div style={{ fontSize: 11, color: 'var(--t3)', fontWeight: 700, ...mono }}>{rv.held ? HELD_LINE_WORDS : BOOKED_LINE_WORDS}</div>}
                                    {differs && <div style={{ fontSize: 11, color: 'var(--orn)', fontWeight: 700, ...mono }}>
                                      note says {m.readQty}{Math.abs(m.diffQty) > 0.001 ? ` (${m.diffQty > 0 ? '+' : ''}${m.diffQty})` : ''}{Math.abs(m.diffPrice) > 0.004 ? ` · price ${money(m.readPrice)} (${m.diffPrice > 0 ? '+' : ''}${money(m.diffPrice)})` : ''}
                                    </div>}
                                  </div>
                                  {stepBtn(() => stepRecv(l, -1), '−', locked)}
                                  {numInput(rv.qtyPacks, (v) => setRecvLine(l.id, 'qtyPacks', v), 56, {}, locked)}
                                  {stepBtn(() => stepRecv(l, 1), '+', locked)}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8, justifyContent: 'flex-end' }}>
                                  <span style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>price a pack</span>
                                  {numInput(rv.unitPrice, (v) => setRecvLine(l.id, 'unitPrice', v), 84, {}, locked)}
                                  <span style={{ width: 72, textAlign: 'right', fontSize: 12.5, fontWeight: 700, ...mono }}>{money((Number(rv.qtyPacks) || 0) * (Number(rv.unitPrice) || 0))}</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                        {scan?.unmatched?.length > 0 && (
                          <div style={{ marginTop: 10, fontSize: 11.5, color: 'var(--t3)', lineHeight: 1.5 }}>
                            <b style={{ color: 'var(--t2)' }}>On the note but not on this order:</b> {scan.unmatched.map((u) => `${u.description || 'line'}${u.qty != null ? ` x${u.qty}` : ''}`).join(', ')}. Nothing is booked for these.
                          </div>
                        )}

                        <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
                          <button onClick={() => asOrdered(d)} disabled={!!sent[d.id]} className="sv-glass" style={{ padding: '10px 14px', borderRadius: 11, border: '1px solid var(--bdr)', cursor: sent[d.id] ? 'default' : 'pointer', color: 'var(--t2)', fontWeight: 800, fontSize: 12.5, fontFamily: 'inherit', opacity: sent[d.id] ? 0.6 : 1 }}>✓ All as ordered</button>
                          <label className="sv-glass" style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderRadius: 11, border: '1px solid var(--bdr)', cursor: scanBusy || sent[d.id] ? 'default' : 'pointer', color: 'var(--t1)', fontWeight: 800, fontSize: 12.5, opacity: scanBusy || sent[d.id] ? 0.6 : 1 }}>
                            <Icon name="camera" size={14} /> {scanBusy ? 'Reading the note…' : `${photoButtonLabel()} of the delivery note`}
                            <input {...photoInputProps(undefined, 'image/*,application/pdf')} onChange={(e) => onScanFile(e, d)} disabled={scanBusy || !!sent[d.id]} style={{ display: 'none' }} />
                          </label>
                        </div>
                        {scan && <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 6, ...mono }}>Note read{scan.header.invoiceNumber ? ` · no. ${scan.header.invoiceNumber}` : ''}{scan.header.total != null ? ` · total ${money(scan.header.total)}` : ''} · {Object.keys(scan.matched).length} of {(d.orderLines || []).length} lines matched. Amber lines differ from the order.</div>}

                        {/* Temperature: the goods in record, as the Ops Deliveries screen writes it. */}
                        <div style={{ marginTop: 14 }}>
                          {d.delivery && d.delivery.temperatureC != null ? (
                            <div style={{ fontSize: 12, color: 'var(--t2)', ...mono }}>Temperature check: {readingIn(d.delivery.temperatureC, cur)} {tRule.unit}{d.delivery.checkedByName ? ` by ${d.delivery.checkedByName}` : ''}{d.delivery.status === 'rejected' ? ' · rejected' : ''}</div>
                          ) : null}
                          {nf ? <div style={{ fontSize: 12, color: 'var(--t2)', marginTop: 4, lineHeight: 1.4 }}>{NOT_FINISHED_NO_TEMP_WORDS}</div> : (<>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                            <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--t2)' }}>Delivery temperature ({tRule.unit})</span>
                            {numInput(temp, (v) => { setTemp(v); if (v !== '') setDryGoods(false); }, 72, { opacity: dryGoods ? 0.4 : 1 })}
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--t2)', cursor: 'pointer' }}>
                              <input type="checkbox" checked={dryGoods} onChange={(e) => { setDryGoods(e.target.checked); if (e.target.checked) setTemp(''); }} /> Dry goods, no temperature
                            </label>
                          </div>
                          {tooWarm && <div style={{ fontSize: 12, color: 'var(--red)', fontWeight: 700, marginTop: 6 }}>Over {tRule.max} {tRule.unit}: this delivery will be rejected and nothing booked into stock.</div>}
                          </>)}
                        </div>

                        {pinBox(setRecvErr)}
                        {recvErr && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 8, lineHeight: 1.4 }}>{recvErr}</div>}
                        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                          <button onClick={() => setDelOpen(null)} className="sv-glass" style={{ flex: 1, padding: '12px 0', borderRadius: 12, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t2)', fontWeight: 800, fontSize: 13, fontFamily: 'inherit' }}>Close</button>
                          <button onClick={() => submitReceive(d)} disabled={recvBusy || !poPin || needTemp || !(d.orderLines || []).length} className="sv-glass"
                            style={{ flex: 2, padding: '12px 0', borderRadius: 12, border: `1px solid ${warm ? 'var(--red-b)' : 'var(--grn-b)'}`, cursor: recvBusy || !poPin || needTemp ? 'default' : 'pointer', color: !poPin || needTemp ? 'var(--t4)' : warm ? 'var(--red)' : 'var(--grn)', fontWeight: 800, fontSize: 13, fontFamily: 'inherit' }}>
                            {recvBusy ? 'Saving…' : warm ? `Reject delivery (${overWords})` : needTemp ? 'Enter the temperature first' : `Receive ${(d.orderLines || []).filter((l) => (Number(recv[l.id]?.qtyPacks) || 0) > 0).length} line${(d.orderLines || []).filter((l) => (Number(recv[l.id]?.qtyPacks) || 0) > 0).length === 1 ? '' : 's'}`}
                          </button>
                        </div>
                      </div>
                    )}
                    </div>
                  );
                })}
              </div>
              <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 8, lineHeight: 1.5, ...mono }}>Tap an order to see it and receive it. Stock and costs update as in Back Office.</div>
            </>
          )}

          {prepRows.length > 0 && (
            <>
              <SectionTitle>Prep today</SectionTitle>
              {prepErr && <div className="sv-glass" style={{ padding: '10px 14px', marginBottom: 8, color: 'var(--red)', fontSize: 15, border: '1px solid var(--red-b)' }}>{prepErr}</div>}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {prepRows.map((row) => {
                  const today = madeToday(row);
                  const parts = makeParts(today.left, row);
                  const busy = prepBusy === row.recipeId;
                  const allMade = today.made > 0 && today.left <= 0.0001;
                  return (
                    <div key={row.recipeId} className="sv-glass" style={{ padding: '12px 14px', borderRadius: 14, border: '1px solid var(--bdr)' }}>
                      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                        <div style={{ flex: 1, minWidth: 0, fontSize: 17, fontWeight: 800 }}>{row.name}</div>
                        <div style={{ fontSize: 17, fontWeight: 800, color: allMade ? 'var(--grn)' : 'var(--t1)' }}>{allMade ? 'Made' : (parts.main || 'none')}</div>
                      </div>
                      <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 4, lineHeight: 1.4 }}>
                        {[parts.sub, `On hand ${unitsWords(row.onHand, row)}`].filter(Boolean).join(' · ')}
                      </div>
                      {fromParts(row, 0, prepPlan.days).map((p, i) => (
                        <div key={i} style={{ fontSize: 15, color: 'var(--t2)', marginTop: 4, lineHeight: 1.4 }}>
                          {p.amount && <b>{p.amount} </b>}{p.what}{p.why && <span style={{ color: 'var(--t3)' }}>. {p.why}</span>}
                        </div>
                      ))}
                      {today.made > 0 && <div style={{ fontSize: 15, color: 'var(--grn)', marginTop: 4 }}>{today.words}{allMade ? '' : ' so far'}</div>}
                      {unreadableWords(row) && <div style={{ fontSize: 15, color: 'var(--red)', marginTop: 4, lineHeight: 1.4 }}>{unreadableWords(row)} Record it under Batch cooks.</div>}
                      <StepsButton client={supabase} locationId={loc} {...followingOf(row, 0, { on: prepQty[row.recipeId] != null, typed: prepQty[row.recipeId] })} style={{ minHeight: 48, fontSize: 17, fontWeight: 700, marginTop: 10 }} />
                      {lastMade(row) && (
                        <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap' }}>
                          <BatchLabelButton client={supabase} locationId={loc} recipeId={row.recipeId} name={row.name} qty={labelQty(lastMade(row).qty)} unit={row.unit} madeAt={lastMade(row).at} madeBy={lastMade(row).byName || null} />
                        </div>
                      )}
                      {!allMade && today.left > 0.0001 && (
                        <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 10 }}>
                          <input type="text" inputMode="decimal" aria-label={`How much ${row.name} was made`} value={prepQty[row.recipeId] ?? boxValue(today.left, row)}
                            onChange={(e) => setPrepQty((m) => ({ ...m, [row.recipeId]: e.target.value }))}
                            style={{ width: 90, minHeight: 48, padding: '0 10px', borderRadius: 12, border: '1px solid var(--bdr)', background: 'var(--bg1)', color: 'var(--t1)', fontSize: 17, fontFamily: 'inherit', textAlign: 'right' }} />
                          <span style={{ fontSize: 15, color: 'var(--t3)' }}>{boxUnit(row)}</span>
                          <button onClick={() => recordPrepRow(row)} disabled={busy}
                            style={{ marginLeft: 'auto', minHeight: 48, minWidth: 112, padding: '0 20px', borderRadius: 12, border: 0, background: 'var(--grn)', color: '#06210F', fontWeight: 800, fontSize: 17, fontFamily: 'inherit', cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1 }}>
                            {busy ? 'Saving…' : 'Made'}
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {batchListed > 0 && (
            <>
              <SectionTitle right={batchTotal > 0 ? `${grp.counts.done}/${batchTotal} done` : undefined}>Batch cooks · today</SectionTitle>
              {recErr && <div className="sv-glass" style={{ padding: '10px 14px', marginBottom: 8, color: 'var(--red)', fontSize: 12.5, border: '1px solid var(--red-b)' }}>{recErr}</div>}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {grp.overdue.map((b) => batchRow(b, 'overdue'))}
                {grp.due.map((b) => batchRow(b, 'due'))}
                {grp.done.map((b) => batchRow(b, 'done'))}
                {grp.toOrder.length > 0 && <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--t3)', marginTop: 4 }}>Made to order here: no batch to make</div>}
                {grp.toOrder.map((b) => batchRow(b, b.status))}
              </div>
            </>
          )}

          {batchListed === 0 && prepRows.length === 0 && (
            <div className="sv-glass" style={{ padding: 16, marginTop: 16 }}>
              <div style={{ fontSize: 13, fontWeight: 800 }}>Batch cooks</div>
              <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 4, lineHeight: 1.5 }}>
                Nothing to prep today. Set up prep in Back Office: Produce, then Prep.
              </div>
            </div>
          )}
          </div>
        </>
      )}
    </div>
  );
}

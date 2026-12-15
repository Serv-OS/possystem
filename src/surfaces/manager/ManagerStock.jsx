// src/surfaces/manager/ManagerStock.jsx
//
// Count by area and log waste on a phone (v5.11.84, multi site stock Drop 0: Phase 1b re landed,
// plan 4.23). Opened from the Kitchen tab.
//   * Count: pick an area (or the whole venue), scan a barcode or search, type the figure in the
//     item's count pack. Each figure is saved as you go with the time it was typed, kept on the phone
//     first, so a dropped signal loses nothing (lib/manager/stockPhone.js). Only one send runs at a
//     time (the in flight guard in flushEntries), so the 5 second send and Approve never send the
//     same figures twice. Approve is ONE call with a manager PIN (manager-approve
//     stock.count_approve, approve_stock_count in the database). Any staff PIN opens the sheet.
//   * Waste: pick an item, the amount, a reason, PIN. Stock comes off at once.
//   * Waste by batch (14 Dec 2026): the Unit is the item's own list (lib/stock/wasteUnits.js, the same
//     rules as Back Office): 'Batch (384 fl oz)' first in the list for an item made in house, the count
//     pack first for a bought one, then the base unit, the units of the same kind said at this venue and the
//     item's unit bridges. stock.items sends every pack, the unit bridges and the batch; a server
//     before this sends the count pack only, and the phone then offers that pack and the base unit
//     as before. qty_base is worked out here and the line says what comes off stock.
//     Review fixes (14 Dec 2026): a waste in a unit other than the base unit that takes off more than
//     is on hand is said in red and logged only when Log waste is pressed again (wasteUnits
//     wasteOverWords); when the batch sizes or unit bridges did not load the list still works and
//     the sheet says so.
//     Review fixes, round 3 (14 Dec 2026):
//       - The waste list is its own (wasteItems), read from stock.items when Log waste opens. It is
//         never a count's sheet rows: after 'Finish later' a waste still has Batch, every pack, the on
//         hand check and the 'did not load' words, and lists every item of the venue.
//       - After a waste is logged, that item's on hand in the list goes down by what came off stock,
//         so the next waste of it is checked against what is left.
//       - Log anyway logs only on a press at least 1.5 seconds after the one that held it
//         (wasteUnits.holdStep): a double tap never logs a held waste. With none on hand only a
//         figure that reads like a base unit one is held, and the words do not blame the Unit.
//       - Picking an item, or Cancel, clears How much, so a figure is never carried to another item.
//       - The logged message says the amount once when it reads the same ('2 kg of Flour').
//     Review fixes, round 4 (14 Dec 2026):
//       - (For a made item replaced on 15 Dec 2026, see below.) The Unit starts where the phone always started a waste: the count pack when the item has one,
//         else the base unit (wasteUnits.phoneCountToken and lineToken). A made item no longer starts on
//         Batch, so '2' typed the way it always was is 2 tubs or 2 fl oz, never 2 batches (768 fl oz),
//         which the on hand hold cannot see when on hand covers it. Batch is at the top of the list.
//       - A tap on Log anyway inside the 1.5 second gap says why nothing was logged (holdWaitWords).
//       - The logged message says the amount once for 1 Batch or 1 pack ('1 Batch (384 fl oz) of ...').
//     Review fix, round 5 (15 Dec 2026): typing How much or picking a Unit clears the words at the top, so
//     'Not logged yet ... press Log anyway' never stays up once the figure changed and Log anyway has gone.
//     Peter's decision (15 Dec 2026, "A is better they might not know what the batch size is"): an item
//     made in house opens on 'Batch (384 fl oz)' again, a bought item on its count pack (else the base
//     unit) as before (wasteUnits.lineToken with phoneCountToken as the usual Unit). Log waste always
//     says what comes off stock ('Log 1 Batch, 384 fl oz'; held: 'Log anyway: ...';
//     wasteUnits.wasteButtonWords), and more than is on hand still needs a second tap.
//   * v5.11.96 (multi site stock Drop 3): waste over the venue's set value asks for a manager PIN (the
//     database asks; manager-approve proves the PIN and passes only the PIN holder on). A count over
//     the second approval value shows 'Waiting for a second approval': the second approval is given in
//     Back Office (decision 17), so the phone has no button for it.
// The camera scan uses the browser's BarcodeDetector where the phone has it; a Bluetooth or USB
// scanner types into the search box and works everywhere.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { managerApprove } from '../../lib/manager/data';
import { queueEntry, pendingEntries, flushEntries, findByCode, toBaseQty, qtyWords, phoneStockNotReady, pinAsked, afterWaste } from '../../lib/manager/stockPhone';
import { wasteUnitChoices, lineToken, phoneCountToken, wasteButtonWords, wasteQtyBase, wasteUnitLabel, wasteOverWords, wasteLoggedWords, holdStep, holdWaitWords, armedFor, unitItemFromPhone, amountWords, spokenUnit } from '../../lib/stock/wasteUnits';
import { Header, SectionTitle, mono } from './ui';
import { useLayout } from './useLayout';
import { phoneWasteReasons } from '../../lib/stock/wasteReasons';

const box = { width: '100%', padding: '11px 12px', borderRadius: 11, border: '1px solid var(--bdr)', background: 'var(--inset, transparent)', color: 'var(--t1)', fontSize: 15, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' };
const btn = (tone = 'var(--t1)') => ({ padding: '11px 16px', borderRadius: 12, border: '1px solid var(--bdr)', cursor: 'pointer', color: tone, fontWeight: 800, fontSize: 14, fontFamily: 'inherit', background: 'transparent' });
const newId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

export default function ManagerStock({ ctx, onClose }) {
  const { loc } = ctx;
  // the venue's currency says which units people say there (lb and oz in the US); none: the item's unit says
  const currency = ctx?.snap?.currency || ctx?.snap?.money?.currency || null;
  const L = useLayout();
  const [pin, setPin] = useState('');
  const [pinEntry, setPinEntry] = useState('');
  const [mode, setMode] = useState(null);          // null | 'count' | 'waste'
  const [areas, setAreas] = useState(null);
  const [count, setCount] = useState(null);        // { id, name }
  const [items, setItems] = useState([]);           // the open count's sheet rows
  const [wasteItems, setWasteItems] = useState([]); // the waste list: stock.items, never a count's sheet rows
  const [typed, setTyped] = useState({});          // itemId -> text
  const [search, setSearch] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(0);
  const [approvePin, setApprovePin] = useState('');
  const [wasteItem, setWasteItem] = useState(null);
  const REASONS = phoneWasteReasons(ctx?.snap);
  const [waste, setWaste] = useState({ qty: '', unit: null, reason: '', note: '' });
  const [wastePin, setWastePin] = useState(null);     // v5.11.96: { kind, words } when the database asks for a manager PIN
  const [wasteMgr, setWasteMgr] = useState('');
  const [waiting, setWaiting] = useState('');        // v5.11.96: 'Waiting for a second approval. Over £500.'
  const call = useCallback((action, target, extra) => managerApprove(loc, pin, action, target, extra), [loc, pin]);

  const [areasTry, setAreasTry] = useState(0);        // 5.12.25: Try again after a timed out area list
  const [areasFailed, setAreasFailed] = useState(false);
  useEffect(() => {
    if (!pin || areas) return undefined;
    let live = true;
    call('stock.areas', 'areas').then((r) => {
      if (!live) return;
      if (r?.ok) setAreas(r);
      else {
        setAreasFailed(true);
        setErr(phoneStockNotReady(r?.error) ? 'Counting on the phone is not ready at this venue yet: the server update for it is still to come.' : (r?.error || 'Could not read the areas'));
      }
    });
    return () => { live = false; };
  }, [pin, areas, call, areasTry]);

  // Saved as you go: whatever waits on the phone is sent every few seconds while the sheet is open.
  // flushEntries runs one send per count at a time; a call while one is running waits for that one.
  const flush = useCallback(async () => {
    if (!count) return;
    const r = await flushEntries(count.id, async (batch, sentAt) => {
      const res = await call('stock.count_save', count.id, { entries: batch, sent_at: sentAt });
      return res?.ok ? { ok: true } : { ok: false, error: res?.error || 'not saved' };
    });
    setPending(pendingEntries(count.id).length);
    if (r.error) setErr(`Saved on the phone, sending when the signal is back (${r.error}).`); else setErr('');
  }, [count, call]);
  useEffect(() => {
    if (!count) return undefined;
    const t = setInterval(flush, 5000);
    return () => clearInterval(t);
  }, [count, flush]);

  const openSheet = async (areaId) => {
    setBusy(true); setErr('');
    const o = await call('stock.count_open', areaId || 'all');
    if (!o?.ok) { setBusy(false); setErr(o?.error || 'Could not start the count'); return; }
    const all = [];
    for (let offset = 0; offset < 10000; offset += 500) {
      const s = await call('stock.count_sheet', o.count.id, { offset });
      if (!s?.ok) { setBusy(false); setErr(s?.error || 'Could not read the sheet'); return; }
      all.push(...(s.items || []));
      if (!s.more) break;
    }
    setBusy(false);
    setCount(o.count); setItems(all); setTyped({}); setPending(pendingEntries(o.count.id).length);
    setMsg(o.reused ? 'Carrying on with this morning\'s count of this area.' : '');
  };

  // waste: every item of the venue (no count is opened), with its packs, bridges, batch and on hand.
  // Review fix: its own list, so a count left with 'Finish later' never stands in for it.
  const loadWasteItems = async () => {
    if (wasteItems.length) return;
    setBusy(true); setErr('');
    const all = [];
    for (let offset = 0; offset < 10000; offset += 500) {
      const s = await call('stock.items', 'items', { offset });
      if (!s?.ok) { setErr(s?.error || 'Could not read the items'); break; }
      all.push(...(s.items || []));
      if (!s.more) break;
    }
    setBusy(false); setWasteItems(all);
  };
  // the list the search and the scan look in: the waste list when wasting, the count's sheet when counting
  const list = mode === 'waste' ? wasteItems : items;

  const enter = (item, text) => {
    setTyped((m) => ({ ...m, [item.id]: text }));
    const base = toBaseQty(text, item, true);
    if (base == null) return;
    setPending(queueEntry(count.id, { item_id: item.id, qty_base: base }));
  };
  const onCode = (code) => {
    const hit = findByCode(list, code);
    if (hit) { setSearch(hit.name); setMsg(`Found ${hit.name}`); } else setSearch(code);
  };
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    const hit = findByCode(list, search);
    if (hit) return [hit];
    return q ? list.filter((i) => i.name.toLowerCase().includes(q) || (i.sku || '').toLowerCase() === q) : list;
  }, [list, search]);
  const counted = items.filter((i) => typed[i.id] != null && typed[i.id] !== '' || i.counted_qty != null).length;

  const approve = async () => {
    if (approvePin.length < 4) { setErr('Enter a manager PIN'); return; }
    setBusy(true);
    await flush();
    // a figure typed while the last send was in flight goes now
    if (pendingEntries(count.id).length) await flush();
    if (pendingEntries(count.id).length) { setBusy(false); setErr('Some figures are still on the phone: wait for the signal, then approve.'); return; }
    const r = await managerApprove(loc, approvePin, 'stock.count_approve', count.id);
    setBusy(false);
    if (!r?.ok) {
      if (r?.waiting === 'second_approval') { setWaiting(`Waiting for a second approval. ${String(r.error || '').replace(/\s*Waiting for a second approval\.?/, '').trim()}`.trim()); return; }
      if (r?.code === 'needs_cost' || r?.needs_cost) { setErr(`Counted here for the first time with no cost: ${(r.needs_cost || []).map((n) => n.name).join(', ')}. Approve it in Back Office, where you can type a cost.`); return; }
      setErr(r?.error || 'Not approved'); return;
    }
    setMsg(`Approved${r.duplicate ? ' already' : ''}. ${r.total != null ? `${r.total} line${r.total === 1 ? '' : 's'} reconciled` : ''}${r.opening ? `, ${r.opening} opening stock` : ''}.`);
    setCount(null); setItems([]); setApprovePin(''); setAreas(null);
  };

  // waste by batch: the picked item's Unit choices, best first, and what the typed amount takes off stock.
  // 15 Dec 2026 (Peter): an item made in house opens on Batch; a bought one where the phone always opened (the count pack, else the base unit)
  const wasteUnit = useMemo(() => (wasteItem ? unitItemFromPhone(wasteItem) : null), [wasteItem]);
  const wasteChoices = useMemo(() => wasteUnitChoices(wasteUnit, { currency }), [wasteUnit, currency]);
  const wasteToken = lineToken(wasteChoices, waste.unit, wasteUnit?.baseUnit, phoneCountToken(wasteItem));
  const wasteBase = useMemo(() => {
    if (!wasteUnit || String(waste.qty ?? '').trim() === '' || !(Number(waste.qty) > 0)) return null;
    try { return Math.round(wasteQtyBase(Number(waste.qty), wasteToken, wasteUnit) * 10000) / 10000; } catch { return null; }
  }, [wasteUnit, waste.qty, wasteToken]);
  // more than is on hand, in a unit other than the base unit: said in red, logged on a second press
  const wasteOver = wasteItem && wasteBase != null
    ? wasteOverWords({ name: wasteItem.name, qty: Number(waste.qty), qtyBase: wasteBase, onHand: wasteItem.on_hand, token: wasteToken, baseUnit: wasteItem.base_unit })
    : null;
  const [wasteArmed, setWasteArmed] = useState(null);   // { key, at }: the held waste Log waste was pressed on once, and when
  const wasteArmKey = wasteOver ? `${wasteItem.id}|${wasteToken}|${wasteBase}` : null;
  const wasteConfirming = armedFor(wasteArmed, wasteArmKey);

  const logWaste = async (managerPin = null) => {
    const base = wasteBase;
    if (!base) { setErr('Type how much was wasted'); return; }
    const step = holdStep(wasteArmed, wasteArmKey);
    if (step === 'arm') { setWasteArmed({ key: wasteArmKey, at: Date.now() }); setErr(''); return; }   // the red line now says: press Log anyway
    if (step === 'wait') { setErr(holdWaitWords('log')); return; }   // a double tap never logs a held waste, and says why
    setErr('');
    setBusy(true);
    const unitWords = wasteUnitLabel(wasteToken, wasteUnit);
    const r = await call('stock.waste', wasteItem.id, { id: waste.id || newId(), qty: Number(waste.qty), unit: unitWords, qty_base: base, reason: waste.reason || REASONS[0], note: waste.note || null, ...(managerPin ? { manager_pin: managerPin } : {}) });
    setBusy(false);
    // v5.11.96 (Drop 3, J5): over the set value the database asks for a manager PIN
    const asked = pinAsked(r);
    if (asked) { setWastePin({ kind: asked, words: r.error }); setWasteMgr(''); return; }
    if (!r?.ok) { setErr(r?.error || 'Not recorded'); return; }
    setWastePin(null);
    // review fix: the amount once when it reads the same ('2 kg of Flour'), the Wastage log's rule
    setMsg(`Waste logged: ${wasteLoggedWords({ qty: Number(waste.qty), unit: unitWords, qtyBase: base }, wasteItem.base_unit, wasteItem.name, { currency })}.`);
    // review fix: what was wasted comes off the list's on hand too, so the next waste is checked against what is left
    const wastedId = wasteItem.id;
    setWasteItems((all) => afterWaste(all, wastedId, base));
    setWasteItem(null); setWaste({ qty: '', unit: null, reason: '', note: '' }); setWasteArmed(null);
  };

  if (!pin) {
    return (
      <div style={L.s.page2}>
        <Header title="Stock" sub="Count · waste" />
        <div className="sv-glass" style={{ padding: 16, marginTop: 12 }}>
          <div style={{ fontSize: 13, color: 'var(--t2)', marginBottom: 10 }}>Enter your PIN to count or log waste here.</div>
          <input value={pinEntry} type="password" inputMode="numeric" placeholder="PIN" onChange={(e) => setPinEntry(e.target.value.replace(/\D/g, '').slice(0, 8))}
            onKeyDown={(e) => { if (e.key === 'Enter' && pinEntry.length >= 4) setPin(pinEntry); }} style={{ ...box, width: 150, letterSpacing: '0.3em', ...mono }} />
          <button onClick={() => pinEntry.length >= 4 && setPin(pinEntry)} style={{ ...btn(), marginLeft: 8 }}>Unlock</button>
          <button onClick={onClose} style={{ ...btn('var(--t3)'), marginLeft: 8 }}>Back</button>
        </div>
      </div>
    );
  }

  return (
    <div style={L.s.page2}>
      <Header title="Stock" sub={count ? count.name : mode === 'waste' ? 'Log waste' : 'Count · waste'} />
      {msg && <div className="sv-glass" style={{ padding: 12, marginTop: 10, fontSize: 13, color: 'var(--grn)' }}>{msg}</div>}
      {err && <div className="sv-glass" style={{ padding: 12, marginTop: 10, fontSize: 13, color: 'var(--red)' }}>{err}</div>}
      {waiting && <div className="sv-glass" style={{ padding: 12, marginTop: 10, fontSize: 13, color: 'var(--orn)', fontWeight: 700 }}>{waiting} Back Office gives the second approval.</div>}

      {!mode && (
        <div style={{ display: 'grid', gap: 10, marginTop: 12 }}>
          <button onClick={() => setMode('count')} className="sv-glass" style={{ ...btn(), textAlign: 'left', padding: 18 }}>Count by area<div style={{ fontSize: 12, color: 'var(--t3)', fontWeight: 500 }}>Scan or search, saved as you go, approve with a manager PIN</div></button>
          <button onClick={() => { setMode('waste'); loadWasteItems(); }} className="sv-glass" style={{ ...btn(), textAlign: 'left', padding: 18 }}>Log waste<div style={{ fontSize: 12, color: 'var(--t3)', fontWeight: 500 }}>Stock comes off at once</div></button>
          <button onClick={onClose} style={btn('var(--t3)')}>Back to Kitchen</button>
        </div>
      )}

      {mode === 'count' && !count && (
        <>
          <SectionTitle>Pick an area</SectionTitle>
          {!areas && !areasFailed && <div style={{ color: 'var(--t3)', ...mono }}>Loading the areas…</div>}
          {!areas && areasFailed && <button onClick={() => { setErr(''); setAreasFailed(false); setAreasTry((n) => n + 1); }} className="sv-glass" style={{ ...btn(), textAlign: 'left' }}>Try again</button>}
          {busy && <div style={{ color: 'var(--t3)', ...mono }}>Opening the count…</div>}
          <div style={{ display: 'grid', gap: 8 }}>
            {(areas?.areas || []).map((a) => <button key={a.id} disabled={busy} onClick={() => openSheet(a.id)} className="sv-glass" style={{ ...btn(), textAlign: 'left', opacity: busy ? 0.5 : 1 }}>{a.name}</button>)}
            <button disabled={busy} onClick={() => openSheet(null)} className="sv-glass" style={{ ...btn(), textAlign: 'left', opacity: busy ? 0.5 : 1 }}>The whole venue</button>
            <button onClick={() => setMode(null)} style={btn('var(--t3)')}>Back</button>
          </div>
        </>
      )}

      {mode === 'count' && count && (
        <>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') onCode(e.currentTarget.value); }}
              placeholder="Scan a barcode or search" style={box} autoFocus />
            <CameraScan onCode={onCode} />
          </div>
          <SectionTitle right={`${counted}/${items.length} counted${pending ? ` · ${pending} on the phone` : ''}`}>Count</SectionTitle>
          <div style={{ display: 'grid', gap: 8 }}>
            {shown.slice(0, 300).map((i) => (
              <div key={i.id} className="sv-glass" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 12 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{i.name}</div>
                  <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>{i.count_pack ? `in ${i.count_pack.name} (${i.count_pack.qty} ${i.base_unit})` : `in ${i.base_unit}`}{i.counted_qty != null && typed[i.id] == null ? ` · counted ${qtyWords(i.counted_qty, i)}` : ''}</div>
                </div>
                <input type="number" inputMode="decimal" min="0" step="any" value={typed[i.id] ?? ''} onChange={(e) => enter(i, e.target.value)}
                  style={{ ...box, width: 90, textAlign: 'right', fontWeight: 700, ...mono }} />
              </div>
            ))}
            {shown.length > 300 && <div style={{ fontSize: 12, color: 'var(--t3)' }}>Search to find the rest ({shown.length - 300} more).</div>}
          </div>
          <SectionTitle>Approve</SectionTitle>
          <div className="sv-glass" style={{ padding: 14, display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <input value={approvePin} type="password" inputMode="numeric" placeholder="Manager PIN" onChange={(e) => setApprovePin(e.target.value.replace(/\D/g, '').slice(0, 8))} style={{ ...box, width: 160, ...mono }} />
            <button disabled={busy} onClick={approve} style={{ ...btn('var(--grn)'), borderColor: 'var(--grn-b, var(--bdr))' }}>{busy ? 'Approving…' : 'Approve the count'}</button>
            <button onClick={() => { flush(); setCount(null); setMode(null); }} style={btn('var(--t3)')}>Finish later</button>
          </div>
        </>
      )}

      {mode === 'waste' && (
        <>
          {!wasteItem && (
            <>
              <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Scan or search the stock item" style={box} />
                <CameraScan onCode={onCode} />
              </div>
              <div style={{ display: 'grid', gap: 8, marginTop: 10 }}>
                {(search.trim() ? shown : []).slice(0, 30).map((i) => <button key={i.id} onClick={() => { setWasteItem(i); setWaste((w) => ({ ...w, qty: '', unit: null })); setWasteArmed(null); setErr(''); }} className="sv-glass" style={{ ...btn(), textAlign: 'left' }}>{i.name} <span style={{ color: 'var(--t3)', fontWeight: 500 }}>{spokenUnit(i.base_unit)}</span></button>)}
                {busy && <div style={{ color: 'var(--t3)', ...mono }}>Loading…</div>}
                <button onClick={() => { setMode(null); setSearch(''); }} style={btn('var(--t3)')}>Back</button>
              </div>
            </>
          )}
          {wasteItem && (
            <div className="sv-glass" style={{ padding: 14, marginTop: 12, display: 'grid', gap: 10 }}>
              <div style={{ fontSize: 15, fontWeight: 800 }}>{wasteItem.name}</div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input type="number" inputMode="decimal" min="0" step="any" value={waste.qty} onChange={(e) => { setErr(''); setWaste((w) => ({ ...w, qty: e.target.value })); }} placeholder="How much" style={{ ...box, width: 120, ...mono }} />
                {wasteChoices.length > 1
                  ? <select aria-label="Unit" value={wasteToken || ''} onChange={(e) => { setErr(''); setWaste((w) => ({ ...w, unit: e.target.value })); }} style={{ ...box, width: 'auto' }}>{wasteChoices.map((c) => <option key={c.token} value={c.token}>{c.label}</option>)}</select>
                  : <span style={{ color: 'var(--t3)' }}>{wasteChoices[0]?.label || spokenUnit(wasteItem.base_unit)}</span>}
              </div>
              {wasteBase != null && <div style={{ fontSize: 13, color: 'var(--t2)' }}>Takes {amountWords(wasteBase, wasteItem.base_unit)} off stock.</div>}
              {wasteOver && <div role="alert" style={{ fontSize: 13, color: 'var(--red)', fontWeight: 700 }}>{wasteOver}{wasteConfirming ? ' Press Log anyway to log it.' : ''}</div>}
              {(wasteItem.batch_unread || wasteItem.bridges_unread || wasteItem.units_unread) && (
                <div style={{ fontSize: 12, color: 'var(--orn)' }}>{wasteItem.batch_unread ? 'Batch sizes did not load, so Batch is not in the Unit list.' : 'Some units did not load, so the Unit list is short.'} Go back to Kitchen and open Stock again to try again.</div>
              )}
              <select value={waste.reason || REASONS[0]} onChange={(e) => setWaste((w) => ({ ...w, reason: e.target.value }))} style={box}>{REASONS.map((r) => <option key={r}>{r}</option>)}</select>
              <input value={waste.note} onChange={(e) => setWaste((w) => ({ ...w, note: e.target.value }))} placeholder="Note (optional)" style={box} />
              {wastePin && (
                <div style={{ display: 'grid', gap: 6, padding: 10, borderRadius: 10, border: '1px solid var(--orn)' }}>
                  <div style={{ fontSize: 13, fontWeight: 800 }}>Manager PIN</div>
                  <div style={{ fontSize: 12, color: 'var(--t2)' }}>{wastePin.words || 'This needs a manager PIN.'}</div>
                  {wastePin.kind !== 'locked' && (
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input value={wasteMgr} type="password" inputMode="numeric" placeholder="Manager PIN" aria-label="Manager PIN" onChange={(e) => setWasteMgr(e.target.value.replace(/\D/g, '').slice(0, 8))} style={{ ...box, width: 160, ...mono }} />
                      <button disabled={busy || wasteMgr.length < 4} onClick={() => logWaste(wasteMgr)} style={btn('var(--grn)')}>Approve</button>
                    </div>
                  )}
                </div>
              )}
              <div style={{ display: 'flex', gap: 8 }}>
                <button disabled={busy} onClick={() => logWaste()} style={btn('var(--red)')}>{busy ? 'Saving…' : wasteButtonWords({ verb: 'log', qty: waste.qty, token: wasteToken, item: wasteUnit, confirming: wasteConfirming, choices: wasteChoices })}</button>
                <button onClick={() => { setWasteItem(null); setWastePin(null); setWaste((w) => ({ ...w, qty: '', unit: null })); setWasteArmed(null); setErr(''); }} style={btn('var(--t3)')}>Cancel</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** The phone camera as a barcode reader, where the browser has BarcodeDetector. */
function CameraScan({ onCode }) {
  const [on, setOn] = useState(false);
  const video = useRef(null);
  // the newest onCode, read by the scan loop: the camera is not restarted each time the screen
  // above it renders (it renders every few seconds while figures are sent)
  const onCodeRef = useRef(onCode);
  useEffect(() => { onCodeRef.current = onCode; }, [onCode]);
  const supported = typeof window !== 'undefined' && 'BarcodeDetector' in window && !!navigator.mediaDevices?.getUserMedia;
  useEffect(() => {
    if (!on) return undefined;
    let stream = null; let live = true; let timer = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
        if (!live) return;
        video.current.srcObject = stream; await video.current.play();
        const det = new window.BarcodeDetector();
        const tick = async () => {
          if (!live) return;
          try { const codes = await det.detect(video.current); if (codes[0]?.rawValue) { onCodeRef.current?.(codes[0].rawValue); setOn(false); return; } } catch { /* next frame */ }
          timer = setTimeout(tick, 250);
        };
        tick();
      } catch { setOn(false); }
    })();
    return () => { live = false; clearTimeout(timer); if (stream) stream.getTracks().forEach((t) => t.stop()); };
  }, [on]);
  if (!supported) return null;
  return (
    <>
      <button onClick={() => setOn((x) => !x)} style={btn()}>{on ? 'Stop' : 'Scan'}</button>
      {on && <video ref={video} playsInline muted style={{ position: 'fixed', left: 16, right: 16, bottom: 90, maxHeight: '40vh', borderRadius: 14, zIndex: 50, background: '#000' }} />}
    </>
  );
}

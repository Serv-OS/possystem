// src/surfaces/manager/ManagerCloseDown.jsx
//
// MULTI SITE STOCK Drop 3 (contract 3.4, J6, words 4.3): the end of day fresh close down on the phone.
// Today's short life items at this venue (made or delivered today, or a batch that expires today) are
// listed; type what is left and it is booked as waste in one go with the reason "End of day"
// (manager-approve waste.closedown, one stock_record_waste call). Over the venue's set value the
// database asks for a manager PIN: the phone asks for it and sends it to manager-approve, which proves
// it and passes only the PIN holder on. Any staff PIN opens the sheet.
// Waste by batch (14 Dec 2026): each line carries the item's packs, unit bridges and batch
// (manager-approve adds them to the list), so each line has the item's own Unit choice, 'Batch (384 fl oz)'
// at the top for an item made in house (lib/stock/wasteUnits.js, the Back Office rules). A list without
// them (a server before this) asks in the base unit, as before.
// Review fixes (14 Dec 2026), the same as Back Office: 'Made or delivered today' and 'on hand' are said
// in the Unit the line is set to, with the unit beside every number ('2 batches, 768 fl oz'); a line's
// Unit is fixed when a figure is typed on it; a line in a unit other than the base unit that takes off
// more than is there is said in red and booked only when Book as waste is pressed again
// (wasteUnits.closeDownHold); when the batch sizes did not load the sheet says so.
// Review fixes, round 3 (14 Dec 2026), the same as Back Office (the start for a made item replaced on 15
// Dec 2026, see below): every line starts on the base unit, the
// unit the sheet always asked in (wasteUnits.lineToken), so '5' typed is 5 dough balls, never 5
// batches; Book anyway books only on a press at least 1.5 seconds after the one that held it
// (wasteUnits.holdStep), so a double tap never books a held line; when the packs or units did not load
// (manager-approve marks each row units_unread) the sheet says so, never a short Unit list with no words.
// Review fixes, round 4 (14 Dec 2026), the same as Back Office: on the base unit the figures beside the box
// are said in the base unit itself ('2,500 g', never '2.5 kg'; wasteUnits.amountInUnit), so '1' typed is
// never meant as 1 kg; a tap on Book anyway inside the 1.5 second gap says why nothing was booked
// (holdWaitWords), never a dead button.
// Review fixes, round 5 (15 Dec 2026): the words just above Book anyway are the Back Office words
// (wasteUnits.closeDownHeldWords: check the red lines), never 'Check the Unit' under a line that says
// 'check the figure'. A tap inside the 1.5 second gap says why nothing was booked in that same place, by
// the button the thumb is on, never at the top of a long sheet. Typing a figure or picking a Unit clears
// the words at the top, so they never name a Book anyway button that has gone.
// Peter's decision (15 Dec 2026, "A is better they might not know what the batch size is"), the same as
// Back Office: a line of an item made in house opens on 'Batch (384 fl oz)' again, a bought item's on its
// base unit as before (wasteUnits.lineToken, nothing fixed: startToken); a line's Unit is still fixed once
// a figure is typed. Book as waste says what comes off stock ('Book 1 Batch, 384 fl oz of Tomato sauce';
// more lines: 'Book 3 lines as waste'; wasteUnits.closeDownButtonWords), and a line that takes off more
// than is there still needs a second tap.
// Review fix, round 6 (15 Dec 2026): with more lines, Book names every line not in its base unit ('Book 2
// lines: 3 Batches, 360 each of Dough ball; and 1 more line'), so a line made today covers is never booked
// unseen. Units go by the name the Unit list shows ('pint (UK)').

import { useCallback, useEffect, useMemo, useState } from 'react';
import { managerApprove } from '../../lib/manager/data';
import { closeDownLines, typedBase } from '../../lib/manager/kitchen';
import { pinAsked } from '../../lib/manager/stockPhone';
import { wasteUnitChoices, lineToken, closeDownButtonWords, unitItemFromPhone, amountWords, amountInUnit, closeDownHold, holdStep, holdWaitWords, closeDownHeldWords, armedFor } from '../../lib/stock/wasteUnits';
import { SheetFrame, PinGate, box, btn, card } from './ManagerTransfers';
import { mono } from './ui';

export default function ManagerCloseDown({ ctx, onClose }) {
  const { loc, refreshSnap } = ctx;
  const currency = ctx?.snap?.currency || ctx?.snap?.money?.currency || null;
  const [pin, setPin] = useState('');
  const [rows, setRows] = useState(null);
  const [typed, setTyped] = useState({});
  const [unitOf, setUnitOf] = useState({});        // inventory_item_id -> the Unit picked (a wasteUnits token)
  const [ask, setAsk] = useState(null);            // the database's PIN words when it asks
  const [managerPin, setManagerPin] = useState('');
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(null);        // { key, at }: the held lines the person pressed Book on once, and when
  const [waitKey, setWaitKey] = useState(null);    // the held lines a tap inside the 1.5 second gap was on: said by the button

  useEffect(() => {
    if (!pin || rows) return undefined;
    let live = true;
    managerApprove(loc, pin, 'waste.closedown', null, { list: true }).then((r) => {
      if (!live) return;
      if (r?.ok) setRows(Array.isArray(r.rows) ? r.rows : []);
      else { if (/pin|not allowed|approve/i.test(r?.error || '')) setPin(''); setErr(r?.error || 'Could not read the list'); }
    });
    return () => { live = false; };
  }, [pin, rows, loc]);

  // waste by batch: each line's Unit choices, best first
  const choicesBy = useMemo(() => {
    const out = {};
    for (const r of rows || []) {
      const item = unitItemFromPhone(r);
      out[r.inventory_item_id] = { item, choices: wasteUnitChoices(item, { currency }) };
    }
    return out;
  }, [rows, currency]);
  // the Unit picked or fixed when a figure was typed; else where the item opens (Batch for an item made
  // in house, the base unit for a bought one). A fixed Unit the list no longer holds falls back to the base unit.
  const unitFor = useCallback((id) => {
    const c = choicesBy[id];
    return c ? { item: c.item, token: lineToken(c.choices, unitOf[id], c.item?.baseUnit) } : null;
  }, [choicesBy, unitOf]);
  // lines that take off more than is there, in a unit other than the base unit: held for a second press
  const hold = useMemo(() => closeDownHold(rows, (id) => {
    const r = (rows || []).find((x) => x.inventory_item_id === id);
    const l = r ? closeDownLines([r], typed, unitFor)[0] : null;
    return l ? { token: unitFor(id)?.token || r.unit, qtyBase: l.qty_base, qty: typedBase(typed[id]) } : null;
  }), [rows, typed, unitFor]);
  const confirming = hold.over.length > 0 && armedFor(armed, hold.key);
  // Book as waste says what comes off stock: 'Book 1 Batch, 384 fl oz of Tomato sauce', 'Book 3 lines as waste'
  // more lines name every line not in its base unit ('Book 2 lines: 3 Batches, 360 each of Dough ball; and 1 more line')
  const booking = closeDownLines(rows, typed, unitFor);
  const buttonWords = closeDownButtonWords(booking.map((l) => {
    const r = (rows || []).find((x) => x.inventory_item_id === l.inventory_item_id);
    const u = unitFor(l.inventory_item_id);
    return { qty: typedBase(typed[l.inventory_item_id]), token: u?.token || r?.unit, item: u?.item || { baseUnit: r?.unit }, choices: choicesBy[l.inventory_item_id]?.choices, name: r?.name };
  }), confirming);
  // a new figure or Unit: the words at the top and by the button were about the old one, so they go
  const typeLeft = (id, text) => {
    setErr(''); setWaitKey(null);
    setTyped((m) => ({ ...m, [id]: text }));
    const now = unitFor(id)?.token;
    if (now) setUnitOf((m) => (m[id] ? m : { ...m, [id]: now }));
  };
  const pickUnit = (id, token) => { setErr(''); setWaitKey(null); setUnitOf((m) => ({ ...m, [id]: token })); };

  const book = async (withPin = null) => {
    const lines = closeDownLines(rows, typed, unitFor);
    if (!lines.length) { setErr('Type what is left on at least one line.'); return; }
    const step = holdStep(armed, hold.over.length ? hold.key : null);
    if (step === 'arm') { setArmed({ key: hold.key, at: Date.now() }); setErr(''); setWaitKey(null); return; }   // the red lines now say: press Book anyway
    if (step === 'wait') { setWaitKey(hold.key); return; }   // a double tap never books a held line, and says why by the button
    setBusy(true); setErr(''); setMsg(''); setWaitKey(null);
    const r = await managerApprove(loc, pin, 'waste.closedown', null, { lines, ...(withPin ? { manager_pin: withPin } : {}) });
    setBusy(false);
    const asked = pinAsked(r);
    if (asked) { setAsk({ kind: asked, words: r.error }); setManagerPin(''); return; }
    if (r?.ok) { setMsg(`Booked ${lines.length} item${lines.length === 1 ? '' : 's'} as waste.`); setAsk(null); setTyped({}); setUnitOf({}); setArmed(null); setRows(null); refreshSnap?.(); }
    else setErr(r?.error || 'Could not book the close down');
  };

  if (!pin) return <SheetFrame title="End of day fresh close down" sub='Type what is left. It is booked as waste in one go, with the reason "end of day".' onClose={onClose}><PinGate onPin={setPin} words="Staff PIN to open this" /></SheetFrame>;

  return (
    <SheetFrame title="End of day fresh close down" sub='Type what is left. It is booked as waste in one go, with the reason "end of day".' onClose={onClose}>
      {msg && <div style={{ marginTop: 10, color: 'var(--grn)', fontWeight: 700, fontSize: 13 }}>{msg}</div>}
      {err && <div role="alert" style={{ marginTop: 10, color: 'var(--red)', fontWeight: 700, fontSize: 13 }}>{err}</div>}
      {!rows && !err && <div style={{ color: 'var(--t3)', marginTop: 12, ...mono }}>Loading…</div>}
      {rows && rows.length === 0 && <div className="sv-glass" style={{ ...card, color: 'var(--t3)', fontSize: 13 }}>No short life items today.</div>}
      {(rows || []).some((r) => r.batch_unread) && <div style={{ marginTop: 10, color: 'var(--orn)', fontSize: 12 }}>Batch sizes did not load, so Batch is not in the Unit lists. Close this and open it again to try again.</div>}
      {/* review fix: the packs or units did not load (manager-approve marks the rows): said, never a short Unit list with no words */}
      {!(rows || []).some((r) => r.batch_unread) && (rows || []).some((r) => r.units_unread || r.bridges_unread) && <div style={{ marginTop: 10, color: 'var(--orn)', fontSize: 12 }}>{(rows || []).some((r) => r.units_unread) ? 'The packs and batch sizes did not load, so Batch and the packs are not in the Unit lists.' : 'Some units did not load, so the Unit lists are short.'} Close this and open it again to try again.</div>}
      {(rows || []).map((r) => {
        const id = r.inventory_item_id;
        const choices = choicesBy[id]?.choices || [];
        const u = unitFor(id);
        const line = closeDownLines([r], typed, unitFor)[0] || null;
        const over = hold.over.find((o) => o.id === id);
        // review fix: every figure has its unit, in the Unit the line is set to ('2 batches, 768 fl oz')
        const came = (Number(r.made_today) || 0) + (Number(r.delivered_today) || 0);
        const item = u?.item || { baseUnit: r.unit };
        return (
          <div key={id} className="sv-glass" style={{ ...card, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 700 }}>{r.name}</div>
              <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>
                Made or delivered today {amountInUnit(came, u?.token, item)} · {amountInUnit(Number(r.on_hand) || 0, u?.token, item)} on hand
              </div>
              {line && u && u.token !== u.item?.baseUnit && !over && <div style={{ fontSize: 11, color: 'var(--t2)' }}>Takes {amountWords(line.qty_base, r.unit)} off stock</div>}
              {over && <div role="alert" style={{ fontSize: 12, color: 'var(--red)', fontWeight: 700 }}>{over.words}</div>}
            </div>
            <input type="number" inputMode="decimal" min="0" step="any" aria-label={`${r.name} left`} placeholder="Left" value={typed[id] ?? ''}
              onChange={(e) => typeLeft(id, e.target.value)} style={{ ...box, width: 90, textAlign: 'right' }} />
            {choices.length > 1 && (
              <select aria-label={`${r.name} unit`} value={u?.token || ''} onChange={(e) => pickUnit(id, e.target.value)} style={{ ...box, width: 'auto' }}>
                {choices.map((c) => <option key={c.token} value={c.token}>{c.label}</option>)}
              </select>
            )}
          </div>
        );
      })}
      {ask && (
        <div className="sv-glass" style={{ ...card, border: '1px solid var(--orn)' }}>
          <div style={{ fontSize: 13, fontWeight: 800 }}>Manager PIN</div>
          <div style={{ fontSize: 12, color: 'var(--t2)', marginTop: 4 }}>{ask.words || 'This needs a manager PIN.'}</div>
          {ask.kind !== 'locked' && (
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <input value={managerPin} type="password" inputMode="numeric" placeholder="PIN" aria-label="Manager PIN"
                onChange={(e) => setManagerPin(e.target.value.replace(/\D/g, '').slice(0, 6))} style={{ ...box, width: 140, fontFamily: 'var(--font-mono)' }} />
              <button type="button" disabled={busy || managerPin.length < 4} onClick={() => book(managerPin)} className="sv-glass" style={btn('var(--grn)', !busy && managerPin.length >= 4)}>Approve</button>
            </div>
          )}
        </div>
      )}
      {/* just above the button the thumb is on: the held lines, or why a tap inside the gap booked nothing */}
      {rows && rows.length > 0 && confirming && (
        <div role="alert" style={{ marginTop: 12, color: 'var(--red)', fontWeight: 700, fontSize: 13 }}>{waitKey === hold.key ? holdWaitWords('book') : closeDownHeldWords(hold.over.length)}</div>
      )}
      {rows && rows.length > 0 && (
        <button type="button" disabled={busy} onClick={() => book()} className="sv-glass" style={{ ...btn('var(--red)', !busy), width: '100%', marginTop: 12 }}>{busy ? 'Booking…' : buttonWords}</button>
      )}
    </SheetFrame>
  );
}

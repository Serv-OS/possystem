// src/backoffice/sections/stock/FreshCloseDown.jsx
//
// MULTI SITE STOCK (v5.11.96, Drop 3, contract 3.3 and 4.3, map J6): the End of day fresh close
// down. Today's short life items at the site (made today or delivered today, use by today), what is
// left typed per line, and ONE stock_record_waste call books every line as waste with the reason
// 'End of day'. Nothing moves until Book as waste is pressed and the database answers. Over the
// company's limit the database asks for a manager PIN and the same call is sent again with it.
//
// Waste by batch (14 Dec 2026): each line has the item's own Unit choice (lib/stock/wasteUnits.js),
// 'Batch (384 fl oz)' at the top of the list for an item made in house, so half a tub left can be
// typed 0.5 Batch, not 192 fl oz. The amount is turned into the base unit here, before
// logCloseDownWaste, and the line says what that is. A line typed in the base unit books exactly what
// it booked before.
// Wastage hands in unitItemOf (the item's packs, unit bridges and batch) and the site's currency; a
// line whose item it does not know asks in the base unit, as before. Every company opens it, one
// site or many.
// Review fixes (14 Dec 2026), so a figure typed the way it always was can never book hundreds of
// times too much:
//   * 'Made or delivered today' and 'On hand' are said in the Unit the line is set to ('2 batches,
//     768 fl oz'), so the figures beside the box are in the box's unit.
//   * A line's Unit is fixed the moment a figure is typed on it: Wastage reading its items late never
//     turns 100 fl oz into 100 batches. (Wastage also keeps End of day shut until it has read them.)
//   * A line in a unit other than the base unit that takes off more than is there (on hand, or what
//     came in today) is said in red on the line, and Book as waste books it only when pressed again
//     (lib/stock/wasteUnits.js closeDownHold). A line in the base unit is never held.
//   * When the batch sizes did not load, the sheet says so (Batch is then not in the Unit lists).
// Review fixes, round 3 (14 Dec 2026):
//   * Every line starts on the base unit, the unit the sheet always asked in (wasteUnits.lineToken; for a
//     made item replaced on 15 Dec 2026, see below).
//     A cook typing what is left the way they always did ('5' dough balls, '2' lb) books exactly that,
//     never 5 batches or 2 bags. Batch and the packs are at the top of the Unit list, one tap away.
//   * With nothing on hand or in today, a line is held only when its figure reads like a base unit one,
//     and the words do not blame the Unit (wasteUnits.closeDownOverWords).
//   * Book anyway books only on a press at least 1.5 seconds after the one that held it
//     (wasteUnits.holdStep): a double click never books a held line.
// Review fixes, round 4 (14 Dec 2026):
//   * On the base unit the figures beside the box are said in the base unit itself ('2,500 g' beside a
//     box set to g, never '2.5 kg'; wasteUnits.amountInUnit), so '1' typed there is never meant as 1 kg.
//   * A press on Book anyway inside the 1.5 second gap says why nothing was booked (holdWaitWords).
//   * When Wastage could not read the stock items (itemsError) the sheet says Batch AND the packs are not
//     in the Unit lists; when only the batch sizes did not load (batchError), that Batch is not.
// Review fix, round 5 (15 Dec 2026): the words once lines are held are wasteUnits.closeDownHeldWords, the
// phone's words too (they point at the red lines, never at the Unit for every line). The same words as before.
// Peter's decision (15 Dec 2026, "A is better they might not know what the batch size is"): a line of an
// item made in house opens on 'Batch (384 fl oz)' again, a bought item's on its base unit as before
// (wasteUnits.lineToken, nothing fixed: startToken). A line's Unit is still fixed once a figure is typed.
// Book as waste says what comes off stock ('Book 1 Batch, 384 fl oz of Tomato sauce'; more lines: 'Book
// 3 lines as waste', each line saying its own amount; wasteUnits.closeDownButtonWords), and a line that
// takes off more than is there still needs a second press.
// Review fix, round 6 (15 Dec 2026): with more lines, Book names every line not in its base unit ('Book 2
// lines: 3 Batches, 360 each of Dough ball; and 1 more line'), so a line made today covers is never booked
// unseen; the button wraps when it is long. Units go by the name the Unit list shows ('pint (UK)').

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { stockApi } from '../../../lib/stock/stockApi';
import { logCloseDownWaste } from '../../../lib/stock/waste';
import ManagerPinPrompt from '../../../components/ManagerPinPrompt';
import { Sheet, Btn, uiSv as ui, TableWrap, Th, Td, ErrorLine, EmptyLine } from './stockUi';
import { wasteUnitChoices, lineToken, closeDownButtonWords, amountWords, amountInUnit, spokenUnit, closeDownWasteLines, closeDownHold, holdStep, holdWaitWords, closeDownHeldWords, armedFor } from '../../../lib/stock/wasteUnits';
import { activeWord } from '../../../lib/venueWords.js';   // 5.12.314: UK and US words

const r3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;

export default function FreshCloseDown({ siteId, onDone, onClose, unitItemOf = null, currency = null, batchError = false, itemsError = false }) {
  const showToast = useStore((s) => s.showToast);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [left, setLeft] = useState({});        // inventory_item_id -> typed text
  const [unitOf, setUnitOf] = useState({});    // inventory_item_id -> the Unit picked (a wasteUnits token)
  const [busy, setBusy] = useState(false);
  const [pinAsk, setPinAsk] = useState(null);
  const [armed, setArmed] = useState(null);     // { key, at }: the held lines the person pressed Book on once, and when

  useEffect(() => {
    let live = true;
    stockApi.freshCloseDownList(siteId).then((r) => {
      if (!live) return;
      if (r.error) { setError(r.error); setRows([]); return; }
      setRows(Array.isArray(r.data) ? r.data : Array.isArray(r.data?.rows) ? r.data.rows : []);
    });
    return () => { live = false; };
  }, [siteId]);

  // waste by batch: each line's Unit choices (the item's own; the base unit alone when it is not known)
  const choicesBy = useMemo(() => {
    const out = {};
    for (const r of rows || []) {
      const item = (unitItemOf && unitItemOf(r.inventory_item_id)) || { baseUnit: r.unit || 'each', formats: [], itemConversions: [], batch: null };
      out[r.inventory_item_id] = { item, choices: wasteUnitChoices(item, { currency }) };
    }
    return out;
  }, [rows, unitItemOf, currency]);
  // the Unit of a line: the one picked or fixed when a figure was typed; else where the item opens (Batch
  // for an item made in house, the base unit for a bought one). A fixed Unit the list no longer holds
  // falls back to the base unit.
  const tokenOf = useCallback((id) => lineToken(choicesBy[id]?.choices || [], unitOf[id], choicesBy[id]?.item?.baseUnit), [choicesBy, unitOf]);
  const lines = useMemo(() => closeDownWasteLines(rows, left, (id) => ({ item: choicesBy[id]?.item, token: tokenOf(id) })), [rows, left, choicesBy, tokenOf]);
  // lines that take off more than is there, in a unit other than the base unit: held for a second press
  const hold = useMemo(() => closeDownHold(rows, (id) => {
    const l = lines.find((x) => x.inventoryItemId === id);
    return l ? { token: l.unitToken, qtyBase: l.qtyBase, qty: l.qty } : null;
  }), [rows, lines]);
  const confirming = hold.over.length > 0 && armedFor(armed, hold.key);
  // Book as waste says what comes off stock: 'Book 1 Batch, 384 fl oz of Tomato sauce', 'Book 3 lines as waste';
  // more lines name every line not in its base unit ('Book 2 lines: 3 Batches, 360 each of Dough ball; and 1 more line')
  const buttonWords = closeDownButtonWords(lines.map((l) => ({ qty: l.qty, token: l.unitToken, item: choicesBy[l.inventoryItemId]?.item, choices: choicesBy[l.inventoryItemId]?.choices, name: l.name })), confirming);
  // a figure typed fixes the line's Unit as it shows now (a late read of the items never changes it)
  const typeLeft = (id, text) => {
    setLeft((m) => ({ ...m, [id]: text }));
    const now = tokenOf(id);
    if (now) setUnitOf((m) => (m[id] ? m : { ...m, [id]: now }));
  };

  const book = async (pin = null) => {
    if (!lines.length) { showToast?.('Type what is left on at least one line.', 'error'); return; }
    const step = holdStep(armed, hold.over.length ? hold.key : null);
    if (step === 'arm') {
      setArmed({ key: hold.key, at: Date.now() });
      showToast?.(closeDownHeldWords(hold.over.length), 'error');   // the phone says the same words by its button
      return;
    }
    if (step === 'wait') { showToast?.(holdWaitWords('book'), 'info'); return; }   // a double click never books a held line, and says why
    setBusy(true);
    const res = await logCloseDownWaste({ lines, pin }, siteId);
    setBusy(false);
    if (res.pin) { setPinAsk({ words: res.error?.message || '', error: res.pin === 'needed' ? null : res.error?.message || null }); return; }
    setPinAsk(null);
    if (res.error) { showToast?.(res.error.message, 'error'); return; }
    if (res.training) { showToast?.('Training mode: waste not recorded', 'info'); onDone?.(); return; }
    showToast?.(`Booked ${res.count} item${res.count === 1 ? '' : 's'} as waste.`, 'success');
    onDone?.();
  };

  const dirty = Object.values(left).some((v) => String(v ?? '').trim() !== '');
  return (
    <Sheet title="End of day fresh close down" sub='Type what is left. It is booked as waste in one go, with the reason "end of day".' width={640} onClose={onClose} dirty={dirty && !busy}
      footer={<>
        <span style={{ fontSize:16, color: confirming ? 'var(--red)' : 'var(--t3)', marginRight: 'auto' }}>
          {confirming ? `${hold.over.length === 1 ? '1 line takes' : `${hold.over.length} lines take`} off more than is there. Book anyway?` : `${lines.length} of ${(rows || []).length} lines to book`}
        </span>
        <Btn onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn kind="primary" onClick={() => book(null)} disabled={busy || !lines.length} style={{ whiteSpace: 'normal', textAlign: 'left', maxWidth: 380 }}>{busy ? 'Booking...' : buttonWords}</Btn>
      </>}>
      <ErrorLine error={error} />
      {/* review fix, round 4: the stock items not loading takes the packs out too, so the words say so */}
      {itemsError ? <div style={{ fontSize:16, color: 'var(--amber, #e8a020)', marginBottom: 10 }}>The stock items did not load, so Batch and the packs are not in the Unit lists. Close this and open {activeWord('Wastage')} again to try again.</div>
        : batchError && <div style={{ fontSize:16, color: 'var(--amber, #e8a020)', marginBottom: 10 }}>Batch sizes did not load, so Batch is not in the Unit lists. Close this and open {activeWord('Wastage')} again to try again.</div>}
      {rows === null && <div style={{ fontSize:16, color: 'var(--t3)' }}>Loading…</div>}
      {rows && rows.length === 0 && !error && <EmptyLine>No short life items made or delivered here today.</EmptyLine>}
      {rows && rows.length > 0 && (
        <TableWrap minWidth={560}>
          <thead><tr><Th>Item</Th><Th right>Made or delivered today</Th><Th right>On hand</Th><Th right>Left</Th><Th>Unit</Th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const id = r.inventory_item_id;
              const came = r3((Number(r.made_today) || 0) + (Number(r.delivered_today) || 0));
              const choices = choicesBy[id]?.choices || [];
              const item = choicesBy[id]?.item;
              const token = tokenOf(id);
              const line = lines.find((l) => l.inventoryItemId === id);
              const over = hold.over.find((o) => o.id === id);
              return (
                <tr key={id}>
                  <Td strong>{r.name}</Td>
                  {/* review fix: the figures beside the box are in the box's Unit ('2 batches, 768 fl oz') */}
                  <Td right num grey={!came}>{came ? amountInUnit(came, token, item) : 'none'}</Td>
                  <Td right num>{amountInUnit(r3(r.on_hand), token, item)}</Td>
                  <Td right>
                    <input type="number" min="0" step="any" inputMode="decimal" aria-label={`Left: ${r.name}`} value={left[id] ?? ''}
                      onChange={(e) => typeLeft(id, e.target.value)}
                      style={{ ...ui.input, width: 90, textAlign: 'right' }} />
                  </Td>
                  <Td>
                    {choices.length > 1 ? (
                      <select aria-label={`Unit: ${r.name}`} value={token || ''} onChange={(e) => setUnitOf((m) => ({ ...m, [id]: e.target.value }))} style={{ ...ui.input, width: 'auto' }}>
                        {choices.map((c) => <option key={c.token} value={c.token}>{c.label}</option>)}
                      </select>
                    ) : <span style={{ fontSize:15, color: 'var(--t3)' }}>{spokenUnit(r.unit)}</span>}
                    {line && line.unitToken !== r.unit && !over && <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 4 }}>{amountWords(line.qtyBase, r.unit)} off stock</div>}
                    {over && <div role="alert" style={{ fontSize:15, color: 'var(--red)', fontWeight: 700, marginTop: 4, maxWidth: 260 }}>{over.words}</div>}
                  </Td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      )}
      {pinAsk && <ManagerPinPrompt words={pinAsk.words} error={pinAsk.error} busy={busy} onCancel={() => setPinAsk(null)} onPin={(pin) => book(pin)} />}
    </Sheet>
  );
}

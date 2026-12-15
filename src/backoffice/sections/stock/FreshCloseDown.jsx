// src/backoffice/sections/stock/FreshCloseDown.jsx
//
// MULTI SITE STOCK (v5.11.96, Drop 3, contract 3.3 and 4.3, map J6): the End of day fresh close
// down. Today's short life items at the site (made today or delivered today, use by today), what is
// left typed per line, and ONE stock_record_waste call books every line as waste with the reason
// 'End of day'. Nothing moves until Book as waste is pressed and the database answers. Over the
// company's limit the database asks for a manager PIN and the same call is sent again with it.
//
// Waste by batch (14 Dec 2026): each line has the item's own Unit choice (lib/stock/wasteUnits.js),
// 'Batch (384 fl oz)' first for an item made in house, so half a tub left is typed 0.5 Batch, not
// 192 fl oz. The amount is turned into the base unit here, before logCloseDownWaste, and the line
// says what that is. A line typed in the base unit books exactly what it booked before.
// Wastage hands in unitItemOf (the item's packs, unit bridges and batch) and the site's currency; a
// line whose item it does not know asks in the base unit, as before. Every company opens it, one
// site or many.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { stockApi } from '../../../lib/stock/stockApi';
import { logCloseDownWaste } from '../../../lib/stock/waste';
import ManagerPinPrompt from '../../../components/ManagerPinPrompt';
import { Sheet, Btn, uiSv as ui, TableWrap, Th, Td, ErrorLine, EmptyLine } from './stockUi';
import { wasteUnitChoices, bestWasteToken, wasteChoiceOf, amountWords, spokenUnit, closeDownWasteLines } from '../../../lib/stock/wasteUnits';

const r3 = (v) => Math.round((Number(v) || 0) * 1000) / 1000;

export default function FreshCloseDown({ siteId, onDone, onClose, unitItemOf = null, currency = null }) {
  const showToast = useStore((s) => s.showToast);
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [left, setLeft] = useState({});        // inventory_item_id -> typed text
  const [unitOf, setUnitOf] = useState({});    // inventory_item_id -> the Unit picked (a wasteUnits token)
  const [busy, setBusy] = useState(false);
  const [pinAsk, setPinAsk] = useState(null);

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
  const tokenOf = useCallback((id) => {
    const c = choicesBy[id]?.choices || [];
    return wasteChoiceOf(c, unitOf[id]) ? unitOf[id] : bestWasteToken(c);
  }, [choicesBy, unitOf]);
  const lines = useMemo(() => closeDownWasteLines(rows, left, (id) => ({ item: choicesBy[id]?.item, token: tokenOf(id) })), [rows, left, choicesBy, tokenOf]);

  const book = async (pin = null) => {
    if (!lines.length) { showToast?.('Type what is left on at least one line.', 'error'); return; }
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
        <span style={{ fontSize:16, color: 'var(--t3)', marginRight: 'auto' }}>{lines.length} of {(rows || []).length} lines to book</span>
        <Btn onClick={onClose} disabled={busy}>Cancel</Btn>
        <Btn kind="primary" onClick={() => book(null)} disabled={busy || !lines.length}>{busy ? 'Booking...' : 'Book as waste'}</Btn>
      </>}>
      <ErrorLine error={error} />
      {rows === null && <div style={{ fontSize:16, color: 'var(--t3)' }}>Loading…</div>}
      {rows && rows.length === 0 && !error && <EmptyLine>No short life items made or delivered here today.</EmptyLine>}
      {rows && rows.length > 0 && (
        <TableWrap minWidth={480}>
          <thead><tr><Th>Item</Th><Th right>Made or delivered today</Th><Th right>Left</Th><Th>Unit</Th></tr></thead>
          <tbody>
            {rows.map((r) => {
              const id = r.inventory_item_id;
              const came = r3((Number(r.made_today) || 0) + (Number(r.delivered_today) || 0));
              const choices = choicesBy[id]?.choices || [];
              const token = tokenOf(id);
              const line = lines.find((l) => l.inventoryItemId === id);
              return (
                <tr key={id}>
                  <Td strong>{r.name}</Td>
                  <Td right num grey={!came}>{came ? amountWords(came, r.unit) : 'none'}</Td>
                  <Td right>
                    <input type="number" min="0" step="any" inputMode="decimal" aria-label={`Left: ${r.name}`} value={left[id] ?? ''}
                      onChange={(e) => setLeft((m) => ({ ...m, [id]: e.target.value }))}
                      style={{ ...ui.input, width: 90, textAlign: 'right' }} />
                  </Td>
                  <Td>
                    {choices.length > 1 ? (
                      <select aria-label={`Unit: ${r.name}`} value={token || ''} onChange={(e) => setUnitOf((m) => ({ ...m, [id]: e.target.value }))} style={{ ...ui.input, width: 'auto' }}>
                        {choices.map((c) => <option key={c.token} value={c.token}>{c.label}</option>)}
                      </select>
                    ) : <span style={{ fontSize:15, color: 'var(--t3)' }}>{spokenUnit(r.unit)}</span>}
                    {line && line.unitToken !== r.unit && <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 4 }}>{amountWords(line.qtyBase, r.unit)} off stock</div>}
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

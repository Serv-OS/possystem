/**
 * Wastage — log waste against stock items (Inventory → Wastage). Slice 5.
 * Logging posts a WASTE movement (valued at cost) + an audit row. Requires the
 * wastage migration (20260622b_wastage.sql).
 *
 * Waste by batch (14 Dec 2026): the Unit list is the picked item's own (lib/stock/wasteUnits.js):
 * 'Batch (384 fl oz)' first for an item made in house, its packs ('Bag (5 lb)') first for a bought
 * one, then its base unit, the units of the same kind said at this site and its unit bridges. Only
 * units that convert for the item are listed. The line under the form says what comes off stock, and
 * the log says it beside every stock item row logged in another unit. The End of day fresh close down
 * is open to every company (it was multi site only), with the same Unit choice on each line.
 * Review fixes (14 Dec 2026): a waste in a unit other than the base unit that takes off more than is
 * on hand is said in red and logged only when Log waste is pressed again (wasteUnits.wasteOverWords);
 * End of day opens once the items and batch sizes are read (so a line's Unit never changes under a
 * typed figure), and is told when the batch sizes did not load; the log never says the same amount
 * twice ('2 kg', not '2 kg, 2 kg off stock').
 * Review fixes, round 3 (14 Dec 2026):
 *   - With none on hand, only a figure that reads like a base unit one is held, and the words do not
 *     blame the Unit (wasteUnits.wasteOverWords): 1 Batch at a site that does not book its batches
 *     logs at once.
 *   - Log anyway books only on a press at least 1.5 seconds after the one that held it
 *     (wasteUnits.holdStep): a double click never books a held waste.
 *   - Picking another item, or clearing it, clears the Qty: a figure typed for one item is never
 *     carried to the next in a much bigger Unit.
 *   - A Unit the list no longer holds (a batch size that did not load on a reload) falls back to the
 *     base unit, never to a pack (wasteUnits.lineToken, the End of day rule).
 * Review fixes, round 4 (14 Dec 2026):
 *   - A picked item starts on its base unit (for a made item, replaced on 15 Dec 2026: see below), the unit this form always asked in (wasteUnits.lineToken,
 *     the End of day rule): '5' typed for dough balls the way it always was books 5, never 5 batches
 *     (120 each), which the on hand hold cannot see when on hand covers it. Batch and the packs are at
 *     the top of the Unit list, one tap away.
 *   - A press on Log anyway inside the 1.5 second gap says why nothing was logged (holdWaitWords).
 *   - End of day is told apart when the stock items did not load (itemsError: no Batch and no packs)
 *     and when only the batch sizes did not load (batchError: no Batch).
 *   - The log says the amount once for 1 Batch or 1 pack ('1 Batch (384 fl oz)').
 * Peter's decision (15 Dec 2026, "A is better they might not know what the batch size is"): a picked
 * item made in house opens on 'Batch (384 fl oz)' again, so 1 typed wastes one whole tub; a bought item
 * opens on its base unit, as before (wasteUnits.startToken). Log waste always says what comes off stock
 * ('Log 1 Batch, 384 fl oz', 'Log 2 kg'; held: 'Log anyway: 200 Batches, 76,800 fl oz';
 * wasteUnits.wasteButtonWords), and more than is on hand still needs a second press.
 */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useStore } from '../../store';
import { getActiveLocationSync, getLocationId } from '../../lib/supabase';
import { getLocationConfig } from '../../lib/locationTime';
import { useSiteMoney } from './stock/useSiteCurrency';
import { fmtVenueDateTime, daysAgoYmd, venueRangeIso } from '../../lib/venueDate';
// waste by batch: the item's own Unit choices (batch, packs, base unit, same kind units, unit bridges)
import { wasteUnitChoices, lineToken, startToken, wasteButtonWords, wasteQtyBase, unitItemFromStock, amountWords, wasteQtyWords, wasteOverWords, holdStep, holdWaitWords, armedFor } from '../../lib/stock/wasteUnits';
import { fetchInventoryItems } from '../../lib/stock/data';
import PosWasteModal from '../../components/PosWasteModal';
import { logWaste, fetchWaste, fetchWasteLedger, fetchBatchYields, WASTE_REASONS } from '../../lib/stock/waste';
// v5.11.99 (Reports align): waste at cost is the stock ledger's figure (one source for every report)
import { wasteFromLedger } from '../../lib/stock/wasteLedger.js';
import { DEMO_NOTE } from '../../../supabase/functions/_shared/demoHistory.js';
import { countLiveStockItems } from '../../lib/stock/menuWaste';
import { useWasteReasons, startReason } from '../../lib/stock/wasteReasons'; // d3 multi
import { stockApi } from '../../lib/stock/stockApi'; // d3 multi
import ManagerPinPrompt from '../../components/ManagerPinPrompt'; // d3 multi
import FreshCloseDown from './stock/FreshCloseDown'; // d3 multi
import { useStockScope } from '../StockScope'; // d3 multi
import { activeWord } from '../../lib/venueWords.js';   // 5.12.313: UK and US words

const field = { width: '100%', background: 'var(--bg2)', color: 'var(--t1)', border: '1px solid var(--bdr)', borderRadius: 6, padding: '8px 10px', fontSize:16, outline: 'none', boxSizing: 'border-box' };
const lbl = { display: 'block', fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 5 };

// v5.11.89 (multi site stock Drop 1): siteId is the picker's site (the signed in venue for a one site company).
export default function Wastage({ siteId = null } = {}) {
  const showToast = useStore(s => s.showToast);
  // 5.12.57: this site's money (its own currency, not the signed in venue's), in place of the import.
  const { money, code: siteCurrency } = useSiteMoney(siteId);
  const { openReport, canOpenReports } = useStockScope();
  const [locId, setLocId] = useState(siteId || getActiveLocationSync());
  const [items, setItems] = useState([]);
  // waste by batch: what one batch of each made in house item is ({ [itemId]: { yieldQty, yieldUnit } });
  // a failed read is said under the form, never read as "no batches"
  const [batchYields, setBatchYields] = useState({});
  const [batchError, setBatchError] = useState(false);
  // 26 Sep 2026: a failed items read must not read as "no stock items are set up".
  const [itemsError, setItemsError] = useState(false);
  const [showProductWaste, setShowProductWaste] = useState(false);
  const [log, setLog] = useState([]);
  const [ledger, setLedger] = useState(null);   // v5.11.99: the window's WASTE movements (null: not read)
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [row, setRow] = useState({ item: null, qty: '', unit: 'each', reason: WASTE_REASONS[0], note: '' });
  const [busy, setBusy] = useState(false);
  const [venueTz, setVenueTz] = useState(null);
  // v5.11.96 (multi site stock Drop 3): the company's waste reasons, for one site and many (the standard list // d3 multi
  // before the database update), the manager PIN asked for only when the database says so (no limit is set // d3 multi
  // anywhere today), and the End of day fresh close down for a multi site company. // d3 multi
  const sc = useStockScope(); // d3 multi
  const { reasons } = useWasteReasons(locId, stockApi); // 5.12.317: every company, one site too
  const reasonNow = reasons.includes(row.reason) ? row.reason : startReason(reasons); // d3 multi
  const pinNow = useRef(null); // d3 multi
  const [pinAsk, setPinAsk] = useState(null); // d3 multi
  const [closeDown, setCloseDown] = useState(false); // d3 multi

  const reload = useCallback(async () => {
    const loc = locId || getActiveLocationSync() || await getLocationId().catch(() => null);
    if (loc && loc !== locId) setLocId(loc);
    // v5.11.65: "last 30 days" starts at the venue's business day 30 days back, not the device's midnight
    const cfg = await getLocationConfig(loc).catch(() => null);
    const tz = cfg?.timezone || null; setVenueTz(tz);
    const since = venueRangeIso(daysAgoYmd(30, tz), daysAgoYmd(0, tz), tz, cfg?.businessDayStart)?.fromIso || new Date(Date.now() - 30 * 86400000).toISOString();
    let got;
    try {
      got = await Promise.all([fetchInventoryItems(loc), fetchWaste(since, null, loc), fetchWasteLedger(since, null, loc), fetchBatchYields(loc)]);
    } catch {
      // a read that threw is a failed read: End of day opens (base units), never stays shut on Loading
      setItemsError(true); setBatchError(true); setLoading(false);
      return;
    }
    const [its, { data: w } = {}, mv, by] = got;
    setItems(its?.data || []); setItemsError(!!its?.error); setLog(w || []); setLedger(mv?.error ? null : (mv?.data || [])); setLoading(false);
    setBatchYields(by?.data || {}); setBatchError(!!by?.error);
  }, [locId]);
  // load once on open (the same lint note as BatchesSite: reload sets state after its reads answer)
  // eslint-disable-next-line react-hooks/set-state-in-effect, react-hooks/exhaustive-deps
  useEffect(() => { reload(); }, []);

  const matches = useMemo(() => {
    const s = q.trim().toLowerCase();
    if (!s) return [];
    return items.filter(i => !i.archivedAt && i.name.toLowerCase().includes(s)).slice(0, 8);
  }, [q, items]);
  // v5.11.99 (Reports align): every row's cost and the total are the stock ledger's (the figure Daily
  // trading, Stock and GP and the Owner app show), demo history left out. A row with no movement
  // behind it (nothing came off stock) costs nothing. A failed ledger read shows no total, never a guess.
  const wl = useMemo(() => wasteFromLedger({ events: log, movements: ledger || [] }), [log, ledger]);
  const shown = wl.rows;
  const total = ledger == null ? null : wl.total;
  const lostSaleTotal = useMemo(() => shown.reduce((s, w) => s + (w.saleValue || 0), 0), [shown]);

  // waste by batch: the picked item's Unit choices, best first; the unit shown is always one of them
  const itemsById = useMemo(() => Object.fromEntries(items.map(i => [i.id, i])), [items]);
  const unitItemOf = useCallback((id) => (itemsById[id] ? unitItemFromStock(itemsById[id], batchYields) : null), [itemsById, batchYields]);
  const choicesOf = useCallback((it) => wasteUnitChoices(unitItemFromStock(it, batchYields), { currency: siteCurrency }), [batchYields, siteCurrency]);
  const choices = useMemo(() => (row.item ? choicesOf(row.item) : []), [row.item, choicesOf]);
  // the Unit picked; one the list no longer holds (a reload whose batch read failed) falls back to the
  // base unit, never to a pack (the End of day rule)
  const unitNow = row.item ? lineToken(choices, row.unit, row.item.baseUnit) : row.unit;
  const off = useMemo(() => {
    if (!row.item || !(Number(row.qty) > 0)) return null;
    try {
      const base = wasteQtyBase(Number(row.qty), unitNow, unitItemFromStock(row.item, batchYields));
      return {
        base, words: amountWords(base, row.item.baseUnit), cost: row.item.currentCost == null ? null : Math.round(base * row.item.currentCost * 100) / 100,
        // review fix: more than is on hand, in a unit other than the base unit, is held for a second press
        over: wasteOverWords({ name: row.item.name, qty: Number(row.qty), qtyBase: base, onHand: row.item.onHand, token: unitNow, baseUnit: row.item.baseUnit }),
      };
    } catch { return null; }
  }, [row.item, row.qty, unitNow, batchYields]);
  const [armed, setArmed] = useState(null);   // { key, at }: the held waste the person pressed Log waste on once, and when
  const armKey = row.item && off?.over ? `${row.item.id}|${unitNow}|${off.base}` : null;
  const confirming = armedFor(armed, armKey);
  // the log's quantity: as typed, then what came off stock when that reads differently
  const qtyCell = (w) => wasteQtyWords(w, w.inventoryItemId ? itemsById[w.inventoryItemId]?.baseUnit : null, { currency: siteCurrency });
  // review fix: a new item starts with an empty Qty, so a figure typed for the last item is never read in this one's Unit.
  // 15 Dec 2026 (Peter): an item made in house opens on Batch, a bought one on its base unit (startToken); the Unit
  // is then fixed, and Log waste says what comes off stock
  const pick = (it) => { setRow(r => ({ ...r, item: it, qty: '', unit: startToken(choicesOf(it), it.baseUnit) || it.baseUnit })); setQ(''); setArmed(null); };
  // the main button says what comes off stock: 'Log 1 Batch, 384 fl oz' (held: 'Log anyway: ...'); no figure: 'Log waste'
  const buttonWords = row.item ? wasteButtonWords({ verb: 'log', qty: row.qty, token: unitNow, item: unitItemFromStock(row.item, batchYields), confirming, choices: choicesOf(row.item) }) : 'Log waste';
  const submit = async () => {
    if (!row.item) { showToast?.('Pick an item', 'error'); return; }
    if (!(Number(row.qty) > 0)) { showToast?.('Enter a quantity', 'error'); return; }
    const step = holdStep(armed, armKey);
    if (step === 'arm') { setArmed({ key: armKey, at: Date.now() }); showToast?.(`${off.over} Press Log anyway to log it.`, 'error'); return; }
    if (step === 'wait') { showToast?.(holdWaitWords('log'), 'info'); return; }   // a double click never books a held waste, and says why
    setBusy(true);
    const { error, training, pin: pinState } = await logWaste({ inventoryItemId: row.item.id, qty: row.qty, unit: unitNow, reason: reasonNow, note: row.note, pin: pinNow.current }, locId);
    setBusy(false);
    pinNow.current = null; // d3 multi
    if (pinState) { setPinAsk({ words: error?.message || '', error: pinState === 'needed' ? null : error?.message || null }); return; } // d3 multi
    setPinAsk(null); // d3 multi
    if (error) { showToast?.(error.message, 'error'); return; }
    // 26 Sep 2026: on a Training Mode device logWaste writes nothing; never say "Waste logged".
    showToast?.(training ? 'Training mode: waste not recorded' : 'Waste logged', training ? 'info' : 'success');
    setRow({ item: null, qty: '', unit: 'each', reason: startReason(reasons), note: '' }); setArmed(null);
    await reload();
  };

  return (
    <div style={{ height: '100%', overflowY: 'auto', background: 'var(--bg0)', padding: '28px 32px 48px', boxSizing: 'border-box' }}>
      <div className="sv-hello"><div style={{ minWidth: 0 }}>
        <div className="sv-where">Inventory</div>
        <h1 className="sv-h1">{activeWord('Wastage')}</h1>
        <p className="sv-sub">Record spoilage, breakage and over production. It comes off stock, is valued at cost, and counts as explained loss, so it never shows up as a mystery in The Gap.</p>
      </div>
      {/* v5.11.92 (Drop 4a, contract 2.4): the link to the waste report, for every company that can open Stock and GP (5.12.318: one site too). */}
      {canOpenReports && locId && (
        <button type="button" onClick={() => openReport({ report: 'stock_waste', sites: { kind: 'sites', ids: [locId] }, period: 'last-week' })}
          style={{ minHeight: 48, padding: '0 20px', borderRadius: 12, background: 'transparent', border: '1px solid var(--bdr2)', color: 'var(--acc)', fontSize:17, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>See the report</button>
      )}
      </div>

      {/* Log form */}
      <div style={{ background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 12, padding: 18, marginBottom: 24 }}>
        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 12 }}>
          <div style={{ fontSize:17, fontWeight: 700, color: 'var(--t1)', marginRight: 'auto' }}>Log waste</div>
          {/* v5.5.927: BO could only waste STOCK items. Wasting a SELLING item (a dropped
              burger) goes through the same modal the POS uses — recipe explosion deducts
              the patty, records cost AND the lost sale. One behaviour everywhere. */}
          <button onClick={() => setShowProductWaste(true)} style={{ padding: '7px 13px', borderRadius: 8, background: 'var(--bg2)', border: '1px solid var(--bdr)', color: 'var(--t1)', fontSize:17, fontWeight: 600, cursor: 'pointer' }}>
            Waste a menu item…
          </button>
          {/* waste by batch: the End of day fresh close down is for every company, one site or many (it was multi site only) */}
          {/* review fix: shut until the items and batch sizes are read, so a line's Unit never changes under a typed figure */}
          <button onClick={() => setCloseDown(true)} disabled={loading} title={loading ? 'Loading the stock items' : undefined} style={{ marginLeft: 8, padding: '7px 13px', borderRadius: 8, background: 'var(--bg2)', border: '1px solid var(--bdr)', color: 'var(--t1)', fontSize:17, fontWeight: 600, cursor: loading ? 'default' : 'pointer', opacity: loading ? 0.5 : 1 }}>End of day</button>
        </div>
        {!row.item ? (
          // 26 Sep 2026, Peter: "should be able to waste without stock". With no stock items
          // the search box below could never match anything; point at the product path instead.
          // Only when the read succeeded: a failed read keeps the search box, never this line.
          // Archived items do not count: the search below never offers them either.
          !loading && !itemsError && countLiveStockItems(items) === 0 ? (
            <div style={{ fontSize:16, color: 'var(--t3)', lineHeight: 1.5 }}>No stock items are set up, so waste is recorded by menu item: tap <b>Waste a menu item…</b> above. Each record keeps the product, how many, the reason, a note and the lost sale. Add stock items to waste raw stock too.</div>
          ) : (
            <div style={{ position: 'relative', maxWidth: 360 }}>
              <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search a stock item…" style={field} />
              {matches.length > 0 && (
                <div style={{ position: 'absolute', zIndex: 5, left: 0, right: 0, background: 'var(--bg2)', border: '1px solid var(--bdr)', borderRadius: 8, marginTop: 4, overflow: 'hidden', boxShadow: '0 10px 30px rgba(0,0,0,0.3)' }}>
                  {matches.map(i => <div key={i.id} onClick={() => pick(i)} style={{ padding: '9px 12px', cursor: 'pointer', fontSize:16, color: 'var(--t1)' }}>{i.name}</div>)}
                </div>
              )}
            </div>
          )
        ) : (
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ minWidth: 160 }}><label style={lbl}>Item</label><div style={{ ...field, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>{row.item.name}<button onClick={() => { setRow(r => ({ ...r, item: null, qty: '' })); setArmed(null); }} style={{ background: 'transparent', border: 0, color: 'var(--t3)', cursor: 'pointer' }}>×</button></div></div>
            <div><label style={lbl}>Qty</label><input type="number" min="0" step="any" value={row.qty} onChange={e => setRow(r => ({ ...r, qty: e.target.value }))} style={{ ...field, width: 90 }} /></div>
            <div><label style={lbl}>Unit</label>
              {/* waste by batch: the item's own units, best first; each says what 1 of it is ('Batch (384 fl oz)', 'Bag (5 lb)') */}
              <select value={unitNow} onChange={e => setRow(r => ({ ...r, unit: e.target.value }))} style={{ ...field, width: 'auto', minWidth: 120 }}>
                {choices.map(c => <option key={c.token} value={c.token}>{c.label}</option>)}
              </select>
            </div>
            <div><label style={lbl}>Reason</label>
              <select value={reasonNow} onChange={e => setRow(r => ({ ...r, reason: e.target.value }))} style={{ ...field, width: 160 }}>
                {reasons.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>
            <div style={{ flex: 1, minWidth: 140 }}><label style={lbl}>Note</label><input value={row.note} onChange={e => setRow(r => ({ ...r, note: e.target.value }))} style={field} placeholder="optional" /></div>
            <button onClick={submit} disabled={busy} style={{ padding: '9px 18px', borderRadius: 8, background: confirming ? 'var(--red, #ef4444)' : 'var(--acc)', color: '#fff', border: 0, fontSize:17, fontWeight: 700, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>{buttonWords}</button>
          </div>
        )}
        {row.item && off && <div style={{ fontSize:16, color: 'var(--t2)', marginTop: 10 }}>Takes {off.words} of {row.item.name} off stock{off.cost != null ? `, ${money(off.cost)} at cost` : ''}.</div>}
        {row.item && off?.over && <div role="alert" style={{ fontSize:16, color: 'var(--red, #ef4444)', fontWeight: 700, marginTop: 6 }}>{off.over}{confirming ? ' Press Log anyway to log it.' : ''}</div>}
        {row.item && row.item.kind !== 'PURCHASED' && batchError && <div style={{ fontSize:16, color: 'var(--amber, #e8a020)', marginTop: 8 }}>Batch sizes did not load, so Batch is not in the Unit list. Open {activeWord('Wastage')} again to try again.</div>}
      </div>

      {/* Log */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
        <div style={{ fontSize:17, fontWeight: 700, color: 'var(--t1)' }}>Last 30 days</div>
        <div style={{ fontSize:17, color: 'var(--t1)' }}>Waste at cost: <b style={{ color: 'var(--red, #ef4444)' }}>{total == null ? 'not read' : money(total)}</b>{lostSaleTotal > 0 && <span> · lost sales: <b style={{ color: 'var(--red, #ef4444)' }}>{money(lostSaleTotal)}</b></span>}</div>
      </div>
      <div style={{ fontSize:15, color: 'var(--t4)', marginBottom: 8 }}>Valued from the stock ledger, the same figure as Daily trading and Stock and GP. A row that took nothing off stock costs nothing.{wl.demoLeft > 0 ? ` ${DEMO_NOTE}.` : ''}</div>
      {loading && <div style={{ fontSize:15, color: 'var(--t3)' }}>Loading…</div>}
      {!loading && shown.length === 0 && <div style={{ fontSize:15, color: 'var(--t3)' }}>No waste logged yet.</div>}
      {shown.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize:16 }}>
          <thead><tr style={{ color: 'var(--t3)', textAlign: 'left' }}>{['Date', 'Item', 'Qty', 'Reason', 'Cost', 'Lost sale', 'Note'].map(h => <th key={h} style={{ padding: '6px 8px', borderBottom: '1px solid var(--bdr)', fontWeight: 600 }}>{h}</th>)}</tr></thead>
          <tbody>{shown.map(w => (
            <tr key={w.id} style={{ color: 'var(--t1)' }}>
              <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--bg2)', color: 'var(--t3)' }}>{fmtVenueDateTime(w.occurredAt, venueTz)}</td>
              <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--bg2)' }}>{w.itemName}</td>
              <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--bg2)' }}>{qtyCell(w)}</td>
              <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--bg2)', color: 'var(--t3)' }}>{w.reason}</td>
              <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--bg2)' }} title={w.onLedger ? undefined : 'Nothing came off stock'}>{ledger == null ? (w.costValue == null ? '—' : money(w.costValue)) : w.ledgerCost == null ? '—' : money(w.ledgerCost)}</td>
              <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--bg2)', color: 'var(--t3)' }}>{w.saleValue == null ? '—' : money(w.saleValue)}</td>
              <td style={{ padding: '6px 8px', borderBottom: '1px solid var(--bg2)', color: 'var(--t3)' }}>{w.note || ''}</td>
            </tr>
          ))}</tbody>
        </table>
      )}
      <PosWasteModal open={showProductWaste} onClose={() => { setShowProductWaste(false); reload(); }} locationId={locId} showToast={showToast} stockItems={false} />
      {pinAsk && <ManagerPinPrompt words={pinAsk.words} error={pinAsk.error} busy={busy} onCancel={() => setPinAsk(null)} onPin={(pin) => { pinNow.current = pin; submit(); }} />}{/* d3 multi */}
      {/* review fix: the sheet is told when the items did not load (no Batch, no packs) or only the batch sizes (no Batch) */}
      {closeDown && <FreshCloseDown siteId={locId} unitItemOf={unitItemOf} currency={siteCurrency} batchError={batchError} itemsError={itemsError} onClose={() => setCloseDown(false)} onDone={() => { setCloseDown(false); reload(); }} />}{/* d3 multi */}
    </div>
  );
}

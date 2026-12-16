/**
 * PosWasteModal — staff-facing waste logging at the till, by MENU item.
 *
 * Staff search EVERY selling item they know ("Pint of Lager", "Cheeseburger",
 * sold-alone extras), pick what got spilled / dropped / binned, and the system
 * works out the stock it uses from the recipe and takes it off at cost. Each
 * ingredient posts a WASTE movement + waste_events row via logWaste — so it shows
 * in Wastage, The Gap and theoretical COGS, exactly like the Back Office screen.
 *
 * Raw-ingredient waste (a dropped keg, a damaged case) is still done from
 * Back Office → Wastage; this till tool is deliberately menu-first.
 *
 * 26 Sep 2026, Peter: "people still like to waste things and should be able to without
 * stock". A venue with no stock items and no recipes used to see only a message here.
 * Now the menu always lists and, at a venue with no stock, a product with no recipe records
 * as a product waste (qty, reason, note, lost sale; nothing comes off stock because there is
 * none). A failed stock read blocks the record rather than guessing.
 *
 * v5.11.79 (multi site stock plan, Phase 0, 4.7 and 11.5 item 8):
 *   - NEVER refused. A product with no recipe (or a recipe that takes nothing off) is recorded by
 *     product with the lost sale and tagged "No recipe: stock not taken off", at a venue with stock
 *     too, so the day a venue gets its first stock item till waste keeps working.
 *   - The till no longer reads the whole recipe book and item list to log one waste. It reads which
 *     products have a recipe (one paged read of the links) and asks the database for the one product
 *     picked (stock_record_waste, preview). Recording is one database call that explodes that product
 *     and writes the waste row (with the product id) and its stock movements together.
 *
 * v5.11.92 (the drainer release, 20261023a): the old fallback is gone. Dish waste always goes
 * through the database (stock_record_waste), the one stock rule every channel uses. If that call is
 * missing the screen says "Stock data did not load, close and try again" and Record is disabled,
 * exactly as for any failed read; the till never works the stock out from its own recipe copy.
 *
 * Waste by batch (14 Dec 2026, Peter: "waste 1 x whatever the batch is"): at a venue that runs stock
 * the pop up has a second path, Stock item, beside Menu item. Staff pick the stock item (a tub of
 * sauce made here), how much and the Unit: the item's own list from lib/stock/wasteUnits.js, Batch
 * first in the list for an item made in house ('Batch (384 fl oz)'), the pack people count in first
 * for a bought one. It records through logWaste (lib/stock/waste.js), the Back Office Wastage writer, which works
 * the amount out again from the database and posts the waste in one database call: the Training
 * Mode gate and the manager PIN answer work as for menu waste. The menu path is unchanged. Back
 * Office Wastage opens this pop up with stockItems={false}: its own form wastes stock items.
 * Review fix (14 Dec 2026): a stock item waste in a unit other than the base unit that takes off more
 * than is on hand is said in red, and Record waste records it only when pressed again
 * (wasteUnits.wasteOverWords), so 200 typed as fl oz on a Batch is never 200 tubs by mistake.
 * Review fixes, round 3 (14 Dec 2026): with none on hand only a figure that reads like a base unit one
 * is held, and the words do not blame the Unit; Record anyway records only on a press at least 1.5
 * seconds after the one that held it (wasteUnits.holdStep), so a double tap never records a held
 * waste; the logged message says the amount once when it reads the same ('Waste logged: 2 kg of
 * Flour.'); a failed stock item read says only that it did not load, never 'No stock items found.'.
 * Review fixes, round 4 (14 Dec 2026), the Stock item path only (for a made item replaced on 15 Dec 2026,
 * see below): the Unit starts on the item's base unit
 * (wasteUnits.lineToken, the rule of every waste screen), so one tap never records a whole batch or
 * case and '5' typed for dough balls is never 5 batches; Batch and the packs are at the top of the Unit
 * list, one tap away. A tap on Record anyway inside the 1.5 second gap says why nothing was recorded
 * (holdWaitWords). 'Waste logged: 1 Batch (384 fl oz) of Tomato sauce.' says the amount once.
 * Review fixes, round 5 (15 Dec 2026), the Stock item path only: a failed batch size or unit bridge read
 * no longer stops the list (fetchWasteStockItems, the phone's rule); the item still wastes and the pop up
 * says Batch or some units are not in the Unit list. The logged message says what logWaste booked (its
 * qtyBase and unit words), never the list's copy.
 * Peter's decision (15 Dec 2026, "A is better they might not know what the batch size is"), the Stock
 * item path only: an item made in house opens on 'Batch (384 fl oz)' again (How much starts at 1, so one
 * tub), a bought item on its base unit as before (wasteUnits.lineToken and startToken). The button
 * always says what comes off stock: 'Record 1 Batch, 384 fl oz · £12.00' (held: 'Record anyway: ...';
 * wasteUnits.wasteButtonWords), and more than is on hand still needs a second press.
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { getActiveLocationSync } from '../lib/supabase';
import { money, getActiveCurrencyCode } from '../lib/currency';
import { logMenuItemWaste, fetchWasteLinks, previewMenuWaste, WASTE_REASONS, logWaste, fetchWasteStockItems } from '../lib/stock/waste';
import { wasteUnitChoices, lineToken, wasteButtonWords, wasteQtyBase, wasteUnitLabel, wasteOverWords, wasteLoggedWords, holdStep, holdWaitWords, armedFor, amountWords, spokenUnit } from '../lib/stock/wasteUnits';
import { listWasteProducts, wasteTag, stockPresence } from '../lib/stock/menuWaste';
import { wasteTagText } from '../lib/stock/phase0Rules';
import { useSiteStockContext } from '../lib/stock/siteContext';
// v5.11.96 (multi site stock Drop 3, contract 3.3): the company's waste reasons (stock_waste_reasons,
// the device branch at the till; today's list when the company has none or the database has no
// Drop 3) and the manager PIN, asked for only when the database answers that the waste is over the
// company's limit. No limit is set anywhere today, so the till's flow is unchanged.
import { useWasteReasons, startReason } from '../lib/stock/wasteReasons';
import { stockApi } from '../lib/stock/stockApi';
import ManagerPinPrompt from './ManagerPinPrompt';
import { activeText } from '../lib/venueWords.js';   // 5.12.313: UK and US words

const field = { width: '100%', background: 'var(--bg2)', color: 'var(--t1)', border: '1.5px solid var(--bdr2)', borderRadius: 10, padding: '12px 12px', fontSize: 15, outline: 'none', boxSizing: 'border-box', fontFamily: 'inherit' };
const lbl = { fontSize: 11, fontWeight: 800, color: 'var(--t4)', textTransform: 'uppercase', letterSpacing: '.07em', display: 'block', marginBottom: 6 };
const DEFAULT_REASON = WASTE_REASONS.includes('Breakage / spill') ? 'Breakage / spill' : WASTE_REASONS[0];
const qtyWords = (q) => `${Math.round(Number(q) * 100) / 100}`;

// v5.11.89 (multi site stock Drop 1, map 4.18): the site comes first (Back Office Wastage passes the
// picker's site); the till passes its own paired venue, which is also what it resolved before, so
// nothing changes at the till. A site that is not the signed in venue lists ITS products
// (siteContext.js), never the store's.
export default function PosWasteModal({ open, onClose, locationId, showToast, stockItems = true }) {
  const loc = locationId || getActiveLocationSync() || null;
  const { menuItems } = useSiteStockContext(loc);
  // v5.11.79: which products have a recipe (menu item id -> true), from the links only.
  const [links, setLinks] = useState(null);
  // 26 Sep 2026: stock items that are not archived: only live ones say "this venue runs stock".
  const [liveStockCount, setLiveStockCount] = useState(0);
  const [preview, setPreview] = useState(null); // { rows, totalCost, tag } for the picked product
  // 26 Sep 2026: a stock read failed. Said on screen and Record is disabled, not just a toast.
  const [loadFailed, setLoadFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState('');
  const [product, setProduct] = useState(null);  // { id, label, linked, price }
  const [qty, setQty] = useState(1);
  const [reason, setReason] = useState(DEFAULT_REASON);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const { reasons } = useWasteReasons(open ? loc : null, stockApi);
  const reasonNow = reasons.includes(reason) ? reason : startReason(reasons, DEFAULT_REASON);
  const pinNow = useRef(null);
  const [pinAsk, setPinAsk] = useState(null);
  // waste by batch: the Stock item path (mode 'stock'), its list (null until read) and the one picked
  const [mode, setMode] = useState('menu');
  const [stockList, setStockList] = useState(null);
  const [stockFailed, setStockFailed] = useState(false);
  const [stockQ, setStockQ] = useState('');
  const [stockItem, setStockItem] = useState(null);
  const [stockQty, setStockQty] = useState('1');
  const [stockUnit, setStockUnit] = useState(null);
  const [stockArmed, setStockArmed] = useState(null);   // { key, at }: the held waste Record was pressed on once, and when

  // Load which products have a recipe, and whether the venue runs stock, once when the modal opens.
  useEffect(() => {
    if (!open) return;
    let live = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(true); setLoadFailed(false); setQ(''); setProduct(null); setQty(1); setReason(DEFAULT_REASON); setNote('');
    setPreview(null);
    setMode('menu'); setStockList(null); setStockFailed(false); setStockQ(''); setStockItem(null); setStockQty('1'); setStockUnit(null); setStockArmed(null);
    // 26 Sep 2026 (waste without stock review): "not loaded" = links null, so hasStock stays false,
    // the header keeps the old copy, the failure line shows and Record is disabled.
    const failed = () => { setLinks(null); setLiveStockCount(0); setLoadFailed(true); setLoading(false); };
    fetchWasteLinks(loc).then((r) => {
      if (!live) return;
      if (r?.error) { failed(); return; }
      setLinks(r.links || {}); setLiveStockCount(Number(r.liveStockItems) || 0); setLoading(false);
    }).catch(() => { if (live) failed(); });
    return () => { live = false; };
  }, [open, loc]);

  // Every selling item with a parent-qualified name + whether it's recipe-linked
  // (pure, tested in lib/stock/menuWaste.test.js; the list never depends on stock existing).
  const products = useMemo(() => listWasteProducts(menuItems, links), [menuItems, links]);
  // Does this venue run stock at all? Only once the reads succeeded (rules in lib/stock/menuWaste.js).
  const { hasStock, recipesMissing } = stockPresence({ loaded: !!links, linkedRecipes: Object.keys(links || {}).length, liveStockItems: liveStockCount });

  // Filtered list (or the whole menu when the box is empty) so staff can browse, not just type.
  const matches = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = s ? products.filter(p => p.label.toLowerCase().includes(s)) : products;
    return list.slice(0, 100);
  }, [q, products]);

  // The stock the picked product takes off, worked out by the database for this ONE product
  // (v5.11.79). v5.11.92: a missing call is "not loaded" (the failure line, Record disabled), never
  // a guess from the browser's own copy of the recipes.
  const previewKey = product ? `${product.id}|${qty}` : '';
  useEffect(() => {
    if (!open || !product || !links) return;
    const n = Number(qty);
    if (!(n > 0)) return;
    let live = true;
    const key = `${product.id}|${qty}`;
    (async () => {
      const r = await previewMenuWaste({ menuItemId: product.id, qty: n }, loc);
      if (!live) return;
      if (r.missing) { setLoadFailed(true); return; }
      if (r.error || !r.data) { setLoadFailed(true); return; }
      const rows = (r.data.lines || []).map((l) => ({ invId: l.item_id, qtyBase: Number(l.qty_base), name: l.name || 'Stock item', qtyLabel: `${qtyWords(l.qty_base)} ${l.base_unit || ''}`.trim(), cost: l.cost == null ? null : Number(l.cost) }));
      setPreview({ key, rows, totalCost: Number(r.data.cost_value) || 0, tag: r.data.tag || null });
    })().catch(() => { if (live) setLoadFailed(true); });
    return () => { live = false; };
  }, [open, product, qty, links, loc]);

  // the preview of THIS product and quantity only (an older answer is never shown for a new pick)
  const shown = preview && preview.key === previewKey ? preview : null;
  const lostSale = product ? (Number(product.price) || 0) * (Number(qty) || 0) : 0;   // forgone revenue at the menu price
  // v5.11.79: why nothing comes off stock (never a refusal; rule in lib/stock/menuWaste.js).
  const tag = product && shown ? wasteTag({ hasStock, linked: product.linked, rows: shown.rows }) : null;

  // waste by batch: the Stock item path. The list is read the first time Stock item is tapped.
  const openStock = () => {
    setMode('stock');
    if (stockList) return;
    fetchWasteStockItems(loc).then((r) => {
      if (r?.error) { setStockList([]); setStockFailed(true); return; }
      setStockList(r?.data || []); setStockFailed(false);
    }).catch(() => { setStockList([]); setStockFailed(true); });
  };
  const stockMatches = useMemo(() => {
    const s = stockQ.trim().toLowerCase();
    const list = stockList || [];
    return (s ? list.filter((i) => String(i.name || '').toLowerCase().includes(s)) : list).slice(0, 100);
  }, [stockQ, stockList]);
  const stockChoices = useMemo(() => (stockItem ? wasteUnitChoices(stockItem.unitItem, { currency: getActiveCurrencyCode() }) : []), [stockItem]);
  // the Unit picked, else where the item opens: Batch for an item made in house, the base unit for a bought one (15 Dec 2026)
  const stockToken = lineToken(stockChoices, stockUnit, stockItem?.unitItem?.baseUnit);
  const stockOff = useMemo(() => {
    if (!stockItem || !(Number(stockQty) > 0)) return null;
    try {
      const base = wasteQtyBase(Number(stockQty), stockToken, stockItem.unitItem);
      return {
        base, words: amountWords(base, stockItem.baseUnit), cost: stockItem.currentCost == null ? null : Math.round(base * stockItem.currentCost * 100) / 100,
        over: wasteOverWords({ name: stockItem.name, qty: Number(stockQty), qtyBase: base, onHand: stockItem.onHand, token: stockToken, baseUnit: stockItem.baseUnit }),
      };
    } catch { return null; }
  }, [stockItem, stockQty, stockToken]);
  const stockArmKey = stockItem && stockOff?.over ? `${stockItem.id}|${stockToken}|${stockOff.base}` : null;
  const stockConfirming = armedFor(stockArmed, stockArmKey);
  const pickStock = (i) => { setStockItem(i); setStockQ(''); setStockQty('1'); setStockUnit(null); setStockArmed(null); };

  const submitStock = async () => {
    if (!stockItem) { showToast?.('Pick a stock item', 'error'); return; }
    const n = Number(stockQty);
    if (!(n > 0)) { showToast?.('Enter how much', 'error'); return; }
    if (stockFailed) { showToast?.('Stock items did not load, close and try again', 'error'); return; }
    if (!stockOff) { showToast?.(`That unit does not work for ${stockItem.name}. Pick one of the units in the list.`, 'error'); return; }
    const step = holdStep(stockArmed, stockArmKey);
    if (step === 'arm') { setStockArmed({ key: stockArmKey, at: Date.now() }); showToast?.(`${stockOff.over} Press Record anyway to record it.`, 'error'); return; }
    if (step === 'wait') { showToast?.(holdWaitWords('record'), 'info'); return; }   // a double tap never records a held waste, and says why
    const unitWords = wasteUnitLabel(stockToken, stockItem.unitItem);
    setBusy(true);
    try {
      // the Back Office writer: it reads the item again and posts the waste in one database call
      const { error, training, pin: pinState, qtyBase: booked, unit: bookedUnit } = await logWaste({
        inventoryItemId: stockItem.id, qty: n, unit: stockToken, reason: reasonNow, note: note.trim() || null, source: 'pos', pin: pinNow.current,
      }, loc);
      setBusy(false);
      pinNow.current = null;
      if (pinState) { setPinAsk({ words: error?.message || '', error: pinState === 'needed' ? null : error?.message || null }); return; }
      setPinAsk(null);
      if (error) {
        const msg = /row-level security|42501/i.test(`${error.code || ''} ${error.message || ''}`)
          ? activeText('This POS is not allowed to record waste. Re-pair the device or record it in Back Office, [[Wastage]].')
          : (error.message || 'Could not log waste');
        showToast?.(msg, 'error');
        return;
      }
      if (training) { showToast?.('Training mode: waste not recorded', 'info'); onClose?.(); return; }
      // review fix: the amount once when it reads the same ('2 kg of Flour'), the Wastage log's rule.
      // Round 5: the amount and unit words logWaste booked (it reads the item again), never the list's copy,
      // which a batch size or pack changed in Back Office while the pop up was open makes wrong
      showToast?.(`Waste logged: ${wasteLoggedWords({ qty: n, unit: bookedUnit || unitWords, qtyBase: booked ?? stockOff.base }, stockItem.baseUnit, stockItem.name, { currency: getActiveCurrencyCode() })}.`, 'success');
      onClose?.();
    } catch (e) { setBusy(false); showToast?.(e?.message || 'Could not log waste', 'error'); }
  };

  const submit = async () => {
    // waste by batch: the PIN prompt below sends again through here, for either path
    if (mode === 'stock') { await submitStock(); return; }
    if (!product) { showToast?.('Pick an item', 'error'); return; }
    const n = Number(qty);
    if (!(n > 0)) { showToast?.('Enter a quantity', 'error'); return; }
    // A failed stock read still stops a record: we cannot tell a no stock venue from a network
    // blip. Nothing else does (v5.11.79: waste is never refused).
    if (!links || loadFailed) { showToast?.('Stock data did not load, close and try again', 'error'); return; }
    setBusy(true);
    try {
      const { error, training, tag: savedTag, pin: pinState } = await logMenuItemWaste({
        menuItemId: product.id, productName: product.label, qty: n, salePrice: product.price,
        reason: reasonNow, note: note.trim() || null, source: 'pos', pin: pinNow.current,
      }, loc);
      setBusy(false);
      pinNow.current = null;
      // over the company's limit nothing was written: ask for a manager PIN, then send it again
      if (pinState) { setPinAsk({ words: error?.message || '', error: pinState === 'needed' ? null : error?.message || null }); return; }
      setPinAsk(null);
      if (error) {
        // v5.5.928: never surface a raw RLS string to staff — it reads as gibberish and the
        // open modal gives no clue whether anything saved. (It has not: one call, all or nothing.)
        const msg = /row-level security|42501/i.test(`${error.code || ''} ${error.message || ''}`)
          ? activeText('This POS is not allowed to record waste. Re-pair the device or record it in Back Office → [[Wastage]]')
          : (error.message || 'Could not log waste');
        showToast?.(msg, 'error');
        return;
      }
      // 26 Sep 2026: a Training Mode till writes nothing (lib/stock/waste.js). Close as done so
      // the practice flow is the real one, but never say "Waste logged" for a row that is not there.
      if (training) { showToast?.('Training mode: waste not recorded', 'info'); onClose?.(); return; }
      const why = hasStock && (savedTag || tag) ? ` · ${savedTag === 'nothing_to_deduct' || tag === 'nothing_to_deduct' ? 'its recipe takes nothing off stock' : 'No recipe: stock not taken off'}` : '';
      showToast?.(`Waste logged — ${n}× ${product.label} · lost sale ${money(lostSale)}${why}`, 'success');
      onClose?.();
    } catch (e) { setBusy(false); showToast?.(e?.message || 'Could not log waste', 'error'); }
  };

  if (!open) return null;
  // 26 Sep 2026: the old "No recipes are linked yet" screen is gone. It hid the whole
  // menu from every venue without stock, which is exactly the venue Peter means.
  return (
    <div className="modal-back" style={{ zIndex: 99999 }} onClick={e => e.target === e.currentTarget && onClose?.()}>
      <div style={{ background: 'var(--bg1)', border: '1px solid var(--bdr2)', borderRadius: 20, width: '100%', maxWidth: 540, padding: '24px 26px', boxShadow: 'var(--sh3)', maxHeight: '92vh', overflowY: 'auto' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
          <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--t1)' }}>Record waste</div>
          <button onClick={() => onClose?.()} style={{ background: 'transparent', border: 'none', fontSize: 24, color: 'var(--t4)', cursor: 'pointer', padding: 4 }}>×</button>
        </div>
        {/* waste by batch: at a venue that runs stock, Menu item or Stock item (a tub of sauce made here) */}
        {stockItems && links && liveStockCount > 0 && (
          <div style={{ display: 'flex', gap: 8, margin: '6px 0 14px' }}>
            {[['menu', 'Menu item'], ['stock', 'Stock item']].map(([m, label]) => (
              <button key={m} type="button" aria-pressed={mode === m} onClick={() => (m === 'stock' ? openStock() : setMode('menu'))}
                style={{ flex: 1, minHeight: 44, borderRadius: 10, border: `1.5px solid ${mode === m ? 'var(--acc)' : 'var(--bdr2)'}`, background: 'var(--bg2)', color: mode === m ? 'var(--acc)' : 'var(--t2)', fontFamily: 'inherit', fontWeight: 800, fontSize: 14, cursor: 'pointer' }}>{label}</button>
            ))}
          </div>
        )}
        {mode === 'stock' && (
          <>
            <div style={{ fontSize: 12, color: 'var(--t3)', marginBottom: 18 }}>Thrown away a stock item, like a tub of sauce made here? Pick it, how much and the unit. 1 Batch is what one batch of it makes.</div>
            {stockFailed && <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--red,#cc5959)', marginTop: -10, marginBottom: 14 }}>Stock items did not load, close and try again</div>}
            {/* review fix: a failed read shows only the red line above, never a search box or words that say there are no stock items */}
            {stockFailed && !stockItem ? null : !stockItem ? (
              <div>
                <label style={lbl}>Stock item</label>
                <input autoFocus value={stockQ} onChange={(e) => setStockQ(e.target.value)} placeholder={stockList ? 'Search the stock items…' : 'Loading stock items…'} style={field} />
                <div style={{ marginTop: 8, maxHeight: '48vh', overflowY: 'auto', border: '1px solid var(--bdr)', borderRadius: 10 }}>
                  {!stockList ? (
                    <div style={{ padding: '16px', fontSize: 13, color: 'var(--t4)' }}>Loading stock items…</div>
                  ) : stockMatches.length === 0 ? (
                    <div style={{ padding: '16px', fontSize: 13, color: 'var(--t4)' }}>{stockQ.trim() ? 'No matching stock item.' : 'No stock items found.'}</div>
                  ) : stockMatches.map((i) => (
                    <div key={i.id} onClick={() => pickStock(i)} style={{ padding: '12px 14px', cursor: 'pointer', fontSize: 14, color: 'var(--t1)', borderBottom: '1px solid var(--bdr)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                      <span>{i.name}</span>
                      <span style={{ fontSize: 12.5, color: 'var(--t3)', flexShrink: 0 }}>{spokenUnit(i.baseUnit)}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <>
                <div style={{ ...field, display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <span style={{ fontWeight: 700 }}>{stockItem.name}</span>
                  <button onClick={() => setStockItem(null)} style={{ background: 'transparent', border: 0, color: 'var(--acc)', cursor: 'pointer', fontWeight: 700, fontSize: 13 }}>change</button>
                </div>
                <div style={{ display: 'flex', gap: 10, marginTop: 10, marginBottom: 14, flexWrap: 'wrap' }}>
                  <div style={{ flex: '0 0 110px' }}>
                    <label style={lbl}>How much</label>
                    <input type="number" min="0" step="any" inputMode="decimal" value={stockQty} onChange={(e) => setStockQty(e.target.value)} style={{ ...field, fontWeight: 800, fontFamily: 'var(--font-mono)' }} />
                  </div>
                  <div style={{ flex: '1 1 180px' }}>
                    <label style={lbl}>Unit</label>
                    <select value={stockToken || ''} onChange={(e) => setStockUnit(e.target.value)} style={field}>
                      {stockChoices.map((c) => <option key={c.token} value={c.token}>{c.label}</option>)}
                    </select>
                  </div>
                </div>
                {/* review fix, round 5: the batch sizes or unit bridges did not load: the item still wastes, and the short Unit list is said */}
                {(stockItem.batchUnread || stockItem.bridgesUnread) && (
                  <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--amber, #e8a020)', marginTop: -6, marginBottom: 14 }}>{stockItem.batchUnread ? 'Batch sizes did not load, so Batch is not in the Unit list.' : 'Some units did not load, so the Unit list is short.'} Close this and open it again to try again.</div>
                )}
                <div style={{ marginBottom: 14 }}>
                  <label style={lbl}>Reason</label>
                  <select value={reasonNow} onChange={(e) => setReason(e.target.value)} style={{ ...field }}>
                    {reasons.map((r) => <option key={r} value={r}>{r}</option>)}
                  </select>
                </div>
                {stockOff?.over && <div role="alert" style={{ fontSize: 13, fontWeight: 700, color: 'var(--red,#cc5959)', marginBottom: 10 }}>{stockOff.over}{stockConfirming ? ' Press Record anyway to record it.' : ''}</div>}
                {stockOff && (
                  <div style={{ background: 'var(--bg2)', border: '1px solid var(--bdr)', borderRadius: 10, padding: '10px 12px', marginBottom: 14 }}>
                    <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--t4)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 6 }}>Comes off stock</div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13.5, color: 'var(--t2)' }}>
                      <span>{stockOff.words} · {stockItem.name}</span>
                      <span style={{ color: 'var(--t1)', fontVariantNumeric: 'tabular-nums' }}>{stockOff.cost == null ? 'no cost yet' : money(stockOff.cost)}</span>
                    </div>
                  </div>
                )}
                <div style={{ marginBottom: 18 }}>
                  <label style={lbl}>Note (optional)</label>
                  <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="anything useful" style={field} />
                </div>
                <button onClick={submitStock} disabled={busy || stockFailed} style={{ width: '100%', padding: '14px', borderRadius: 12, border: 'none', background: 'var(--red,#cc5959)', color: '#fff', fontFamily: 'inherit', fontWeight: 800, fontSize: 15, cursor: busy || stockFailed ? 'default' : 'pointer', opacity: busy || stockFailed ? 0.6 : 1 }}>
                  {/* 15 Dec 2026: what comes off stock, 'Record 1 Batch, 384 fl oz · £12.00' (held: 'Record anyway: ...') */}
                  {busy ? 'Logging…' : `${wasteButtonWords({ verb: 'record', qty: stockQty, token: stockToken, item: stockItem.unitItem, confirming: stockConfirming, choices: stockChoices })}${!stockConfirming && stockOff && stockOff.cost != null ? ` · ${money(stockOff.cost)}` : ''}`}
                </button>
              </>
            )}
          </>
        )}
        {mode === 'menu' && (<>
        {/* 26 Sep 2026: "No stock is set up here" is only said once every stock read succeeded
            and came back empty; while loading or after a failed load it is the old copy. */}
        <div style={{ fontSize: 12, color: 'var(--t3)', marginBottom: 18 }}>
          {loading || !links || hasStock
            ? 'Spilled, dropped or binned? Pick the menu item — the system works out the stock it uses and takes it off at cost.'
            : 'Spilled, dropped or binned? Pick the menu item, how many and why. No stock is set up here, so it is recorded by product with the lost sale.'}
        </div>
        {/* 26 Sep 2026: a failed stock read is said here, once, and Record below is disabled. */}
        {loadFailed && (
          <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--red,#cc5959)', marginTop: -10, marginBottom: 14 }}>Stock data did not load, close and try again</div>
        )}
        {/* Stock items but no recipe linked at all: say once that menu waste records with no stock taken off. */}
        {!loading && !loadFailed && recipesMissing && (
          <div style={{ fontSize: 12, color: 'var(--amb,#e8a020)', lineHeight: 1.45, marginTop: -10, marginBottom: 14 }}>{'Stock items exist but no recipes are linked yet, so menu waste is recorded with the lost sale and no stock taken off. Link recipes in Back Office > Recipes.'}</div>
        )}

        </>)}

        {mode === 'menu' && (<>
        {!product ? (
          <div>
            <label style={lbl}>Menu item</label>
            <input autoFocus value={q} onChange={e => setQ(e.target.value)} placeholder={loading ? 'Loading menu…' : 'Search or browse the menu…'} style={field} />
            <div style={{ marginTop: 8, maxHeight: '48vh', overflowY: 'auto', border: '1px solid var(--bdr)', borderRadius: 10 }}>
              {loading ? (
                <div style={{ padding: '16px', fontSize: 13, color: 'var(--t4)' }}>Loading menu…</div>
              ) : matches.length === 0 ? (
                <div style={{ padding: '16px', fontSize: 13, color: 'var(--t4)' }}>{q.trim() ? 'No matching menu item.' : 'No menu items found.'}</div>
              ) : matches.map(p => (
                <div key={p.id} onClick={() => { setProduct(p); setQ(''); }} style={{ padding: '12px 14px', cursor: 'pointer', fontSize: 14, color: 'var(--t1)', borderBottom: '1px solid var(--bdr)', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                  <span>{p.label}</span>
                  <span style={{ display: 'flex', gap: 10, alignItems: 'center', flexShrink: 0 }}>
                    {p.price > 0 && <span style={{ fontSize: 12.5, color: 'var(--t3)', fontVariantNumeric: 'tabular-nums' }}>{money(p.price)}</span>}
                    {hasStock && !p.linked && <span style={{ fontSize: 10, color: 'var(--t4)', whiteSpace: 'nowrap' }}>no recipe</span>}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <>
            <div style={{ ...field, display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
              <span style={{ fontWeight: 700 }}>{product.label}</span>
              <button onClick={() => setProduct(null)} style={{ background: 'transparent', border: 0, color: 'var(--acc)', cursor: 'pointer', fontWeight: 700, fontSize: 13 }}>change</button>
            </div>
            {/* v5.11.79: never a refusal, a plain note why nothing comes off stock. */}
            {tag && <div style={{ fontSize: 11.5, color: 'var(--amb,#e8a020)', marginBottom: 12 }}>{wasteTagText(tag === 'nothing_to_deduct' ? 'nothing_to_deduct' : 'no_recipe')}</div>}
            <div style={{ display: 'flex', gap: 10, marginTop: 10, marginBottom: 14 }}>
              <div style={{ flex: '0 0 110px' }}>
                <label style={lbl}>How many</label>
                <input type="number" min="1" step="1" value={qty} onChange={e => setQty(e.target.value)} style={{ ...field, fontWeight: 800, fontFamily: 'var(--font-mono)' }} />
              </div>
              <div style={{ flex: 1 }}>
                <label style={lbl}>Reason</label>
                <select value={reasonNow} onChange={e => setReason(e.target.value)} style={field}>
                  {reasons.map(r => <option key={r} value={r}>{r}</option>)}
                </select>
              </div>
            </div>

            {shown && shown.rows.length > 0 && (
              <div style={{ background: 'var(--bg2)', border: '1px solid var(--bdr)', borderRadius: 10, padding: '10px 12px', marginBottom: 14 }}>
                <div style={{ fontSize: 11, fontWeight: 800, color: 'var(--t4)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 6 }}>Comes off stock</div>
                {shown.rows.map(r => (
                  <div key={r.invId} style={{ display: 'flex', justifyContent: 'space-between', gap: 10, fontSize: 13, color: 'var(--t2)', padding: '2px 0' }}>
                    <span>{r.qtyLabel} · {r.name}</span>
                    <span style={{ color: 'var(--t1)', fontVariantNumeric: 'tabular-nums' }}>{r.cost == null ? '—' : money(r.cost)}</span>
                  </div>
                ))}
                <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid var(--bdr)', marginTop: 6, paddingTop: 6, fontSize: 13.5, fontWeight: 700, color: 'var(--t2)' }}>
                  <span>Stock cost</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>{money(shown.totalCost)}</span>
                </div>
                {lostSale > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 4, fontSize: 14, fontWeight: 800, color: 'var(--red,#cc5959)' }}>
                    <span>Lost sale</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>{money(lostSale)}</span>
                  </div>
                )}
              </div>
            )}
            {/* No stock lines: the lost sale is the one number worth confirming before saving. */}
            {shown && shown.rows.length === 0 && lostSale > 0 && (
              <div style={{ display: 'flex', justifyContent: 'space-between', background: 'var(--bg2)', border: '1px solid var(--bdr)', borderRadius: 10, padding: '10px 12px', marginBottom: 14, fontSize: 14, fontWeight: 800, color: 'var(--red,#cc5959)' }}>
                <span>Lost sale</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>{money(lostSale)}</span>
              </div>
            )}

            <div style={{ marginBottom: 18 }}>
              <label style={lbl}>Note (optional)</label>
              <input value={note} onChange={e => setNote(e.target.value)} placeholder="anything useful" style={field} />
            </div>
            {/* 26 Sep 2026: disabled after a failed stock read (loadFailed), same as while saving. */}
            <button onClick={submit} disabled={busy || loadFailed} style={{ width: '100%', padding: '14px', borderRadius: 12, border: 'none', background: 'var(--red,#cc5959)', color: '#fff', fontFamily: 'inherit', fontWeight: 800, fontSize: 15, cursor: busy || loadFailed ? 'default' : 'pointer', opacity: busy || loadFailed ? 0.6 : 1 }}>
              {busy ? 'Logging…' : shown && shown.rows.length ? `Record waste — ${money(shown.totalCost)}` : 'Record waste'}
            </button>
          </>
        )}
        </>)}
        {pinAsk && <ManagerPinPrompt words={pinAsk.words} error={pinAsk.error} busy={busy} onCancel={() => setPinAsk(null)} onPin={(pin) => { pinNow.current = pin; submit(); }} />}
      </div>
    </div>
  );
}

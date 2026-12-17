/**
 * PriceChanges: Purchasing → Price changes. (v5.5.922)
 *
 * Every cost movement per product, oldest cost → what it is now, from item_cost_history , 
 * a table the costing engine has been quietly writing on every priced receipt and invoice
 * since the stock module shipped. Nothing here computes anything new; it SURFACES history
 * that already exists, because a supplier creeping prices 3% a month is invisible when the
 * only place a cost appears is the item editor.
 *
 * Costs are shown per COUNT UNIT (£/Bottle, not £/ml) using the item's count-default pack , 
 * the same honesty rule as the v5.5.919 par fix. base_unit_cost × qtyInBase, display only.
 *
 * v5.11.96 (multi site stock Drop 3, contract 3.2): moved here whole from sections/PriceChanges.jsx. The
 * router (sections/PriceChanges.jsx) shows this screen for a one site company, exactly as before.
 */

import { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { getActiveLocationSync, getLocationId, supabase, isMock } from '../../../lib/supabase';
import { getLocationConfig } from '../../../lib/locationTime';
import { fmtVenueDate } from '../../../lib/venueDate';
import { useSiteMoney } from '../stock/useSiteCurrency';
import { fetchInventoryItems } from '../../../lib/stock/data';
import { readAllPagesResult, faultText } from '../../../lib/pagedRead';
import { PageHeader, Tag } from '../reports/reportKit';
// v5.11.92 (multi site stock Drop 4a, contract 2.4): "See the report" opens Reports > Stock and GP > Price paid and price changes.
import { useStockScope } from '../../StockScope';
import { activeWord } from '../../../lib/venueWords.js';   // 5.12.314: UK and US words

// v5.11.65: this screen is about what SUPPLIERS charge. A recipe roll up (a made item's cost moving
// because an ingredient did) topped the list as +100% with no supplier involved, and the source
// printed as a raw enum. Deliveries, invoices and catalogue prices only, in words.
const COST_WORDS = "How each product's cost has moved, biggest movers first. Prices per pack, from every priced delivery and invoice.";
const PRICE_SOURCES = new Set(['PO_RECEIPT', 'INVOICE', 'CATALOG']);
const SOURCE_LABEL = { PO_RECEIPT: 'Delivery', INVOICE: 'Invoice', get CATALOG() { return activeWord('Catalogue'); } };
const field = { background: 'var(--bg2)', color: 'var(--t1)', border: '1px solid var(--bdr)', borderRadius: 6, padding: '8px 10px', fontSize:16, outline: 'none', boxSizing: 'border-box' };

// v5.11.89 (multi site stock Drop 1): siteId is the picker's site (the signed in venue for a one site company).
// 5.12.318: inTab: the Cost per unit tab of Price changes (every company), under that page's own title.
export default function PriceChangesSite({ siteId = null, inTab = false } = {}) {
  const { openReport, canOpenReports } = useStockScope();
  // 5.12.57: this site's money (its own currency, not the signed in venue's), in place of the import.
  const { money } = useSiteMoney(siteId);
  const [locId, setLocId] = useState(siteId || getActiveLocationSync());
  const [rows, setRows] = useState(null);
  const [items, setItems] = useState([]);
  const [q, setQ] = useState('');
  const [days, setDays] = useState(90);
  const [onlyRises, setOnlyRises] = useState(false);
  // 5 Oct 2026: 'too_long' or 'failed' when the history did not come back whole. A failed
  // read used to show as "No price movements in this window", which reads as a real answer.
  const [fault, setFault] = useState(null);
  const [venueTz, setVenueTz] = useState(null);
  const runRef = useRef(0);

  useEffect(() => { if (!locId) getLocationId().then(id => id && setLocId(id)); }, [locId]);
  useEffect(() => { if (locId) getLocationConfig(locId).then(c => setVenueTz(c?.timezone || null)).catch(() => {}); }, [locId]);
  const load = useCallback(async () => {
    if (!locId || isMock || !supabase) { setRows([]); return; }
    // The newest window chosen is the only one that may paint (a year can land after 30 days).
    const run = runRef.current += 1;
    const live = () => run === runRef.current;
    setFault(null); setRows(null);
    const since = new Date(Date.now() - days * 86400000).toISOString();
    const [{ data: hist, error: histErr, tooMany }, { data: its }] = await Promise.all([
      // 5 Oct 2026: read in pages of 1,000 (lib/pagedRead.js). It asked for 4,000 in one
      // request and the API answers 1,000 at most; oldest first, so the NEWEST price would
      // have been the one cut and "last" would have been wrong.
      readAllPagesResult('price history', (first) => supabase.from('item_cost_history')
        .select('id, inventory_item_id, base_unit_cost, source, effective_from', first ? { count: 'exact' } : undefined)
        .eq('location_id', locId).gte('effective_from', since)
        .order('effective_from', { ascending: true }).order('id', { ascending: true }), { stop: () => !live() }),
      fetchInventoryItems(locId).then(r => ({ data: r.data || [] })),
    ]);
    if (!live()) return;
    setItems(its);
    if (histErr) {
      console.warn('[PriceChanges] history failed:', histErr?.message || histErr);
      setFault(tooMany ? 'too_long' : 'failed'); setRows([]);
      return;
    }
    // Collapse each item's history in the window into first→last, counting steps.
    const byItem = new Map();
    for (const h of (hist || [])) {
      if (!PRICE_SOURCES.has(h.source)) continue;
      const e = byItem.get(h.inventory_item_id);
      if (!e) byItem.set(h.inventory_item_id, { first: h, last: h, steps: 1 });
      else { e.last = h; e.steps++; }
    }
    setRows([...byItem.entries()].map(([itemId, e]) => ({ itemId, ...e })));
  }, [locId, days]);
  useEffect(() => { load(); }, [load]);

  const itemById = useMemo(() => Object.fromEntries(items.map(i => [i.id, i])), [items]);
  // £/count-unit conversion — display only, never stored.
  const perPack = useCallback((item, baseCost) => {
    const fmt = (item?.packaging || []).find(f => f.isCountDefault) || (item?.packaging || [])[0];
    if (!fmt || !(Number(fmt.qtyInBase) > 0)) return { cost: Number(baseCost), label: item?.baseUnit || '' };
    return { cost: Number(baseCost) * Number(fmt.qtyInBase), label: fmt.name };
  }, []);

  const view = useMemo(() => (rows || [])
    .map(r => {
      const item = itemById[r.itemId];
      if (!item) return null;
      const from = perPack(item, r.first.base_unit_cost);
      const to = perPack(item, r.last.base_unit_cost);
      const deltaPct = from.cost > 0 ? ((to.cost - from.cost) / from.cost) * 100 : (to.cost > 0 ? 100 : 0);
      return { ...r, item, from, to, deltaPct, changed: Math.abs(to.cost - from.cost) > 0.005 };
    })
    .filter(Boolean)
    .filter(r => r.changed)
    .filter(r => !onlyRises || r.deltaPct > 0)
    .filter(r => !q.trim() || r.item.name.toLowerCase().includes(q.trim().toLowerCase()))
    .sort((a, b) => Math.abs(b.deltaPct) - Math.abs(a.deltaPct)),
  [rows, itemById, perPack, onlyRises, q]);

  const report = canOpenReports && locId ? (
    <button type="button" onClick={() => openReport({ report: 'stock_prices', sites: { kind: 'sites', ids: [locId] }, period: 'last-week' })}
      style={{ background: 'transparent', border: 'none', padding: 0, color: 'var(--acc)', fontSize:17, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>See the report</button>
  ) : null;

  return (
    <div style={inTab ? undefined : { padding: '28px 32px 48px' }}>
      {inTab
        ? <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'baseline', fontSize: 17, color: 'var(--t2)' }}><span>{COST_WORDS}</span>{report}</div>
        : <PageHeader title="Price changes" subtitle={COST_WORDS}>{report}</PageHeader>}
      <div style={{ display: 'flex', gap: 10, margin: '14px 0', alignItems: 'center', flexWrap: 'wrap' }}>
        <input value={q} onChange={e => setQ(e.target.value)} placeholder="Search product…" style={{ ...field, width: 220 }} />
        <select value={days} onChange={e => setDays(Number(e.target.value))} style={{ ...field, cursor: 'pointer' }}>
          <option value={30}>Last 30 days</option><option value={90}>Last 90 days</option>
          <option value={180}>Last 6 months</option><option value={365}>Last year</option>
        </select>
        <label style={{ fontSize:16, color: 'var(--t2)', display: 'flex', gap: 6, alignItems: 'center', cursor: 'pointer' }}>
          <input type="checkbox" checked={onlyRises} onChange={e => setOnlyRises(e.target.checked)} /> Rises only
        </label>
        <span style={{ marginLeft: 'auto', fontSize:15, color: 'var(--t3)' }}>{view.length} product{view.length === 1 ? '' : 's'} moved</span>
      </div>

      {rows == null && <div style={{ color: 'var(--t3)', fontSize:16 }}>Loading…</div>}
      {rows != null && fault && (
        <div style={{ color: 'var(--t2)', fontSize:17, padding: '30px 0' }}>{faultText(fault)}</div>
      )}
      {rows != null && !fault && view.length === 0 && (
        <div style={{ color: 'var(--t3)', fontSize:16, padding: '30px 0' }}>
          No price movements in this window. Costs update when deliveries are accepted with a price, or invoices are posted.
        </div>
      )}
      {view.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize:16 }}>
          <thead>
            <tr style={{ textAlign: 'left', color: 'var(--t3)' }}>
              {['Product', 'Was', 'Now', 'Change', 'Updates', 'Last change'].map((h, i) => (
                <th key={h} style={{ padding: '8px 10px', borderBottom: '1px solid var(--bdr)', fontWeight: 600, textAlign: i >= 1 && i <= 4 ? 'right' : 'left' }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {view.map(r => (
              <tr key={r.itemId}>
                <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--bdr)', color: 'var(--t1)' }}>
                  {r.item.name} <span style={{ fontSize:15, color: 'var(--t4)' }}>/ {r.to.label}</span>
                </td>
                <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--bdr)', textAlign: 'right', color: 'var(--t3)' }}>{money(r.from.cost)}</td>
                <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--bdr)', textAlign: 'right', color: 'var(--t1)', fontWeight: 700 }}>{money(r.to.cost)}</td>
                <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--bdr)', textAlign: 'right' }}>
                  <Tag label={`${r.deltaPct > 0 ? '+' : ''}${Math.round(r.deltaPct * 10) / 10}%`} tone={r.deltaPct > 0 ? 'bad' : 'good'} />
                </td>
                <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--bdr)', textAlign: 'right', color: 'var(--t3)' }}>{r.steps}</td>
                <td style={{ padding: '8px 10px', borderBottom: '1px solid var(--bdr)', color: 'var(--t3)', fontSize:15 }}>
                  {fmtVenueDate(r.last.effective_from, venueTz)} <span style={{ color: 'var(--t4)' }}>· {SOURCE_LABEL[r.last.source] || r.last.source}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

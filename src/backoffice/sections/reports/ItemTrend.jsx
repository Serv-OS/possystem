// v5.5.88 — Item Sales Trend matrix.
// Items down the left, days across the top, qty (or revenue) in each cell.
// The exact view a baker / coffee shop / kitchen owner asks for: how many
// donuts of each kind did I sell on each day of the period.
//
// Row totals on the right, column totals on the bottom. Top-50 items by
// period qty by default with a toggle to show all. Sticky item-name column
// so the names stay visible while you scroll horizontally across dates.
//
// v5.10.3: a column is the VENUE's business day (range.timeZone + range.dayStart). Until
// then the columns and the buckets were the browser's midnights.

import { useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { ExportBtn, EmptyState, StatTile } from './_charts';
import { Icon } from '../../../components/ServOSIcons';
import { toCsv, downloadCsv } from './_csv';
import { dayOfCheck, dayText, rangeDays, weekdayOf } from './_filters';
import { isSplit } from '../../../lib/reportSplit.js';
import { siteTrendRows, joinTrendRows, TREND_STANDALONE } from '../../../lib/reportSiteMenu.js';
import { useParts, exportSites } from './_siteSplit';
import { useSiteMenus, useOtherSiteMenu } from './_siteMenus';
import { SplitHeader, Blocks, SiteRows } from './SiteSplit';

// One empty list, so a view with nothing to show does not rebuild its tables every render.
const NONE = Object.freeze([]);

// Attribution constants for the sources breakdown
const SRC_STANDALONE = '__standalone';

const TOP_N_OPTIONS = [10, 25, 50, 100, 'all'];
const METRICS = [
  { id:'qty', label:'Qty sold' },
  { id:'rev', label:'Revenue' },
];

// A day is a venue business day as 'YYYY-MM-DD' (dayOfCheck); it is its own key.
// Short header label for the day column ("Mon 5", "Tue 6", …)
function fmtDayHeader(ymd) {
  const dow = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][weekdayOf(ymd)];
  return `${dow} ${Number(ymd.slice(8, 10))}`;
}
// Tooltip label ("Mon 5 May 2026")
function fmtDayFull(ymd) {
  return dayText(ymd, { weekday:'short', day:'numeric', month:'short', year:'numeric' });
}

// 5 Oct 2026 (Peter: "make every report we have multi site when sites are connected
// together"): with more than one site on screen this is the site split at the foot of the
// file, each site's lines read against ITS OWN menu and bucketed on its own business day
// (src/lib/reportSiteMenu.js). One site is the report exactly as it was.
export default function ItemTrend(props) {
  return isSplit(props.sites) ? <ItemTrendSites {...props}/> : <ItemTrendOne {...props}/>;
}

// range = getPeriodRange's answer (fromDay/toDay + the venue clock, timeZone/dayStart).
function ItemTrendOne({ checks, fmt, fmtN, range, sites }) {
  const store = useStore();
  // 5 Oct 2026: one OTHER site ticked. Its products and categories are its own, read fresh
  // (the store holds the signed in site's). The signed in site reads the store as it always has.
  const other = useOtherSiteMenu(sites);
  const menuCategories = other.other ? (other.menu?.categories || NONE) : (store.menuCategories || NONE);
  const menuItems      = other.other ? (other.menu?.items || NONE) : (store.menuItems || NONE);
  const [metric, setMetric] = useState('qty');
  const [topN, setTopN] = useState(50);
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [dowFilter, setDowFilter] = useState('all'); // 'all' | 0..6 (Sun..Sat)
  const [includeMods, setIncludeMods] = useState(true); // attribute modifier components (Bueno inside Box of 3)
  const [showDebug, setShowDebug] = useState(false); // diagnostic — what mods are actually in the data?
  // Menu item lookups for attributing modifier components back to their item
  // rows. We index by BOTH id and lowercase name. Reason: BO setups vary in
  // whether a modifier option's id equals the corresponding menu_item.id —
  // some installs share the id, some give the option its own id and just
  // mark soldAlone:true on a separate menu row with the same name. Falling
  // back to a name match catches the second case and means the rollup
  // works for the donut shop / Box of 3 / steak-with-fries-or-sweet-potato
  // examples regardless of how the back-office data is structured.
  const menuById = useMemo(() => {
    const map = {};
    (menuItems || []).forEach(m => { if (m.id) map[m.id] = m; });
    return map;
  }, [menuItems]);
  // Index by name AND menuName AND kitchenName + receiptName. When BO
  // renames an item, some setups only update menu_name (display); the
  // canonical `name` column may stay as the original. We also need menuName
  // and kitchenName for kitchen-ticket sourced reports.
  const menuByName = useMemo(() => {
    const map = {};
    (menuItems || []).forEach(m => {
      if (!m) return;
      const keys = [m.name, m.menuName, m.menu_name, m.kitchenName, m.kitchen_name, m.receiptName, m.receipt_name]
        .filter(Boolean)
        .map(s => String(s).toLowerCase().trim());
      keys.forEach(k => { if (k && !map[k]) map[k] = m; });
    });
    return map;
  }, [menuItems]);
  const lookupModItem = (m) => {
    // 0) 15 Dec 2026: the link the POS stamped on the pick (itemId), so a pick counts against the
    //    item it was linked to, never another item of the same name (lib/reportSiteMenu lookupModItem).
    const link = m?.itemId ?? m?.item_id;
    if (link != null && menuById[link]) return menuById[link];
    // 1) Direct id match
    if (m?.id && menuById[m.id]) return menuById[m.id];
    // 2) Composite "opt-NNN-m-MMM" mod ids (the modifier group's own option
    //    id, suffixed with the menu_item id it references). Extract the
    //    `m-MMM` tail and look that up — that's the actual menu_item id.
    if (m?.id) {
      const match = String(m.id).match(/(?:^|[-_])m-([a-zA-Z0-9-]+)$/);
      if (match) {
        const mid = `m-${match[1]}`;
        if (menuById[mid]) return menuById[mid];
      }
    }
    // 3) Name match (now also covers menuName / kitchenName / receiptName)
    if (m?.name) {
      const hit = menuByName[String(m.name).toLowerCase().trim()];
      if (hit) return hit;
    }
    // 4) Historical fallback — only `label`, strip any "×N" qty suffix.
    if (m?.label) {
      const cleaned = String(m.label).replace(/\s*[×x]\s*\d+\s*$/i, '').toLowerCase().trim();
      const hit = menuByName[cleaned];
      if (hit) return hit;
    }
    return null;
  };

  // Day axis — every day in the range, even days with zero sales (zeros are
  // signal too; don't hide them).
  const days = useMemo(
    () => rangeDays(range).filter(d => dowFilter === 'all' || Number(dowFilter) === weekdayOf(d)),
    [range, dowFilter]
  );

  // Category id → label
  const catLabel = useMemo(() => {
    const map = {};
    menuCategories.forEach(c => { map[c.id] = c.label || c.name || c.id; });
    return map;
  }, [menuCategories]);

  // Build the matrix.
  // Row shape: { name, cat, total, totalRev, byDay, byDayRev, sources }
  // sources = { [parentName | SRC_STANDALONE]: qty }  → drives the
  // "27 sold (3 in Box of 3, 24 standalone)" breakdown.
  // When includeMods is on, each line item contributes:
  //   • a row keyed by its OWN name (sources[SRC_STANDALONE] += qty)
  //   • for each modifier whose option id matches a menu item, a row keyed by
  //     that COMPONENT item (sources[parentName] += qty)
  // This way a "Box of 3" containing a Bueno + 2 Glazed counts the box AND
  // the components in their respective rows, with provenance.
  const { rows, totalsByDay, periodTotal } = useMemo(() => {
    const map = {};
    const totalsByDay = {};
    let periodTotal = 0;
    const dayKeys = new Set(days);

    // Canonical name resolver — given a menu_item, return its current
    // display name (menuName preferred). Used for bucket keying so both
    // the standalone path and the mod-resolve path land on the same row
    // for renamed items. Without this, "Donut 1 → Bueno Filled" shows
    // up as two rows: standalone under the new name, mod-resolved under
    // the stale `name` column (which lags menuName).
    //
    // v5.5.945: variant children are PARENT-QUALIFIED. A variant menu item's own
    // name is just "Large" / "Double" — resolving a sold line back to it was
    // REPLACING the check line's good combined name ("Latte — Large") with the
    // bare variant word, so the report showed "Large" and "Latte" as unrelated
    // rows. Same qualified-name rule as Inventory/Recipes/PosWasteModal; skipped
    // when the variant's name already contains the parent's ("Latte Large").
    const canonicalName = (mItem) => {
      const own = mItem?.menuName || mItem?.name || 'Unknown';
      const parent = mItem?.parentId ? menuById[mItem.parentId] : null;
      const parentName = parent ? (parent.menuName || parent.name || '') : '';
      if (!parentName || own.toLowerCase().includes(parentName.toLowerCase())) return own;
      return `${parentName} — ${own}`;
    };

    const bump = (key, name, cat, qty, rev, dayKey, source) => {
      if (!map[key]) {
        map[key] = { name, cat: cat || null, total: 0, totalRev: 0, byDay: {}, byDayRev: {}, sources: {} };
      }
      // If a later bump on the same key carries a fresher/longer canonical
      // name (e.g. the menu_item was looked up where this row was first
      // created from a stale line.name), update the display.
      if (name && name.length && map[key].name !== name) {
        // Prefer the canonical menuName. If we're seeing a different name
        // for the same key, the bucket creator was the canonical path —
        // leave it. Either way one row per key.
      }
      map[key].total += qty;
      map[key].totalRev += rev;
      map[key].byDay[dayKey]    = (map[key].byDay[dayKey]    || 0) + qty;
      map[key].byDayRev[dayKey] = (map[key].byDayRev[dayKey] || 0) + rev;
      map[key].sources[source]  = (map[key].sources[source]  || 0) + qty;
    };

    checks.filter(c => c.status !== 'voided').forEach(c => {
      if (!c.closedAt) return;
      const dayKey = dayOfCheck(c.closedAt, range);
      if (!dayKeys.has(dayKey)) return;
      (c.items || []).forEach(i => {
        if (i.voided) return;
        const lineQty = i.qty || 1;
        const lineRev = (i.price || 0) * lineQty;
        // Resolve the parent line's canonical name via itemId when possible,
        // so historical sales recorded under the OLD line.name merge into the
        // same row as today's sales recorded under the NEW name. Falls back
        // to the stored line.name if itemId doesn't resolve (e.g. custom
        // items or items no longer in the menu).
        const lineMenuItem = i.itemId ? menuById[i.itemId] : null;
        const lineName  = lineMenuItem ? canonicalName(lineMenuItem) : (i.name || 'Unknown');
        // Bucket key prefers itemId (rename-stable); falls back to name.
        const lineKey   = lineMenuItem?.id ? `id:${lineMenuItem.id}` : `name:${lineName.toLowerCase()}`;
        // 1) Parent line itself
        bump(lineKey, lineName, lineMenuItem?.cat || i.cat, lineQty, lineRev, dayKey, SRC_STANDALONE);
        totalsByDay[dayKey] = (totalsByDay[dayKey] || 0) + (metric === 'qty' ? lineQty : lineRev);
        periodTotal += (metric === 'qty' ? lineQty : lineRev);

        // 2) Modifier components — only if the option is a real menu item
        //    (cart records mods as { id, name, price, label, groupLabel } and
        //    the id matches a menu_items.id when the option is sold-alone).
        if (!includeMods) return;
        (i.mods || []).forEach(m => {
          if (!m || m._instruction) return;
          const mItem = lookupModItem(m);
          if (!mItem) return; // option isn't its own menu item — skip
          // For most mods, flatMods is built per parent qty already (one entry
          // per pick), so the entry represents one unit. For quantity-mode
          // mods (e.g. "Bueno ×3" inside Box of 3), the mod carries a qty
          // field — multiply by that. Multiply by lineQty in either case so
          // 2× Box of 3 with 3 Bueno each = 6 Bueno.
          const modQty = Number(m.qty) || 1;
          const compQty = modQty * lineQty;
          const compRev = (Number(m.price) || 0) * lineQty;
          // Use the SAME id-keyed bucket and canonical display name as the
          // parent-line path, so a Bueno sold standalone and a Bueno picked
          // inside Box of 3 land in one row — even if line.name lags the
          // current menuName.
          const modKey  = `id:${mItem.id}`;
          const modName = canonicalName(mItem);
          bump(modKey, modName, mItem.cat || null, compQty, compRev, dayKey, lineName);
          totalsByDay[dayKey] = (totalsByDay[dayKey] || 0) + (metric === 'qty' ? compQty : compRev);
          periodTotal += (metric === 'qty' ? compQty : compRev);
        });
      });
    });
    let arr = Object.values(map);
    // Apply category filter
    if (catFilter !== 'all') arr = arr.filter(r => r.cat === catFilter);
    // Apply search
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      arr = arr.filter(r => r.name.toLowerCase().includes(q));
    }
    // Sort by chosen metric
    arr.sort((a, b) => (metric === 'qty' ? b.total - a.total : b.totalRev - a.totalRev));
    return { rows: arr, totalsByDay, periodTotal };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checks, days, range, metric, catFilter, search, includeMods, menuById, menuByName]);

  // Top-N truncation
  const visibleRows = topN === 'all' ? rows : rows.slice(0, Number(topN));
  const cellOf = (r, dayKey) => metric === 'qty' ? (r.byDay[dayKey] || 0) : (r.byDayRev[dayKey] || 0);
  const rowTotal = (r) => metric === 'qty' ? r.total : r.totalRev;

  // For colour intensity: cap at the 95th percentile so one outlier day
  // doesn't crush the rest of the gradient.
  const cellMax = useMemo(() => {
    const vals = [];
    visibleRows.forEach(r => days.forEach(d => {
      const v = cellOf(r, d);
      if (v > 0) vals.push(v);
    }));
    if (!vals.length) return 1;
    vals.sort((a, b) => a - b);
    return vals[Math.floor(vals.length * 0.95)] || vals[vals.length - 1] || 1;
  }, [visibleRows, days, metric]);

  const cats = useMemo(() => {
    const set = new Set();
    rows.forEach(r => r.cat && set.add(r.cat));
    return [...set].sort((a, b) => (catLabel[a] || '').localeCompare(catLabel[b] || ''));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, catLabel]);

  // ── DIAGNOSTIC: survey every mod seen in the period ──────────────────────
  // Surfaces exactly what shape closed_checks.items[].mods is in. If this
  // panel shows "Box of 3" lines but every mod has empty id/name/label or
  // nothing at all, the cart-add flow that built those rows wasn't preserving
  // the option's identity (this is what 5.5.91 fixed for InlineItemFlow —
  // but other code paths may still strip it).
  const modSurvey = useMemo(() => {
    const all = []; // { id, name, label, parentName, count, resolved }
    const seen = new Map(); // key -> entry
    let parentLinesWithMods = 0;
    let parentLinesWithoutMods = 0;
    checks.filter(c => c.status !== 'voided').forEach(c => {
      (c.items || []).forEach(i => {
        if (i.voided) return;
        const mods = i.mods || [];
        if (mods.length) parentLinesWithMods++; else parentLinesWithoutMods++;
        mods.forEach(m => {
          if (!m || m._instruction) return;
          const key = `${m.id || ''}|${m.name || ''}|${m.label || ''}`;
          const resolved = !!lookupModItem(m);
          if (!seen.has(key)) {
            const entry = { id: m.id || null, name: m.name || null, label: m.label || null, parentName: i.name, count: 0, resolved };
            seen.set(key, entry);
            all.push(entry);
          }
          seen.get(key).count += 1;
        });
      });
    });
    return { entries: all.sort((a, b) => b.count - a.count), parentLinesWithMods, parentLinesWithoutMods };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checks, menuById, menuByName]);

  // ── Stats ──────────────────────────────────────────────────────────────────
  const avgPerDay = days.length ? periodTotal / days.length : 0;
  const topItem = rows[0];
  const dayCount = days.length;
  const itemCount = rows.length;

  // ── CSV export ─────────────────────────────────────────────────────────────
  const exportCsv = () => {
    const headers = [
      { key:'name', label:'Item' },
      { key:'cat',  label:'Category' },
      ...days.map(d => ({ key: d, label: fmtDayFull(d) })),
      { key:'_total', label: metric === 'qty' ? 'Period qty' : 'Period revenue' },
    ];
    const csvRows = visibleRows.map(r => {
      const out = { name: r.name, cat: catLabel[r.cat] || '' };
      days.forEach(d => { out[d] = cellOf(r, d) || ''; });
      out._total = rowTotal(r).toFixed(metric === 'qty' ? 0 : 2);
      return out;
    });
    // Append a column-totals footer row
    const footer = { name: 'TOTAL', cat: '' };
    days.forEach(d => { footer[d] = (totalsByDay[d] || 0).toFixed(metric === 'qty' ? 0 : 2); });
    footer._total = periodTotal.toFixed(metric === 'qty' ? 0 : 2);
    csvRows.push(footer);
    downloadCsv(`item-trend-${metric}-${range?.fromDay}-to-${range?.toDay}.csv`, toCsv(csvRows, headers));
  };

  if (other.loading) return <div style={{ textAlign:'center', padding:'48px 0', color:'var(--t4)', fontSize:16 }}>Loading this site's menu…</div>;
  if (!days.length || rows.length === 0) {
    return <EmptyState icon="trendUp" message="No item sales in this range. Try widening the period."/>;
  }

  return (
    <div>
      {/* Header + filter row */}
      <div style={{ display:'flex', gap:10, alignItems:'center', marginBottom:14, flexWrap:'wrap' }}>
        <select value={metric} onChange={e => setMetric(e.target.value)} style={selectSt}>
          {METRICS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
        <select value={catFilter} onChange={e => setCatFilter(e.target.value)} style={selectSt}>
          <option value="all">All categories</option>
          {cats.map(c => <option key={c} value={c}>{catLabel[c] || c}</option>)}
        </select>
        <select value={dowFilter} onChange={e => setDowFilter(e.target.value)} style={selectSt}>
          <option value="all">Every day of week</option>
          <option value={1}>Mondays only</option>
          <option value={2}>Tuesdays only</option>
          <option value={3}>Wednesdays only</option>
          <option value={4}>Thursdays only</option>
          <option value={5}>Fridays only</option>
          <option value={6}>Saturdays only</option>
          <option value={0}>Sundays only</option>
        </select>
        <select value={topN} onChange={e => setTopN(e.target.value === 'all' ? 'all' : Number(e.target.value))} style={selectSt}>
          {TOP_N_OPTIONS.map(n => <option key={n} value={n}>{n === 'all' ? 'Show all items' : `Top ${n}`}</option>)}
        </select>
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search items…" style={{ ...selectSt, minWidth:160 }}/>
        <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:15, color:'var(--t3)', cursor:'pointer', userSelect:'none' }}
          title="When on, items sold inside a modifier group (e.g. Bueno picked as part of Box of 3) are counted under their own row, with a 'X via Box of 3' breakdown.">
          <input type="checkbox" checked={includeMods} onChange={e => setIncludeMods(e.target.checked)}/>
          Include modifier components
        </label>
        <button onClick={() => setShowDebug(s => !s)} style={{
          padding:'6px 10px', borderRadius:8, background: showDebug ? 'var(--acc-d)' : 'var(--bg3)',
          border:`1px solid ${showDebug ? 'var(--acc-b)' : 'var(--bdr)'}`,
          color: showDebug ? 'var(--acc)' : 'var(--t3)', fontSize:15, cursor:'pointer', fontFamily:'inherit',
          display:'inline-flex', alignItems:'center', gap:6,
        }} title="Diagnostic — shows every mod seen in the period and whether it resolved to a menu item">
          <Icon name="search" size={14}/>Debug mods
        </button>
        <div style={{ flex:1 }}/>
        <ExportBtn onClick={exportCsv}/>
      </div>

      {/* Debug: modifier survey */}
      {showDebug && (
        <div style={{ background:'var(--bg2)', border:'1px solid var(--bdr2)', borderRadius:12, padding:'14px 16px', marginBottom:14 }}>
          <div style={{ fontSize:15, fontWeight:800, color:'var(--t1)', marginBottom:6, display:'flex', alignItems:'center', gap:6 }}>
            <Icon name="search" size={14}/>Modifier diagnostic — what's actually in your closed_checks
          </div>
          <div style={{ fontSize:15, color:'var(--t4)', marginBottom:10, lineHeight:1.5 }}>
            <b>{modSurvey.parentLinesWithMods}</b> parent line item{modSurvey.parentLinesWithMods === 1 ? '' : 's'} have mods,
            <b> {modSurvey.parentLinesWithoutMods}</b> have none.
            Each row below is one unique mod entry. <b>Resolved</b> = matched a menu item by id, name, or label.
            If your Box of 3 sale is missing here, the parent line itself was added without any mods recorded — meaning the cart-add path didn't preserve the donut picks. If it shows as <b>unresolved</b>, the mod is there but the donut name doesn't match any menu_items row (check spelling / casing).
          </div>
          {modSurvey.entries.length === 0 ? (
            <div style={{ fontSize:15, color:'var(--red)', padding:'10px 0', display:'flex', alignItems:'flex-start', gap:6 }}>
              <Icon name="warn" size={14}/>Zero mod entries in this period. Every closed_check items[] row has empty mods[]. The cart-add path that produced these rows did not store mod selections at all. The Box of 3 component picks were lost at add-time.
            </div>
          ) : (
            <div style={{ maxHeight:280, overflowY:'auto', fontFamily:'var(--font-mono)', fontSize:15 }}>
              <table style={{ width:'100%', borderCollapse:'collapse' }}>
                <thead>
                  <tr style={{ background:'var(--bg3)' }}>
                    <th style={dThSt}>count</th>
                    <th style={dThSt}>id</th>
                    <th style={dThSt}>name</th>
                    <th style={dThSt}>label</th>
                    <th style={dThSt}>parent</th>
                    <th style={dThSt}>matched?</th>
                  </tr>
                </thead>
                <tbody>
                  {modSurvey.entries.slice(0, 50).map((e, idx) => (
                    <tr key={idx} style={{ background: e.resolved ? 'transparent' : 'rgba(239,68,68,0.06)' }}>
                      <td style={dTdSt}>{e.count}</td>
                      <td style={dTdSt}>{e.id || <span style={{ color:'var(--red)' }}>—</span>}</td>
                      <td style={dTdSt}>{e.name || <span style={{ color:'var(--red)' }}>—</span>}</td>
                      <td style={dTdSt}>{e.label || '—'}</td>
                      <td style={dTdSt}>{e.parentName}</td>
                      <td style={{ ...dTdSt, color: e.resolved ? 'var(--grn)' : 'var(--red)', fontWeight:700 }}>
                        {e.resolved ? '✓' : '✗ no menu item'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {modSurvey.entries.length > 50 && (
                <div style={{ marginTop:6, color:'var(--t4)', fontSize:15 }}>… {modSurvey.entries.length - 50} more entries hidden.</div>
              )}
            </div>
          )}
        </div>
      )}

      {/* KPI tiles */}
      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(180px, 1fr))', gap:10, marginBottom:14 }}>
        <StatTile label={metric === 'qty' ? 'Total units' : 'Total revenue'}
          value={metric === 'qty' ? fmtN(periodTotal) : fmt(periodTotal)}
          sub={`across ${dayCount} day${dayCount === 1 ? '' : 's'}`}/>
        <StatTile label="Items sold" value={fmtN(itemCount)} sub={`top ${visibleRows.length} shown`}/>
        <StatTile label={metric === 'qty' ? 'Avg / day' : 'Avg / day'}
          value={metric === 'qty' ? fmtN(avgPerDay) : fmt(avgPerDay)}
          sub="period total ÷ days"/>
        {topItem && (
          <StatTile label="Top seller"
            value={topItem.name.length > 18 ? topItem.name.slice(0,18) + '…' : topItem.name}
            sub={metric === 'qty' ? `${fmtN(topItem.total)} units` : `${fmt(topItem.totalRev)}`}/>
        )}
      </div>

      {/* Matrix */}
      <div style={{ background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:12, overflow:'hidden' }}>
        <div style={{ overflowX:'auto', WebkitOverflowScrolling:'touch' }}>
          <table style={{ borderCollapse:'collapse', width:'max-content', minWidth:'100%', fontSize:15, fontFamily:'inherit' }}>
            <thead>
              <tr>
                <th style={thStickySt}>Item</th>
                <th style={{ ...thSt, textAlign:'left', minWidth:120, position:'sticky', left:200, background:'var(--bg2)', zIndex:2, borderRight:'1px solid var(--bdr2)' }}>Category</th>
                {days.map(d => (
                  <th key={d} title={fmtDayFull(d)} style={thDaySt}>{fmtDayHeader(d)}</th>
                ))}
                <th style={{ ...thSt, textAlign:'right', borderLeft:'2px solid var(--bdr2)', position:'sticky', right:0, background:'var(--bg2)' }}>Total</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map((r, idx) => (
                <tr key={r.name} style={{ background: idx % 2 ? 'var(--bg)' : 'transparent' }}>
                  <td style={{ ...tdStickySt, background: idx % 2 ? 'var(--bg)' : 'var(--bg1)' }}>
                    <div>{r.name}</div>
                    {(() => {
                      const entries = Object.entries(r.sources || {});
                      const viaParents = entries.filter(([s]) => s !== SRC_STANDALONE);
                      const standalone = r.sources?.[SRC_STANDALONE] || 0;
                      if (!viaParents.length) return null;
                      const parts = [];
                      viaParents
                        .sort((a, b) => b[1] - a[1])
                        .slice(0, 3) // cap to avoid runaway widths
                        .forEach(([parent, q]) => parts.push(`${fmtN(q)} in ${parent}`));
                      if (standalone > 0) parts.push(`${fmtN(standalone)} standalone`);
                      return (
                        <div style={{ fontSize:15, color:'var(--t4)', marginTop:2, fontStyle:'italic' }}>
                          {parts.join(' · ')}
                          {viaParents.length > 3 ? ` · +${viaParents.length - 3} more sources` : ''}
                        </div>
                      );
                    })()}
                  </td>
                  <td style={{ ...tdSt, color:'var(--t4)', fontSize:15, position:'sticky', left:200, background: idx % 2 ? 'var(--bg)' : 'var(--bg1)', borderRight:'1px solid var(--bdr2)' }}>
                    {catLabel[r.cat] || '—'}
                  </td>
                  {days.map(d => {
                    const v = cellOf(r, d);
                    const intensity = v > 0 ? Math.min(1, v / cellMax) : 0;
                    const bg = v === 0 ? 'transparent' : `rgba(232, 160, 32, ${0.08 + intensity * 0.55})`;
                    return (
                      <td key={d} title={`${r.name} · ${fmtDayFull(d)}: ${metric === 'qty' ? fmtN(v) : fmt(v)}`}
                        style={{ ...tdDaySt, background:bg }}>
                        {v > 0 ? (metric === 'qty' ? fmtN(v) : fmt(v)) : ''}
                      </td>
                    );
                  })}
                  <td style={{ ...tdSt, textAlign:'right', fontWeight:800, color:'var(--acc)', fontFamily:'var(--font-mono)', borderLeft:'2px solid var(--bdr2)', position:'sticky', right:0, background: idx % 2 ? 'var(--bg)' : 'var(--bg1)' }}>
                    {metric === 'qty' ? fmtN(rowTotal(r)) : fmt(rowTotal(r))}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr style={{ background:'var(--bg2)', borderTop:'2px solid var(--bdr2)' }}>
                <td style={{ ...tdStickySt, background:'var(--bg2)', fontWeight:800, color:'var(--t1)' }}>TOTAL</td>
                <td style={{ ...tdSt, position:'sticky', left:200, background:'var(--bg2)', borderRight:'1px solid var(--bdr2)' }}/>
                {days.map(d => {
                  const v = totalsByDay[d] || 0;
                  return (
                    <td key={d} style={{ ...tdDaySt, fontWeight:800, color:'var(--t1)' }}>
                      {v > 0 ? (metric === 'qty' ? fmtN(v) : fmt(v)) : ''}
                    </td>
                  );
                })}
                <td style={{ ...tdSt, textAlign:'right', fontWeight:800, color:'var(--acc)', fontFamily:'var(--font-mono)', borderLeft:'2px solid var(--bdr2)', position:'sticky', right:0, background:'var(--bg2)' }}>
                  {metric === 'qty' ? fmtN(periodTotal) : fmt(periodTotal)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </div>

      {topN !== 'all' && rows.length > visibleRows.length && (
        <div style={{ marginTop:10, fontSize:15, color:'var(--t4)' }}>
          Showing top {visibleRows.length} of {rows.length} items.
          <button onClick={() => setTopN('all')} style={{
            marginLeft:8, background:'transparent', border:'none', color:'var(--acc)',
            fontFamily:'inherit', fontSize:15, cursor:'pointer', textDecoration:'underline',
          }}>Show all</button>
        </div>
      )}
    </div>
  );
}

// ── Cell styles ──────────────────────────────────────────────────────────────
const selectSt  = { padding:'6px 10px', borderRadius:8, background:'var(--bg3)', border:'1px solid var(--bdr)', color:'var(--t2)', fontSize:15, cursor:'pointer', fontFamily:'inherit' };
const thSt      = { padding:'10px 12px', textAlign:'right', fontSize:15, fontWeight:700, color:'var(--t4)', borderBottom:'1px solid var(--bdr2)', background:'var(--bg2)', whiteSpace:'nowrap' };
const thStickySt = { ...thSt, textAlign:'left', position:'sticky', left:0, zIndex:3, minWidth:200, borderRight:'1px solid var(--bdr2)' };
const thDaySt   = { ...thSt, minWidth:54, padding:'10px 6px' };
const tdSt      = { padding:'8px 12px', whiteSpace:'nowrap' };
const tdStickySt = { ...tdSt, position:'sticky', left:0, zIndex:1, fontWeight:600, color:'var(--t1)', borderRight:'1px solid var(--bdr2)' };
const tdDaySt   = { ...tdSt, textAlign:'right', fontFamily:'var(--font-mono)', fontSize:15, color:'var(--t2)', padding:'8px 6px', borderRight:'1px solid var(--bdr)' };
const dThSt = { padding:'6px 8px', textAlign:'left', fontSize:15, fontWeight:700, color:'var(--t4)', borderBottom:'1px solid var(--bdr2)' };
const dTdSt = { padding:'4px 8px', borderBottom:'1px solid var(--bdr)', whiteSpace:'nowrap', maxWidth:200, overflow:'hidden', textOverflow:'ellipsis' };

// ─────────────────────────────────────────────────────────────────────────────
// Several sites: one matrix per currency, items down, business days across, every site's
// sales added in. Each site's lines are read against ITS OWN menu (a product id is a per site
// copy) and bucketed on ITS OWN business day; a shared product is one row across the sites,
// with the split by site under its name. The day axis is the range's business days, the same
// days at every site. Across several sites the shell caps this report at 7 days.
// ─────────────────────────────────────────────────────────────────────────────
function ItemTrendSites(props) {
  const { fmtN, range } = props;
  const { parts, blocks } = useParts(props);
  const { menus, loading, failed } = useSiteMenus(parts);
  const [metric, setMetric] = useState('qty');
  const [topN, setTopN] = useState(50);
  const [search, setSearch] = useState('');
  const [catFilter, setCatFilter] = useState('all');
  const [dowFilter, setDowFilter] = useState('all');
  const [includeMods, setIncludeMods] = useState(true);

  const days = useMemo(
    () => rangeDays(range).filter(d => dowFilter === 'all' || Number(dowFilter) === weekdayOf(d)),
    [range, dowFilter]
  );

  // Each site on its own clock, then the group.
  const perSite = useMemo(() => new Map(parts.map(p => [p.id,
    siteTrendRows(p.rows, menus[p.id] || null, { dayOf: ts => dayOfCheck(ts, p.site.range || p.clock), days, includeMods }),
  ])), [parts, menus, days, includeMods]);

  const joinedOf = (block) => {
    let rows = joinTrendRows(block.parts.map(p => ({ siteId: p.id, rows: perSite.get(p.id).rows })));
    if (catFilter !== 'all') rows = rows.filter(r => r.catKey === catFilter);
    if (search.trim()) { const q = search.trim().toLowerCase(); rows = rows.filter(r => r.name.toLowerCase().includes(q)); }
    rows.sort((a, b) => (metric === 'qty' ? b.total - a.total : b.totalRev - a.totalRev));
    return rows;
  };
  const cats = useMemo(() => {
    const seen = new Map();
    for (const { rows } of perSite.values()) for (const r of rows) if (r.catKey && r.catLabel && !seen.has(r.catKey)) seen.set(r.catKey, r.catLabel);
    return [...seen.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [perSite]);

  const cellOf = (r, d) => (metric === 'qty' ? (r.byDay[d] || 0) : (r.byDayRev[d] || 0));
  const rowTotal = (r) => (metric === 'qty' ? r.total : r.totalRev);
  const show = (fmt, v) => (metric === 'qty' ? fmtN(v) : fmt(v));

  const exportCsv = () => {
    const headers = [
      { key:'currency', label:'Currency' },
      { key:'name', label:'Item' },
      { key:'cat',  label:'Category' },
      ...days.map(d => ({ key: d, label: fmtDayFull(d) })),
      { key:'_total', label: metric === 'qty' ? 'Period qty' : 'Period revenue' },
    ];
    const line = (r, siteName, currency) => {
      const out = { siteName, currency, name: r.name, cat: r.catLabel || '' };
      days.forEach(d => { out[d] = cellOf(r, d) || ''; });
      out._total = rowTotal(r).toFixed(metric === 'qty' ? 0 : 2);
      return out;
    };
    const rows = [];
    for (const p of parts) for (const r of perSite.get(p.id).rows) rows.push(line(r, p.name, p.currency || ''));
    for (const b of blocks) if (b.parts.length > 1) for (const r of joinedOf(b)) rows.push(line(r, `All ${b.parts.length} sites`, b.currency || ''));
    exportSites(`item-trend-${metric}-${range?.fromDay}-to-${range?.toDay}`, rows, headers);
  };

  if (loading) return <div style={{ textAlign:'center', padding:'48px 0', color:'var(--t4)', fontSize:16 }}>Loading each site's menu…</div>;
  if (!days.length || parts.every(p => perSite.get(p.id).rows.length === 0)) {
    return <EmptyState icon="trendUp" message="No item sales at these sites in this range. Try widening the period."/>;
  }

  return (
    <div>
      <SplitHeader parts={parts} chips={false} onExport={exportCsv}>
        {failed.map(id => <div key={id} style={{ color:'var(--amber)' }}>{parts.find(x => x.id === id)?.name || id}: the menu could not be read, so its products are matched by name.</div>)}
      </SplitHeader>
      <div style={{ display:'flex', gap:10, alignItems:'center', marginBottom:14, flexWrap:'wrap' }}>
        <select value={metric} onChange={e => setMetric(e.target.value)} style={selectSt}>
          {METRICS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}
        </select>
        <select value={catFilter} onChange={e => setCatFilter(e.target.value)} style={selectSt}>
          <option value="all">All categories</option>
          {cats.map(([k, label]) => <option key={k} value={k}>{label}</option>)}
        </select>
        <select value={dowFilter} onChange={e => setDowFilter(e.target.value)} style={selectSt}>
          <option value="all">Every day of week</option>
          <option value={1}>Mondays only</option>
          <option value={2}>Tuesdays only</option>
          <option value={3}>Wednesdays only</option>
          <option value={4}>Thursdays only</option>
          <option value={5}>Fridays only</option>
          <option value={6}>Saturdays only</option>
          <option value={0}>Sundays only</option>
        </select>
        <select value={topN} onChange={e => setTopN(e.target.value === 'all' ? 'all' : Number(e.target.value))} style={selectSt}>
          {TOP_N_OPTIONS.map(n => <option key={n} value={n}>{n === 'all' ? 'Show all items' : `Top ${n}`}</option>)}
        </select>
        <input value={search} onChange={e => setSearch(e.target.value)} placeholder="Search items…" style={{ ...selectSt, minWidth:160 }}/>
        <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:15, color:'var(--t3)', cursor:'pointer', userSelect:'none' }}>
          <input type="checkbox" checked={includeMods} onChange={e => setIncludeMods(e.target.checked)}/>
          Include modifier components
        </label>
      </div>

      <Blocks blocks={blocks}>{b => {
        const rows = joinedOf(b);
        const visible = topN === 'all' ? rows : rows.slice(0, Number(topN));
        const periodTotal = rows.reduce((s, r) => s + rowTotal(r), 0);
        const totalsByDay = {};
        for (const r of rows) for (const d of days) totalsByDay[d] = (totalsByDay[d] || 0) + cellOf(r, d);
        const vals = [];
        visible.forEach(r => days.forEach(d => { const v = cellOf(r, d); if (v > 0) vals.push(v); }));
        vals.sort((a, c) => a - c);
        const cellMax = vals.length ? (vals[Math.floor(vals.length * 0.95)] || vals[vals.length - 1] || 1) : 1;
        const site = b.parts.map(p => {
          const mine = perSite.get(p.id).rows;
          return { part: p, cells: { items: mine.length, total: mine.reduce((s, r) => s + rowTotal(r), 0) } };
        });
        const all = { items: rows.length, total: periodTotal };
        const top = rows[0];
        return (
          <>
            <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(180px, 1fr))', gap:10, marginBottom:14 }}>
              <StatTile label={metric === 'qty' ? 'Total units' : 'Total revenue'} value={show(b.fmt, periodTotal)} sub={`across ${days.length} day${days.length === 1 ? '' : 's'} at ${b.parts.length} sites`}/>
              <StatTile label="Items sold" value={fmtN(rows.length)} sub={`top ${visible.length} shown · shared products counted once`}/>
              <StatTile label="Avg / day" value={show(b.fmt, days.length ? periodTotal / days.length : 0)} sub="period total ÷ days"/>
              {top && <StatTile label="Top seller" value={top.name.length > 18 ? top.name.slice(0, 18) + '…' : top.name} sub={metric === 'qty' ? `${fmtN(top.total)} units` : b.fmt(top.totalRev)}/>}
            </div>
            <SiteRows block={b} rows={site} total={all} columns={[
              { label:'Items', cell: c => fmtN(c.items) },
              { label: metric === 'qty' ? 'Units' : 'Revenue', cell: (c, f) => show(f, c.total), color:'var(--acc)' },
            ]}/>
            <div style={{ background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:12, overflow:'hidden', marginBottom:14 }}>
              <div style={{ overflowX:'auto', WebkitOverflowScrolling:'touch' }}>
                <table style={{ borderCollapse:'collapse', width:'max-content', minWidth:'100%', fontSize:15, fontFamily:'inherit' }}>
                  <thead>
                    <tr>
                      <th style={thStickySt}>Item</th>
                      <th style={{ ...thSt, textAlign:'left', minWidth:120, position:'sticky', left:200, background:'var(--bg2)', zIndex:2, borderRight:'1px solid var(--bdr2)' }}>Category</th>
                      {days.map(d => <th key={d} title={fmtDayFull(d)} style={thDaySt}>{fmtDayHeader(d)}</th>)}
                      <th style={{ ...thSt, textAlign:'right', borderLeft:'2px solid var(--bdr2)', position:'sticky', right:0, background:'var(--bg2)' }}>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((r, idx) => {
                      const viaParents = Object.entries(r.sources || {}).filter(([s]) => s !== TREND_STANDALONE).sort((x, y) => y[1] - x[1]);
                      const bySite = b.parts.map(p => ({ p, v: r.bySite[p.id] ? (metric === 'qty' ? r.bySite[p.id].total : r.bySite[p.id].totalRev) : 0 })).filter(x => x.v > 0);
                      return (
                        <tr key={r.key} style={{ background: idx % 2 ? 'var(--bg)' : 'transparent' }}>
                          <td style={{ ...tdStickySt, background: idx % 2 ? 'var(--bg)' : 'var(--bg1)' }}>
                            <div>{r.name}</div>
                            <div style={{ fontSize:15, color:'var(--t4)', marginTop:2 }}>
                              {bySite.map(x => `${x.p.short} ${show(b.fmt, x.v)}`).join(' · ')}
                            </div>
                            {viaParents.length > 0 && (
                              <div style={{ fontSize:15, color:'var(--t4)', marginTop:2, fontStyle:'italic' }}>
                                {viaParents.slice(0, 3).map(([parent, q]) => `${fmtN(q)} in ${parent}`).join(' · ')}
                                {r.sources[TREND_STANDALONE] > 0 ? ` · ${fmtN(r.sources[TREND_STANDALONE])} standalone` : ''}
                                {viaParents.length > 3 ? ` · +${viaParents.length - 3} more sources` : ''}
                              </div>
                            )}
                          </td>
                          <td style={{ ...tdSt, color:'var(--t4)', fontSize:15, position:'sticky', left:200, background: idx % 2 ? 'var(--bg)' : 'var(--bg1)', borderRight:'1px solid var(--bdr2)' }}>{r.catLabel || '—'}</td>
                          {days.map(d => {
                            const v = cellOf(r, d);
                            const intensity = v > 0 ? Math.min(1, v / cellMax) : 0;
                            return (
                              <td key={d} title={`${r.name} · ${fmtDayFull(d)}: ${show(b.fmt, v)}`} style={{ ...tdDaySt, background: v === 0 ? 'transparent' : `rgba(232, 160, 32, ${0.08 + intensity * 0.55})` }}>
                                {v > 0 ? show(b.fmt, v) : ''}
                              </td>
                            );
                          })}
                          <td style={{ ...tdSt, textAlign:'right', fontWeight:800, color:'var(--acc)', fontFamily:'var(--font-mono)', borderLeft:'2px solid var(--bdr2)', position:'sticky', right:0, background: idx % 2 ? 'var(--bg)' : 'var(--bg1)' }}>{show(b.fmt, rowTotal(r))}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr style={{ background:'var(--bg2)', borderTop:'2px solid var(--bdr2)' }}>
                      <td style={{ ...tdStickySt, background:'var(--bg2)', fontWeight:800, color:'var(--t1)' }}>TOTAL</td>
                      <td style={{ ...tdSt, position:'sticky', left:200, background:'var(--bg2)', borderRight:'1px solid var(--bdr2)' }}/>
                      {days.map(d => <td key={d} style={{ ...tdDaySt, fontWeight:800, color:'var(--t1)' }}>{totalsByDay[d] > 0 ? show(b.fmt, totalsByDay[d]) : ''}</td>)}
                      <td style={{ ...tdSt, textAlign:'right', fontWeight:800, color:'var(--acc)', fontFamily:'var(--font-mono)', borderLeft:'2px solid var(--bdr2)', position:'sticky', right:0, background:'var(--bg2)' }}>{show(b.fmt, periodTotal)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
            {topN !== 'all' && rows.length > visible.length && (
              <div style={{ marginTop:-6, marginBottom:14, fontSize:15, color:'var(--t4)' }}>
                Showing top {visible.length} of {rows.length} items.
                <button onClick={() => setTopN('all')} style={{ marginLeft:8, background:'transparent', border:'none', color:'var(--acc)', fontFamily:'inherit', fontSize:15, cursor:'pointer', textDecoration:'underline' }}>Show all</button>
              </div>
            )}
          </>
        );
      }}</Blocks>
      <div style={{ padding:'10px 12px', background:'var(--bg3)', border:'1px dashed var(--bdr)', borderRadius:8, fontSize:15, color:'var(--t4)', lineHeight:1.7 }}>
        ⓘ Each column is a business day; each site's sales fall on its own business day. A product shared across sites is one row, with the split by site under its name. The CSV has one row per item per site, then the group.
      </div>
    </div>
  );
}

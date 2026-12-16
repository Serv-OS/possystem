import { useState, useMemo, useEffect, useRef } from 'react';
import { useStore } from '../store';
import { MENU_ITEMS, ALLERGENS } from '../data/seed';
import ProductModal, { AllergenModal } from '../components/ProductModal';
import InlineItemFlow from '../components/InlineItemFlow';
import { isOptionOnlyItem, optionOnlyCategoryIds } from '../lib/menuRules';
import { isSoldAs, notSoldAsWords } from '../lib/soldAs';
import { channelVisible } from '../lib/channelMenu';
import { comboPosOnly, comboNotHereWords, displayOrder, lineShow, comboHasSteps, comboSteps, comboUnsellable, comboIsFixed, startingPicks, comboMissing, isComboPick, isComboParent } from '../lib/combo.js';
// 5.12.126 (Combos, stage 4): a Combo with steps is built for the round in the POS's own ComboFlow,
// priced as a bar tab on the bar's menu, and goes on the round as its own line plus one line per pick.
import ComboFlow from '../components/ComboFlow';
import { comboOrderLines, comboPosContext } from '../lib/comboLines';
import CheckoutModal from './CheckoutModal';
import TabPreAuthTerminal from '../components/TabPreAuthTerminal';
import { getNextOrderRefLocal, fetchMenuCategoryLinks } from '../lib/db';
import { linkedCategoryIdSet, categoryVisibleInMenu, allowedCategoryIds, itemInAllowedCats } from '../lib/menuMembership';
import { sortCategoriesForMenu, menuById } from '../lib/menuCategoryOrder';
import { getActiveLocationSync, ensureAuthToken, isMock } from '../lib/supabase';
import { confirmLinkBeforeCard } from '../lib/deviceLink';
import { holdPaymentBusy } from '../lib/paymentBusy';
import { usePaymentBusy } from '../lib/usePaymentBusy';
import { usableOrderRef } from '../lib/payments/terminalJobCloser';
import { isTrainingMode } from '../lib/trainingMode';
import { money, currencySymbol } from '../lib/currency';
import { kitchenOverride, receiptOverride } from '../lib/itemDisplay';
import { giftRecordFrom } from '../lib/giftCommit';
import { singleTender } from '../lib/accounting/tenders';
import { creditDiscountsFromPayment, stampDiscountAmounts, shownCheckDiscounts } from '../lib/taxBasis';
import DiscountModal from '../components/DiscountModal';
import { tabBill, tabCloseTax } from '../lib/barTabTax';
import { tillLineTaxRefs, tillLineTaxFields, tillLineCat, tillLineCats, tillLineUnitPrice, addToRoundLines } from '../lib/tillLine';
import { resolveItemPrice, variantFromPrice, refusesNoPriceLine } from '../lib/menuPricing';
import { resolveActiveMenu } from '../lib/menus/resolveActiveMenu';
import { compareMenuItems } from '../lib/menuItemOrder.js';
import { Icon, EmojiIcon } from '../components/ServOSIcons';
import { activeText, activeWord } from '../lib/venueWords.js';   // 5.12.313: UK and US words
import { localeTimeString } from '../lib/venueDates.js';   // 5.12.313: the venue's way

const CAT_META = {
  quick:    { icon:'bolt', color:'#e8a020' },
  starters: { icon:'salad', color:'#22c55e' },
  mains:    { icon:'utensils', color:'#3b82f6' },
  pizza:    { icon:'pizza', color:'#f07020' },
  sides:    { icon:'utensils', color:'#a855f7' },
  desserts: { icon:'dessert', color:'#e84066' },
  drinks:   { icon:'wine', color:'#e84040' },
  cocktails:{ icon:'cocktail', color:'#22d3ee' },
};

const STATUS_META = {
  open:    { color:'#22c55e', bg:'rgba(34,197,94,.1)',   label:'Open'    },
  running: { color:'#f97316', bg:'rgba(249,115,22,.1)',  label:'Running' },
  closing: { color:'#e8a020', bg:'rgba(232,160,32,.1)',  label:'Closing' },
  closed:  { color:'#5c5a64', bg:'rgba(92,90,100,.1)',   label:'Closed'  },
};

function timeOpen(date) {
  if (!date) return '0m';
  const t = date instanceof Date ? date.getTime() : typeof date === 'string' ? new Date(date).getTime() : Number(date);
  const mins = Math.max(0, Math.floor((Date.now() - t) / 60000));
  if (mins < 60) return `${mins}m`;
  return `${Math.floor(mins/60)}h ${mins%60}m`;
}

// ─── Open Tab Modal ──────────────────────────────────────────────────────────
function OpenTabModal({ onConfirm, onCancel }) {
  const { tables, tabs } = useStore();
  const [name, setName]           = useState('');
  const [seatId, setSeatId]       = useState('');
  const [linked, setLinked]       = useState('');   // table id
  // v5.5.324: pre-auth now places a REAL card hold on the reader at open, so it
  // defaults OFF — staff opt in per tab. (It was on-by-default while cosmetic;
  // leaving it on would force a card tap on every tab open.)
  const [preAuth, setPreAuth]     = useState(false);
  const [preAmt, setPreAmt]       = useState('50');
  const [note, setNote]           = useState('');
  // v4.6.26: derive bar seats from floor plan. Each seat is { id, label, busy }.
  const busySeatIds = new Set((tabs||[]).filter(t=>t.status!=='closed'&&t.tableId).map(t=>t.tableId));
  const barSeats = (tables||[]).filter(t=>t.section==='bar').map(t=>({
    id: t.id, label: t.label || String(t.id).toUpperCase(), busy: busySeatIds.has(t.id),
  })).sort((a,b) => a.label.localeCompare(b.label, undefined, { numeric: true, sensitivity: 'base' }));
  // ^ natural sort so B1, B2, ..., B10 display in expected order (not B1, B10, B2).
  const openTables = tables.filter(t=>t.section==='bar' && (t.status==='open'||t.status==='available'));

  return (
    <div className="modal-back">
      <div style={{ background:'var(--bg2)', border:'1px solid var(--bdr2)', borderRadius:20, width:'100%', maxWidth:400, padding:24, boxShadow:'var(--sh3)' }}>
        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:20 }}>
          <div style={{ fontSize:17, fontWeight:700, color:'var(--t1)' }}>Open bar tab</div>
          <button onClick={onCancel} style={{ background:'none', border:'none', color:'var(--t3)', cursor:'pointer', fontSize:22 }}>×</button>
        </div>

        <div style={{ display:'flex', flexDirection:'column', gap:14 }}>
          <div>
            <label style={labelStyle}>Tab name <span style={{color:'var(--red)'}}>*</span></label>
            <input className="input" placeholder="Guest name or party name" value={name} onChange={e=>setName(e.target.value)} autoFocus/>
          </div>

          <div>
            <label style={labelStyle}>Bar seat (optional)</label>
            {/* v5.5.742: grid that WRAPS — a flat flex row overflowed the modal once a venue had many
                bar seats (B1…B15 + Roaming spilled outside the card). auto-fill wraps into rows. */}
            <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(46px, 1fr))', gap:6 }}>
              {barSeats.length===0 && (
                <div style={{ gridColumn:'1 / -1', padding:'8px 4px', borderRadius:8, background:'var(--bg3)', color:'var(--t4)', fontSize:11, fontStyle:'italic', textAlign:'center' }}>
                  No bar seats on your floor plan. Roaming only.
                </div>
              )}
              {barSeats.map(s=>(
                <button key={s.id} disabled={s.busy} onClick={()=>setSeatId(s.id===seatId?'':s.id)} style={{
                  padding:'8px 4px', borderRadius:8, cursor:s.busy?'not-allowed':'pointer', fontFamily:'inherit',
                  border:`1.5px solid ${seatId===s.id?'var(--acc)':'var(--bdr)'}`,
                  background:seatId===s.id?'var(--acc-d)':'var(--bg3)',
                  color:seatId===s.id?'var(--acc)':(s.busy?'var(--t4)':'var(--t2)'), fontSize:13, fontWeight:700,
                  opacity:s.busy?0.5:1,
                }} title={s.busy?'Seat already has an open tab':''}>{s.label}{s.busy?' \u00B7':''}</button>
              ))}
              <button onClick={()=>setSeatId('')} style={{
                gridColumn:'span 2', padding:'8px 4px', borderRadius:8, cursor:'pointer', fontFamily:'inherit',
                border:`1.5px solid ${'roaming'===seatId||seatId===''?'var(--acc)':'var(--bdr)'}`,
                background:'roaming'===seatId||seatId===''?'var(--acc-d)':'var(--bg3)',
                color:'roaming'===seatId||seatId===''?'var(--acc)':'var(--t2)', fontSize:12, fontWeight:700, whiteSpace:'nowrap',
              display:'inline-flex', alignItems:'center', justifyContent:'center', gap:6,
              }}><Icon name="walk" size={14} />Roaming</button>
            </div>
          </div>

          <div>
            <label style={labelStyle}>Link to table (optional)</label>
            <select value={linked} onChange={e=>setLinked(e.target.value)} style={{ width:'100%', height:40, background:'var(--bg3)', border:'1px solid var(--bdr2)', borderRadius:10, padding:'0 12px', color:'var(--t1)', fontFamily:'inherit', fontSize:13, outline:'none' }}>
              <option value="">No table — bar only</option>
              {openTables.map(t=><option key={t.id} value={t.id}>{t.label} (covers {t.covers})</option>)}
            </select>
          </div>

          <div>
            <label style={labelStyle}>Tab note (optional)</label>
            <input className="input" placeholder="Birthday, celebrating, VIP..." value={note} onChange={e=>setNote(e.target.value)}/>
          </div>

          <div style={{ background:'var(--bg3)', borderRadius:12, padding:'12px 14px', border:'1px solid var(--bdr)' }}>
            <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom: preAuth ? 10 : 0 }}>
              <div>
                <div style={{ fontSize:13, fontWeight:600, color:'var(--t1)' }}>Card {activeWord('pre-authorisation')}</div>
                <div style={{ fontSize:11, color:'var(--t3)', marginTop:1 }}>Places a hold on card — no charge until tab closes</div>
              </div>
              <button onClick={()=>setPreAuth(p=>!p)} style={{
                width:40, height:22, borderRadius:11, cursor:'pointer', border:'none', transition:'all .2s',
                background:preAuth?'var(--acc)':'var(--bg5)', position:'relative', flexShrink:0,
              }}>
                <div style={{ width:16, height:16, borderRadius:'50%', background:'#fff', position:'absolute', top:3, transition:'left .2s', left:preAuth?20:3 }}/>
              </button>
            </div>
            {preAuth && (
              <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                <span style={{ fontSize:13, color:'var(--t3)' }}>Hold amount</span>
                <div style={{ display:'flex', gap:4, marginLeft:'auto' }}>
                  {['20','50','100','200'].map(a=>(
                    <button key={a} onClick={()=>setPreAmt(a)} style={{
                      padding:'4px 10px', borderRadius:8, cursor:'pointer', fontFamily:'inherit',
                      border:`1px solid ${preAmt===a?'var(--acc)':'var(--bdr)'}`,
                      background:preAmt===a?'var(--acc-d)':'transparent',
                      color:preAmt===a?'var(--acc)':'var(--t3)', fontSize:12, fontWeight:600,
                    }}>{currencySymbol()}{a}</button>
                  ))}
                </div>
              </div>
            )}
          </div>

        </div>

        <div style={{ display:'flex', gap:8, marginTop:20 }}>
          <button className="btn btn-ghost" style={{ flex:1 }} onClick={onCancel}>Cancel</button>
          <button className="btn btn-acc" style={{ flex:2, height:46 }}
            disabled={!name.trim()}
            onClick={() => {
              // v4.6.26: seatId state holds table id. Resolve to { label, tableId }.
              const seat = barSeats.find(s=>s.id===seatId);
              const displayLabel = seat ? seat.label : (seatId || null);
              const resolvedTableId = linked || (seat ? seat.id : null);
              onConfirm({ name, seatId:displayLabel, tableId:resolvedTableId, preAuth, preAuthAmount:parseInt(preAmt)||50, note });
            }}>
            Open tab →
          </button>
        </div>
      </div>
    </div>
  );
}

const labelStyle = { display:'block', fontSize:11, fontWeight:700, color:'var(--t2)', textTransform:'uppercase', letterSpacing:'.06em', marginBottom:6 };

// ─── Main Bar Surface ─────────────────────────────────────────────────────────
export default function BarSurface() {
  const { tabs, activeTabId, setActiveTab, openTab, addRoundToTab, updateTabNote, updateTabStatus, setTabHold, closeTab, voidTabRound, seedTabs, showToast, eightySixIds, allergens, setPendingItem, clearPendingItem, pendingItem, menuCategories, quickScreenIds, menuItems: storeMenuItems, modifierGroupDefs, menus, deviceConfig, staff, recordWalkInClosedCheck } = useStore();

  const [showOpenModal, setShowOpenModal]   = useState(false);
  const [cat, setCat]                       = useState('all');
  const [search, setSearch]                 = useState('');
  const [roundItems, setRoundItems]         = useState([]);  // items being built for next round
  const [barCombo, setBarCombo]             = useState(null); // 5.12.126: a Combo with steps being built for the round
  const [roundNote, setRoundNote]           = useState('');
  const [modalItem, setModalItem]           = useState(null);
  const [editingNote, setEditingNote]       = useState(false);
  const [noteVal, setNoteVal]               = useState('');
  const [voidConfirm, setVoidConfirm]       = useState(null); // { tabId, roundId, rNum }
  const [showTabFilter, setShowTabFilter]   = useState('active'); // active | all
  // v5.5.791: round panel follows adds — the just-added (or qty-merged) round
  // line is scrolled into view and flashed, same pattern as the POS order panel.
  // Diffed against the previous uid→qty map so unrelated re-renders never re-trigger.
  const roundListRef = useRef(null);
  const prevRoundLinesRef = useRef(null);   // Map<uid, qty> | null
  const prevRoundTabRef = useRef(null);
  const roundFlashTimerRef = useRef(null);
  const [flashRoundUid, setFlashRoundUid] = useState(null);

  // v5.9.72: the demo tabs are for MOCK mode only. On a real venue this seeded TAB-001 / TAB-002
  // (ids t-demo1 / t-demo2, the same at every venue) and the queue sync published them as real
  // tabs (Coffee Boy Leeds, 25 Sep 2026).
  useEffect(() => { if (tabs.length===0 && isMock) seedTabs(); }, []);

  const activeTab = tabs.find(t=>t.id===activeTabId);
  const filteredTabs = tabs.filter(t=>showTabFilter==='active' ? t.status!=='closed' : true);

  // Determine active menu for this device
  const deviceMenuId = deviceConfig?.menuId;
  // v5.5.741: mirror the POS — a menu owns a category via menuCategories.menuId OR the
  // menu_category_links join table ("assign categories to a menu"). The bar previously only matched
  // menuId, so linked categories showed on the POS but never on the bar for the same device menu.
  // v5.7.18 - store links win; local fetch is a backstop that re-runs when
  // the location resolves (see POSSurface, same fix).
  const _storeLinks = useStore(s => s.categoryLinks);
  const _locIdForLinks = useStore(s => s.location?.id);
  const [_localLinks, _setLocalLinks] = useState([]);
  useEffect(() => {
    let alive = true;
    (async () => {
      try { const { data } = await fetchMenuCategoryLinks(); if (alive) _setLocalLinks(data || []); }
      catch (e) { console.warn('[BarSurface] fetchMenuCategoryLinks failed:', e?.message || e); }
    })();
    return () => { alive = false; };
  }, [_locIdForLinks]);
  const _categoryLinks = (_storeLinks && _storeLinks.length) ? _storeLinks : _localLinks;
  // 19 Oct 2026 (v5.11.78, channel parity): the menu a bar tab PRICES on is the one the till's own
  // resolver picks for this device (POSSurface does exactly this: the device pin on its schedule,
  // else the timed or default menu, on the venue clock, re-read every minute), and it is mirrored
  // into the store so the size buttons show it too. A tab used to charge the base price whatever
  // menu was on (a Half on the Bar menu: 2.85 on a tab, 1.23 at the counter). Which categories the
  // bar SHOWS is unchanged (the pinned menu's, or every category).
  const [_barClock, _setBarClock] = useState(0);
  useEffect(() => { const t = setInterval(() => _setBarClock((n) => n + 1), 60_000); return () => clearInterval(t); }, []);
  const _barTz = useStore(s => s.locationConfig?.timezone) || 'Europe/London';
  const barMenuId = useMemo(() => resolveActiveMenu({
    menus,
    categories: menuCategories,
    links: _categoryLinks,
    pinnedMenuId: deviceConfig?.menuId,
    timezone: _barTz,
  }), [menus, deviceConfig?.menuId, menuCategories, _categoryLinks, _barClock, _barTz]); // eslint-disable-line react-hooks/exhaustive-deps
  const _setActiveMenuId = useStore(s => s.setActiveMenuId);
  useEffect(() => { if (_setActiveMenuId) _setActiveMenuId(barMenuId); }, [barMenuId, _setActiveMenuId]);
  // v5.6.97: membership logic extracted to lib/menuMembership.js so the POS
  // grid and bar tabs share ONE mechanism (this inline filter was the original).
  const linkedCatIds = useMemo(() => linkedCategoryIdSet(_categoryLinks, deviceMenuId), [_categoryLinks, deviceMenuId]);
  const activeMenuCatIds = useMemo(
    () => allowedCategoryIds(menuCategories, deviceMenuId, _categoryLinks),
    [menuCategories, deviceMenuId, _categoryLinks]); // null means show all
  // 5.12.31 (lib/menuRules.js rule 9): a category holding only option only sub items is not a tab, as on the till.
  const optionOnlyCats = useMemo(() => optionOnlyCategoryIds(menuCategories, storeMenuItems || MENU_ITEMS, { hiddenOn: 'pos' }), [menuCategories, storeMenuItems]);

  // v5.11.81 (channel parity round 2): Back Office "Visible on" POS off hides a product on the bar
  // tab screen as on the till (POSSurface isBlocked) and the handheld; the bar showed it.
  const ITEMS = (storeMenuItems || MENU_ITEMS).filter(i => {
    if (i.archived || i.parentId || i.parent_id || isOptionOnlyItem(i)) return false;
    if (!channelVisible(i, 'bar')) return false;
    return itemInAllowedCats(i, activeMenuCatIds);
  });
  const catMeta = (menuCategories||[]).find(c=>c.id===cat) || {color:'var(--acc)',icon:'🍸',label:'All'};
  const rawItems = useMemo(()=>{
    if (cat==='all') return ITEMS.filter(i=>!eightySixIds.includes(i.id));
    if (cat==='quick') return (quickScreenIds||[]).map(id=>ITEMS.find(i=>i.id===id)).filter(i=>i&&!eightySixIds.includes(i.id));
    return ITEMS.filter(i=>!eightySixIds.includes(i.id)&&(i.cat===cat||(i.cats||[]).includes(cat)));
  },[cat,ITEMS,eightySixIds]);
  const displayItems = useMemo(()=>{
    if (!search.trim()) return rawItems.sort(compareMenuItems);   // v5.11.111: position, then creation order
    const q=search.toLowerCase();
    return ITEMS.filter(i=>!eightySixIds.includes(i.id)&&((i.menuName||i.name||'').toLowerCase().includes(q)||i.description?.toLowerCase().includes(q)));
  },[cat,search,rawItems,ITEMS,eightySixIds]);

  const roundTotal = roundItems.reduce((s,i)=>s+i.price*i.qty,0);
  const roundCount = roundItems.filter(i=>!isComboPick(i)).reduce((s,i)=>s+i.qty,0);   // 5.12.126: a Combo counts once

  // 5.12.126: what the round being built holds that has not reached the daily counts yet (they come
  // off when the round is sent), so a Combo never offers the last pizza twice.
  const roundHeld = useMemo(() => {
    const rows = new Map((storeMenuItems || []).map(r => [r.id, r]));
    const held = new Map();
    const hold = (id, n) => {
      if (id == null || !(n > 0)) return;
      held.set(id, (held.get(id) || 0) + n);
      const p = rows.get(id)?.parentId ?? rows.get(id)?.parent_id;
      if (p != null) held.set(p, (held.get(p) || 0) + n);
    };
    for (const l of roundItems) { const q = Math.max(1, Number(l.qty) || 1); hold(l.itemId, q); for (const m of (l.mods || [])) if (m && m.itemId) hold(m.itemId, q); }
    return held;
  }, [roundItems, storeMenuItems]);
  const barPriceOf = (row) => tillLineUnitPrice(row, 'bar-tab', barMenuId, null, 1);
  const barComboCtx = (item) => {
    const st = useStore.getState();
    return comboPosContext({
      item, menuItems: st.menuItems || [], eightySixIds: st.eightySixIds || [], dailyCounts: st.dailyCounts || {}, orderType: 'bar-tab',
      modifierGroupDefs: st.modifierGroupDefs || [], instructionGroupDefs: st.instructionGroupDefs || [], held: roundHeld,
      noPriceLine: (row, extras) => refusesNoPriceLine(row, 'bar-tab', barMenuId, barPriceOf(row) + (Number(extras) || 0)),
    });
  };
  // The store's own rules for a Combo (store addCombo), on the bar's terms: every line or none.
  const addBarCombo = (item, picks) => {
    const st = useStore.getState();
    const name = item.menuName || item.name || 'This Combo';
    const ctx = barComboCtx(item);
    const missing = comboMissing(comboSteps(item), picks, ctx);
    if (missing) { showToast(missing, 'error'); return false; }
    const setPrice = barPriceOf(item);
    if (refusesNoPriceLine(item, 'bar-tab', barMenuId, setPrice)) { showToast(`${name} has no price set. Set one in Back Office before selling it.`, 'error'); return false; }
    const own = st.dailyCounts?.[item.id];
    if ((st.eightySixIds || []).includes(item.id) || (own && typeof own.remaining === 'number' && own.remaining - (roundHeld.get(item.id) || 0) < 1)) { showToast(`${name} is sold out`, 'error'); return false; }
    const comboId = `cb-bar-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
    let n = 0;
    const { lines } = comboOrderLines({ item, comboId, picks, setPrice, priceOf: barPriceOf, uid: () => `${comboId}-${++n}`, menuItems: st.menuItems || [], menuCategories: st.menuCategories || [], taxRates: st.taxRates || [] });
    // A round line carries no POS order state (status, seat, course): the round is sent as one.
    const roundLine = (l) => { const o = { ...l }; delete o.status; delete o.seat; delete o.fired; delete o.course; delete o.pizzaConfig; return o; };
    setRoundItems(prev => [...prev, ...lines.map(roundLine)]);
    showToast(`${name} added to round`, 'success');
    return true;
  };
  // As the POS opens it: it cannot be made now, say why; every step fills itself, add it; else the steps.
  const openBarCombo = (item) => {
    const ctx = barComboCtx(item);
    const cant = comboUnsellable(item, ctx);
    if (cant) { showToast(cant, 'error'); return; }
    const steps = comboSteps(item);
    if (comboIsFixed(steps, ctx)) {
      let n = 0;
      const picks = startingPicks(steps, ctx, (stepId, entryId) => ({ key: `fx-${++n}`, stepId, entryId, itemId: ctx.sizesOf(entryId).length ? null : entryId, mods: [], notes: '', answers: null, configured: false }));
      if (!comboMissing(steps, picks, ctx)) { addBarCombo(item, picks); return; }
    }
    setModalItem(null);
    setBarCombo(item);
  };

  const addToRound = (item, mods=[], opts={}) => {
    // 19 Oct 2026 (v5.11.78, channel parity): the till's own line rules (lib/tillLine.js, the
    // calls store.addItem makes). Price: cartUnitPrice for a bar tab (eat in) on the bar's menu,
    // the option surcharge stacked on it (InlineItemFlow and ProductModal hand the till's
    // linePrice shape); a base only row with no tier gives exactly the price it gave before.
    // Tax: the size rule and this venue's rates, so a zero rated or reduced rate item, and the
    // Bar override set in Back Office, are booked on a tab as at the counter (tab lines carried
    // no tax references, so every line took the venue default). Category: a size's product's.
    // 5.12.123 (lib/combo.js): a Combo with steps is rung up on the POS only for now. The bar screen
    // never lists one (channelVisible); this is the same rule at the door every add goes through.
    if (comboPosOnly(item)) { showToast(comboNotHereWords(item), 'error'); return; }
    const price = tillLineUnitPrice(item, 'bar-tab', barMenuId, opts.linePrice ?? null, opts.qty || 1);
    // v5.11.81: never a 0.00 line for a row with no price set (the till's rule, store.addItem).
    if (refusesNoPriceLine(item, 'bar-tab', barMenuId, price)) { showToast(`${item.name || 'This item'} has no price set. Set one in Back Office before selling it.`, 'error'); return; }
    const taxFields = tillLineTaxFields(tillLineTaxRefs(item, storeMenuItems || [], useStore.getState().taxRates));
    // name: ALL possible name fields resolved in order
    const name = opts.displayName
      || item.menuName
      || item.menu_name
      || item.kitchenName
      || item.kitchen_name
      || item.receiptName
      || item.receipt_name
      || item.name
      || item.label
      || 'Item';

    // Triple-naming: carry explicit kitchen/receipt names onto the round line
    // (null when not set) — addRoundToTab's KDS tickets read kitchenName ||
    // name, receipts read receiptName || name.
    const line = { uid:`r${Date.now()}`, itemId:item.id, name, kitchenName:kitchenOverride(item), receiptName:receiptOverride(item), price, qty:opts.qty||1, mods, notes:opts.notes||'', allergens:item.allergens||[],
      cat: tillLineCat(item, storeMenuItems || []), ...tillLineCats(item, storeMenuItems || []), parentId: item.parentId || null, ...taxFields };
    // Same item, options and price, no note → joins that line by the quantity picked (round 1 fix,
    // lib/tillLine.js addToRoundLines: it added 1 whatever the stepper said).
    setRoundItems(prev => addToRoundLines(prev, line));
    showToast(`${name} added to round`,'success');
  };

  // 5.12.126: Remove on a Combo takes all of it; a Combo has no quantity of its own (add it again).
  const removeFromRound = (uid) => setRoundItems(p=>{ const line=p.find(r=>r.uid===uid); return line?.comboId ? p.filter(r=>r.comboId!==line.comboId) : p.filter(r=>r.uid!==uid); });
  const updateRoundQty  = (uid,d) => setRoundItems(p=>p.map(r=>r.uid===uid&&!r.comboId?{...r,qty:Math.max(1,r.qty+d)}:r));

  // v5.5.791: detect a just-added round line (new uid) OR a qty merge onto an
  // existing line (addToRound increments qty for same item+mods), then scroll
  // it into view in the rounds panel + flash it.
  useEffect(() => {
    const key = activeTabId || null;
    const prev = prevRoundLinesRef.current;
    const sameTab = prevRoundTabRef.current === key && prev !== null;
    const next = new Map(roundItems.map(i => [i.uid, i.qty || 0]));
    prevRoundTabRef.current = key;
    prevRoundLinesRef.current = next;
    if (!sameTab) return;                       // first render / switched tab — baseline only
    let target = null;
    for (const it of roundItems) {
      if (!prev.has(it.uid)) target = it.uid;                      // new line appended
      else if ((it.qty || 0) > prev.get(it.uid)) target = it.uid;  // qty merged onto an existing line
    }
    if (!target) return;
    setFlashRoundUid(target);
    clearTimeout(roundFlashTimerRef.current);
    roundFlashTimerRef.current = setTimeout(() => setFlashRoundUid(null), 1000);
    // Effects run after the DOM commit, so the new line already exists — scroll
    // it into view directly (no rAF: it never fires on hidden/background tabs,
    // where smooth scrolling also stalls — jump instantly there instead).
    try {
      roundListRef.current?.querySelector(`[data-line-uid="${CSS.escape(target)}"]`)
        ?.scrollIntoView({ behavior: document.hidden ? 'auto' : 'smooth', block: 'nearest' });
    } catch { /* noop */ }
  }, [roundItems, activeTabId]);

  const handleItemTap = (item) => {
    if (eightySixIds.includes(item.id)) { showToast(`${item.name} is 86'd`,'error'); return; }
    // 5.12.115 (lib/soldAs.js): a bar tab is eaten in. A product not sold to dine in is not added.
    if (!isSoldAs(item, 'bar-tab', storeMenuItems || MENU_ITEMS)) { showToast(notSoldAsWords(item, 'bar-tab', activeWord),'error'); return; }
    if (!activeTab) { showToast('Select or open a tab first','error'); return; }
    if (allergens.some(a=>(item.allergens||[]).includes(a))) { setPendingItem(item); return; }
    openItemFlow(item);
  };

  const openItemFlow = (item) => {
    if (comboHasSteps(item)) { openBarCombo(item); return; }   // 5.12.126
    // Treat null/undefined type as simple — Supabase items may not have type set
    const isSimple = !item.type || item.type==='simple';
    if (isSimple) addToRound(item,[],{displayName: item.menuName||item.menu_name||item.name||item.kitchen_name||item.kitchenName});
    else setModalItem(item);
  };

  const fireRound = () => {
    if (!activeTab||!roundItems.length) return;
    const res = addRoundToTab(activeTab.id, roundItems, roundNote);
    if (res && res.ok === false) return;   // over the card hold — keep the round so staff can trim it or cash off
    setRoundItems([]);
    setRoundNote('');
    showToast(`Round ${activeTab.rounds.length+1} sent to bar`,'success');
  };

  // v5.5.324: tab opts awaiting a card pre-auth hold (reader collection step).
  const [pendingTabOpts, setPendingTabOpts] = useState(null);

  const doOpenTab = (opts) => {
    openTab(opts);
    setShowOpenModal(false);
    setPendingTabOpts(null);
    showToast(`${opts.name} tab opened`,'success');
  };

  const handleOpenTab = (opts) => {
    // v5.5.324: when pre-auth is on, collect a real card hold on the reader
    // BEFORE opening the tab. TabPreAuthTerminal handles the reader and the
    // no-reader fallback (open without a hold). Pre-auth off → open instantly.
    if (opts.preAuth) {
      setShowOpenModal(false);
      setPendingTabOpts(opts);
    } else {
      doOpenTab(opts);
    }
  };

  const [showTabCheckout, setShowTabCheckout] = useState(false);
  // v5.11.81: the till's discount screen on a tab (check discounts, kept on this till until paid).
  const [showTabDiscount, setShowTabDiscount] = useState(false);
  const barTabDiscounts = useStore(s => s.barTabDiscounts) || {};
  const tabDiscountsOf = (tab) => (tab && barTabDiscounts[tab.id]) || [];
  // v5.5.324: closing a tab that has a real card hold uses a CAPTURE flow (not
  // the fresh-tender checkout). These drive the held-card close modal.
  const [holdClose, setHoldClose] = useState(null);          // { tab } | null
  const [holdCloseState, setHoldCloseState] = useState('idle'); // idle | capturing | error
  const [holdCloseErr, setHoldCloseErr] = useState(null);
  // v5.11.1: payment busy (lib/paymentBusy.js) while the held card close sheet is up, so a
  // release never reloads the till between the capture and its closed check.
  usePaymentBusy(!!holdClose, 'bar tab close');

  // v5.7.34 — the documented v5.7.31 gap: bar tabs passed UNTAXED totals into
  // CheckoutModal, so venues with added-on (exclusive) sales tax undercharged
  // every fresh-tender tab close. The bill now computes through the unified
  // seam (order type 'bar-tab', same as the record). GATED on the bill actually
  // carrying an exclusive component: on inclusive-only venues (every UK site)
  // exclusiveTax is exactly 0 and this returns the tab total unchanged. (27 Sep
  // 2026: the RECORD now books UK VAT too, lib/barTabTax.js; the bill is unchanged.)
  //
  // v5.9.12: a tab has no discounts or service charge of its own; the only
  // store discounts are the promo / loyalty credits taken at checkout, and they
  // now lower the added-on tax (creditDiscounts, taxBasis.js). No credits = the
  // exact pre-v5.9.12 call. `tax` is the full breakdown (even inclusive-only,
  // for the checkout screen's VAT lines) under the name CheckoutModal's taxFor reads.
  // (27 Sep 2026: the maths moved, unchanged, to lib/barTabTax.js tabBill so it is tested.)
  // 19 Oct 2026 (v5.11.78, channel parity): with the venue's automatic deals ('pos' rules, as at
  // the counter and a table), so a tab is charged and booked what the till would charge.
  const tabBillWithTax = (tab, creditDiscounts = []) =>
    tabBill(tab, useStore.getState().getTaxContext(), creditDiscounts, {
      discountRules: useStore.getState().discountRules,
      timezone: useStore.getState().locationConfig?.timezone,
      // v5.11.81: the manual check discounts staff put on this tab (the till's rule).
      checkDiscounts: (useStore.getState().barTabDiscounts || {})[tab?.id] || [],
    });

  // Build + record a bar-tab closed check. Shared by the fresh-tender checkout
  // AND the held-card capture so the row shape is identical either way.
  const recordTabClosedCheck = (tab, payInfo) => {
    const allItems = tab.rounds.flatMap(r => r.items.filter(i => !i.voided));
    const subtotal = tab.total || 0;
    // v5.7.34: tax on the record. v5.9.12: with the checkout's promo / loyalty
    // credits, so it books the tax it charged. 27 Sep 2026: UK inclusive VAT too
    // (a UK tab booked tax_amount null), through computeCheckTotals like every till close.
    const bill = tabBillWithTax(tab, creditDiscountsFromPayment(payInfo));
    const manualDiscounts = (useStore.getState().barTabDiscounts || {})[tab.id] || [];
    const recTax = tabCloseTax(allItems, useStore.getState().getTaxContext(), {
      bill, paymentInfo: payInfo,
      discountRules: useStore.getState().discountRules,
      timezone: useStore.getState().locationConfig?.timezone,
      checkDiscounts: manualDiscounts,   // v5.11.81
    });
    recordWalkInClosedCheck({
      // v5.5.902: adopt CheckoutModal's pre-minted check id when it sent one — it is the
      // id the gift-card debit was keyed to, so a later refund can find the ledger row.
      // (The held-card capture path at line ~461 sends none and keeps the store's chk-<ts>.)
      ...(payInfo?.closedCheckId ? { id: payInfo.closedCheckId } : {}),
      // 28 Sep 2026: a tab sent to a card machine froze its TAB- ref into the job, and whichever
      // device books the job books it (CheckoutModal getOrderRef); otherwise mint one as before.
      ref: usableOrderRef(payInfo?.orderRef) || ('TAB-' + getNextOrderRefLocal().slice(1)),  // 'TAB-' + numeric portion of R<n>
      server: staff?.name || 'Staff',
      covers: 1,
      orderType: 'bar-tab',
      customer: { name: tab.name },
      items: allItems,
      // 19 Oct 2026 (v5.11.78): the automatic deal lines the bill took off, in the till's shape,
      // so net (subtotal less discounts) matches the counter (store recordWalkInClosed).
      // v5.11.81: and the manual check discounts, each with what it took off (stampDiscountAmounts).
      discounts: [...stampDiscountAmounts(allItems, manualDiscounts), ...(bill.autoDiscounts || [])],
      subtotal,
      service: 0,
      tip: payInfo?.tip || 0,
      total: payInfo?.grand != null ? payInfo.grand : bill.total,
      // v5.7.34: bar-tab records finally carry tax (previously always absent).
      // 27 Sep 2026: UK VAT as well as added-on tax; nothing only when the venue has no tax set up.
      ...(recTax ? { taxAmount: recTax.taxAmount, taxBreakdown: recTax.taxBreakdown } : {}),
      method: payInfo?.method || 'card',
      // v5.9.11: what paid the tab, per tender. CheckoutModal hands over the exact list;
      // the held-card capture passes the card amount it actually captured.
      ...(payInfo?.tenders ? { tenders: payInfo.tenders } : {}),
      // v5.5.902: giftRecordFrom also folds in the per-portion legs of a SPLIT bar tab,
      // which used to be dropped here entirely (nothing to reverse on a refund).
      giftCard: giftRecordFrom(payInfo || {}),
      // v5.5.808: stamp WHICH processor took the card + the card-scheme receipt
      // block (the refund routes by the processor; the UK card receipt block prints from it).
      processor: payInfo?.processor || 'adyen',
      cardReceipt: payInfo?.cardReceipt || null,
      // v5.5.323: carry the card PaymentIntent so a refund returns funds to the
      // original card automatically (bar tabs previously stored none).
      stripePaymentIntentId: payInfo?.stripePaymentIntentId || null,
      paymentIntents: payInfo?.paymentIntents
        || (payInfo?.stripePaymentIntentId
            ? [{ id: payInfo.stripePaymentIntentId, amountMinor: Math.round((payInfo?.grand || subtotal || 0) * 100) }]
            : null),
    // 19 Oct 2026 (v5.11.78, channel parity): the checkout's promo code (and any staged reward)
    // is committed against this check, as at the counter and a table. A code taken on a tab was
    // never redeemed: the customer had the discount and the code stayed usable.
    }, payInfo || {});
    closeTab(tab.id);
    setActiveTab(null);
  };

  // v5.5.324: release a card hold (cancel the manual-capture PI) — used when a
  // held tab is voided or the customer chooses to pay another way.
  // Adyen holds ride adyen-terminal-charge's hold_* actions (device-fenced).
  const adyenHoldCall = async (action, tab, amountMinor = null) => {
    // v5.6.94 — demo reader window (cosmetic): DEMO-HOLD- references are only
    // ever minted by the server's simulated-hold branch, so this can never
    // fire for a real hold. Fire-and-forget; the server succeeds whether or
    // not a ?mode=readerdemo window is open on this machine.
    if (String(tab.preAuthPaymentIntentId || '').startsWith('DEMO-HOLD-')) {
      try {
        const ch = new BroadcastChannel('rpos-demo-reader');
        ch.postMessage({ kind: action, amountMinor });
        ch.close();
      } catch { /* unsupported browser — cosmetic only */ }
    }
    const token = await ensureAuthToken();
    const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/adyen-terminal-charge`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        action, psp_reference: tab.preAuthPaymentIntentId,
        location_id: getActiveLocationSync(),
        ...(amountMinor != null ? { amount_minor: amountMinor } : {}),
      }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok || j.ok === false) throw new Error(j.error || `HTTP ${res.status}`);
    return j;
  };

  const releaseHold = async (tab) => {
    if (!tab?.preAuthPaymentIntentId) return;
    try { await adyenHoldCall('hold_release', tab); }
    catch (e) { console.warn('[bar-tab] adyen release failed:', e?.message); }
  };

  // v5.5.614: STEP UP a card hold — raise the pre-auth ceiling on the existing hold (no re-tap).
  // Lets a tab keep one running bill past its original hold. Falls back to the lock ("take
  // payment / new tab") where the card doesn't support it.
  const [holdBusy, setHoldBusy] = useState(false);
  const increaseHold = async (tab) => {
    if (!tab?.preAuthPaymentIntentId || holdBusy) return;
    const cap = (tab.preAuthHeldMinor != null ? tab.preAuthHeldMinor / 100 : tab.preAuthAmount) || 0;
    const suggested = Math.max(Math.ceil((tab.total || 0) + 20), Math.ceil(cap + 10));
    const input = window.prompt(`Increase the card hold (currently ${money(cap)}).\nNew hold amount:`, String(suggested));
    if (input == null) return;
    const newAmt = parseFloat(String(input).replace(/[^0-9.]/g, ''));
    if (!(newAmt > cap)) { showToast(`New hold must be more than ${money(cap)}`, 'error'); return; }
    setHoldBusy(true);
    const releaseBusy = holdPaymentBusy('bar tab hold increase');   // v5.11.1 (lib/paymentBusy.js)
    try {
      await adyenHoldCall('hold_increase', tab, Math.round(newAmt * 100));
      setTabHold(tab.id, Math.round(newAmt * 100));
      showToast(`Hold raised to ${money(newAmt)}`, 'success');
    } catch (e) {
      showToast('Could not reach the card processor — try again.', 'error');
    } finally { setHoldBusy(false); releaseBusy(); }
  };

  // v5.5.324: capture the held card for (up to) the running total, then close.
  const captureHeldTab = async (tab) => {
    // v5.7.34: bill includes added-on sales tax (UK inclusive-only: unchanged).
    const billTotal = tabBillWithTax(tab).total;
    const totalMinor = Math.round(billTotal * 100);
    const heldMinor = tab.preAuthHeldMinor != null ? tab.preAuthHeldMinor : Math.round((tab.preAuthAmount || 0) * 100);
    const captureMinor = Math.min(totalMinor, heldMinor || totalMinor);
    if (captureMinor <= 0) { setHoldCloseErr('Nothing to charge'); setHoldCloseState('error'); return; }
    // Database fence stage 1, fix round 2: no card capture on a till that is not linked to its
    // venue (lib/deviceLink.js confirmLinkBeforeCard). Nothing is taken; the hold stays.
    if (!isTrainingMode()) {
      const linkGate = await confirmLinkBeforeCard();
      if (!linkGate.ok) { setHoldCloseErr(linkGate.message); setHoldCloseState('error'); return; }
    }
    // 8 Oct 2026 (VAT audit, Fix 3): no capture on a till that cannot book the tab's VAT
    // (lib/tillVatGate.js through store.vatGate). The hold stays; the reason is shown.
    const vatGate = useStore.getState().vatGate?.();
    if (vatGate) { setHoldCloseErr(vatGate.message); setHoldCloseState('error'); return; }
    setHoldCloseState('capturing'); setHoldCloseErr(null);
    try {
      let capturedMinor;
      if (isTrainingMode()) {
        // TRAINING MODE: never capture a real pre-auth. Simulate a full capture so
        // the tab closes in-memory (the closed_check itself is gated in db.js).
        capturedMinor = captureMinor;
      } else {
        await adyenHoldCall('hold_capture', tab, captureMinor);
        capturedMinor = captureMinor;
      }
      recordTabClosedCheck(tab, {
        method: 'card',
        grand: billTotal,   // v5.7.34: the taxed bill (UK inclusive-only: === tab.total)
        // v5.6.94: stamp WHICH processor held the card (v5.5.808's rule — the
        // refund routes by this). Demo tabs record 'adyen' with their DEMO-HOLD- reference,
        // auditable the same way demo sales carry a DEMO- transaction id.
        processor: tab.preAuthProcessor || 'adyen',
        stripePaymentIntentId: tab.preAuthPaymentIntentId,
        paymentIntents: [{ id: tab.preAuthPaymentIntentId, amountMinor: capturedMinor }],
        // v5.9.11: the card tender is what the hold CAPTURED, which can be short of the bill,
        // and never more than was asked for (the hold is a ceiling, not the capture).
        tenders: singleTender('card', Math.min(capturedMinor, captureMinor) / 100, 0, { pspRef: tab.preAuthPaymentIntentId, processor: tab.preAuthProcessor || 'adyen' }),
      });
      setHoldClose(null); setHoldCloseState('idle');
      const shortfallMinor = totalMinor - capturedMinor;
      if (shortfallMinor > 0) {
        showToast(activeText(`Charged ${money((capturedMinor/100))} to held card — ${money((shortfallMinor/100))} still to collect (hold didn't cover the [[bill]])`), 'warning');
      } else {
        showToast(`${tab.name}'s tab charged ${money((capturedMinor/100))} to held card`, 'success');
      }
    } catch (e) {
      setHoldCloseErr(e?.message || 'Capture failed'); setHoldCloseState('error');
    }
  };

  const handleCloseTab = (tab) => {
    if (tab.total === 0) {
      // Zero bill — release any hold so the customer isn't left holding it.
      if (tab.preAuthPaymentIntentId) releaseHold(tab);
      closeTab(tab.id);
      showToast(`${tab.name}'s tab closed`, 'info');
      return;
    }
    // Real card hold present → capture flow. Otherwise the fresh-tender checkout.
    if (tab.preAuthPaymentIntentId) { setHoldClose({ tab }); setHoldCloseState('idle'); setHoldCloseErr(null); return; }
    setShowTabCheckout(true);
  };

  return (
    <div style={{ display:'flex', flex:1, overflow:'hidden', minWidth:0 }}>

      {/* ══ TABS LIST (LEFT) ═════════════════════════════════════════ */}
      <div style={{ width:260, flexShrink:0, display:'flex', flexDirection:'column', background:'var(--bg1)', borderRight:'1px solid var(--bdr2)', overflow:'hidden' }}>

        {/* Header */}
        <div style={{ padding:'14px 12px 10px', borderBottom:'1px solid var(--bdr)', flexShrink:0 }}>
          <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:10 }}>
            <div style={{ fontSize:14, fontWeight:700, color:'var(--t1)' }}>Bar tabs</div>
            <button onClick={()=>setShowOpenModal(true)} style={{ display:'flex', alignItems:'center', gap:5, padding:'5px 10px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--acc)', border:'none', color:'#0e0f14', fontSize:12, fontWeight:700 }}>+ New</button>
          </div>
          <div style={{ display:'flex', gap:4 }}>
            {[['active','Active'],['all','All']].map(([f,l])=>(
              <button key={f} onClick={()=>setShowTabFilter(f)} style={{ flex:1, padding:'4px', borderRadius:7, cursor:'pointer', fontFamily:'inherit', border:`1px solid ${showTabFilter===f?'var(--acc-b)':'var(--bdr)'}`, background:showTabFilter===f?'var(--acc-d)':'transparent', color:showTabFilter===f?'var(--acc)':'var(--t3)', fontSize:11, fontWeight:700 }}>{l}</button>
            ))}
          </div>
        </div>

        {/* Tab cards */}
        <div style={{ flex:1, overflowY:'auto', padding:'8px 10px' }}>
          {filteredTabs.length===0&&(
            <div style={{ textAlign:'center', padding:'40px 0', color:'var(--t3)' }}>
              <div style={{ fontSize:32, marginBottom:8, display:'flex', justifyContent:'center' }}><Icon name="cocktail" size={32} /></div>
              <div style={{ fontSize:13, fontWeight:600, color:'var(--t2)', marginBottom:4 }}>No open tabs</div>
              <div style={{ fontSize:12 }}>Tap + New to open a tab</div>
            </div>
          )}
          {filteredTabs.map(tab=>{
            const sm=STATUS_META[tab.status]||STATUS_META.open;
            const isActive=activeTabId===tab.id;
            return (
              <div key={tab.id} onClick={()=>setActiveTab(tab.id)} style={{
                padding:'12px 12px', borderRadius:12, marginBottom:8, cursor:'pointer',
                background:isActive?'var(--bg3)':'var(--bg2)',
                border:`1.5px solid ${isActive?'var(--acc-b)':'var(--bdr)'}`,
                transition:'all .12s',
              }}>
                <div style={{ display:'flex', alignItems:'flex-start', gap:10 }}>
                  <div style={{ width:36,height:36, borderRadius:'50%', background:sm.bg, border:`2px solid ${sm.color}44`, display:'flex',alignItems:'center',justifyContent:'center', fontSize:12,fontWeight:800,color:sm.color, flexShrink:0 }}>
                    {tab.name.split(' ').map(w=>w[0]).join('').slice(0,2).toUpperCase()}
                  </div>
                  <div style={{ flex:1,minWidth:0 }}>
                    <div style={{ fontSize:13,fontWeight:700,color:'var(--t1)',marginBottom:2,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap' }}>{tab.name}</div>
                    <div style={{ fontSize:11,color:'var(--t3)', display:'flex', gap:8 }}>
                      <span>{tab.seatId||'Roaming'}</span>
                      <span>·</span>
                      <span>{timeOpen(tab.openedAt)}</span>
                      <span>·</span>
                      <span>{tab.rounds.length} round{tab.rounds.length!==1?'s':''}</span>
                    </div>
                    {tab.note&&<div style={{ fontSize:10,color:'#f97316',marginTop:3,fontStyle:'italic',overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap' }}><Icon name="note" size={11} style={{ display:'inline-block', verticalAlign:'-1px', marginRight:4 }} />{tab.note}</div>}
                    {tab._orphan&&<div style={{ fontSize:10,fontWeight:700,color:'#ef4444',marginTop:3 }}>Closed on another POS. Unsent changes here: check before charging.</div>}
                  </div>
                </div>
                <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginTop:8 }}>
                  <span style={{ fontSize:11,fontWeight:700,padding:'2px 7px',borderRadius:20,background:sm.bg,color:sm.color }}>{sm.label}</span>
                  <span style={{ fontSize:15,fontWeight:800,color:'var(--acc)',fontFamily:'DM Mono,monospace' }}>{money((tab.total||0))}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* ══ ACTIVE TAB (CENTRE) ════════════════════════════════════════ */}
      <div style={{ width:320, flexShrink:0, display:'flex', flexDirection:'column', background:'var(--bg1)', borderRight:'1px solid var(--bdr2)', overflow:'hidden' }}>

        {!activeTab ? (
          <div style={{ flex:1, display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center', color:'var(--t3)', padding:24 }}>
            <div style={{ fontSize:40,marginBottom:12,opacity:.4 }}><Icon name="beer" size={40} /></div>
            <div style={{ fontSize:14,fontWeight:600,color:'var(--t2)',marginBottom:6 }}>Select a tab</div>
            <div style={{ fontSize:12,textAlign:'center',lineHeight:1.6 }}>Tap a tab from the list, or open a new one to start ordering</div>
            <button onClick={()=>setShowOpenModal(true)} className="btn btn-acc" style={{ marginTop:20, height:42 }}>Open new tab</button>
          </div>
        ) : (
          <>
            {/* Tab header */}
            <div style={{ padding:'14px 14px 10px', borderBottom:'1px solid var(--bdr)', flexShrink:0 }}>
              <div style={{ display:'flex', alignItems:'flex-start', gap:10 }}>
                <div>
                  <div style={{ fontSize:15,fontWeight:700,color:'var(--t1)' }}>{activeTab.name}</div>
                  <div style={{ fontSize:11,color:'var(--t3)',marginTop:2, display:'flex',gap:8 }}>
                    <span>{activeTab.ref}</span>
                    <span>·</span>
                    <span>{activeTab.seatId||'Roaming'}</span>
                    <span>·</span>
                    <span>Opened by {activeTab.openedBy}</span>
                    <span>·</span>
                    <span>{timeOpen(activeTab.openedAt)} ago</span>
                  </div>
                  <div style={{ display:'flex',gap:6,marginTop:6,flexWrap:'wrap' }}>
                    {(() => {const sm=STATUS_META[activeTab.status]; return <span style={{fontSize:10,fontWeight:700,padding:'2px 7px',borderRadius:20,background:sm.bg,color:sm.color}}>{sm.label}</span>;})()}
                    {/* v5.5.324: badge only when a REAL hold exists on the card,
                        not merely the "pre-auth" intent toggle (which previously
                        showed a hold that was never actually placed). */}
                    {activeTab.preAuthPaymentIntentId&&<span style={{fontSize:10,fontWeight:700,padding:'2px 7px',borderRadius:20,background:'var(--blu-d)',color:'var(--blu)',border:'1px solid var(--blu-b)',display:'inline-flex',alignItems:'center',gap:4}}><Icon name="card" size={11} />Held {currencySymbol()}{(((activeTab.preAuthHeldMinor!=null?activeTab.preAuthHeldMinor/100:activeTab.preAuthAmount))||0).toFixed(0)}</span>}
                    {activeTab.preAuthPaymentIntentId&&(()=>{ const cap=(activeTab.preAuthHeldMinor!=null?activeTab.preAuthHeldMinor/100:activeTab.preAuthAmount)||0; if(cap<=0) return null; const left=cap-(activeTab.total||0); const t = left<=0 ? {bg:'var(--red-d)',c:'var(--red)',b:'var(--red-b)'} : left<=cap*0.2 ? {bg:'var(--acc-d)',c:'var(--orn)',b:'var(--bdr2)'} : {bg:'var(--grn-d)',c:'var(--grn)',b:'var(--grn-b)'}; return <span style={{fontSize:10,fontWeight:700,padding:'2px 7px',borderRadius:20,background:t.bg,color:t.c,border:`1px solid ${t.b}`}}>{left<=0?'Hold full':`${money(left)} left`}</span>; })()}
                    {activeTab.preAuthPaymentIntentId&&<button onClick={()=>increaseHold(activeTab)} disabled={holdBusy} title={activeText('Raise the card hold (incremental authorization — keeps one running [[bill]])')} style={{fontSize:10,fontWeight:700,padding:'2px 8px',borderRadius:20,background:'var(--bg3)',color:'var(--t1)',border:'1px solid var(--bdr)',cursor:'pointer',fontFamily:'inherit',opacity:holdBusy?0.6:1}}>{holdBusy?'…':'＋ Increase hold'}</button>}
                    {activeTab.tableId&&<span style={{fontSize:10,fontWeight:700,padding:'2px 7px',borderRadius:20,background:'var(--bg3)',color:'var(--t2)'}}>Table linked</span>}
                  </div>
                </div>
                <div style={{ marginLeft:'auto',textAlign:'right',flexShrink:0 }}>
                  <div style={{ fontSize:20,fontWeight:800,color:'var(--acc)',fontFamily:'DM Mono,monospace' }}>{money((activeTab.total||0))}</div>
                  <div style={{ fontSize:11,color:'var(--t3)' }}>{activeTab.rounds.reduce((s,r)=>s+r.items.reduce((s2,i)=>s2+i.qty,0),0)} items · {activeTab.rounds.length} rounds</div>
                </div>
              </div>

              {/* Tab note */}
              {editingNote ? (
                <div style={{ marginTop:10 }}>
                  <textarea value={noteVal} onChange={e=>setNoteVal(e.target.value)} rows={2} placeholder="Tab note..." style={{ width:'100%',background:'var(--bg3)',border:'1px solid var(--acc-b)',borderRadius:8,padding:'7px 10px',color:'var(--t1)',fontSize:12,fontFamily:'inherit',resize:'none',outline:'none' }}/>
                  <div style={{ display:'flex',gap:6,marginTop:5 }}>
                    <button onClick={()=>{updateTabNote(activeTab.id,noteVal);setEditingNote(false);showToast('Note saved','success');}} style={{ flex:1,padding:'5px',borderRadius:7,cursor:'pointer',fontFamily:'inherit',background:'var(--acc)',border:'none',color:'#0e0f14',fontSize:12,fontWeight:700 }}>Save</button>
                    <button onClick={()=>{setEditingNote(false);setNoteVal(activeTab.note);}} style={{ flex:1,padding:'5px',borderRadius:7,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr)',color:'var(--t2)',fontSize:12 }}>Cancel</button>
                  </div>
                </div>
              ) : (
                <div onClick={()=>{setEditingNote(true);setNoteVal(activeTab.note);}} style={{ marginTop:8,padding:'6px 10px',borderRadius:8,cursor:'pointer',background:'var(--bg3)',border:'1px dashed var(--bdr2)',fontSize:12, display:'flex',alignItems:'center',gap:6 }}>
                  {activeTab.note ? <span style={{color:'#f97316',display:'inline-flex',alignItems:'center',gap:6}}><Icon name="note" size={13} />{activeTab.note}</span> : <span style={{color:'var(--t4)'}}>Add tab note...</span>}
                </div>
              )}
            </div>

            {/* Rounds history */}
            <div ref={roundListRef} style={{ flex:1, overflowY:'auto', padding:'10px 12px' }}>
              {activeTab.rounds.length===0&&roundItems.length===0&&(
                <div style={{ textAlign:'center',padding:'30px 0',color:'var(--t3)' }}>
                  <div style={{ fontSize:28,marginBottom:8,opacity:.5,display:'flex',justifyContent:'center' }}><Icon name="cocktail" size={28} /></div>
                  <div style={{ fontSize:12 }}>No rounds yet — pick items from the menu →</div>
                </div>
              )}

              {/* Current round being built */}
              {roundItems.length>0&&(
                <div style={{ marginBottom:14, background:'rgba(232,160,32,.06)', border:'1px solid var(--acc-b)', borderRadius:12, overflow:'hidden' }}>
                  <div style={{ padding:'8px 12px', borderBottom:'1px solid var(--acc-b)', display:'flex',alignItems:'center',justifyContent:'space-between' }}>
                    <span style={{ fontSize:11,fontWeight:700,color:'var(--acc)',textTransform:'uppercase',letterSpacing:'.06em',display:'inline-flex',alignItems:'center',gap:6 }}>
                      <Icon name="fire" size={13} />Round {activeTab.rounds.length+1} — building
                    </span>
                    <span style={{ fontSize:13,fontWeight:700,color:'var(--acc)',fontFamily:'DM Mono,monospace' }}>{money(roundTotal)}</span>
                  </div>
                  <div style={{ padding:'8px 12px' }}>
                    {/* 5.12.126: a Combo is one row (Remove takes all of it), its picks under it. */}
                    {displayOrder(roundItems).map(item=>(isComboPick(item) ? (
                      <div key={item.uid} data-line-uid={item.uid} data-combo-pick="1" style={{ display:'flex',justifyContent:'space-between',gap:8,fontSize:11,color:'var(--t2)',padding:'0 0 5px 14px' }}>
                        <span>{item.name}{item.mods?.length>0?` (${item.mods.map(m=>m.label).join(', ')})`:''}</span>
                        {lineShow(item).showAmount&&<span style={{ fontFamily:'DM Mono,monospace',color:'var(--t3)' }}>{money(((item.price||0)*(item.qty||1)))}</span>}
                      </div>
                    ) : (
                      <RoundItem key={item.uid} item={item} flash={flashRoundUid===item.uid} combo={isComboParent(item)}
                        onQty={d=>updateRoundQty(item.uid,d)}
                        onRemove={()=>removeFromRound(item.uid)}/>
                    )))}
                    <div style={{ marginTop:8 }}>
                      <input value={roundNote} onChange={e=>setRoundNote(e.target.value)} placeholder="Round note (e.g. extra ice on the Negroni)..." style={{ width:'100%',background:'var(--bg3)',border:'1px solid var(--bdr2)',borderRadius:8,padding:'7px 10px',color:'var(--t1)',fontSize:12,fontFamily:'inherit',outline:'none' }}/>
                    </div>
                  </div>
                </div>
              )}

              {/* Past rounds (newest first) */}
              {[...activeTab.rounds].reverse().map((round,idx)=>{
                const rNum = activeTab.rounds.length-idx;
                return (
                  <div key={round.id} style={{ marginBottom:10, background:'var(--bg2)', border:'1px solid var(--bdr)', borderRadius:10, overflow:'hidden' }}>
                    <div style={{ padding:'7px 12px', borderBottom:'1px solid var(--bdr)', display:'flex',alignItems:'center',justifyContent:'space-between',background:'var(--bg3)' }}>
                      <div style={{ fontSize:11,fontWeight:700,color:'var(--t2)' }}>
                        Round {rNum} · {localeTimeString(new Date(round.sentAt),{hour:'2-digit',minute:'2-digit'})}
                      </div>
                      <div style={{ display:'flex',alignItems:'center',gap:8 }}>
                        <span style={{ fontSize:13,fontWeight:700,color:'var(--t2)',fontFamily:'DM Mono,monospace' }}>{money((round.subtotal||0))}</span>
                        <button onClick={()=>setVoidConfirm({ tabId:activeTab.id, roundId:round.id, rNum })} style={{ fontSize:10,color:'var(--red)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',padding:0 }}>Void</button>
                      </div>
                    </div>
                    <div style={{ padding:'8px 12px' }}>
                      {/* 5.12.123: a Combo sent to a tab from the POS shows with its picks under it, never as 0.00 lines */}
                      {displayOrder(round.items).map((item,i)=>(
                        <div key={i} data-combo-pick={lineShow(item).pick?'1':undefined} style={{ display:'flex',justifyContent:'space-between',fontSize:12,marginBottom:3,paddingLeft:lineShow(item).pick?12:0 }}>
                          <div>
                            <span style={{ color:'var(--t2)' }}>{item.qty}× {item.menuName||item.menu_name||item.name||'Item'}</span>
                            {item.mods?.length>0&&<span style={{ color:'var(--t3)',marginLeft:5 }}>({item.mods.map(m=>m.label).join(', ')})</span>}
                            {item.notes&&<span style={{ color:'#f97316',marginLeft:5,fontStyle:'italic' }}>· {item.notes}</span>}
                          </div>
                          <span style={{ color:'var(--t3)',fontFamily:'DM Mono,monospace' }}>{lineShow(item).showAmount?money(((item.price||0)*(item.qty||1))):''}</span>
                        </div>
                      ))}
                      {round.note&&<div style={{ fontSize:11,color:'#f97316',marginTop:4,fontStyle:'italic',display:'flex',alignItems:'center',gap:4 }}><Icon name="note" size={12} />{round.note}</div>}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Footer actions */}
            <div style={{ padding:'10px 12px', borderTop:'1px solid var(--bdr)', background:'var(--bg2)', flexShrink:0 }}>
              <div style={{ display:'flex',justifyContent:'space-between',fontSize:12,color:'var(--t3)',marginBottom:2 }}>
                <span>{activeTab.rounds.length} rounds · {activeTab.rounds.reduce((s,r)=>s+r.items.filter(i=>!isComboPick(i)).reduce((s2,i)=>s2+i.qty,0),0)} items</span>
                <span style={{ fontFamily:'DM Mono,monospace' }}>{activeTab.rounds.length>0?`Avg round ${money(((activeTab.total||0)/(activeTab.rounds.length||1)))}`:'No rounds yet'}</span>
              </div>
              <div style={{ display:'flex',justifyContent:'space-between',fontSize:19,fontWeight:800,marginBottom:10,paddingTop:8,borderTop:'1px solid var(--bdr3)' }}>
                <span>Total</span>
                <span style={{ color:'var(--acc)',fontFamily:'DM Mono,monospace' }}>{money(((activeTab.total||0)+roundTotal))}</span>
              </div>
              {/* v5.11.81: the tab's manual discounts (taken off when it is paid, as at the counter) */}
              {(() => {
                const discs = tabDiscountsOf(activeTab);
                const goods = activeTab.rounds.flatMap(r => r.items.filter(i => !i.voided)).reduce((s0, i) => s0 + (i.price || 0) * (i.qty || 1), 0);
                const shown = shownCheckDiscounts(discs, goods);
                return discs.map((d, di) => (
                  <div key={d.id} style={{ display:'flex',justifyContent:'space-between',alignItems:'center',fontSize:12,color:'var(--grn)',marginBottom:4 }}>
                    <span>{d.label}</span>
                    <span style={{ display:'flex',gap:8,alignItems:'center' }}>
                      <span style={{ fontFamily:'DM Mono,monospace' }}>−{money(shown[di])}</span>
                      <button onClick={()=>useStore.getState().removeTabDiscount(activeTab.id, d.id)} style={{ fontSize:11,color:'var(--t4)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit' }}>✕</button>
                    </span>
                  </div>
                ));
              })()}
              <div style={{ display:'flex',gap:6 }}>
                {roundItems.length>0 && (
                  <button onClick={fireRound} style={{ flex:2,height:38,borderRadius:10,cursor:'pointer',fontFamily:'inherit',background:'var(--acc)',border:'none',color:'#0e0f14',fontSize:13,fontWeight:700,display:'flex',alignItems:'center',justifyContent:'center',gap:6 }}>
                    <Icon name="fire" size={14} />Send round {activeTab.rounds.length+1} · {money(roundTotal)}
                  </button>
                )}
                {activeTab.status!=='closed' && activeTab.total > 0 && (
                  <button onClick={()=>handleCloseTab(activeTab)} style={{ flex:roundItems.length>0?1:2,height:38,borderRadius:10,cursor:'pointer',fontFamily:'inherit',background:'var(--red-d)',border:'1px solid var(--red-b)',color:'var(--red)',fontSize:13,fontWeight:700 }}>
                    {roundItems.length>0 ? 'Pay' : `Close tab · ${money((activeTab.total||0))}`}
                  </button>
                )}
                {activeTab.status!=='closed' && activeTab.total > 0 && (
                  <button onClick={()=>setShowTabDiscount(true)} title="Discount" style={{ width:38,height:38,borderRadius:10,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr2)',color:'var(--grn)',fontSize:15,fontWeight:800 }}>%</button>
                )}
                <button onClick={()=>setActiveTab(null)} style={{ width:38,height:38,borderRadius:10,cursor:'pointer',fontFamily:'inherit',background:'var(--bg3)',border:'1px solid var(--bdr2)',color:'var(--t3)',fontSize:18 }}>←</button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* ══ PRODUCT GRID (RIGHT) ══════════════════════════════════════ */}
      <div style={{ flex:1, display:'flex', flexDirection:'column', overflow:'hidden', minWidth:0 }}>
        {/* Category pills + search */}
        <div style={{ padding:'10px 14px', borderBottom:'1px solid var(--bdr)', background:'var(--bg1)', flexShrink:0 }}>
          <div style={{ display:'flex', gap:8, alignItems:'center', marginBottom:8 }}>
            <div style={{ position:'relative', flex:1 }}>
              <span style={{ position:'absolute',left:10,top:'50%',transform:'translateY(-50%)',color:'var(--t3)',fontSize:13 }}><Icon name="search" size={14} /></span>
              <input className="input" placeholder="Search drinks & food…" value={search} onChange={e=>setSearch(e.target.value)} style={{ paddingLeft:32,height:34,fontSize:12 }}/>
              {search&&<button onClick={()=>setSearch('')} style={{ position:'absolute',right:8,top:'50%',transform:'translateY(-50%)',background:'none',border:'none',color:'var(--t3)',cursor:'pointer',fontSize:15 }}>×</button>}
            </div>
            {!activeTab&&<button onClick={()=>setShowOpenModal(true)} className="btn btn-acc btn-sm">+ New tab</button>}
          </div>
          <div style={{ display:'flex',gap:4,overflowX:'auto',paddingBottom:2 }}>
            {[{id:'all',label:'All',icon:'🍽',color:'var(--acc)'},...sortCategoriesForMenu((menuCategories||[]).filter(c=>!c.parentId&&!c.parent_id&&!c.isSpecial&&!optionOnlyCats.has(c.id)&&categoryVisibleInMenu(c,deviceMenuId,linkedCatIds)), menuById(menus, deviceMenuId))].map(c=>{
              const color = c.color||'var(--acc)';
              const isActive=cat===c.id&&!search;
              return(
                <button key={c.id} onClick={()=>{setCat(c.id);setSearch('');}} style={{
                  padding:'4px 11px',borderRadius:20,fontSize:11,fontWeight:600,
                  whiteSpace:'nowrap',cursor:'pointer',border:`1px solid ${isActive?color+'88':'var(--bdr)'}`,
                  background:isActive?(color+'18'):'transparent',
                  color:isActive?color:'var(--t3)',fontFamily:'inherit',
                  display:'inline-flex',alignItems:'center',gap:5,
                }}><EmojiIcon value={c.icon} fallback={c.icon ? 'utensils' : null} size={13} />{c.label}</button>
              );
            })}
          </div>
        </div>

        {/* 5.12.126: a Combo with steps, built here for the round (the POS's own ComboFlow, as a bar tab). */}
        {barCombo && (
          <div style={{ flex:1, overflow:'hidden', display:'flex', flexDirection:'column' }} data-testid="bar-combo">
            <ComboFlow
              key={`bar-combo-${barCombo.id}`}
              item={barCombo}
              menuItems={(storeMenuItems || MENU_ITEMS).map(r => ({ ...r, name: r.menuName || r.name }))}
              activeAllergens={allergens}
              orderType="bar-tab" priceOf={barPriceOf} held={roundHeld}
              addLabel="Add to round"
              onAdd={(picks) => { if (addBarCombo(barCombo, picks)) setBarCombo(null); }}
              onCancel={() => setBarCombo(null)}
            />
          </div>
        )}
        {/* Items */}
        <div style={{ flex:1, overflowY:'auto', padding:12, display: barCombo ? 'none' : undefined }}>
          {!activeTab&&(
            <div style={{ margin:'0 0 14px', padding:'12px 16px', background:'rgba(232,160,32,.08)', border:'1px solid var(--acc-b)', borderRadius:12, fontSize:13, color:'var(--acc)' }}>
              Select a tab or open a new one to start adding items
            </div>
          )}
          <div style={{ display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(140px,1fr))',gap:8 }}>
            {displayItems.map(item=>{
              const storeCat = (menuCategories||[]).find(c=>c.id===item.cat); const m={color:storeCat?.color||'var(--acc)',icon:storeCat?.icon||'🍸'};
              const is86=eightySixIds.includes(item.id);
              // 19 Oct 2026 (v5.11.78): the tile shows the price the tab charges (the till's helpers).
              const fromPrice = variantFromPrice(item, storeMenuItems || MENU_ITEMS, 'bar-tab', barMenuId) ?? resolveItemPrice(item, 'bar-tab', barMenuId);
              const inRound=roundItems.filter(r=>r.itemId===item.id&&!isComboPick(r)).reduce((s,r)=>s+r.qty,0);
              return(
                <button key={item.id} onClick={()=>handleItemTap(item)} style={{
                  display:'flex',flexDirection:'column',padding:0,overflow:'hidden',
                  background:is86?'var(--bg3)':'var(--bg2)',
                  border:`1px solid ${is86?'var(--bdr)':inRound?m.color+'66':'var(--bdr)'}`,
                  borderRadius:11,cursor:is86?'not-allowed':'pointer',
                  opacity:is86?.4:1,fontFamily:'inherit',position:'relative',
                }}>
                  {inRound>0&&<div style={{ position:'absolute',top:6,right:6,width:18,height:18,borderRadius:'50%',background:m.color,display:'flex',alignItems:'center',justifyContent:'center',fontSize:10,fontWeight:800,color:'#fff',zIndex:1 }}>{inRound}</div>}
                  <div style={{ height:3,background:is86?'var(--bg5)':m.color+'66',width:'100%' }}/>
                  <div style={{ padding:'10px 10px 9px',flex:1,display:'flex',flexDirection:'column' }}>
                    <div style={{ fontSize:20,marginBottom:6,color:m.color }}><EmojiIcon value={m.icon} fallback="cocktail" size={20} /></div>
                    <div style={{ fontSize:12,fontWeight:700,color:'var(--t1)',lineHeight:1.3,marginBottom:3,flex:1 }}>{item.menuName||item.menu_name||item.name||'Item'}</div>
                    {item.description&&<div style={{ fontSize:10,color:'var(--t3)',lineHeight:1.3,marginBottom:4,display:'-webkit-box',WebkitLineClamp:2,WebkitBoxOrient:'vertical',overflow:'hidden' }}>{item.description}</div>}
                    <div style={{ fontSize:14,fontWeight:800,color:m.color,fontFamily:'DM Mono,monospace',marginTop:'auto' }}>
                      {item.type==='variants'?`from ${money((fromPrice||0))}`:`${money((fromPrice||0))}`}
                    </div>
                    {item.type!=='simple'&&<div style={{ fontSize:9,color:'var(--t3)',marginTop:2 }}>{item.type==='variants'?'▼ sizes':item.type==='modifiers'?'⊕ options':<span style={{display:'inline-flex',alignItems:'center',gap:3}}><Icon name="pizza" size={10} />build</span>}</div>}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Modals */}
      {showOpenModal&&<OpenTabModal onConfirm={handleOpenTab} onCancel={()=>setShowOpenModal(false)}/>}
      {/* v5.5.324: card pre-auth hold collected on the reader before the tab opens */}
      {pendingTabOpts&&(
        <TabPreAuthTerminal
          amountMinor={Math.round((pendingTabOpts.preAuthAmount||50)*100)}
          guestName={pendingTabOpts.name}
          onAuthorized={({ paymentIntentId, stripeAccount, heldMinor, processor })=>doOpenTab({ ...pendingTabOpts, preAuthPaymentIntentId:paymentIntentId, preAuthStripeAccount:stripeAccount, preAuthHeldMinor:heldMinor, preAuthProcessor:processor|| 'adyen' })}
          onSkip={()=>doOpenTab(pendingTabOpts)}
          onCancel={()=>setPendingTabOpts(null)}
        />
      )}
      {pendingItem&&<AllergenModal item={pendingItem} activeAllergens={allergens} onConfirm={()=>{const i=pendingItem;clearPendingItem();openItemFlow(i);}} onCancel={clearPendingItem}/>}
      {modalItem&&(
        <div className="modal-back">
          <div style={{ background:'var(--bg2)',border:'1px solid var(--bdr2)',borderRadius:20,width:'100%',maxWidth:460,maxHeight:'88vh',overflow:'auto',boxShadow:'var(--sh3)' }}>
            {modalItem.type==='pizza' ? (
              <ProductModal key={modalItem.id} item={modalItem} activeAllergens={allergens}
                onConfirm={(item,mods,cfg,opts)=>{ addToRound(item,mods,opts); setModalItem(null); }}
                onCancel={()=>setModalItem(null)} />
            ) : (
              <InlineItemFlow key={modalItem.id} item={modalItem} menuItems={storeMenuItems||MENU_ITEMS} activeAllergens={allergens}
                onConfirm={(item,mods,cfg,opts)=>{ addToRound(item,mods,opts); setModalItem(null); showToast(`${opts?.displayName||item.menuName||item.menu_name||item.name} added`,'success'); }}
                onCancel={()=>setModalItem(null)} />
            )}
          </div>
        </div>
      )}

      {/* v5.11.81: a manual discount on the whole tab, the till's own discount screen and manager rule */}
      {showTabDiscount && activeTab && (() => {
        const tabItems = activeTab.rounds.flatMap(r => r.items.filter(i => !i.voided));
        const goods = tabItems.reduce((s0, i) => s0 + (i.price || 0) * (i.qty || 1), 0);
        return (
          <DiscountModal
            items={tabItems}
            subtotal={goods}
            checkOnly
            onConfirm={(disc) => {
              // A category preset picks its own lines: on a tab it comes off as the amount it worked out.
              const d = disc.scope === 'items'
                ? { ...disc, scope: 'check', type: 'amount', value: Number(disc.amount) || 0, itemUids: null }
                : disc;
              useStore.getState().addTabDiscount(activeTab.id, d);
              showToast(`${disc.label} applied to ${activeTab.name}'s tab`, 'success');
              setShowTabDiscount(false);
            }}
            onCancel={() => setShowTabDiscount(false)}
          />
        );
      })()}

      {/* Tab checkout */}
      {showTabCheckout && activeTab && (() => {
        const allItems = activeTab.rounds.flatMap(r => r.items);
        const subtotal = activeTab.total;
        // v5.7.34: the bill CheckoutModal charges now carries added-on
        // (exclusive) sales tax via the seam. Inclusive-only venues (UK):
        // bill.total === subtotal, byte-identical.
        const bill = tabBillWithTax(activeTab);
        return (
          <CheckoutModal
            items={allItems}
            subtotal={subtotal}
            // 19 Oct 2026 (v5.11.78): the goods after the venue's automatic deals, as the till's
            // tipBasis (a tip % and a promo code apply to it, lib/promoBasis.js).
            tipBasis={Math.max(0, subtotal - (bill.autoDiscounts || []).reduce((s0, d) => s0 + (Number(d.value) || 0), 0) - (bill.checkDiscount || 0))}
            service={0}
            total={bill.total}
            taxFor={(credits) => tabBillWithTax(activeTab, credits)}
            orderType="bar-tab"
            covers={1}
            tableId={activeTab.tableId}
            tabName={activeTab.name}
            onClose={() => setShowTabCheckout(false)}
            onComplete={(payInfo) => {
              setShowTabCheckout(false);
              // v5.5.324: shared builder records the row identically to the
              // held-card capture path (incl. the card PI for auto-refunds).
              recordTabClosedCheck(activeTab, payInfo);
              showToast(`${activeTab.name}'s tab paid and closed`, 'success');
            }}
          />
        );
      })()}

      {/* v5.5.324: held-card close — capture the pre-auth instead of re-tendering */}
      {holdClose?.tab && (() => {
        const tab = holdClose.tab;
        // v5.7.34: the bill captured from the held card includes added-on
        // sales tax via the seam (UK inclusive-only: unchanged).
        const totalMinor = Math.round(tabBillWithTax(tab).total * 100);
        const heldMinor = tab.preAuthHeldMinor != null ? tab.preAuthHeldMinor : Math.round((tab.preAuthAmount || 0) * 100);
        const captureMinor = Math.min(totalMinor, heldMinor || totalMinor);
        const shortfall = totalMinor - captureMinor;
        const gbp = (m) => `${money((m / 100))}`;
        const row = (label, value, bold) => (
          <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', padding:'3px 0', fontSize:13, color: bold ? 'var(--t1)' : 'var(--t3)', fontWeight: bold ? 800 : 500 }}>
            <span>{label}</span><span style={{ fontFamily:'DM Mono,monospace' }}>{value}</span>
          </div>
        );
        const busy = holdCloseState === 'capturing';
        return (
          <div className="modal-back" onClick={e => !busy && e.target === e.currentTarget && (setHoldClose(null), setHoldCloseState('idle'))}>
            <div style={{ background:'var(--bg1)', border:'1px solid var(--bdr2)', borderRadius:20, width:'100%', maxWidth:380, padding:24, boxShadow:'var(--sh3)' }}>
              <div style={{ fontSize:16, fontWeight:800, color:'var(--t1)', marginBottom:4 }}>Close {tab.name}'s tab</div>
              <div style={{ fontSize:12, color:'var(--t3)', marginBottom:16 }}>Card was held when the tab opened — capture the {activeWord('bill')} to that card.</div>
              <div style={{ background:'var(--bg3)', borderRadius:12, padding:'10px 14px', marginBottom:16 }}>
                {row(activeText('[[Bill]] total'), gbp(totalMinor))}
                {row('Held on card', gbp(heldMinor))}
                {row('Will charge now', gbp(captureMinor), true)}
                {shortfall > 0 && <div style={{ fontSize:11, color:'#e8a020', marginTop:8, lineHeight:1.4, display:'flex', alignItems:'flex-start', gap:6 }}><Icon name="warn" size={13} style={{ marginTop:1 }} /><span>{activeWord('Bill')} is {gbp(shortfall)} over the hold — only the held amount can be captured. Collect the {gbp(shortfall)} difference separately after closing.</span></div>}
              </div>
              {holdCloseState === 'error' && <div style={{ fontSize:12, color:'var(--red)', marginBottom:12 }}>{holdCloseErr}</div>}
              <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
                <button className="btn btn-acc btn-full" disabled={busy} onClick={() => captureHeldTab(tab)}>
                  {busy ? 'Charging…' : <span style={{display:'inline-flex',alignItems:'center',gap:6}}><Icon name="lock" size={15} />{`Charge ${gbp(captureMinor)} to held card`}</span>}
                </button>
                <button className="btn btn-ghost btn-full" disabled={busy} onClick={async () => { await releaseHold(tab); setHoldClose(null); setHoldCloseState('idle'); setShowTabCheckout(true); }}>
                  Pay another way (release hold)
                </button>
                <button className="btn btn-ghost btn-full" disabled={busy} onClick={() => { setHoldClose(null); setHoldCloseState('idle'); }}>
                  Cancel
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Void round confirmation */}
      {voidConfirm && (
        <div className="modal-back" onClick={e=>e.target===e.currentTarget&&setVoidConfirm(null)}>
          <div style={{ background:'var(--bg2)', border:'1px solid var(--red-b)', borderRadius:20, width:'100%', maxWidth:360, padding:24, boxShadow:'var(--sh3)' }}>
            <div style={{ fontSize:16, fontWeight:800, color:'var(--t1)', marginBottom:8 }}>Void round {voidConfirm.rNum}?</div>
            <div style={{ fontSize:13, color:'var(--t3)', marginBottom:20, lineHeight:1.5 }}>
              This will void the entire round and remove it from the tab total. This action cannot be undone.
            </div>
            <div style={{ display:'flex', gap:8 }}>
              <button className="btn btn-ghost" style={{ flex:1 }} onClick={()=>setVoidConfirm(null)}>Cancel</button>
              <button className="btn btn-red" style={{ flex:1, height:42 }} onClick={()=>{
                voidTabRound(voidConfirm.tabId, voidConfirm.roundId);
                showToast(`Round ${voidConfirm.rNum} voided`, 'warning');
                setVoidConfirm(null);
              }}>Void round</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Round Item Row ──────────────────────────────────────────────────────────
function RoundItem({ item, onQty, onRemove, flash=false, combo=false }) {
  const [editNote, setEditNote] = useState(false);
  const [note, setNote] = useState(item.notes||'');
  return (
    <div data-line-uid={item.uid} className={flash?'line-flash':undefined} style={{ marginBottom:6, paddingBottom:6, borderBottom:'1px solid rgba(232,160,32,.15)' }}>
      <div style={{ display:'flex',alignItems:'flex-start',gap:8 }}>
        <div style={{ flex:1 }}>
          <div style={{ fontSize:12,fontWeight:600,color:'var(--t1)' }}>{item.menuName||item.menu_name||item.name||'Item'}</div>
          {item.mods?.length>0&&<div style={{ fontSize:10,color:'var(--t3)' }}>{item.mods.map(m=>m.label).join(', ')}</div>}
          {item.notes&&!editNote&&<div style={{ fontSize:10,color:'#f97316',fontStyle:'italic',display:'flex',alignItems:'center',gap:4 }}><Icon name="note" size={11} />{item.notes}</div>}
          {editNote&&(
            <input value={note} onChange={e=>setNote(e.target.value)} onBlur={()=>{item.notes=note;setEditNote(false);}} onKeyDown={e=>e.key==='Enter'&&(item.notes=note,setEditNote(false))} placeholder="Item note..." autoFocus style={{ marginTop:3,width:'100%',background:'var(--bg4)',border:'1px solid var(--acc-b)',borderRadius:5,padding:'3px 7px',color:'var(--t1)',fontSize:11,fontFamily:'inherit',outline:'none' }}/>
          )}
        </div>
        <div style={{ fontSize:12,fontWeight:700,color:'var(--acc)',fontFamily:'DM Mono,monospace',whiteSpace:'nowrap' }}>{money(((item.price||0)*(item.qty||1)))}</div>
      </div>
      <div style={{ display:'flex',alignItems:'center',gap:8,marginTop:4 }}>
        {/* 5.12.126: a Combo has no quantity or note of its own (its picks are the food). */}
        {combo ? <span style={{ fontSize:10,fontWeight:700,color:'var(--t3)' }}>Combo</span> : <>
        <div style={{ display:'flex',alignItems:'center',gap:1,background:'var(--bg4)',border:'1px solid var(--bdr)',borderRadius:6,overflow:'hidden' }}>
          <button onClick={()=>onQty(-1)} style={{ width:22,height:20,background:'transparent',border:'none',color:'var(--t2)',fontSize:14,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center' }}>−</button>
          <div style={{ width:22,height:20,display:'flex',alignItems:'center',justifyContent:'center',fontSize:12,fontWeight:700,color:'var(--t1)' }}>{item.qty}</div>
          <button onClick={()=>onQty(1)} style={{ width:22,height:20,background:'transparent',border:'none',color:'var(--t2)',fontSize:14,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center' }}>+</button>
        </div>
        <button onClick={()=>{setEditNote(true);setNote(item.notes||'');}} style={{ fontSize:10,color:item.notes?'#f97316':'var(--t4)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit',display:'inline-flex',alignItems:'center',gap:4 }}><Icon name="note" size={11} />{item.notes?'Edit note':'Add note'}</button>
        </>}
        <button onClick={onRemove} style={{ marginLeft:'auto',fontSize:10,color:'var(--red)',background:'none',border:'none',cursor:'pointer',fontFamily:'inherit' }}>Remove</button>
      </div>
    </div>
  );
}

// ─── Quick Item Builder (variants/modifiers inline) ───────────────────────────
function QuickItemBuilder({ item, menuItems=[], modifierGroupDefs=[], onConfirm, onCancel }) {
  const [selections, setSelections] = useState({});
  const [selectedVariant, setSelectedVariant] = useState(null);
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState('');

  // Resolve variant children from menuItems (they have parentId === item.id)
  const variantChildren = (menuItems||[]).filter(i => ((i.parentId || i.parent_id) === item.id) && !i.archived);

  // Resolve assigned modifier groups from modifierGroupDefs
  const resolvedGroups = (item.assignedModifierGroups||[]).map(ag => {
    const def = modifierGroupDefs.find(d => d.id === ag.groupId);
    if (!def) return null;
    return { ...def, required: ag.min > 0, min: ag.min, max: ag.max };
  }).filter(Boolean);

  const allRequired = resolvedGroups.filter(g=>g.required).every(g=>!!selections[g.id]);
  const extraCost = Object.values(selections).flat().filter(Boolean).reduce((s,m)=>s+(m?.price||0),0);
  const varPrice = item.type==='variants' ? (selectedVariant?.pricing?.base ?? selectedVariant?.price ?? 0) : (item.pricing?.base ?? item.price ?? 0);
  const total = (varPrice+extraCost)*qty;

  const canConfirm = item.type==='variants' ? !!selectedVariant : (resolvedGroups.some(g=>g.required) ? allRequired : true);

  const buildMods = () => {
    const mods = [];
    if (item.type==='variants' && selectedVariant) {
      mods.push({ label: `${item.variantLabel||'Size'}: ${selectedVariant.menuName||selectedVariant.name}`, price: selectedVariant.pricing?.base??selectedVariant.price??0 });
    }
    Object.entries(selections).forEach(([gid,val]) => {
      if (!val) return;
      const group = resolvedGroups.find(g=>g.id===gid);
      const arr = Array.isArray(val)?val:[val];
      arr.filter(Boolean).forEach(m=>mods.push({ groupLabel:group?.name, label:m.name||m.label, price:m.price||0 }));
    });
    return mods;
  };

  const selVariantName = selectedVariant ? (selectedVariant.menuName||selectedVariant.name) : null;
  const displayName = item.type==='variants' && selVariantName ? `${item.menuName||item.menu_name||item.name} — ${selVariantName}` : (item.menuName||item.menu_name||item.name||'Item');

  return (
    <div style={{ padding:20 }}>
      <div style={{ display:'flex',alignItems:'center',justifyContent:'space-between',marginBottom:16 }}>
        <div style={{ fontSize:16,fontWeight:700,color:'var(--t1)' }}>{item.menuName||item.menu_name||item.name||'Item'}</div>
        <button onClick={onCancel} style={{ background:'none',border:'none',color:'var(--t3)',cursor:'pointer',fontSize:20 }}>×</button>
      </div>

      {item.type==='variants'&&(
        <div style={{ marginBottom:16 }}>
          <div style={{ fontSize:11,fontWeight:700,color:'var(--t2)',textTransform:'uppercase',letterSpacing:'.06em',marginBottom:8 }}>{item.variantLabel||'Size'}</div>
          {variantChildren.map(v=>(
            <button key={v.id} onClick={()=>setSelectedVariant(v)} style={{ display:'flex',alignItems:'center',justifyContent:'space-between',width:'100%',padding:'10px 14px',borderRadius:10,cursor:'pointer',fontFamily:'inherit',marginBottom:6,border:`1.5px solid ${selectedVariant?.id===v.id?'var(--acc)':'var(--bdr)'}`,background:selectedVariant?.id===v.id?'var(--acc-d)':'var(--bg3)',color:selectedVariant?.id===v.id?'var(--acc)':'var(--t1)',textAlign:'left' }}>
              <span style={{ fontSize:13,fontWeight:500,flex:1,minWidth:0,overflowWrap:'anywhere' }}>{v.menuName||v.name}</span>
              <span style={{ fontSize:14,fontWeight:700,flexShrink:0,marginLeft:10,fontFamily:'DM Mono,monospace' }}>{money((v.pricing?.base??v.price??0))}</span>
            </button>
          ))}
        </div>
      )}

      {resolvedGroups.map(group=>(
        <div key={group.id} style={{ marginBottom:14 }}>
          <div style={{ display:'flex',alignItems:'center',gap:8,marginBottom:8 }}>
            <span style={{ fontSize:11,fontWeight:700,color:'var(--t2)',textTransform:'uppercase',letterSpacing:'.06em' }}>{group.name}</span>
            {group.required&&<span style={{ fontSize:10,color:'var(--red)',fontWeight:600 }}>Required</span>}
          </div>
          {(group.options||[]).map(opt=>{
            const cur=selections[group.id];
            const isSel=group.max>1?!!(cur||[]).find(o=>o.id===opt.id):cur?.id===opt.id;
            const toggle=()=>setSelections(s=>group.max>1?{...s,[group.id]:isSel?(cur||[]).filter(o=>o.id!==opt.id):[...(cur||[]),opt]}:{...s,[group.id]:isSel?null:opt});
            return(
              <button key={opt.id} onClick={toggle} style={{ display:'flex',alignItems:'center',justifyContent:'space-between',width:'100%',padding:'9px 12px',borderRadius:9,cursor:'pointer',fontFamily:'inherit',marginBottom:5,border:`1.5px solid ${isSel?'var(--acc)':'var(--bdr)'}`,background:isSel?'var(--acc-d)':'var(--bg3)' }}>
                <span style={{ fontSize:13,fontWeight:500,flex:1,minWidth:0,overflowWrap:'anywhere',color:isSel?'var(--acc)':'var(--t1)' }}>{opt.name||opt.label}</span>
                {(opt.price||0)>0&&<span style={{ fontSize:12,fontWeight:600,flexShrink:0,marginLeft:10,color:isSel?'var(--acc)':'var(--t3)' }}>+{money(opt.price)}</span>}
              </button>
            );
          })}
        </div>
      ))}

      <div style={{ marginBottom:14 }}>
        <div style={{ fontSize:11,fontWeight:700,color:'var(--t2)',textTransform:'uppercase',letterSpacing:'.06em',marginBottom:6 }}>Item note</div>
        <input value={note} onChange={e=>setNote(e.target.value)} placeholder="No ice, extra lime, well done..." className="input"/>
      </div>

      <div style={{ display:'flex',alignItems:'center',gap:12,marginBottom:14 }}>
        <span style={{ fontSize:12,color:'var(--t2)' }}>Qty</span>
        <div style={{ display:'flex',alignItems:'center',gap:8,marginLeft:'auto' }}>
          <button onClick={()=>setQty(q=>Math.max(1,q-1))} style={{ width:28,height:28,borderRadius:'50%',border:'1px solid var(--bdr2)',background:'transparent',color:'var(--t2)',fontSize:16,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center' }}>−</button>
          <span style={{ fontSize:16,fontWeight:700,minWidth:24,textAlign:'center',color:'var(--t1)' }}>{qty}</span>
          <button onClick={()=>setQty(q=>q+1)} style={{ width:28,height:28,borderRadius:'50%',border:'1px solid var(--bdr2)',background:'transparent',color:'var(--t2)',fontSize:16,cursor:'pointer',fontFamily:'inherit',display:'flex',alignItems:'center',justifyContent:'center' }}>+</button>
        </div>
      </div>

      <button onClick={()=>onConfirm(buildMods(),{displayName,qty,linePrice:total,notes:note})} disabled={!canConfirm} className="btn btn-acc btn-full btn-lg" style={{ opacity:canConfirm?1:.4 }}>
        Add to round · {money(total)}
      </button>
    </div>
  );
}

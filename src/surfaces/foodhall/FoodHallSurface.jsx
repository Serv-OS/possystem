// src/surfaces/foodhall/FoodHallSurface.jsx
//
// FOOD HALL. The hall site's QR code opens this page. ONE basket across the hall's kitchens and
// ONE payment; the server turns it into one order per kitchen (place_food_hall_order), so each
// kitchen gets only its own items, and a kitchen that says no is left out (Peter's rule).
//
// 5.12.330, the screens Peter approved (mockup, 19 Dec 2026), researched against the best halls:
//   Home      the hall bar (its name and logo, how many kitchens are open), "To my table" or
//             "I'll collect" (each switched on or off for the hall in the admin portal), search
//             across every kitchen and its dishes, chips (All, Open now, each food type), and a
//             tile per kitchen in its own brand: logo, picture, Open or Closed, ready time, how
//             many of its things are in the basket.
//   Kitchen   the kitchen's own online menu (its opening hours, 86, menus, options, allergens,
//             branding, translations, sold as all work as on its own ordering link) under a bar
//             with "All" back to the tiles and a strip of every kitchen's logo to hop between.
//   Order     one page grouped by kitchen, lines can be changed, table or collect, one payment.
//   Tracking  each kitchen's progress on one page, kept if the page is reloaded.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { platformSupabase, supabase } from '../../lib/supabase';
import { lookupLocationBySlug } from '../../lib/customerUrl';
import { venueDisplayName } from '../../lib/venueDisplayName';
import { money } from '../../lib/currency';
import { venueOpenInfo } from '../../lib/foodHall/hallOpen';
import { readOrderingClosed, closedUntilFor, withClosedUntil } from '../../lib/orderingClosed';   // 5.12.345 Close ordering early
import { hallBasketSummary } from '../../lib/foodHall/hallBasket';
import { hallTiles, hallCuisines, hallSearch, hallCountWords, inkOn } from '../../lib/foodHall/hallHome';
import { hallTableNumber } from '../../lib/foodHall/hallOrder';
import { sheetThemeFrom } from '../online/sheetTheme';
import { opensWords } from '../../lib/venueDates';
import { leadMinutesFor } from '../../lib/online/orderTiming';
import { prepMinutes, prepRuleFromLocation, liveOrderCount } from '../../lib/prepTime';
import OnlineSurface from '../online/OnlineSurface';
import FoodHallCheckout from './FoodHallCheckout';
import { KitchenLogo, TableSheet, HallTracker } from './HallBits';
import { HALL, HALL_CSS, loadHallFonts } from './hallStyle';

const KTOP = 64;   // the kitchen bar's height; the kitchen's own sticky bars sit under it
const TRACK_KEEP_MS = 12 * 60 * 60 * 1000;
const trackKey = (hallId) => `fh-track:${hallId}`;

function readTrack(hallId) {
  try {
    const t = JSON.parse(localStorage.getItem(trackKey(hallId)) || 'null');
    return t && Date.now() - (t.at || 0) < TRACK_KEEP_MS ? t : null;
  } catch { return null; }
}

export default function FoodHallSurface({ hallLocation, hall, tableId = null, channel: channelProp = null }) {
  // 5.12.345: the way this hall link orders (online, or QR for a table or counter link).
  const channel = channelProp || (tableId ? 'qr' : 'online');
  const hallOpsId = hallLocation?.ops_location_id || hallLocation?.id;
  const ways = useMemo(() => ({ table: hall?.tableService !== false, collect: hall?.counterCollect !== false || hall?.tableService === false }), [hall]);
  const showClosed = hall?.showClosed !== false;

  const [base, setBase] = useState(null);          // [{ opsId, name, row, tagline, cuisine, logo, hero, brand }]
  const [loadError, setLoadError] = useState('');
  const [busy, setBusy] = useState({});            // opsId -> live prep minutes
  const [tick, setTick] = useState(0);             // re-reads open or closed every minute
  const [track, setTrack] = useState(() => readTrack(hallOpsId));   // an order just paid, kept 12 hours
  const [view, setView] = useState(() => (track ? 'track' : 'home'));   // home | kitchen | order | track
  const [active, setActive] = useState(null);
  const [opened, setOpened] = useState({});        // kitchens mounted (kept, so baskets stay)
  const [parts, setParts] = useState({});          // opsId -> what the kitchen's menu reported
  const [rows, setRows] = useState({});            // opsId -> its dishes, for the hall search
  const [query, setQuery] = useState('');
  const [chip, setChip] = useState('all');
  const [how, setHow] = useState(() => (ways.table && (tableId || !ways.collect) ? 'table' : (ways.collect ? 'collect' : 'table')));
  const [table, setTable] = useState(() => hallTableNumber(tableId));
  const [tableSheet, setTableSheet] = useState(false);
  const [clearKey, setClearKey] = useState(0);
  const [searched, setSearched] = useState(false);
  const [covered, setCovered] = useState({});      // opsId -> a pop-up of that kitchen is open   // once someone searches, every kitchen's menu is read
  const binds = useRef({});
  const page = useRef(null);   // the hall's own scroll frame (customer pages do not scroll the window)
  const toTop = useCallback(() => { if (page.current) page.current.scrollTop = 0; }, []);

  useEffect(() => { loadHallFonts(); }, []);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const list = hall?.venues || [];
        const ids = list.map((v) => v.location_id);
        const { data, error } = await platformSupabase.from('locations').select('online_slug, ops_location_id').in('ops_location_id', ids);
        if (error) throw error;
        const slugOf = Object.fromEntries((data || []).map((r) => [r.ops_location_id, r.online_slug]));
        // 5.12.345 Close ordering early: a kitchen whose manager closed its online orders (QR orders
        // when the hall link is a table QR) shows as closed until its next trading day. Read once here
        // and again by the checkout before the card. A failed read means open.
        const [got, closed] = await Promise.all([
          Promise.all(ids.map((id) => (slugOf[id] ? lookupLocationBySlug(slugOf[id], platformSupabase) : null))),
          Promise.all(ids.map((id) => readOrderingClosed(supabase, id))),
        ]);
        if (!live) return;
        const out = list.map((v, i) => {
          const until = closedUntilFor(closed[i], channel);
          const row = got[i] && until ? { ...got[i], opening_hours: withClosedUntil(got[i].opening_hours, until) } : got[i];
          if (!row) return null;
          const th = sheetThemeFrom(row.online_branding || {}, venueDisplayName(row));
          return { opsId: v.location_id, name: venueDisplayName(row) || v.name, row, tagline: v.tagline || '', cuisine: v.cuisine || '', logo: th.logo, hero: th.hero, brand: th.accent };
        }).filter(Boolean);
        setBase(out);
        // Ready times use each kitchen's own prep rule and how busy it is now (as its checkout does).
        Promise.all(out.map(async (v) => {
          const load = await liveOrderCount(supabase, v.opsId).then((n) => n?.load ?? 0).catch(() => 0);
          return [v.opsId, prepMinutes(leadMinutesFor(v.row), load, prepRuleFromLocation(v.row)).minutes];
        })).then((pairs) => { if (live) setBusy(Object.fromEntries(pairs)); }).catch(() => {});
      } catch (e) {
        if (live) setLoadError(e?.message || 'load_failed');
      }
    })();
    return () => { live = false; };
  }, [hall, channel]);

  // Open or closed now, from each kitchen's own opening hours (read again every minute).
  const venues = useMemo(() => (base || []).map((v) => ({ ...v, closedInfo: venueOpenInfo(v.row) })),
    [base, tick]);   // eslint-disable-line react-hooks/exhaustive-deps

  const report = useCallback((opsId, part) => setParts((p) => ({ ...p, [opsId]: part })), []);
  const reportRows = useCallback((opsId, list) => setRows((r) => ({ ...r, [opsId]: list })), []);
  const cover = useCallback((opsId, on) => setCovered((c) => (!!c[opsId] === !!on ? c : { ...c, [opsId]: !!on })), []);
  const bind = useCallback((opsId, fn) => {
    binds.current[opsId] = fn;
    return () => { if (binds.current[opsId] === fn) delete binds.current[opsId]; };
  }, []);
  const goOrder = useCallback(() => { setView('order'); toTop(); }, [toTop]);
  const hallProp = useMemo(() => ({ report, rows: reportRows, bind, cover, onCheckout: goOrder, clearKey, top: KTOP }), [report, reportRows, bind, cover, goOrder, clearKey]);
  const summary = useMemo(() => hallBasketSummary(venues, parts), [venues, parts]);
  const cuisines = useMemo(() => hallCuisines(showClosed ? venues : venues.filter((v) => !v.closedInfo)), [venues, showClosed]);
  const tiles = useMemo(() => hallTiles(venues, { chip, query, showClosed }), [venues, chip, query, showClosed]);
  const found = useMemo(() => hallSearch(venues, rows, query, { showClosed }), [venues, rows, query, showClosed]);
  const strip = useMemo(() => venues.filter((v) => showClosed || !v.closedInfo || summary.byVenue[v.opsId]?.count), [venues, showClosed, summary]);

  // Searching dishes needs every kitchen's menu: once someone searches, the menus not opened yet
  // are mounted too (hidden) so each can tell the hall its dishes.
  const searchable = useMemo(() => venues.filter((v) => showClosed || !v.closedInfo), [venues, showClosed]);
  const mounted = (v) => !!opened[v.opsId] || (searched && searchable.some((x) => x.opsId === v.opsId));

  const openKitchen = (id, dishId = null) => {
    setActive(id);
    setOpened((o) => ({ ...o, [id]: true }));
    setView('kitchen');
    toTop();
    if (dishId) setTimeout(() => binds.current[id]?.('open', dishId), 60);
  };
  const goHome = () => { setView('home'); toTop(); };
  const edit = (opsId, op, ...args) => binds.current[opsId]?.(op, ...args);

  const onPlaced = (t) => {
    setClearKey((k) => k + 1);
    if (!t) return;
    const kept = { ...t, at: Date.now() };
    try { localStorage.setItem(trackKey(hallOpsId), JSON.stringify(kept)); } catch { /* private mode: shown, not kept */ }
    setTrack(kept);
    setView('track');
    toTop();
  };
  const orderMore = () => {
    try { localStorage.removeItem(trackKey(hallOpsId)); } catch { /* nothing kept */ }
    setTrack(null);
    goHome();
  };

  const hallTheme = useMemo(() => sheetThemeFrom(hallLocation?.online_branding || {}, venueDisplayName(hallLocation)), [hallLocation]);
  const acc = hallLocation?.online_branding?.brand_color || hallLocation?.online_branding?.accent_color ? hallTheme.accent : HALL.brass;
  // The accent as text on white: the colour itself, or ink when it is too pale to read.
  const cssVars = { '--fh-acc': acc, '--fh-acc-ink': inkOn(acc), '--fh-acc-text': inkOn(acc) === '#fff' ? acc : HALL.ink };

  if (loadError) return <Plain title="We could not load the food hall" body="Please refresh the page, or order at a counter." />;
  if (!base) return <Plain title="Loading the kitchens…" />;
  if (venues.length === 0) return <Plain title="Nothing to order yet" body="Please order at a counter." />;

  const hallName = venueDisplayName(hallLocation);
  const popUp = !!covered[active];   // the kitchen on screen has a pop-up open: the hall bars step aside
  const readyWords = (v) => (v.closedInfo
    ? (v.closedInfo.reopenAt ? `Opens ${opensWords(v.closedInfo.reopenAt, v.row?.timezone || 'Europe/London', v.row?.currency, 'short').replace(',', '')}` : 'Closed today')
    : `Ready in about ${busy[v.opsId] ?? leadMinutesFor(v.row)} min`);

  return (
    <div className="fh" style={cssVars} ref={page}>
      <style>{HALL_CSS}</style>

      {view === 'home' && (
        <>
          <header className="fh-bar">
            <div className="fh-in">
            <div className="fh-row">
              <span className="fh-mark">{hallTheme.logo ? <img src={hallTheme.logo} alt="" /> : hallName.slice(0, 2).toUpperCase()}</span>
              <div style={{ minWidth: 0 }}>
                <h1 className="fh-name" style={{ margin: 0 }}>{hallName}</h1>
                <div className="fh-sub">{hallCountWords(showClosed ? venues : venues.filter((v) => !v.closedInfo))}</div>
              </div>
            </div>
            <div className={`fh-howto${ways.table && ways.collect ? '' : ' one'}`} role="group" aria-label="How you get your food">
              {ways.table && <button type="button" aria-pressed={how === 'table'} onClick={() => { setHow('table'); if (!table) setTableSheet(true); }}>To my table</button>}
              {ways.collect && <button type="button" aria-pressed={how === 'collect'} onClick={() => setHow('collect')}>I'll collect</button>}
            </div>
            <div className="fh-tline">
              {how === 'table'
                ? <><span>{table ? <>Food comes to <b>table {table}</b></> : 'Add your table number'}</span><button type="button" onClick={() => setTableSheet(true)}>{table ? 'Change' : 'Add'}</button></>
                : <span>Collect from each counter. We text you when it is ready.</span>}
            </div>
            </div>
          </header>
          <div className="fh-home">

          <div className="fh-search">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={HALL.ink3} strokeWidth="2" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
            <input type="search" value={query} onChange={(e) => { setQuery(e.target.value); if (e.target.value.trim()) setSearched(true); }} placeholder="Search every kitchen" aria-label="Search every kitchen and dish" enterKeyHint="search" />
            {query && <button type="button" onClick={() => setQuery('')}>Clear</button>}
          </div>

          {query.trim() ? (
            <div style={{ padding: '0 16px 130px', display: 'flex', flexDirection: 'column', gap: 8, maxWidth: 700 }}>
              <div className="fh-sect" style={{ padding: '16px 0 2px' }}><h2>Results</h2><span>{found.kitchens.length + found.dishes.length === 0 ? 'Nothing found' : ''}</span></div>
              {found.kitchens.map((v) => (
                <button key={v.opsId} type="button" className="fh-res" onClick={() => openKitchen(v.opsId)}>
                  <KitchenLogo v={v} size={38} />
                  <span><b>{v.name}</b><small>{v.closedInfo ? readyWords(v) : (v.tagline || v.cuisine || 'Kitchen')}</small></span>
                </button>
              ))}
              {found.dishes.map(({ venue: v, row: r }) => (
                <button key={`${v.opsId}:${r.id}`} type="button" className="fh-res" onClick={() => openKitchen(v.opsId, r.id)} style={r.soldOut || v.closedInfo ? { opacity: 0.6 } : undefined}>
                  <KitchenLogo v={v} size={38} />
                  <span style={{ minWidth: 0 }}><b>{r.name}</b><small>{v.name}{r.soldOut ? ', sold out' : v.closedInfo ? `, ${readyWords(v).toLowerCase()}` : ''}</small></span>
                  <span className="pr">{r.from ? 'from ' : ''}{money(r.price)}</span>
                </button>
              ))}
              {searchable.some((v) => !rows[v.opsId]) && <div className="fh-note">Still looking through the menus…</div>}
            </div>
          ) : (
            <>
              {(cuisines.length > 0 || venues.some((v) => v.closedInfo)) && (
                <div className="fh-chips" role="group" aria-label="Filter the kitchens">
                  <button type="button" className="fh-chip" aria-pressed={chip === 'all'} onClick={() => setChip('all')}>All</button>
                  {showClosed && venues.some((v) => v.closedInfo) && <button type="button" className="fh-chip" aria-pressed={chip === 'open'} onClick={() => setChip('open')}>Open now</button>}
                  {cuisines.map((c) => <button key={c} type="button" className="fh-chip" aria-pressed={chip === c} onClick={() => setChip(c)}>{c}</button>)}
                </div>
              )}
              <div className="fh-sect"><h2>Choose a kitchen</h2><span>Mix and match, pay once</span></div>
              <div className="fh-grid">
                {tiles.map((v) => {
                  const n = summary.byVenue[v.opsId]?.count || 0;
                  return (
                    <button key={v.opsId} type="button" className={`fh-tile${v.closedInfo ? ' closed' : ''}`} onClick={() => openKitchen(v.opsId)}
                      aria-label={`${v.name}, ${v.closedInfo ? 'closed' : 'open'}${n ? `, ${n} in your order` : ''}`}>
                      <div className="fh-cover" style={{ background: v.hero ? `center/cover no-repeat url("${encodeURI(v.hero)}"), ${v.brand}` : v.brand }}>
                        {!v.hero && <span className="fh-pat" />}
                        {n > 0 && <span className="fh-incart">{n}</span>}
                        <span className={`fh-status ${v.closedInfo ? 'shut' : 'open'}`}>{v.closedInfo ? 'Closed' : 'Open'}</span>
                        <KitchenLogo v={v} size={48} />
                      </div>
                      <div className="fh-tbody">
                        <span className="fh-tname">{v.name}</span>
                        {v.tagline && <span className="fh-tdesc">{v.tagline}</span>}
                        <span className="fh-tmeta">{v.cuisine ? `${v.cuisine} \u00b7 ` : ''}{readyWords(v)}</span>
                      </div>
                    </button>
                  );
                })}
                {tiles.length === 0 && <div className="fh-note" style={{ gridColumn: '1/-1' }}>No kitchens match. <button type="button" style={{ color: HALL.ink, fontWeight: 700, textDecoration: 'underline' }} onClick={() => { setChip('all'); setQuery(''); }}>Show them all</button></div>}
              </div>
            </>
          )}
          </div>
        </>
      )}

      {view === 'kitchen' && !popUp && (
        <div className="fh-ktop">
          <button type="button" className="fh-back" onClick={goHome} aria-label="Back to all kitchens">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="m15 18-6-6 6-6" /></svg>All
          </button>
          <div className="fh-strip" role="tablist" aria-label="Kitchens">
            {strip.map((v) => {
              const n = summary.byVenue[v.opsId]?.count || 0;
              const on = v.opsId === active;
              return (
                <button key={v.opsId} type="button" role="tab" aria-selected={on} aria-current={on ? 'true' : undefined}
                  className={v.closedInfo ? 'shut' : ''} title={v.name} aria-label={`${v.name}${v.closedInfo ? ', closed' : ''}${n ? `, ${n} in your order` : ''}`}
                  onClick={() => openKitchen(v.opsId)}>
                  <KitchenLogo v={v} size={42} />
                  {n > 0 && <span className="n">{n}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Each kitchen's own menu, mounted once opened (hidden when not on screen) so its basket stays. */}
      {venues.filter(mounted).map((v) => (
        <div key={v.opsId} style={{ display: view === 'kitchen' && v.opsId === active ? 'block' : 'none' }}>
          <OnlineSurface location={v.row} counter hall={hallProp} hallShown={view === 'kitchen' && v.opsId === active} closedInfo={v.closedInfo} />
        </div>
      ))}

      {view === 'order' && (
        <FoodHallCheckout hallLocation={hallLocation} channel={channel} venues={venues} parts={parts}
          how={how} table={table} ways={ways} onHow={setHow} onTable={() => setTableSheet(true)}
          onClose={() => (active ? setView('kitchen') : goHome())} onAddMore={goHome} onEdit={edit}
          onPlaced={onPlaced} />
      )}

      {view === 'track' && track && <HallTracker track={track} venues={venues} onMore={orderMore} money={money} />}

      {(view === 'home' || (view === 'kitchen' && !popUp)) && summary.count > 0 && (
        <div className="fh-bbar">
          <button type="button" onClick={goOrder}>
            <span className="count">{summary.count}</span>
            <span className="lbl">View order<small>{summary.venueCount === 1 ? '1 kitchen' : `${summary.venueCount} kitchens`}, pay once</small></span>
            <span className="tot">{money(summary.goodsMinor / 100)}</span>
          </button>
        </div>
      )}

      {tableSheet && <TableSheet value={table} onClose={() => setTableSheet(false)} onSave={(t) => { setTable(t); setHow('table'); setTableSheet(false); }} />}
    </div>
  );
}

function Plain({ title, body }) {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, textAlign: 'center', fontFamily: HALL.body, background: HALL.ground, color: HALL.ink }}>
      <div><div style={{ fontSize: 21, fontWeight: 800 }}>{title}</div>{body && <div style={{ fontSize: 16.5, marginTop: 8, color: HALL.ink2 }}>{body}</div>}</div>
    </div>
  );
}

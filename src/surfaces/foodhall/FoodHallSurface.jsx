// src/surfaces/foodhall/FoodHallSurface.jsx
//
// FOOD HALL release 1 (19 Dec 2026). The hall site's QR code opens this page: a tab per venue,
// each venue's own online menu (OnlineSurface, counter collect), ONE basket across the venues and
// ONE card payment. The server turns it into one order per venue (place_food_hall_order), so each
// kitchen gets only its own items. Release 1: the payment lands in the hall site's card account.

import { useCallback, useEffect, useMemo, useState } from 'react';
import { platformSupabase } from '../../lib/supabase';
import { lookupLocationBySlug } from '../../lib/customerUrl';
import { venueDisplayName } from '../../lib/venueDisplayName';
import { money } from '../../lib/currency';
import { venueOpenInfo } from '../../lib/foodHall/hallOpen';
import OnlineSurface from '../online/OnlineSurface';
import FoodHallCheckout from './FoodHallCheckout';
import { hallBasketSummary } from '../../lib/foodHall/hallBasket';

export default function FoodHallSurface({ hallLocation, hall }) {
  const [venues, setVenues] = useState(null);   // [{ opsId, name, row }] in the hall's order
  const [loadError, setLoadError] = useState('');
  const [active, setActive] = useState(null);
  const [opened, setOpened] = useState({});     // venues visited (kept mounted so baskets stay)
  const [parts, setParts] = useState({});       // opsId -> what OnlineSurface reported
  const [checkout, setCheckout] = useState(false);
  const [clearKey, setClearKey] = useState(0);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const ids = (hall?.venues || []).map((v) => v.location_id);
        const { data, error } = await platformSupabase.from('locations').select('online_slug, ops_location_id').in('ops_location_id', ids);
        if (error) throw error;
        const slugOf = Object.fromEntries((data || []).map((r) => [r.ops_location_id, r.online_slug]));
        const rows = await Promise.all(ids.map((id) => (slugOf[id] ? lookupLocationBySlug(slugOf[id], platformSupabase) : null)));
        if (!live) return;
        const list = (hall?.venues || []).map((v, i) => ({ opsId: v.location_id, name: rows[i] ? venueDisplayName(rows[i]) : v.name, row: rows[i], closedInfo: rows[i] ? venueOpenInfo(rows[i]) : null }))
          .filter((v) => v.row);
        setVenues(list);
        if (list[0]) { setActive(list[0].opsId); setOpened({ [list[0].opsId]: true }); }
      } catch (e) {
        if (live) setLoadError(e?.message || 'load_failed');
      }
    })();
    return () => { live = false; };
  }, [hall]);

  const report = useCallback((opsId, part) => setParts((p) => ({ ...p, [opsId]: part })), []);
  const onCheckout = useCallback(() => setCheckout(true), []);
  const hallProp = useMemo(() => ({ report, onCheckout, clearKey }), [report, onCheckout, clearKey]);
  const summary = useMemo(() => hallBasketSummary(venues || [], parts), [venues, parts]);
  const pick = (id) => { setActive(id); setOpened((o) => ({ ...o, [id]: true })); window.scrollTo?.(0, 0); };

  if (loadError) return <Plain title="Couldn't load the food hall" body="Please refresh the page or order at a counter."/>;
  if (!venues) return <Plain title="Loading…"/>;
  if (venues.length === 0) return <Plain title="Nothing to order yet" body="Please order at a counter."/>;

  return (
    <div style={{ minHeight: '100vh', background: '#f6f6f4' }}>
      <div style={{ position: 'sticky', top: 0, zIndex: 50, background: '#111', color: '#fff', padding: '10px 12px 0' }}>
        <div style={{ fontSize: 18, fontWeight: 800, padding: '2px 4px 8px' }}>{venueDisplayName(hallLocation)}</div>
        <div style={{ display: 'flex', gap: 8, overflowX: 'auto', paddingBottom: 10 }} role="tablist">
          {venues.map((v) => {
            const n = summary.byVenue[v.opsId]?.count || 0;
            const on = v.opsId === active;
            return (
              <button key={v.opsId} type="button" role="tab" aria-selected={on} onClick={() => pick(v.opsId)}
                style={{ flex: '0 0 auto', minHeight: 44, padding: '0 16px', borderRadius: 22, border: on ? '2px solid #fff' : '1px solid #555', background: on ? '#fff' : 'transparent', color: on ? '#111' : '#fff', fontSize: 15, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer' }}>
                {v.name}{v.closedInfo ? ' (closed)' : (n > 0 ? ` (${n})` : '')}
              </button>
            );
          })}
        </div>
      </div>

      {venues.filter((v) => opened[v.opsId]).map((v) => (
        <div key={v.opsId} style={{ display: v.opsId === active ? 'block' : 'none' }}>
          <OnlineSurface location={v.row} counter hall={hallProp} closedInfo={v.closedInfo}/>
        </div>
      ))}

      {summary.count > 0 && !checkout && (
        <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 60, padding: 12, background: 'rgba(255,255,255,.96)', borderTop: '1px solid #ddd' }}>
          <button type="button" onClick={onCheckout}
            style={{ width: '100%', minHeight: 52, borderRadius: 12, border: 'none', background: '#111', color: '#fff', fontSize: 17, fontWeight: 800, fontFamily: 'inherit', cursor: 'pointer' }}>
            Pay for everything: {summary.count} {summary.count === 1 ? 'item' : 'items'} from {summary.venueCount} {summary.venueCount === 1 ? 'counter' : 'counters'}, {money(summary.goodsMinor / 100)}
          </button>
        </div>
      )}

      {checkout && (
        <FoodHallCheckout hallLocation={hallLocation} venues={venues} parts={parts}
          onClose={() => setCheckout(false)}
          onPlaced={() => { setClearKey((k) => k + 1); }}/>
      )}
    </div>
  );
}

function Plain({ title, body }) {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24, textAlign: 'center', fontFamily: 'inherit' }}>
      <div><div style={{ fontSize: 20, fontWeight: 800 }}>{title}</div>{body && <div style={{ fontSize: 16, marginTop: 8, color: '#555' }}>{body}</div>}</div>
    </div>
  );
}

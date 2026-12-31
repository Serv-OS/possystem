// HallRentNote (5.12.355): on the sales reports, a food hall office site's takings, the rent from its
// kitchens (src/lib/foodHall/officeRent.js). Owner request, 31 Dec 2026: the office site "earns its money
// from the rent %". When the report reads the database's day sums the rent is already inside Net
// sales; when it reads checks (one site, a short period) it is shown here beside them. Nothing shows
// for a site that is not a hall office (one cheap look, remembered), nor before the SQL runs.

import { useEffect, useState } from 'react';
import { supabase, isMock } from '../../../lib/supabase';
import { officeRentFor, rentPenceBetween } from '../../../lib/foodHall/officeRent';

export default function HallRentNote({ siteIds = [], sites = [], fromDay, toDay, fmt, inFigures = false }) {
  const [state, setState] = useState({ key: '', offices: {}, error: null });
  const key = `${siteIds.join(',')}|${fromDay}|${toDay}`;
  useEffect(() => {
    if (isMock || !siteIds.length || !fromDay || !toDay) return undefined;
    let live = true;
    officeRentFor(supabase, siteIds, fromDay, toDay)
      .then((r) => { if (live) setState({ key, offices: r.offices || {}, error: r.error || null }); })
      .catch(() => {});
    return () => { live = false; };
    // key stands for the sites and the dates
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (state.key !== key) return null;
  const ids = Object.keys(state.offices);
  if (state.error) {
    return <div style={{ fontSize: 15, color: 'var(--red)', margin: '0 0 8px' }}>Hall rent could not be read. {state.error}</div>;
  }
  if (!ids.length) return null;
  const nameOf = (id) => sites.find((s) => s.id === id)?.name || 'The food hall office site';
  const many = siteIds.length > 1;
  return (
    <div style={{ padding: '12px 14px', borderRadius: 10, margin: '0 0 12px', background: 'var(--bg2)', border: '1px solid var(--bdr2)', fontSize: 16 }}>
      {ids.map((id) => {
        const amount = fmt(rentPenceBetween(state.offices[id], fromDay, toDay) / 100);
        // 5.12.355 review: with several sites the rent is money inside the company: in no total here.
        if (many) return <div key={id}>Hall rent {amount} not counted in the company total. It is the takings of {nameOf(id)} (the food hall office site): choose that site on its own to see it.</div>;
        return (
          <div key={id}>
            {nameOf(id)} is the food hall office site: its takings are the rent from the kitchens, {amount} in these dates
            {inFigures ? ', included in Net sales below.' : '. Daily trading and the Owner app count it as Net sales.'}
          </div>
        );
      })}
    </div>
  );
}

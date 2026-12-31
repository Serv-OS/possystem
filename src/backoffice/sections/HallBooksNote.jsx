// src/backoffice/sections/HallBooksNote.jsx
//
// 5.12.355 review (31 Dec 2026): on the Xero and QuickBooks cards of a food hall OFFICE SITE, says
// when its rent is never posted because the office site and a kitchen share the same books (the
// rent is then money inside one company). One read of food_hall_office_books (20270215a); any
// other site, or before that SQL has run, shows nothing.
import { useEffect, useState } from 'react';
import { supabase, isMock } from '../../lib/supabase';
import { OFFICE_BOOKS_RPC, SHARED_BOOKS_WORDS, sharesBooksFrom } from '../../../supabase/functions/_shared/hallRentTakings.js';

export default function HallBooksNote({ locId, system = 'xero', style = null }) {
  const [state, setState] = useState({ loc: null, shared: false });
  useEffect(() => {
    if (isMock || !locId) return undefined;
    let live = true;
    supabase.rpc(OFFICE_BOOKS_RPC, { p_office: locId })
      .then(({ data, error }) => { if (live && !error) setState({ loc: locId, shared: sharesBooksFrom(data, system) }); })
      .catch(() => {});
    return () => { live = false; };
  }, [locId, system]);
  if (state.loc !== locId || !state.shared) return null;
  return (
    <div style={{ padding: '10px 12px', borderRadius: 10, background: 'var(--bg2)', border: '1px solid var(--bdr2)', fontSize: 14, lineHeight: 1.4, margin: '8px 0', ...(style || {}) }}>
      {SHARED_BOOKS_WORDS}
    </div>
  );
}

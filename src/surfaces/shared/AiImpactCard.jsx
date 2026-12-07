// src/surfaces/shared/AiImpactCard.jsx
//
// 5.12.228: "AI impact this month" on the Owner app home: actions done, hours saved (an estimate),
// tickets saved and the approval rate, across every venue the owner reaches. The numbers come from
// ai-actions (action 'impact'), counted from real rows; Back Office, AI Assistant, AI impact shows
// the detail and How we count. Icons, never emoji. Draws nothing if it cannot load (never blocks home).

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { loadAiImpact, rateText, hoursText, isQuiet } from '../../lib/aiImpact';
import { Icon } from '../../components/ServOSIcons';

const invoke = () => (supabase ? (name, opts) => supabase.functions.invoke(name, opts) : null);

function Fig({ label, value, tag }) {
  return (
    <div style={{ background: 'var(--bg2)', borderRadius: 10, padding: '8px 10px' }}>
      <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--t1)', lineHeight: 1.15 }}>{value}</div>
      <div style={{ fontSize: 9.5, color: 'var(--t4)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em', marginTop: 2 }}>{label}{tag ? ` (${tag})` : ''}</div>
    </div>
  );
}

export default function AiImpactCard() {
  const [d, setD] = useState(null);
  useEffect(() => {
    let live = true;
    loadAiImpact(invoke(), { period: 'this_month' }).then((r) => { if (live && r.ok && !r.data?.needs_update) setD(r.data); });
    return () => { live = false; };
  }, []);
  if (!d || !d.totals) return null;
  const t = d.totals;
  const quiet = isQuiet(d);
  return (
    <div className="sv-glass" style={{ padding: '16px 18px', borderRadius: 16, border: '1px solid var(--bdr)', marginBottom: 12, color: 'var(--t1)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
        <div style={{ width: 32, height: 32, borderRadius: 9, display: 'grid', placeItems: 'center', background: 'var(--acc-d)', color: 'var(--acc)', flexShrink: 0 }}><Icon name="sparkles" size={17} /></div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 800 }}>AI impact this month</div>
          <div style={{ fontSize: 11.5, color: 'var(--t3)' }}>{d.venues?.length > 1 ? `Across your ${d.venues.length} venues` : 'Counted from your records'}</div>
        </div>
      </div>
      {quiet ? (
        <div style={{ fontSize: 12.5, color: 'var(--t3)', lineHeight: 1.5 }}>Nothing to count yet. As the morning brief and the Device doctor run, this shows what the AI did: actions done, hours saved, tickets saved and how often you say Yes.</div>
      ) : (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 8 }}>
            <Fig label="Actions done" value={t.done} />
            <Fig label="Hours saved" value={hoursText(t.minutes_saved)} tag="estimate" />
            <Fig label="Tickets saved" value={t.tickets_saved} />
            <Fig label="Approval rate" value={rateText(t.approval_rate)} />
          </div>
          <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 8, lineHeight: 1.45 }}>
            {t.automatic} done by the AI itself, {t.yes} after a Yes, {t.no} said No. Detail and how we count: Back Office, AI Assistant, AI impact.
          </div>
        </>
      )}
    </div>
  );
}

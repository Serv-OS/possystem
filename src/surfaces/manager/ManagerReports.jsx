// ManagerReports — today's takings (ex-VAT) + the live floor with the tested stalled rule.
// Single venue (multi-site stays in Back Office). Read-only for supervisors.
// Reads the shared snapshot from ctx (ManagerSurface polls once for every tab).
import { useState } from 'react';
import { classifyFloor } from '../../lib/manager/floor';
import { sendNudge } from '../../lib/nudge';
import { money } from '../../lib/currency';
import { taxText } from '../../lib/taxWords';   // 5.12.57: the snapshot venue's own tax words
import { Header, Hero, Stat, SectionTitle, mono } from './ui';
import { useLayout } from './useLayout';
import { venueText } from '../../lib/venueWords.js';

export default function ManagerReports({ ctx }) {
  const L = useLayout();
  const { flags, snap, snapErr: err, loc, operator } = ctx;
  const [nudged, setNudged] = useState({});
  const nudge = (s) => {
    sendNudge(loc, { table: s.label, covers: s.covers, waitMins: s.waitMins, by: operator?.name });
    setNudged((n) => ({ ...n, [s.id]: true }));
  };

  const m = snap?.money;
  const floor = snap ? classifyFloor(snap.floor) : null;
  const cur = (v) => money(Number(v) || 0, m?.currency);

  return (
    <div style={L.s.page2}>
      <Header title="Reports" sub={flags.reports_readonly ? "Today · view only" : "Today's takings + floor"} />
      {!snap && !err && <div style={{ color: 'var(--t3)', padding: 16, ...mono, ...L.s.span }}>Loading…</div>}
      {err && <div className="sv-glass" style={{ padding: 16, marginTop: 12, color: 'var(--t3)', fontSize: 13, ...L.s.span }}>Couldn’t load takings ({err}). Pull again shortly.</div>}

      {m && (
        <div style={L.s.pane}>
          <div style={{ marginTop: 12 }}>
            <Hero label={taxText('Net sales today (ex-VAT)', snap?.currency || m.currency)} value={cur(m.net)}
              sub={m.rentError ? `${m.rentError}.` : m.hallOffice ? `Rent from the kitchens: ${cur(m.rent)}` : m.forecastPct != null ? `${m.forecastPct}% of ${cur(m.forecast)} ${m.forecastSource === 'ai' ? 'AI forecast' : 'forecast'}` : `${m.orders} orders`} />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 10, ...L.s.statGrid }}>
            <Stat label="Orders" value={m.orders} />
            <Stat label="Avg check" value={cur(m.avgCheck)} />
            <Stat label="Tips" value={cur(m.tips)} />
            <Stat label={venueText('[[Labour]] %', m.currency)} value={m.labourPct != null ? `${m.labourPct}%` : '—'}
              tone={m.labourPct != null && m.labourTargetPct != null && m.labourPct > m.labourTargetPct * 100 ? 'var(--red)' : 'var(--t1)'} />
          </div>
        </div>
      )}

      {floor && (
        <div style={L.s.pane}>
          <SectionTitle right={`${floor.dining.length + floor.held.length + floor.seated_no_order.length + floor.stalled.length} open`}>Live floor</SectionTitle>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, ...L.s.statGrid }}>
            <Stat label="Dining" value={floor.dining.length} tone="var(--grn)" />
            <Stat label="Seated · no order" value={floor.seated_no_order.length} tone={floor.seated_no_order.length ? 'var(--orn)' : 'var(--t1)'} />
            <Stat label={venueText('Held / [[bill]]', snap?.money?.currency)} value={floor.held.length} />
            <Stat label="Stalled" value={floor.stalled.length} tone={floor.stalled.length ? 'var(--red)' : 'var(--grn)'} />
          </div>

          {floor.stalled.length > 0 && (
            <>
              <SectionTitle>Stalled · act now</SectionTitle>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                {floor.stalled.map((s) => (
                  <div key={s.id} className="sv-glass" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14, border: '1px solid var(--red-b)' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: 14, fontWeight: 700 }}>{s.label}{s.covers ? ` · ${s.covers} covers` : ''}</div>
                      <div style={{ fontSize: 11, color: 'var(--red)', ...mono }}>waiting {s.waitMins}m{s.server ? ` · ${s.server}` : ''}</div>
                    </div>
                    {!flags.reports_readonly && (
                      <button onClick={() => nudge(s)} disabled={!!nudged[s.id]} className="sv-glass"
                        style={{ padding: '8px 14px', borderRadius: 999, border: '1px solid var(--bdr)', cursor: nudged[s.id] ? 'default' : 'pointer', color: nudged[s.id] ? 'var(--grn)' : 'var(--acc)', fontWeight: 800, fontSize: 12.5, fontFamily: 'inherit' }}>
                        {nudged[s.id] ? '✓ Nudged' : 'Nudge'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 16, lineHeight: 1.5, ...mono, ...L.s.span }}>
        {taxText('Net sales are ex-VAT.', snap?.currency || m?.currency)} This venue only.
      </div>
    </div>
  );
}

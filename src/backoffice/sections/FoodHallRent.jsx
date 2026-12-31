// Reports > Food hall rent (20 Dec 2026): the BASIC food hall rent report.
//
// Peter, 20 Dec 2026: the full vendor statement is parked until a food hall signs; "have
// something to show them where you can report on a basic percentage". Each kitchen's net sales
// for the dates picked x its rent % (ServOS sets it on the admin portal Food hall card) = rent.
// A report only: no money moves. The maths is src/lib/foodHall/hallRent.js; the sales are the
// server day sums (report_day_sums), each kitchen on its own clock. If they cannot be read the
// screen says so: it never shows zeros for "could not ask".
// 31 Dec 2026 (5.12.355): the rent is the office site's takings everywhere, so this report reads the
// database's own rent days (food_hall_rent_days: day by day, with the dated %), the very figure the
// Owner app, Daily trading and the accounts use. Before that SQL runs: the day sums, as before.

import { useEffect, useMemo, useState } from 'react';
import { supabase, isMock } from '../../lib/supabase';
import { fetchSiteClocks } from '../../lib/reportSites';
import { fetchReportDaySums } from '../../lib/reportDaySums';
import { buildRentReport, buildRentReportFromDays, rentReportCsv, rentRanges } from '../../lib/foodHall/hallRent';
import { RENT_DAYS_RPC, rentSqlMissing } from '../../../supabase/functions/_shared/hallRentTakings.js';
import { signedMoney, getActiveCurrencyCode } from '../../lib/currency';
import { taxWords } from '../../../supabase/functions/_shared/taxWords.js';
const moneyMinor = (p, c) => signedMoney((Number(p) || 0) / 100, c);
import { venueToday, activeTimezone } from '../../lib/venueDates';
import { isYmd } from '../../../supabase/functions/_shared/businessDay.js';

const MOCK_REPORT_ROWS = [
  { locationId: 'k1', currency: 'GBP', stats: { net: 4820.4, tax: 803.4, count: 312 }, refundsMade: {} },
  { locationId: 'k2', currency: 'GBP', stats: { net: 3150, tax: 525, count: 228 }, refundsMade: {} },
];

const box = { borderRadius: 12, background: 'var(--bg1)', border: '1px solid var(--bdr)', overflow: 'hidden' };
const cols = 'minmax(160px,2fr) 90px 130px 90px 120px 130px';
const inputStyle = { padding: '10px 12px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 16, fontFamily: 'inherit' };
const btn = (on) => ({
  padding: '10px 16px', borderRadius: 8, fontWeight: 700, fontSize: 16, fontFamily: 'inherit', cursor: 'pointer',
  background: on ? 'var(--acc)' : 'var(--bg3)', color: on ? '#0b0c10' : 'var(--t1)', border: on ? 'none' : '1px solid var(--bdr2)',
});

export default function FoodHallRent({ hall }) {
  const today = useMemo(() => venueToday(activeTimezone()), []);
  const ranges = useMemo(() => rentRanges(today), [today]);
  const [rangeId, setRangeId] = useState('last_month');
  const [from, setFrom] = useState(() => ranges.find((r) => r.id === 'last_month')?.from || today);
  const [to, setTo] = useState(() => ranges.find((r) => r.id === 'last_month')?.to || today);
  // forKey: the kitchens and dates the rows are FOR. The table and the CSV show rows only while
  // they match what is picked, so a download never carries the last range's numbers.
  const [state, setState] = useState({ loading: false, rows: null, days: null, error: '', forKey: '', currencyOf: {} });

  const kitchens = Array.isArray(hall?.kitchens) ? hall.kitchens : [];
  const rentReady = kitchens.length > 0 && kitchens.every((k) => Object.prototype.hasOwnProperty.call(k, 'rent_percent'));
  const kitchenKey = kitchens.map((k) => `${k.location_id}:${k.readable === false ? 0 : 1}`).join(',');
  const wantKey = `${kitchenKey}|${from}|${to}`;

  const pick = (r) => { setRangeId(r.id); setFrom(r.from); setTo(r.to); };

  useEffect(() => {
    let live = true;
    const blank = { rows: null, days: null, forKey: '', currencyOf: {} };
    if (!kitchens.length || !isYmd(from) || !isYmd(to) || to < from) { setState({ ...blank, loading: false, error: to < from ? 'The end date is before the start date.' : '' }); return undefined; }
    if (isMock) { setState({ loading: false, rows: MOCK_REPORT_ROWS, days: null, error: '', forKey: wantKey, currencyOf: {} }); return undefined; }
    setState({ ...blank, loading: true, error: '' });
    (async () => {
      const ids = kitchens.map((k) => String(k.location_id));
      const clocks = await fetchSiteClocks(ids);
      const currencyOf = Object.fromEntries(ids.map((id) => [id, clocks[id]?.currency || null]));
      // The database's rent days first (20270215a). Missing: the day sums below, as before.
      if (hall?.org_id) {
        const { data, error } = await supabase.rpc(RENT_DAYS_RPC, { p_org: hall.org_id, p_from: from, p_to: to });
        if (!live) return;
        if (!error && Array.isArray(data)) { setState({ loading: false, rows: null, days: data, error: '', forKey: wantKey, currencyOf }); return; }
        if (error && !rentSqlMissing(error)) { setState({ ...blank, loading: false, error: `The rent could not be read. ${error.message || ''}`.trim() }); return; }
      }
      // Only the kitchens this login may read (the database says which): the others show as such.
      const sites = kitchens.filter((k) => k.readable !== false)
        .map((k) => ({ id: String(k.location_id), name: k.name, timezone: clocks[k.location_id]?.timezone, businessDayStart: clocks[k.location_id]?.businessDayStart }));
      const res = sites.length ? await fetchReportDaySums({ client: supabase, sites, fromDay: from, toDay: to, withRent: false }) : { available: true, rows: [] };
      if (!live) return;
      if (!res.available) {
        setState({ ...blank, loading: false, error: res.reason === 'not_installed' ? 'The sales could not be read: this needs a ServOS database update.' : `The sales could not be read. ${res.message || ''}`.trim() });
        return;
      }
      setState({ loading: false, rows: res.rows, days: null, error: '', forKey: wantKey, currencyOf });
    })().catch((e) => { if (live) setState({ ...blank, loading: false, error: `The sales could not be read. ${e?.message || ''}`.trim() }); });
    return () => { live = false; };
    // kitchenKey stands for the kitchen list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kitchenKey, from, to]);

  const report = useMemo(() => {
    if (state.forKey !== wantKey || state.loading) return null;
    if (state.days) return buildRentReportFromDays({ kitchens, days: state.days, currencyOf: state.currencyOf });
    return state.rows ? buildRentReport({ kitchens, rows: state.rows, currencyOf: state.currencyOf }) : null;
  }, [state, wantKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const download = () => {
    if (!report) return;
    const blob = new Blob([rentReportCsv(report, { from, to })], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `food-hall-rent_${from}_to_${to}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  if (!kitchens.length) {
    return <div style={{ padding: 24 }}><h2 style={{ marginTop: 0 }}>Food hall rent</h2><div style={{ color: 'var(--t3)', fontSize: 17 }}>This food hall has no kitchens yet. ServOS adds them on the admin portal.</div></div>;
  }

  return (
    <div style={{ padding: 24, maxWidth: 1100 }}>
      <h2 style={{ marginTop: 0, marginBottom: 4 }}>Food hall rent</h2>
      <div style={{ color: 'var(--t3)', fontSize: 16, marginBottom: 16 }}>
        Each kitchen's net sales times its rent %, worked out day by day. Net sales are after {taxWords(getActiveCurrencyCode()).sales}, discounts and refunds; tips and service charge are left out. The rent total is the food hall office site's takings. Report only: no money is moved.
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 16 }}>
        {ranges.map((r) => (
          <button key={r.id} type="button" style={btn(rangeId === r.id)} onClick={() => pick(r)}>{r.label}</button>
        ))}
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 15, color: 'var(--t3)', fontWeight: 700 }}>
          From<input type="date" value={from} max={today} style={inputStyle} onChange={(e) => { setRangeId('custom'); if (e.target.value) setFrom(e.target.value); }} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 15, color: 'var(--t3)', fontWeight: 700 }}>
          To<input type="date" value={to} max={today} style={inputStyle} onChange={(e) => { setRangeId('custom'); if (e.target.value) setTo(e.target.value); }} />
        </label>
        <button type="button" style={{ ...btn(false), marginLeft: 'auto', opacity: report ? 1 : 0.5 }} disabled={!report} onClick={download}>Download CSV</button>
      </div>

      {!rentReady && (
        <div style={{ padding: '12px 14px', borderRadius: 10, marginBottom: 14, background: 'var(--bg2)', border: '1px solid var(--bdr2)', fontSize: 16 }}>
          Rent needs a ServOS database update first. Sales still show below.
        </div>
      )}
      {rentReady && report?.unset > 0 && (
        <div style={{ padding: '12px 14px', borderRadius: 10, marginBottom: 14, background: 'var(--bg2)', border: '1px solid var(--bdr2)', fontSize: 16 }}>
          {report.unset === 1 ? '1 kitchen has' : `${report.unset} kitchens have`} no rent set, so no rent shows for {report.unset === 1 ? 'it' : 'them'}. ServOS sets rent on the admin portal.
        </div>
      )}
      {report?.blocked > 0 && (
        <div style={{ padding: '12px 14px', borderRadius: 10, marginBottom: 14, background: 'var(--bg2)', border: '1px solid var(--bdr2)', fontSize: 16 }}>
          Your login cannot open {report.blocked === 1 ? '1 kitchen' : `${report.blocked} kitchens`}, so {report.blocked === 1 ? 'its' : 'their'} sales are not shown or added in{report.fromDays ? ' (the rent is, as it is the office site\'s takings)' : ''}. Ask the owner to give this login those sites.
        </div>
      )}
      {state.error && (
        <div role="alert" style={{ padding: '12px 14px', borderRadius: 10, marginBottom: 14, background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b', fontSize: 16 }}>{state.error}</div>
      )}

      <div style={{ ...box, overflowX: 'auto' }}>
        <div style={{ display: 'grid', gridTemplateColumns: cols, padding: '12px 16px', fontSize: 15, fontWeight: 600, color: 'var(--t3)', background: 'var(--bg2)', borderBottom: '1px solid var(--bdr)', minWidth: 720 }}>
          <span>Kitchen</span><span style={{ textAlign: 'right' }}>Checks</span><span style={{ textAlign: 'right' }}>Net sales</span>
          <span style={{ textAlign: 'right' }}>Rent %</span><span style={{ textAlign: 'right' }}>Rent</span><span style={{ textAlign: 'right' }}>Kitchen keeps</span>
        </div>
        {state.loading && <div style={{ padding: '28px 16px', textAlign: 'center', color: 'var(--t4)', fontSize: 16 }}>Loading the sales…</div>}
        {!state.loading && report && report.lines.map((l) => (
          <div key={l.id} style={{ display: 'grid', gridTemplateColumns: cols, padding: '12px 16px', fontSize: 16, borderBottom: '1px solid var(--bdr)', alignItems: 'center', fontVariantNumeric: 'tabular-nums', minWidth: 720 }}>
            <span style={{ fontWeight: 700 }}>{l.name}</span>
            <span style={{ textAlign: 'right' }}>{l.blocked ? '' : l.checks}</span>
            <span style={{ textAlign: 'right', color: l.blocked || !l.days ? 'var(--t4)' : 'var(--t1)' }}>{l.blocked ? 'No access' : (l.days && l.currency ? moneyMinor(l.netPence, l.currency) : 'No sales')}</span>
            <span style={{ textAlign: 'right', color: l.percent === null ? 'var(--t4)' : 'var(--t1)' }} title={l.percentChanged ? 'The rent % changed in these dates: each day used its own %.' : undefined}>{l.percent === null ? 'Not set' : `${l.percent}%${l.percentChanged ? ' (changed)' : ''}`}</span>
            <span style={{ textAlign: 'right', fontWeight: 700 }}>{(!l.blocked || report.fromDays) && l.days && l.currency ? moneyMinor(l.rentPence, l.currency) : ''}</span>
            <span style={{ textAlign: 'right' }}>{!l.blocked && l.days && l.currency ? moneyMinor(l.keepsPence, l.currency) : ''}</span>
          </div>
        ))}
        {!state.loading && report && report.totals.map((t) => (
          <div key={t.currency} style={{ display: 'grid', gridTemplateColumns: cols, padding: '12px 16px', fontSize: 16, fontWeight: 800, background: 'var(--bg2)', fontVariantNumeric: 'tabular-nums', minWidth: 720 }}>
            <span>Total{report.totals.length > 1 ? ` (${t.currency})` : ''}</span>
            <span style={{ textAlign: 'right' }}>{t.checks}</span>
            <span style={{ textAlign: 'right' }}>{moneyMinor(t.netPence, t.currency)}</span>
            <span />
            <span style={{ textAlign: 'right' }}>{moneyMinor(t.rentPence, t.currency)}</span>
            <span style={{ textAlign: 'right' }}>{moneyMinor(t.keepsPence, t.currency)}</span>
          </div>
        ))}
        {!state.loading && report && !report.totals.length && (
          <div style={{ padding: '28px 16px', textAlign: 'center', color: 'var(--t4)', fontSize: 16 }}>No sales in these dates.</div>
        )}
      </div>
    </div>
  );
}

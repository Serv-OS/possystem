// src/backoffice/sections/reports/DailyTrading.jsx
//
// Daily Trading — the holistic P&L. Per day: forecast (operator-set, else the AI forecast since 5.12.322,
// with a "same weekday last year" suggestion), actual sales, theoretical vs actual
// labour + labour %, COGS (a configurable %), fixed overhead → gross profit and
// operating profit, forecast vs actual, with period totals. All computed
// server-side by the trading-report edge fn. Self-fetching.
//
// 28 Sep 2026: refunds come off on the day they were made and show as their own line, and a
// day is the venue's business day (business_day_start), like Sales summary and Xero.

// 22 Oct 2026 (v5.11.99, Reports align): "Gross" meant three things across the reports (here: the
// goods paid for, VAT in, BEFORE refunds; the Owner app: after refunds; the Business summary's
// item sales: menu prices before discounts). Here it is now "Takings before refunds", so the Owner
// app's Gross is the only Gross. Demo history is left out by trading-report (demo_left_out) and the
// screen says so in the same words as every other report.
import { useEffect, useState } from 'react';
import { DEMO_NOTE } from '../../../../supabase/functions/_shared/demoHistory.js';
import { supabase, getActiveLocationSync } from '../../../lib/supabase';
import { loadSettings as loadWfSettings } from '../../../staff/wfData';
import { money as venueMoneyText } from '../../../lib/currency';
// 5.12.57 (US basics, batch 6): the venue's own tax words (VAT and HMRC at a UK venue, as before).
import { activeTaxWords } from '../../../lib/taxWords';
import { fmtSymbol } from './_fmtSymbol';
import { localeDateString } from '../../../lib/venueDates';
import { activeText, activeUsWords, activeWord } from '../../../lib/venueWords.js';

const dow = (d) => localeDateString(new Date(d + 'T00:00:00'), { weekday: 'short' }); // 5.12.57: the venue's words

const S = {
  wrap:  { padding: 0 },
  bar:   { display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 16, padding: 14, border: '1px solid var(--bdr)', borderRadius: 12, background: 'var(--bg1)' },
  fld:   { display: 'flex', flexDirection: 'column', gap: 4 },
  lab:   { fontSize:15, fontWeight: 700, color: 'var(--t3)' },
  inp:   { width: 110, border: '1px solid var(--bdr2)', borderRadius: 8, padding: '7px 10px', fontSize:16, fontFamily: 'inherit', color: 'var(--t1)', background: 'var(--bg2)', outline: 'none' },
  btn:   { padding: '8px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize:17, fontWeight: 700, fontFamily: 'inherit', background: 'var(--acc)', color: '#0b0c10' },
  kpis:  { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px,1fr))', gap: 10, marginBottom: 16 },
  kpi:   { border: '1px solid var(--bdr)', borderRadius: 12, background: 'var(--bg1)', padding: '12px 14px' },
  kLab:  { fontSize:15, color: 'var(--t3)', fontWeight: 700 },
  kVal:  { fontSize: 22, fontWeight: 800, color: 'var(--t1)', marginTop: 4 },
  scroll:{ overflowX: 'auto', border: '1px solid var(--bdr)', borderRadius: 12 },
  table: { width: '100%', borderCollapse: 'collapse', fontSize:16, minWidth: 1040 },
  th:    { textAlign: 'right', padding: '9px 10px', color: 'var(--t3)', fontWeight: 700, fontSize:15, borderBottom: '1px solid var(--bdr)', whiteSpace: 'nowrap', background: 'var(--bg2)', position: 'sticky', top: 0 },
  thL:   { textAlign: 'left' },
  td:    { textAlign: 'right', padding: '8px 10px', color: 'var(--t1)', borderBottom: '1px solid var(--bdr)', whiteSpace: 'nowrap' },
  tdL:   { textAlign: 'left' },
  fInp:  { width: 84, border: '1px solid var(--bdr2)', borderRadius: 6, padding: '4px 6px', fontSize:16, fontFamily: 'inherit', color: 'var(--t1)', background: 'var(--bg2)', textAlign: 'right', outline: 'none' },
  ly:    { fontSize:15, color: 'var(--acc)', cursor: 'pointer', marginLeft: 6, fontWeight: 700 },
  pos:   { color: 'var(--grn)' }, neg: { color: 'var(--red)' },
  empty: { textAlign: 'center', padding: '50px 20px', color: 'var(--t3)', fontSize:17 },
  note:  { fontSize:15, color: 'var(--t4)', marginTop: 10, lineHeight: 1.5 },
  ladder:{ border: '1px solid var(--bdr)', borderRadius: 12, background: 'var(--bg1)', padding: '14px 18px', marginBottom: 16, maxWidth: 480 },
  lTitle:{ fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 6 },
  lRow:  { display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, padding: '5px 0', fontSize:16, color: 'var(--t1)' },
  lLess: { color: 'var(--t3)', paddingLeft: 16 },
  lSub:  { borderTop: '1px solid var(--bdr)', fontWeight: 800, marginTop: 2, paddingTop: 7 },
  lFinal:{ borderTop: '2px solid var(--bdr2)', fontWeight: 900, fontSize: 15.5, marginTop: 2, paddingTop: 8 },
  lHint: { fontSize:15, color: 'var(--t4)', fontWeight: 600, fontStyle: 'italic' },
  mono:  { fontVariantNumeric: 'tabular-nums' },
};

// fromDay/toDay are the venue business days the period covers (getPeriodRange). Until
// v5.10.2 this formatted the range's instants on the BROWSER's calendar: after 16:00 in
// California (midnight in London) it asked for a day behind London's, and a 06:30 day
// start made "Yesterday" ask for yesterday AND today.
// 5.12.322: the forecast typed for a day, null when none (an older trading-report answer has only forecast)
// 5.12.322: what a person typed as a forecast, or null when it is blank or not a number ("1,200" and "£500" are read)
const typedAmount = (v) => { const t = String(v ?? '').replace(/[,\s£$€]/g, ''); if (t === '') return null; const n = Number(t); return Number.isFinite(n) && n >= 0 ? n : null; };
const savedOf = (r) => (r.forecast_source === undefined ? (r.forecast || null) : r.forecast_saved ?? null);

export default function DailyTrading({ fromDay, toDay, fmt }) {
  // 5.12.57: no fmt falls back to the venue's own money, never a typed pound.
  const money = fmt || ((n) => venueMoneyText(n));
  const tw = activeTaxWords();
  const [locId, setLocId] = useState(null);
  const [data, setData] = useState(null);   // { rows, totals, settings }
  const [loading, setLoading] = useState(true);
  const [labourTarget, setLabourTarget] = useState(null);   // Workforce settings labour target (0..1)
  const [err, setErr] = useState('');
  const [cogs, setCogs] = useState('');
  const [ovh, setOvh] = useState('');
  const [basis, setBasis] = useState('estimate'); // 'estimate' (%) | 'recipe' (actual from stock)

  const from = fromDay || null;
  const to = toDay || null;

  const call = async (action, extra = {}) => {
    const { data: d, error } = await supabase.functions.invoke('trading-report', { body: { action, ops_location_id: locId, ...extra } });
    if (error) { let b = null; try { b = await error.context?.json?.(); } catch {} throw new Error(b?.error || error.message); }
    if (d?.error) throw new Error(d.error);
    return d;
  };

  const load = async () => {
    setLoading(true); setErr('');
    try {
      const id = locId || await getActiveLocationSync();
      setLocId(id);
      if (id) loadWfSettings(id).then(st => setLabourTarget(st?.labourTargetPct ?? null)).catch(() => {});
      if (!supabase || !id || !from || !to) { setLoading(false); return; }
      const { data: d, error } = await supabase.functions.invoke('trading-report', { body: { action: 'get', ops_location_id: id, from, to } });
      if (error) { let b = null; try { b = await error.context?.json?.(); } catch {} throw new Error(b?.error || error.message); }
      if (d?.error) throw new Error(d.error);
      setData(d); setCogs(String(d.settings?.cogs_pct ?? '')); setOvh(String(d.settings?.daily_overhead ?? '')); setBasis(d.settings?.cogs_basis || 'estimate');
    } catch (e) { setErr(e.message || 'Could not load'); }
    finally { setLoading(false); }
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { load(); }, [from, to]);

  const saveSettings = async () => {
    try { await call('save_settings', { cogs_pct: Number(cogs) || 0, daily_overhead: Number(ovh) || 0, cogs_basis: basis }); await load(); }
    catch (e) { setErr(e.message); }
  };
  const setForecast = async (date, amount) => {
    try { await call('set_forecast', { date, amount: Number(amount) || 0 }); await load(); }
    catch (e) { setErr(e.message); }
  };

  if (loading) return <div style={S.empty}>Loading trading figures…</div>;
  if (!locId) return <div style={S.empty}>Pick a location to see its trading report.</div>;
  if (err) return <div style={{ ...S.empty, color: 'var(--red)' }}>{err}</div>;
  if (!data) return <div style={S.empty}>No data.</div>;

  const { rows, totals } = data;
  // The venue's business day start (06:30 at Coffee Boy): the report's days run from it.
  const dayStart = data.day_start || null;
  // Labour against the Workforce target: predicted = rota cost on the forecast, actual = timesheets on net sales.
  const tgt = labourTarget != null ? Math.round(labourTarget * 1000) / 10 : null;
  const labourPred = rows.reduce((a, r) => a + (Number(r.labour_theo) || 0), 0);
  const pct1 = (num, den) => (den > 0 ? Math.round((num / den) * 1000) / 10 : null);
  const predPct = pct1(labourPred, totals.forecast);
  const over = (p) => p != null && p > (tgt != null ? tgt : 35);
  // Sales against forecast, as a signed % of the forecast (null when no forecast was set).
  const vsFc = (actualSales, fc) => (fc > 0 ? Math.round(((actualSales - fc) / fc) * 1000) / 10 : null);
  const vsFcText = (v) => (v == null ? '—' : `${v > 0 ? '+' : ''}${v}%`);
  const sign = (n) => (n > 0 ? S.pos : n < 0 ? S.neg : null);

  return (
    <div style={S.wrap}>
      {data.demo_left_out === true && <div style={{ fontSize:15, color: 'var(--t4)', marginBottom: 8 }}>{DEMO_NOTE}</div>}
      {/* 5.12.355: a food hall office site's takings are the rent from its kitchens (trading-report adds it to Net sales). */}
      {data.hall_office === true && <div style={{ fontSize:15, color: 'var(--t3)', marginBottom: 8 }}>This is the food hall office site: its takings are the rent from the kitchens ({money(totals.rent_income || 0)} in these dates), added to Net sales below.</div>}
      {data.rent_error && <div style={{ fontSize:15, color: 'var(--red)', marginBottom: 8 }}>The food hall rent could not be read, so it is not in these figures. {data.rent_error}</div>}
      {/* cost settings */}
      <div style={S.bar}>
        <div style={S.fld}><span style={S.lab}>COGS %</span>
          <input style={S.inp} value={cogs} onChange={e => setCogs(e.target.value)} inputMode="decimal" placeholder="e.g. 28" /></div>
        <div style={S.fld}><span style={S.lab}>Daily overhead ({fmtSymbol(money)})</span>
          <input style={S.inp} value={ovh} onChange={e => setOvh(e.target.value)} inputMode="decimal" placeholder="rent+utilities/day" /></div>
        <div style={S.fld}><span style={S.lab}>COGS basis</span>
          <select style={{ ...S.inp, width: 200 }} value={basis} onChange={e => setBasis(e.target.value)}>
            <option value="estimate">Estimate ({cogs || '0'}% of sales)</option>
            <option value="recipe">Recipe cost (from stock)</option>
          </select></div>
        <button style={S.btn} onClick={saveSettings}>Save costs</button>
        <div style={{ ...S.note, marginTop: 0, flexBasis: '100%' }}>Sales &amp; {activeWord('labour')} are live from the system. <b>Estimate</b> applies your flat COGS % to sales. <b>Recipe cost</b> uses the actual cost of every ingredient depleted by sales from the stock ledger — switch to it once your recipes are linked for a true gross profit.</div>
      </div>

      {/* P&L ladder — full breakdown incl. VAT (this period, actual) */}
      <div style={S.ladder}>
        <div style={S.lTitle}>Period P&amp;L · actual</div>
        <div style={S.lRow}><span>Takings before refunds <span style={{ color: 'var(--t4)' }}>({tw.incTax})</span></span><span style={S.mono}>{money(totals.gross_sales)}</span></div>
        <div style={S.lRow}><span style={S.lLess}>less Refunds <span style={S.lHint}>({tw.incTax}) money given back{totals.refund_count ? `, ${totals.refund_count} refund${totals.refund_count === 1 ? '' : 's'}` : ''}</span></span><span style={{ ...S.mono, color: 'var(--red)' }}>−{money(totals.refunds || 0)}</span></div>
        <div style={S.lRow}><span style={S.lLess}>less {tw.tax} <span style={S.lHint}>{tw.uk ? '— collected for HMRC, not income' : 'collected for the tax authority, not income'}{totals.refund_vat ? ', after refunds' : ''}</span></span><span style={{ ...S.mono, color: 'var(--red)' }}>−{money(totals.vat)}</span></div>
        {/* 8 Oct 2026: a sale with no VAT recorded is counted 0 and named here, never hidden. */}
        {totals.no_vat > 0 && (
          <div style={{ ...S.lRow, color: 'var(--red)', fontWeight: 700 }}><span>{totals.no_vat === 1 ? '1 sale has' : `${totals.no_vat} sales have`} no {tw.tax} recorded: {(totals.no_vat_refs || []).join(', ')}</span><span/></div>
        )}
        <div style={{ ...S.lRow, ...S.lSub }}><span>{tw.us ? 'Net sales (before tax)' : 'Net sales (ex-VAT)'}</span><span style={S.mono}>{money(totals.actual_sales)}</span></div>
        {data.hall_office === true && (
          <div style={S.lRow}><span style={{ color: 'var(--t3)' }}>of which Rent from kitchens <span style={S.lHint}>each kitchen's net sales times its rent %</span></span><span style={{ ...S.mono, color: 'var(--t3)' }}>{money(totals.rent_income || 0)}</span></div>
        )}
        {/* 29 Oct 2026 (Drop C): gift cards sold at the till are money in, not sales: outside the lines above and the VAT, shown beside them. */}
        {totals.gift_sold > 0 && (
          <div style={S.lRow}><span style={{ color: 'var(--t3)' }}>Gift cards sold <span style={S.lHint}>{tw.us ? 'money in, not sales: outside Net sales and tax (tax is charged when a card is spent)' : `— money in, not sales: outside Net sales and ${tw.tax} (${tw.Tax} is charged when a card is spent)`}</span></span><span style={{ ...S.mono, color: 'var(--t3)' }}>{money(totals.gift_sold)}</span></div>
        )}
        <div style={S.lRow}><span style={S.lLess}>less COGS <span style={S.lHint}>— {basis === 'recipe' ? 'recipe cost' : 'estimate'}{totals.actual_sales > 0 ? ` ${Math.round(totals.cogs_actual / totals.actual_sales * 100)}%` : ''}</span></span><span style={{ ...S.mono, color: 'var(--red)' }}>−{money(totals.cogs_actual)}</span></div>
        {basis === 'estimate' && totals.cogs_recipe > 0 && (
          <div style={S.lRow}><span style={{ ...S.lLess, ...S.lHint }}>recipe cost so far (from stock)</span><span style={{ ...S.mono, color: 'var(--t3)' }}>{money(totals.cogs_recipe)}</span></div>
        )}
        {basis === 'recipe' && (
          <div style={S.lRow}><span style={{ ...S.lLess, ...S.lHint }}>vs estimate ({cogs || '0'}%)</span><span style={{ ...S.mono, color: 'var(--t3)' }}>{money(totals.cogs_estimate)}</span></div>
        )}
        <div style={{ ...S.lRow, ...S.lSub }}><span>Gross profit</span><span style={S.mono}>{money(totals.gp_actual)}</span></div>
        {totals.waste > 0 && <div style={S.lRow}><span style={S.lLess}>less Waste <span style={S.lHint}>— stock wasted, at cost</span></span><span style={{ ...S.mono, color: 'var(--red)' }}>−{money(totals.waste)}</span></div>}
        <div style={S.lRow}><span style={S.lLess}>less {activeWord('Labour')}</span><span style={{ ...S.mono, color: 'var(--red)' }}>−{money(totals.labour_actual)}</span></div>
        <div style={S.lRow}><span style={S.lLess}>less Overhead</span><span style={{ ...S.mono, color: 'var(--red)' }}>−{money(totals.overhead)}</span></div>
        <div style={{ ...S.lRow, ...S.lFinal, ...sign(totals.op_actual) }}><span>Operating profit</span><span style={S.mono}>{money(totals.op_actual)}</span></div>
      </div>

      {/* quick KPIs */}
      <div style={S.kpis}>
        <div style={S.kpi}><div style={S.kLab}>{rows.some(r => r.forecast_source === 'ai') ? 'Forecast (net, AI where none typed)' : 'Forecast (net)'}</div><div style={S.kVal}>{money(totals.forecast)}</div></div>
        <div style={S.kpi}><div style={S.kLab}>Net sales</div><div style={S.kVal}>{money(totals.actual_sales)}</div>
          <div style={{ fontSize:15, fontWeight: 700, ...sign(totals.actual_sales - totals.forecast) }}>{totals.actual_sales - totals.forecast >= 0 ? '+' : ''}{money(totals.actual_sales - totals.forecast)} vs forecast{vsFc(totals.actual_sales, totals.forecast) != null ? ` (${vsFcText(vsFc(totals.actual_sales, totals.forecast))})` : ''}</div></div>
        <div style={S.kpi}><div style={S.kLab}>{tw.uk ? 'VAT (to HMRC)' : tw.Sales}</div><div style={S.kVal}>{money(totals.vat)}</div>
          <div style={{ fontSize:15, color: 'var(--t3)', fontWeight: 700 }}>takings before refunds {money(totals.gross_sales)}</div></div>
        <div style={S.kpi}><div style={S.kLab}>{activeWord('Labour')} target</div><div style={S.kVal}>{tgt != null ? `${tgt}%` : '—'}</div>
          <div style={{ fontSize:15, color: 'var(--t3)', fontWeight: 700 }}>{tgt != null && totals.forecast > 0 ? `budget ${money(totals.forecast * tgt / 100)} on forecast` : 'set in Workforce settings'}</div></div>
        <div style={S.kpi}><div style={S.kLab}>{activeWord('Labour')} (predicted)</div><div style={S.kVal}>{money(labourPred)}</div>
          <div style={{ fontSize:15, fontWeight: 700, ...(over(predPct) ? S.neg : predPct != null ? S.pos : { color: 'var(--t3)' }) }}>{predPct != null ? `${predPct}% of forecast` : 'needs a forecast'}</div></div>
        <div style={S.kpi}><div style={S.kLab}>{activeWord('Labour')} (actual)</div><div style={S.kVal}>{money(totals.labour_actual)}</div>
          <div style={{ fontSize:15, fontWeight: 700, ...(over(totals.labour_pct_actual) ? S.neg : totals.labour_pct_actual != null ? S.pos : { color: 'var(--t3)' }) }}>{totals.labour_pct_actual != null ? `${totals.labour_pct_actual}% of net${tgt != null ? ` (target ${tgt}%)` : ''}` : '—'}</div></div>
        <div style={S.kpi}><div style={S.kLab}>Operating profit</div><div style={{ ...S.kVal, ...sign(totals.op_actual) }}>{money(totals.op_actual)}</div>
          <div style={{ fontSize:15, color: 'var(--t3)', fontWeight: 700 }}>forecast {money(totals.op_theo)}</div></div>
      </div>

      {/* daily P&L */}
      <div style={S.scroll}>
        <table style={S.table}>
          <thead><tr>
            <th style={{ ...S.th, ...S.thL }}>Day</th>
            <th style={S.th}>Forecast</th><th style={S.th}>Takings before refunds ({tw.incTax})</th><th style={S.th}>Refunds</th><th style={S.th}>{tw.Tax}</th><th style={S.th}>Net sales</th><th style={S.th}>vs forecast</th>
            {totals.gift_sold > 0 && <th style={S.th} title={`Money in, not sales: outside Net sales and ${tw.tax}`}>Gift cards sold</th>}
            <th style={S.th}>{activeWord('Labour')} (act / pred)</th><th style={S.th}>{activeWord('Labour')} % pred</th><th style={S.th}>{activeWord('Labour')} % act</th>
            <th style={S.th}>COGS</th><th style={S.th}>Waste</th><th style={S.th}>Op. profit</th>
          </tr></thead>
          <tbody>
            {rows.map(r => (
              <tr key={r.date}>
                <td style={{ ...S.td, ...S.tdL }}>{dow(r.date)} {activeUsWords() ? localeDateString(new Date(r.date + 'T00:00:00'), { day: 'numeric', month: 'short' }) : r.date.slice(5)}</td>
                <td style={S.td}>
                  {/* 5.12.322: a day with no forecast typed shows the AI one, which the figures use until one is typed.
                      A blank box or a figure that is not a number never saves: the box goes back to what was set.
                      A 0 is typed on purpose, and means a closed day. */}
                  <input style={S.fInp} defaultValue={savedOf(r) ?? ''} placeholder={r.forecast_source === 'ai' ? String(r.forecast) : '0'}
                    onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                    onBlur={e => { const n = typedAmount(e.target.value); const was = savedOf(r); if (n == null) { e.target.value = was ?? ''; return; } if (was == null || n !== was) setForecast(r.date, n); }} />
                  {r.forecast_source === 'ai' && <span style={{ ...S.ly, color: 'var(--grn)' }} title="No forecast is typed for this day, so the AI forecast is used. Click to keep it." onClick={() => setForecast(r.date, r.forecast)}>AI {money(r.forecast)}</span>}
                  {r.last_year > 0 && <span style={S.ly} title="Use same weekday last year" onClick={() => setForecast(r.date, r.last_year)}>LY {money(r.last_year)}</span>}
                </td>
                <td style={S.td}>{money(r.gross_sales)}</td>
                <td style={{ ...S.td, color: r.refunds > 0 ? 'var(--red)' : 'var(--t3)' }}
                  title={r.refund_count ? `${r.refund_count} refund${r.refund_count === 1 ? '' : 's'} made this day (${tw.incTax})` : undefined}>
                  {r.refunds > 0 ? `−${money(r.refunds)}` : money(0)}</td>
                <td style={{ ...S.td, color: 'var(--t3)' }}>{money(r.vat)}</td>
                <td style={S.td}>{money(r.actual_sales)}</td>
                <td style={{ ...S.td, ...sign(vsFc(r.actual_sales, r.forecast)) }}>{vsFcText(vsFc(r.actual_sales, r.forecast))}</td>
                {totals.gift_sold > 0 && <td style={{ ...S.td, color: 'var(--t3)' }}>{money(r.gift_sold || 0)}</td>}
                <td style={S.td}>{money(r.labour_actual)}<span style={{ color: 'var(--t4)' }}> / {money(r.labour_theo)}</span></td>
                <td style={{ ...S.td, ...(over(pct1(r.labour_theo, r.forecast)) ? S.neg : null) }}>{pct1(r.labour_theo, r.forecast) != null ? `${pct1(r.labour_theo, r.forecast)}%` : '—'}</td>
                <td style={{ ...S.td, ...(over(r.labour_pct_actual) || (r.labour_pct_actual == null && r.labour_actual > 0) ? S.neg : null) }}
                  title={r.labour_pct_actual == null && r.labour_actual > 0 ? 'There is a wage cost for this day but no sales, so there is nothing to work a % from.' : undefined}>
                  {r.labour_pct_actual != null ? `${r.labour_pct_actual}%` : (r.labour_actual > 0 ? 'no sales' : '—')}</td>
                <td style={S.td}>{money(r.cogs_actual)}</td>
                <td style={{ ...S.td, color: r.waste > 0 ? 'var(--red)' : 'var(--t3)' }}>{money(r.waste || 0)}</td>
                <td style={{ ...S.td, ...sign(r.op_actual) }}>{money(r.op_actual)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr style={{ fontWeight: 800 }}>
            <td style={{ ...S.td, ...S.tdL }}>Total</td>
            <td style={S.td}>{money(totals.forecast)}</td>
            <td style={S.td}>{money(totals.gross_sales)}</td>
            <td style={{ ...S.td, color: totals.refunds > 0 ? 'var(--red)' : 'var(--t3)' }}>{totals.refunds > 0 ? `−${money(totals.refunds)}` : money(0)}</td>
            <td style={{ ...S.td, color: 'var(--t3)' }}>{money(totals.vat)}</td>
            <td style={S.td}>{money(totals.actual_sales)}</td>
            <td style={{ ...S.td, ...sign(vsFc(totals.actual_sales, totals.forecast)) }}>{vsFcText(vsFc(totals.actual_sales, totals.forecast))}</td>
            {totals.gift_sold > 0 && <td style={{ ...S.td, color: 'var(--t3)' }}>{money(totals.gift_sold)}</td>}
            <td style={S.td}>{money(totals.labour_actual)}</td>
            <td style={{ ...S.td, ...(over(predPct) ? S.neg : null) }}>{predPct != null ? `${predPct}%` : '—'}</td>
            <td style={{ ...S.td, ...(over(totals.labour_pct_actual) ? S.neg : null) }}>{totals.labour_pct_actual != null ? `${totals.labour_pct_actual}%` : '—'}</td>
            <td style={S.td}>{money(totals.cogs_actual)}</td>
            <td style={{ ...S.td, color: totals.waste > 0 ? 'var(--red)' : 'var(--t3)' }}>{money(totals.waste || 0)}</td>
            <td style={{ ...S.td, ...sign(totals.op_actual) }}>{money(totals.op_actual)}</td>
          </tr></tfoot>
        </table>
      </div>
      <div style={S.note}>{dayStart ? <>Each day runs from <b>{dayStart}</b> to {dayStart} the next morning (the venue’s business day, the same as Sales summary and Xero), so sales after midnight count on the night they belong to. </> : null}{tw.uk
          ? "VAT is shown separately because it’s collected for HMRC, it’s never profit. Net sales (ex-VAT) are the P&L basis: takings before refunds, less refunds, less VAT. Sales are what customers paid for the goods, after discounts and comps: loyalty rewards and promo codes are discounts, and tips and service charge are not sales. A refund comes off on the day it was made, not the day of the sale. Gift cards sold at the POS are money in, not sales: outside net sales and VAT until the card is spent. A day with no forecast typed uses the AI forecast: tap “AI” to keep it, type your own (net) and press Enter, or tap “LY” for the same weekday last year. Labour shows actual / theoretical (rota): the rota on its shift date, a timesheet on the business day most of the shift falls in. Operating profit = net sales − COGS − waste − labour − overhead. Waste is stock thrown away, valued at cost, from the stock ledger: the same figure as the Wastage log and Stock and GP, refunded food included once. "
          : activeText(`${tw.Tax} is shown separately because it’s collected for the tax authority, it’s never profit. Net sales (${tw.exTax}) are the P&L basis: takings before refunds, less refunds, less ${tw.tax}. Sales are what customers paid for the goods, after discounts and comps: loyalty rewards and promo codes are discounts, and tips and service charge are not sales. A refund comes off on the day it was made, not the day of the sale. Gift cards sold at the POS are money in, not sales: outside net sales and ${tw.tax} until the card is spent. A day with no forecast typed uses the AI forecast: tap “AI” to keep it, type your own (net) and press Enter, or tap “LY” for the same weekday last year. [[Labour]] shows actual / theoretical ([[rota]]): the [[rota]] on its shift date, a timesheet on the business day most of the shift falls in. Operating profit = net sales − COGS − waste − [[labour]] − overhead. Waste is stock thrown away, valued at cost, from the stock ledger: the same figure as the [[Wastage]] log and Stock and GP, refunded food included once. `)}COGS basis is currently <b>{basis === 'recipe' ? 'recipe cost (actual ingredient cost from the stock ledger)' : `estimate (${cogs || '0'}% of sales)`}</b>. change it above.</div>
    </div>
  );
}

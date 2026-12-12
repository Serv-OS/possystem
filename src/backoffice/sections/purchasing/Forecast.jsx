// purchasing/Forecast.jsx: Purchasing > Forecast (multi site stock Drop 3, v5.11.96, contract 3.2 and
// 4.2, mockup INFO forecast). One number for staff and stock: the same forecast as the AI rota
// (suggestForecast over this site's venue day sales, stock_sales_history). A week from the company's
// week start: Suggested, the saved Forecast, Actual for past days, Reason and Edited by. A day opens
// ForecastDayModal; Use these saves the suggestion for every day with none. Saves go through
// stock_save_forecast (the rota reads the same rows, so edits show there too).
// v5.12.288: a year of forecast was one week at a time with no way to jump. Go to date opens the week
// that holds any day, and Forecast by month lists every month with a forecast (two years on) with
// its total: a click opens that month's first forecast week.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { useStockScope } from '../../StockScope';
import { useSiteMoney } from '../stock/useSiteCurrency';
import { stockApi } from '../../../lib/stock/stockApi';
import { getLocationConfig, buildScheduleCtx } from '../../../lib/locationTime';
import { suggestForecast, historyFromRows } from '../../../../supabase/functions/_shared/salesForecast.js';
import { dayWords, moneyWords } from '../../../lib/stock/purchasingRules';
import { forecastReasonWords } from '../../../lib/stock/purchasingWords';
import { weekStartOf, monthStartYmd, forecastMonths, addDaysYmd, isYmd } from '../../../lib/stock/forecastNav';
import { loadForecast } from '../../../staff/wfData';
import { PageHead, TableWrap, Th, Td, Btn, Notice, ErrorLine, EmptyLine, uiSv as ui } from '../stock/stockUi';
import ForecastDayModal from './ForecastDayModal';
import ForecastSourceCard from './ForecastSourceCard';

const addDays = addDaysYmd;

export default function Forecast({ orgCtx = null, siteId }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  // 5.12.57: the forecast in this site's own currency, not the signed in venue's.
  const { symbol } = useSiteMoney(siteId);
  void orgCtx; // the contract's prop; the forecast needs only the site
  const [today, setToday] = useState(null);
  const [weekStartDow, setWeekStartDow] = useState(1);
  const [weekStart, setWeekStart] = useState(null);
  const [week, setWeek] = useState(null);       // stock_forecast_week answer
  const [hist, setHist] = useState(null);       // stock_sales_history answer
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(null);       // a day row
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(0);
  const [ahead, setAhead] = useState(null);     // day → amount, this month and two years on
  const topRef = useRef(null);

  useEffect(() => {
    let on = true;
    Promise.all([getLocationConfig(siteId).catch(() => null), sc.orgId ? stockApi.settings(sc.orgId) : Promise.resolve({ data: null })]).then(([cfg, st]) => {
      if (!on) return;
      const t = buildScheduleCtx(cfg?.timezone || null).ymd;
      const ws = Number.isInteger(Number(st?.data?.settings?.week_start)) ? Number(st.data.settings.week_start) : 1;
      setToday(t); setWeekStartDow(ws);
      setWeekStart(weekStartOf(t, ws));
    });
    return () => { on = false; };
  }, [siteId, sc.orgId]);

  useEffect(() => {
    if (!weekStart || !siteId) return undefined;
    let on = true;
    Promise.all([stockApi.forecastWeek(siteId, weekStart), stockApi.salesHistory(siteId, 84)]).then(([w, h]) => {
      if (!on) return;
      setError(w.error || h.error || null);
      setWeek(w.error ? null : w.data); setHist(h.error ? null : h.data);
    });
    return () => { on = false; };
  }, [siteId, weekStart, again]);

  // The months with a forecast. The same rows the rota reads; one read of at most 25 months.
  useEffect(() => {
    if (!today || !siteId) return undefined;
    let on = true;
    const from = monthStartYmd(today, 0);
    loadForecast(siteId, from, addDays(monthStartYmd(today, 25), -1)).then((m) => { if (on) setAhead(m || {}); }).catch(() => { if (on) setAhead({}); });
    return () => { on = false; };
  }, [siteId, today, again]);
  const months = useMemo(() => forecastMonths(ahead), [ahead]);
  const monthsTotal = useMemo(() => months.reduce((n, m) => n + m.total, 0), [months]);
  const goTo = (ymd) => {
    if (!isYmd(ymd)) return;
    setWeekStart(weekStartOf(ymd, weekStartDow));
    topRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  };

  const days = useMemo(() => (weekStart ? Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)) : []), [weekStart]);
  const suggested = useMemo(() => suggestForecast(historyFromRows(hist?.rows), days), [hist, days]);
  const byDay = useMemo(() => Object.fromEntries((week?.days || []).map((d) => [String(d.day).slice(0, 10), d])), [week]);
  const actualOf = useCallback((ymd) => {
    const a = week?.actuals;
    if (!a) return null;
    if (Array.isArray(a)) { const r = a.find((x) => String(x.business_day || x.day).slice(0, 10) === ymd); return r ? Number(r.net ?? r.amount) : null; }
    return a[ymd] != null ? Number(a[ymd]) : null;
  }, [week]);

  const saveDay = async ({ day, amount, reason, reason_note, hours }) => {
    const r = await stockApi.saveForecast(siteId, [{ day, amount, suggested: suggested[day]?.amount ?? null, reason, reason_note }], hours && hours.length ? hours : null);
    if (r.error) return { error: r.error };
    setOpen(null); setAgain((n) => n + 1);
    showToast?.(`Forecast saved for ${dayWords(day)}.`, 'success');
    return null;
  };
  const useThese = async () => {
    const rows = days.filter((d) => byDay[d]?.amount == null && suggested[d]).map((d) => ({ day: d, amount: suggested[d].amount, suggested: suggested[d].amount, reason: null, reason_note: null }));
    if (!rows.length) { showToast?.('Every day already has a forecast.', 'info'); return; }
    setBusy(true);
    const r = await stockApi.saveForecast(siteId, rows, null);
    setBusy(false);
    if (r.error) { showToast?.(r.error.message, 'error'); return; }
    setAgain((n) => n + 1);
    showToast?.(`Saved the suggestion for ${rows.length} day${rows.length === 1 ? '' : 's'}.`, 'success');
  };

  const editor = sc.canEditCompany('purchasing');
  return (
    <div style={ui.page} ref={topRef}>
      <PageHead title="Forecast" sub="One number for staff and stock: the same forecast as the AI rota.">
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 600, color: 'var(--t2)' }}>
          Go to date
          <input type="date" value={weekStart || ''} disabled={!weekStart} onChange={(e) => goTo(e.target.value)} style={{ ...ui.input, width: 180 }} aria-label="Go to date" />
        </label>
        <Btn small disabled={!weekStart} onClick={() => setWeekStart(addDays(weekStart, -7))}>Last week</Btn>
        <Btn small disabled={!weekStart} onClick={() => setWeekStart(weekStartOf(today, weekStartDow))}>This week</Btn>
        <Btn small disabled={!weekStart} onClick={() => setWeekStart(addDays(weekStart, 7))}>Next week</Btn>
        <Btn kind="primary" disabled={busy || !weekStart} onClick={useThese}>Use these</Btn>
      </PageHead>
      <div style={{ marginBottom: 14 }}><Notice tone="info">Managers edit a day (or hour) with a reason. Edits show on the rota too. It feeds the Order pad, prep list, central kitchen plan, pars by days of cover and the purchase budget.</Notice></div>
      <ErrorLine error={error} />
      {!weekStart ? <EmptyLine>Loading…</EmptyLine> : (
        <TableWrap minWidth={720}>
          <thead><tr><Th>Day</Th><Th right>Suggested</Th><Th right>Forecast</Th><Th right>Actual</Th><Th>Reason</Th><Th>Edited by</Th></tr></thead>
          <tbody>
            {days.map((d) => {
              const row = byDay[d] || {};
              const act = d < today ? actualOf(d) : null;
              return (
                <tr key={d}>
                  <Td strong>{dayWords(d)}</Td>
                  <Td num grey>{suggested[d] ? moneyWords(suggested[d].amount, symbol) : ''}</Td>
                  <Td num><Btn kind="link" small onClick={() => setOpen({ day: d, row })}>{row.amount != null ? moneyWords(row.amount, symbol) : 'Set'}</Btn>{(row.hours || []).length > 0 && <span style={{ fontSize:15, color: 'var(--t4)', marginLeft: 4 }}>by hour</span>}</Td>
                  <Td num>{act != null ? moneyWords(act, symbol) : ''}</Td>
                  <Td>{forecastReasonWords(row.reason)}{row.reason_note ? <span style={{ color: 'var(--t3)' }}>: {row.reason_note}</span> : null}</Td>
                  <Td grey>{row.edited_by_name || ''}</Td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      )}
      {months.length > 0 && (
        <div style={{ marginTop: 24 }}>
          <h2 style={ui.h2}>Forecast by month</h2>
          <div style={{ ...ui.sub, marginBottom: 10 }}>Click a month to open its first week.</div>
          <TableWrap minWidth={520}>
            <thead><tr><Th>Month</Th><Th right>Days with a forecast</Th><Th right>Forecast</Th></tr></thead>
            <tbody>
              {months.map((m) => {
                const here = weekStart && days.some((d) => d.slice(0, 7) === m.ym);
                return (
                  <tr key={m.ym}>
                    <Td strong={here}><Btn kind="link" small onClick={() => goTo(m.firstDay)} style={{ paddingLeft: 0 }}>{m.label}</Btn></Td>
                    <Td num>{m.days}</Td>
                    <Td num strong={here}>{moneyWords(m.total, symbol)}</Td>
                  </tr>
                );
              })}
              <tr><Td strong>Total</Td><Td num strong>{months.reduce((n, m) => n + m.days, 0)}</Td><Td num strong>{moneyWords(monthsTotal, symbol)}</Td></tr>
            </tbody>
          </TableWrap>
        </div>
      )}
      {hist?.borrowed && <div style={{ ...ui.sub, marginTop: 10 }}>Suggestions use {hist.borrowed.from_name}'s sales times {hist.borrowed.scale} until this site has 4 weeks of its own.</div>}
      {editor && hist && Number(hist.own_days) < 28 && <ForecastSourceCard siteId={siteId} borrowed={hist.borrowed} onSaved={() => setAgain((n) => n + 1)} />}
      {open && <ForecastDayModal day={open.day} amount={open.row.amount ?? null} suggested={suggested[open.day]?.amount ?? null} reason={open.row.reason || null} note={open.row.reason_note || ''} hours={open.row.hours || []} onSave={saveDay} onClose={() => setOpen(null)} siteId={siteId} />}
    </div>
  );
}

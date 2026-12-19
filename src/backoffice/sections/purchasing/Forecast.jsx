// purchasing/Forecast.jsx: Purchasing > Forecast (multi site stock Drop 3, v5.11.96, contract 3.2 and
// 4.2, mockup INFO forecast). One number for staff and stock: the same forecast as the AI rota
// (suggestForecast over this site's venue day sales, stock_sales_history). A week from the company's
// week start: Suggested, the saved Forecast, Actual for past days, Reason and Edited by. A day opens
// ForecastDayModal; Use these saves the suggestion for every day with none. Saves go through
// stock_save_forecast (the rota reads the same rows, so edits show there too).
// v5.12.288: a year of forecast was one week at a time with no way to jump. Go to date opens the week
// that holds any day, and Forecast by month lists every month with a forecast (two years on) with
// its total: a click opens that month's first forecast week.
// v5.12.291 (the stock forecast flow, steps 2 and 3): two more views of the same week. Items by day is
// the forecast through the site's own item mix; Stock needed by day is those items through its own
// recipes, with what its made items take. Both come from stock_forecast_plan in one call.
// v5.12.299: the screen is open to a one site company too. Borrowing another site's sales needs a
// second site, so that card stays with multi site companies.
// 20270127a: add ons (extra cheese) are counted. Items by day lists them under their own names with
// '(add on)' after; Stock needed by day takes their stock and shows the part they add in From add ons
// (only when a row has some), straight or through a made item (the Garlic in a garlic sauce). Before that
// SQL runs, the line under the tabs says they are not counted yet.
// 5.12.322 (20270205a, one forecast): Peter saw two AI figures for one site (the rota's was worked out from
// sales with VAT). The AI figure now comes from the database (forecast_days, the same figure the rota, the
// Owner and Manager apps and the stock plan use); a day with no forecast set shows it in the Forecast column
// as 'AI' and it is the forecast everywhere until someone sets one. The page names its site, so a figure is
// never read against the wrong one. Before the SQL runs it works it out here as before.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { useStockScope } from '../../StockScope';
import { useSiteMoney } from '../stock/useSiteCurrency';
import { stockApi } from '../../../lib/stock/stockApi';
import { getLocationConfig, buildScheduleCtx } from '../../../lib/locationTime';
import { suggestForecast, historyFromRows } from '../../../../supabase/functions/_shared/salesForecast.js';
import { aiSuggestions, AI_WORD } from '../../../../supabase/functions/_shared/oneForecast.js';
import { dayWords, moneyWords } from '../../../lib/stock/purchasingRules';
import { forecastReasonWords } from '../../../lib/stock/purchasingWords';
import { weekStartOf, monthStartYmd, forecastMonths, addDaysYmd, isYmd } from '../../../lib/stock/forecastNav';
import { loadForecast } from '../../../staff/wfData';
import { planDays, menuRows, stockRows, basisWords, qtyText, weekWords, findRows, itemNote, addOnWords } from '../../../lib/stock/forecastPlan';
import { PageHead, TableWrap, Th, Td, Btn, Notice, ErrorLine, EmptyLine, TabBar, uiSv as ui } from '../stock/stockUi';
import ForecastDayModal from './ForecastDayModal';
import ForecastSourceCard from './ForecastSourceCard';
import { activeText, activeWord } from '../../../lib/venueWords.js';   // 5.12.314: UK and US words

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
  const [fdays, setFdays] = useState(null);     // forecast_days answer (5.12.322), null before the SQL runs
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(null);       // a day row
  const [busy, setBusy] = useState(false);
  const [again, setAgain] = useState(0);
  const [ahead, setAhead] = useState(null);     // day → amount, this month and two years on
  const topRef = useRef(null);
  const [view, setView] = useState('sales');    // sales | items | stock
  const [plan, setPlan] = useState(null);       // { key, data, error }
  const [show, setShow] = useState('all');      // stock view: all | made | bought
  const [allItems, setAllItems] = useState(false);
  const [find, setFind] = useState('');         // items and stock views: search by name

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
    Promise.all([stockApi.forecastWeek(siteId, weekStart), stockApi.salesHistory(siteId, 84), stockApi.forecastDays(siteId, weekStart, addDays(weekStart, 6))]).then(([w, h, f]) => {
      if (!on) return;
      setError(w.error || h.error || null);
      setWeek(w.error ? null : w.data); setHist(h.error ? null : h.data); setFdays(f.error ? null : f.data);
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

  // The plan for the week on screen: asked for only when one of the two new views is open.
  const planKey = `${siteId}|${weekStart}|${again}`;
  useEffect(() => {
    if (view === 'sales' || !weekStart || !siteId) return undefined;
    let on = true;
    stockApi.forecastPlan(siteId, weekStart, 7).then((r) => { if (on) setPlan({ key: planKey, data: r.error ? null : r.data, error: r.error || null }); });
    return () => { on = false; };
  }, [view, siteId, weekStart, planKey]);
  const planNow = plan && plan.key === planKey ? plan : null;
  const pDays = useMemo(() => planDays(planNow?.data), [planNow]);
  const mRows = useMemo(() => findRows(menuRows(planNow?.data), find), [planNow, find]);
  const sRows = useMemo(() => findRows(stockRows(planNow?.data, show), find), [planNow, show, find]);
  const anyAddOn = sRows.some((r) => r.addOnTotal !== 0);

  const days = useMemo(() => (weekStart ? Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)) : []), [weekStart]);
  // the AI figure: the database's (the one every screen uses), else worked out here as before the SQL ran
  const suggested = useMemo(() => (fdays ? aiSuggestions(fdays) : suggestForecast(historyFromRows(hist?.rows), days)), [fdays, hist, days]);
  const byDay = useMemo(() => Object.fromEntries((week?.days || []).map((d) => [String(d.day).slice(0, 10), d])), [week]);
  // days of this week with no forecast set, where the AI one stands in everywhere
  const aiDays = days.filter((d) => byDay[d]?.amount == null && suggested[d]).length;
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
    showToast?.(`Saved the AI forecast for ${rows.length} day${rows.length === 1 ? '' : 's'}.`, 'success');
  };

  const editor = sc.canEditCompany('purchasing');
  return (
    <div style={ui.page} ref={topRef}>
      <PageHead title={sc.siteName?.(siteId) ? `Forecast: ${sc.siteName(siteId)}` : 'Forecast'} sub={activeText('One number for staff and stock: the same forecast as the AI [[rota]].')}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 15, fontWeight: 600, color: 'var(--t2)' }}>
          Go to date
          <input type="date" value={weekStart || ''} disabled={!weekStart} onChange={(e) => goTo(e.target.value)} style={{ ...ui.input, width: 180 }} aria-label="Go to date" />
        </label>
        <Btn small disabled={!weekStart} onClick={() => setWeekStart(addDays(weekStart, -7))}>Last week</Btn>
        <Btn small disabled={!weekStart} onClick={() => setWeekStart(weekStartOf(today, weekStartDow))}>This week</Btn>
        <Btn small disabled={!weekStart} onClick={() => setWeekStart(addDays(weekStart, 7))}>Next week</Btn>
        <Btn kind="primary" disabled={busy || !weekStart} onClick={useThese}>Use these</Btn>
      </PageHead>
      <div style={{ marginBottom: 14 }}><Notice tone="info">Managers edit a day (or hour) with a reason. Edits show on the {activeWord('rota')} too. It feeds the Order pad, prep list, central kitchen plan, pars by days of cover and the purchase budget.</Notice></div>
      <TabBar tabs={[{ id: 'sales', label: 'Sales' }, { id: 'items', label: 'Items by day' }, { id: 'stock', label: 'Stock needed by day' }]} value={view} onChange={setView} />
      {view !== 'sales' && (
        <div style={{ marginTop: 14 }}>
          <ErrorLine error={planNow?.error} />
          {!planNow ? <EmptyLine>Working it out…</EmptyLine> : planNow.data && (
            <>
              <div style={{ ...ui.sub, marginBottom: 10 }}>{basisWords(planNow.data)}</div>
              {pDays.some((d) => d.source === 'none') && <div style={{ marginBottom: 10 }}><Notice tone="warn">Some days have no sales forecast and no usual sales to go on, so they show nothing. Set them on the Sales view.</Notice></div>}
              <div style={{ marginBottom: 10, maxWidth: 420 }}>
                <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder={view === 'items' ? 'Search items' : 'Search stock items'} aria-label={view === 'items' ? 'Search items' : 'Search stock items'} style={ui.input} />
              </div>
              {view === 'items' && (mRows.length === 0 ? <EmptyLine>{find.trim() ? 'No item has that name.' : 'Nothing to show for this week yet.'}</EmptyLine> : (
                <>
                  <TableWrap minWidth={860}>
                    <thead><tr><Th>Item</Th>{pDays.map((d) => <Th key={d.k} right hint={d.source === 'none' ? 'No forecast' : `${d.source === 'ai' ? `${AI_WORD} forecast ` : ''}${moneyWords(d.amount, symbol)}`}>{dayWords(d.day)}</Th>)}<Th right>Week</Th></tr></thead>
                    <tbody>
                      {(allItems || find.trim() ? mRows : mRows.slice(0, 60)).map((r) => (
                        <tr key={`${r.id}|${r.addOn ? 'add' : 'item'}`}>
                          <Td strong>{r.name}{itemNote(r) && <span style={{ color: 'var(--t3)', fontWeight: 400 }}> {itemNote(r)}</span>}</Td>
                          {r.perDay.map((q, i) => <Td key={i} num>{qtyText(q)}</Td>)}
                          <Td num strong>{qtyText(r.total)}</Td>
                        </tr>
                      ))}
                    </tbody>
                  </TableWrap>
                  {!allItems && !find.trim() && mRows.length > 60 && <div style={{ marginTop: 10 }}><Btn small onClick={() => setAllItems(true)}>Show all {mRows.length} items</Btn></div>}
                  {(planNow.data.no_recipe || []).length > 0 && <div style={{ ...ui.sub, marginTop: 10 }}>Items with no recipe take no stock in the forecast. Link a recipe to count them.</div>}
                </>
              ))}
              {view === 'stock' && (
                <>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
                    {[['all', 'All'], ['made', 'Made in house'], ['bought', 'Bought']].map(([id, label]) => (
                      <Btn key={id} small kind={show === id ? 'soft' : 'ghost'} aria-pressed={show === id} onClick={() => setShow(id)}>{label}</Btn>
                    ))}
                  </div>
                  {sRows.length === 0 ? <EmptyLine>{find.trim() ? 'No stock item has that name.' : 'Nothing to show. Stock is counted for items that have a recipe.'}</EmptyLine> : (
                    <TableWrap minWidth={980}>
                      <thead><tr><Th>Stock item</Th><Th>Counted in</Th>{pDays.map((d) => <Th key={d.k} right>{dayWords(d.day)}</Th>)}<Th right>Week</Th>{anyAddOn && <Th right hint="Part of the week that add ons such as extra cheese take, straight or in made items like a sauce. Less where an option swaps this item for another.">From add ons</Th>}<Th right hint="Part of the week that goes into made items">For made items</Th></tr></thead>
                      <tbody>
                        {sRows.map((r) => (
                          <tr key={r.id}>
                            <Td strong>{r.name}{r.made && <span style={{ color: 'var(--t3)', fontWeight: 400 }}> (made in house)</span>}</Td>
                            <Td grey>{r.unitWord}</Td>
                            {r.perDay.map((q, i) => <Td key={i} num>{qtyText(q)}</Td>)}
                            <Td num strong>{weekWords(r.total, r.unitWord)}</Td>
                            {anyAddOn && <Td num grey>{addOnWords(r.addOnTotal, r.unitWord)}</Td>}
                            <Td num grey>{qtyText(r.viaTotal)}</Td>
                          </tr>
                        ))}
                      </tbody>
                    </TableWrap>
                  )}
                </>
              )}
            </>
          )}
        </div>
      )}
      {view === 'sales' && <ErrorLine error={error} />}
      {view === 'sales' && aiDays > 0 && (
        <div style={{ margin: '14px 0' }}><Notice tone="info">{`No forecast is set for ${aiDays === 1 ? '1 day' : `${aiDays} days`} this week, so the AI forecast is used for them everywhere: the ${activeWord('rota')}, the Owner and Manager apps, the stock plan and the reports. Press Use these to keep it, or click a day to set your own.`}</Notice></div>
      )}
      {view !== 'sales' ? null : !weekStart ? <EmptyLine>Loading…</EmptyLine> : (
        <TableWrap minWidth={720}>
          <thead><tr><Th>Day</Th><Th right hint="Worked out from this site's own net sales, the same weekday over the last 12 weeks, the newest counting most">AI forecast</Th><Th right>Forecast</Th><Th right>Actual</Th><Th>Reason</Th><Th>Edited by</Th></tr></thead>
          <tbody>
            {days.map((d) => {
              const row = byDay[d] || {};
              const act = d < today ? actualOf(d) : null;
              return (
                <tr key={d}>
                  <Td strong>{dayWords(d)}</Td>
                  <Td num grey>{suggested[d] ? moneyWords(suggested[d].amount, symbol) : ''}</Td>
                  <Td num><Btn kind="link" small onClick={() => setOpen({ day: d, row })}>{row.amount != null ? moneyWords(row.amount, symbol) : suggested[d] ? <span style={{ color: 'var(--grn)' }} title="No forecast is set for this day, so the AI forecast is used. Click to set one.">{AI_WORD} {moneyWords(suggested[d].amount, symbol)}</span> : 'Set'}</Btn>{(row.hours || []).length > 0 && <span style={{ fontSize:15, color: 'var(--t4)', marginLeft: 4 }}>by hour</span>}</Td>
                  <Td num>{act != null ? moneyWords(act, symbol) : ''}</Td>
                  <Td>{forecastReasonWords(row.reason)}{row.reason_note ? <span style={{ color: 'var(--t3)' }}>: {row.reason_note}</span> : null}</Td>
                  <Td grey>{row.edited_by_name || ''}</Td>
                </tr>
              );
            })}
          </tbody>
        </TableWrap>
      )}
      {view === 'sales' && months.length > 0 && (
        <div style={{ marginTop: 24 }}>
          <h2 style={ui.h2}>Forecast by month</h2>
          <div style={{ ...ui.sub, marginBottom: 10 }}>The forecasts you have set. A day with none set uses the AI forecast. Click a month to open its first week.</div>
          <TableWrap minWidth={520}>
            <thead><tr><Th>Month</Th><Th right>Days set</Th><Th right>Forecast</Th></tr></thead>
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
      {view === 'sales' && hist?.borrowed && <div style={{ ...ui.sub, marginTop: 10 }}>The AI forecast uses {hist.borrowed.from_name}'s sales times {hist.borrowed.scale} until this site has 4 weeks of its own.</div>}
      {view === 'sales' && sc.multi && editor && hist && Number(hist.own_days) < 28 && <ForecastSourceCard siteId={siteId} borrowed={hist.borrowed} onSaved={() => setAgain((n) => n + 1)} />}
      {open && <ForecastDayModal day={open.day} amount={open.row.amount ?? null} suggested={suggested[open.day]?.amount ?? null} reason={open.row.reason || null} note={open.row.reason_note || ''} hours={open.row.hours || []} onSave={saveDay} onClose={() => setOpen(null)} siteId={siteId} />}
    </div>
  );
}

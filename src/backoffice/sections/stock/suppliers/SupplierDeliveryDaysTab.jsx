/**
 * SupplierDeliveryDaysTab: the Delivery days of a supplier for a company with one site (5.12.318). The many
 * sites grid (SupplierOrderRulesTab) has one row per site and one press per day; with one site the same rules
 * are a short form: press the days, and under them the latest time to order for each. One time for every day
 * is one box, as the older one site form had it; a day can still have its own.
 *
 * It saves the same thing as the grid (stock_save_order_rules, the whole set with the link's version), so the
 * Order pad's dates, the order by reminders, the approval cut off and the order email all follow it.
 */

import { useState } from 'react';
import { useStore } from '../../../../store';
import { useStockScope } from '../../../StockScope';
import { stockApi } from '../../../../lib/stock/stockApi';
import {
  WEEK_COLUMNS, DAY_CODES, dayLabel, dayName, ruleFor, withDay, validRules, sameRules, defaultOrderBy, deriveDays, timeText,
} from '../../../../lib/stock/orderRules';
import { Btn, Notice, uiSv as ui, ErrorLine, EmptyLine } from '../stockUi';
import { activeText } from '../../../../lib/venueWords.js';   // UK and US words
import DayPicker from './DayPicker';
import StandingOrdersPanel from './StandingOrdersPanel';
import DeliveryExceptionsPanel from './DeliveryExceptionsPanel';

export default function SupplierDeliveryDaysTab({ detail, siteId, reload }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const s = detail?.supplier || {};
  const editor = sc.canEditCompany('purchasing');
  const link = (detail?.sites || []).find((d) => d?.location_id === siteId) || null;
  // the page remounts this tab on a new version, so the form always starts from the rules read
  const [saved] = useState(() => (link?.rules || []).reduce((all, r) => withDay(all, r.delivery_dow, r), []));
  const [rules, setRules] = useState(saved);
  const [every, setEvery] = useState(() => deriveDays(saved).cutoff_time || timeText(link?.cutoff_time) || '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [exceptions, setExceptions] = useState(false);
  const dirty = !sameRules(rules, saved);
  const locked = !editor || busy;

  const pickDays = (codes) => {
    const want = new Set(codes);
    setError(null);
    setRules((now) => WEEK_COLUMNS.reduce((all, d) => {
      const has = ruleFor(all, d);
      if (want.has(DAY_CODES[d])) return has ? all : withDay(all, d, defaultOrderBy(d, every));
      return has ? withDay(all, d, null) : all;
    }, now));
  };
  const setDay = (d, patch) => { setError(null); setRules((now) => withDay(now, d, { ...ruleFor(now, d), ...patch })); };
  const applyEvery = () => { setError(null); setRules((now) => WEEK_COLUMNS.reduce((all, d) => (ruleFor(all, d) ? withDay(all, d, defaultOrderBy(d, every)) : all), now)); };

  const save = async () => {
    const checked = validRules(rules);
    if (!checked.ok) { setError(new Error(checked.error)); return; }
    setBusy(true); setError(null);
    const r = await stockApi.saveOrderRules(s.id, siteId, checked.rules, link?.link_row_version ?? null);
    setBusy(false);
    if (r.error) { setError(r.error); if (r.conflict) await reload(); return; }
    showToast?.('Delivery days saved.', 'success');
    await reload();
  };

  if (!link?.can_order) return <div style={ui.card}><EmptyLine>You cannot order from {s.name || 'this supplier'} now, so it has no delivery days.</EmptyLine></div>;
  const days = WEEK_COLUMNS.filter((d) => ruleFor(rules, d));
  return (
    <div>
      <div style={{ marginBottom: 16 }}><Notice tone="info"><b>When they deliver to you.</b> The Order pad's dates, the order by reminders and the order email all follow these days.</Notice></div>
      <div style={ui.card}>
        <span style={ui.label}>Delivery days</span>
        <DayPicker value={deriveDays(rules).delivery_days} onChange={pickDays} disabled={locked} />
        {days.length === 0
          ? <div style={{ ...ui.sub, marginTop: 14 }}>Press the days {s.name || 'this supplier'} delivers. With none, the Order pad uses its default cover and dates an order for tomorrow.</div>
          : (
            <>
              <div style={{ marginTop: 20 }}>
                <span style={ui.label}>Order by, the day before</span>
                <div style={{ ...ui.row, flexWrap: 'wrap' }}>
                  <input type="time" value={every} disabled={locked} onChange={(e) => setEvery(e.target.value)} aria-label="Order by time for every delivery day" style={{ ...ui.input, width: 160 }} />
                  <Btn onClick={applyEvery} disabled={locked || !every}>Use for every delivery day</Btn>
                </div>
              </div>
              <div style={{ marginTop: 20, display: 'grid', gap: 10 }}>
                {days.map((d) => {
                  const r = ruleFor(rules, d);
                  const none = r.order_by_dow === null || r.order_by_dow === undefined;
                  return (
                    <div key={d} style={{ display: 'grid', gridTemplateColumns: '130px minmax(0, 1fr)', gap: 12, alignItems: 'center' }}>
                      <div style={{ fontSize: 17, fontWeight: 700 }}>{dayName(d)}</div>
                      <div style={{ ...ui.row, flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 17, color: 'var(--t2)' }}>order by</span>
                        <select value={none ? '' : r.order_by_dow} disabled={locked || none} onChange={(e) => setDay(d, { order_by_dow: Number(e.target.value) })} aria-label={`Order by day for ${dayName(d)}`} style={{ ...ui.input, width: 110 }}>
                          {none && <option value="">Any</option>}
                          {WEEK_COLUMNS.map((x) => <option key={x} value={x}>{dayLabel(x)}</option>)}
                        </select>
                        <input type="time" value={timeText(r.order_by_time) || ''} disabled={locked || none} onChange={(e) => setDay(d, { order_by_time: e.target.value || null })} aria-label={`Order by time for ${dayName(d)}`} style={{ ...ui.input, width: 150 }} />
                        <label style={{ ...ui.row, minHeight: 44, fontSize: 17, cursor: locked ? 'default' : 'pointer' }}>
                          <input type="checkbox" checked={none} disabled={locked} onChange={(e) => setDay(d, e.target.checked ? { order_by_dow: null, order_by_time: null } : { order_by_dow: (d + 6) % 7, order_by_time: every || '12:00' })} />
                          <span>No order by time</span>
                        </label>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        {error && <div style={{ marginTop: 12 }}><ErrorLine error={error} /></div>}
        <div style={{ ...ui.row, marginTop: 22, flexWrap: 'wrap' }}>
          {editor && <Btn kind="primary" onClick={save} disabled={busy || !dirty}>{busy ? 'Saving…' : 'Save'}</Btn>}
          {editor && dirty && <Btn onClick={() => { setRules(saved); setError(null); }} disabled={busy}>Cancel</Btn>}
          <span style={{ flex: 1 }} />
          <Btn onClick={() => setExceptions(true)}>{activeText('[[Bank holidays]] and days off')}</Btn>
        </div>
      </div>
      <StandingOrdersPanel detail={detail} reload={reload} />
      {exceptions && <DeliveryExceptionsPanel orgId={sc.orgId} supplier={s} onClose={() => setExceptions(false)} />}
    </div>
  );
}

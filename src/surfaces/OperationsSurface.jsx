// src/surfaces/OperationsSurface.jsx
//
// ServOS Operations — the mobile "manage on shift" surface (?mode=ops). Dark glass,
// thumb-first. Flow: pair the tablet → staff PIN → Home (compliance ring + area tiles)
// → Temperature checks (FSA-guided entry, °C/°F) → on a breach, a BLOCKED corrective
// screen (the compliance backbone) that auto-raises maintenance + alerts a manager via
// the ops_submit_reading RPC → Deliveries check-in that gates the stock receive.
//
// Thresholds/units/schedules are READ from admin config; this surface never defines them.

import { useEffect, useMemo, useState, useCallback, useRef } from 'react';
import { photoInputProps } from '../lib/cameraCapture';
import { useStore } from '../store';
import {
  opsHeartbeat, opsRegisterDevice, opsPinLogin,
  fetchTempUnits, fetchSchedules, fetchReadings, submitReading,
  fetchExpectedDeliveries, checkDelivery, fetchAlerts, createMaintenance, fetchMaintenance, ackAlert,
  NOT_FINISHED_ACCEPT_WORDS, NOT_FINISHED_FOOTER, NOT_FINISHED_NO_READING_FOOTER,
} from '../lib/ops/data';
import { fetchTodayChecklists, openRun, completeTask, signOffRun, uploadChecklistPhoto } from '../lib/ops/checklists';
import { receivedWords, receivedTone } from '../lib/stock/receiveRules';
import {
  displayTemp, toStoredC, breach, typeDefault, hhmmToMin, windowStatus, summarize, defaultTempUnit, fToC,
} from '../lib/ops/temp';
import { activeCountry, regionOf } from '../lib/regionPack';
import { foodLawWords } from '../lib/foodLaw';
import { getLocationConfig, buildScheduleCtx, minutesInTz, venueDayBoundsIso } from '../lib/locationTime';
import { Icon } from '../components/ServOSIcons';
import { ensureAuthToken } from '../lib/supabase';
import { reportSave } from '../lib/saveHealth';
import { fmtYmd } from '../lib/venueDate';
import { OpsDocuments, OpsForms } from './ops/OpsDocsForms';
import { useLayout } from './manager/useLayout';
import { activeText } from '../lib/venueWords.js';   // 5.12.313: UK and US words
import { localeDateString, localeString, localeTimeString } from '../lib/venueDates.js';   // 5.12.313: the venue's way

// unit-type → glyph + category hue (the OKLCH identity scale, --h)
const TYPE_META = {
  fridge:    { glyph: 'snow', h: 210 }, freezer: { glyph: 'snow', h: 230 }, cold_hold: { glyph: 'snow', h: 200 },
  hot_hold:  { glyph: 'fire', h: 38 }, cooking: { glyph: 'fire', h: 32 }, chill_down: { glyph: 'snow', h: 220 },
  delivery:  { glyph: 'package', h: 48 },
};
const AREA_HUE = { Temperature: 200, Deliveries: 48, Checklists: 150, Cleaning: 285, Maintenance: 28, Documents: 260, Forms: 330 };
const CORRECTIVE_OPTIONS = [
  { key: 'moved_stock', label: 'Moved stock to spare unit' },
  { key: 'adjusted_thermostat', label: 'Adjusted thermostat' },
  { key: 'discarded', label: 'Discarded affected stock' },
  { key: 'called_engineer', label: 'Called engineer' },
];
const mono = { fontFamily: 'var(--font-mono)' };

export default function OperationsSurface() {
  const [stage, setStage] = useState('boot');      // boot | pair | pin | app
  const [loc, setLoc] = useState(null);
  const [venueName, setVenueName] = useState('');
  const [claimCode, setClaimCode] = useState('');
  const [operator, setOperator] = useState(null);  // { id, name, role }

  // dark ServOS skin for the whole surface
  useEffect(() => {
    const el = document.documentElement;
    const prevSkin = el.getAttribute('data-skin'), prevTheme = el.getAttribute('data-theme');
    el.setAttribute('data-skin', 'servos'); el.removeAttribute('data-theme'); // dark default
    return () => { if (prevSkin) el.setAttribute('data-skin', prevSkin); else el.removeAttribute('data-skin'); if (prevTheme) el.setAttribute('data-theme', prevTheme); };
  }, []);

  // boot: heartbeat → claimed? → PIN : pair
  useEffect(() => {
    let live = true;
    (async () => {
      await ensureAuthToken();   // anon session → stable auth.uid() for device_uid + RLS (mirrors menu-board pairing)
      if (!live) return;
      const { data } = await opsHeartbeat();
      if (!live) return;
      if (data?.claimed && data.location_id) { setLoc(data.location_id); setVenueName(data.name || ''); setStage('pin'); }
      else {
        const reg = await opsRegisterDevice();
        if (!live) return;
        setClaimCode(reg.data?.claim_code || '');
        setStage('pair');
      }
    })();
    return () => { live = false; };
  }, []);

  // while pairing, poll until a manager claims this tablet
  useEffect(() => {
    if (stage !== 'pair') return;
    const t = setInterval(async () => {
      const { data } = await opsHeartbeat();
      if (data?.claimed && data.location_id) { setLoc(data.location_id); setVenueName(data.name || ''); setStage('pin'); }
    }, 5000);
    return () => clearInterval(t);
  }, [stage]);

  if (stage === 'boot') return <Screen><div style={{ color: 'var(--t3)', ...mono }}>Starting…</div></Screen>;
  if (stage === 'pair') return <PairScreen code={claimCode} />;
  if (stage === 'pin') return <PinScreen loc={loc} venueName={venueName} onOk={(op) => { setOperator(op); setStage('app'); }} />;

  return (
    <OpsContent loc={loc} venueName={venueName} operator={operator}
      onLogout={() => { setOperator(null); setStage('pin'); }} chrome />
  );
}

// ── post-auth content — SHARED by the standalone ?mode=ops surface AND the Manager app's Ops tab ──
// chrome=true: wrap in AppShell (own header + alerts bell) — the standalone tablet.
// chrome=false: render the views bare — the Manager app's own Shell provides the header + tab bar;
// alerts are reached via a bell on the Ops Home card instead. Same writes either way (the data layer
// is location-fenced server-side); pass {loc, operator} from whichever surface hosts it.
export function OpsContent({ loc, venueName, operator, onLogout, chrome = true, jump = null }) {
  const [view, setView] = useState('home');        // home | temperature | delivery | checklists | maintenance | alerts | documents | forms
  const [unitView, setUnitView] = useState(null);  // a unit being logged
  const [maintPrefill, setMaintPrefill] = useState(null); // {unitName, temp} when raising off a breach
  const [clFilter, setClFilter] = useState(null);  // checklist tile → which kind to show
  const openView = (v, opts = {}) => { if ('clFilter' in opts) setClFilter(opts.clFilter ?? null); setView(v); };
  // Host-surface deep-link (Manager Home "needs you now" → straight to Alerts). jump.k changes per
  // request so the same view can be jumped to twice; unknown views are ignored.
  useEffect(() => {
    if (jump?.view && ['home', 'temperature', 'delivery', 'checklists', 'maintenance', 'alerts', 'documents', 'forms'].includes(jump.view)) { setUnitView(null); setView(jump.view); }
  }, [jump?.k]);   // eslint-disable-line react-hooks/exhaustive-deps

  const body = unitView ? (
    <LogUnit loc={loc} unit={unitView} operator={operator} onDone={() => setUnitView(null)} />
  ) : view === 'temperature' ? (
    <Temperature loc={loc} onBack={() => setView('home')} onPick={(u) => setUnitView(u)} />
  ) : view === 'delivery' ? (
    <Deliveries loc={loc} operator={operator} onBack={() => setView('home')} />
  ) : view === 'checklists' ? (
    <Checklists loc={loc} operator={operator} filter={clFilter} onBack={() => setView('home')} />
  ) : view === 'maintenance' ? (
    <Maintenance loc={loc} operator={operator} prefill={maintPrefill}
      onBack={() => { setMaintPrefill(null); setView('home'); }} />
  ) : view === 'alerts' ? (
    <Alerts loc={loc} operator={operator} onBack={() => setView('home')} />
  ) : view === 'documents' ? (
    // 28 Sep 2026 (v5.11.4): Documents and Forms, lib/ops/documents.js + forms.js
    <OpsDocuments loc={loc} operator={operator} onBack={() => setView('home')} />
  ) : view === 'forms' ? (
    <OpsForms loc={loc} operator={operator} onBack={() => setView('home')} />
  ) : (
    <Home loc={loc} venueName={venueName} operator={operator} onOpen={openView}
      onBell={chrome ? null : () => setView('alerts')} />
  );

  if (!chrome) return body;
  return (
    <AppShell loc={loc} venueName={venueName} operator={operator}
      onLogout={onLogout} onBell={() => setView('alerts')}>
      {body}
    </AppShell>
  );
}

// ── chrome ───────────────────────────────────────────────────────────────────
function Screen({ children }) {
  return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, background: 'var(--bg)', color: 'var(--t1)' }}>{children}</div>;
}
function AppShell({ loc, venueName, operator, onLogout, onBell, children }) {
  const [alerts, setAlerts] = useState(0);
  useEffect(() => { if (loc) fetchAlerts(loc, true).then(({ data }) => setAlerts((data || []).length)); }, [loc]);
  return (
    <div style={{ height: '100%', overflowY: 'auto', overflowX: 'hidden', WebkitOverflowScrolling: 'touch', background: 'var(--bg)', color: 'var(--t1)', maxWidth: 480, margin: '0 auto', padding: '0 14px 28px' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 11, padding: '14px 4px 12px' }}>
        <div className="sv-glass" style={{ width: 36, height: 36, borderRadius: 11, display: 'grid', placeItems: 'center', fontFamily: 'Syne, Space Grotesk, sans-serif', fontWeight: 800, color: 'var(--acc)', flexShrink: 0 }}>S</div>
        <button onClick={onLogout} title="Tap to switch user" style={{ flex: 1, minWidth: 0, textAlign: 'left', background: 'none', border: 'none', padding: 0, cursor: 'pointer', color: 'inherit', fontFamily: 'inherit' }}>
          <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--t1)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{venueName || 'ServOS Ops'}</div>
          {operator && <div style={{ fontSize: 10.5, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.08em', ...mono }}>{operator.name}</div>}
        </button>
        {operator && (
          <button onClick={onBell} aria-label="Alerts" className="sv-glass" style={{ position: 'relative', width: 38, height: 38, borderRadius: 11, display: 'grid', placeItems: 'center', cursor: 'pointer', color: 'var(--t1)', border: '1px solid var(--bdr)', flexShrink: 0 }}>
            <Icon name="bell" size={19} />
            {alerts > 0 && <span style={{ position: 'absolute', top: 7, right: 8, width: 8, height: 8, borderRadius: 999, background: 'var(--coral, var(--red))', boxShadow: '0 0 6px var(--coral, var(--red))' }} />}
          </button>
        )}
      </div>
      {children}
    </div>
  );
}

function PairScreen({ code }) {
  return (
    <Screen>
      <div className="sv-glass" style={{ padding: 28, textAlign: 'center', maxWidth: 340 }}>
        <div style={{ fontSize: 13, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.1em', ...mono }}>Pair this tablet</div>
        <div style={{ fontSize: 40, fontWeight: 800, letterSpacing: '.12em', margin: '14px 0', color: 'var(--acc)', ...mono }}>{code || '······'}</div>
        <div style={{ fontSize: 13, color: 'var(--t2)', lineHeight: 1.5 }}>In Back Office → Operations → Devices, enter this code to pair this tablet. This screen updates automatically once it's linked to a venue.</div>
      </div>
    </Screen>
  );
}

function PinScreen({ loc, venueName, onOk }) {
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const submit = async (p) => {
    const { data, error } = await opsPinLogin(loc, p);
    if (error || !data?.ok) { setErr(activeText('PIN not [[recognised]]')); setPin(''); return; }
    onOk({ id: data.id, name: data.name, role: data.role });
  };
  const tap = (d) => { setErr(''); const next = (pin + d).slice(0, 6); setPin(next); if (next.length === 4) submit(next); };
  return (
    <Screen>
      <div style={{ textAlign: 'center', width: 280 }}>
        <div style={{ fontSize: 13, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.1em', ...mono }}>{venueName || 'ServOS'}</div>
        <div style={{ fontSize: 18, fontWeight: 800, margin: '6px 0 18px' }}>Enter your PIN</div>
        <div style={{ display: 'flex', justifyContent: 'center', gap: 12, marginBottom: 18 }}>
          {[0, 1, 2, 3].map(i => <div key={i} style={{ width: 14, height: 14, borderRadius: 999, background: i < pin.length ? 'var(--acc)' : 'var(--inset)', border: '1px solid var(--bdr2)' }} />)}
        </div>
        {err && <div style={{ color: 'var(--red)', fontSize: 13, marginBottom: 12 }}>{err}</div>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10 }}>
          {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(n => <PinKey key={n} onClick={() => tap(String(n))}>{n}</PinKey>)}
          <div /><PinKey onClick={() => tap('0')}>0</PinKey>
          <PinKey onClick={() => setPin(pin.slice(0, -1))}>⌫</PinKey>
        </div>
      </div>
    </Screen>
  );
}
const PinKey = ({ children, onClick }) => (
  <button onClick={onClick} className="sv-glass" style={{ height: 60, fontSize: 22, fontWeight: 700, color: 'var(--t1)', cursor: 'pointer', border: '1px solid var(--bdr)', ...mono }}>{children}</button>
);

// ── compute today's due/missed per unit (reads schedules + readings) ──────────
function useTodayStatus(loc) {
  const [state, setState] = useState({ units: [], byUnit: {}, summary: { compliancePct: 100, due: 0, missed: 0, done: 0 }, loading: true });
  const reload = useCallback(async () => {
    // v5.7.24 — due/missed runs on the VENUE clock (project invariant): venue
    // calendar day bounds the readings fetch, venue wall clock is nowMin, venue
    // weekday decides runs-today, and readings bucket to venue-local minutes.
    // A tablet on the wrong OS timezone was mis-timing every window.
    const tz = (await getLocationConfig(loc))?.timezone;
    const ctx = buildScheduleCtx(tz);
    const { fromIso, toIso } = venueDayBoundsIso(ctx.ymd, tz);
    const [{ data: units }, { data: scheds }, { data: readings }] = await Promise.all([
      fetchTempUnits(loc), fetchSchedules(loc), fetchReadings(fromIso, toIso, loc),
    ]);
    const nowMin = ctx.nowMinutes;
    const jsDow = ctx.isoDay % 7; // ISO 1=Mon..7=Sun → JS 0=Sun..6=Sat (schedule rows store JS dow)
    const runsToday = (days) => !Array.isArray(days) || days.length === 0 || days.includes(jsDow);
    const schedByUnit = {}; (scheds || []).forEach(s => { (schedByUnit[s.tempUnitId] ??= []).push(s); });
    const readByUnit = {}; (readings || []).forEach(r => { (readByUnit[r.tempUnitId] ??= []).push(r); });
    const byUnit = {}; const allStatuses = [];
    (units || []).forEach(u => {
      const windows = (schedByUnit[u.id] || []).filter(s => runsToday(s.daysOfWeek)).map(s => {
        const wMin = hhmmToMin(s.timeOfDay) ?? 0;
        const satisfied = (readByUnit[u.id] || []).some(r => (minutesInTz(r.recordedAt, tz) ?? -1) >= wMin - 5);
        return windowStatus({ windowMin: wMin, graceMin: s.graceMinutes, nowMin, satisfied });
      });
      const lastReading = (readByUnit[u.id] || []).sort((a, b) => new Date(b.recordedAt) - new Date(a.recordedAt))[0] || null;
      const st = summarize(windows);
      byUnit[u.id] = { windows, status: windows.length ? st.state : 'idle', due: st.due, missed: st.missed, lastReading };
      windows.forEach(w => allStatuses.push(w));
    });
    setState({ units: units || [], byUnit, summary: summarize(allStatuses), loading: false });
  }, [loc]);
  useEffect(() => { reload(); }, [reload]);
  return { ...state, reload };
}

// 5.12.57: the venue's own country, read from ITS currency (this tablet may not be on the Back
// Office venue), so a US venue reads and types °F and sees the FDA Food Code words. Starts from
// the active venue and settles on the venue's row; a failed read keeps the start.
function useVenueCountry(loc) {
  const [country, setCountry] = useState(() => activeCountry());
  useEffect(() => {
    let live = true;
    getLocationConfig(loc).then(c => { if (live && c?.currency) setCountry(regionOf(c.currency)); }).catch(() => { /* keep the start */ });
    return () => { live = false; };
  }, [loc]);
  return country;
}

// classify a checklist into a home-tile "kind" by its area/name keywords
const CL_KINDS = [
  { test: s => s.includes('clean'),                        key: 'cleaning', label: 'Cleaning',      icon: 'sparkle',   hue: 285, order: 2 },
  { test: s => s.includes('open'),                         key: 'opening',  label: 'Opening checks', icon: 'clipboard', hue: 150, order: 1 },
  { test: s => s.includes('clos') || s.includes('night'), key: 'closing',  label: 'Closing checks', icon: 'clipboard', hue: 40,  order: 4 },
];
const CL_FALLBACK = { key: 'checks', label: 'Checklists', icon: 'clipboard', hue: 150, order: 3 };
function classifyChecklist(c) {
  const s = `${c.area || ''} ${c.name || ''}`.toLowerCase();
  return CL_KINDS.find(k => k.test(s)) || CL_FALLBACK;
}

// ── Home: compliance ring + area tiles ───────────────────────────────────────
function Home({ loc, operator, onOpen, onBell }) {
  const L = useLayout();
  const { summary } = useTodayStatus(loc);
  const [deliveryCount, setDeliveryCount] = useState(null);
  const [openMaint, setOpenMaint] = useState(0);
  const [openAlerts, setOpenAlerts] = useState(0);
  const [clKinds, setClKinds] = useState(null);   // [{key,label,icon,hue,order,due,total}]
  const [clTasks, setClTasks] = useState({ done: 0, total: 0 });
  useEffect(() => {
    if (onBell) fetchAlerts(loc, true).then(({ data }) => setOpenAlerts((data || []).length));   // bell badge (embedded only)
    // 15 Dec 2026 (review): an accepted check on an open order is booked but not finished: it still needs Accept
    fetchExpectedDeliveries(loc).then(({ data }) => setDeliveryCount((data || []).filter(d => !d.delivery || d.delivery.status === 'pending' || d.delivery.status === 'accepted').length));
    fetchMaintenance(loc).then(({ data }) => setOpenMaint((data || []).filter(m => !['resolved', 'cancelled'].includes(m.status)).length));
    fetchTodayChecklists(loc).then(({ data }) => {
      const list = data || [];
      const groups = {}; let tDone = 0, tTotal = 0;
      list.forEach(c => {
        const k = classifyChecklist(c);
        const g = (groups[k.key] ??= { ...k, due: 0, total: 0 });
        g.due += (c.status !== 'done') ? 1 : 0; g.total += 1;
        tDone += (c.doneCount || 0); tTotal += (c.total || 0);
      });
      setClKinds(Object.values(groups).sort((a, b) => a.order - b.order));
      setClTasks({ done: tDone, total: tTotal });
    });
  }, [loc]);
  const clTiles = (clKinds || []).map(k => ({
    key: `cl-${k.key}`, label: k.label, icon: k.icon, hue: k.hue,
    sub: k.due === 0 ? 'All done' : `${k.total - k.due} / ${k.total} done`,
    state: k.due === 0 ? 'done' : 'due', onClick: () => onOpen('checklists', { clFilter: k.key }),
  }));
  const tiles = [
    { key: 'temperature', label: 'Temperature', icon: 'thermo', sub: `${summary.due + summary.missed} of ${summary.total} due`, state: summary.missed ? 'over' : summary.due ? 'due' : 'done', hue: AREA_HUE.Temperature, onClick: () => onOpen('temperature') },
    ...clTiles,
    { key: 'delivery', label: 'Deliveries', icon: 'inventory', sub: deliveryCount == null ? '—' : `${deliveryCount} to check`, state: deliveryCount ? 'due' : 'done', hue: AREA_HUE.Deliveries, onClick: () => onOpen('delivery') },
    { key: 'maintenance', label: 'Maintenance', icon: 'wrench', sub: openMaint ? `${openMaint} open` : 'All clear', state: openMaint ? 'over' : 'idle', hue: AREA_HUE.Maintenance, onClick: () => onOpen('maintenance') },
    { key: 'documents', label: 'Documents', icon: 'note', sub: 'Open or upload', state: 'idle', hue: AREA_HUE.Documents, onClick: () => onOpen('documents') },
    { key: 'forms', label: 'Forms', icon: 'edit', sub: 'Find one and fill it in', state: 'idle', hue: AREA_HUE.Forms, onClick: () => onOpen('forms') },
  ];
  // Overall today progress = temperature checks done + checklist tasks done, over everything due today.
  const tempReq = summary.done + summary.due + summary.missed;
  const reqAll = tempReq + clTasks.total;
  const ring = reqAll > 0 ? Math.round(((summary.done + clTasks.done) / reqAll) * 100) : 100;
  const ringOverdue = summary.missed > 0;
  return (
    <div>
      <div className="sv-glass" style={{ padding: '18px 20px', marginBottom: 14, display: 'flex', alignItems: 'center', gap: 16 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 19, fontWeight: 800 }}>Good {new Date().getHours() < 12 ? 'morning' : new Date().getHours() < 17 ? 'afternoon' : 'evening'}{operator?.name ? `, ${operator.name.split(' ')[0]}` : ''}</div>
          <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 3, textTransform: 'uppercase', letterSpacing: '.06em', ...mono }}>{localeDateString(new Date(), { weekday: 'short', day: '2-digit', month: 'short' }).toUpperCase()} · {localeTimeString(new Date(), { hour: '2-digit', minute: '2-digit' })}</div>
        </div>
        {onBell && (
          <button onClick={onBell} aria-label="Alerts" className="sv-glass" style={{ position: 'relative', width: 38, height: 38, borderRadius: 11, display: 'grid', placeItems: 'center', cursor: 'pointer', color: 'var(--t1)', border: '1px solid var(--bdr)', flexShrink: 0, ...L.s.hit }}>
            <Icon name="bell" size={18} />
            {openAlerts > 0 && <span style={{ position: 'absolute', top: 7, right: 8, width: 8, height: 8, borderRadius: 999, background: 'var(--coral, var(--red))', boxShadow: '0 0 6px var(--coral, var(--red))' }} />}
          </button>
        )}
        <Ring pct={ring} overdue={ringOverdue} />
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, ...L.s.opsTiles }}>
        {tiles.map(({ key, ...t }) => <AreaTile key={key} {...t} />)}
      </div>
    </div>
  );
}
function Ring({ pct, overdue }) {
  const r = 26, c = 2 * Math.PI * r, off = c * (1 - (Number(pct) || 0) / 100);
  // progress ring: brand green; amber only when something is actually overdue
  const col = overdue ? 'var(--orn)' : 'var(--grn)';
  return (
    <div style={{ position: 'relative', width: 64, height: 64 }}>
      <svg width="64" height="64" style={{ transform: 'rotate(-90deg)' }}>
        <circle cx="32" cy="32" r={r} fill="none" stroke="var(--inset)" strokeWidth="6" />
        <circle cx="32" cy="32" r={r} fill="none" stroke={col} strokeWidth="6" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={off} />
      </svg>
      <div style={{ position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', fontSize: 14, fontWeight: 800, color: col, ...mono }}>{pct}%</div>
    </div>
  );
}
const STATE_DOT = { done: 'var(--grn)', due: 'var(--orn)', over: 'var(--red)', idle: 'var(--t4)' };
function AreaTile({ label, icon, sub, state, hue, onClick }) {
  return (
    <button onClick={onClick} className="sv-tile" style={{ '--h': hue, textAlign: 'left', padding: 16, minHeight: 96, cursor: 'pointer', color: 'var(--t1)', borderRadius: 16, position: 'relative', fontFamily: 'inherit' }}>
      <span style={{ position: 'absolute', top: 12, right: 12, width: 9, height: 9, borderRadius: 999, background: STATE_DOT[state], boxShadow: `0 0 8px ${STATE_DOT[state]}` }} />
      <div style={{ width: 34, height: 34, borderRadius: 10, display: 'grid', placeItems: 'center', background: 'oklch(0.8 0.12 var(--h) / 0.18)', color: 'oklch(0.85 0.14 var(--h))', marginBottom: 22 }}>
        <Icon name={icon || 'list'} size={19} />
      </div>
      <div style={{ fontSize: 14, fontWeight: 800 }}>{label}</div>
      <div style={{ fontSize: 11, color: state === 'done' ? 'var(--grn)' : state === 'over' ? 'var(--red)' : 'var(--t3)', marginTop: 2, ...mono }}>{sub}</div>
    </button>
  );
}

// ── Temperature list ─────────────────────────────────────────────────────────
function Temperature({ loc, onBack, onPick }) {
  const L = useLayout();
  const { units, byUnit, summary, loading, reload } = useTodayStatus(loc);
  // 5.12.57: a US venue starts in °F. A unit tapped on this tablet is kept (ops-temp-unit-picked);
  // a UK tablet still reads its old choice (ops-temp-unit, which every tablet wrote as C on open).
  const country = useVenueCountry(loc);
  const [picked, setPicked] = useState(() => { try { return localStorage.getItem('ops-temp-unit-picked'); } catch { return null; } });
  const legacy = (() => { try { return localStorage.getItem('ops-temp-unit'); } catch { return null; } })();
  const unit = picked || (country === 'US' ? defaultTempUnit(country) : (legacy || 'C'));
  const setUnit = (u) => { setPicked(u); try { localStorage.setItem('ops-temp-unit-picked', u); localStorage.setItem('ops-temp-unit', u); } catch { /* private mode */ } };
  useEffect(() => { reload(); }, []);   // refresh on open
  const h = new Date().getHours();
  const roundName = h < 12 ? 'AM round' : h < 17 ? 'PM round' : 'Evening round';
  return (
    <div>
      <Header title="Temperature checks" sub={`${roundName} · ${summary.total} units`} right={`${summary.due + summary.missed} due`} rightState={summary.missed ? 'over' : 'due'} onBack={onBack} />
      <div className="sv-glass sv-pill" style={{ display: 'flex', padding: 4, marginBottom: 12, gap: 4, ...L.s.ctlNarrow }}>
        {['C', 'F'].map(u => <button key={u} onClick={() => setUnit(u)} style={{ flex: 1, padding: '8px', borderRadius: 999, border: 'none', cursor: 'pointer', fontWeight: 700, fontFamily: 'inherit', background: unit === u ? 'var(--acc)' : 'transparent', color: unit === u ? '#06130C' : 'var(--t2)', ...L.s.segLabel }}>°{u}</button>)}
      </div>
      {loading && <div style={{ color: 'var(--t3)', padding: 12, ...mono }}>Loading…</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...L.s.rows }}>
        {units.map(u => {
          const m = TYPE_META[u.type] || TYPE_META.fridge;
          const st = byUnit[u.id] || {};
          const lr = st.lastReading;
          const due = st.status === 'due' || st.status === 'over';
          const rd = lr ? displayTemp(lr.readingC, unit) : null;
          const range = `${displayTemp(u.targetMinC, unit).value}–${displayTemp(u.targetMaxC, unit).value}°${unit}`;
          const hot = u.type === 'hot_hold' || u.type === 'cooking';
          return (
            <button key={u.id} onClick={() => onPick({ ...u, _displayUnit: unit })} className="sv-tile" style={{ '--h': m.h, display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14, cursor: 'pointer', color: 'var(--t1)', textAlign: 'left', fontFamily: 'inherit' }}>
              <div style={{ width: 38, height: 38, borderRadius: 10, display: 'grid', placeItems: 'center', background: `oklch(0.8 0.12 ${m.h} / 0.18)`, color: `oklch(0.85 0.14 ${m.h})` }}><Icon name={hot ? 'fire' : 'snow'} size={20} /></div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 700 }}>{u.name}</div>
                <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>{range}{lr ? ` · ${localeTimeString(new Date(lr.recordedAt), { hour: '2-digit', minute: '2-digit' })}` : ''}</div>
              </div>
              {due ? (
                <span className="btn btn-acc" style={{ padding: '8px 14px', fontSize: 13, fontWeight: 800, borderRadius: 999 }}>Log now</span>
              ) : lr ? (
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: 19, fontWeight: 800, color: lr.inRange ? 'var(--grn)' : 'var(--red)', ...mono }}>{rd.label}</div>
                  <div style={{ fontSize: 9.5, color: lr.inRange ? 'var(--grn)' : 'var(--red)', textTransform: 'uppercase', letterSpacing: '.08em', ...mono }}>{lr.inRange ? 'In range' : 'Breach'}</div>
                </div>
              ) : <span style={{ fontSize: 12, color: 'var(--t4)', ...mono }}>—</span>}
            </button>
          );
        })}
      </div>
      <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 14, lineHeight: 1.5, ...mono }}>{foodLawWords(country).tempFloorNote}</div>
    </div>
  );
}

// ── Log a unit: keypad → in-range save, or BLOCKED corrective on breach ───────
// onSaved (optional, v5.5.971): fires ONLY after a successful save, with the
// recorded °C — lets a temp-linked checklist task complete off the real reading
// while onDone stays the plain back/close signal for every existing caller.
function LogUnit({ loc, unit, operator, onDone, onSaved }) {
  const L = useLayout();
  const country = useVenueCountry(loc);
  // 5.12.57: a checklist's probe task has no picked unit: the venue's own (°F at a US venue).
  const dUnit = unit._displayUnit || defaultTempUnit(country);
  const [raw, setRaw] = useState('');
  const [phase, setPhase] = useState('enter');   // enter | corrective
  const [corrective, setCorrective] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const def = typeDefault(unit.type, country);
  const readingC = toStoredC(raw, dUnit);
  const b = readingC == null ? null : breach(readingC, unit.targetMinC ?? def.min, unit.targetMaxC ?? def.max);

  const save = async () => {
    if (readingC == null) { setErr('Enter a reading'); return; }
    if (b && !b.inRange) { setPhase('corrective'); return; }   // breach → block, force corrective
    await commit(null);
  };
  const commit = async (corr) => {
    setBusy(true); setErr('');
    const { error } = await submitReading({ unitId: unit.id, readingC, source: 'manual', operatorId: operator?.id, operatorName: operator?.name, corrective: corr }, loc);
    setBusy(false);
    reportSave('temperature reading', error);
    if (error) { setErr(error.message || 'Could not save'); return; }
    onSaved?.(readingC, corr || null);
    onDone();
  };

  if (phase === 'corrective') {
    return (
      <div style={L.s.capKeypad}>
        <Header title={unit.name} sub="Reading flagged" right="Blocked" rightState="over" onBack={() => setPhase('enter')} />
        <div className="sv-glass" style={{ padding: 18, marginBottom: 14, textAlign: 'center', border: '1px solid var(--red-b)', background: 'var(--red-d)' }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 6, fontSize: 11, color: 'var(--red)', textTransform: 'uppercase', letterSpacing: '.1em', ...mono }}><Icon name="warn" size={14} /> Out of safe range</div>
          <div style={{ fontSize: 44, fontWeight: 800, color: 'var(--red)', margin: '6px 0', textShadow: '0 0 22px rgba(255,90,74,.4)', ...mono }}>{displayTemp(readingC, dUnit).label}</div>
          <div style={{ fontSize: 12, color: 'var(--t3)', ...mono }}>target {displayTemp(unit.targetMinC ?? def.min, dUnit).value}–{displayTemp(unit.targetMaxC ?? def.max, dUnit).value}°{dUnit} · {b.deltaC}° {b.direction} · {localeTimeString(new Date(), { hour: '2-digit', minute: '2-digit' })}</div>
        </div>
        <div style={{ fontSize: 13, color: 'var(--t2)', marginBottom: 12, lineHeight: 1.5 }}>A reading above range needs a corrective action before the check can close.</div>
        <div style={{ fontSize: 10.5, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.08em', marginBottom: 8, ...mono }}>Corrective action — required</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {CORRECTIVE_OPTIONS.map(o => {
            const on = corrective === o.key;
            return (
              <button key={o.key} onClick={() => setCorrective(o.key)} className="sv-glass" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 16px', borderRadius: 14, cursor: 'pointer', textAlign: 'left', color: 'var(--t1)', border: `1px solid ${on ? 'var(--acc-b)' : 'var(--bdr)'}`, background: on ? 'var(--acc-d)' : 'var(--glass-bg)' }}>
                <span style={{ width: 24, height: 24, borderRadius: 999, display: 'grid', placeItems: 'center', background: on ? 'var(--acc)' : 'transparent', border: `2px solid ${on ? 'var(--acc)' : 'var(--bdr3)'}`, color: '#06130C', fontWeight: 800, fontSize: 13 }}>{on ? '✓' : ''}</span>
                <span style={{ fontWeight: 600 }}>{o.label}</span>
              </button>
            );
          })}
        </div>
        {err && <div style={{ color: 'var(--red)', fontSize: 13, marginTop: 12 }}>{err}</div>}
        <button onClick={() => corrective && commit({ action: corrective, description: CORRECTIVE_OPTIONS.find(o => o.key === corrective)?.label })} disabled={!corrective || busy}
          className="btn btn-acc" style={{ width: '100%', padding: 15, marginTop: 16, fontSize: 15, fontWeight: 800, borderRadius: 14, opacity: corrective && !busy ? 1 : 0.5 }}>
          {busy ? 'Saving…' : 'Confirm — raise maintenance & alert manager'}
        </button>
        <div style={{ fontSize: 11, color: 'var(--uv)', textAlign: 'center', marginTop: 8, ...mono }}>This auto-raises a maintenance request and alerts the duty manager.</div>
      </div>
    );
  }

  return (
    <div style={L.s.capKeypad}>
      <Header title={unit.name} sub={def.label} onBack={onDone} />
      <div className="sv-glass" style={{ padding: 20, marginBottom: 14, textAlign: 'center' }}>
        <div style={{ fontSize: 48, fontWeight: 800, minHeight: 58, color: b && !b.inRange ? 'var(--red)' : b ? 'var(--grn)' : 'var(--t2)', ...mono }}>{raw ? `${raw}°${dUnit}` : <span style={{ color: 'var(--t4)' }}>—</span>}</div>
        <div style={{ fontSize: 12, color: 'var(--t3)', ...mono }}>target {displayTemp(unit.targetMinC ?? def.min, dUnit).value}–{displayTemp(unit.targetMaxC ?? def.max, dUnit).value}°{dUnit}</div>
      </div>
      <div style={{ fontSize: 12, color: 'var(--t3)', marginBottom: 12, lineHeight: 1.5 }}>{unit.guidance || def.guidance}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10 }}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '-', '0', '.'].map(k => (
          <button key={k} onClick={() => setRaw(r => (k === '.' && r.includes('.') ? r : k === '-' ? (r.startsWith('-') ? r.slice(1) : '-' + r) : (r + k)).slice(0, 6))}
            className="sv-glass" style={{ height: 56, fontSize: 22, fontWeight: 700, cursor: 'pointer', color: 'var(--t1)', border: '1px solid var(--bdr)', ...mono }}>{k}</button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 10, marginTop: 12 }}>
        <button onClick={() => setRaw(r => r.slice(0, -1))} className="btn btn-ghost" style={{ flex: '0 0 90px', padding: 14, fontSize: 15 }}>⌫</button>
        <button onClick={save} disabled={busy || readingC == null} className="btn btn-acc" style={{ flex: 1, padding: 14, fontSize: 15, fontWeight: 800, borderRadius: 14, opacity: readingC == null ? 0.5 : 1 }}>{busy ? 'Saving…' : 'Save reading'}</button>
      </div>
      {err && <div style={{ color: 'var(--red)', fontSize: 13, marginTop: 10 }}>{err}</div>}
    </div>
  );
}

// ── Deliveries: temp check gates the PO receive ──────────────────────────────
function Deliveries({ loc, operator, onBack }) {
  const L = useLayout();
  const [rows, setRows] = useState(null);
  const [active, setActive] = useState(null);
  const reload = useCallback(() => fetchExpectedDeliveries(loc).then(({ data }) => setRows(data || [])), [loc]);
  useEffect(() => { reload(); }, [reload]);
  if (active) return <DeliveryCheck loc={loc} operator={operator} row={active} onDone={() => { setActive(null); reload(); }} />;
  return (
    <div>
      <Header title="Deliveries" sub="Goods-in temperature check" onBack={onBack} />
      {rows == null && <div style={{ color: 'var(--t3)', padding: 12, ...mono }}>Loading…</div>}
      {rows && rows.length === 0 && <div className="sv-glass" style={{ padding: 18, color: 'var(--t3)', textAlign: 'center' }}>No deliveries due today.</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...L.s.rows }}>
        {(rows || []).map(({ po, delivery, partBooked }) => (
          <button key={po.id} onClick={() => setActive({ po, delivery, partBooked })} className="sv-tile" style={{ '--h': 48, display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14, cursor: 'pointer', color: 'var(--t1)', textAlign: 'left', fontFamily: 'inherit' }}>
            <div style={{ width: 38, height: 38, borderRadius: 10, display: 'grid', placeItems: 'center', background: 'oklch(0.8 0.12 48 / 0.18)', color: 'oklch(0.85 0.14 48)' }}><Icon name="inventory" size={20} /></div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 700 }}>{po.reference || `PO ${String(po.id).slice(0, 6)}`}</div>
              <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>{po.lines?.length || 0} lines{po.expectedDate ? ` · due ${fmtYmd(po.expectedDate, { weekday: true, year: false })}` : ''}</div>
            </div>
            {/* 15 Dec 2026 (review): the list holds open orders only, so an accepted check here is booked into stock
                with the order not finished (it said Accepted, as if it were done): Accept again finishes it.
                16 Dec 2026 (round 3): so is an order part booked with no accepted record (a Back Office Finish
                writes none): partBooked */}
            {delivery?.status === 'accepted' || partBooked ? <Pill state="due">Not finished: press Accept</Pill> : delivery?.status === 'rejected' ? <Pill state="over">Rejected</Pill> : <Pill state="due">Check</Pill>}
          </button>
        ))}
      </div>
    </div>
  );
}
function DeliveryCheck({ loc, operator, row, onDone }) {
  const L = useLayout();
  const { po } = row;
  const [raw, setRaw] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  // 14 Dec 2026 (round 3): the goods in record of an Accept whose stock is booked but whose order did not
  // save: Accept again finishes that record (checkDelivery deliveryId), and it can no longer be rejected.
  // The list shows open orders only, so an accepted record on one is that try (came back to the screen).
  const [bookedId, setBookedId] = useState(row.delivery?.status === 'accepted' ? row.delivery.id : null);
  // 16 Dec 2026 (review, round 3): an order part booked by a try that left no goods in record (a Back Office
  // Finish) is not finished either: no temperature, Reject off, Accept finishes it (fetchExpectedDeliveries)
  const notFinished = !!bookedId || !!row.partBooked;
  // what Accept did, when it must be read before the screen closes (a balance order that did not save)
  const [doneWords, setDoneWords] = useState(null);
  const showToast = useStore(s => s.showToast);
  // 5.12.57: a US venue types °F: chilled at 41°F or below, reject above 45°F (the Food Code lets
  // some foods in at 45°F, so 41 to 45 asks for a check). The reading is still stored in °C.
  const country = useVenueCountry(loc);
  const us = country === 'US';
  const dUnit = defaultTempUnit(country);
  const tempC = toStoredC(raw, dUnit);
  const ACCEPT_MAX = 8;   // chilled delivery threshold (FSA)
  const rejectAboveC = us ? fToC(45) : ACCEPT_MAX;
  // 15 Dec 2026 (review): a check whose stock is booked (bookedId) finishes that record: the reading of the
  // first check is kept and shown, no temperature is asked again (checkDelivery never stores a second one),
  // there is no advice to reject, and the words say why Reject is off.
  const keptC = row.delivery?.status === 'accepted' ? (row.delivery.temperatureC ?? null) : notFinished ? null : tempC;
  const kept = keptC != null ? displayTemp(keptC, dUnit).label : null;
  const overTemp = !notFinished && tempC != null && tempC > rejectAboveC;
  const checkBand = !notFinished && us && tempC != null && !overTemp && tempC > fToC(41);
  const decide = async (accept) => {
    if (!notFinished && tempC == null) { setErr('Enter the delivery temperature'); return; }
    setBusy(true); setErr('');
    const { data, error } = await checkDelivery({
      poId: po.id, supplierId: po.supplierId, deliveryUnitId: null,   // no probe unit needed; gate by threshold
      temperatureC: notFinished ? keptC : tempC, accept, operatorId: operator?.id, operatorName: operator?.name,
      corrective: accept ? null : { action: 'rejected_delivery', description: 'Delivery over temperature' },
      rejectionReason: accept ? null : (us ? 'Over 45°F on arrival' : `Over ${ACCEPT_MAX}°C on arrival`),
      deliveryId: bookedId,
    }, loc);
    setBusy(false);
    reportSave('delivery check', error);
    if (data?.stockBooked && data.deliveryId) setBookedId(data.deliveryId);   // the words say: Accept again now
    if (error) { setErr(error.message || 'Could not record'); return; }
    // 16 Dec 2026 (review, round 3): a balance order that did not save is said, and the screen stays until it
    // is read (it closed with no word, so the short goods were never ordered); the rest is said in a toast
    if (accept && data) {
      const words = receivedWords(data);
      if (receivedTone(data) === 'warning') { showToast?.(words, 'warning', 12000); setDoneWords(words); return; }
      if (data.keptBooked || data.keptHeld || Number(data.notComingCount) > 0 || Number(data.shortedCount) > 0) showToast?.(words, 'success');
    }
    onDone();
  };
  if (doneWords) {
    return (
      <div style={L.s.capKeypad}>
        <Header title={po.reference || 'Delivery'} sub="Goods-in check" onBack={onDone} />
        <div className="sv-glass" style={{ padding: 18, marginBottom: 14, textAlign: 'center' }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--orn)', lineHeight: 1.45 }}>{doneWords}</div>
        </div>
        <button onClick={onDone} className="btn btn-acc" style={{ width: '100%', padding: 14, fontWeight: 800, borderRadius: 14 }}>Done</button>
      </div>
    );
  }
  return (
    <div style={L.s.capKeypad}>
      <Header title={po.reference || 'Delivery'} sub="Goods-in check" onBack={onDone} />
      {notFinished ? (
        <div className="sv-glass" style={{ padding: 18, marginBottom: 14, textAlign: 'center' }}>
          <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--orn)', lineHeight: 1.45 }}>{NOT_FINISHED_ACCEPT_WORDS}</div>
          {kept && <div style={{ fontSize: 13, color: 'var(--t3)', marginTop: 8, ...mono }}>Checked at {kept}</div>}
        </div>
      ) : (
        <>
          <div className="sv-glass" style={{ padding: 18, marginBottom: 14, textAlign: 'center' }}>
            <div style={{ fontSize: 44, fontWeight: 800, color: overTemp ? 'var(--red)' : checkBand ? 'var(--orn)' : tempC != null ? 'var(--grn)' : 'var(--t2)', ...mono }}>{raw ? `${raw}°${dUnit}` : <span style={{ color: 'var(--t4)' }}>—</span>}</div>
            <div style={{ fontSize: 12, color: 'var(--t3)', ...mono }}>{us ? 'accept chilled at 41°F or below, reject above 45°F' : `accept chilled ≤ ${ACCEPT_MAX}°C`}</div>
          </div>
          {tempC != null && <div style={{ textAlign: 'center', fontSize: 13, fontWeight: 700, color: overTemp ? 'var(--red)' : checkBand ? 'var(--orn)' : 'var(--grn)', marginBottom: 12 }}>{overTemp ? 'Recommend REJECT: over temperature' : checkBand ? 'Above 41°F: accept only foods the Food Code allows at 45°F' : 'OK to accept'}</div>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3,1fr)', gap: 10 }}>
            {['1', '2', '3', '4', '5', '6', '7', '8', '9', '-', '0', '.'].map(k => (
              <button key={k} onClick={() => setRaw(r => (k === '.' && r.includes('.') ? r : k === '-' ? (r.startsWith('-') ? r.slice(1) : '-' + r) : (r + k)).slice(0, 6))}
                className="sv-glass" style={{ height: 52, fontSize: 20, fontWeight: 700, cursor: 'pointer', color: 'var(--t1)', border: '1px solid var(--bdr)', ...mono }}>{k}</button>
            ))}
          </div>
        </>
      )}
      {err && <div style={{ color: 'var(--red)', fontSize: 13, marginTop: 10 }}>{err}</div>}
      <div style={{ display: 'flex', gap: 10, marginTop: 14 }}>
        <button onClick={() => decide(false)} disabled={busy || notFinished} className="btn btn-red" style={{ flex: 1, padding: 14, fontWeight: 800, borderRadius: 14, opacity: notFinished ? 0.5 : 1 }}>Reject</button>
        <button onClick={() => decide(true)} disabled={busy || (!notFinished && tempC == null)} className="btn btn-acc" style={{ flex: 1, padding: 14, fontWeight: 800, borderRadius: 14, opacity: !notFinished && tempC == null ? 0.5 : 1 }}>{busy ? '…' : 'Accept → stock'}</button>
      </div>
      <div style={{ fontSize: 11, color: 'var(--t3)', textAlign: 'center', marginTop: 8, ...mono }}>{notFinished ? (kept ? NOT_FINISHED_FOOTER : NOT_FINISHED_NO_READING_FOOTER) : 'Accept receives the PO into stock. Reject posts no stock.'}</div>
    </div>
  );
}

// ── Checklists: today's lists → run-through with sign-off ─────────────────────
const CL_KIND_LABEL = { opening: 'Opening checks', closing: 'Closing checks', cleaning: 'Cleaning', checks: 'Checklists' };
function Checklists({ loc, operator, filter, onBack }) {
  const L = useLayout();
  const [all, setAll] = useState(null);
  const [active, setActive] = useState(null);
  const reload = useCallback(() => fetchTodayChecklists(loc).then(({ data }) => setAll(data || [])), [loc]);
  useEffect(() => { reload(); }, [reload]);
  if (active) return <ChecklistRun loc={loc} operator={operator} checklist={active} onDone={() => { setActive(null); reload(); }} />;
  const rows = all == null ? null : (filter ? all.filter(c => classifyChecklist(c).key === filter) : all);
  return (
    <div>
      <Header title={filter ? (CL_KIND_LABEL[filter] || 'Checklists') : 'Checklists'} sub="Today" onBack={onBack} />
      {rows == null && <div style={{ color: 'var(--t3)', padding: 12, ...mono }}>Loading…</div>}
      {rows && rows.length === 0 && <div className="sv-glass" style={{ padding: 18, color: 'var(--t3)', textAlign: 'center' }}>No {filter ? (CL_KIND_LABEL[filter] || 'checklists').toLowerCase() : 'checklists'} due today.</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...L.s.rows }}>
        {(rows || []).map(c => (
          <button key={c.id} onClick={() => setActive(c)} className="sv-tile" style={{ '--h': AREA_HUE.Checklists, display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14, cursor: 'pointer', color: 'var(--t1)', textAlign: 'left', fontFamily: 'inherit' }}>
            <div style={{ width: 38, height: 38, borderRadius: 10, display: 'grid', placeItems: 'center', background: `oklch(0.8 0.12 ${AREA_HUE.Checklists} / 0.18)`, color: `oklch(0.85 0.14 ${AREA_HUE.Checklists})` }}><Icon name="clipboard" size={19} /></div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 14, fontWeight: 700 }}>{c.name}</div>
              <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>{c.area} · {c.doneCount}/{c.total} done{c.timeOfDay ? ` · ${c.timeOfDay}` : ''}</div>
            </div>
            {c.status === 'done' ? <Pill state="done">Done</Pill> : c.status === 'missed' ? <Pill state="over">Overdue</Pill> : <Pill state="due">{c.doneCount > 0 ? 'Resume' : 'Start'}</Pill>}
          </button>
        ))}
      </div>
    </div>
  );
}
function ChecklistRun({ loc, operator, checklist, onDone }) {
  const L = useLayout();
  const [run, setRun] = useState(checklist.run || null);
  const [done, setDone] = useState(() => { const m = {}; (checklist.completions || []).forEach(c => { if (c.done) m[c.taskId] = c; }); return m; });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [uploadingId, setUploadingId] = useState(null);
  // v5.5.971 — a temp-linked task opens the REAL probe keypad (LogUnit) instead
  // of being a cosmetic tickbox: the reading is recorded through the normal
  // ops_submit_reading chain (breach → corrective → maintenance → alert) and
  // the task only completes once the reading exists.
  const [tempTask, setTempTask] = useState(null);   // { task, unit }
  const venueCountry = useVenueCountry(loc);
  const showToast = useStore(s => s.showToast);
  const unitsRef = useRef(null);
  const fileRef = useRef(null);
  const pendingTaskRef = useRef(null);
  // v5.7.24 — "was due" highlighting runs on the VENUE clock. Null until the
  // config resolves, and buildScheduleCtx(null) is the Europe/London default.
  const [venueTz, setVenueTz] = useState(null);
  useEffect(() => {
    let live = true;
    getLocationConfig(loc).then(c => { if (live) setVenueTz(c?.timezone || null); });
    return () => { live = false; };
  }, [loc]);
  // A failed openRun leaves run=null, and every tap below silently early-returns on
  // that — the checklist looks alive and records nothing. Say so instead.
  useEffect(() => {
    if (run) return;
    openRun(checklist.id, loc).then(({ data, error }) => {
      reportSave('checklist run', error);
      if (error) { setErr(error.message || 'Could not open this checklist — go back and try again'); return; }
      setRun(data);
    });
  }, []);
  const total = checklist.tasks.length;
  // A photo-required task only counts as complete once it actually carries a photo —
  // so the progress bar AND the sign-off gate can't be satisfied without the evidence.
  const completed = checklist.tasks.filter(t => { const cm = done[t.id]; return cm && (!t.evidenceRequired || !!cm.photoUrl); }).length;
  const pct = total ? Math.round((completed / total) * 100) : 0;

  const markDone = async (task) => {
    setDone(d => ({ ...d, [task.id]: { taskId: task.id, by: operator?.name, at: new Date().toISOString() } }));
    const { error } = await completeTask(run.id, task.id, { done: true, by: operator?.name, byId: operator?.id }, loc);
    reportSave('checklist task', error);
    if (error) {
      // The tick was optimistic. Take it back rather than leave a compliance record
      // on screen that no report will ever show (only this task — a concurrent tap
      // on another task must keep its own state).
      setDone(d => { const n = { ...d }; delete n[task.id]; return n; });
      setErr(error.message || 'That tick was NOT recorded — try again');
      showToast?.('Task NOT recorded — try again', 'error');
    }
  };

  // Tap behaviour: a completed task unticks; a photo-required task that isn't done
  // opens the camera (it can only be ticked once a photo is captured); a temp-linked
  // task opens the probe keypad; otherwise tick.
  const tap = async (task) => {
    if (!run || uploadingId) return;
    if (done[task.id]) {
      // A recorded temperature is a fact — the task doesn't untick (the reading
      // already lives in the temperature log; managers amend there, not here).
      if (task.tempUnitId) return;
      const prev = done[task.id];
      const n = { ...done }; delete n[task.id]; setDone(n);
      const { error } = await completeTask(run.id, task.id, { done: false, by: operator?.name, byId: operator?.id }, loc);
      reportSave('checklist task', error);
      if (error) {
        // Untick was optimistic and the row is still `done` in the database — put the
        // tick back so the screen matches the record staff will be audited against.
        setDone(d => ({ ...d, [task.id]: prev }));
        setErr(error.message || 'Could not untick that task — try again');
        showToast?.('Task still recorded as done — untick failed', 'error');
      }
      return;
    }
    if (task.tempUnitId) { // v5.5.971 — real reading required
      setErr('');
      if (!unitsRef.current) {
        const { data } = await fetchTempUnits(loc);
        unitsRef.current = data || [];
      }
      const unit = unitsRef.current.find(u => u.id === task.tempUnitId);
      if (!unit) {
        // Linked unit was deleted — don't dead-end the checklist; plain tick + note.
        console.warn('[checklist] temp unit missing for task', task.id);
        await markDone(task);
        return;
      }
      setTempTask({ task, unit });
      return;
    }
    if (task.evidenceRequired) { // require a photo before completing
      setErr('');
      pendingTaskRef.current = task;
      if (fileRef.current) { fileRef.current.value = ''; fileRef.current.click(); }
      return;
    }
    await markDone(task);
  };

  const onTempSaved = async (readingC) => {
    const task = tempTask?.task;
    setTempTask(null);
    if (!task || !run) return;
    // 5.12.57: a US venue's checklist shows the reading in °F (the reading itself is stored in °C).
    const valueText = venueCountry === 'US' ? displayTemp(readingC, 'F').label : `${readingC}°C`;
    setDone(d => ({ ...d, [task.id]: { taskId: task.id, by: operator?.name, at: new Date().toISOString(), valueText } }));
    const { error } = await completeTask(run.id, task.id, { done: true, valueText, by: operator?.name, byId: operator?.id }, loc);
    reportSave('checklist temperature task', error);
    if (error) {
      // The READING itself is already committed (LogUnit only calls back after
      // ops_submit_reading succeeded) — it's the task tick that failed. Untick, and
      // say exactly that: a food-safety checklist must never show a check it can't produce.
      setDone(d => { const n = { ...d }; delete n[task.id]; return n; });
      setErr('Reading saved, but the checklist tick was NOT recorded — tap the task again');
      showToast?.('Checklist tick NOT recorded — the reading was saved', 'error');
    }
  };

  const onPhotoPicked = async (e) => {
    const file = e.target.files && e.target.files[0];
    const task = pendingTaskRef.current;
    pendingTaskRef.current = null;
    if (!file || !task || !run) return;
    setErr(''); setUploadingId(task.id);
    // v5.5.756: persist the PRIVATE-bucket PATH (signed URLs expire); use the returned
    // signed url only for the immediate on-screen thumbnail.
    const { url, path, error } = await uploadChecklistPhoto(file, { locationId: loc, runId: run.id, taskId: task.id });
    if (error || !path) {
      setUploadingId(null);
      // 11 Oct 2026: the photo store's refusal arrives as the raw "new row violates row-level
      // security policy" (no table name: it is Storage, not a table). Staff cannot act on that;
      // say what it means. The cause at Huddersfield was the bucket policy (20261011a).
      const refused = /row-level security/i.test(String(error?.message || ''));
      setErr(refused ? 'Photo not saved: this tablet is not allowed to upload photos for this venue. Tell ServOS.' : (error?.message || 'Photo upload failed — check signal and try again'));
      return;
    }
    const { error: saveErr } = await completeTask(run.id, task.id, { done: true, photoUrl: path, by: operator?.name, byId: operator?.id }, loc);
    reportSave('checklist photo task', saveErr);
    if (saveErr) { setUploadingId(null); setErr('Saved the photo but could not record completion — try again'); showToast?.('Completion NOT recorded — try the photo again', 'error'); return; }
    setDone(d => ({ ...d, [task.id]: { taskId: task.id, by: operator?.name, at: new Date().toISOString(), photoUrl: url } }));
    setUploadingId(null);
  };
  const sign = async () => {
    if (completed < total) { setErr('Complete every task before signing off'); return; }
    setBusy(true); const { error } = await signOffRun(run.id, operator?.name, operator?.id, loc); setBusy(false);
    reportSave('checklist sign-off', error);
    if (error) { setErr(error.message || 'Could not sign off'); showToast?.('Sign-off NOT recorded — try again', 'error'); return; }
    onDone();
  };
  const cadence = (checklist.frequency || checklist.cadence || 'Daily').toUpperCase();
  const nowMin = buildScheduleCtx(venueTz).nowMinutes;

  // v5.5.971 — temp-linked task in flight: show the REAL probe keypad. Saving
  // records the reading through the normal breach chain AND completes the task;
  // backing out leaves the task unticked.
  if (tempTask) {
    return (
      <LogUnit
        loc={loc} unit={tempTask.unit} operator={operator}
        onSaved={onTempSaved}
        onDone={() => setTempTask(null)}
      />
    );
  }

  return (
    <div style={L.s.capRun}>
      <Header title={checklist.name} sub={`${cadence} · ${completed} / ${total}`} right={checklist.timeOfDay || null} rightState="due" onBack={onDone} />
      <div className="sv-glass" style={{ padding: '12px 16px', marginBottom: 14 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, color: 'var(--t3)', marginBottom: 6, ...mono }}><span>{completed}/{total} done</span><span>{pct}%</span></div>
        <div style={{ height: 8, borderRadius: 4, background: 'var(--inset)', overflow: 'hidden' }}><div style={{ height: '100%', width: `${pct}%`, background: 'linear-gradient(90deg,var(--grn),var(--acc2,#2FD984))', borderRadius: 4 }} /></div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {checklist.tasks.map(t => {
          const cm = done[t.id]; const on = !!cm;
          const overdue = !on && t.dueBy && (hhmmToMin(t.dueBy) ?? 1e9) < nowMin;
          const at = cm && (cm.at || cm.completedAt);
          const timeStr = at ? localeTimeString(new Date(at), { hour: '2-digit', minute: '2-digit' }) : null;
          const uploading = uploadingId === t.id;
          const photo = cm && cm.photoUrl;
          const meta = uploading ? 'Uploading photo…'
            : on ? [cm.valueText, cm.by, timeStr].filter(Boolean).join(' · ')
            : t.evidenceRequired ? 'Tap to add photo'
            : t.tempUnitId ? 'Tap to take the temperature'
            : overdue ? `Was due ${t.dueBy}` : null;
          const metaCol = uploading ? 'var(--acc)' : overdue ? 'var(--red)' : (t.evidenceRequired && !on) ? 'var(--amber, var(--orn))' : (t.tempUnitId && !on) ? 'var(--uv)' : 'var(--t3)';
          return (
            <button key={t.id} onClick={() => tap(t)} disabled={!!uploadingId} className="sv-glass" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '13px 16px', borderRadius: 14, cursor: uploadingId ? 'wait' : 'pointer', textAlign: 'left', color: 'var(--t1)', border: `1px solid ${on ? 'var(--acc-b)' : overdue ? 'var(--red-b)' : 'var(--bdr)'}`, background: on ? 'var(--acc-d)' : 'var(--glass-bg)', opacity: uploadingId && !uploading ? 0.55 : 1 }}>
              <span style={{ width: 24, height: 24, borderRadius: 7, flexShrink: 0, display: 'grid', placeItems: 'center', background: on ? 'var(--acc)' : 'transparent', border: `2px solid ${on ? 'var(--acc)' : overdue ? 'var(--red)' : 'var(--bdr3)'}`, color: overdue && !on ? 'var(--red)' : '#06130C' }}>
                {on ? <Icon name="check" size={15} /> : overdue ? <Icon name="warn" size={13} /> : null}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontWeight: 600, textDecoration: on ? 'line-through' : 'none', color: on ? 'var(--t3)' : 'var(--t1)' }}>{t.label}</div>
                {meta && <div style={{ fontSize: 11, color: metaCol, marginTop: 2, ...mono }}>{meta}</div>}
              </div>
              {uploading
                ? <Icon name="clock" size={16} style={{ color: 'var(--acc)' }} />
                : photo
                ? <img src={photo} alt="evidence" style={{ width: 34, height: 34, borderRadius: 8, objectFit: 'cover', flexShrink: 0, border: '1px solid var(--bdr)' }} />
                : t.evidenceRequired
                ? <Icon name="camera" size={17} style={{ color: on ? 'var(--t4)' : 'var(--amber, var(--orn))' }} />
                : null}
            </button>
          );
        })}
      </div>
      {/* capture="environment" ONLY where the shell can survive it: it opens the
          camera picker itself, and an iOS target with no NSCameraUsageDescription
          is killed outright (Manager app, 21 Sep 2026). See lib/cameraCapture.js. */}
      <input ref={fileRef} {...photoInputProps()} onChange={onPhotoPicked} style={{ display: 'none' }} />
      {err && <div style={{ color: 'var(--red)', fontSize: 13, marginTop: 10 }}>{err}</div>}
      <button onClick={sign} disabled={busy || completed < total} className="btn btn-acc" style={{ width: '100%', padding: 15, marginTop: 16, fontSize: 15, fontWeight: 800, borderRadius: 14, opacity: completed < total ? 0.5 : 1 }}>
        {busy ? 'Signing…' : `Sign off${operator?.name ? ` — ${operator.name.split(' ')[0]}` : ''}`}
      </button>
    </div>
  );
}

// ── shared ───────────────────────────────────────────────────────────────────
function Header({ title, sub, right, rightState, onBack }) {
  const L = useLayout();
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 14 }}>
      {onBack && <button onClick={onBack} className="sv-glass" style={{ width: 38, height: 38, borderRadius: 11, display: 'grid', placeItems: 'center', cursor: 'pointer', color: 'var(--t1)', fontSize: 18, border: '1px solid var(--bdr)', ...L.s.hit }}>‹</button>}
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 17, fontWeight: 800 }}>{title}</div>
        {sub && <div style={{ fontSize: 10.5, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.08em', ...mono }}>{sub}</div>}
      </div>
      {right && <span style={{ fontSize: 13, fontWeight: 700, color: rightState === 'over' ? 'var(--red)' : rightState === 'due' ? 'var(--orn)' : 'var(--t3)', ...mono }}>{right}</span>}
    </div>
  );
}
const PILL_COL = { done: ['var(--grn-d)', 'var(--grn)', 'var(--grn-b)'], due: ['var(--acc-d)', 'var(--orn)', 'var(--bdr2)'], over: ['var(--red-d)', 'var(--red)', 'var(--red-b)'] };
function Pill({ state, children }) {
  const [bg, fg, bd] = PILL_COL[state] || PILL_COL.due;
  return <span style={{ fontSize: 11, fontWeight: 700, padding: '5px 11px', borderRadius: 999, background: bg, color: fg, border: `1px solid ${bd}`, ...mono }}>{children}</span>;
}

// ── Maintenance: list ongoing requests + raise a new one ─────────────────────
const MAINT_STATUS = { open: ['var(--red-d)', 'var(--red)'], assigned: ['var(--acc-d)', 'var(--orn)'], in_progress: ['var(--acc-d)', 'var(--acc)'], resolved: ['var(--grn-d)', 'var(--grn)'], cancelled: ['var(--inset)', 'var(--t3)'] };
function Maintenance({ loc, operator, prefill, onBack }) {
  const L = useLayout();
  const [rows, setRows] = useState(null);
  const [raising, setRaising] = useState(!!prefill);
  const reload = useCallback(() => fetchMaintenance(loc).then(({ data }) => setRows(data || [])), [loc]);
  useEffect(() => { reload(); }, [reload]);
  if (raising) return <RaiseMaintenance loc={loc} operator={operator} prefill={prefill} onBack={() => { setRaising(false); reload(); }} />;
  const open = (rows || []).filter(m => !['resolved', 'cancelled'].includes(m.status));
  const closed = (rows || []).filter(m => ['resolved', 'cancelled'].includes(m.status));
  return (
    <div>
      <Header title="Maintenance" sub={rows == null ? '' : `${open.length} open`} onBack={onBack} />
      <button onClick={() => setRaising(true)} className="btn btn-acc" style={{ width: '100%', padding: 13, marginBottom: 14, fontSize: 14, fontWeight: 800, borderRadius: 14, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8, ...L.s.ctl }}><Icon name="plus" size={16} /> Raise a request</button>
      {rows == null && <div style={{ color: 'var(--t3)', padding: 12, ...mono }}>Loading…</div>}
      {rows && open.length === 0 && <div className="sv-glass" style={{ padding: 18, color: 'var(--t3)', textAlign: 'center' }}>No open maintenance.</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...L.s.textRows }}>
        {open.map(m => <MaintRow key={m.id} m={m} />)}
      </div>
      {closed.length > 0 && (
        <>
          <div style={{ fontSize: 10.5, color: 'var(--t4)', textTransform: 'uppercase', letterSpacing: '.08em', margin: '18px 0 8px', ...mono }}>Recently closed</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...L.s.textRows }}>{closed.slice(0, 5).map(m => <MaintRow key={m.id} m={m} muted />)}</div>
        </>
      )}
    </div>
  );
}
function MaintRow({ m, muted }) {
  const [bg, fg] = MAINT_STATUS[m.status] || MAINT_STATUS.open;
  const prioCol = m.priority === 'urgent' ? 'var(--red)' : m.priority === 'high' ? 'var(--amber, var(--orn))' : 'var(--t3)';
  return (
    <div className="sv-glass" style={{ padding: '12px 14px', borderRadius: 14, opacity: muted ? 0.6 : 1 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ width: 9, height: 9, borderRadius: 999, background: fg, flexShrink: 0 }} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 14, fontWeight: 700 }}>{m.title}</div>
          <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>{m.reporterName || '—'} · {localeDateString(new Date(m.createdAt), { day: '2-digit', month: 'short' })}{m.assigneeName ? ` · ${m.assigneeName}` : ''}{m.source === 'temp_breach' ? ' · auto' : ''}</div>
        </div>
        <span style={{ fontSize: 10.5, fontWeight: 700, color: prioCol, textTransform: 'uppercase', ...mono }}>{m.priority}</span>
        <span style={{ fontSize: 10, fontWeight: 700, color: fg, background: bg, padding: '3px 8px', borderRadius: 999, ...mono }}>{(m.status || '').replace('_', ' ')}</span>
      </div>
      {m.description && <div style={{ fontSize: 12, color: 'var(--t2)', marginTop: 6, paddingLeft: 19 }}>{m.description}</div>}
    </div>
  );
}

// ── Notifications (the bell): ops alerts, acknowledge inline ──────────────────
function Alerts({ loc, operator, onBack }) {
  const L = useLayout();
  const [rows, setRows] = useState(null);
  const showToast = useStore(s => s.showToast);
  const reload = useCallback(() => fetchAlerts(loc, false).then(({ data }) => setRows(data || [])), [loc]);
  useEffect(() => { reload(); }, [reload]);
  const ack = async (a) => {
    const { error } = await ackAlert(a.id, 'Acknowledged', operator?.name);
    reportSave(activeText('alert [[acknowledgement]]'), error);
    if (error) showToast?.('Could not acknowledge that alert — try again', 'error');
    reload();
  };
  const unreadN = (rows || []).filter(a => a.status === 'sent').length;
  return (
    <div>
      <Header title="Notifications" sub={rows == null ? '' : `${unreadN} unread`} onBack={onBack} />
      {rows == null && <div style={{ color: 'var(--t3)', padding: 12, ...mono }}>Loading…</div>}
      {rows && rows.length === 0 && <div className="sv-glass" style={{ padding: 18, color: 'var(--t3)', textAlign: 'center' }}>No notifications.</div>}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...L.s.textRows }}>
        {(rows || []).map(a => {
          const unread = a.status === 'sent';
          const tone = (a.severity === 'critical' || a.type === 'temp_breach') ? 'var(--red)' : a.severity === 'major' ? 'var(--amber, var(--orn))' : 'var(--acc)';
          return (
            <div key={a.id} className="sv-glass" style={{ padding: '12px 14px', borderRadius: 14, borderLeft: `3px solid ${tone}`, opacity: unread ? 1 : 0.6 }}>
              <div style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700 }}>{a.title}</div>
                  {a.body && <div style={{ fontSize: 12, color: 'var(--t2)', marginTop: 2 }}>{a.body}</div>}
                  <div style={{ fontSize: 10.5, color: 'var(--t3)', marginTop: 4, ...mono }}>{localeString(new Date(a.createdAt), { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}{a.acknowledgedByName ? ` · ack ${a.acknowledgedByName}` : ''}</div>
                </div>
                {unread && <button onClick={() => ack(a)} className="btn btn-acc" style={{ padding: '6px 12px', fontSize: 12, fontWeight: 700, borderRadius: 999, flexShrink: 0, border: 0, cursor: 'pointer', fontFamily: 'inherit' }}>Got it</button>}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Raise maintenance (manual request, thumb-first) ───────────────────────────
const MAINT_ISSUES = ['Not holding temp', 'Door seal', 'Noise', 'Leak', 'Other'];
const MAINT_PRIOS = [['low', 'Low'], ['normal', 'Med'], ['high', 'High'], ['urgent', 'Urgent']];
const fieldStyle = { width: '100%', padding: '12px 14px', borderRadius: 12, color: 'var(--t1)', border: '1px solid var(--bdr)', fontFamily: 'inherit', fontSize: 14, background: 'var(--glass-bg)', outline: 'none' };
const fieldLbl = { fontSize: 10.5, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.08em', margin: '16px 0 8px', ...mono };
function RaiseMaintenance({ loc, operator, prefill, onBack }) {
  const L = useLayout();
  const [units, setUnits] = useState([]);
  const [assetId, setAssetId] = useState('');
  const [issue, setIssue] = useState('Not holding temp');
  const [prio, setPrio] = useState('high');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [okMsg, setOkMsg] = useState('');
  useEffect(() => { fetchTempUnits(loc).then(({ data }) => setUnits(data || [])); }, [loc]);

  const assetName = prefill?.unitName || units.find(u => u.id === assetId)?.name || 'General / other';
  const submit = async () => {
    setBusy(true); setErr('');
    const title = `${issue} — ${assetName}`;
    const desc = [note, prefill ? `Flagged from temp alert (${prefill.unitName} ${prefill.temp})` : ''].filter(Boolean).join(' · ');
    const res = await createMaintenance({ title, description: desc, priority: prio, reporterName: operator?.name, source: prefill ? 'temp_breach' : 'manual' }, loc);
    setBusy(false);
    reportSave('maintenance request', res?.error);
    if (res?.error) { setErr(res.error.message || 'Could not raise request'); return; }
    setOkMsg('Maintenance request raised'); setTimeout(onBack, 900);
  };

  return (
    <div style={L.s.capForm}>
      <Header title="Raise maintenance" sub="New request" onBack={onBack} />
      {prefill && (
        <div className="sv-glass" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', marginBottom: 4, border: '1px solid color-mix(in srgb, var(--uv) 45%, transparent)', background: 'color-mix(in srgb, var(--uv) 12%, transparent)' }}>
          <span style={{ color: 'var(--uv)' }}><Icon name="thermo" size={18} /></span>
          <div style={{ fontSize: 12.5, color: 'var(--t2)' }}>Auto-created from temp alert · <b style={{ color: 'var(--t1)' }}>{prefill.unitName} {prefill.temp}</b></div>
        </div>
      )}

      <div style={fieldLbl}>Asset / unit</div>
      <select value={assetId} onChange={e => setAssetId(e.target.value)} style={fieldStyle}>
        <option value="">General / other</option>
        {units.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
      </select>

      <div style={fieldLbl}>Issue</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {MAINT_ISSUES.map(i => {
          const on = issue === i;
          return <button key={i} onClick={() => setIssue(i)} className={on ? '' : 'sv-glass'} style={{ padding: '9px 14px', borderRadius: 999, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, fontWeight: 600, border: `1px solid ${on ? 'var(--acc-b)' : 'var(--bdr)'}`, color: on ? 'var(--acc)' : 'var(--t2)', background: on ? 'var(--acc-d)' : 'var(--glass-bg)' }}>{i}</button>;
        })}
      </div>

      <div style={fieldLbl}>Priority</div>
      <div className="sv-glass sv-pill" style={{ display: 'flex', padding: 4, gap: 4 }}>
        {MAINT_PRIOS.map(([v, l]) => {
          const on = prio === v;
          const onBg = v === 'urgent' ? 'var(--red)' : v === 'high' ? 'var(--amber, var(--orn))' : 'var(--acc)';
          return <button key={v} onClick={() => setPrio(v)} style={{ flex: 1, padding: '9px', borderRadius: 999, border: 'none', cursor: 'pointer', fontWeight: 700, fontFamily: 'inherit', fontSize: 13, background: on ? onBg : 'transparent', color: on ? '#06130C' : 'var(--t2)' }}>{l}</button>;
        })}
      </div>

      <div style={fieldLbl}>Note (optional)</div>
      <input value={note} onChange={e => setNote(e.target.value)} placeholder="Add any detail…" style={fieldStyle} />

      <div style={fieldLbl}>Photo evidence</div>
      <div style={{ border: '1.5px dashed var(--bdr3)', borderRadius: 14, padding: 22, textAlign: 'center', color: 'var(--t3)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6 }}>
        <Icon name="camera" size={22} />
        <div style={{ fontSize: 12.5 }}>Add photo</div>
        <div style={{ fontSize: 10, ...mono }}>COMING SOON</div>
      </div>

      {err && <div style={{ color: 'var(--red)', fontSize: 13, marginTop: 12 }}>{err}</div>}
      {okMsg && <div style={{ color: 'var(--grn)', fontSize: 13, marginTop: 12, fontWeight: 700 }}>{okMsg}</div>}
      <button onClick={submit} disabled={busy} className="btn btn-acc" style={{ width: '100%', padding: 15, marginTop: 16, fontSize: 15, fontWeight: 800, borderRadius: 14, opacity: busy ? 0.6 : 1 }}>{busy ? 'Raising…' : 'Raise request'}</button>
    </div>
  );
}

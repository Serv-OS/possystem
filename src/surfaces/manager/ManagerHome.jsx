// ManagerHome — a balanced read on all four pillars the moment you open it (mockup §02 "Home").
// Takings hero (ex-VAT) + a "need you now" bar + a 2×2 live status bento (Floor · Team · Ops · Kitchen),
// each role-gated and tapping to its tab. Everything reuses the shared snapshot (ctx.snap) + the same
// tested engines the detail tabs use, so the numbers always agree. No new backend.
// v5.11.96 (multi site stock Drop 3, contract 3.4): the stock bell rows of the last 24 hours (snapshot
// stock.alerts) join the need bar: '2 orders waiting for approval', 'Count due today', 'Transfer
// waiting', 'Delivery overdue', 'Order by in 1 hour: <supplier>'. They tap to the Kitchen tab.
// 5.12.225: the morning brief and Action items (shared/AiActionItems.jsx) sit above Ask AI.
import { classifyFloor } from '../../lib/manager/floor';
import { onShiftNow, noShows, breaksDue } from '../../lib/manager/team';
import { venueBreakPolicy } from '../../staff/breaks.js';
import { belowPar, stockNeedNow } from '../../lib/manager/kitchen';
import { money } from '../../lib/currency';
import { localeDateString, localeTimeString, clockParts } from '../../../supabase/functions/_shared/venueDates.js';
import { taxText } from '../../lib/taxWords';   // 5.12.57: the snapshot venue's own tax words
import { syne, mono, NavCard } from './ui';
import { useLayout } from './useLayout';
import { cols } from './layout';
import { Icon } from '../../components/ServOSIcons';
import { DEMO_NOTE } from '../../../supabase/functions/_shared/demoHistory.js';
import AiActionItems from '../shared/AiActionItems';
import AiAlertsControl from '../shared/AiAlertsControl';
import { venueWord } from '../../lib/venueWords.js';

function HeroStat({ label, value, tone = 'var(--t1)' }) {
  const L = useLayout();
  return (
    <div style={{ flex: 1, minWidth: 0 }}>
      <div style={{ fontSize: 18, fontWeight: 800, color: tone, ...mono, ...L.s.heroStatValue }}>{value}</div>
      <div style={{ fontSize: 9, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.07em', marginTop: 1, ...mono, ...L.s.heroStatLabel }}>{label}</div>
    </div>
  );
}

// One bento status tile: icon chip, headline number, label, sub-line, state dot.
const DOT = { good: 'var(--grn)', warn: 'var(--orn)', bad: 'var(--red)' };
function StatusTile({ icon, label, value, sub, state = 'good', accent = 'var(--acc)', onClick }) {
  const L = useLayout();
  return (
    <button onClick={onClick} className="sv-glass" style={{ position: 'relative', textAlign: 'left', padding: 15, borderRadius: 16, cursor: 'pointer', color: 'var(--t1)', border: '1px solid var(--bdr)', fontFamily: 'inherit', minHeight: 104, display: 'flex', flexDirection: 'column', ...L.s.tile }}>
      <span style={{ position: 'absolute', top: 13, right: 13, width: 9, height: 9, borderRadius: 999, background: DOT[state], boxShadow: `0 0 8px ${DOT[state]}` }} />
      <div style={{ width: 32, height: 32, borderRadius: 9, display: 'grid', placeItems: 'center', background: 'var(--acc-d)', color: accent, marginBottom: 'auto' }}><Icon name={icon} size={17} /></div>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 5, marginTop: 12 }}>
        <span style={{ fontSize: 22, fontWeight: 800, ...syne, ...L.s.tileValue }}>{value}</span>
        <span style={{ fontSize: 12, color: 'var(--t3)', fontWeight: 700, ...L.s.tileLabel }}>{label}</span>
      </div>
      <div style={{ fontSize: 11, color: state === 'bad' ? 'var(--red)' : state === 'warn' ? 'var(--orn)' : 'var(--t3)', marginTop: 2, ...mono, ...L.s.tileSub }}>{sub}</div>
    </button>
  );
}

export default function ManagerHome({ ctx }) {
  const L = useLayout();
  const { operator, flags, setTab, snap } = ctx;
  const h = clockParts(new Date(), snap?.tz)?.hh ?? new Date().getHours();   // 5.12.57: the venue's hour for the greeting
  const greeting = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const first = operator?.name ? operator.name.split(' ')[0] : '';

  const m = snap?.money;
  const floor = snap?.floor ? classifyFloor(snap.floor) : null;
  const openCount = floor ? floor.dining.length + floor.held.length + floor.seated_no_order.length + floor.stalled.length : 0;
  const covers = (snap?.floor || []).reduce((n, t) => n + (Number(t.covers) || 0), 0);
  const onShift = snap?.team ? onShiftNow(snap.team.punches) : [];
  const noshow = snap?.team ? noShows(snap.team.shifts, snap.team.punches) : [];
  const breaks = snap?.team ? breaksDue(snap.team.punches, { policy: snap.team.breakPolicy ? venueBreakPolicy(snap.team.breakPolicy, snap?.currency === 'USD' ? 'US' : null) : null }) : [];
  const toOrder = snap?.kitchen ? belowPar(snap.kitchen.items).length : 0;
  const incoming = (snap?.kitchen?.deliveries || []).length;
  const opsMaint = snap?.ops?.openMaintenance || 0;
  const opsAlerts = snap?.ops?.activeAlerts || 0;

  // "Need you now" — the few things genuinely worth interrupting for, right now. Each entry knows
  // WHERE to take you (the bar used to hardcode reports/team, so tapping "3 ops alerts" landed on a
  // screen with nothing relevant). Ops alerts deep-link straight to the Ops alerts view.
  const goOpsAlerts = () => (ctx.goOps ? ctx.goOps('alerts') : setTab('ops'));
  const needNow = [];
  if (flags.reports_view && floor?.stalled.length) needNow.push({ label: `${floor.stalled.length} table${floor.stalled.length > 1 ? 's' : ''} stalled`, go: () => setTab('reports') });
  if (flags.team_live && noshow.length) needNow.push({ label: `${noshow.length} no-show${noshow.length > 1 ? 's' : ''}`, go: () => setTab('team') });
  if (flags.team_live && breaks.length) needNow.push({ label: `${breaks.length} break${breaks.length > 1 ? 's' : ''} due`, go: () => setTab('team') });
  if (flags.ops_checks && opsAlerts) needNow.push({ label: `${opsAlerts} ops alert${opsAlerts > 1 ? 's' : ''}`, go: goOpsAlerts });
  if (flags.kitchen) for (const row of stockNeedNow(snap?.stock?.alerts)) needNow.push({ label: row.words, go: () => setTab('kitchen') });

  // iPad: from 1000 wide the hero and the need bar sit left of the tiles (styles only, see layout.js).
  const showHero = !!(flags.reports_view && m);
  const split = L.panes === 2 && showHero;
  const tileCount = (flags.reports_view && floor ? 1 : 0) + (flags.team_live && snap?.team ? 1 : 0) + (flags.ops_checks ? 1 : 0) + (flags.kitchen ? 1 : 0);

  return (
    <div style={split ? L.s.homeSplit : undefined}>
      {/* greeting */}
      <div style={{ padding: '6px 2px 2px', ...L.s.span }}>
        <div style={{ fontSize: 22, fontWeight: 800, ...syne, ...L.s.title }}>{greeting}{first ? `, ${first}` : ''}</div>
        <div style={{ fontSize: 10.5, color: 'var(--t3)', marginTop: 3, textTransform: 'uppercase', letterSpacing: '.08em', ...mono }}>
          {/* 5.12.57 (batch 8): the venue's day and time (snap.tz) in its words, never the phone's clock */}
          {localeDateString(new Date(), { weekday: 'long', day: '2-digit', month: 'short', ...(snap?.tz ? { timeZone: snap.tz } : {}) }, snap?.currency).toUpperCase()}{snap?.tz ? ` · ${localeTimeString(new Date(), { hour: '2-digit', minute: '2-digit', timeZone: snap.tz }, snap?.currency)}` : ''}{ctx.venueName ? ` · ${ctx.venueName}` : ''}
        </div>
      </div>

      {/* takings hero (only if this person can see money) */}
      {flags.reports_view && m && (
        <button onClick={() => setTab('reports')} className="sv-glass" style={{ width: '100%', textAlign: 'left', padding: '18px 20px', marginTop: 12, borderRadius: 18, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t1)', fontFamily: 'inherit', ...(split ? (needNow.length ? L.s.homeHero : L.s.homeHeroTall) : null) }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12, ...L.s.heroTop }}>
          <div>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.1em', ...mono }}>{taxText('Takings today (ex-VAT)', snap?.currency || m.currency)}</div>
            <div style={{ fontSize: 34, fontWeight: 800, color: 'var(--acc)', lineHeight: 1.1, margin: '6px 0 0', ...syne, ...L.s.heroValue }}>{money(Number(m.net) || 0, m.currency)}</div>
            {/* 5.12.355: a food hall office site's takings are the kitchens' rent; a failed read is said. */}
            {m.rentError ? <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 4 }}>{m.rentError}.</div>
              : m.hallOffice ? <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 4 }}>Rent from the kitchens</div> : null}
          </div>
          {m.forecastPct != null && (
            <span style={{ fontSize: 12, fontWeight: 800, color: m.forecastPct >= 100 ? 'var(--grn)' : 'var(--orn)', background: 'var(--acc-d)', padding: '5px 10px', borderRadius: 999, whiteSpace: 'nowrap', ...mono }}>
              {m.forecastPct >= 100 ? '▲' : '▼'} {m.forecastPct}% {m.forecastSource === 'ai' ? 'AI fcast' : 'fcast'}
            </span>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 16, borderTop: '1px solid var(--bdr)', paddingTop: 14 }}>
          <HeroStat label="Orders" value={m.orders} />
          <HeroStat label={venueWord('Labour', m.currency)} value={m.labourPct != null ? `${Math.round(m.labourPct)}%` : '—'} tone={m.labourPct != null && m.labourTargetPct != null && m.labourPct > m.labourTargetPct * 100 ? 'var(--red)' : 'var(--t1)'} />
          <HeroStat label="Open" value={openCount} />
          <HeroStat label="On floor" value={covers || '—'} />
        </div>
        {/* v5.11.99 (Reports align): today is the venue business day; demo checks are left out (the one demo rule). */}
        {m.demoLeftOut === true && <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 8 }}>{DEMO_NOTE}</div>}
        </button>
      )}

      {/* need you now */}
      {needNow.length > 0 && (
        <button onClick={() => needNow[0].go()} className="sv-glass" style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 10, padding: '12px 14px', marginTop: 10, borderRadius: 14, border: '1px solid var(--red-b)', background: 'var(--red-d)', cursor: 'pointer', color: 'var(--t1)', textAlign: 'left', fontFamily: 'inherit', ...(split ? L.s.homeNeed : null) }}>
          <span style={{ width: 8, height: 8, borderRadius: 999, background: 'var(--red)', boxShadow: '0 0 8px var(--red)', flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 13, fontWeight: 800, color: 'var(--red)' }}>{needNow.length} need{needNow.length === 1 ? 's' : ''} you now</div>
            <div style={{ fontSize: 11, color: 'var(--t2)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...mono, ...L.s.needLine }}>{needNow.map(n => n.label).join(' · ')}</div>
          </div>
          <span style={{ color: 'var(--t4)', fontSize: 18 }}>›</span>
        </button>
      )}

      {/* live status bento — each tile role-gated */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 12, ...(split ? L.s.homeBento : L.phone ? null : { gridTemplateColumns: cols(Math.max(1, Math.min(tileCount, tileCount > 3 ? L.homeCols : L.statCols))) }) }}>
        {flags.reports_view && floor && (
          <StatusTile icon="floor" label="open" value={openCount}
            sub={floor.stalled.length ? `${floor.stalled.length} stalled · ${floor.seated_no_order.length} no order` : floor.seated_no_order.length ? `${floor.seated_no_order.length} awaiting order` : 'all moving'}
            state={floor.stalled.length ? 'bad' : floor.seated_no_order.length ? 'warn' : 'good'}
            onClick={() => setTab('reports')} />
        )}
        {flags.team_live && snap?.team && (
          <StatusTile icon="team" label="on shift" value={onShift.length}
            sub={noshow.length ? `${noshow.length} no-show · ${breaks.length} breaks` : breaks.length ? `${breaks.length} break${breaks.length > 1 ? 's' : ''} due` : 'all in'}
            state={noshow.length ? 'bad' : breaks.length ? 'warn' : 'good'}
            onClick={() => setTab('team')} />
        )}
        {flags.ops_checks && (
          <StatusTile icon="clipboard" label={opsMaint === 1 ? 'open job' : 'open jobs'} value={opsMaint}
            sub={opsAlerts ? `${opsAlerts} alert${opsAlerts > 1 ? 's' : ''}` : opsMaint ? 'maintenance' : 'all clear'}
            state={opsAlerts ? 'bad' : opsMaint ? 'warn' : 'good'}
            onClick={() => (opsAlerts ? goOpsAlerts() : setTab('ops'))} />
        )}
        {flags.kitchen && (
          <StatusTile icon="fire" label="to order" value={toOrder}
            sub={incoming ? `${incoming} incoming` : toOrder ? 'below par' : 'stocked'}
            state={toOrder ? 'warn' : 'good'}
            onClick={() => setTab('kitchen')} />
        )}
      </div>

      {/* 5.12.225: the morning brief and AI action items (Yes or No; nothing runs without a Yes). Anyone
          who can see Reports or approve; only someone who may approve gets the buttons (the server
          decides that, from the PIN). */}
      {(flags.reports_view || flags.team_approvals) && (
        <div style={split ? L.s.span : undefined}>
          <AiActionItems opsLocationId={ctx.loc} pin={operator?.pin} />
          {/* 5.12.234: alerts on this venue device: about the venue, never one person (shared device) */}
          {operator?.pin && (
            <div style={{ marginTop: 12, padding: 16, borderRadius: 18, border: '1px solid var(--bdr)', background: 'var(--bg1, transparent)' }}>
              <AiAlertsControl opsLocationId={ctx.loc} pin={operator.pin} />
            </div>
          )}
        </div>
      )}

      {/* 5.12.224: Ask AI (Reports access only): sales for any day, week, month or year, and what is happening now */}
      {flags.reports_view && ctx.openAskAi && (
        <div style={{ marginTop: 12, ...(split ? L.s.span : null) }}>
          <NavCard icon="sparkle" title="Ask AI" sub="Sales for any day, week or year, and what is happening now" onClick={ctx.openAskAi} />
        </div>
      )}
    </div>
  );
}

// src/backoffice/sections/headoffice/hqUi.jsx
//
// Head office hub: the small shared pieces every hub screen uses (stat tile, pill, status
// badge, progress bar, section heading, the one calm "not set up yet" card) and the words for
// money and dates in the venue's own locale. Inline styles with the Back Office CSS variables,
// the same ones Operations and Workforce read. No CSS file of its own.

import { Icon } from '../../../components/ServOSIcons';
import { PROJECT_STATUSES, departmentLabel } from '../../../lib/hq/departments.js';
import { shortMoney } from '../../../lib/hq/primeCost.js';
import { svCard, svField, svLabel, svBtn, svBtnGo, svBtnSmall, svTh, svTd } from '../../kit/svKit.js';
import { activeWord } from '../../../lib/venueWords.js';

/** A one shot hand off between hub screens: which Daily numbers tab to open, which department
 *  a new project starts in. Read once on mount and cleared by the screen that reads it. */
export const hqHandoff = { numbersTab: null, projectDept: null, notice: null };   // notice: one line for the next project screen (slice 6)

// ── Styles ───────────────────────────────────────────────────────────────────
// 5.12.240: the new look (Design Language v1) from src/backoffice/kit/svKit.js. Same names as
// before, so every Head office screen picks it up: 17px text, nothing under 15px, 48px buttons.
export const mono = { fontFamily: 'var(--font-mono)' };
export const page = { paddingBottom: 48, fontSize: 17, color: 'var(--t1)', boxSizing: 'border-box' };
export const card = svCard;
export const field = svField;
export const lbl = svLabel;
export const btn = svBtn;
export const accBtn = svBtnGo;
export const smallBtn = svBtnSmall;
export const linkBtn = { background: 'none', border: 0, padding: 0, color: 'var(--grn)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 17, fontWeight: 700, textDecoration: 'underline', textUnderlineOffset: 4 };
export const tabBtn = (on) => ({ ...svBtn, minHeight: 48, padding: '0 18px', fontSize: 16, boxShadow: 'none', background: on ? 'var(--t1)' : 'var(--bg)', color: on ? 'var(--bg)' : 'var(--t2)', borderColor: on ? 'var(--t1)' : 'var(--bdr2)' });
export const th = svTh;
export const td = svTd;
export const disabled = (on) => (on ? { opacity: 0.55, cursor: 'default' } : null);

const TONE_COLOR = { grn: 'var(--grn)', orn: 'var(--orn)', red: 'var(--red)', acc: 'var(--acc)', t3: 'var(--t3)', t4: 'var(--t4)', t2: 'var(--t2)' };
export const toneColor = (tone) => TONE_COLOR[tone] || 'var(--t2)';

// ── Words for figures ────────────────────────────────────────────────────────
/** The venue's locale from its currency: a US venue reads en-US, every other venue en-GB. */
export const localeFor = (currency) => (String(currency || '').toUpperCase() === 'USD' ? 'en-US' : 'en-GB');

export const NA = 'n/a';
const isNil = (v) => v === null || v === undefined || v === '' || Number.isNaN(Number(v));

/** "$7.9k" for the big tiles, n/a when there is nothing. */
export const bigMoney = (n, currency) => (isNil(n) ? NA : shortMoney(n, currency || 'USD'));

/** The exact figure, "$5,230" or "£5,230.50", n/a when there is nothing. */
export function exactMoney(n, currency, dp = 0) {
  if (isNil(n)) return NA;
  try {
    return new Intl.NumberFormat(localeFor(currency), { style: 'currency', currency: currency || 'USD', minimumFractionDigits: dp, maximumFractionDigits: dp }).format(Number(n));
  } catch { return `${Number(n).toFixed(dp)}`; }
}

/** "58.7%" or n/a. */
export const pct = (n, dp = 1) => (isNil(n) ? NA : `${Number(n).toFixed(dp)}%`);

/** A plain number with the venue's thousands separator. */
export const num = (n, dp = 0) => (isNil(n) ? NA : new Intl.NumberFormat('en-US', { minimumFractionDigits: 0, maximumFractionDigits: dp }).format(Number(n)));

/** "+4.2%" or "-1.8%" for a comparison. */
export const signedPct = (n, dp = 1) => (isNil(n) ? NA : `${Number(n) > 0 ? '+' : ''}${Number(n).toFixed(dp)}%`);

/** A calendar day ('YYYY-MM-DD' or a timestamp) in the venue's words: "Nov 16, 2026" or "16 Nov 2026". */
export function dateText(iso, currency, opts = { day: 'numeric', month: 'short', year: 'numeric' }) {
  if (!iso) return NA;
  const s = String(iso);
  const d = s.length === 10 ? new Date(`${s}T12:00:00`) : new Date(s);
  if (Number.isNaN(d.getTime())) return NA;
  return d.toLocaleDateString(localeFor(currency), opts);
}

/** A timestamp with its time, for a feed. */
export function dateTimeText(iso, currency) {
  if (!iso) return NA;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return NA;
  return d.toLocaleString(localeFor(currency), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

/** Today as 'YYYY-MM-DD' from the local date parts (never toISOString, which is a UTC day). */
export function localYmd(d = new Date()) {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}

/** 'YYYY-MM-DD' moved by n days. */
export function addDays(ymd, n) {
  const d = new Date(`${ymd}T12:00:00`);
  d.setDate(d.getDate() + n);
  return localYmd(d);
}

// ── Pieces ───────────────────────────────────────────────────────────────────
/** The top of every Head office screen: the hello card, with the screen's own buttons on the right. */
export function PageHead({ title, sub, right }) {
  return (
    <header className="sv-hello">
      <div style={{ minWidth: 0 }}>
        <div className="sv-where">Head office</div>
        <h1 className="sv-h1">{title}</h1>
        {sub && <p className="sv-sub">{sub}</p>}
      </div>
      {right && <div className="sv-acts">{right}</div>}
    </header>
  );
}

export function SectionHead({ title, sub, right, style }) {
  return (
    <div style={{ display: 'flex', alignItems: 'flex-end', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', margin: '28px 0 12px', ...style }}>
      <div style={{ minWidth: 0 }}>
        <h2 className="sv-h2">{title}</h2>
        {sub && <div style={{ fontSize: 16, color: 'var(--t3)', marginTop: 4, maxWidth: '80ch' }}>{sub}</div>}
      </div>
      {right}
    </div>
  );
}

/** The edge a toned tile wears: green on the left, amber on the left, a full red border. */
const TILE_EDGE = { grn: { borderLeft: '6px solid var(--grn)' }, orn: { borderLeft: '6px solid var(--orn)' }, red: { border: '2px solid var(--red)' } };

/** One big figure. tone colours the value and the edge; note sits under it. */
export function StatTile({ label, value, note, tone, icon }) {
  return (
    <div style={{ ...card, minWidth: 0, display: 'grid', gap: 4, alignContent: 'start', ...(TILE_EDGE[tone] || null) }}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
        <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--t2)' }}>{label}</div>
        {icon && <Icon name={icon} size={18} style={{ color: 'var(--t4)', flexShrink: 0 }} />}
      </div>
      <div className="mono" style={{ ...mono, fontSize: 32, fontWeight: 700, letterSpacing: '-.02em', fontVariantNumeric: 'tabular-nums', color: tone ? toneColor(tone) : 'var(--t1)', lineHeight: 1.15 }}>{value}</div>
      {note && <div style={{ fontSize: 15, color: 'var(--t3)' }}>{note}</div>}
    </div>
  );
}

/** A filter pill with an optional count. */
export function Pill({ on, onClick, children, count }) {
  return (
    <button type="button" onClick={onClick} style={{ ...tabBtn(on), borderRadius: 999, minHeight: 44 }}>
      {children}
      {count !== undefined && count !== null && <span className="mono" style={{ ...mono, fontSize: 15, opacity: 0.8 }}>{count}</span>}
    </button>
  );
}

/** A small toned chip. */
export function Chip({ tone = 't3', children, style }) {
  const c = toneColor(tone);
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', fontSize: 15, fontWeight: 700, padding: '3px 12px', borderRadius: 999, color: c, background: `color-mix(in srgb, ${c} 14%, transparent)`, whiteSpace: 'nowrap', ...style }}>{children}</span>
  );
}

/** The project status word, toned from PROJECT_STATUSES. */
export function StatusBadge({ status }) {
  const s = PROJECT_STATUSES.find((x) => x.id === status) || PROJECT_STATUSES.find((x) => x.id === 'planning');
  return <Chip tone={s.tone}>{activeWord(s.label)}</Chip>;
}

export function DepartmentChip({ id }) {
  return <Chip tone="t2">{departmentLabel(id)}</Chip>;
}

export function ProgressBar({ pct: p, tone = 'grn', height = 8 }) {
  const v = Math.max(0, Math.min(100, Number(p) || 0));
  return (
    <div style={{ height, borderRadius: height, background: 'var(--bg3, var(--bdr))', overflow: 'hidden' }}>
      <div style={{ width: `${v}%`, height: '100%', background: toneColor(tone), borderRadius: height, transition: 'width .2s' }} />
    </div>
  );
}

/** The one calm card when the tables are not there yet. */
export function AbsentCard({ message }) {
  return (
    <div style={{ ...card, maxWidth: 640, padding: 24, borderLeft: '6px solid var(--orn)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 19, fontWeight: 700, color: 'var(--t1)' }}>
        <Icon name="info" size={20} style={{ color: 'var(--orn)' }} />
        Head office is not set up in the database yet
      </div>
      <div style={{ fontSize: 17, color: 'var(--t2)', marginTop: 8, lineHeight: 1.6 }}>{message}</div>
    </div>
  );
}

export function EmptyCard({ title, body, children }) {
  return (
    <div style={{ ...card, textAlign: 'center', padding: 32, color: 'var(--t3)' }}>
      <div style={{ fontSize: 19, fontWeight: 700, color: 'var(--t1)' }}>{title}</div>
      {body && <div style={{ fontSize: 17, marginTop: 6, lineHeight: 1.6 }}>{body}</div>}
      {children && <div style={{ marginTop: 14, display: 'flex', gap: 10, justifyContent: 'center', flexWrap: 'wrap' }}>{children}</div>}
    </div>
  );
}

export function LoadingLine({ children = 'Loading' }) {
  return <div style={{ fontSize: 17, color: 'var(--t3)', padding: '10px 0' }}>{children}</div>;
}

const NOTE = { display: 'flex', alignItems: 'center', gap: 10, fontSize: 16, fontWeight: 600, margin: '10px 0', padding: '12px 16px', borderRadius: 14 };

/** An amber note for a failure the screen can live with. */
export function AmberLine({ children, style }) {
  if (!children) return null;
  return (
    <div role="status" style={{ ...NOTE, color: 'var(--t1)', background: 'color-mix(in srgb, var(--orn) 12%, transparent)', borderLeft: '6px solid var(--orn)', ...style }}>
      <Icon name="warn" size={18} style={{ color: 'var(--orn)', flexShrink: 0 }} />
      <span>{children}</span>
    </div>
  );
}

export function GreenLine({ children, style }) {
  if (!children) return null;
  return (
    <div role="status" style={{ ...NOTE, color: 'var(--t1)', background: 'var(--grn-d)', borderLeft: '6px solid var(--grn)', ...style }}>
      <Icon name="check" size={18} style={{ color: 'var(--grn)', flexShrink: 0 }} />
      <span>{children}</span>
    </div>
  );
}

/** Horizontal tab row. tabs = [[id, label]]. */
export function TabRow({ tabs, value, onChange, style }) {
  return (
    <div role="tablist" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', ...style }}>
      {tabs.map(([id, label]) => <button key={id} type="button" role="tab" aria-selected={value === id} style={tabBtn(value === id)} onClick={() => onChange(id)}>{label}</button>)}
    </div>
  );
}

/** A labelled form row. */
export function Field({ label, children, style }) {
  return (
    <label style={{ display: 'block', ...style }}>
      <span style={lbl}>{label}</span>
      {children}
    </label>
  );
}

/** The site's name for a project or check in: "All sites" when there is no site. */
export function siteName(sites, locationId, none = 'All sites') {
  if (!locationId) return none;
  return (sites || []).find((s) => s.id === locationId)?.name || 'Site';
}

/** A modal sheet over the screen. */
export function Sheet({ title, onClose, children, width = 600 }) {
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.45)', display: 'flex', alignItems: 'flex-start', justifyContent: 'center', padding: '6vh 16px', zIndex: 60, overflowY: 'auto' }}>
      <div className="sv" onClick={(e) => e.stopPropagation()} role="dialog" aria-label={title} style={{ ...card, width: '100%', maxWidth: width, padding: 24, borderRadius: 20, background: 'var(--bg1)' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 16 }}>
          <h2 className="sv-h2">{title}</h2>
          <button type="button" onClick={onClose} style={{ ...smallBtn, width: 48, minHeight: 48, padding: 0, boxShadow: 'none' }} aria-label="Close"><Icon name="close" size={20} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

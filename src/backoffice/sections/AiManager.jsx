// src/backoffice/sections/AiManager.jsx
//
// 5.12.233: the AI Manager in Back Office. Peter, 7 and 8 Dec 2026: one obvious place where the AI
// works all day: what needs a person (Yes or No), the morning brief, what the AI did today, which
// AI agents are on, and Ask AI. He voted Yes on every part of the prototype, then added: help
// "without being intrusive", and "the design so it flows". So:
//   * The full screen is its own sidebar item, AI Manager.
//   * The dashboard (Overview) gets one slim strip: the first thing that needs you, with Yes and No
//     right there, or one quiet line when nothing does. Never a big panel above the sales.
//   * The bell in the top bar counts what is waiting, from every page.
// The AI suggests; nothing runs until a person says Yes (the Device doctor at Fix by itself is the
// one agreed exception, and every fix it makes is listed under Done by AI).
// Icons, never emoji; UK English; no em or en dashes in anything shown.

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { Icon } from '../../components/ServOSIcons';
import AiActionItems from '../../surfaces/shared/AiActionItems';
import AiAlertsControl from '../../surfaces/shared/AiAlertsControl';
import { splitItems, doneTimeline, getAgents, setBriefLevel, setDoctorLevel, DOCTOR_LEVELS } from '../../lib/aiActions';

const invoke = () => (supabase ? (name, opts) => supabase.functions.invoke(name, opts) : null);
const mono = { fontFamily: 'var(--font-mono)' };
const hhmm = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

const CSS = `
@keyframes svAiPulse{0%{box-shadow:0 0 0 0 rgba(21,194,106,.5)}70%{box-shadow:0 0 0 8px rgba(21,194,106,0)}100%{box-shadow:0 0 0 0 rgba(21,194,106,0)}}
.sv-ai-dot{width:8px;height:8px;border-radius:50%;background:var(--grn);animation:svAiPulse 2.2s infinite;flex-shrink:0}
.sv-ai-grid{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:18px;align-items:start}
@media (max-width:980px){.sv-ai-grid{grid-template-columns:1fr}}
@media (prefers-reduced-motion:reduce){.sv-ai-dot{animation:none}}
`;

const panel = { padding: 16, borderRadius: 14, border: '1px solid var(--bdr)', background: 'var(--bg2)' };
const h3 = { fontSize: 14, fontWeight: 800, color: 'var(--t1)', margin: 0 };

function Head({ icon, title, count, right }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
      <Icon name={icon} size={16} style={{ color: 'var(--acc)' }} />
      <h3 style={h3}>{title}</h3>
      {count > 0 && <span style={{ ...mono, fontSize: 11, fontWeight: 800, padding: '2px 8px', borderRadius: 99, background: 'var(--red-d)', color: 'var(--red)' }}>{count}</span>}
      <span style={{ marginLeft: 'auto' }}>{right}</span>
    </div>
  );
}

/** The bell in the Back Office top bar: how many things wait for a Yes or No, from every page. */
export function AiBell({ source, onOpen }) {
  if (!source || source.needsUpdate) return null;
  const n = splitItems(source.items).waiting.length;
  return (
    <button type="button" onClick={onOpen} title="AI Manager" aria-label={n ? `AI Manager, ${n} waiting` : 'AI Manager'}
      style={{ position: 'relative', width: 34, height: 34, borderRadius: 10, border: '1px solid var(--bdr)', background: 'transparent',
        color: n ? 'var(--acc)' : 'var(--t3)', cursor: 'pointer', display: 'grid', placeItems: 'center', fontFamily: 'inherit' }}>
      <Icon name="sparkles" size={17} />
      {n > 0 && (
        <span style={{ position: 'absolute', top: -5, right: -5, minWidth: 18, height: 18, padding: '0 5px', borderRadius: 9, background: 'var(--red)', color: '#fff',
          fontSize: 10.5, fontWeight: 800, display: 'grid', placeItems: 'center', lineHeight: 1 }}>{n > 99 ? '99+' : n}</span>
      )}
    </button>
  );
}

/**
 * The dashboard strip. One line when nothing needs you; the first thing that does, with Yes and No,
 * when something does. Never pushes the sales far down the page.
 */
export function AiManagerStrip({ source, onOpen }) {
  if (!source || source.needsUpdate || (source.loading && !source.items.length)) return null;
  if (source.error && !source.items.length) return null;
  const { waiting } = splitItems(source.items);
  const done = doneTimeline(source.items).filter((d) => d.status === 'done').length;
  const quiet = !waiting.length;
  return (
    <div style={{ ...panel, padding: quiet ? '10px 14px' : 14, marginBottom: 16, borderColor: quiet ? 'var(--bdr)' : 'var(--acc-b)' }}>
      <style>{CSS}</style>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <span className="sv-ai-dot" aria-hidden />
        <span style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--t1)' }}>AI Manager</span>
        <span style={{ fontSize: 13, color: 'var(--t3)' }}>
          {quiet
            ? `Nothing needs you.${done ? ` ${done} thing${done === 1 ? '' : 's'} done today.` : ''}`
            : `${waiting.length} thing${waiting.length === 1 ? ' needs' : 's need'} you`}
        </span>
        <button type="button" className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }} onClick={onOpen}>
          {quiet ? 'Open' : waiting.length > 1 ? `See all ${waiting.length}` : 'Open'}
        </button>
      </div>
      {!quiet && (
        <div style={{ marginTop: 8 }}>
          <AiActionItems source={source} variant="office" showVenue showBrief={false} hideHead limit={1} showAnswered={false} />
        </div>
      )}
    </div>
  );
}

function Briefs({ briefs }) {
  if (!briefs?.length) {
    return <div style={{ fontSize: 12.5, color: 'var(--t3)' }}>Written each morning, between 6am and 11am, for every venue with sales yesterday.</div>;
  }
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {briefs.map((b) => (
        <div key={b.id}>
          <div style={{ fontSize: 12, fontWeight: 800, color: 'var(--t2)' }}>{b.venue}<span style={{ color: 'var(--t3)', fontWeight: 600 }}> · how {b.report_day} went</span></div>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18, display: 'grid', gap: 4 }}>
            {(b.bullets || []).map((x, i) => <li key={i} style={{ fontSize: 13, lineHeight: 1.45, color: 'var(--t2)' }}>{x.text}</li>)}
          </ul>
        </div>
      ))}
    </div>
  );
}

const TONE = { done: { bg: 'var(--grn-d)', fg: 'var(--grn)', icon: 'check' }, failed: { bg: 'var(--red-d)', fg: 'var(--red)', icon: 'warn' }, quiet: { bg: 'var(--bg3)', fg: 'var(--t3)', icon: 'clock' } };

function Timeline({ items }) {
  const rows = doneTimeline(items);
  if (!rows.length) return <div style={{ fontSize: 12.5, color: 'var(--t3)' }}>Nothing yet today. Every Yes, No and fix shows here, with who said so.</div>;
  return (
    <div style={{ display: 'grid' }}>
      {rows.slice(0, 12).map((r) => {
        const t = TONE[r.tone];
        return (
          <div key={r.id} style={{ display: 'grid', gridTemplateColumns: '64px 22px minmax(0,1fr)', gap: 8, padding: '7px 0', alignItems: 'start' }}>
            <span style={{ ...mono, fontSize: 11.5, color: 'var(--t3)', paddingTop: 3, whiteSpace: 'nowrap' }}>{hhmm(r.at)}</span>
            <span style={{ width: 22, height: 22, borderRadius: 7, display: 'grid', placeItems: 'center', background: t.bg, color: t.fg }}><Icon name={t.icon} size={13} /></span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, color: 'var(--t1)', lineHeight: 1.35 }}>{r.title}</div>
              <div style={{ fontSize: 11.5, color: 'var(--t3)' }}>{[r.venue, r.who, r.words].filter(Boolean).join(' · ')}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

const COMING = [];
// The On/Off agents and the server name of each (5.12.235 shift, 5.12.236 the rest).
const OPS_KEYS = { shift: 'shift_manager', stock: 'stock_watch', customers: 'customer_care', money: 'cards_cash' };

function Agents({ devices }) {
  const [s, setS] = useState({ loading: true, doctor: null, brief: null, mayChange: false, error: '' });
  const [saving, setSaving] = useState('');
  useEffect(() => {
    let live = true;
    getAgents(invoke()).then((r) => { if (live) setS(r.ok ? { loading: false, doctor: r.doctor, brief: r.brief, shift: r.shift, stock: r.stock, customers: r.customers, money: r.money, mayChange: r.mayChange, error: '' } : { loading: false, doctor: null, brief: null, shift: null, mayChange: false, error: r.error }); });
    return () => { live = false; };
  }, []);
  const save = async (agent, level) => {
    if (saving || !s.mayChange) return;
    setSaving(agent);
    const r = agent === 'brief' ? await setBriefLevel(invoke(), level) : OPS_KEYS[agent] ? await setBriefLevel(invoke(), level, OPS_KEYS[agent]) : await setDoctorLevel(invoke(), level);
    setSaving('');
    setS((p) => (r.ok ? { ...p, [agent]: r.level, error: '' } : { ...p, error: r.error }));
  };
  const lastLook = (devices || []).map((d) => Date.parse(d.last_run_at || '')).filter(Number.isFinite).sort((a, b) => b - a)[0];
  const seg = (agent, options, value) => (
    <div role="group" style={{ display: 'inline-flex', border: '1px solid var(--bdr)', borderRadius: 9, overflow: 'hidden' }}>
      {options.map(([level, label]) => (
        <button key={level} type="button" aria-pressed={value === level} disabled={!s.mayChange || saving === agent} onClick={() => save(agent, level)}
          style={{ border: 'none', padding: '5px 10px', fontSize: 12, fontWeight: 700, fontFamily: 'inherit', cursor: s.mayChange ? 'pointer' : 'default',
            background: value === level ? 'var(--t1)' : 'transparent', color: value === level ? 'var(--bg)' : 'var(--t2)' }}>{label}</button>
      ))}
    </div>
  );
  const row = (icon, name, words, on, control) => (
    <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '10px 0', borderTop: '1px solid var(--bdr)', flexWrap: 'wrap' }}>
      <Icon name={icon} size={16} style={{ color: on ? 'var(--acc)' : 'var(--t4)', marginTop: 2 }} />
      <div style={{ flex: '1 1 160px', minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          {on ? <span className="sv-ai-dot" aria-hidden /> : <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: 'var(--t4)' }} />}
          <span style={{ fontSize: 13.5, fontWeight: 800, color: 'var(--t1)' }}>{name}</span>
        </div>
        <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 2 }}>{words}</div>
      </div>
      {control}
    </div>
  );
  if (s.loading) return <div style={{ fontSize: 12.5, color: 'var(--t3)' }}>Loading…</div>;
  const doc = DOCTOR_LEVELS.find((l) => l.level === s.doctor);
  return (
    <div>
      {row('sunrise', 'Morning brief', s.brief === 'off' ? 'Off. No brief is written.' : 'Writes how yesterday went for each venue, each morning, and suggests what to do.', s.brief !== 'off',
        seg('brief', [['suggest', 'On'], ['off', 'Off']], s.brief))}
      {row('print', 'Device doctor', `${doc ? doc.words : ''}${lastLook && s.doctor !== 'off' ? ` Last check ${hhmm(lastLook)}.` : ''}`, s.doctor !== 'off',
        seg('doctor', DOCTOR_LEVELS.map((l) => [l.level, l.label]), s.doctor))}
      {row('team', 'Shift manager', s.shift === 'off' ? 'Off. No shows and clock outs are not watched.' : 'Watches the rota all day: no shows (who is free to cover), people still clocked in after their shift, breaks due. Asks before it changes anything.', s.shift !== 'off',
        seg('shift', [['suggest', 'On'], ['off', 'Off']], s.shift))}
      {row('inventory', 'Stock', s.stock === 'off' ? 'Off. Prices and waste are not watched.' : 'Tells you when a supplier puts prices up on an invoice, and when waste is well above a normal week.', s.stock !== 'off',
        seg('stock', [['suggest', 'On'], ['off', 'Off']], s.stock))}
      {row('star', 'Customers', s.customers === 'off' ? 'Off. Reviews and big bookings are not watched.' : 'Tells you about bad reviews with no reply yet, and parties of 8 or more today or tomorrow.', s.customers !== 'off',
        seg('customers', [['suggest', 'On'], ['off', 'Off']], s.customers))}
      {row('card', 'Cards and cash', s.money === 'off' ? 'Off. Card readers and cash ups are not watched.' : 'Tells you straight away when a card was charged but is not on a check, or a reader keeps failing, and when a drawer was not cashed up.', s.money !== 'off',
        seg('money', [['suggest', 'On'], ['off', 'Off']], s.money))}
      {COMING.map(([icon, name, words]) => row(icon, name, words, false,
        <span style={{ ...mono, fontSize: 10.5, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--t3)', padding: '4px 8px', borderRadius: 6, background: 'var(--bg3)' }}>Next release</span>))}
      {!s.mayChange && <div style={{ fontSize: 11.5, color: 'var(--t3)', marginTop: 6 }}>An owner or admin can turn agents on or off.</div>}
      {s.error && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 6 }}>{s.error}</div>}
    </div>
  );
}

/** The full AI Manager screen (sidebar: AI Manager). */
export default function AiManager({ source, canOpen, setSection }) {
  const { waiting } = splitItems(source?.items);
  const venues = new Set((source?.items || []).map((i) => i.location_id).concat((source?.briefs || []).map((b) => b.location_id)).filter(Boolean)).size;
  const mayAsk = typeof canOpen === 'function' ? canOpen('ai') : true;
  if (source?.needsUpdate) {
    return <div style={{ padding: 24, color: 'var(--t3)', fontSize: 13 }}>The AI Manager needs the database update 20270109a before it can start.</div>;
  }
  return (
    <div style={{ padding: '18px 24px 40px', overflowY: 'auto', height: '100%', boxSizing: 'border-box' }}>
      <style>{CSS}</style>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 16 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <span className="sv-ai-dot" aria-hidden />
            <span style={{ ...mono, fontSize: 11, letterSpacing: '.12em', textTransform: 'uppercase', color: 'var(--grn)' }}>Working</span>
          </div>
          <div style={{ fontSize: 13, color: 'var(--t3)', marginTop: 4 }}>
            The AI checks your {venues > 1 ? `${venues} venues` : 'venue'} all day and asks before it changes anything.
          </div>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: 8 }}>
          <button type="button" className="btn btn-ghost btn-sm" onClick={source?.load}><Icon name="refresh" size={14} /> Check now</button>
          {mayAsk && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSection('ai')}>History and AI impact</button>}
        </div>
      </div>

      <div className="sv-ai-grid">
        <div style={{ display: 'grid', gap: 18, minWidth: 0 }}>
          <section style={panel} aria-label="Needs you">
            <Head icon="checkSquare" title="Needs you" count={waiting.length} right={<span style={{ fontSize: 11.5, color: 'var(--t3)' }}>Nothing happens unless you say Yes</span>} />
            {source?.error && !source.items.length
              ? <div style={{ fontSize: 12.5, color: 'var(--red)' }}>{source.error}</div>
              : <AiActionItems source={source} variant="office" showVenue showBrief={false} hideHead showAnswered={false} emptyWords="Nothing needs you. The AI will ask here when something does." />}
          </section>
          <section style={panel} aria-label="Morning brief">
            <Head icon="sunrise" title="Morning brief" />
            <Briefs briefs={source?.briefs} />
          </section>
        </div>
        <div style={{ display: 'grid', gap: 18, minWidth: 0 }}>
          <section style={panel} aria-label="Done by AI">
            <Head icon="clock" title="Done by AI, last 24 hours" />
            <Timeline items={source?.items} />
          </section>
          <section style={panel} aria-label="AI agents">
            <Head icon="sparkles" title="AI agents" />
            <Agents devices={source?.devices} />
          </section>
          {/* 5.12.234: alerts on this computer (AI Manager release 2) */}
          <section style={panel} aria-label="Alerts">
            <AiAlertsControl where="computer" />
          </section>
          {mayAsk && (
            <section style={panel} aria-label="Ask AI">
              <Head icon="chat" title="Ask AI" />
              <div style={{ fontSize: 12.5, color: 'var(--t3)', marginBottom: 10 }}>Ask about any venue and any day: sales, labour, best sellers, who was on.</div>
              <button type="button" className="btn btn-primary btn-sm" onClick={() => setSection('ai')}>Ask AI</button>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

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
import { splitItems, doneTimeline, getAgents, setBriefLevel, setDoctorLevel, decideAiAction, DOCTOR_LEVELS } from '../../lib/aiActions';
import { helloLine, lanes, waitingWords, agentName, buttonWords, yesDoes, OPEN_SECTIONS, ringOf } from '../../lib/aiManagerView';
import { activeText, activeUsWords, activeWordsIn } from '../../lib/venueWords.js';
import { localeDateString, localeTimeString } from '../../lib/venueDates.js';   // 5.12.311: UK and US words

const invoke = () => (supabase ? (name, opts) => supabase.functions.invoke(name, opts) : null);
const mono = { fontFamily: 'var(--font-mono)' };
const hhmm = (ms) => (activeUsWords() ? localeTimeString(new Date(ms), { hour: 'numeric', minute: '2-digit' }) : new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));

const CSS = `
@keyframes svAiPulse{0%{box-shadow:0 0 0 0 rgba(21,194,106,.5)}70%{box-shadow:0 0 0 8px rgba(21,194,106,0)}100%{box-shadow:0 0 0 0 rgba(21,194,106,0)}}
.sv-ai-dot{width:8px;height:8px;border-radius:50%;background:var(--grn);animation:svAiPulse 2.2s infinite;flex-shrink:0}
.sv-ai-grid{display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:18px;align-items:start}
@media (max-width:980px){.sv-ai-grid{grid-template-columns:1fr}}
@media (prefers-reduced-motion:reduce){.sv-ai-dot{animation:none}}
`;


// 5.12.237: Design Language v1 for this page only (one page at a time, Peter reviews each). 17px
// to read, nothing under 15px, 48px buttons (56 for Do now), red do now, amber today, green done,
// violet AI. Colours come from the theme, so light and dark both work.
const PAGE_CSS = `
.aim{font-size:17px;line-height:1.5;color:var(--t1);padding-bottom:48px!important}
.aim-cols{display:grid;grid-template-columns:minmax(0,1.7fr) minmax(360px,1fr);gap:28px;align-items:start}
@media (max-width:1100px){.aim-cols{grid-template-columns:1fr}}
.aim-main{display:grid;gap:26px;min-width:0;align-content:start}
.aim-side{display:grid;gap:22px;min-width:0;align-content:start}
.aim h2,.aim h3,.aim h4{margin:0;text-wrap:balance}
.aim-hello{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:24px;align-items:center;padding:26px 28px;border-radius:20px;border:1px solid var(--bdr);
  background:radial-gradient(120% 140% at 0% 0%,var(--grn-d),transparent 60%),var(--bg2);margin-bottom:24px}
@media (max-width:760px){.aim-hello{grid-template-columns:1fr}}
.aim-when{display:flex;align-items:center;gap:8px;font-family:var(--font-mono);font-size:15px;letter-spacing:.06em;color:var(--grn)}
.aim-h1{margin:8px 0 6px!important;font-size:clamp(28px,3.2vw,38px);line-height:1.12;letter-spacing:-.02em;font-weight:700}
.aim-h1 em{font-style:normal}
.aim-red{color:var(--red)} .aim-green{color:var(--grn)}
.aim-sub{margin:0;font-size:18px;color:var(--t2)}
.aim-wins{display:flex;gap:10px;flex-wrap:wrap;margin-top:14px}
.aim-win{display:inline-flex;align-items:center;gap:8px;padding:8px 14px;border-radius:99px;background:var(--bg);border:1px solid var(--bdr);font-size:15px;font-weight:600}
.aim-win i{width:10px;height:10px;border-radius:50%;background:var(--grn);display:inline-block}
.aim-ring{width:132px;height:132px;position:relative;display:grid;place-items:center}
.aim-ring svg{position:absolute;inset:0}
.aim-ring b{font-size:32px;line-height:1;display:block;text-align:center}
.aim-ring span{font-size:15px;color:var(--t3);display:block;text-align:center}
.aim-b{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 22px;border-radius:12px;font:inherit;font-size:17px;font-weight:700;
  border:2px solid transparent;cursor:pointer;transition:transform .08s ease,box-shadow .15s ease,border-color .15s}
.aim-b:active{transform:translateY(1px)}
.aim-b:disabled{opacity:.6;cursor:default}
.aim-b:focus-visible{outline:3px solid var(--grn);outline-offset:2px}
.aim-b-lg{min-height:56px;padding:0 26px;font-size:18px}
.aim-b-go{background:var(--grn);color:#06130C;box-shadow:0 2px 0 rgba(0,0,0,.18),0 6px 16px rgba(21,194,106,.25)}
.aim-b-go:hover:not(:disabled){box-shadow:0 2px 0 rgba(0,0,0,.18),0 8px 22px rgba(21,194,106,.4)}
.aim-b-out{background:var(--bg);color:var(--t1);border-color:var(--bdr2);box-shadow:0 2px 0 rgba(0,0,0,.08)}
.aim-b-out:hover:not(:disabled){border-color:var(--t2)}
.aim-b-ai{background:var(--uv,#7C5CFF);color:#fff;box-shadow:0 2px 0 rgba(0,0,0,.18)}
.aim-b-quiet{background:transparent;color:var(--t2);text-decoration:underline;text-underline-offset:4px;padding:0 10px}
.aim-acts{display:flex;gap:10px;flex-wrap:wrap;align-items:center}
.aim-lane{display:grid;gap:14px}
.aim-lane-h{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
.aim-lane-h h3{font-size:21px;font-weight:700}
.aim-tag{font-size:15px;font-weight:700;padding:4px 12px;border-radius:99px}
.aim-tag-now{background:var(--red-d);color:var(--red)} .aim-tag-soon{background:rgba(245,166,35,.16);color:var(--orn)}
.aim-task{background:var(--bg2);border:1px solid var(--bdr);border-radius:18px;padding:20px 22px;display:grid;gap:10px;box-shadow:0 1px 2px rgba(0,0,0,.06),0 10px 28px rgba(0,0,0,.06);transition:opacity .4s,transform .4s}
.aim-now{border:2px solid var(--red)}
.aim-soon{border-left:6px solid var(--orn)}
.aim-gone{opacity:0;transform:translateX(40px) scale(.98)}
.aim-meta{display:flex;gap:12px;flex-wrap:wrap;align-items:center;font-size:15px;color:var(--t3)}
.aim-meta b{color:var(--uv,#7C5CFF)}
.aim-title{font-size:21px;line-height:1.25;font-weight:700}
.aim-now .aim-title{font-size:23px}
.aim-why{margin:0;font-size:17px;color:var(--t2)}
.aim-lines{margin:0;padding-left:20px;font-size:16px;color:var(--t2);display:grid;gap:2px}
.aim-does{font-size:16px;color:var(--t2);background:var(--bg3);border-radius:12px;padding:10px 14px}
.aim-small{font-size:15px;color:var(--t3)}
.aim-err{font-size:16px;color:var(--red)}
.aim-toast{display:flex;align-items:center;gap:10px;padding:14px 18px;border-radius:14px;background:var(--grn-d);border:1px solid var(--grn);font-weight:700;font-size:17px;margin-bottom:18px}
.aim-toast-quiet{background:var(--bg3);border-color:var(--bdr)}
.aim-clear{display:grid;place-items:center;text-align:center;gap:10px;padding:40px 20px;border-radius:20px;border:1px solid var(--bdr);
  background:radial-gradient(80% 120% at 50% 0%,var(--grn-d),transparent 70%),var(--bg2)}
.aim-clear h3{font-size:30px} .aim-clear p{margin:0;color:var(--t2);font-size:18px}
.aim-big{width:88px;height:88px;border-radius:50%;background:var(--grn);color:#06130C;display:grid;place-items:center;animation:aimPop .5s cubic-bezier(.2,1.4,.4,1)}
@keyframes aimPop{from{transform:scale(.4);opacity:0}to{transform:none;opacity:1}}
.aim-card{background:var(--bg2);border:1px solid var(--bdr);border-radius:18px;padding:20px 22px;display:grid;gap:12px;align-content:start}
.aim-card > h3{font-size:20px;font-weight:700}
.aim-agents{display:grid;grid-template-columns:1fr}
@media (max-width:1100px) and (min-width:760px){.aim-agents{grid-template-columns:repeat(2,minmax(0,1fr));column-gap:28px}}
.aim-agent{display:flex;gap:12px;align-items:center;padding:14px 0;border-top:1px solid var(--bdr);flex-wrap:wrap}
.aim-seg{display:inline-flex;border:2px solid var(--bdr2);border-radius:12px;overflow:hidden}
.aim-seg button{border:none;min-height:44px;padding:0 16px;font:inherit;font-size:15px;font-weight:700;cursor:pointer;background:transparent;color:var(--t2)}
.aim-seg button[aria-pressed="true"]{background:var(--t1);color:var(--bg)}
.aim-seg button:disabled{cursor:default}
@media (prefers-reduced-motion:reduce){.aim-task,.aim-big{transition:none;animation:none}}
`;

const panel = { padding: 16, borderRadius: 14, border: '1px solid var(--bdr)', background: 'var(--bg2)' };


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
    <div style={{ ...panel, padding: quiet ? '12px 18px' : '16px 20px', marginBottom: 20, borderRadius: 18, border: quiet ? '1px solid var(--bdr)' : '2px solid var(--uv, #7C5CFF)' }}>
      <style>{CSS}</style>
      {/* 5.12.239: new look (17px words, 48px button) for the Overview page */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <span className="sv-ai-dot" aria-hidden />
        <span style={{ fontSize: 17, fontWeight: 800, color: 'var(--uv, #7C5CFF)' }}>AI Manager</span>
        <span style={{ fontSize: 17, color: quiet ? 'var(--t2)' : 'var(--t1)', fontWeight: quiet ? 500 : 700 }}>
          {quiet
            ? `Nothing needs you.${done ? ` ${done} thing${done === 1 ? '' : 's'} done today.` : ''}`
            : `${waiting.length} thing${waiting.length === 1 ? ' needs' : 's need'} you`}
        </span>
        <button type="button" onClick={onOpen}
          style={{ marginLeft: 'auto', minHeight: 48, padding: '0 20px', borderRadius: 12, font: 'inherit', fontSize: 17, fontWeight: 700, cursor: 'pointer',
            border: quiet ? '2px solid var(--bdr2)' : '2px solid transparent', background: quiet ? 'var(--bg)' : 'var(--uv, #7C5CFF)', color: quiet ? 'var(--t1)' : '#fff' }}>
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
    return <div style={{ fontSize: 16, color: 'var(--t3)' }}>Written each morning, between 6am and 11am, for every venue with sales yesterday.</div>;
  }
  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {briefs.map((b) => (
        <div key={b.id}>
          <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--t1)' }}>{b.venue}<span style={{ color: 'var(--t3)', fontWeight: 500 }}> · how {b.report_day} went</span></div>
          <ul style={{ margin: '6px 0 0', paddingLeft: 18, display: 'grid', gap: 4 }}>
            {(b.bullets || []).map((x, i) => <li key={i} style={{ fontSize: 17, lineHeight: 1.5, color: 'var(--t2)' }}>{x.text}</li>)}
          </ul>
        </div>
      ))}
    </div>
  );
}

const TONE = { done: { bg: 'var(--grn-d)', fg: 'var(--grn)', icon: 'check' }, failed: { bg: 'var(--red-d)', fg: 'var(--red)', icon: 'warn' }, quiet: { bg: 'var(--bg3)', fg: 'var(--t3)', icon: 'clock' } };

function Timeline({ items }) {
  const rows = doneTimeline(items);
  if (!rows.length) return <div style={{ fontSize: 16, color: 'var(--t3)' }}>Nothing yet today. Every Yes, No and fix shows here, with who said so.</div>;
  return (
    <div style={{ display: 'grid' }}>
      {rows.slice(0, 12).map((r) => {
        const t = TONE[r.tone];
        return (
          <div key={r.id} style={{ display: 'grid', gridTemplateColumns: '64px 28px minmax(0,1fr)', gap: 10, padding: '10px 0', borderTop: '1px solid var(--bdr)', alignItems: 'start' }}>
            <span style={{ ...mono, fontSize: 15, color: 'var(--t3)', paddingTop: 2, whiteSpace: 'nowrap' }}>{hhmm(r.at)}</span>
            <span style={{ width: 28, height: 28, borderRadius: 9, display: 'grid', placeItems: 'center', background: t.bg, color: t.fg }}><Icon name={t.icon} size={16} /></span>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 17, color: 'var(--t1)', lineHeight: 1.35 }}>{r.title}</div>
              <div style={{ fontSize: 15, color: 'var(--t3)' }}>{[r.venue, r.who, r.words].filter(Boolean).join(' · ')}</div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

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
    <div role="group" aria-label="Switch" className="aim-seg">
      {options.map(([level, label]) => (
        <button key={level} type="button" aria-pressed={value === level} disabled={!s.mayChange || saving === agent} onClick={() => save(agent, level)}>{label}</button>
      ))}
    </div>
  );
  const row = (icon, name, words, on, control) => (
    <div className="aim-agent">
      <Icon name={icon} size={20} style={{ color: on ? 'var(--uv, #7C5CFF)' : 'var(--t4)' }} />
      <div style={{ flex: '1 1 200px', minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {on ? <span className="sv-ai-dot" aria-hidden /> : <span aria-hidden style={{ width: 8, height: 8, borderRadius: 4, background: 'var(--t4)' }} />}
          <span style={{ fontSize: 17, fontWeight: 700, color: 'var(--t1)' }}>{name}</span>
        </div>
        <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 2 }}>{words}</div>
      </div>
      {control}
    </div>
  );
  if (s.loading) return <div style={{ fontSize: 16, color: 'var(--t3)' }}>Loading…</div>;
  const doc = DOCTOR_LEVELS.find((l) => l.level === s.doctor);
  return (
    <div>
      <div className="aim-agents">
      {row('sunrise', 'Morning brief', s.brief === 'off' ? 'Off. No brief is written.' : 'Writes how yesterday went for each venue, each morning, and suggests what to do.', s.brief !== 'off',
        seg('brief', [['suggest', 'On'], ['off', 'Off']], s.brief))}
      {row('print', 'Device doctor', `${doc ? doc.words : ''}${lastLook && s.doctor !== 'off' ? ` Last check ${hhmm(lastLook)}.` : ''}`, s.doctor !== 'off',
        seg('doctor', DOCTOR_LEVELS.map((l) => [l.level, l.label]), s.doctor))}
      {row('team', 'Shift manager', s.shift === 'off' ? 'Off. No shows and clock outs are not watched.' : activeText('Watches the [[rota]] all day: no shows (who is free to cover), people still clocked in after their shift, breaks due. Asks before it changes anything.'), s.shift !== 'off',
        seg('shift', [['suggest', 'On'], ['off', 'Off']], s.shift))}
      {row('inventory', 'Stock', s.stock === 'off' ? 'Off. Prices and waste are not watched.' : 'Tells you when a supplier puts prices up on an invoice, and when waste is well above a normal week.', s.stock !== 'off',
        seg('stock', [['suggest', 'On'], ['off', 'Off']], s.stock))}
      {row('star', 'Customers', s.customers === 'off' ? 'Off. Reviews and big bookings are not watched.' : 'Tells you about bad reviews with no reply yet, and parties of 8 or more today or tomorrow.', s.customers !== 'off',
        seg('customers', [['suggest', 'On'], ['off', 'Off']], s.customers))}
      {row('card', 'Cards and cash', s.money === 'off' ? 'Off. Card readers and cash ups are not watched.' : 'Tells you straight away when a card was charged but is not on a check, or a reader keeps failing, and when a drawer was not cashed up.', s.money !== 'off',
        seg('money', [['suggest', 'On'], ['off', 'Off']], s.money))}
      </div>
      {!s.mayChange && <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 6 }}>An owner or admin can turn agents on or off.</div>}
      {s.error && <div style={{ fontSize: 16, color: 'var(--red)', marginTop: 6 }}>{s.error}</div>}
    </div>
  );
}

/** The full AI Manager screen (sidebar: AI Manager). 5.12.237: Design Language v1, the page Peter voted Yes on. */
export default function AiManager({ source, canOpen, setSection, userName }) {
  const { waiting } = splitItems(source?.items);
  const [gone, setGone] = useState({});         // id -> 'yes' | 'no' while the card slides away
  const [toast, setToast] = useState(null);     // { ok, text }
  const [busy, setBusy] = useState({});
  const [errs, setErrs] = useState({});
  const now = new Date();
  const mayAsk = typeof canOpen === 'function' ? canOpen('ai') : true;
  const mayOpen = (sec) => (typeof canOpen === 'function' ? canOpen(sec) : true);
  if (source?.needsUpdate) {
    return <div style={{ padding: 24, color: 'var(--t3)', fontSize: 17 }}>The AI Manager needs the database update 20270109a before it can start.</div>;
  }
  const shown = waiting.filter((i) => !gone[i.id] || gone[i.id] === 'leaving');
  const { now: doNow, today } = lanes(shown);
  const doneToday = doneTimeline(source?.items).filter((d) => d.status === 'done').length;
  const ring = ringOf(doneToday, waiting.length);
  const hello = helloLine({ hour: now.getHours(), userName, waiting: waiting.length });
  const devices = source?.devices || [];
  const printers = devices.reduce((n, d) => n + (Number(d?.summary?.printers) || 0), 0);
  const printersDown = devices.reduce((n, d) => n + (Number(d?.summary?.printers_down) || 0), 0);
  const wins = [];
  if (doneToday) wins.push(`${doneToday} job${doneToday === 1 ? '' : 's'} done for you today`);
  if (printers && !printersDown) wins.push(`All ${printers} printer${printers === 1 ? '' : 's'} answering`);
  if ((source?.briefs || []).length) wins.push(`Morning brief ready for ${source.briefs.length} venue${source.briefs.length === 1 ? '' : 's'}`);

  const decide = async (item, decision) => {
    if (busy[item.id]) return;
    setBusy((b) => ({ ...b, [item.id]: true })); setErrs((e) => ({ ...e, [item.id]: '' }));
    const r = await decideAiAction(invoke(), { id: item.id, decision, opsLocationId: item.location_id });
    setBusy((b) => ({ ...b, [item.id]: false }));
    if (!r.ok) {
      setErrs((e) => ({ ...e, [item.id]: r.error }));
      if (/already answered|expired/i.test(r.error)) source?.load?.();
      return;
    }
    setGone((g) => ({ ...g, [item.id]: 'leaving' }));
    const ok = decision === 'yes' && r.item?.status !== 'failed';
    setToast({ ok, text: decision === 'no' ? 'Left for you. Nothing was changed.' : (r.item?.result_words || (item.is_write ? 'Done.' : 'Noted.')) });
    setTimeout(() => { setGone((g) => ({ ...g, [item.id]: 'gone' })); source?.replace?.(r.item); }, 420);
    setTimeout(() => setToast(null), 4000);
  };

  const card = (it, lane) => {
    const w = buttonWords(it);
    const does = yesDoes(it);
    const open = OPEN_SECTIONS[it.open];
    return (
      <article key={it.id} className={`aim-task aim-${lane}${gone[it.id] === 'leaving' ? ' aim-gone' : ''}`}>
        <div className="aim-meta"><b>{agentName(it.agent)}</b>{it.venue && <span>{it.venue}</span>}<span>{waitingWords(it.created_at)}</span></div>
        <h4 className="aim-title">{it.title}</h4>
        {it.why && <p className="aim-why">{it.why}</p>}
        {it.lines?.length > 0 && <ul className="aim-lines">{it.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
        {does && <div className="aim-does">{does}</div>}
        {it.can_decide ? (
          <div className="aim-acts">
            <button type="button" className={`aim-b aim-b-go${lane === 'now' ? ' aim-b-lg' : ''}`} disabled={!!busy[it.id]} onClick={() => decide(it, 'yes')}>{busy[it.id] ? 'Working…' : w.yes}</button>
            <button type="button" className={`aim-b aim-b-out${lane === 'now' ? ' aim-b-lg' : ''}`} disabled={!!busy[it.id]} onClick={() => decide(it, 'no')}>{w.no}</button>
            {open && mayOpen(open.section) && <button type="button" className="aim-b aim-b-quiet" onClick={() => setSection(open.section)}>{activeWordsIn(open.label, ['rota'])}</button>}
          </div>
        ) : (
          <div className="aim-small">A manager decides this one.</div>
        )}
        {errs[it.id] && <div className="aim-err">{errs[it.id]}</div>}
      </article>
    );
  };

  return (
    <div className="aim bo-wide">
      <style>{CSS}{PAGE_CSS}</style>

      <section className="aim-hello" aria-label="Today">
        <div style={{ minWidth: 0 }}>
          <div className="aim-when"><span className="sv-ai-dot" aria-hidden /> {localeDateString(now, { weekday: 'long', day: 'numeric', month: 'long' })} · {hhmm(now.getTime())}</div>
          <h2 className="aim-h1">{hello.hi} <em className={waiting.length ? 'aim-red' : 'aim-green'}>{hello.need}</em></h2>
          <p className="aim-sub">
            {waiting.length ? 'Everything else is running. ' : 'Nothing needs you. '}
            The AI checks your venues all day and asks before it changes anything.
          </p>
          {wins.length > 0 && <div className="aim-wins">{wins.map((w) => <span key={w} className="aim-win"><i aria-hidden />{w}</span>)}</div>}
          <div className="aim-acts" style={{ marginTop: 18 }}>
            {mayAsk && <button type="button" className="aim-b aim-b-ai" onClick={() => setSection('ai')}><Icon name="sparkles" size={18} /> Ask AI</button>}
            <button type="button" className="aim-b aim-b-out" onClick={source?.load}><Icon name="refresh" size={18} /> Check now</button>
          </div>
        </div>
        <div className="aim-ring" aria-label={`${ring.done} of ${ring.total} jobs done today`}>
          <svg viewBox="0 0 132 132" aria-hidden><circle cx="66" cy="66" r="56" fill="none" stroke="var(--bdr)" strokeWidth="12" />
            <circle cx="66" cy="66" r="56" fill="none" stroke="var(--grn)" strokeWidth="12" strokeLinecap="round" strokeDasharray="352" strokeDashoffset={352 * (1 - ring.part)} transform="rotate(-90 66 66)" style={{ transition: 'stroke-dashoffset .5s' }} /></svg>
          <div><b>{ring.total ? `${ring.done}/${ring.total}` : '0'}</b><span>done today</span></div>
        </div>
      </section>

      <div className="aim-cols">
      <div className="aim-main">
      {toast && <div className={`aim-toast${toast.ok ? '' : ' aim-toast-quiet'}`} role="status">{toast.ok && <Icon name="check" size={18} />} {toast.text}</div>}
      {source?.error && !source.items?.length && <div className="aim-err" style={{ fontSize: 17 }}>{source.error}</div>}

      {source?.loading && !source.items?.length ? (
        <div className="aim-small" style={{ padding: '18px 0' }}>Loading…</div>
      ) : shown.length ? (
        <div style={{ display: 'grid', gap: 26 }}>
          {doNow.length > 0 && (
            <div className="aim-lane">
              <div className="aim-lane-h"><span className="aim-tag aim-tag-now">Do now</span><h3>Needs you in the next few minutes</h3></div>
              {doNow.map((it) => card(it, 'now'))}
            </div>
          )}
          {today.length > 0 && (
            <div className="aim-lane">
              <div className="aim-lane-h"><span className="aim-tag aim-tag-soon">Today</span><h3>When you have a minute</h3></div>
              {today.map((it) => card(it, 'soon'))}
            </div>
          )}
        </div>
      ) : !source?.error && (
        <section className="aim-clear" aria-label="All clear">
          <div className="aim-big"><Icon name="check" size={44} /></div>
          <h3>All clear. Nice work.</h3>
          <p>Nothing needs you. The AI keeps watching and will ask here when something does.</p>
        </section>
      )}

      </div>
      <aside className="aim-side" aria-label="What the AI did and who is on">
        <section className="aim-card" aria-label="Done for you">
          <h3>Done for you, last 24 hours</h3>
          <Timeline items={source?.items} />
        </section>
        <section className="aim-card" aria-label="Morning brief">
          <h3>Morning brief</h3>
          <Briefs briefs={source?.briefs} />
        </section>
        <section className="aim-card" aria-label="Your AI team">
          <h3>Your AI team</h3>
          <Agents devices={source?.devices} />
        </section>
        {/* 5.12.234: alerts on this computer (AI Manager release 2) */}
        <section className="aim-card" aria-label="Alerts">
          <AiAlertsControl where="computer" />
        </section>
      </aside>
      </div>
    </div>
  );
}

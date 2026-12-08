// src/surfaces/shared/AiActionItems.jsx
//
// 5.12.225: "Action items" and the morning brief, for the Manager app Home, the Owner app and Back
// Office (AI Assistant, Action items). The AI only suggests: each item has Yes and No, and only on
// Yes does the server carry it out, as the person who tapped (lib/aiActions.js, edge function
// ai-actions). A person who may not answer an item (a supervisor, for a write) sees it without the
// buttons. Icons, never emoji; UK English; no em or en dashes in anything shown.
//
// variant 'phone': the liquid glass skin both phone apps set (sv-glass, colour variables).
// variant 'office': Back Office cards. history: the answered items too (the audit log).

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { listAiActions, decideAiAction, splitItems, withItem, statusWords, topicIcon, devicesLine } from '../../lib/aiActions';
import { Icon } from '../../components/ServOSIcons';

const mono = { fontFamily: 'var(--font-mono)' };
const invoke = () => (supabase ? (name, opts) => supabase.functions.invoke(name, opts) : null);
const when = (iso) => {
  const d = new Date(iso || '');
  return Number.isFinite(d.getTime()) ? d.toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
};
const STATUS_TONE = { done: 'var(--grn)', failed: 'var(--red)', declined: 'var(--t3)', expired: 'var(--t3)', approved: 'var(--orn)', pending: 'var(--acc)' };

export function useActionItems({ opsLocationId = null, pin = null, history = false, skip = false, pollMs = 0 } = {}) {
  const [state, setState] = useState({ loading: true, items: [], briefs: [], devices: [], mayApprove: false, needsUpdate: false, error: '' });
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  const load = useCallback(async () => {
    if (skip) { setState((s) => ({ ...s, loading: false })); return; }
    const r = await listAiActions(invoke(), { opsLocationId, pin, history });
    if (!live.current) return;
    setState((s) => (r.ok ? { loading: false, items: r.items, briefs: r.briefs, devices: r.devices, mayApprove: r.mayApprove, needsUpdate: r.needsUpdate, error: '' } : { ...s, loading: false, error: r.error }));
  }, [opsLocationId, pin, history, skip]);
  useEffect(() => { load(); }, [load]);
  // 5.12.233: a screen that stays open (Back Office) checks again on its own, and on coming back.
  useEffect(() => {
    if (!pollMs || skip) return undefined;
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, pollMs);
    const onVis = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
  }, [load, pollMs, skip]);
  const replace = (item) => setState((s) => ({ ...s, items: withItem(s.items, item) }));
  return { ...state, load, replace };
}

/**
 * @param {{ opsLocationId?: string|null, pin?: string|null, showVenue?: boolean, variant?: 'phone'|'office', history?: boolean, showBrief?: boolean }} props
 */
export default function AiActionItems(props) {
  // 5.12.232: the Owner app loads the items once (its To do button needs the count) and hands them in.
  return props.source ? <ActionItemsView {...props} s={props.source} /> : <OwnLoad {...props} />;
}

function OwnLoad(props) {
  const s = useActionItems({ opsLocationId: props.opsLocationId, pin: props.pin, history: props.history });
  return <ActionItemsView {...props} s={s} />;
}

function ActionItemsView({ s, opsLocationId = null, pin = null, showVenue = false, variant = 'phone', history = false, showBrief = true, briefLast = false, hideHead = false, limit = 0, showAnswered = true, emptyWords = 'Nothing waiting for you.' }) {
  const [busy, setBusy] = useState({});      // id -> true while its answer is on its way
  const [errs, setErrs] = useState({});      // id -> words
  const office = variant === 'office';

  const decide = async (item, decision) => {
    if (busy[item.id]) return;
    setBusy((b) => ({ ...b, [item.id]: true })); setErrs((e) => ({ ...e, [item.id]: '' }));
    const r = await decideAiAction(invoke(), { id: item.id, decision, opsLocationId: opsLocationId || item.location_id, pin });
    setBusy((b) => ({ ...b, [item.id]: false }));
    if (r.ok) s.replace(r.item);
    else { setErrs((e) => ({ ...e, [item.id]: r.error })); if (/already answered|expired/i.test(r.error)) s.load(); }
  };

  const { waiting, answered } = splitItems(s.items);
  const card = office
    ? { padding: 16, borderRadius: 12, border: '1px solid var(--bdr)', background: 'var(--bg2)', marginBottom: 14 }
    : { padding: '16px 18px', borderRadius: 16, border: '1px solid var(--bdr)', marginTop: 12, color: 'var(--t1)' };
  const glass = office ? {} : { className: 'sv-glass' };
  const head = { display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 };
  const chip = { width: 32, height: 32, borderRadius: 9, display: 'grid', placeItems: 'center', background: 'var(--acc-d)', color: 'var(--acc)', flexShrink: 0 };

  if (s.needsUpdate) {
    return office ? <div style={card}><div style={{ fontSize: 12.5, color: 'var(--t3)' }}>Action items need a database update before they can start (20270109a).</div></div> : null;
  }

  const briefs = showBrief ? s.briefs : [];
  // 5.12.226: the Device doctor's last look, on the Manager app Home (one venue) only.
  const dev = !office && opsLocationId ? devicesLine((s.devices || []).find((d) => d.location_id === opsLocationId)) : null;
  const shownAnswered = !showAnswered ? [] : history ? answered : answered.slice(0, 5);
  const shownWaiting = limit > 0 ? waiting.slice(0, limit) : waiting;

  const briefCards = briefs.map((b) => (
        <div key={b.id} {...glass} style={card}>
          <div style={head}>
            <div style={chip}><Icon name="sunrise" size={17} /></div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 15, fontWeight: 800 }}>Morning brief{showVenue && b.venue ? `: ${b.venue}` : ''}</div>
              <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>How {b.report_day} went, written by AI</div>
            </div>
          </div>
          <ul style={{ margin: 0, paddingLeft: 18, display: 'grid', gap: 6 }}>
            {(b.bullets || []).map((x, i) => <li key={i} style={{ fontSize: 13, lineHeight: 1.45, color: 'var(--t2)' }}>{x.text}</li>)}
          </ul>
        </div>
  ));

  return (
    <>
      {!briefLast && briefCards}

      <div {...(office && hideHead ? {} : glass)} style={office && hideHead ? {} : card}>
        {!hideHead && <div style={head}>
          <div style={chip}><Icon name="checkSquare" size={17} /></div>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ fontSize: 15, fontWeight: 800 }}>Action items{waiting.length ? ` (${waiting.length})` : ''}</div>
            <div style={{ fontSize: 11.5, color: 'var(--t3)' }}>The AI suggests. Nothing happens unless you say Yes.</div>
          </div>
          <button type="button" onClick={s.load} title="Refresh" aria-label="Refresh action items"
            style={{ background: 'none', border: 'none', color: 'var(--t3)', cursor: 'pointer', padding: 6 }}><Icon name="refresh" size={16} /></button>
        </div>}

        {dev && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 10px', marginBottom: 8, borderRadius: 10, border: '1px solid var(--bdr)', fontSize: 12.5 }}>
            <Icon name={dev.tone === 'warn' ? 'warn' : 'print'} size={15} style={{ color: dev.tone === 'warn' ? 'var(--orn)' : 'var(--grn)' }} />
            <span style={{ fontWeight: 700, color: 'var(--t1)' }}>Devices</span>
            <span style={{ flex: 1, minWidth: 0, color: 'var(--t2)' }}>{dev.text}</span>
          </div>
        )}
        {s.loading && <div style={{ fontSize: 12.5, color: 'var(--t3)' }}>Loading…</div>}
        {!s.loading && s.error && <div style={{ fontSize: 12.5, color: 'var(--red)' }}>{s.error}</div>}
        {!s.loading && !s.error && !waiting.length && <div style={{ fontSize: 12.5, color: 'var(--t3)' }}>{emptyWords}</div>}

        {shownWaiting.map((it, i) => (
          <ItemRow key={it.id} it={it} flush={hideHead && i === 0} showVenue={showVenue} busy={!!busy[it.id]} err={errs[it.id]} onDecide={decide} office={office} />
        ))}

        {shownAnswered.length > 0 && (
          <div style={{ marginTop: 12, borderTop: '1px solid var(--bdr)', paddingTop: 10 }}>
            <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.08em', marginBottom: 6, ...mono }}>{history ? 'History' : 'Answered'}</div>
            {shownAnswered.map((it) => (
              <div key={it.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--bdr)', fontSize: 12.5 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
                  <span style={{ flex: 1, minWidth: 0, color: 'var(--t2)' }}>{showVenue && it.venue ? `${it.venue}: ` : ''}{it.title}</span>
                  <span style={{ fontWeight: 800, color: STATUS_TONE[it.status] || 'var(--t3)', whiteSpace: 'nowrap', ...mono }}>{statusWords(it.status)}</span>
                </div>
                <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 2 }}>
                  {it.result_words}{it.decided_by_name ? ` ${it.decided_by_name}, ${when(it.decided_at)}.` : ''}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      {briefLast && briefCards}
    </>
  );
}

function ItemRow({ it, showVenue, busy, err, onDecide, office, flush = false }) {
  const note = !it.is_write;
  const btn = (primary) => (office
    ? { className: `btn ${primary ? 'btn-primary' : 'btn-ghost'} btn-sm` }
    : { style: { flex: 1, minHeight: 44, borderRadius: 12, border: primary ? 'none' : '1px solid var(--bdr2)', background: primary ? 'var(--acc)' : 'transparent', color: primary ? 'var(--on-acc, #fff)' : 'var(--t1)', fontWeight: 800, fontSize: 14, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1, fontFamily: 'inherit' } });
  return (
    <div style={{ padding: flush ? '0 0 10px' : '10px 0', borderTop: flush ? 'none' : '1px solid var(--bdr)' }}>
      {showVenue && it.venue && <div style={{ fontSize: 10.5, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.07em', ...mono }}>{it.venue}</div>}
      <div style={{ display: 'flex', alignItems: 'flex-start', gap: 8, marginTop: 2 }}>
        {topicIcon(it.topic) && <Icon name={topicIcon(it.topic)} size={16} style={{ color: 'var(--acc)', marginTop: 1 }} />}
        <div style={{ flex: 1, minWidth: 0, fontSize: 13.5, fontWeight: 800, color: 'var(--t1)' }}>{it.title}</div>
      </div>
      {it.why && <div style={{ fontSize: 12.5, color: 'var(--t2)', marginTop: 3, lineHeight: 1.45 }}>{it.why}</div>}
      {it.lines?.length > 0 && (
        <ul style={{ margin: '6px 0 0', paddingLeft: 18, fontSize: 12, color: 'var(--t3)' }}>
          {it.lines.map((l, i) => <li key={i}>{l}</li>)}
        </ul>
      )}
      {it.can_decide ? (
        <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
          <button type="button" disabled={busy} onClick={() => onDecide(it, 'yes')} {...btn(true)}>{busy ? 'Working…' : note ? 'Got it' : 'Yes'}</button>
          <button type="button" disabled={busy} onClick={() => onDecide(it, 'no')} {...btn(false)}>{note ? 'Dismiss' : 'No'}</button>
        </div>
      ) : (
        <div style={{ fontSize: 11.5, color: 'var(--t3)', marginTop: 6 }}>A manager decides this one.</div>
      )}
      {err && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 6 }}>{err}</div>}
    </div>
  );
}

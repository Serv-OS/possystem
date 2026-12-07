// src/components/StatusDrawerDeviceDoctor.jsx
//
// 5.12.227: the Device doctor in the POS Status drawer (Peter: "the device doctor should be part of
// the POS under status so it can self heal and you can see that"). Shows, for this venue: the last
// check, each printer OK or not, UniFi read OK or its key refused (and where to fix it), network
// devices down, POS devices on an old version, and what the doctor fixed (by itself, or after a
// manager's Yes). "Check now" runs it for this venue (once a minute). Items waiting for a Yes (a
// reprint, keep the address fixed) have Yes and No here: each asks for a manager PIN
// (ManagerPinPrompt, as the POS Waste screen) and the server decides with it (ai-actions).
// Icons, never emoji; UK English; no em or en dashes; "POS", never the other word.

import { useCallback, useEffect, useRef, useState } from 'react';
import { supabase, getLocationId } from '../lib/supabase';
import { loadDoctorStatus, runDoctorCheck, waitingButtons, pinWords, headline } from '../lib/deviceDoctorStatus';
import { decideAiAction } from '../lib/aiActions';
import ManagerPinPrompt from './ManagerPinPrompt';
import { Icon } from './ServOSIcons';

const invoke = () => (supabase ? (name, opts) => supabase.functions.invoke(name, opts) : null);
const TONE = { ok: 'var(--grn)', warn: 'var(--orn, var(--acc))', bad: 'var(--red)', none: 'var(--t4)' };
const card = { padding: '10px 12px', background: 'var(--bg3)', borderRadius: 10, border: '1px solid var(--bdr)' };
const small = { fontSize: 10, color: 'var(--t4)' };
const btn = (primary) => ({ padding: '4px 10px', borderRadius: 7, cursor: 'pointer', fontFamily: 'inherit', fontSize: 10.5, fontWeight: 700, flexShrink: 0,
  background: primary ? 'var(--acc)' : 'var(--bg4)', border: primary ? 'none' : '1px solid var(--bdr)', color: primary ? '#0b0c10' : 'var(--t2)' });

export default function StatusDrawerDeviceDoctor() {
  const [loc, setLoc] = useState(null);
  const [s, setS] = useState({ loading: true, view: null, error: '', needsUpdate: false });
  const [check, setCheck] = useState({ busy: false, words: '' });
  const [ask, setAsk] = useState(null);         // { item, decision, error }
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const load = useCallback(async () => {
    const id = loc || await getLocationId().catch(() => null);
    if (!live.current) return;
    if (!id) { setS({ loading: false, view: null, error: 'This POS is not paired to a venue.', needsUpdate: false }); return; }
    if (!loc) setLoc(id);
    const r = await loadDoctorStatus(invoke(), { opsLocationId: id });
    if (!live.current) return;
    setS((p) => (r.ok ? { loading: false, view: r.view, error: '', needsUpdate: r.needsUpdate } : { ...p, loading: false, error: r.error }));
  }, [loc]);
  useEffect(() => { load(); }, [load]);

  const checkNow = async () => {
    if (check.busy || !loc) return;
    setCheck({ busy: true, words: '' });
    const r = await runDoctorCheck(invoke(), { opsLocationId: loc });
    if (!live.current) return;
    setCheck({ busy: false, words: r.ok ? (r.healed ? `Checked. Fixed ${r.healed} by itself.` : 'Checked just now.') : r.error });
    load();
  };

  const decide = async (pin) => {
    if (!ask || busy) return;
    setBusy(true);
    const r = await decideAiAction(invoke(), { id: ask.item.id, decision: ask.decision, opsLocationId: loc, pin });
    if (!live.current) return;
    setBusy(false);
    if (r.ok) { setAsk(null); load(); return; }
    if (/already answered|expired/i.test(r.error)) { setAsk(null); load(); return; }
    setAsk((a) => ({ ...a, error: r.error }));
  };

  if (s.loading) return <div style={{ ...small, fontSize: 11, padding: '4px 0' }}>Loading…</div>;
  if (s.needsUpdate) return <div style={{ ...small, fontSize: 11, padding: '4px 0' }}>The Device doctor needs a database update before it can start.</div>;
  const v = s.view;
  const head = headline(v);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* The last check and Check now */}
      <div style={{ ...card, display: 'flex', alignItems: 'center', gap: 10 }}>
        <span style={{ color: TONE[head.tone], flexShrink: 0 }}><Icon name={head.tone === 'ok' ? 'checkCircle' : head.tone === 'none' ? 'clock' : 'warn'} size={18} /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--t1)' }}>{head.text}</div>
          <div style={{ ...small, marginTop: 1 }}>{v?.last_words || 'Not checked yet.'}</div>
          {v?.level_words && <div style={{ ...small, marginTop: 1 }}>{v.level_words}</div>}
        </div>
        <button type="button" onClick={checkNow} disabled={check.busy || v?.level === 'off'} style={{ ...btn(false), opacity: check.busy || v?.level === 'off' ? 0.6 : 1, display: 'inline-flex', alignItems: 'center', gap: 4 }}>
          <Icon name={check.busy ? 'clock' : 'refresh'} size={11} />{check.busy ? 'Checking' : 'Check now'}
        </button>
      </div>
      {check.words && <div style={{ fontSize: 10.5, color: 'var(--t3)' }}>{check.words}</div>}
      {s.error && <div style={{ fontSize: 11, color: 'var(--red)' }}>{s.error}</div>}

      {v && (
        <>
          {/* Printers */}
          {(v.printers || []).length > 0 && (
            <div style={card}>
              {v.printers.map((p) => {
                const tone = p.state === 'ok' ? 'ok' : p.state === 'down' ? 'bad' : 'none';
                return (
                  <div key={p.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0' }}>
                    <span style={{ color: TONE[tone], flexShrink: 0 }}><Icon name="print" size={13} /></span>
                    <span style={{ flex: 1, minWidth: 0, fontSize: 11, fontWeight: 700, color: 'var(--t1)' }}>{p.name}</span>
                    <span style={{ fontSize: 10, fontWeight: 700, color: TONE[tone], textAlign: 'right' }}>
                      {p.state === 'ok' ? 'OK' : p.words}{p.stuck ? `, ${p.stuck} stuck` : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          )}

          {/* UniFi, the network, old versions */}
          <div style={card}>
            <Line icon="signal" tone={v.unifi?.tone} text={v.unifi?.words} sub={v.unifi?.fix} />
            {(v.network_down || []).map((t, i) => <Line key={`n${i}`} icon="radio" tone="bad" text={t} />)}
            {(v.weak_wifi || []).map((t, i) => <Line key={`w${i}`} icon="signal" tone="warn" text={t} />)}
            {(v.old_app || []).map((t, i) => <Line key={`a${i}`} icon="pos" tone="warn" text={t} />)}
            {!(v.network_down || []).length && v.unifi?.tone === 'ok' && <Line icon="radio" tone="ok" text="No network devices down." />}
            {!(v.old_app || []).length && <Line icon="pos" tone="ok" text="No POS on an old version." />}
          </div>

          {/* Printer notes from the doctor */}
          {(v.notes || []).map((n) => (
            <div key={n.id} style={{ ...card, borderColor: 'var(--red-b)' }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--t1)' }}>{n.title}</div>
              {n.why && <div style={{ ...small, color: 'var(--t3)', marginTop: 2, lineHeight: 1.4 }}>{n.why}</div>}
            </div>
          ))}

          {/* Waiting for a manager's Yes */}
          {(v.waiting || []).map((it) => {
            const b = waitingButtons(it.kind);
            return (
              <div key={it.id} style={{ ...card, borderColor: 'var(--acc-b)' }}>
                <div style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
                  <span style={{ color: 'var(--acc)', flexShrink: 0, marginTop: 1 }}><Icon name={it.kind === 'unifi.fixed_ip' ? 'signal' : 'print'} size={13} /></span>
                  <div style={{ flex: 1, minWidth: 0, fontSize: 11, fontWeight: 700, color: 'var(--t1)' }}>{it.title}</div>
                </div>
                {it.why && <div style={{ ...small, color: 'var(--t3)', marginTop: 3, lineHeight: 1.4 }}>{it.why}</div>}
                {it.lines?.length > 0 && (
                  <ul style={{ margin: '4px 0 0', paddingLeft: 16, ...small }}>
                    {it.lines.map((l, i) => <li key={i}>{l}</li>)}
                  </ul>
                )}
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 8 }}>
                  <span style={{ ...small, flex: 1 }}>A manager decides this one.</span>
                  <button type="button" onClick={() => setAsk({ item: it, decision: 'yes', error: null })} style={btn(true)}>{b.yes}</button>
                  <button type="button" onClick={() => setAsk({ item: it, decision: 'no', error: null })} style={btn(false)}>{b.no}</button>
                </div>
              </div>
            );
          })}

          {/* What the doctor fixed */}
          {(v.fixed || []).length > 0 && (
            <div style={card}>
              <div style={{ fontSize: 10, fontWeight: 800, color: 'var(--t4)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 4 }}>Fixed lately</div>
              {v.fixed.map((f, i) => (
                <div key={f.id || i} style={{ display: 'flex', gap: 6, padding: '2px 0', fontSize: 10.5, color: f.ok ? 'var(--t2)' : 'var(--t3)' }}>
                  <span style={{ color: f.ok ? 'var(--grn)' : 'var(--t4)', flexShrink: 0 }}><Icon name={f.auto ? 'sparkles' : 'check'} size={11} /></span>
                  <span style={{ fontVariantNumeric: 'tabular-nums', flexShrink: 0, color: 'var(--t4)' }}>{f.at}</span>
                  <span style={{ flex: 1, minWidth: 0 }}>{f.words}</span>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {ask && (
        <ManagerPinPrompt words={pinWords(ask.item, ask.decision)} error={ask.error} busy={busy} confirmWord={ask.decision === 'yes' ? 'Yes' : 'No'}
          onCancel={() => { if (!busy) setAsk(null); }} onPin={decide} />
      )}
    </div>
  );
}

function Line({ icon, tone = 'none', text, sub = null }) {
  if (!text) return null;
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start', padding: '3px 0' }}>
      <span style={{ color: TONE[tone] || TONE.none, flexShrink: 0, marginTop: 1 }}><Icon name={icon} size={13} /></span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 11, color: 'var(--t2)', fontWeight: 600 }}>{text}</div>
        {sub && <div style={{ ...small, marginTop: 1, lineHeight: 1.4 }}>{sub}</div>}
      </div>
    </div>
  );
}

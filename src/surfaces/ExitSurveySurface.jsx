// src/surfaces/ExitSurveySurface.jsx
//
// 5.12.220 (HR feedback, 5 Dec 2026): the leaver's exit survey (route: /exit/<token>). The person is
// not logged in: the link IS the access. Everything goes through the workforce-exit edge function.
// Questions and checks come from supabase/functions/_shared/exitSurvey.js (one copy with the server).
// Scrolling: globals.css sets overflow:hidden on html/body/#root (POS shell), so this page owns its
// scrolling (outer div scrolls, card margin:auto), like the contract signing page.

import { useState, useEffect } from 'react';
import { supabase, isMock } from '../lib/supabase';
import { Icon } from '../components/ServOSIcons';
import { reasonLabel, EXIT_REASONS, EXIT_RATINGS, YES_MAYBE_NO, EXIT_TEXT_MAX, cleanAnswers } from '../../supabase/functions/_shared/exitSurvey.js';

const label = { display: 'block', fontSize: 14, fontWeight: 700, color: 'var(--t1)', marginTop: 22, marginBottom: 8 };
const hint = { fontSize: 12.5, color: 'var(--t3)', fontWeight: 400, marginLeft: 6 };
const box = { width: '100%', background: 'var(--bg3)', border: '1.5px solid var(--bdr2)', borderRadius: 10, padding: '12px 14px', fontSize: 16, color: 'var(--t1)', fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' };
const chip = (on) => ({ padding: '9px 13px', borderRadius: 999, fontSize: 14, fontFamily: 'inherit', cursor: 'pointer', border: `1.5px solid ${on ? 'var(--acc)' : 'var(--bdr2)'}`, background: on ? 'var(--acc)' : 'var(--bg3)', color: on ? '#fff' : 'var(--t1)', fontWeight: on ? 700 : 500 });

async function call(body) {
  const { data, error } = await supabase.functions.invoke('workforce-exit', { body });
  if (error) {
    let msg = 'Something went wrong. Please try again.';
    try { const b = await error.context?.json?.(); if (b?.error) msg = b.error; } catch { /* keep */ }
    throw new Error(msg);
  }
  return data;
}

export default function ExitSurveySurface({ token }) {
  const [info, setInfo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [a, setA] = useState({ reason: '', reasonOther: '', ratings: {}, wouldReturn: '', recommend: '', better: '', anythingElse: '' });
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    const el = document.documentElement;
    el.setAttribute('data-skin', 'servos');
    let theme = 'light';
    try { theme = localStorage.getItem('rpos-theme') || 'light'; } catch { /* private window */ }
    el.setAttribute('data-theme', theme);
    document.title = 'Exit survey';
  }, []);

  useEffect(() => {
    (async () => {
      if (isMock || !supabase) { setErr('The survey only works on the live system.'); setLoading(false); return; }
      try { setInfo(await call({ action: 'get', token })); }
      catch (e) { setErr(e.message); }
      finally { setLoading(false); }
    })();
  }, [token]);

  const set = (k, v) => setA((p) => ({ ...p, [k]: v }));
  const rate = (k, v) => setA((p) => ({ ...p, ratings: { ...p.ratings, [k]: p.ratings[k] === v ? undefined : v } }));

  const submit = async () => {
    const checked = cleanAnswers(a);
    if (!checked.ok) { setErr(checked.error); return; }
    setErr(''); setSending(true);
    try {
      const r = await call({ action: 'submit', token, answers: checked.answers });
      if (r?.ok) setDone(true); else setErr(r?.error || 'Your answers could not be saved. Please try again.');
    } catch (e) { setErr(e.message); }
    finally { setSending(false); }
  };

  const state = info?.state;
  const venue = info?.venueName || '';
  const closed = !loading && (!info || state !== 'sent');

  return (
    <div style={{ height: '100%', overflowY: 'auto', WebkitOverflowScrolling: 'touch', display: 'flex', padding: 16, background: 'var(--bg1)' }}>
      <div style={{ margin: 'auto', width: '100%', maxWidth: 560, background: 'var(--glass-bg)', border: '1px solid var(--glass-border)', boxShadow: 'var(--glass-shadow), var(--glass-hi)', borderRadius: 20, padding: 24, boxSizing: 'border-box' }}>
        {loading ? (
          <div style={{ textAlign: 'center', color: 'var(--t3)', padding: 30 }}>Loading…</div>
        ) : done || (closed && state === 'answered') ? (
          <div style={{ textAlign: 'center', padding: 20 }}>
            <div style={{ width: 72, height: 72, borderRadius: '50%', margin: '0 auto 18px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--grn-d)', border: '1px solid var(--grn-b)', color: 'var(--grn)' }}><Icon name="check" size={34} stroke={2} /></div>
            <div style={{ fontSize: 20, fontWeight: 700 }}>Thank you{info?.firstName ? `, ${info.firstName}` : ''}</div>
            <div style={{ fontSize: 14, color: 'var(--t3)', marginTop: 8, lineHeight: 1.6 }}>{done ? 'Your answers have been sent.' : 'This survey has already been answered.'} We wish you all the best.</div>
          </div>
        ) : closed ? (
          <div style={{ textAlign: 'center', padding: 20 }}>
            <div style={{ width: 56, height: 56, borderRadius: '50%', margin: '0 auto 16px', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--inset)', color: 'var(--t3)' }}><Icon name="warn" size={26} /></div>
            <div style={{ fontSize: 17, fontWeight: 700 }}>{state === 'expired' ? 'This link has expired' : err || 'This link does not work'}</div>
            <div style={{ fontSize: 13.5, color: 'var(--t3)', marginTop: 8 }}>If you would still like to give feedback, ask your old manager to send a new link.</div>
          </div>
        ) : (
          <>
            {venue && <div className="mono" style={{ fontSize: 10.5, letterSpacing: '.16em', textTransform: 'uppercase', color: 'var(--acc)' }}>{venue}</div>}
            <h1 style={{ fontSize: 22, fontWeight: 700, marginTop: 6, textWrap: 'balance' }}>Hi {info.firstName || 'there'}, why did you leave?</h1>
            <div style={{ fontSize: 14, color: 'var(--t3)', marginTop: 6, lineHeight: 1.6 }}>
              It takes about 2 minutes. Please be honest: your answers help {venue || 'us'} make it a better place to work. They go to the owner.
            </div>

            <div style={label}>Main reason you left</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }} role="radiogroup" aria-label="Main reason you left">
              {EXIT_REASONS.map((r) => (
                <button key={r.key} type="button" role="radio" aria-checked={a.reason === r.key} style={chip(a.reason === r.key)} onClick={() => set('reason', r.key)}>{reasonLabel(r, info.currency)}</button>
              ))}
            </div>
            {a.reason === 'other' && (
              <input style={{ ...box, marginTop: 10 }} maxLength={200} value={a.reasonOther} onChange={(e) => set('reasonOther', e.target.value)} placeholder="Tell us the reason" aria-label="The reason" />
            )}

            <div style={label}>How would you rate…<span style={hint}>1 is poor, 5 is great</span></div>
            <div style={{ display: 'grid', gap: 12 }}>
              {EXIT_RATINGS.map((r) => (
                <div key={r.key} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 14, color: 'var(--t2)' }}>{r.label}</span>
                  <div style={{ display: 'flex', gap: 6 }} role="radiogroup" aria-label={r.label}>
                    {[1, 2, 3, 4, 5].map((n) => (
                      <button key={n} type="button" role="radio" aria-checked={a.ratings[r.key] === n} onClick={() => rate(r.key, n)}
                        style={{ ...chip(a.ratings[r.key] === n), width: 40, height: 40, padding: 0, borderRadius: 10 }}>{n}</button>
                    ))}
                  </div>
                </div>
              ))}
            </div>

            {[['wouldReturn', 'Would you work here again?'], ['recommend', 'Would you recommend us as a place to work?']].map(([k, q]) => (
              <div key={k}>
                <div style={label}>{q}</div>
                <div style={{ display: 'flex', gap: 8 }} role="radiogroup" aria-label={q}>
                  {YES_MAYBE_NO.map((o) => <button key={o.key} type="button" role="radio" aria-checked={a[k] === o.key} style={chip(a[k] === o.key)} onClick={() => set(k, a[k] === o.key ? '' : o.key)}>{o.label}</button>)}
                </div>
              </div>
            ))}

            <label style={label} htmlFor="exit-better">What could we have done better?</label>
            <textarea id="exit-better" style={{ ...box, minHeight: 96, resize: 'vertical' }} maxLength={EXIT_TEXT_MAX} value={a.better} onChange={(e) => set('better', e.target.value)} />

            <label style={label} htmlFor="exit-else">Anything else you would like to tell us?</label>
            <textarea id="exit-else" style={{ ...box, minHeight: 80, resize: 'vertical' }} maxLength={EXIT_TEXT_MAX} value={a.anythingElse} onChange={(e) => set('anythingElse', e.target.value)} />

            {err && <div role="alert" style={{ marginTop: 16, padding: '10px 12px', borderRadius: 10, background: 'var(--red-d)', border: '1px solid var(--red-b)', color: 'var(--red)', fontSize: 13.5 }}>{err}</div>}

            <button className="btn btn-acc" disabled={sending} onClick={submit} style={{ width: '100%', height: 48, marginTop: 22, fontSize: 15, fontWeight: 700 }}>
              {sending ? 'Sending…' : 'Send my answers'}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

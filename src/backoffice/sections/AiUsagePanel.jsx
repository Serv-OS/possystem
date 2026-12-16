// src/backoffice/sections/AiUsagePanel.jsx
//
// 5.12.222 (AI Wave 1): AI usage and limits, in Back Office, AI Assistant, "Usage and key".
// Shows this month's AI spend against the company's allowance on the ServOS key, by feature, by
// site and by day; lets an owner or admin add their own Anthropic key (then the ServOS allowance
// no longer applies: it is their bill) or switch AI off. A manager can see it, not change it.
// The server side is the ai-ledger edge function (summary, save_key, remove_key, set_enabled).

import { useEffect, useState } from 'react';
import { supabase, getActiveLocationSync } from '../../lib/supabase';
import { activeWordsIn } from '../../lib/venueWords.js';

const usd = (n) => `$${(Number(n) || 0).toFixed(2)}`;

async function call(action, extra = {}) {
  const location_id = getActiveLocationSync();
  const { data, error } = await supabase.functions.invoke('ai-ledger', { body: { action, location_id, ...extra } });
  if (error) {
    let msg = error.message;
    try { const j = await error.context?.json?.(); if (j?.error) msg = j.error; } catch { /* keep the first words */ }
    throw new Error(msg || 'AI settings could not be loaded');
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

/** The small line for the AI Assistant header: "$3.20 of $20 this month". */
export function AiUsageLine({ onOpen }) {
  const [s, setS] = useState(null);
  useEffect(() => { call('summary').then(setS).catch(() => setS(null)); }, []);
  if (!s) return null;
  const own = s.key_mode === 'own';
  const pct = own || !s.cap_usd ? 0 : Math.min(100, (s.servos_usd / s.cap_usd) * 100);
  return (
    <button type="button" onClick={onOpen} title="AI usage and key"
      style={{ display: 'inline-flex', alignItems: 'center', gap: 8, padding: '4px 10px', borderRadius: 20, background: 'var(--bg3)', border: '1px solid var(--bdr)', fontSize: 11, fontWeight: 700, color: pct >= 80 ? 'var(--red)' : 'var(--t2)', cursor: 'pointer', fontFamily: 'inherit' }}>
      {own ? `Your own AI key · ${usd(s.own_usd)} this month` : `${usd(s.servos_usd)} of ${usd(s.cap_usd)} AI allowance`}
    </button>
  );
}

export default function AiUsagePanel({ onClose }) {
  const [s, setS] = useState(undefined);   // undefined loading, null failed
  const [err, setErr] = useState('');
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  const load = () => call('summary').then((d) => { setS(d); setErr(''); }).catch((e) => { setS(null); setErr(e.message); });
  useEffect(() => { load(); }, []);

  async function act(action, extra, done) {
    setBusy(true); setMsg(''); setErr('');
    try { await call(action, extra); setMsg(done); setKey(''); await load(); }
    catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  }

  const card = { padding: 16, borderRadius: 12, border: '1px solid var(--bdr)', background: 'var(--bg2)', marginBottom: 14 };
  const h = { fontSize: 13, fontWeight: 800, color: 'var(--t1)', marginBottom: 8 };
  const small = { fontSize: 12, color: 'var(--t3)', lineHeight: 1.55 };
  const row = { display: 'flex', justifyContent: 'space-between', gap: 10, padding: '6px 0', borderBottom: '1px solid var(--bdr)', fontSize: 13 };

  if (s === undefined) return <div style={{ padding: 24, color: 'var(--t3)', fontSize: 13 }}>Loading AI usage…</div>;

  const own = s?.key_mode === 'own';
  const pct = s && !own && s.cap_usd ? Math.min(100, (s.servos_usd / s.cap_usd) * 100) : 0;

  return (
    <div style={{ padding: '18px 24px', overflowY: 'auto', height: '100%', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
        <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--t1)' }}>AI usage and key</div>
        <button className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }} onClick={onClose}>Back to the assistant</button>
      </div>
      {err && <div style={{ ...card, borderColor: 'var(--red)', color: 'var(--red)', fontSize: 13 }}>{err}</div>}
      {msg && <div style={{ ...card, fontSize: 13, color: 'var(--t1)' }}>{msg}</div>}
      {s && (
        <>
          <div style={card}>
            <div style={h}>This month</div>
            {own ? (
              <div style={small}>Your company uses its own AI key, so AI is on your own Anthropic bill. This month: <b style={{ color: 'var(--t1)' }}>{usd(s.own_usd)}</b> over {s.calls} requests.</div>
            ) : (
              <>
                <div style={{ fontSize: 22, fontWeight: 800, color: pct >= 80 ? 'var(--red)' : 'var(--t1)' }}>{usd(s.servos_usd)} <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--t3)' }}>of {usd(s.cap_usd)} allowance</span></div>
                <div style={{ height: 8, borderRadius: 99, background: 'var(--bg3)', overflow: 'hidden', margin: '10px 0' }}>
                  <div style={{ width: `${pct}%`, height: '100%', background: pct >= 80 ? 'var(--red)' : 'var(--acc)' }} />
                </div>
                <div style={small}>AI is included with ServOS up to this allowance each month. It resets on {s.resets_on}. When it is used up, AI features pause until then, or until you add your own AI key below. Amounts are in US dollars, as AI is charged.</div>
              </>
            )}
            {!s.enabled && <div style={{ ...small, color: 'var(--red)', marginTop: 8 }}>AI is switched off for your company.</div>}
          </div>

          <div style={card}>
            <div style={h}>Where it went</div>
            {s.by_feature.length === 0 && <div style={small}>No AI used yet this month.</div>}
            {s.by_feature.map((f) => (
              <div key={f.feature} style={row}><span>{activeWordsIn(f.label, ['rota'])} <span style={{ color: 'var(--t3)' }}>· {f.calls} requests</span></span><b>{usd(f.usd)}</b></div>
            ))}
            {s.by_location.length > 1 && (
              <>
                <div style={{ ...h, marginTop: 14 }}>By site</div>
                {s.by_location.map((l) => (
                  <div key={l.location_id || 'none'} style={row}><span>{l.name}</span><b>{usd(l.usd)}</b></div>
                ))}
              </>
            )}
          </div>

          <div style={card}>
            <div style={h}>Your own AI key</div>
            {own ? (
              <>
                <div style={small}>Key ending <b style={{ color: 'var(--t1)' }}>{s.own_key_last4}</b> is in use. ServOS cannot show the rest of it.</div>
                {s.can_change && (
                  <button className="btn btn-ghost btn-sm" style={{ marginTop: 10 }} disabled={busy}
                    onClick={() => { if (window.confirm('Remove your own AI key? AI goes back to the ServOS allowance.')) act('remove_key', {}, 'Your own AI key was removed.'); }}>
                    Remove my key
                  </button>
                )}
              </>
            ) : (
              <>
                <div style={small}>Add an Anthropic API key and AI runs on your own Anthropic account, with no ServOS allowance. Create one at console.anthropic.com, API keys. It is stored encrypted, and only its last 4 characters can be shown.</div>
                {s.can_change ? (
                  <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <input type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-ant-…"
                      style={{ flex: 1, padding: '8px 10px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg)', color: 'var(--t1)', fontSize: 13 }} />
                    <button className="btn btn-acc btn-sm" disabled={busy || key.trim().length < 20} onClick={() => act('save_key', { api_key: key.trim() }, 'Your own AI key was checked and saved.')}>
                      {busy ? 'Checking…' : 'Check and save'}
                    </button>
                  </div>
                ) : <div style={{ ...small, marginTop: 6 }}>Only an owner of the company can add a key.</div>}
              </>
            )}
          </div>

          {s.can_change && (
            <div style={card}>
              <div style={h}>Switch AI on or off</div>
              <div style={small}>Switching AI off stops every AI feature for your company, at every site.</div>
              <button className="btn btn-ghost btn-sm" style={{ marginTop: 10 }} disabled={busy}
                onClick={() => act('set_enabled', { enabled: !s.enabled }, s.enabled ? 'AI is switched off.' : 'AI is switched on.')}>
                {s.enabled ? 'Switch AI off' : 'Switch AI on'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

// src/surfaces/shared/AskAi.jsx
//
// 5.12.224: "Ask AI" for the phone apps (Owner app and Manager app). A plain chat: the messages,
// a box to type in, and Send. The assistant runs on the server (edge function ai-assistant); this
// screen only sends the conversation (lib/askAi.js, raced against a 45 second timer) and shows the
// reply, or the server's own words when it says no (the AI allowance, a PIN, Reports access).
// Styled with the liquid glass skin both apps already set (data-skin="servos"): sv-glass and the
// colour variables. Icons, never emoji.

import { useEffect, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { askAi } from '../../lib/askAi';
import { Icon } from '../../components/ServOSIcons';

const mono = { fontFamily: 'var(--font-mono)' };

const STARTERS = [
  'How did yesterday go?',
  'Sales this week against last week',
  'What were my best sellers last week?',
  'What is happening right now?',
];

// The model may write **bold** or "- " bullets: shown as plain text with a dot for a bullet.
const plain = (t) => String(t || '').replace(/\*\*|__/g, '').replace(/^\s*[-*]\s+/gm, '• ').replace(/^#+\s*/gm, '');

/**
 * @param {{ opsLocationId?: string | null, pin?: string | null, onClose: () => void, sub?: string }} props
 *   opsLocationId: the venue asked about (the Manager app's paired venue); none = every venue the login reaches.
 *   pin: the signed in staff member's PIN (Manager app); the server checks it, never a staff id.
 */
export default function AskAi({ opsLocationId = null, pin = null, onClose, sub = '' }) {
  const [messages, setMessages] = useState([]);   // [{ role: 'user' | 'assistant', content }]
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const endRef = useRef(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);
  useEffect(() => { try { endRef.current?.scrollIntoView({ block: 'end' }); } catch { /* old browser */ } }, [messages.length, busy]);

  const send = async (text) => {
    const q = String(text ?? draft).trim();
    if (!q || busy) return;
    const next = [...messages, { role: 'user', content: q }];
    setMessages(next); setDraft(''); setErr(''); setBusy(true);
    const invoke = supabase ? (name, opts) => supabase.functions.invoke(name, opts) : null;
    const r = await askAi(invoke, { messages: next, opsLocationId, pin });
    if (!live.current) return;
    setBusy(false);
    if (r.ok) setMessages([...next, { role: 'assistant', content: r.reply }]);
    else {
      // The question stays in the box so it can be sent again.
      setMessages(messages); setDraft(q); setErr(r.error);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', minHeight: 'calc(100vh - 140px)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '4px 2px 12px' }}>
        <button onClick={onClose} aria-label="Back" className="sv-glass"
          style={{ width: 40, height: 40, borderRadius: 11, display: 'grid', placeItems: 'center', cursor: 'pointer', color: 'var(--t1)', border: '1px solid var(--bdr)', flexShrink: 0 }}>
          <Icon name="back" size={18} />
        </button>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 20, fontWeight: 800, fontFamily: 'Syne, Space Grotesk, sans-serif' }}>Ask AI</div>
          {sub && <div style={{ fontSize: 10.5, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.08em', ...mono, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{sub}</div>}
        </div>
        {messages.length > 0 && !busy && (
          <button onClick={() => { setMessages([]); setErr(''); }} className="sv-glass"
            style={{ padding: '0 12px', height: 36, borderRadius: 11, cursor: 'pointer', color: 'var(--t2)', border: '1px solid var(--bdr)', fontSize: 12.5, fontWeight: 700, fontFamily: 'inherit' }}>
            New chat
          </button>
        )}
      </div>

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {messages.length === 0 && (
          <div className="sv-glass" style={{ padding: 18, borderRadius: 16 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <div style={{ width: 36, height: 36, borderRadius: 10, display: 'grid', placeItems: 'center', background: 'var(--acc-d)', color: 'var(--acc)' }}><Icon name="sparkle" size={18} /></div>
              <div style={{ fontSize: 14, fontWeight: 800 }}>Ask about your sales</div>
            </div>
            <div style={{ fontSize: 13, color: 'var(--t2)', lineHeight: 1.5, marginBottom: 12 }}>Any day, week, month or year. Try one of these:</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {STARTERS.map((s) => (
                <button key={s} onClick={() => send(s)} disabled={busy}
                  style={{ textAlign: 'left', padding: '11px 14px', borderRadius: 12, border: '1px solid var(--bdr)', background: 'transparent', color: 'var(--t1)', fontSize: 14, fontFamily: 'inherit', cursor: 'pointer' }}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m, i) => (
          <div key={i} style={{ display: 'flex', justifyContent: m.role === 'user' ? 'flex-end' : 'flex-start' }}>
            <div className={m.role === 'user' ? undefined : 'sv-glass'}
              style={{
                maxWidth: '86%', padding: '11px 14px', borderRadius: 16, fontSize: 14.5, lineHeight: 1.5, whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                ...(m.role === 'user'
                  ? { background: 'var(--acc-d)', color: 'var(--t1)', border: '1px solid var(--acc-b, var(--bdr))', borderBottomRightRadius: 6 }
                  : { color: 'var(--t1)', border: '1px solid var(--bdr)', borderBottomLeftRadius: 6 }),
              }}>
              {m.role === 'user' ? m.content : plain(m.content)}
            </div>
          </div>
        ))}

        {busy && <div style={{ fontSize: 12.5, color: 'var(--t3)', padding: '4px 4px', ...mono }}>Reading your figures...</div>}
        {err && <div role="alert" style={{ fontSize: 13, color: 'var(--red)', padding: '4px 4px', lineHeight: 1.45 }}>{err}</div>}
        <div ref={endRef} />
      </div>

      <form onSubmit={(e) => { e.preventDefault(); send(); }}
        style={{ position: 'sticky', bottom: 0, display: 'flex', gap: 8, padding: '12px 0 calc(12px + env(safe-area-inset-bottom, 0px))', background: 'var(--bg)' }}>
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="Ask a question" aria-label="Your question"
          enterKeyHint="send" autoComplete="off" maxLength={1000}
          style={{ flex: 1, minWidth: 0, height: 46, padding: '0 14px', borderRadius: 14, border: '1px solid var(--bdr2, var(--bdr))', background: 'var(--inset, var(--bg1))', color: 'var(--t1)', fontSize: 16, fontFamily: 'inherit', outline: 'none' }} />
        <button type="submit" disabled={busy || !draft.trim()} aria-label="Send" className="sv-glass"
          style={{ width: 46, height: 46, borderRadius: 14, display: 'grid', placeItems: 'center', cursor: busy || !draft.trim() ? 'default' : 'pointer', color: 'var(--acc)', border: '1px solid var(--bdr)', opacity: busy || !draft.trim() ? 0.5 : 1, flexShrink: 0 }}>
          <Icon name="arrow" size={18} />
        </button>
      </form>
    </div>
  );
}

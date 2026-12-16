// src/surfaces/StaffSurface.jsx
//
// ServOS Staff (?mode=staff) — the staff SELF-SERVICE app, on their own phone.
// New surface (v5.5.996): until now the only staff-facing screen was the shared
// Time Clock tablet, which is the wrong place for anything that takes longer
// than a glance — a 20-minute training module would hold the clock hostage.
//
// Flow: onboarding emails a one-use link → they CREATE THEIR PASSWORD here →
// from then on email + password (Supabase Auth, Ops project). A portal auth
// user has no BO access rows, so RLS shows them nothing — every read/write goes
// through the staff-portal edge fn, which serves only THEIR data.
//
// Tabs: Shifts · Tasks · Chat · News · Sheets · Me. Training joins as a tab when the
// training module lands (TRAINING_MODULE_PLAN.md).
// 5.11.102: Chat (ServOS Team Chat, src/staff/StaffChat.jsx). Unlike the other tabs it reads the
// database with this staff login (row level security: members only) and listens live.

import { useEffect, useState, useCallback, useRef, useMemo } from 'react';
import { staffSupabase as supabase, isMock } from '../lib/supabase';
import { Icon } from '../components/ServOSIcons';
import ClockCard from '../staff/ClockCard';
import { MIN_PASSWORD_LENGTH } from '../lib/secondStep/rules';
// v5.11.101: open shifts, swaps and availability; money and dates the venue's way (region pack).
import { CantDoPanel, SwapsSection, AvailabilityCard } from '../staff/StaffShiftSwaps';
import { dayText, timeText } from '../staff/staffDates';
import { wfMoneyText, DOC_INFO } from '../lib/regionPack';
// 5.12.57: paid time off is Holiday (UK) or PTO (US), from the venue's region in the snapshot.
import { holidayWord } from '../staff/payLaw';
import { blockFor } from '../../supabase/functions/_shared/leaveBlocks.js';   // 5.12.61: blocked periods (the server refuses too)
// 5.12.85: date of birth and ID number rules, one copy with the staff-portal (it refuses too).
import { niProblem, ssnLast4Problem, dobProblem, formatNi, ID_WORDS } from '../../supabase/functions/_shared/staffIdRules.js';
// 5.12.89 (HR feedback, 23 Nov 2026): the home address is searched for and has its own postcode box
// (one copy of the rules with the staff-portal, which refuses too).
import { splitAddress, joinAddress, addressProblem, addressIncomplete, fromLookup, postcodeWord, postcodeExample, postcodeRequired } from '../../supabase/functions/_shared/staffAddress.js';
import AddressAutocomplete from '../components/AddressAutocomplete';
// MARKER 5.11.102 staff app chat tab
import { ChatTab } from '../staff/StaffChat';
import { useTeamChat } from '../staff/useTeamChat';
import { staffChatSource } from '../staff/chatSource';
import { TextsBox, TextsCard, TextsSetting } from '../staff/StaffTexts';   // US venues: the optional work texts box
import { unregisterPush } from '../lib/pushRegister';
import { venueWord } from '../lib/venueWords.js';

const glass = { padding: '14px 16px', borderRadius: 16 };

async function callPortal(body, jwt) {
  const url = `${supabase.supabaseUrl || import.meta.env.VITE_SUPABASE_URL}/functions/v1/staff-portal`;
  const headers = { 'content-type': 'application/json' };
  if (jwt) headers.authorization = `Bearer ${jwt}`;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(j.error || `Request failed (${res.status})`);
  return j;
}

// v5.11.101: the venue's locale (en-GB for a UK venue, as before; en-US for a US one), from the
// snapshot's region. Set once per snapshot, read by every date on this surface.
let LOCALE = 'en-GB';
const fmtDay = iso => new Date(iso + 'T00:00:00').toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short' });
const fmtDob = iso => new Date(iso + 'T00:00:00').toLocaleDateString(LOCALE, { day: 'numeric', month: 'short', year: 'numeric' });   // 5.12.85: a birthday needs its year
const fmtStamp = (iso) => iso ? new Date(iso).toLocaleString(LOCALE, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
const hm = h => { const m = Math.round((Number(h) || 0) * 60); return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}m`; };

// The staff app's viewport (5.11.106): fixed to the screen, notch aware, keyboard shrinks the page.
export const STAFF_VIEWPORT = 'width=device-width, initial-scale=1.0, maximum-scale=1, user-scalable=no, viewport-fit=cover, interactive-widget=resizes-content';

export default function StaffSurface() {
  const [stage, setStage] = useState('boot');   // boot | invite | login | app
  const [inviteToken] = useState(() => new URLSearchParams(window.location.search).get('invite') || '');
  const [snap, setSnap] = useState(null);
  const [tab, setTab] = useState('shifts');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  // Per-device theme, same pattern as the Manager app. Dark is the default.
  const [dark, setDark] = useState(() => localStorage.getItem('staff-theme') !== 'light');
  // 5.11.102: team chat. The store lives here so the tab bar badge counts while another tab is open.
  const chatSource = useMemo(() => (stage === 'app' && !isMock && supabase ? staffChatSource(supabase) : null), [stage]);
  const chat = useTeamChat(chatSource);
  const [chatFull, setChatFull] = useState(false);   // a conversation is open: the tab bar steps aside for the composer
  // A tapped notification: ?chat=<id> (a fresh start), the service worker's PUSH_OPEN, or the iOS shell.
  const [chatOpenReq, setChatOpenReq] = useState(() => new URLSearchParams(window.location.search).get('chat'));
  const [tabFromPush] = useState(() => (new URLSearchParams(window.location.search).get('chat') ? 'chat' : null));
  useEffect(() => {
    const go = (data) => { if (data?.conversation_id) { setChatOpenReq(String(data.conversation_id)); setTab('chat'); } };
    const onSw = (e) => { if (e.data?.type === 'PUSH_OPEN') go(e.data.data); };
    navigator.serviceWorker?.addEventListener?.('message', onSw);
    window.__rposPushOpen = go;
    return () => { navigator.serviceWorker?.removeEventListener?.('message', onSw); window.__rposPushOpen = undefined; };
  }, []);
  useEffect(() => { if (tabFromPush) setTab(tabFromPush); }, [tabFromPush]);

  // This surface was already written against env(safe-area-inset-*), but every
  // one of those was resolving to its 0px fallback: env() only reports real
  // insets once the page opts into the full screen with viewport-fit=cover, and
  // nothing ever set it. So the notch handling here has been dead since it was
  // written. Set on mount and reverted on unmount rather than in index.html,
  // because the surfaces that have NO inset handling would then render under the
  // notch instead of above it.
  // MARKER 5.11.106 staff app fixed to the screen: no pinch zoom and no zoom into a box on tap
  // (maximum-scale=1, user-scalable=no), and browsers that support it shrink the page for the
  // keyboard (interactive-widget=resizes-content). Safari in a browser tab ignores user-scalable,
  // so its pinch gesture is refused too, for the staff app only, and handed back on unmount.
  useEffect(() => {
    const m = document.querySelector('meta[name="viewport"]');
    const noPinch = (e) => e.preventDefault();
    document.addEventListener('gesturestart', noPinch);
    if (!m) return () => document.removeEventListener('gesturestart', noPinch);
    const prev = m.getAttribute('content');
    m.setAttribute('content', STAFF_VIEWPORT);
    return () => { document.removeEventListener('gesturestart', noPinch); if (prev) m.setAttribute('content', prev); };
  }, []);

  // The staff app deliberately uses the servos glass skin (same as Manager).
  useEffect(() => {
    const el = document.documentElement;
    const prevSkin = el.getAttribute('data-skin'), prevTheme = el.getAttribute('data-theme');
    el.setAttribute('data-skin', 'servos');
    if (dark) el.removeAttribute('data-theme'); else el.setAttribute('data-theme', 'light');
    localStorage.setItem('staff-theme', dark ? 'dark' : 'light');
    return () => {
      if (prevSkin) el.setAttribute('data-skin', prevSkin); else el.removeAttribute('data-skin');
      if (prevTheme) el.setAttribute('data-theme', prevTheme); else el.removeAttribute('data-theme');
    };
  }, [dark]);

  const loadSnapshot = useCallback(async () => {
    const { data: sess } = await supabase.auth.getSession();
    const jwt = sess?.session?.access_token;
    if (!jwt) { setStage('login'); return; }
    try {
      const s = await callPortal({ action: 'snapshot' }, jwt);
      LOCALE = s?.region?.locale || 'en-GB';
      setSnap(s); setStage('app');
    } catch (e) {
      // An expired or revoked staff login → back to the login screen. This
      // client's storage is isolated ('rpos-staff-auth'), so signing out here
      // can never touch a Back Office or POS session — see lib/supabase.js.
      if (/not signed in/i.test(e.message)) { await supabase.auth.signOut().catch(() => {}); setStage('login'); }
      else setErr(e.message);
    }
  }, []);

  // Declared AFTER loadSnapshot — a useCallback dep list evaluates at render,
  // so referencing the const above its declaration is a TDZ crash ("cannot
  // access before initialization") that took the whole surface down (v5.6.3).
  const refresh = useCallback(async () => {
    setRefreshing(true);
    try { await loadSnapshot(); } finally { setRefreshing(false); }
  }, [loadSnapshot]);

  useEffect(() => {
    if (isMock || !supabase) return;
    if (inviteToken) { setStage('invite'); return; }
    loadSnapshot();
  }, [inviteToken, loadSnapshot]);

  if (isMock || !supabase) {
    return <Shell><div className="sv-glass" style={glass}>The staff app needs the live system — it isn't available in local demo mode.</div></Shell>;
  }

  // ── invite: create the password ─────────────────────────────────────────────
  if (stage === 'invite') {
    return (
      <Shell title="Set up your login">
        <CreateLogin
          inviteToken={inviteToken}
          onSubmit={async (password, textChoice) => {
            setBusy(true); setErr('');
            try {
              const r = await callPortal({ action: 'accept_invite', token: inviteToken, password, ...textChoice });
              const { error } = await supabase.auth.signInWithPassword({ email: r.email, password });
              if (error) throw new Error(error.message);
              // Drop the one-use token from the URL so a refresh doesn't retry it.
              window.history.replaceState(null, '', '?mode=staff');
              await loadSnapshot();
            } catch (e) { setErr(e.message); }
            finally { setBusy(false); }
          }}
          busy={busy} err={err}
        />
      </Shell>
    );
  }

  // ── login ───────────────────────────────────────────────────────────────────
  if (stage === 'login' || stage === 'boot') {
    return (
      <Shell title="Staff app">
        {stage === 'boot' ? <div className="sv-glass" style={glass}>Loading…</div> : (
          <Login
            busy={busy} err={err} notice={notice}
            onSubmit={async (email, password) => {
              setBusy(true); setErr(''); setNotice('');
              try {
                const { error } = await supabase.auth.signInWithPassword({ email, password });
                if (error) throw new Error(/invalid/i.test(error.message) ? 'Wrong email or password' : error.message);
                await loadSnapshot();
              } catch (e) { setErr(e.message); }
              finally { setBusy(false); }
            }}
            onForgot={async (email) => {
              if (!email) { setErr('Type your email first, then tap Forgotten password'); return; }
              setBusy(true); setErr('');
              try { await callPortal({ action: 'reset_start', email }); setNotice('If that email is on file, a new setup link is on its way.'); }
              catch { setNotice('If that email is on file, a new setup link is on its way.'); }
              finally { setBusy(false); }
            }}
          />
        )}
      </Shell>
    );
  }

  // ── the app ─────────────────────────────────────────────────────────────────
  const me = snap?.me || {};
  // Outstanding work drives the Tasks badge: unfinished onboarding steps +
  // training modules not yet confirmed.
  const outstanding = (snap?.onboarding?.open ? snap.onboarding.steps.filter(x => !x.done).length : 0)
    + (snap?.training || []).filter(t => t.status !== 'complete').length
    + (snap?.docRequests || []).length;   // 5.12.89: documents a manager asked for again
  const overdueCount = (snap?.training || []).filter(t => t.overdue).length;
  return (
    <Shell
      onRefresh={refresh} refreshing={refreshing}
      title={`Hi, ${String(me.name || '').split(' ')[0]}`}
      right={
        <div style={{ display: 'flex', gap: 6 }}>
          <button onClick={() => setDark(d => !d)} title={dark ? 'Light mode' : 'Dark mode'} className="sv-glass"
            style={{ padding: '7px 10px', borderRadius: 999, border: '1px solid var(--bdr)', color: 'var(--t3)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, lineHeight: 1 }}>
            <Icon name={dark ? 'sun' : 'moon'} size={14} />
          </button>
          <button onClick={refresh} disabled={refreshing} title="Refresh" className="sv-glass"
            style={{ padding: '7px 10px', borderRadius: 999, border: '1px solid var(--bdr)', color: 'var(--t3)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 13, lineHeight: 1 }}>
            <span style={{ display: 'inline-block', animation: refreshing ? 'spin 0.9s linear infinite' : 'none' }}>↻</span>
          </button>
          <button onClick={async () => { await unregisterPush(chat.call); await supabase.auth.signOut(); setSnap(null); setStage('login'); }} className="sv-glass" style={{ padding: '7px 12px', borderRadius: 999, border: '1px solid var(--bdr)', color: 'var(--t3)', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>Sign out</button>
        </div>
      }
    >
      {outstanding > 0 && tab !== 'tasks' && (
        <button onClick={() => setTab('tasks')} className="sv-glass" style={{
          display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left', marginBottom: 10,
          padding: '11px 14px', borderRadius: 14, cursor: 'pointer', font: 'inherit', color: 'var(--t1)',
          border: `1px solid ${overdueCount ? 'var(--red-b)' : 'var(--bdr)'}`,
        }}>
          <span style={{ color: overdueCount ? 'var(--red)' : 'var(--acc)' }}><Icon name="warn" size={16} /></span>
          <span style={{ flex: 1, fontSize: 13, fontWeight: 700 }}>
            {overdueCount > 0 ? `${overdueCount} thing${overdueCount === 1 ? '' : 's'} overdue` : `${outstanding} thing${outstanding === 1 ? '' : 's'} to do`}
          </span>
          <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--acc)' }}>View</span>
        </button>
      )}
      {tab === 'shifts' && <TextsCard texts={snap?.texts} call={withJwt} onSaved={loadSnapshot} />}
      {tab === 'shifts' && <ShiftsTab snap={snap} onChanged={loadSnapshot} />}
      {tab === 'tasks' && <TasksTab snap={snap} onChanged={loadSnapshot} goToMe={() => setTab('me')} />}
      {tab === 'chat' && (
        // touch-action: no double tap zoom on the chat (5.11.106).
        <div style={{ touchAction: 'manipulation' }}>
          <ChatTab chat={chat} locale={LOCALE} onFullScreen={setChatFull} openRequest={chatOpenReq} onOpenHandled={() => setChatOpenReq(null)} fitScreen />
        </div>
      )}
      {tab === 'news' && <NewsTab snap={snap} />}
      {tab === 'sheets' && <SheetsTab snap={snap} />}
      {tab === 'me' && <MeTab snap={snap} onSaved={loadSnapshot} chat={chat} />}
      {!(tab === 'chat' && chatFull) && <nav style={{ position: 'fixed', left: 0, right: 0, bottom: 'calc(12px + env(safe-area-inset-bottom, 0px))', display: 'flex', justifyContent: 'center', pointerEvents: 'none', zIndex: 20 }}>
        <div className="sv-glass" style={{ display: 'flex', gap: 4, padding: 6, borderRadius: 999, pointerEvents: 'auto' }}>
          {[['shifts', 'clock', 'Shifts'], ['tasks', 'check', 'Tasks'], ['chat', 'chat', 'Chat'], ['news', 'status', 'News'], ['sheets', 'clipboard', 'Sheets'], ['me', 'team', 'Me']].map(([k, icon, lbl]) => (
            <button key={k} onClick={() => setTab(k)} style={{
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2, minWidth: 50,
              padding: '8px 7px', borderRadius: 999, border: 'none', cursor: 'pointer', fontFamily: 'inherit',
              background: tab === k ? 'var(--acc)' : 'transparent', color: tab === k ? '#fff' : 'var(--t2)', fontSize: 10.5, fontWeight: 700, position: 'relative',
            }}>
              <Icon name={icon} size={16} />{lbl}
              {k === 'tasks' && outstanding > 0 && (
                <span style={{
                  position: 'absolute', top: 4, right: 8, minWidth: 16, height: 16, padding: '0 4px',
                  borderRadius: 999, background: overdueCount ? 'var(--red)' : 'var(--acc)', color: '#fff',
                  fontSize: 9.5, fontWeight: 800, display: 'grid', placeItems: 'center',
                }}>{outstanding}</span>
              )}
              {k === 'chat' && chat.total > 0 && (
                <span style={{
                  position: 'absolute', top: 4, right: 6, minWidth: 16, height: 16, padding: '0 4px',
                  borderRadius: 999, background: 'var(--red)', color: '#fff',
                  fontSize: 9.5, fontWeight: 800, display: 'grid', placeItems: 'center',
                }}>{chat.total > 99 ? '99+' : chat.total}</span>
              )}
            </button>
          ))}
        </div>
      </nav>}
    </Shell>
  );
}

// Pull-to-refresh: standalone PWAs get no browser reload UI at all, which is
// why a stale page had no way out. Track a downward drag that starts at the
// very top of the scroller; past the threshold, release fires onRefresh.
function usePullToRefresh(onRefresh) {
  const ref = useRef(null);
  const [pull, setPull] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || !onRefresh) return;
    let startY = null, pulling = false;
    const down = (e) => { if (el.scrollTop <= 0) { startY = e.touches[0].clientY; pulling = true; } };
    const move = (e) => {
      if (!pulling || startY == null) return;
      const dy = e.touches[0].clientY - startY;
      if (dy > 0 && el.scrollTop <= 0) setPull(Math.min(90, dy * 0.45));
      else { setPull(0); pulling = false; }
    };
    const up = () => {
      if (pulling) setPull(p => { if (p >= 55) onRefresh(); return 0; });
      pulling = false; startY = null;
    };
    el.addEventListener('touchstart', down, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', up, { passive: true });
    return () => { el.removeEventListener('touchstart', down); el.removeEventListener('touchmove', move); el.removeEventListener('touchend', up); };
  }, [onRefresh]);
  return { ref, pull };
}

function Shell({ title, right, children, onRefresh, refreshing }) {
  const { ref, pull } = usePullToRefresh(onRefresh);
  return (
    // #root is globally `height:100%; overflow:hidden` (globals.css) because the
    // POS is a fixed-layout till app. A phone surface must therefore own its own
    // scroll container or its content is simply CLIPPED — which is why the Save
    // button under the bank form was unreachable. Same shape as ManagerSurface.
    //
    // 100dvh not 100vh: on mobile Safari 100vh is the address-bar-hidden height,
    // so the last ~60px sits under the browser chrome. Bottom padding clears the
    // floating tab bar plus the iPhone home indicator.
    <div ref={ref} style={{
      height: '100%', minHeight: '100dvh', overflowY: 'auto', WebkitOverflowScrolling: 'touch',
      overscrollBehaviorY: 'contain',
      background: 'var(--bg)', color: 'var(--t1)', maxWidth: 560, margin: '0 auto',
      padding: '18px 14px calc(124px + env(safe-area-inset-bottom, 0px))',
      paddingTop: 'calc(18px + env(safe-area-inset-top, 0px))',
    }}>
      {(pull > 0 || refreshing) && (
        <div style={{ display: 'flex', justifyContent: 'center', height: refreshing ? 30 : pull / 2, alignItems: 'center', color: 'var(--t3)', fontSize: 12, fontWeight: 700, overflow: 'hidden', transition: refreshing ? 'none' : 'height .15s' }}>
          {refreshing ? 'Refreshing…' : pull >= 55 ? 'Release to refresh' : '↓'}
        </div>
      )}
      <header style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
        <div>
          <div className="mono" style={{ fontSize: 10, letterSpacing: '.18em', textTransform: 'uppercase', color: 'var(--acc)' }}>ServOS Staff</div>
          {title && <div style={{ fontSize: 20, fontWeight: 800, marginTop: 2 }}>{title}</div>}
        </div>
        {right}
      </header>
      {children}
    </div>
  );
}

function Field({ label, ...props }) {
  return (
    <label style={{ display: 'block', marginBottom: 12 }}>
      <span style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--t3)', marginBottom: 5, letterSpacing: '.04em', textTransform: 'uppercase' }}>{label}</span>
      <input {...props} style={{ width: '100%', padding: '12px 14px', borderRadius: 12, border: '1px solid var(--bdr)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 15, fontFamily: 'inherit', boxSizing: 'border-box' }} />
    </label>
  );
}
const Primary = ({ children, ...p }) => (
  <button {...p} style={{ width: '100%', padding: '13px 16px', borderRadius: 12, border: 'none', background: 'var(--acc)', color: '#fff', fontSize: 15, fontWeight: 800, cursor: p.disabled ? 'default' : 'pointer', opacity: p.disabled ? 0.6 : 1, fontFamily: 'inherit' }}>{children}</button>
);
const ErrLine = ({ children }) => children ? <div style={{ color: 'var(--red)', fontSize: 12.5, fontWeight: 600, margin: '10px 0' }}>{children}</div> : null;

function CreateLogin({ onSubmit, busy, err, inviteToken }) {
  const [p1, setP1] = useState(''); const [p2, setP2] = useState('');
  // US venues: the optional work texts box, never checked for them. The button works without it, and a
  // failed read just shows no box.
  const [texts, setTexts] = useState(null);
  const [wantTexts, setWantTexts] = useState(false);
  useEffect(() => {
    let live = true;
    callPortal({ action: 'invite_texts', token: inviteToken }).then((r) => { if (live) setTexts(r?.texts || null); }).catch(() => {});
    return () => { live = false; };
  }, [inviteToken]);
  const mismatch = p1 && p2 && p1 !== p2;
  return (
    <div className="sv-glass" style={glass}>
      <div style={{ fontSize: 14, color: 'var(--t2)', lineHeight: 1.6, marginBottom: 16 }}>
        Welcome to the team. Choose a password and you're in — you'll use it with your email address from now on.
      </div>
      {/* 12, matching the Supabase minimum in docs/SECOND_STEP.md and staff-portal accept_invite. */}
      <Field label="Password" type="password" value={p1} onChange={e => setP1(e.target.value)} autoComplete="new-password" placeholder={`At least ${MIN_PASSWORD_LENGTH} characters`} />
      <Field label="Repeat password" type="password" value={p2} onChange={e => setP2(e.target.value)} autoComplete="new-password" />
      {mismatch && <ErrLine>Passwords don't match</ErrLine>}
      {texts && <div style={{ margin: '4px 0 16px' }}><TextsBox on={wantTexts} onChange={setWantTexts} busy={busy} words={texts.words} number={`Texts would go to your mobile ending ${texts.phoneEnd}`} /></div>}
      <ErrLine>{err}</ErrLine>
      <Primary disabled={busy || !p1 || p1.length < MIN_PASSWORD_LENGTH || p1 !== p2} onClick={() => onSubmit(p1, texts ? { texts: wantTexts, texts_words: texts.words, texts_phone_end: texts.phoneEnd } : {})}>{busy ? 'Setting up…' : 'Create my login'}</Primary>
    </div>
  );
}

function Login({ onSubmit, onForgot, busy, err, notice }) {
  const [email, setEmail] = useState(''); const [pw, setPw] = useState('');
  return (
    <div className="sv-glass" style={glass}>
      <Field label="Email" type="email" value={email} onChange={e => setEmail(e.target.value)} autoComplete="email" inputMode="email" />
      <Field label="Password" type="password" value={pw} onChange={e => setPw(e.target.value)} autoComplete="current-password" />
      <ErrLine>{err}</ErrLine>
      {notice && <div style={{ color: 'var(--grn)', fontSize: 12.5, fontWeight: 600, margin: '10px 0' }}>{notice}</div>}
      <Primary disabled={busy || !email || !pw} onClick={() => onSubmit(email.trim(), pw)}>{busy ? 'Signing in…' : 'Sign in'}</Primary>
      <button onClick={() => onForgot(email.trim())} disabled={busy} style={{ display: 'block', margin: '14px auto 2px', background: 'none', border: 'none', color: 'var(--t3)', fontSize: 12.5, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Forgotten password?</button>
    </div>
  );
}

// ── tabs ─────────────────────────────────────────────────────────────────────

async function withJwt(body) {
  const { data: sess } = await supabase.auth.getSession();
  return callPortal(body, sess?.session?.access_token);
}

function ShiftsTab({ snap, onChanged }) {
  const shifts = snap?.shifts || [];
  const [cantDo, setCantDo] = useState(null);      // v5.11.101: shift id with the "Can't do this shift" panel open
  const [swapMsg, setSwapMsg] = useState('');
  const upIds = new Set(snap?.swaps?.upShiftIds || []);
  const leave = snap?.leave || { accruedHours: 0, requests: [] };
  const blocks = leave.blocks || [];   // 5.12.61: [{ from, to, note, words }] from the snapshot
  const [requesting, setRequesting] = useState(false);
  const [form, setForm] = useState({ type: 'holiday', from: '', to: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const TONE = { pending: 'var(--amber)', approved: 'var(--grn)', denied: 'var(--red)' };
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {/* Geofenced clocking — native app only; renders a pointer to the venue
          device in a plain browser (see ClockCard). */}
      <ClockCard call={withJwt} venueFallbackName={snap?.staff?.location_name} />
      {!shifts.length
        ? <div className="sv-glass" style={glass}>No published shifts in the next two weeks. When the {venueWord('rota', snap?.region)} is published, they show here.</div>
        : shifts.map((s, i) => (
          <div key={s.id || i} className="sv-glass" style={glass}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 14.5, fontWeight: 800 }}>{dayText(s.date, LOCALE)}</div>
                {s.section && <div style={{ fontSize: 11.5, color: 'var(--t3)', marginTop: 2 }}>{s.section}</div>}
                {/* 5.12.38: a shift at another site they work at. */}
                {s.otherSite && <div style={{ fontSize: 11.5, color: 'var(--acc)', marginTop: 2, fontWeight: 700 }}>At {s.site}</div>}
              </div>
              <div style={{ textAlign: 'right' }}>
                <div className="mono" style={{ fontSize: 15, fontWeight: 700 }}>{timeText(s.start, LOCALE)} to {timeText(s.finish, LOCALE)}</div>
                {s.breakMins > 0 && <div style={{ fontSize: 10.5, color: 'var(--t4)', marginTop: 2 }}>{s.breakMins}m break</div>}
              </div>
            </div>
            {/* v5.11.101: put it up for someone else (the venue setting decides if a manager approves the swap). */}
            {s.id && !s.otherSite && snap?.swaps && (upIds.has(s.id)
              ? <div style={{ fontSize: 11.5, color: 'var(--amber)', marginTop: 8 }}>Up for someone to take. It stays yours until they do. See My swaps below.</div>
              : cantDo === s.id
                ? <CantDoPanel us={snap?.region?.country === 'US'} shift={s} colleagues={snap.swaps.colleagues} myRole={s.roleKey || snap?.me?.role} call={withJwt}
                    onClose={() => setCantDo(null)} onDone={async (m) => { setCantDo(null); setSwapMsg(m); await onChanged(); }} />
                : <button onClick={() => { setCantDo(s.id); setSwapMsg(''); }} style={{ marginTop: 8, background: 'none', border: 'none', padding: 0, color: 'var(--acc)', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>Can't do this shift</button>)}
          </div>
        ))}
      {swapMsg && <div className="sv-glass" style={{ ...glass, color: 'var(--grn)', fontSize: 13, fontWeight: 700 }}>{swapMsg}</div>}
      <SwapsSection swaps={snap?.swaps} locale={LOCALE} venue={snap?.region} call={withJwt} onChanged={onChanged} />
      {snap?.swaps && <AvailabilityCard key={JSON.stringify(snap?.availability?.perDay || [])} availability={snap?.availability} locale={LOCALE} venue={snap?.region} call={withJwt} onChanged={onChanged} />}

      {/* ── Time off ── */}
      <div className="sv-glass" style={{ ...glass, marginTop: 6 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <span style={{ fontSize: 13.5, fontWeight: 800 }}>Time off</span>
          <button onClick={() => { setRequesting(r => !r); setErr(''); }} style={{ background: 'none', border: '1px solid var(--bdr)', borderRadius: 999, padding: '5px 12px', color: requesting ? 'var(--t3)' : 'var(--acc)', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>{requesting ? 'Cancel' : 'Request time off'}</button>
        </div>
        <div style={{ fontSize: 12, color: 'var(--t3)', marginBottom: requesting || leave.requests.length ? 10 : 0 }}>
          {holidayWord(snap?.region)} accrued so far: <b className="mono" style={{ color: 'var(--t1)' }}>{hm(leave.accruedHours)}</b>
        </div>
        {requesting && blocks.length > 0 && (
          <div style={{ fontSize: 12, color: 'var(--amber)', fontWeight: 700, lineHeight: 1.5, marginBottom: 10 }}>
            {blocks.map((b, i) => <div key={i}>{b.words}</div>)}
          </div>
        )}
        {requesting && (
          <div>
            <label style={{ display: 'block', marginBottom: 12 }}>
              <span style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--t3)', marginBottom: 5, letterSpacing: '.04em', textTransform: 'uppercase' }}>Type</span>
              <select value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value }))} style={{ width: '100%', padding: '12px 14px', borderRadius: 12, border: '1px solid var(--bdr)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 15, fontFamily: 'inherit' }}>
                <option value="holiday">{holidayWord(snap?.region)}</option><option value="unpaid">{venueWord('Unpaid leave', snap?.region)}</option><option value="sick">Sick</option><option value="parental">Parental</option>
              </select>
            </label>
            <Field label="First day" type="date" value={form.from} onChange={e => setForm(f => ({ ...f, from: e.target.value }))} />
            <Field label="Last day" type="date" value={form.to} onChange={e => setForm(f => ({ ...f, to: e.target.value }))} />
            <Field label="Note (optional)" value={form.note} onChange={e => setForm(f => ({ ...f, note: e.target.value }))} placeholder="Anything your manager should know" />
            <ErrLine>{err}</ErrLine>
            <Primary disabled={busy || !form.from} onClick={async () => {
              setBusy(true); setErr('');
              try {
                // 5.12.61: a blocked period is refused here in the same words the server uses.
                const blocked = blockFor({ leaveBlocks: blocks }, form.from, form.to || form.from, form.type);
                if (blocked) throw new Error(blocks.find(b => b.from === blocked.from && b.to === blocked.to)?.words || 'No requests in this period. Talk to your manager.');
                await withJwt({ action: 'timeoff_request', type: form.type, from: form.from, to: form.to || form.from, note: form.note });
                setRequesting(false); setForm({ type: 'holiday', from: '', to: '', note: '' });
                await onChanged();
              } catch (e) { setErr(e.message); }
              finally { setBusy(false); }
            }}>{busy ? 'Sending…' : 'Send request'}</Primary>
          </div>
        )}
        {leave.requests.map(r => (
          <div key={r.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 0', borderTop: '1px solid var(--bdr)', fontSize: 12.5 }}>
            <span style={{ flex: 1 }}>
              <b style={{ textTransform: 'capitalize' }}>{r.type === 'holiday' ? holidayWord(snap?.region) : r.type}</b> · {fmtDay(r.from)}{r.to !== r.from ? ` – ${fmtDay(r.to)}` : ''}{r.days != null ? ` (${r.days}d)` : ''}
            </span>
            <b style={{ color: TONE[r.status] || 'var(--t3)', fontSize: 11.5, textTransform: 'capitalize' }}>{r.status}</b>
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Tasks: onboarding to-dos + training modules ─────────────────────────────
function TasksTab({ snap, onChanged, goToMe }) {
  const onb = snap?.onboarding;
  const training = snap?.training || [];
  const [busyTask, setBusyTask] = useState('');
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState('');

  const uploadRtw = async (file) => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { setErr('The file must be under 10MB'); return; }
    setUploading(true); setErr('');
    try {
      const ext = (String(file.name).split('.').pop() || 'jpg').toLowerCase();
      const { path, token } = await withJwt({ action: 'rtw_upload_url', ext });
      const { error } = await supabase.storage.from('wf-documents').uploadToSignedUrl(path, token, file);
      if (error) throw new Error(error.message);
      await withJwt({ action: 'rtw_submit', path });
      await onChanged();
    } catch (e) { setErr(e.message); }
    finally { setUploading(false); }
  };

  // 5.12.89 (HR feedback, 23 Nov 2026): documents they are asked to send again: rejected (with the
  // manager's reason), expired, or a manager pressed Resend. The same two steps as the first upload;
  // the row goes back to "waiting for review" and leaves this list.
  const requests = snap?.docRequests || [];
  const [uploadingDoc, setUploadingDoc] = useState('');
  const [sentDoc, setSentDoc] = useState('');
  const uploadDoc = async (req, file) => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { setErr('The file must be under 10MB'); return; }
    setUploadingDoc(req.id); setErr(''); setSentDoc('');
    try {
      const ext = (String(file.name).split('.').pop() || 'jpg').toLowerCase();
      const { path, token } = await withJwt({ action: 'doc_upload_url', doc_id: req.id, ext });
      const { error } = await supabase.storage.from('wf-documents').uploadToSignedUrl(path, token, file);
      if (error) throw new Error(error.message);
      await withJwt({ action: 'doc_submit', doc_id: req.id, path });
      setSentDoc(`${req.label || 'Document'} sent. A manager will check it.`);
      await onChanged();
    } catch (e) { setErr(e.message); }
    finally { setUploadingDoc(''); }
  };

  const tick = async (assignmentId, taskId, done) => {
    setBusyTask(`${assignmentId}:${taskId}`); setErr('');
    try { await withJwt({ action: 'training_tick', assignment_id: assignmentId, task_id: taskId, done }); await onChanged(); }
    catch (e) { setErr(e.message); }
    finally { setBusyTask(''); }
  };

  if (!onb?.open && !training.length && !requests.length) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {sentDoc && <div style={{ color: 'var(--grn)', fontSize: 12.5, fontWeight: 700 }}>{sentDoc}</div>}
        <div className="sv-glass" style={glass}>Nothing to do right now. Onboarding steps and training modules appear here when they're assigned to you.</div>
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <ErrLine>{err}</ErrLine>
      {sentDoc && <div style={{ color: 'var(--grn)', fontSize: 12.5, fontWeight: 700 }}>{sentDoc}</div>}

      {requests.length > 0 && (
        <div className="sv-glass" style={{ ...glass, border: '1px solid var(--red-b)' }}>
          <div style={{ fontSize: 13.5, fontWeight: 800, marginBottom: 10 }}>{requests.length === 1 ? 'A document to send again' : 'Documents to send again'}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {requests.map(rq => (
              <div key={rq.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--t1)' }}>{rq.title}</div>
                  <div style={{ fontSize: 12.5, color: 'var(--t3)', marginTop: 2, lineHeight: 1.45 }}>{rq.body}</div>
                  {rq.note && <div style={{ fontSize: 12.5, color: 'var(--t2)', marginTop: 6, padding: '8px 10px', borderRadius: 10, background: 'var(--bg2)', border: '1px solid var(--bdr)', lineHeight: 1.45 }}><b>Your manager said:</b> {rq.note}</div>}
                </div>
                <label style={{ background: 'var(--acc)', color: '#fff', borderRadius: 999, padding: '6px 13px', fontSize: 12, fontWeight: 700, cursor: 'pointer', flexShrink: 0, opacity: uploadingDoc && uploadingDoc !== rq.id ? 0.5 : 1 }}>
                  {uploadingDoc === rq.id ? 'Uploading…' : 'Upload'}
                  <input type="file" accept="image/*,.pdf" style={{ display: 'none' }} disabled={!!uploadingDoc} onChange={e => { uploadDoc(rq, e.target.files?.[0]); e.target.value = ''; }} />
                </label>
              </div>
            ))}
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--t4)', marginTop: 10, lineHeight: 1.5 }}>A clear photo or a PDF, under 10MB. A manager checks it before it counts.</div>
        </div>
      )}

      {onb?.open && (
        <div className="sv-glass" style={glass}>
          <div style={{ fontSize: 13.5, fontWeight: 800, marginBottom: 10 }}>Getting you started</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {onb.steps.map(st => (
              <div key={st.key} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <span style={{
                  width: 20, height: 20, borderRadius: '50%', flexShrink: 0, display: 'grid', placeItems: 'center',
                  background: st.done ? 'var(--grn)' : 'var(--bg2)', border: st.done ? 'none' : '1px solid var(--bdr)', color: '#fff', fontSize: 11,
                }}>{st.done ? '✓' : ''}</span>
                <span style={{ flex: 1, fontSize: 13.5, fontWeight: 600, color: st.done ? 'var(--t3)' : 'var(--t1)', textDecoration: st.done ? 'line-through' : 'none' }}>{st.label}</span>
                {!st.done && st.action === 'sign' && st.signUrl && (
                  <a href={st.signUrl} target="_blank" rel="noopener noreferrer" style={{ background: 'var(--acc)', color: '#fff', borderRadius: 999, padding: '6px 13px', fontSize: 12, fontWeight: 700, textDecoration: 'none' }}>Sign</a>
                )}
                {!st.done && st.action === 'rtw' && (
                  <label style={{ background: 'var(--acc)', color: '#fff', borderRadius: 999, padding: '6px 13px', fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>
                    {uploading ? 'Uploading…' : 'Upload'}
                    <input type="file" accept="image/*,.pdf" style={{ display: 'none' }} disabled={uploading} onChange={e => { uploadRtw(e.target.files?.[0]); e.target.value = ''; }} />
                  </label>
                )}
                {!st.done && (st.action === 'bank' || st.action === 'details') && (
                  <button onClick={goToMe} style={{ background: 'var(--acc)', color: '#fff', border: 'none', borderRadius: 999, padding: '6px 13px', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>Add</button>
                )}
                {!st.done && !st.action && st.waiting && <span style={{ fontSize: 10.5, color: 'var(--t4)' }}>{st.waiting}</span>}
              </div>
            ))}
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--t4)', marginTop: 10, lineHeight: 1.5 }}>
            {/* 5.12.57: the venue's work document (Right to Work in the UK, Form I-9 in the US). */}
            Your {snap?.region?.workDocLabel || DOC_INFO.RTW.label} upload is reviewed by a manager before it counts.
          </div>
        </div>
      )}

      {training.map(t => <TrainingCard key={t.id} t={t} onChanged={onChanged} tick={tick} busyTask={busyTask} setErr={setErr} />)}
    </div>
  );
}

// One training module: what to read, what to open, then the agreement.
function TrainingCard({ t, onChanged, tick, busyTask, setErr }) {
  const [agree, setAgree] = useState(false);
  const [busy, setBusy] = useState(false);
  const [opening, setOpening] = useState('');
  const allOpened = t.files.every(f => f.opened);
  const allTicked = t.tasks.every(x => x.done);
  const canAttest = allOpened && allTicked && agree && !busy;

  const openFile = async (f) => {
    setOpening(f.id); setErr('');
    try {
      const { url } = await withJwt({ action: 'training_file_url', assignment_id: t.id, file_id: f.id });
      window.open(url, '_blank', 'noopener');
      await onChanged();                     // records that they opened it
    } catch (e) { setErr(e.message); }
    finally { setOpening(''); }
  };

  const attest = async () => {
    setBusy(true); setErr('');
    try { await withJwt({ action: 'training_attest', assignment_id: t.id, agree: true }); await onChanged(); }
    catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  };

  return (
    <div className="sv-glass" style={glass}>
      <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <span style={{ fontSize: 14.5, fontWeight: 800, flex: 1 }}>{t.name}</span>
        {t.status === 'complete'
          ? <b style={{ color: 'var(--grn)', fontSize: 11.5 }}>Completed ✓</b>
          : t.overdue
            ? <b style={{ color: 'var(--red)', fontSize: 11.5 }}>Overdue — was due {fmtDay(t.due)}</b>
            : t.due && <span style={{ fontSize: 11, color: 'var(--t4)' }}>Due {fmtDay(t.due)}</span>}
      </div>
      {t.description && <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 4, lineHeight: 1.5 }}>{t.description}</div>}

      {t.content && (
        <div style={{ fontSize: 13.5, lineHeight: 1.65, whiteSpace: 'pre-wrap', marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--bdr)' }}>{t.content}</div>
      )}

      {t.files.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <div style={{ fontSize: 10.5, fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--t4)', marginBottom: 6 }}>Materials — open each one</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            {t.files.map(f => (
              <button key={f.id} onClick={() => openFile(f)} disabled={!!opening}
                style={{ display: 'flex', alignItems: 'center', gap: 9, width: '100%', textAlign: 'left', padding: '10px 12px', borderRadius: 10, cursor: 'pointer', font: 'inherit', fontSize: 13, color: 'var(--t1)', background: 'var(--bg2)', border: `1px solid ${f.opened ? 'var(--grn-b)' : 'var(--bdr)'}` }}>
                <span style={{ width: 18, height: 18, borderRadius: '50%', flexShrink: 0, display: 'grid', placeItems: 'center', background: f.opened ? 'var(--grn)' : 'transparent', border: f.opened ? 'none' : '1px solid var(--bdr)', color: '#fff', fontSize: 10 }}>{f.opened ? '✓' : ''}</span>
                <span style={{ flex: 1, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
                <span style={{ fontSize: 11, color: 'var(--acc)', fontWeight: 700, flexShrink: 0 }}>{opening === f.id ? 'Opening…' : f.opened ? 'Read again' : 'Open'}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {t.tasks.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 12 }}>
          {t.tasks.map(task => {
            const b = busyTask === `${t.id}:${task.id}`;
            return (
              <label key={task.id} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: t.status === 'complete' ? 'default' : 'pointer', opacity: b ? 0.5 : 1 }}>
                <input type="checkbox" checked={task.done} disabled={b || t.status === 'complete'} onChange={() => tick(t.id, task.id, !task.done)} style={{ marginTop: 2 }} />
                <span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: task.done ? 'var(--t3)' : 'var(--t1)', textDecoration: task.done ? 'line-through' : 'none' }}>{task.title}</span>
                  {task.detail && <span style={{ display: 'block', fontSize: 11.5, color: 'var(--t4)', marginTop: 2, lineHeight: 1.45 }}>{task.detail}</span>}
                </span>
              </label>
            );
          })}
        </div>
      )}

      {/* The agreement — this is what completes the module. */}
      {t.status === 'complete' ? (
        <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--bdr)', fontSize: 11.5, color: 'var(--t3)' }}>
          You confirmed this on {fmtStamp(t.attestedAt || t.completedAt)}.
        </div>
      ) : (
        <div style={{ marginTop: 14, paddingTop: 12, borderTop: '1px solid var(--bdr)' }}>
          <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer' }}>
            <input type="checkbox" checked={agree} onChange={e => setAgree(e.target.checked)} style={{ marginTop: 3 }} />
            <span style={{ fontSize: 13, lineHeight: 1.5 }}>
              I confirm I have <b>completed and understood</b> this training.
            </span>
          </label>
          {!allOpened && <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 8 }}>Open every material above first.</div>}
          {allOpened && !allTicked && <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 8 }}>Check the box on every point above first.</div>}
          <div style={{ marginTop: 10 }}>
            <Primary disabled={!canAttest} onClick={attest}>{busy ? 'Recording…' : 'Confirm completed'}</Primary>
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--t4)', marginTop: 8, lineHeight: 1.5 }}>
            Your name and the date and time are recorded against this training.
          </div>
        </div>
      )}
    </div>
  );
}

function NewsTab({ snap }) {
  const items = snap?.announcements || [];
  if (!items.length) return <div className="sv-glass" style={glass}>No announcements right now.</div>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {items.map((a, i) => (
        <div key={i} className="sv-glass" style={glass}>
          <div style={{ fontSize: 14, lineHeight: 1.55, whiteSpace: 'pre-wrap' }}>{a.body}</div>
          <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 8 }}>{a.author || 'Management'}{a.site ? ` · ${a.site}` : ''} · {fmtStamp(a.at)}</div>
        </div>
      ))}
    </div>
  );
}

function SheetsTab({ snap }) {
  const rows = (snap?.timesheets || []).filter(t => t.out);
  if (!rows.length) return <div className="sv-glass" style={glass}>No timesheets in the last four weeks. Clock in as usual — they appear here after your shift.</div>;
  const totalH = rows.reduce((a, t) => a + (t.hours || 0), 0);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="sv-glass" style={{ ...glass, display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
        <span style={{ fontSize: 12, color: 'var(--t3)', fontWeight: 700 }}>Last 4 weeks</span>
        <span className="mono" style={{ fontSize: 16, fontWeight: 800 }}>{hm(totalH)}</span>
      </div>
      {rows.map((t, i) => (
        <div key={i} className="sv-glass" style={{ ...glass, display: 'flex', alignItems: 'center', gap: 12 }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: 13.5, fontWeight: 700 }}>{fmtStamp(t.in)}</div>
            <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 2 }}>{t.site ? `${t.site} · ` : ''}{t.breakMins ? `${t.breakMins}m break · ` : ''}{t.status}</div>
          </div>
          <div className="mono" style={{ fontSize: 14.5, fontWeight: 800 }}>{t.hours != null ? hm(t.hours) : '—'}</div>
        </div>
      ))}
    </div>
  );
}

function MeTab({ snap, onSaved, chat }) {
  const me = snap?.me || {};
  // 5.12.85: which ID number this venue's payroll uses ('ni', 'ssn4' or null). The server says; an
  // older server that does not is read as the region's answer, and before either the row is not shown.
  const idKind = me.idNumberKind ?? snap?.region?.idNumberKind ?? null;
  const idValue = idKind === 'ni' ? me.niNumber : idKind === 'ssn4' ? me.ssnLast4 : null;
  const [editing, setEditing] = useState(null);   // 'details' | 'bank' | null
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState('');
  const [form, setForm] = useState({});
  const detailsRef = useScrollIntoViewWhen(editing === 'details');
  // 5.12.89 (HR feedback, 23 Nov 2026: people typed a street and no postcode; Peter: "search and auto
  // populate"). The address is searched for (the same lookup the delivery checkout uses), fills the
  // address and the postcode, and both can still be typed by hand. A UK address needs its postcode.
  const country = snap?.region?.country || 'UK';
  const pcWord = postcodeWord(country);
  const pickedStreet = useRef(null);   // the search sets the box to line 1 only: keep the town too
  const bankRef = useScrollIntoViewWhen(editing === 'bank');

  const save = async (patch) => {
    setBusy(true); setErr(''); setSaved('');
    try {
      const { data: sess } = await supabase.auth.getSession();
      await callPortal({ action: 'update_details', patch }, sess?.session?.access_token);
      setEditing(null); setSaved('Saved');
      await onSaved();
    } catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <div className="sv-glass" style={glass}>
        <div style={{ fontSize: 16, fontWeight: 800 }}>{me.name}</div>
        <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 2 }}>{me.role || ''}{me.startDate ? ` · started ${fmtDay(me.startDate)}` : ''}</div>
        <div style={{ fontSize: 12.5, color: 'var(--t2)', marginTop: 10 }}>{me.email}<br />{me.mobile || 'No mobile on file'}</div>
        {(snap?.payRate || snap?.leave) && (
          <div style={{ display: 'flex', gap: 18, marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--bdr)' }}>
            {snap?.payRate && (
              <div>
                <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--t4)' }}>Pay rate</div>
                <div className="mono" style={{ fontSize: 15, fontWeight: 800, marginTop: 2 }}>
                  {snap.payRate.kind === 'hourly' ? `${wfMoneyText(snap.payRate.rate, 2, snap?.region?.currency || 'GBP')}/h` : `${snap?.region?.currencySymbol || '£'}${Math.round(snap.payRate.annual / 1000)}k/yr`}
                </div>
              </div>
            )}
            {snap?.leave && (
              <div>
                <div style={{ fontSize: 10, fontWeight: 700, letterSpacing: '.08em', textTransform: 'uppercase', color: 'var(--t4)' }}>{holidayWord(snap?.region)} accrued</div>
                <div className="mono" style={{ fontSize: 15, fontWeight: 800, marginTop: 2 }}>{hm(snap.leave.accruedHours)}</div>
              </div>
            )}
          </div>
        )}
      </div>

      {saved && <div style={{ color: 'var(--grn)', fontSize: 12.5, fontWeight: 700 }}>{saved}</div>}

      <div className="sv-glass" style={glass} ref={detailsRef}>
        <RowHead title="My details" onEdit={() => { setForm({ street: splitAddress(me.address, country).street, postcode: splitAddress(me.address, country).postcode, ecName: me.emergencyContact?.name || '', ecPhone: me.emergencyContact?.phone || '', ecRelation: me.emergencyContact?.relationship || '', dob: me.dob || '', idNumber: idKind === 'ni' ? formatNi(me.niNumber || '') : idKind === 'ssn4' ? (me.ssnLast4 || '') : '' }); setErr(''); setEditing(editing === 'details' ? null : 'details'); }} open={editing === 'details'} />
        {editing !== 'details' ? (
          <div style={{ fontSize: 12.5, color: 'var(--t2)', lineHeight: 1.6 }}>
            {me.address || 'No address on file'}<br />
            {addressIncomplete(me.address, country) && <><span style={{ color: 'var(--amber)', fontWeight: 700 }}>Your address has no {venueWord('postcode', { country })}. Tap Edit and add it: payroll needs it.</span><br /></>}
            Emergency contact: {me.emergencyContact?.name ? `${me.emergencyContact.name} (${me.emergencyContact.relationship || 'contact'}) ${me.emergencyContact.phone || ''}` : 'none on file'}<br />
            {/* 5.12.85: their own date of birth and ID number (support ticket 20 Nov 2026: never shown before). */}
            Date of birth: {me.dob ? fmtDob(me.dob) : 'not on file'}
            {idKind && <><br />{ID_WORDS[idKind]}: {idValue ? <b className="mono">{idKind === 'ni' ? formatNi(idValue) : `***-**-${idValue}`}</b> : 'not on file'}</>}
          </div>
        ) : (
          <div>
            <div style={{ marginBottom: 12 }}>
              <span style={{ display: 'block', fontSize: 11, fontWeight: 700, color: 'var(--t3)', marginBottom: 5, letterSpacing: '.04em', textTransform: 'uppercase' }}>Home address</span>
              <AddressAutocomplete
                types="address"
                value={form.street || ''}
                country={country === 'US' ? 'us' : country === 'IE' ? 'ie' : 'gb'}
                placeholder="Start typing your address to search"
                inputStyle={{ width: '100%', padding: '12px 14px', borderRadius: 12, border: '1px solid var(--bdr)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 15, fontFamily: 'inherit', boxSizing: 'border-box' }}
                onSelect={(found) => {
                  const got = fromLookup(found, country);
                  pickedStreet.current = got.street || null;
                  // A pick replaces the postcode too: a result with none clears the box, so a new street is
                  // never saved with the old postcode.
                  setForm(f => (got.street ? { ...f, street: got.street, postcode: got.postcode } : f));
                }}
                onChangeText={(text) => {
                  const keep = pickedStreet.current; pickedStreet.current = null;
                  setForm(f => ({ ...f, street: keep || text }));
                }}
              />
              <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 5, lineHeight: 1.45 }}>House number, street and town. Pick your address from the list, or type it in full.</div>
            </div>
            <Field label={`${pcWord}${postcodeRequired(country) ? '' : ' (optional)'}`} value={form.postcode || ''} onChange={e => setForm(f => ({ ...f, postcode: e.target.value.toUpperCase().slice(0, 10) }))} placeholder={postcodeExample(country)} autoCapitalize="characters" autoCorrect="off" spellCheck={false} autoComplete="postal-code" />
            <Field label="Emergency contact name" value={form.ecName} onChange={e => setForm(f => ({ ...f, ecName: e.target.value }))} />
            <Field label="Their phone" value={form.ecPhone} onChange={e => setForm(f => ({ ...f, ecPhone: e.target.value }))} inputMode="tel" />
            <Field label="Relationship" value={form.ecRelation} onChange={e => setForm(f => ({ ...f, ecRelation: e.target.value }))} placeholder="e.g. partner, parent" />
            <Field label="Date of birth" type="date" value={form.dob || ''} onChange={e => setForm(f => ({ ...f, dob: e.target.value }))} />
            {idKind === 'ni' && <Field label="National Insurance number" value={form.idNumber || ''} onChange={e => setForm(f => ({ ...f, idNumber: e.target.value.toUpperCase().replace(/[^A-Z0-9 ]/g, '').slice(0, 13) }))} placeholder="AB 12 34 56 C" autoCapitalize="characters" autoCorrect="off" spellCheck={false} />}
            {idKind === 'ssn4' && <Field label="SSN last 4" value={form.idNumber || ''} onChange={e => setForm(f => ({ ...f, idNumber: e.target.value.replace(/\D/g, '').slice(0, 4) }))} inputMode="numeric" placeholder="1234" />}
            <div style={{ fontSize: 11, color: 'var(--t4)', lineHeight: 1.5, marginBottom: 12 }}>Your manager is told when an {idKind === 'ssn4' ? 'SSN' : 'ID number'} already on file is changed. It protects your pay.</div>
            <ErrLine>{err}</ErrLine>
            <Primary disabled={busy} onClick={() => {
              // 5.12.85: the same rules the server applies, so the person sees why before the round trip.
              // The address is checked, and sent, only when it has changed (the server's rule too): someone
              // with an old address and no postcode can still save their emergency contact. The amber line
              // above keeps asking them for the postcode.
              const nextAddress = joinAddress(form.street, form.postcode, country);
              const before = splitAddress(me.address, country);
              const addressChanged = String(form.street || '').trim() !== before.street || String(form.postcode || '').trim().toUpperCase() !== before.postcode;
              const problem = (addressChanged ? addressProblem(form.street, form.postcode, country) : null) || dobProblem(form.dob) || (idKind === 'ni' ? niProblem(form.idNumber) : idKind === 'ssn4' ? ssnLast4Problem(form.idNumber) : null);
              if (problem) { setErr(problem); return; }
              save({
                ...(addressChanged ? { address: nextAddress } : {}), emergencyContact: { name: form.ecName, phone: form.ecPhone, relationship: form.ecRelation },
                dob: form.dob || '',
                ...(idKind === 'ni' ? { niNumber: form.idNumber || '' } : idKind === 'ssn4' ? { ssnLast4: form.idNumber || '' } : {}),
              });
            }}>{busy ? 'Saving…' : 'Save details'}</Primary>
          </div>
        )}
      </div>

      {/* MARKER 5.11.109 staff app Me chat notifications: the person's own Quiet when off shift. */}
      <ChatQuiet chat={chat} />
      <TextsSetting texts={snap?.texts} call={withJwt} onSaved={onSaved} />

      {/* v5.11.101: a US venue pays through its payroll provider, which holds bank details. */}
      {snap?.region?.bankDetails === false ? (
        <div className="sv-glass" style={{ ...glass, fontSize: 12.5, color: 'var(--t2)' }}>Your pay goes through the venue's payroll provider, which holds your bank details. Ask your manager to change them.</div>
      ) : (
      <div className="sv-glass" style={glass} ref={bankRef}>
        <RowHead title="Bank details" onEdit={() => { setForm({ sortCode: '', account: '', accountName: me.bankAccountName || '' }); setEditing(editing === 'bank' ? null : 'bank'); }} open={editing === 'bank'} />
        {editing !== 'bank' ? (
          <div style={{ fontSize: 12.5, color: 'var(--t2)' }}>
            {me.bankMasked ? <>Account ending <b className="mono">{String(me.bankMasked).slice(-4)}</b> · {venueWord('sort code', { country })} <b className="mono">{me.bankSortCode}</b>{me.bankAccountName ? <> · {me.bankAccountName}</> : null}</> : 'No bank details on file — add them so you can be paid.'}
          </div>
        ) : (
          <div>
            <Field label={venueWord('Sort code', { country })} value={form.sortCode} onChange={e => setForm(f => ({ ...f, sortCode: e.target.value }))} inputMode="numeric" placeholder="00-00-00" />
            <Field label="Account number" value={form.account} onChange={e => setForm(f => ({ ...f, account: e.target.value }))} inputMode="numeric" placeholder="8 digits" />
            <Field label="Account holder name" value={form.accountName} onChange={e => setForm(f => ({ ...f, accountName: e.target.value }))} placeholder="As it appears at the bank" />
            <div style={{ fontSize: 11, color: 'var(--t4)', lineHeight: 1.5, marginBottom: 12 }}>Your manager is notified whenever bank details change — it protects your pay.</div>
            <ErrLine>{err}</ErrLine>
            <Primary disabled={busy || !form.sortCode || !form.account} onClick={() => save({ bank: { sortCode: form.sortCode, account: form.account, accountName: form.accountName } })}>{busy ? 'Saving…' : 'Save bank details'}</Primary>
          </div>
        )}
      </div>
      )}
    </div>
  );
}

// Opening a form below the fold left the Save button off-screen behind the tab
// bar. Bring the whole panel into view once it renders.
function useScrollIntoViewWhen(active) {
  const ref = useRef(null);
  useEffect(() => {
    if (!active || !ref.current) return;
    const id = setTimeout(() => {
      try { ref.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); } catch { /* older browsers */ }
    }, 60);
    return () => clearTimeout(id);
  }, [active]);
  return ref;
}

// 5.11.109: Me, Chat notifications. Every chat message pings the phone by default; a person can
// choose Quiet when off shift for themselves (team-chat me.quiet, chat_profiles.quiet_off_shift).
// Urgent announcements and @mentions from a manager always come through.
function ChatQuiet({ chat }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const who = chat?.who;
  if (!who?.ok || who.chat_off) return null;
  const mine = who.my_quiet_off_shift === true;
  const company = who.settings?.quiet_off_shift === true;
  const flip = async () => {
    setBusy(true); setErr('');
    const r = await chat.call({ action: 'me.quiet', on: !mine });
    setBusy(false);
    if (!r?.ok) { setErr(r?.message || 'That did not save. Try again.'); return; }
    chat.setWho({ ...who, my_quiet_off_shift: r.my_quiet_off_shift === true });
  };
  return (
    <div className="sv-glass" style={glass}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
        <div style={{ flex: 1 }}>
          <div style={{ fontSize: 13.5, fontWeight: 800 }}>Quiet when off shift</div>
          <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 4, lineHeight: 1.5 }}>
            {mine || company
              ? 'When you are not on shift, only urgent announcements and @mentions from a manager ping your phone.'
              : 'Every chat message pings your phone. Turn this on to keep it quiet when you are not on shift.'}
            {company && ' Your company has this on for everyone.'}
          </div>
        </div>
        <button onClick={flip} disabled={busy} role="switch" aria-checked={mine} aria-label="Quiet when off shift"
          style={{ width: 48, height: 28, borderRadius: 999, border: 'none', cursor: 'pointer', position: 'relative', flexShrink: 0, background: mine ? 'var(--acc)' : 'var(--bdr)', opacity: busy ? 0.6 : 1 }}>
          <span style={{ position: 'absolute', top: 3, left: mine ? 23 : 3, width: 22, height: 22, borderRadius: 999, background: '#fff', transition: 'left .15s' }} />
        </button>
      </div>
      {err && <div style={{ color: 'var(--red)', fontSize: 12, fontWeight: 600, marginTop: 8 }}>{err}</div>}
    </div>
  );
}

function RowHead({ title, onEdit, open }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
      <span style={{ fontSize: 13.5, fontWeight: 800 }}>{title}</span>
      <button onClick={onEdit} style={{ background: 'none', border: '1px solid var(--bdr)', borderRadius: 999, padding: '5px 12px', color: open ? 'var(--t3)' : 'var(--acc)', fontSize: 12, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' }}>{open ? 'Cancel' : 'Edit'}</button>
    </div>
  );
}

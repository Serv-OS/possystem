// src/backoffice/sections/UrbanPiperCard.jsx
//
// Back Office, 3rd Party orders: the UrbanPiper card (Stage 4 of the UrbanPiper build). Connect a
// venue, see each delivery app's live state, send the store details, the menu (with the warnings
// before and the errors after: showing UrbanPiper's callback errors in the POS system is a
// certification rule) and the stock, pause orders, and the order settings the POS reads.
//
// Talks only to the urbanpiper-* edge functions through lib/urbanpiper.js; the key lives server
// side. In demo / mock mode lib/urbanpiper.js answers with made up data, so the card can be seen.
// The words and rules are in urbanpiperCardModel.js (node tested); this file only draws them.
// Built to the Back Office design language: 17px text, 48px buttons, plain words.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  urbanpiperStatus, urbanpiperConnect, urbanpiperSaveStore, urbanpiperSetPolicy, urbanpiperRegisterWebhooks,
  urbanpiperDisconnect, urbanpiperPreviewMenu, urbanpiperSendMenu, urbanpiperResyncStock,
  urbanpiperPause, urbanpiperResume, urbanpiperMenus, urbanpiperRefsData, urbanpiperCategories, urbanpiperIsDemo, urbanpiperMenuRefs,
} from '../../lib/urbanpiper';
import {
  setUrbanpiperConnected, setUrbanpiperAutoReceipt, setUrbanpiperDefaultPrep, setUrbanpiperPaused,
} from '../../lib/deliveryAppPush';
import { PAUSE_CHOICES, pausedWords, activePause } from '../../lib/urbanpiperPos.js';
import {
  platformName, introSentence, platformRows, menuStateWords, countsWords,
  warningSentence, errorSentence, sentenceList, DAYS, storeFormFrom, storeFormProblems, storeBodyFrom,
  copyMondayToAll, connectProblem, acceptsFor, settingsPlatforms, prepMinutesProblem, refsCsv, whenWords,
  menuStepWords, publishLines, splitAlcoholWarnings, alcoholSentence, stockErrorSentence, keyWords,
  refsCsvFromRows, autoAcceptFor, isTabletOnly, tabletOnlyReason, storePlatformChoices,
} from './urbanpiperCardModel.js';
import { venueWord } from '../../lib/venueWords.js';
import { DEFAULT_PREP_MINUTES } from '../../lib/urbanpiperPos.js';
import { svBtn, svBtnGo, svBtnSmall, svField, svLabel } from '../kit/svKit.js';
import { Icon } from '../../components/ServOSIcons';

const TONE = { good: 'var(--grn)', warn: 'var(--orn)', bad: 'var(--red)', quiet: 'var(--t3)' };
const tint = (tone) => `color-mix(in srgb, ${TONE[tone] || TONE.quiet} 14%, transparent)`;

const S = {
  card: { background: 'var(--bg2)', border: '1px solid var(--bdr)', borderRadius: 18, padding: '20px 22px', boxSizing: 'border-box', fontSize: 17, lineHeight: 1.5, color: 'var(--t1)', minWidth: 0 },
  head: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' },
  title: { display: 'flex', alignItems: 'center', gap: 10, fontSize: 21, fontWeight: 700, margin: 0 },
  sub: { margin: '6px 0 0', fontSize: 17, color: 'var(--t2)' },
  h3: { fontSize: 17, fontWeight: 700, margin: '0 0 8px' },
  quiet: { fontSize: 15, color: 'var(--t3)', margin: '6px 0 0' },
  pill: (tone) => ({ display: 'inline-flex', alignItems: 'center', minHeight: 32, padding: '2px 12px', borderRadius: 99, fontSize: 15, fontWeight: 700, background: tint(tone), color: TONE[tone] || TONE.quiet, whiteSpace: 'nowrap' }),
  box: (tone) => ({ padding: '12px 14px', borderRadius: 12, background: tint(tone), color: 'var(--t1)', borderLeft: `4px solid ${TONE[tone] || TONE.quiet}`, fontSize: 17 }),
  row: { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' },
  section: { padding: '18px 0', borderTop: '1px solid var(--bdr)' },
  list: { margin: '8px 0 0', paddingLeft: 22 },
  appRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 0', borderBottom: '1px solid var(--bdr)', flexWrap: 'wrap' },
  grid2: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14 },
  check: { display: 'flex', alignItems: 'center', gap: 10, minHeight: 44, cursor: 'pointer', fontSize: 17 },
  box18: { width: 22, height: 22, accentColor: 'var(--grn)', flexShrink: 0 },
  time: { ...svField, width: 130, minHeight: 44, padding: '8px 10px' },
  num: { ...svField, width: 110 },
};
const btnDanger = { ...svBtn, color: 'var(--red)', borderColor: 'var(--red-b)' };
const btnAmber = { ...svBtn, background: 'var(--orn)', color: '#1a1206', borderColor: 'transparent' };
const chip = (on) => ({ ...svBtnSmall, background: on ? 'var(--grn-d)' : 'var(--bg)', borderColor: on ? 'var(--grn)' : 'var(--bdr2)', color: 'var(--t1)' });

const CSS = `
.upc input:focus-visible,.upc button:focus-visible{outline:3px solid var(--grn);outline-offset:2px}
.upc button:disabled{opacity:.55;cursor:default}
.upc-tabs{display:flex;gap:4px;flex-wrap:wrap;border-bottom:1px solid var(--bdr);margin:18px 0 4px}
.upc-tab{min-height:48px;padding:0 14px;border:none;background:none;cursor:pointer;font-family:inherit;font-size:17px;font-weight:600;color:var(--t3);border-bottom:3px solid transparent;margin-bottom:-1px}
.upc-tab[aria-selected=true]{color:var(--t1);font-weight:700;border-bottom-color:var(--grn)}
.upc-day{display:grid;grid-template-columns:120px minmax(0,1fr);gap:10px;align-items:start;padding:10px 0;border-bottom:1px solid var(--bdr)}
@media (max-width:560px){.upc-day{grid-template-columns:1fr}}
.upc-slot{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:6px}
`;

const POLL_MS = urbanpiperIsDemo ? 3000 : 15000;

function friendly(e) {
  const m = String(e?.message || e || '');
  if (/Failed to send a request|Function not found|fetch|NetworkError|Load failed/i.test(m)) return 'ServOS could not reach UrbanPiper just now. Try again in a minute.';
  return m || 'Something went wrong. Try again.';
}

function Lines({ list, toSentence, tone }) {
  const { lines, more } = sentenceList(list, toSentence);
  if (!lines.length) return null;
  return (
    <ul style={{ ...S.list, color: tone === 'bad' ? 'var(--t1)' : undefined }}>
      {lines.map((l) => <li key={l} style={{ margin: '4px 0' }}>{l}</li>)}
      {more > 0 && <li style={{ margin: '4px 0', color: 'var(--t3)' }}>and {more} more</li>}
    </ul>
  );
}

export default function UrbanPiperCard({ locationId, country = 'GB' }) {
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null); // { kind: 'ok' | 'err', text }
  const [tab, setTab] = useState('apps');
  const nowMs = Date.now();
  const when = useCallback((t) => whenWords(t, Date.now()), []);

  const refresh = useCallback(async () => {
    if (!locationId) return null;
    try {
      const s = await urbanpiperStatus(locationId);
      setStatus(s);
      // The POS reads these (lib/deliveryAppPush): connected, receipt, prep minutes, pause.
      setUrbanpiperConnected(locationId, !!s.connected);
      setUrbanpiperAutoReceipt(locationId, s.policy?.auto_print_receipt !== false);
      setUrbanpiperDefaultPrep(locationId, s.policy?.default_prep_minutes);
      setUrbanpiperPaused(locationId, s.paused || null);
      return s;
    } catch (e) {
      setMsg({ kind: 'err', text: friendly(e) });
      setStatus((cur) => cur || { connected: false });
      return null;
    }
  }, [locationId]);

  useEffect(() => { setLoading(true); refresh().finally(() => setLoading(false)); }, [refresh]);

  // While a menu send waits for UrbanPiper's answer, look again now and then.
  const menuBusy = menuStateWords(status?.menu).busy;
  useEffect(() => {
    if (!menuBusy) return undefined;
    const t = setTimeout(() => { refresh(); }, POLL_MS);
    return () => clearTimeout(t);
  }, [menuBusy, status, refresh]);

  const run = useCallback(async (key, fn, okText) => {
    setBusy(key); setMsg(null);
    try {
      const r = await fn();
      // The card shows the new state first, then says it worked (a failed re-read keeps its error).
      const fresh = await refresh();
      // okText: words, or a function of the answer giving words or { kind, text } (kind ok | warn | err)
      const said = okText && fresh ? (typeof okText === 'function' ? okText(r) : okText) : null;
      if (said) setMsg(typeof said === 'string' ? { kind: 'ok', text: said } : said);
      return r;
    } catch (e) {
      setMsg({ kind: 'err', text: friendly(e) });
      return null;
    } finally { setBusy(''); }
  }, [refresh]);

  if (!locationId) return null;

  const connected = !!status?.connected;

  return (
    <section className="upc" style={S.card} aria-labelledby="upc-title" data-upc-state={loading ? 'loading' : connected ? 'connected' : 'not-connected'}>
      <style>{CSS}</style>
      <div style={S.head}>
        <h2 id="upc-title" style={S.title}><Icon name="scooter" size={22} />UrbanPiper</h2>
        {!loading && <span style={S.pill(connected ? 'good' : 'quiet')}>{connected ? 'Connected' : 'Not connected'}</span>}
      </div>
      {urbanpiperIsDemo && <p style={S.quiet}>Demo mode: made up data, nothing is sent.</p>}
      {msg && <div role="status" aria-live="polite" style={{ ...S.box(msg.kind === 'err' ? 'bad' : msg.kind === 'warn' ? 'warn' : 'good'), marginTop: 12 }}>{msg.text}</div>}

      {loading ? <p style={S.sub}>Loading</p>
        : !connected ? <ConnectForm status={status} country={country} busy={busy} run={run} locationId={locationId} />
          : (
            <>
              <p style={S.sub}>Business id <b style={{ fontFamily: 'var(--font-mono, monospace)' }}>{status.biz_id || 'not set'}</b>. {keyWords(status.own_key)}.</p>
              <div className="upc-tabs" role="tablist" aria-label="UrbanPiper">
                {[['apps', 'Delivery apps'], ['store', 'Store details'], ['menu', 'Menu and stock'], ['pause', 'Pause orders'], ['settings', 'Settings']].map(([id, label]) => (
                  <button key={id} type="button" role="tab" aria-selected={tab === id} className="upc-tab" onClick={() => { setTab(id); setMsg(null); }}>{label}</button>
                ))}
              </div>
              {tab === 'apps' && <AppsTab status={status} busy={busy} run={run} locationId={locationId} when={when} nowMs={nowMs} />}
              {tab === 'store' && <StoreTab status={status} country={country} busy={busy} run={run} locationId={locationId} when={when} />}
              {tab === 'menu' && <MenuTab status={status} busy={busy} run={run} locationId={locationId} when={when} setMsg={setMsg} setBusy={setBusy} />}
              {tab === 'pause' && <PauseTab status={status} country={country} busy={busy} run={run} locationId={locationId} nowMs={nowMs} />}
              {tab === 'settings' && <SettingsTab status={status} country={country} busy={busy} run={run} locationId={locationId} />}
            </>
          )}
    </section>
  );
}

// ── Not connected ────────────────────────────────────────────────────────────

function ConnectForm({ status, country, busy, run, locationId }) {
  const [f, setF] = useState({ biz_id: '', api_username: '', api_key: '' });
  const [problem, setProblem] = useState(null);
  const configured = status?.configured !== false;
  const go = (e) => {
    e.preventDefault();
    const p = connectProblem(f, { configured });
    setProblem(p);
    if (p) return;
    run('connect', () => urbanpiperConnect(locationId, f), 'Connected to UrbanPiper.');
  };
  return (
    <form onSubmit={go} style={{ marginTop: 14 }} noValidate>
      <p style={{ margin: '0 0 16px' }}>{introSentence(country)}</p>
      <label style={svLabel} htmlFor="upc-biz">Business id (Biz id)</label>
      <input id="upc-biz" style={{ ...svField, maxWidth: 320 }} inputMode="numeric" autoComplete="off" value={f.biz_id}
        onChange={(e) => setF({ ...f, biz_id: e.target.value })} />
      <div style={{ ...S.grid2, marginTop: 14 }}>
        <div>
          <label style={svLabel} htmlFor="upc-user">API user (you can leave this empty)</label>
          <input id="upc-user" style={svField} autoComplete="off" value={f.api_username} onChange={(e) => setF({ ...f, api_username: e.target.value })} />
        </div>
        <div>
          <label style={svLabel} htmlFor="upc-key">API key (you can leave this empty)</label>
          <input id="upc-key" type="password" style={svField} autoComplete="new-password" value={f.api_key} onChange={(e) => setF({ ...f, api_key: e.target.value })} />
        </div>
      </div>
      <p style={S.quiet}>
        {configured
          ? 'Leave the API user and key empty when ServOS holds the UrbanPiper key for you. A key you type is kept by ServOS and never shown again.'
          : 'ServOS has no UrbanPiper key yet, so type the API user and key UrbanPiper gave you. It is kept by ServOS and never shown again.'}
      </p>
      {problem && <div role="alert" style={{ ...S.box('bad'), marginTop: 12 }}>{problem}</div>}
      <div style={{ ...S.row, marginTop: 16 }}>
        <button type="submit" style={svBtnGo} disabled={busy === 'connect'}>{busy === 'connect' ? 'Connecting' : 'Connect'}</button>
      </div>
    </form>
  );
}

// ── Delivery apps ────────────────────────────────────────────────────────────

function AppsTab({ status, busy, run, locationId, when, nowMs }) {
  const rows = platformRows(status);
  const paused = pausedWords(status.paused, { nowMs, nameOf: platformName, timeOf: (t) => when(t).replace(/^today at /, '') });
  const hooks = status.webhooks || {};
  return (
    <div>
      {paused && <div style={{ ...S.box('warn'), marginTop: 14 }}>{paused}</div>}
      {hooks.ok === false && (
        <div style={{ ...S.box('bad'), marginTop: 14 }}>
          UrbanPiper is not set to send orders to ServOS yet, so no orders can come in.
          {hooks.error && <div style={{ fontSize: 15, marginTop: 4 }}>{hooks.error}</div>}
          <div style={{ ...S.row, marginTop: 10 }}>
            <button type="button" style={svBtn} disabled={busy === 'hooks'}
              onClick={() => run('hooks', () => urbanpiperRegisterWebhooks(locationId), 'UrbanPiper will now send orders to ServOS.')}>
              {busy === 'hooks' ? 'Setting up' : 'Set it up again'}
            </button>
          </div>
        </div>
      )}
      <div style={{ marginTop: 8 }}>
        {rows.length === 0
          ? <p style={S.sub}>No delivery apps yet. Pick them in Store details, then press Save and send.</p>
          : rows.map((r) => (
            <div key={r.code} style={S.appRow}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 700 }}>{r.name}</div>
                {r.updatedAt && <div style={{ fontSize: 15, color: 'var(--t3)' }}>Changed {when(r.updatedAt)}</div>}
                {r.why && <div style={{ fontSize: 15, color: 'var(--t2)' }}>{r.why}</div>}
              </div>
              <span style={S.pill(r.tone)}>{r.words}</span>
            </div>
          ))}
      </div>
      <p style={S.quiet}>A new delivery app reads &quot;Waiting for UrbanPiper to link it&quot; until UrbanPiper links it to your listing. This usually takes 2 to 3 working days.</p>
      <p style={S.quiet}>Last order: {when(status.last_order_at)}.</p>
      {Number(status.events_waiting) > 0 && <p style={S.quiet}>ServOS is still reading {status.events_waiting} {Number(status.events_waiting) === 1 ? 'message' : 'messages'} from UrbanPiper.</p>}
    </div>
  );
}

// ── Store details ────────────────────────────────────────────────────────────

function StoreTab({ status, country, busy, run, locationId, when }) {
  const [f, setF] = useState(() => storeFormFrom(status, country));
  const [problems, setProblems] = useState([]);
  const set = (k, v) => setF((cur) => ({ ...cur, [k]: v }));
  const setDay = (day, slots) => setF((cur) => ({ ...cur, timings: cur.timings.map((d) => (d.day === day ? { ...d, slots } : d)) }));
  const togglePlatform = (code) => set('platforms', f.platforms.includes(code) ? f.platforms.filter((p) => p !== code) : [...f.platforms, code]);
  const save = (e) => {
    e.preventDefault();
    const p = storeFormProblems(f);
    setProblems(p);
    if (p.length) return;
    run('store', () => urbanpiperSaveStore(locationId, storeBodyFrom(f)), (r) => {
      const notes = (r?.warnings || []).map((w) => String(w?.message || '').trim()).filter(Boolean);
      return notes.length ? { kind: 'warn', text: `Saved and sent to UrbanPiper. Check: ${notes.join(' ')}` } : 'Saved and sent to UrbanPiper.';
    });
  };
  const field = (k, label, extra = {}) => (
    <div>
      <label style={svLabel} htmlFor={`upc-${k}`}>{label}</label>
      <input id={`upc-${k}`} style={svField} value={f[k]} onChange={(e) => set(k, e.target.value)} {...extra} />
    </div>
  );
  return (
    <form onSubmit={save} noValidate style={{ marginTop: 14 }}>
      <div style={S.grid2}>
        {field('name', 'Site name')}
        {field('phone', 'Phone', { inputMode: 'tel' })}
        {field('address', 'Address')}
        {field('city', 'Town or city')}
        {field('zip', country === 'US' ? 'ZIP code' : 'Postcode')}
        {field('email', 'Email for order problems', { type: 'email', inputMode: 'email' })}
      </div>

      <div style={S.section}>
        <h3 style={S.h3}>Delivery apps</h3>
        <div style={S.row}>
          {/* Round 3: only this country's apps (and any already picked) */}
          {storePlatformChoices(country, f.platforms).map((code) => (
            <label key={code} style={{ ...S.check, paddingRight: 8 }}>
              <input type="checkbox" style={S.box18} checked={f.platforms.includes(code)} onChange={() => togglePlatform(code)} />
              {platformName(code)}
            </label>
          ))}
        </div>
      </div>

      <div style={S.section}>
        <h3 style={S.h3}>Opening times</h3>
        {f.timings.map((d) => (
          <div key={d.day} className="upc-day">
            <div style={{ fontWeight: 700, paddingTop: 8 }}>{DAYS.find(([k]) => k === d.day)?.[1]}</div>
            <div>
              {d.slots.length === 0 && <div style={{ color: 'var(--t3)', padding: '8px 0' }}>Closed</div>}
              {d.slots.map((s, i) => (
                <div key={i} className="upc-slot">
                  <input type="time" aria-label={`${d.day} opens`} style={S.time} value={s.start}
                    onChange={(e) => setDay(d.day, d.slots.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} />
                  <span>to</span>
                  <input type="time" aria-label={`${d.day} closes`} style={S.time} value={s.end}
                    onChange={(e) => setDay(d.day, d.slots.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} />
                  <button type="button" style={svBtnSmall} onClick={() => setDay(d.day, d.slots.filter((_, j) => j !== i))}>Remove</button>
                </div>
              ))}
              <button type="button" style={svBtnSmall} onClick={() => setDay(d.day, [...d.slots, { start: '11:00', end: '22:00' }])}>
                {d.slots.length ? 'Add more hours' : 'Add hours'}
              </button>
            </div>
          </div>
        ))}
        <div style={{ ...S.row, marginTop: 12 }}>
          <button type="button" style={svBtnSmall} onClick={() => set('timings', copyMondayToAll(f.timings))}>Use Monday&apos;s hours every day</button>
        </div>
      </div>

      <div style={S.section}>
        <div style={S.grid2}>
          <div>
            <label style={svLabel} htmlFor="upc-pick">{venueWord('Collection', { country })} ready in (minutes)</label>
            <input id="upc-pick" type="number" min="0" style={S.num} value={f.min_pickup_minutes} onChange={(e) => set('min_pickup_minutes', e.target.value)} />
          </div>
          <div>
            <label style={svLabel} htmlFor="upc-del">Delivery takes (minutes)</label>
            <input id="upc-del" type="number" min="0" style={S.num} value={f.min_delivery_minutes} onChange={(e) => set('min_delivery_minutes', e.target.value)} />
          </div>
        </div>
      </div>

      {status.store?.error && <div role="alert" style={{ ...S.box('bad'), marginBottom: 12 }}>UrbanPiper did not take the store details: {status.store.error}</div>}
      {problems.length > 0 && (
        <div role="alert" style={S.box('bad')}>
          Fix these first:
          <ul style={S.list}>{problems.map((p) => <li key={p}>{p}</li>)}</ul>
        </div>
      )}
      <div style={{ ...S.row, marginTop: 14 }}>
        <button type="submit" style={svBtnGo} disabled={busy === 'store'}>{busy === 'store' ? 'Sending' : 'Save and send'}</button>
        <span style={{ fontSize: 15, color: 'var(--t3)' }}>Last sent {when(status.store?.pushed_at)}.</span>
      </div>
    </form>
  );
}

// ── Menu and stock ───────────────────────────────────────────────────────────

function MenuTab({ status, busy, run, locationId, when, setMsg, setBusy }) {
  const [menus, setMenus] = useState(null);
  const [preview, setPreview] = useState(null);
  const [confirmFlush, setConfirmFlush] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    urbanpiperMenus(locationId).then((m) => { if (alive.current) setMenus(m); }).catch(() => { if (alive.current) setMenus([]); });
    return () => { alive.current = false; };
  }, [locationId]);

  const chosen = status.policy?.menu_ids || [];
  const toggleMenu = (id) => {
    const next = chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id];
    run('menus', () => urbanpiperSetPolicy(locationId, { menu_ids: next }));
  };
  const menu = status.menu || {};
  const state = menuStateWords(menu, when);
  const alcoholIds = Array.isArray(status.policy?.alcohol_category_ids) ? status.policy.alcohol_category_ids : null;
  const check = async () => {
    const r = await run('preview', () => urbanpiperPreviewMenu(locationId));
    if (r) setPreview({ warnings: r.warnings || [], counts: r.counts || null });
  };
  const send = async () => {
    const r = await run('send', () => urbanpiperSendMenu(locationId), 'Menu sent. UrbanPiper checks it next; the answer shows here.');
    if (r) setPreview({ warnings: r.warnings || [], counts: menu.counts || null });
  };
  const download = async () => {
    setBusy('refs'); setMsg(null);
    try {
      // Round 2: the refs UrbanPiper really holds (what was last sent, right for a Multi site menu
      // too). Before any send, or on an older server, our own ids as before.
      let built = null;
      try {
        const r = await urbanpiperMenuRefs(locationId);
        if (Array.isArray(r?.rows) && r.rows.length) built = refsCsvFromRows(r.rows);
      } catch { /* fall back below */ }
      const { csv, count } = built || refsCsv(await urbanpiperRefsData(locationId));
      const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = 'urbanpiper-menu-refs.csv'; a.click(); URL.revokeObjectURL(a.href);
      setMsg({ kind: 'ok', text: `Downloaded ${count} menu refs.` });
    } catch (e) { setMsg({ kind: 'err', text: friendly(e) }); }
    setBusy('');
  };
  const warnings = preview?.warnings ?? null;

  return (
    <div>
      <div style={{ ...S.section, borderTop: 'none' }}>
        <h3 style={S.h3}>Menus that go to the delivery apps</h3>
        {menus === null ? <p style={S.quiet}>Loading menus</p>
          : menus.length === 0 ? <p style={S.quiet}>No menus found for this site.</p>
            : menus.map((m) => (
              <label key={m.id} style={S.check}>
                <input type="checkbox" style={S.box18} checked={chosen.includes(m.id)} disabled={busy === 'menus'} onChange={() => toggleMenu(m.id)} />
                {m.name}{m.is_active === false && <span style={{ color: 'var(--t3)', fontSize: 15 }}>(not in use)</span>}
              </label>
            ))}
        <p style={S.quiet}>{chosen.length ? `${chosen.length === 1 ? '1 menu goes' : `${chosen.length} menus go`}. Send the menu again after a change.` : 'None picked: every item that is on for delivery apps goes.'}</p>
      </div>

      <div style={S.section}>
        <h3 style={S.h3}>Menu</h3>
        <div style={S.box(state.tone)} data-upc-menu={menu.state || 'none'}>
          {state.words}
          {menu.last_push_at && <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 4 }}>Last sent {when(menu.last_push_at)}{countsWords(menu.counts) ? `: ${countsWords(menu.counts)}` : ''}.</div>}
          {state.busy && menuStepWords(menu.step) && <div style={{ fontSize: 15, color: 'var(--t2)', marginTop: 4 }}>{menuStepWords(menu.step)}</div>}
          {menu.error && <div style={{ marginTop: 6 }}>{menu.error}</div>}
          {publishLines(menu.publish).length > 0 && (
            <ul style={S.list}>{publishLines(menu.publish).map((l) => <li key={l.text} style={{ margin: '4px 0', color: l.tone === 'bad' ? 'var(--red)' : undefined }}>{l.text}</li>)}</ul>
          )}
          <Lines list={menu.errors} toSentence={errorSentence} tone="bad" />
        </div>
        {warnings && (() => {
          // Until the alcohol categories are picked every item asks the same thing: say it once.
          const { others, alcoholItems } = splitAlcoholWarnings(warnings);
          const alcohol = alcoholItems > 0 ? alcoholSentence(alcoholItems, alcoholIds) : null;
          const n = others.length + (alcohol ? 1 : 0);
          return (
            <div style={{ ...S.box(n ? 'warn' : 'good'), marginTop: 12 }} data-upc-warnings={n}>
              {n
                ? <>Check {n === 1 ? 'this' : `these ${n}`} before you send. The menu still goes, but the delivery apps may refuse {n === 1 ? 'it' : 'them'}:</>
                : 'No problems found. The menu is ready to send.'}
              {alcohol && <ul style={S.list}><li style={{ margin: '4px 0' }}>{alcohol}</li></ul>}
              <Lines list={others} toSentence={warningSentence} />
              {countsWords(preview.counts) && <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 6 }}>Ready to send {countsWords(preview.counts)}.</div>}
            </div>
          );
        })()}
        {alcoholIds == null && !warnings && <p style={S.quiet}>{alcoholSentence(0, null)}</p>}
        <div style={{ ...S.row, marginTop: 14 }}>
          <button type="button" style={svBtn} disabled={!!busy} onClick={check}>{busy === 'preview' ? 'Checking' : 'Check menu'}</button>
          <button type="button" style={svBtnGo} disabled={!!busy || state.busy} onClick={send}>{busy === 'send' ? 'Sending' : 'Send menu'}</button>
        </div>
        <label style={{ ...S.check, marginTop: 10 }}>
          <input type="checkbox" style={S.box18} checked={menu.auto !== false} disabled={busy === 'auto'}
            onChange={(e) => run('auto', () => urbanpiperSetPolicy(locationId, { auto_menu: e.target.checked }), 'Saved.')} />
          Send the menu to the delivery apps by itself when it changes
        </label>
        {!confirmFlush ? (
          <button type="button" style={{ ...svBtnSmall, marginTop: 8 }} disabled={!!busy || state.busy} onClick={() => setConfirmFlush(true)}>Replace the whole menu</button>
        ) : (
          <div role="alertdialog" aria-label="Replace the whole menu" style={{ ...S.box('warn'), marginTop: 10 }}>
            This clears the menu on UrbanPiper and sends it again from ServOS. Items can be off the delivery apps for a few minutes. Use it only when UrbanPiper&apos;s menu is out of step.
            <div style={{ ...S.row, marginTop: 10 }}>
              <button type="button" style={svBtn} onClick={() => setConfirmFlush(false)}>Keep it</button>
              <button type="button" style={{ ...svBtn, borderColor: 'var(--orn)' }} disabled={!!busy}
                onClick={async () => { setConfirmFlush(false); const r = await run('send', () => urbanpiperSendMenu(locationId, { flush: true }), 'The whole menu is on its way again. The answer shows here.'); if (r) setPreview({ warnings: r.warnings || [], counts: menu.counts || null }); }}>
                Replace the menu
              </button>
            </div>
          </div>
        )}
      </div>

      <div style={S.section}>
        <h3 style={S.h3}>Stock</h3>
        <p style={{ margin: 0 }}>Last sent {when(status.stock?.last_push_at)}.</p>
        <Lines list={status.stock?.errors} toSentence={stockErrorSentence} tone="bad" />
        <p style={S.quiet}>Sold out items go from the POS at once. Resync sends every item again.</p>
        <div style={{ ...S.row, marginTop: 12 }}>
          <button type="button" style={svBtn} disabled={busy === 'stock'}
            onClick={() => run('stock', () => urbanpiperResyncStock(locationId), (r) => (r?.skipped ? { kind: 'warn', text: r.skipped } : 'Stock sent to UrbanPiper.'))}>
            {busy === 'stock' ? 'Sending' : 'Resync stock'}
          </button>
          <button type="button" style={svBtn} disabled={busy === 'refs'} onClick={download}>
            <Icon name="download" size={18} />{busy === 'refs' ? 'Downloading' : 'Download menu refs'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Pause orders ─────────────────────────────────────────────────────────────

function PauseTab({ status, country, busy, run, locationId, nowMs }) {
  const [choice, setChoice] = useState('30');
  const [picked, setPicked] = useState([]); // empty = every delivery app
  const platforms = settingsPlatforms(status, country);
  const paused = activePause(status.paused, nowMs);
  const words = pausedWords(paused, { nowMs, nameOf: platformName, timeOf: (t) => whenWords(t, Date.now()).replace(/^today at /, '') });
  const toggle = (code) => setPicked((cur) => (cur.includes(code) ? cur.filter((c) => c !== code) : [...cur, code]));
  const minutes = PAUSE_CHOICES.find((c) => c.id === choice)?.minutes ?? null;
  return (
    <div style={{ marginTop: 14 }}>
      {paused ? (
        <div style={S.box('warn')}>
          {words}
          <div style={{ ...S.row, marginTop: 10 }}>
            <button type="button" style={svBtnGo} disabled={busy === 'resume'}
              onClick={() => run('resume', () => urbanpiperResume(locationId), 'Orders are back on.')}>
              {busy === 'resume' ? 'Turning on' : 'Resume orders'}
            </button>
          </div>
        </div>
      ) : <p style={{ margin: 0 }}>Orders are on. Pause them when the kitchen is too busy or something has run out.</p>}

      <div style={S.section}>
        <h3 style={S.h3}>For how long</h3>
        <div style={S.row} role="radiogroup" aria-label="For how long">
          {PAUSE_CHOICES.map((c) => (
            <button key={c.id} type="button" role="radio" aria-checked={choice === c.id} style={chip(choice === c.id)} onClick={() => setChoice(c.id)}>{c.label}</button>
          ))}
        </div>
      </div>
      <div style={S.section}>
        <h3 style={S.h3}>Which delivery apps</h3>
        <div style={S.row}>
          <button type="button" aria-pressed={picked.length === 0} style={chip(picked.length === 0)} onClick={() => setPicked([])}>All delivery apps</button>
          {platforms.map((code) => (
            <button key={code} type="button" aria-pressed={picked.includes(code)} style={chip(picked.includes(code))} onClick={() => toggle(code)}>{platformName(code)}</button>
          ))}
        </div>
      </div>
      <div style={S.row}>
        <button type="button" style={btnAmber} disabled={busy === 'pause'}
          onClick={() => run('pause', () => urbanpiperPause(locationId, { minutes, platforms: picked }), 'Orders paused.')}>
          {busy === 'pause' ? 'Pausing' : 'Pause orders'}
        </button>
      </div>
    </div>
  );
}

// ── Settings ─────────────────────────────────────────────────────────────────

function SettingsTab({ status, country, busy, run, locationId }) {
  const platforms = settingsPlatforms(status, country);
  const accepts = useMemo(() => acceptsFor(status.policy, platforms), [status.policy, platforms]);
  const autoAccept = autoAcceptFor(status.policy, platforms);
  const [prep, setPrep] = useState(String(status.policy?.default_prep_minutes ?? DEFAULT_PREP_MINUTES));
  const [prepProblem, setPrepProblem] = useState(null);
  const [confirmOff, setConfirmOff] = useState(false);
  const setAccept = (code, onTablet) => run('accepts', () => urbanpiperSetPolicy(locationId, { platform_accepts: { ...accepts, [code]: onTablet } }), 'Saved.');
  const savePrep = () => {
    const p = prepMinutesProblem(prep);
    setPrepProblem(p);
    if (!p) run('prep', () => urbanpiperSetPolicy(locationId, { default_prep_minutes: Math.round(Number(prep)) }), 'Prep time saved.');
  };
  return (
    <div>
      <div style={{ ...S.section, borderTop: 'none' }}>
        <h3 style={S.h3}>Where each app&apos;s orders are accepted</h3>
        {platforms.map((code) => {
          const name = platformName(code);
          return (
            <div key={code} style={S.appRow}>
              <div style={{ fontWeight: 700 }}>{name}</div>
              {isTabletOnly(code) ? (
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4, maxWidth: 420 }} data-tablet-only={code}>
                  <span style={S.pill('good')}>On the {name} tablet</span>
                  <span style={{ fontSize: 15, color: 'var(--t3)', textAlign: 'right' }}>{tabletOnlyReason(code)}</span>
                </div>
              ) : (
              <div style={S.row} role="radiogroup" aria-label={`${name} orders are accepted`}>
                <button type="button" role="radio" aria-checked={accepts[code] === true} style={chip(accepts[code] === true)} disabled={busy === 'accepts'} onClick={() => setAccept(code, true)}>On the {name} tablet</button>
                <button type="button" role="radio" aria-checked={accepts[code] === false} style={chip(accepts[code] === false)} disabled={busy === 'accepts'} onClick={() => setAccept(code, false)}>In ServOS</button>
              </div>
              )}
              {!isTabletOnly(code) && accepts[code] === false && (
                <label style={{ ...S.check, width: '100%', minHeight: 40 }}>
                  <input type="checkbox" style={S.box18} checked={autoAccept[code] === true} disabled={busy === 'auto_accept'}
                    onChange={(e) => run('auto_accept', () => urbanpiperSetPolicy(locationId, { auto_accept: { ...autoAccept, [code]: e.target.checked } }), 'Saved.')} />
                  Accept {name} orders by itself, with the prep time below
                </label>
              )}
            </div>
          );
        })}
        <p style={S.quiet}>Orders accepted on the tablet go straight to the kitchen. Orders accepted in ServOS wait for Accept or Reject on the POS, unless they are accepted by themselves.</p>
      </div>

      <div style={S.section}>
        <label style={{ ...S.h3, display: 'block' }} htmlFor="upc-prep">Prep time sent when staff accept</label>
        <div style={S.row}>
          <input id="upc-prep" type="number" min="1" max="180" style={S.num} value={prep} onChange={(e) => setPrep(e.target.value)} />
          <span>minutes</span>
          <button type="button" style={svBtn} disabled={busy === 'prep'} onClick={savePrep}>{busy === 'prep' ? 'Saving' : 'Save'}</button>
        </div>
        {prepProblem && <div role="alert" style={{ ...S.box('bad'), marginTop: 10 }}>{prepProblem}</div>}
        <p style={S.quiet}>The Delay buttons on the POS add to this time.</p>
      </div>

      <AlcoholPicker status={status} busy={busy} run={run} locationId={locationId} />

      <div style={S.section}>
        <label style={S.check}>
          <input type="checkbox" style={S.box18} checked={status.policy?.auto_print_receipt !== false} disabled={busy === 'receipt'}
            onChange={(e) => run('receipt', () => urbanpiperSetPolicy(locationId, { auto_print_receipt: e.target.checked }), 'Saved.')} />
          Print a customer receipt for delivery orders
        </label>
      </div>

      <div style={S.section}>
        {!confirmOff ? (
          <button type="button" style={btnDanger} onClick={() => setConfirmOff(true)}>Disconnect</button>
        ) : (
          <div style={S.box('bad')} role="alertdialog" aria-label="Disconnect from UrbanPiper">
            Disconnect this site from UrbanPiper? Orders stop coming in and the menu stops updating on every delivery app.
            <div style={{ ...S.row, marginTop: 12 }}>
              <button type="button" style={svBtn} onClick={() => setConfirmOff(false)}>Keep connected</button>
              <button type="button" style={btnDanger} disabled={busy === 'disc'}
                onClick={() => run('disc', () => urbanpiperDisconnect(locationId), 'Disconnected from UrbanPiper.')}>
                {busy === 'disc' ? 'Disconnecting' : 'Disconnect'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// The delivery apps must be told which items contain alcohol. The server cannot read the venue's
// Challenge 21 categories, so they are picked here (those are ticked as a start when nothing is saved).
function AlcoholPicker({ status, busy, run, locationId }) {
  const saved = Array.isArray(status.policy?.alcohol_category_ids) ? status.policy.alcohol_category_ids.map(String) : null;
  const [cats, setCats] = useState(null);
  const [picked, setPicked] = useState(saved || []);
  const [fromC21, setFromC21] = useState(false);
  useEffect(() => {
    let alive = true;
    urbanpiperCategories(locationId).then((r) => {
      if (!alive) return;
      setCats(r.categories || []);
      if (saved == null && (r.challenge21Ids || []).length) { setPicked(r.challenge21Ids); setFromC21(true); }
    }).catch(() => { if (alive) setCats([]); });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locationId]);
  const toggle = (id) => setPicked((cur) => (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]));
  const changed = saved == null || picked.length !== saved.length || picked.some((x) => !saved.includes(x));
  return (
    <div style={S.section}>
      <h3 style={S.h3}>Which categories contain alcohol?</h3>
      {saved == null && <div style={{ ...S.box('warn'), marginBottom: 10 }}>Not set yet. Until it is, every item gets a warning when the menu is checked.</div>}
      {fromC21 && <p style={{ ...S.quiet, marginTop: 0 }}>Checked from your Challenge 21 settings. Press Save to use them.</p>}
      {cats === null ? <p style={S.quiet}>Loading categories</p>
        : cats.length === 0 ? <p style={S.quiet}>No categories found for this site.</p>
          : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))', gap: '0 14px' }}>
              {cats.map((c) => (
                <label key={c.id} style={S.check}>
                  <input type="checkbox" style={S.box18} checked={picked.includes(String(c.id))} onChange={() => toggle(String(c.id))} />
                  {c.name || 'No name'}
                </label>
              ))}
            </div>
          )}
      <div style={{ ...S.row, marginTop: 10 }}>
        <button type="button" style={svBtn} disabled={busy === 'alcohol' || !changed}
          onClick={() => run('alcohol', () => urbanpiperSetPolicy(locationId, { alcohol_category_ids: picked }), () => { setFromC21(false); return picked.length ? 'Alcohol categories saved. Send the menu again.' : 'Saved: no category contains alcohol. Send the menu again.'; })}>
          {busy === 'alcohol' ? 'Saving' : picked.length ? 'Save' : 'Save: none contain alcohol'}
        </button>
      </div>
    </div>
  );
}

// src/backoffice/sections/marketing/Campaigns.jsx
//
// Marketing → Campaigns (slice 4): automations (birthday / lapsed) + one-off sends. A campaign targets
// a segment and/or a trigger, optionally attaches an offer (→ each recipient gets a unique single-use
// promo code), and sends via marketing-send (consent/suppression/sandbox enforced there). Automations
// run daily via Vercel Cron → marketing-run; "Run now" forces a test run (never-twice still holds).
// All reads/writes go through the marketing-campaigns edge fn (org-scoped, resolved from the location).

import { useEffect, useRef, useState } from 'react';
import { supabase, getActiveLocationSync } from '../../../lib/supabase';
import { activeCountry } from '../../../lib/regionPack';
import EmailBuilder from './EmailBuilder';
import { Icon } from '../../../components/ServOSIcons';
import { compileEmail, SAMPLE_MERGE, STARTER_BLOCKS, MERGE_TAGS } from '../../../lib/emailCompiler';
import { dateNumeric, venueStamp } from '../../../lib/venueDates';
import SitesScope from './SitesScope';
import { useMarketingSites } from './useMarketingSites';
import { MarketingSitesBar, SiteBadge } from './MarketingSites';
import { defaultScope, rowSiteIds } from '../../../lib/marketingSites';
// 5.12.57 (US basics batch 8): times in the venue's words on the venue's clock, not the laptop's ('' while a
// US venue's zone is not known yet); days as 11/03/2026 at a US venue (dateNumeric). A UK venue reads as before.
const atVenue = (ts) => venueStamp(ts);

const S = {
  h1: { fontSize: 22, fontWeight: 800, color: 'var(--t1)', margin: 0, letterSpacing: '-.01em' },
  sub: { fontSize:16, color: 'var(--t3)', marginTop: 4, marginBottom: 18 },
  card: { border: '1px solid var(--bdr)', borderRadius: 14, background: 'var(--bg1)', padding: 18, marginBottom: 16 },
  h2: { fontSize: 15.5, fontWeight: 800, color: 'var(--t1)', margin: '0 0 12px' },
  label: { display: 'block', fontSize:15, fontWeight: 700, color: 'var(--t2)', marginBottom: 6 },
  input: { width: '100%', boxSizing: 'border-box', border: '1px solid var(--bdr2)', borderRadius: 10, padding: '9px 12px', fontSize:16, fontFamily: 'inherit', color: 'var(--t1)', background: 'var(--bg2)', outline: 'none' },
  ta: { width: '100%', boxSizing: 'border-box', border: '1px solid var(--bdr2)', borderRadius: 10, padding: '9px 12px', fontSize:16, fontFamily: 'var(--font-mono, monospace)', color: 'var(--t1)', background: 'var(--bg2)', outline: 'none', minHeight: 64, resize: 'vertical' },
  field: { marginBottom: 12 },
  row2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 },
  row3: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 },
  hint: { fontSize:15, color: 'var(--t4)', marginTop: 5, lineHeight: 1.45 },
  btn: { padding: '8px 16px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize:17, fontWeight: 700, fontFamily: 'inherit', background: 'var(--acc)', color: '#0b0c10' },
  ghost: { padding: '7px 12px', borderRadius: 8, cursor: 'pointer', fontSize:17, fontWeight: 700, fontFamily: 'inherit', background: 'transparent', color: 'var(--t2)', border: '1px solid var(--bdr2)' },
  ok: { fontSize:17, color: 'var(--grn)', fontWeight: 700 },
  err: { fontSize:15, color: 'var(--red)' },
  empty: { textAlign: 'center', padding: '60px 20px', color: 'var(--t3)', fontSize:17 },
  pill: { display: 'inline-block', padding: '2px 9px', borderRadius: 99, fontSize:15, fontWeight: 700, background: 'var(--bg2)', border: '1px solid var(--bdr2)', color: 'var(--t2)' },
  row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 0', borderTop: '1px solid var(--bdr2)' },
};

const STATUS_COLOR = { active: 'var(--grn)', paused: 'var(--amber, #d98a00)', draft: 'var(--t4)', scheduled: 'var(--acc)', archived: 'var(--t4)' };

const MIN_BLOCKS = () => ([{ type: 'heading', text: '' }, { type: 'text', text: '' }]);
// Ensure a campaign opened in the editor has an email_blocks array (derive from legacy email_html if needed).
const ensureBlocks = (c) => (Array.isArray(c.email_blocks) && c.email_blocks.length) ? c.email_blocks : (c.email_html ? [{ type: 'html', html: c.email_html }] : MIN_BLOCKS());

const BIRTHDAY_PRESET = () => ({
  name: 'Birthday treat', description: 'Send a unique code a week before each customer\'s birthday',
  type: 'automation', channel: 'both', trigger: { type: 'birthday', days_before: 7 }, segment_id: '', offer_id: '',
  subject: 'Happy birthday {{first_name}}!', from_name: '',
  email_blocks: STARTER_BLOCKS(),
  sms_body: 'Happy birthday {{first_name}}! Your treat: {{promo_code}} ({{offer}}). Reply STOP to opt out.',
  status: 'draft',
});
const BLANK = () => ({ name: '', description: '', type: 'automation', channel: 'email', trigger: { type: 'birthday', days_before: 7 }, segment_id: '', exclusion_segment_id: '', schedule: {}, offer_id: '', subject: '', from_name: '', email_blocks: MIN_BLOCKS(), sms_body: '', variants: [], status: 'draft' });
const pct = (n, d) => (d ? Math.round((Number(n) / d) * 100) : 0);
// ISO (UTC) <-> <input type="datetime-local"> (shown in the operator's local time).
const toLocalInput = (iso) => { if (!iso) return ''; const d = new Date(iso); if (isNaN(d.getTime())) return ''; const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

export default function Campaigns() {
  const [locId, setLocId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [campaigns, setCampaigns] = useState([]);
  const [segments, setSegments] = useState([]);
  const [prebuilt, setPrebuilt] = useState([]);
  const [offers, setOffers] = useState([]);
  const [venues, setVenues] = useState([]);       // 5.12.68: the company's sites, for "Which sites"
  const [editing, setEditing] = useState(null);
  const [save, setSave] = useState({});
  const [runMsg, setRunMsg] = useState({});      // { [id]: summary|busy|err }
  const [runsView, setRunsView] = useState(null); // { campaign, runs, sends }
  const [test, setTest] = useState({ email: '', phone: '' });
  // v5.5.946: ended campaigns move to History — after years of trading the list holds
  // hundreds, so History is searchable and paged rather than one endless wall.
  const [tab, setTab] = useState('live');          // 'live' | 'history'
  const [q, setQ] = useState('');
  const [shown, setShown] = useState(25);
  const smsRef = useRef(null);
  // 5.12.69: the Sites control (src/lib/marketingSites.js): the list shows what is aimed at the picked
  // site or at every site; a new campaign starts aimed at the picked site.
  const scope = useMarketingSites(locId, venues);
  const visible = scope.filter('campaign', campaigns);
  const fresh = (base) => ({ ...base, schedule: { ...(base.schedule || {}), location_ids: defaultScope(scope.siteId) } });

  const call = (action, extra = {}) => supabase.functions.invoke('marketing-campaigns', { body: { action, ops_location_id: locId, ...extra } })
    .then(({ data, error }) => { if (error) throw new Error(error.message); if (data?.error) throw new Error(data.error); return data; });

  const load = async (id = locId) => {
    const { data } = await supabase.functions.invoke('marketing-campaigns', { body: { action: 'list_campaigns', ops_location_id: id } });
    setCampaigns(data?.campaigns || []); setSegments(data?.segments || []); setPrebuilt(data?.prebuilt || []); setOffers(data?.offers || []); setVenues(data?.venues || []);
  };

  // Segment <select> options: prebuilt audiences (value "prebuilt:<key>") + the org's saved segments.
  const segmentOptions = () => (
    <>
      {prebuilt.length > 0 && <optgroup label="Prebuilt audiences">{prebuilt.map((p) => <option key={p.key} value={`prebuilt:${p.key}`}>{p.name}</option>)}</optgroup>}
      {segments.length > 0 && <optgroup label="Your segments">{segments.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>}
    </>
  );

  useEffect(() => {
    (async () => {
      try {
        const id = await getActiveLocationSync(); setLocId(id);
        if (!supabase || !id) { setLoading(false); return; }
        await load(id);
      } catch {} finally { setLoading(false); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const saveCampaign = async () => {
    if (!editing?.name?.trim()) { setSave({ err: 'Give the campaign a name.' }); return; }
    setSave({ busy: true });
    try {
      const c = editing;
      const blocks = Array.isArray(c.email_blocks) ? c.email_blocks : [];
      const campaign = {
        ...(c.id ? { id: c.id } : {}),
        name: c.name.trim(), description: c.description || null, type: c.type, channel: c.channel,
        segment_id: c.segment_id || null, exclusion_segment_id: c.exclusion_segment_id || null, schedule: c.schedule || {},
        offer_id: c.offer_id || null,
        // v5.5.946: a one-off NEVER persists a trigger. A leftover automation trigger on a
        // one_off row (from a preset or a type switch) used to intersect the audience down
        // to ~nobody at send time — the "sent to my segment, nobody received it" bug.
        trigger: c.type === 'one_off' ? {} : (c.trigger || {}), subject: c.subject || null, from_name: c.from_name || null,
        // Compile blocks → responsive HTML (what the engine sends); keep blocks for re-editing.
        email_blocks: blocks, email_html: blocks.length ? compileEmail(blocks) : null,
        sms_body: c.sms_body || null,
        // A/B subject test: variant 'a' is the main subject; persist only when both subjects are set and
        // the channel sends email. variants=[] means a single subject for everyone.
        variants: (Array.isArray(c.variants) && c.variants.length >= 2 && (c.subject || '').trim() && (c.variants[1]?.subject || '').trim() && c.channel !== 'sms')
          ? [{ key: 'a', subject: c.subject.trim() }, { key: 'b', subject: c.variants[1].subject.trim() }] : [],
        status: c.status || 'draft',
      };
      await call('save_campaign', { campaign });
      setEditing(null); setSave({ done: true }); setTimeout(() => setSave((s) => (s.done ? {} : s)), 2000);
      await load();
    } catch (e) { setSave({ err: e.message || 'Save failed' }); }
  };

  const setStatus = async (c, status) => { try { await call('set_status', { id: c.id, status }); await load(); } catch (e) { alert(e.message); } };
  const endCampaign = async (c) => {
    if (!window.confirm(`End "${c.name}"? It stops sending and moves to History (runs and codes stay viewable).`)) return;
    await setStatus(c, 'archived');
  };
  const del = async (c) => { if (!window.confirm(`Delete campaign "${c.name}"?`)) return; try { await call('delete_campaign', { id: c.id }); await load(); } catch (e) { alert(e.message); } };

  const runNow = async (c) => {
    // Safety rail: show an audience count (when a segment is set) and confirm before sending for real.
    let note = '';
    try {
      if (c.segment_id) {
        const { data } = await supabase.functions.invoke('marketing-segments', { body: { action: 'preview_segment', ops_location_id: locId, id: c.segment_id } });
        if (typeof data?.count === 'number') note = c.type === 'automation' ? ` Up to ${data.count} in the audience (before the ${c.trigger?.type || 'trigger'} filter).` : ` About ${data.count} customer${data.count === 1 ? '' : 's'} will be messaged.`;
      }
    } catch { /* count is best-effort */ }
    if (!window.confirm(`Send "${c.name}" now?${note} Codes will be issued and messages sent — this can't be undone.`)) return;
    setRunMsg((s) => ({ ...s, [c.id]: { busy: true } }));
    try { const d = await call('run_now', { id: c.id }); setRunMsg((s) => ({ ...s, [c.id]: { summary: d.summary } })); await load(); }
    catch (e) { setRunMsg((s) => ({ ...s, [c.id]: { err: e.message } })); }
  };
  const viewRuns = async (c) => { try { const d = await call('list_runs', { campaign_id: c.id }); setRunsView({ campaign: c, ...d }); } catch (e) { alert(e.message); } };

  // Send a test message to a chosen address. Goes through marketing-send (consent bypassed for the
  // test; suppression + sandbox still apply — so in sandbox mode it logs/returns a preview, and once
  // a provider is configured it actually delivers).
  const sendTest = async () => {
    const wantEmail = (editing.channel === 'email' || editing.channel === 'both') && test.email.trim();
    const wantSms = (editing.channel === 'sms' || editing.channel === 'both') && test.phone.trim();
    if (!wantEmail && !wantSms) { setTest((t) => ({ ...t, msg: { err: 'Enter a test email or phone first.' } })); return; }
    setTest((t) => ({ ...t, msg: { busy: true } }));
    try {
      const html = compileEmail(editing.email_blocks || []);
      const calls = [];
      if (wantEmail) calls.push(supabase.functions.invoke('marketing-send', { body: { action: 'send', ops_location_id: locId, channel: 'email', to: { email: test.email.trim() }, subject: editing.subject, html, merge: SAMPLE_MERGE, bypass_consent: true } }));
      if (wantSms) calls.push(supabase.functions.invoke('marketing-send', { body: { action: 'send', ops_location_id: locId, channel: 'sms', to: { phone: test.phone.trim() }, sms_body: editing.sms_body, merge: SAMPLE_MERGE, bypass_consent: true } }));
      const res = await Promise.all(calls);
      const parts = res.map(({ data, error }) => error ? `error: ${error.message}` : (data?.error ? data.error : data?.status || 'ok'));
      setTest((t) => ({ ...t, msg: { ok: `Test → ${parts.join(' · ')}` } }));
    } catch (e) { setTest((t) => ({ ...t, msg: { err: e.message } })); }
  };

  const insertSmsTag = (tag) => {
    const el = smsRef.current; if (!el) { setEditing((e) => ({ ...e, sms_body: (e.sms_body || '') + tag })); return; }
    const start = el.selectionStart ?? el.value.length, end = el.selectionEnd ?? el.value.length;
    const next = (editing.sms_body || '').slice(0, start) + tag + (editing.sms_body || '').slice(end);
    setEditing((e) => ({ ...e, sms_body: next }));
    requestAnimationFrame(() => { try { el.focus(); el.setSelectionRange(start + tag.length, start + tag.length); } catch {} });
  };
  const smsLen = (editing?.sms_body || '').length;
  const smsSegments = smsLen === 0 ? 0 : smsLen <= 160 ? 1 : Math.ceil(smsLen / 153);

  const t = editing?.trigger || {};
  const setTrigger = (patch) => setEditing((e) => ({ ...e, trigger: { ...e.trigger, ...patch } }));

  const renderCampaignRow = (c) => {
    const rm = runMsg[c.id] || {};
    const ended = c.status === 'archived';
    return (
      <div key={c.id} style={S.row}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontSize:17, fontWeight: 700, color: 'var(--t1)' }}>{c.name} <span style={{ ...S.pill, marginLeft: 6, color: STATUS_COLOR[c.status] || 'var(--t2)' }}>{ended ? 'ended' : c.status}</span><SiteBadge scope={scope} ids={rowSiteIds('campaign', c)} /></div>
          <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 2 }}>
            {c.type === 'automation'
              ? `Automation · ${c.trigger?.type || '—'}${c.trigger?.type === 'birthday' ? ` (${c.trigger.days_before ?? 7}d before)` : c.trigger?.type === 'lapsed' ? ` (${c.trigger.days ?? 30}d)` : c.trigger?.type === 'recurring' ? ` (${c.trigger.recurrence || 'weekly'})` : ''}`
              : c.schedule?.send_at ? `Scheduled · ${atVenue(c.schedule.send_at)}` : 'One-off'} · {c.channel}{c.offer_id ? ' · offer ✓' : ''}{c.exclusion_segment_id ? ' · excl ✓' : ''}{c.last_run_at ? ` · last run ${dateNumeric(c.last_run_at)}` : ''}
          </div>
          {rm.summary && rm.summary.candidates > 0 && <div style={{ ...S.ok, marginTop: 6 }}>Ran: {rm.summary.candidates} matched · {rm.summary.sent} sent · {rm.summary.skipped} skipped{rm.summary.failed ? ` · ${rm.summary.failed} failed` : ''}</div>}
          {/* v5.5.946: a zero-recipient run is a LOUD outcome, not a quiet "done". */}
          {rm.summary && rm.summary.candidates === 0 && <div style={{ ...S.err, marginTop: 6 }}>Nobody was messaged — {rm.summary.error || 'no recipients matched the audience at send time.'}</div>}
          {rm.err && <div style={S.err}>{rm.err}</div>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {!ended && <button style={S.ghost} onClick={() => runNow(c)} disabled={rm.busy}>{rm.busy ? 'Running…' : 'Run now'}</button>}
          {!ended && c.status !== 'active' && <button style={S.ghost} onClick={() => setStatus(c, 'active')}>Activate</button>}
          {!ended && c.status === 'active' && <button style={S.ghost} onClick={() => setStatus(c, 'paused')}>Pause</button>}
          <button style={S.ghost} onClick={() => viewRuns(c)}>Runs</button>
          {!ended && <button style={S.ghost} onClick={() => { setEditing({ ...BLANK(), ...c, segment_id: c.segment_id || '', exclusion_segment_id: c.exclusion_segment_id || '', schedule: c.schedule || {}, offer_id: c.offer_id || '', trigger: c.trigger || { type: 'birthday', days_before: 7 }, email_blocks: ensureBlocks(c), variants: Array.isArray(c.variants) ? c.variants : [] }); setSave({}); }}>Edit</button>}
          {!ended && <button style={{ ...S.ghost, color: 'var(--red)' }} onClick={() => endCampaign(c)}>End</button>}
          {ended && <button style={S.ghost} onClick={() => setStatus(c, 'paused')}>Restore</button>}
        </div>
      </div>
    );
  };

  if (loading) return <div style={S.empty}>Loading…</div>;
  if (!supabase || !locId) return <div style={S.empty}>Pick a location to manage campaigns.</div>;

  return (
    <div className="sv-form sv-report" style={{ padding: '24px 32px 40px', overflowY: 'auto', height: '100%', boxSizing: 'border-box' }}>
      <div className="sv-hello" style={{ display: 'block' }}>
        <div className="sv-where">Customers</div>
        <h1 className="sv-h1">Campaigns</h1>
        <p className="sv-sub">Automations (birthday, win-back) and one-off sends. Attach an offer to give each recipient a unique single-use code. Automations run daily; consent &amp; suppression are always checked at send time.</p>
      </div>
      <MarketingSitesBar scope={scope} what="campaigns" />

      {/* List */}
      {!editing && !runsView && (
        <div style={S.card}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4, gap: 10, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              {[['live', 'Live'], ['history', 'History']].map(([k, l]) => {
                const n = visible.filter((c) => (k === 'history') === (c.status === 'archived')).length;
                return (
                  <button key={k} onClick={() => { setTab(k); setShown(25); }}
                    style={{ ...S.ghost, fontWeight: tab === k ? 800 : 500, color: tab === k ? 'var(--acc)' : 'var(--t3)', borderColor: tab === k ? 'var(--acc-b)' : 'var(--bdr)' }}>
                    {l} {n > 0 && <span style={{ opacity: .7 }}>({n})</span>}
                  </button>
                );
              })}
              <input style={{ ...S.input, width: 180, marginLeft: 6 }} placeholder="Search campaigns…" value={q} onChange={(e) => { setQ(e.target.value); setShown(25); }} />
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button style={S.ghost} onClick={() => { setEditing(fresh(BIRTHDAY_PRESET())); setSave({}); }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}><Icon name="cake" size={14} />Birthday preset</span></button>
              <button style={S.btn} onClick={() => { setEditing(fresh(BLANK())); setSave({}); }}>+ New campaign</button>
            </div>
          </div>
          {campaigns.length === 0 && <div style={{ ...S.hint, padding: '14px 0' }}>No campaigns yet. Start with the Birthday preset.</div>}
          {(() => {
            const list = visible
              .filter((c) => (tab === 'history') === (c.status === 'archived'))
              .filter((c) => !q.trim() || (c.name || '').toLowerCase().includes(q.trim().toLowerCase()));
            if (campaigns.length && !list.length) return <div style={{ ...S.hint, padding: '14px 0' }}>{scope.siteId && !visible.length ? `Nothing is aimed at ${scope.siteName} or at every site yet.` : tab === 'history' ? 'Nothing in History yet. End a campaign to move it here.' : 'No live campaigns match.'}</div>;
            return <>
              {list.slice(0, shown).map((c) => renderCampaignRow(c))}
              {list.length > shown && (
                <div style={{ textAlign: 'center', padding: '10px 0' }}>
                  <button style={S.ghost} onClick={() => setShown((s) => s + 50)}>Show more ({list.length - shown} more)</button>
                </div>
              )}
            </>;
          })()}
          {save.done && <div style={{ ...S.ok, marginTop: 10 }}>✓ Saved</div>}
        </div>
      )}

      {/* Editor */}
      {editing && (
        <div style={S.card}>
          <h2 style={S.h2}>{editing.id ? 'Edit campaign' : 'New campaign'}</h2>
          <div style={S.field}><label style={S.label}>Name</label><input style={S.input} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="Birthday treat" /></div>
          <div style={S.row3}>
            <div style={S.field}><label style={S.label}>Type</label>
              <select style={S.input} value={editing.type} onChange={(e) => setEditing({ ...editing, type: e.target.value })}>
                <option value="automation">Automation (recurring trigger)</option>
                <option value="one_off">One-off (send to a segment)</option>
              </select>
            </div>
            <div style={S.field}><label style={S.label}>Channel</label>
              <select style={S.input} value={editing.channel} onChange={(e) => setEditing({ ...editing, channel: e.target.value })}>
                <option value="email">Email</option><option value="sms">SMS</option><option value="both">Email + SMS</option>
              </select>
            </div>
            <div style={S.field}><label style={S.label}>Attach offer <span style={{ color: 'var(--t4)', fontWeight: 500 }}>opt.</span></label>
              <select style={S.input} value={editing.offer_id} onChange={(e) => setEditing({ ...editing, offer_id: e.target.value })}>
                <option value="">No code</option>
                {offers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
              </select>
            </div>
          </div>

          {editing.type === 'automation' ? (
            <>
              <div style={S.row3}>
                <div style={S.field}><label style={S.label}>Trigger</label>
                  <select style={S.input} value={t.type || 'birthday'} onChange={(e) => setTrigger({ type: e.target.value })}>
                    <option value="birthday">Birthday</option><option value="lapsed">Win-back (lapsed)</option><option value="recurring">Recurring (every week/month)</option><option value="forecast">Sales behind forecast</option>
                  </select>
                </div>
                {(t.type || 'birthday') === 'birthday' && <div style={S.field}><label style={S.label}>Days before birthday</label><input style={S.input} type="number" min={0} max={60} value={t.days_before ?? 7} onChange={(e) => setTrigger({ days_before: Number(e.target.value) })} /></div>}
                {t.type === 'lapsed' && <div style={S.field}><label style={S.label}>Days since last visit</label><input style={S.input} type="number" min={1} value={t.days ?? 30} onChange={(e) => setTrigger({ days: Number(e.target.value) })} /></div>}
                {t.type === 'recurring' && <div style={S.field}><label style={S.label}>Repeat</label><select style={S.input} value={t.recurrence || 'weekly'} onChange={(e) => setTrigger({ recurrence: e.target.value })}><option value="weekly">Weekly</option><option value="monthly">Monthly</option></select></div>}
                <div style={S.field}><label style={S.label}>{(t.type === 'recurring' || t.type === 'forecast') ? 'Audience (segment)' : 'Also limit to segment'} <span style={{ color: 'var(--t4)', fontWeight: 500 }}>{(t.type === 'recurring' || t.type === 'forecast') ? '' : 'opt.'}</span></label>
                  <select style={S.input} value={editing.segment_id} onChange={(e) => setEditing({ ...editing, segment_id: e.target.value })}>
                    <option value="">{(t.type === 'recurring' || t.type === 'forecast') ? 'Select a segment…' : 'Everyone matching the trigger'}</option>
                    {segmentOptions()}
                  </select>
                </div>
              </div>
              {t.type === 'forecast' && (
                <div style={S.row3}>
                  <div style={S.field}><label style={S.label}>Window</label><select style={S.input} value={t.scope || 'day'} onChange={(e) => setTrigger({ scope: e.target.value })}><option value="day">Today</option><option value="week">This week</option></select></div>
                  <div style={S.field}><label style={S.label}>Send if below (% of forecast)</label><input style={S.input} type="number" min={1} max={100} value={t.threshold_pct ?? 60} onChange={(e) => setTrigger({ threshold_pct: Number(e.target.value) })} /></div>
                  <div style={S.field}><label style={S.label}>Check after hour (UTC)</label><input style={S.input} type="number" min={0} max={23} value={t.cutoff_hour ?? 14} onChange={(e) => setTrigger({ cutoff_hour: Number(e.target.value) })} /></div>
                  {t.scope === 'week' && <div style={S.field}><label style={S.label}>Check on</label><select style={S.input} value={t.cutoff_weekday ?? 3} onChange={(e) => setTrigger({ cutoff_weekday: Number(e.target.value) })}>{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => <option key={i} value={i}>{d}</option>)}</select></div>}
                </div>
              )}
              {t.type === 'recurring' && (
                <div style={S.row3}>
                  {(t.recurrence || 'weekly') === 'weekly' && <div style={S.field}><label style={S.label}>Day of week</label><select style={S.input} value={t.weekday ?? 1} onChange={(e) => setTrigger({ weekday: Number(e.target.value) })}>{['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => <option key={i} value={i}>{d}</option>)}</select></div>}
                  {t.recurrence === 'monthly' && <div style={S.field}><label style={S.label}>Day of month</label><input style={S.input} type="number" min={1} max={28} value={t.monthday ?? 1} onChange={(e) => setTrigger({ monthday: Number(e.target.value) })} /></div>}
                  <div style={S.field}><label style={S.label}>Hour (UTC)</label><input style={S.input} type="number" min={0} max={23} value={t.hour ?? 9} onChange={(e) => setTrigger({ hour: Number(e.target.value) })} /></div>
                </div>
              )}
            </>
          ) : (
            <div style={S.row2}>
              <div style={S.field}><label style={S.label}>Audience (segment)</label>
                <select style={S.input} value={editing.segment_id} onChange={(e) => setEditing({ ...editing, segment_id: e.target.value })}>
                  <option value="">Select a segment…</option>
                  {segmentOptions()}
                </select>
              </div>
              <div style={S.field}><label style={S.label}>Schedule <span style={{ color: 'var(--t4)', fontWeight: 500 }}>(leave blank to use “Run now”)</span></label>
                <input style={S.input} type="datetime-local" value={toLocalInput(editing.schedule?.send_at)} onChange={(e) => setEditing({ ...editing, schedule: { ...editing.schedule, send_at: e.target.value ? new Date(e.target.value).toISOString() : undefined } })} />
              </div>
            </div>
          )}

          {/* 5.12.68: site scope, saved in schedule.location_ids; the engine narrows the audience with the venue rule */}
          <SitesScope venues={venues} value={editing.schedule?.location_ids} onChange={(ids) => setEditing({ ...editing, schedule: { ...(editing.schedule || {}), location_ids: ids } })} what="campaign" />

          <div style={S.field}><label style={S.label}>Exclude segment <span style={{ color: 'var(--t4)', fontWeight: 500 }}>opt. — these customers never get it</span></label>
            <select style={S.input} value={editing.exclusion_segment_id || ''} onChange={(e) => setEditing({ ...editing, exclusion_segment_id: e.target.value })}>
              <option value="">No exclusions</option>
              {segmentOptions()}
            </select>
          </div>

          {(editing.channel === 'email' || editing.channel === 'both') && (
            <>
              <div style={S.field}>
                <label style={S.label}>Email subject{(editing.variants?.length || 0) >= 2 ? ' A' : ''}</label>
                <input style={S.input} value={editing.subject} onChange={(e) => setEditing({ ...editing, subject: e.target.value })} placeholder="Happy birthday {{first_name}}!" />
                <label style={{ display: 'flex', alignItems: 'center', gap: 7, marginTop: 8, fontSize:15, color: 'var(--t2)', cursor: 'pointer', fontWeight: 600 }}>
                  <input type="checkbox" checked={(editing.variants?.length || 0) >= 2}
                    onChange={(e) => setEditing({ ...editing, variants: e.target.checked ? [{ key: 'a', subject: editing.subject || '' }, { key: 'b', subject: '' }] : [] })} />
                  A/B test the subject line
                </label>
                {(editing.variants?.length || 0) >= 2 && (
                  <div style={{ marginTop: 8 }}>
                    <label style={S.label}>Subject B <span style={{ color: 'var(--t4)', fontWeight: 500 }}>— half the audience gets this instead</span></label>
                    <input style={S.input} value={editing.variants?.[1]?.subject || ''} onChange={(e) => setEditing({ ...editing, variants: [{ key: 'a', subject: editing.subject || '' }, { key: 'b', subject: e.target.value }] })} placeholder="A different subject to test…" />
                    <div style={S.hint}>Recipients are split 50/50 (the same person always lands in the same group). Compare opens, clicks and redemptions per variant under <b>Runs</b>. The email body is identical — only the subject differs.</div>
                  </div>
                )}
              </div>
              <div style={S.field}><label style={S.label}>Email content</label>
                <EmailBuilder blocks={editing.email_blocks} onChange={(blocks) => setEditing({ ...editing, email_blocks: blocks })} locationId={locId} />
              </div>
            </>
          )}
          {(editing.channel === 'sms' || editing.channel === 'both') && (
            <div style={S.field}>
              <label style={S.label}>SMS message</label>
              <div style={{ marginBottom: 6 }}>
                {MERGE_TAGS.map(([tag]) => <button key={tag} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insertSmsTag(tag)} style={{ padding: '3px 8px', borderRadius: 99, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t2)', cursor: 'pointer', fontSize:15, fontWeight: 700, marginRight: 5, fontFamily: 'var(--font-mono, monospace)' }}>{tag}</button>)}
              </div>
              <textarea ref={smsRef} style={{ ...S.ta, minHeight: 64, fontFamily: 'inherit' }} value={editing.sms_body} onChange={(e) => setEditing({ ...editing, sms_body: e.target.value })} placeholder="Happy birthday {{first_name}}! Your code: {{promo_code}}" />
              <div style={S.hint}>{smsLen} chars · {smsSegments} SMS segment{smsSegments === 1 ? '' : 's'} · a “Reply STOP to opt out” line is appended automatically.</div>
            </div>
          )}
          <div style={S.hint}>Merge tags: <code>{'{{first_name}}'}</code> <code>{'{{name}}'}</code> <code>{'{{promo_code}}'}</code> (when an offer is attached) <code>{'{{offer}}'}</code>. The unsubscribe link / STOP footer is added automatically.</div>

          {/* Send test */}
          <div style={{ marginTop: 14, padding: 12, border: '1px solid var(--bdr2)', borderRadius: 10, background: 'var(--bg2)' }}>
            <div style={{ fontSize:15, fontWeight: 700, color: 'var(--t2)', marginBottom: 8 }}>Send a test (uses sample data; nothing sends to your customers)</div>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              {(editing.channel === 'email' || editing.channel === 'both') && <input style={{ ...S.input, maxWidth: 220 }} value={test.email} onChange={(e) => setTest({ ...test, email: e.target.value })} placeholder="you@example.com" />}
              {(editing.channel === 'sms' || editing.channel === 'both') && <input style={{ ...S.input, maxWidth: 180 }} value={test.phone} onChange={(e) => setTest({ ...test, phone: e.target.value })} placeholder={activeCountry() === 'US' ? '+1801…' : '+447…'} />}
              <button style={S.ghost} onClick={sendTest} disabled={test.msg?.busy}>{test.msg?.busy ? 'Sending…' : 'Send test'}</button>
              {test.msg?.ok && <span style={S.ok}>{test.msg.ok}</span>}
              {test.msg?.err && <span style={S.err}>{test.msg.err}</span>}
            </div>
          </div>

          <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 16 }}>
            <button style={S.btn} onClick={saveCampaign} disabled={save.busy}>{save.busy ? 'Saving…' : (editing.id ? 'Save campaign' : 'Create campaign')}</button>
            <button style={S.ghost} onClick={() => { setEditing(null); setSave({}); }}>Cancel</button>
            {save.err && <span style={S.err}>{save.err}</span>}
          </div>
          <div style={{ ...S.hint, marginTop: 10 }}>Tip: create it as a draft, use <b>Run now</b> to test (nothing is sent twice), then <b>Activate</b> to let it run daily.</div>
        </div>
      )}

      {/* Runs view */}
      {runsView && (
        <div style={S.card}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
            <h2 style={{ ...S.h2, margin: 0 }}>Runs — {runsView.campaign.name}</h2>
            <button style={S.ghost} onClick={() => setRunsView(null)}>← Back</button>
          </div>
          {(runsView.runs || []).length === 0 && <div style={S.hint}>No runs yet. Use “Run now” or activate the campaign.</div>}
          {(runsView.runs || []).map((r) => (
            <div key={r.id} style={{ ...S.row, paddingTop: 8, paddingBottom: 8 }}>
              <div style={{ fontSize:16, color: 'var(--t2)' }}>{atVenue(r.run_at)} <span style={{ ...S.pill, marginLeft: 6 }}>{r.status}</span></div>
              <div style={{ fontSize:15, color: 'var(--t3)' }}>{r.candidates} matched · {r.sent} sent · {r.skipped} skipped{r.failed ? ` · ${r.failed} failed` : ''}</div>
            </div>
          ))}
          {(() => {
            const ab = (runsView.ab || []).filter((r) => r && r.variant);
            if (ab.length < 2) return null;
            const subjOf = (k) => (runsView.campaign.variants || []).find((v) => v.key === k)?.subject || `Variant ${String(k).toUpperCase()}`;
            const totalSent = ab.reduce((s, r) => s + Number(r.sent || 0), 0);
            // Rank by what matters most that we have data for: redemptions → clicks → opens → volume.
            const ranked = [...ab].sort((a, b) => (b.redeemed - a.redeemed) || (b.clicked - a.clicked) || (b.opened - a.opened) || (b.sent - a.sent));
            const top = ranked[0]; const enough = totalSent >= 20;
            const winnerKey = enough && top && (top.redeemed > 0 || top.clicked > 0 || top.opened > 0) ? top.variant : null;
            return (
              <div style={{ marginTop: 14 }}>
                <div style={{ fontSize:15, fontWeight: 700, color: 'var(--t2)', marginBottom: 6 }}>A/B subject test</div>
                {ab.sort((a, b) => String(a.variant).localeCompare(String(b.variant))).map((r) => (
                  <div key={r.variant} style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 10, alignItems: 'center', padding: '9px 0', borderTop: '1px solid var(--bdr2)' }}>
                    <div style={{ minWidth: 0 }}>
                      <span style={{ ...S.pill }}>{String(r.variant).toUpperCase()}</span>
                      {winnerKey === r.variant && <span style={{ ...S.pill, marginLeft: 6, color: 'var(--grn)', borderColor: 'var(--grn)' }}>✓ winner</span>}
                      <div style={{ fontSize:15, color: 'var(--t2)', marginTop: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={subjOf(r.variant)}>{subjOf(r.variant)}</div>
                    </div>
                    <div style={{ textAlign: 'right', fontSize:15, color: 'var(--t3)', whiteSpace: 'nowrap' }}>
                      <span style={{ color: 'var(--t1)', fontWeight: 700 }}>{r.sent}</span> sent · {pct(r.opened, r.sent)}% open · {pct(r.clicked, r.sent)}% click{r.redeemed ? <> · <span style={{ color: 'var(--t1)', fontWeight: 700 }}>{r.redeemed}</span> redeemed</> : ''}
                    </div>
                  </div>
                ))}
                <div style={{ ...S.hint, marginTop: 6 }}>{enough ? (winnerKey ? 'Winner = most redemptions (then clicks, then opens).' : 'No engagement yet — winner appears once a variant gets an open, click or redemption.') : `Not enough data yet (${totalSent} sent) — a winner is called once at least 20 have been sent. Open/click rates need the provider webhook configured.`}</div>
              </div>
            );
          })()}
          {(runsView.sends || []).length > 0 && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize:15, fontWeight: 700, color: 'var(--t2)', marginBottom: 4 }}>Recent sends</div>
              {runsView.sends.slice(0, 20).map((s, i) => (
                <div key={i} style={{ fontSize:15, color: 'var(--t3)' }}>· {dateNumeric(s.created_at)} — {s.channel} — {s.status}{s.promo_code ? ` — ${s.promo_code}` : ''}</div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

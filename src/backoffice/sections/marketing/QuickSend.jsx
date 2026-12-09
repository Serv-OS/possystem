// src/backoffice/sections/marketing/QuickSend.jsx
//
// Marketing → Quick send (v2 Phase 1): compose an offer and BULK-send it to a segment right now —
// no saved campaign to manage. Pick audience → channel → message (+ optional offer for unique codes)
// → see the live recipient count → Send now (with confirm). Runs through the same engine
// (ephemeral one_off campaign) so consent/suppression/sandbox all apply, and you can download the
// recipient list (with each unique code) as CSV afterwards.

import { useEffect, useState } from 'react';
import { supabase, getActiveLocationSync } from '../../../lib/supabase';
import { useMarketingSites } from './useMarketingSites';
import { MarketingSitesBar } from './MarketingSites';
import { defaultScope } from '../../../lib/marketingSites';
import EmailBuilder from './EmailBuilder';
import { compileEmail, MERGE_TAGS, STARTER_BLOCKS } from '../../../lib/emailCompiler';
import { venueStamp } from '../../../lib/venueDates';
// 5.12.57 (US basics batch 8): times in the venue's words on the venue's clock, not the laptop's ('' while a
// US venue's zone is not known yet); days as 11/03/2026 at a US venue (dateNumeric). A UK venue reads as before.
const atVenue = (ts) => venueStamp(ts);

const S = {
  h1: { fontSize: 22, fontWeight: 800, color: 'var(--t1)', margin: 0, letterSpacing: '-.01em' },
  sub: { fontSize:16, color: 'var(--t3)', marginTop: 4, marginBottom: 18 },
  card: { border: '1px solid var(--bdr)', borderRadius: 14, background: 'var(--bg1)', padding: 18, marginBottom: 16 },
  label: { display: 'block', fontSize:15, fontWeight: 700, color: 'var(--t2)', marginBottom: 6 },
  input: { width: '100%', boxSizing: 'border-box', border: '1px solid var(--bdr2)', borderRadius: 10, padding: '9px 12px', fontSize:16, fontFamily: 'inherit', color: 'var(--t1)', background: 'var(--bg2)', outline: 'none' },
  ta: { width: '100%', boxSizing: 'border-box', border: '1px solid var(--bdr2)', borderRadius: 10, padding: '9px 12px', fontSize:16, fontFamily: 'inherit', color: 'var(--t1)', background: 'var(--bg2)', outline: 'none', minHeight: 64, resize: 'vertical' },
  field: { marginBottom: 12 },
  row3: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 12 },
  hint: { fontSize:15, color: 'var(--t4)', marginTop: 5, lineHeight: 1.45 },
  btn: { padding: '10px 18px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize:19, fontWeight: 800, fontFamily: 'inherit', background: 'var(--acc)', color: '#0b0c10' },
  ghost: { padding: '7px 12px', borderRadius: 8, cursor: 'pointer', fontSize:17, fontWeight: 700, fontFamily: 'inherit', background: 'transparent', color: 'var(--t2)', border: '1px solid var(--bdr2)' },
  ok: { fontSize:17, color: 'var(--grn)', fontWeight: 700 },
  err: { fontSize:15, color: 'var(--red)' },
  empty: { textAlign: 'center', padding: '60px 20px', color: 'var(--t3)', fontSize:17 },
  count: { display: 'inline-block', padding: '4px 12px', borderRadius: 99, fontSize:17, fontWeight: 800, background: 'var(--bg2)', border: '1px solid var(--bdr2)', color: 'var(--t1)' },
};

const csvCell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };

export default function QuickSend() {
  const [locId, setLocId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [segments, setSegments] = useState([]);
  const [prebuilt, setPrebuilt] = useState([]);
  const [offers, setOffers] = useState([]);
  const [form, setForm] = useState({ name: '', segment_id: '', channel: 'email', offer_id: '', subject: '', email_blocks: STARTER_BLOCKS(), sms_body: '' });
  const [count, setCount] = useState(null);          // audience size
  const [counting, setCounting] = useState(false);
  const [send, setSend] = useState({});              // { busy|err|summary, campaign_id, continuing }
  // 29 Oct 2026 (v5.11.117): a big audience is sent in time boxed batches; the screen follows the
  // run and can continue one that stopped short (the function died, a deploy in between).
  const [progress, setProgress] = useState(null);    // { done, pending, total, sent, failed, skipped, run }
  const [recent, setRecent] = useState([]);           // the last quick sends, with what is still to go
  const [continuing, setContinuing] = useState(null); // campaign id being continued from a button
  const [venues, setVenues] = useState([]);           // 5.12.69: the organisation's sites (list_campaigns)
  // 5.12.69: the Sites control: on one site the count and the send are that site's customers (schedule.location_ids).
  const scope = useMarketingSites(locId, venues);

  const load = async (id) => {
    const { data } = await supabase.functions.invoke('marketing-campaigns', { body: { action: 'list_campaigns', ops_location_id: id } });
    setSegments(data?.segments || []); setPrebuilt(data?.prebuilt || []); setOffers(data?.offers || []); setVenues(data?.venues || []);
    try {
      const { data: rb } = await supabase.functions.invoke('marketing-campaigns', { body: { action: 'blast_recent', ops_location_id: id } });
      setRecent(rb?.blasts || []);
    } catch { /* the panel is optional */ }
  };
  const refreshRecent = async () => {
    if (!locId) return;
    try { const { data: rb } = await supabase.functions.invoke('marketing-campaigns', { body: { action: 'blast_recent', ops_location_id: locId } }); setRecent(rb?.blasts || []); } catch {}
  };
  const continueBlast = async (campaignId) => {
    setContinuing(campaignId);
    try {
      const { data, error } = await supabase.functions.invoke('marketing-campaigns', { body: { action: 'blast_continue', ops_location_id: locId, campaign_id: campaignId } });
      if (error) throw new Error(error.message);
      if (data?.error) throw new Error(data.error);
      await refreshRecent();
    } catch (e) { alert(e?.message || 'Could not continue'); }
    finally { setContinuing(null); }
  };
  // Follow a send that is still going: poll its counts every 4 s until nothing is pending and the run is not running.
  useEffect(() => {
    if (!send.campaign_id || !locId) return undefined;
    let alive = true;
    const tick = async () => {
      try {
        const { data } = await supabase.functions.invoke('marketing-campaigns', { body: { action: 'blast_status', ops_location_id: locId, campaign_id: send.campaign_id } });
        if (!alive || !data?.progress) return;
        setProgress({ ...data.progress, run: data.run || null });
        if (data.progress.pending > 0 || data.run?.status === 'running') setTimeout(tick, 4000);
      } catch { if (alive) setTimeout(tick, 6000); }
    };
    tick();
    return () => { alive = false; };
  }, [send.campaign_id, locId]);
  useEffect(() => {
    (async () => { try { const id = await getActiveLocationSync(); setLocId(id); if (!supabase || !id) { setLoading(false); return; } await load(id); } catch {} finally { setLoading(false); } })();
  }, []);

  // Live audience count when the segment changes (prebuilt → preview by definition, saved → by id).
  const previewCount = async (segRef) => {
    if (!segRef) { setCount(null); return; }
    setCounting(true); setCount(null);
    try {
      const body = { action: 'preview_segment', ops_location_id: locId, location_ids: defaultScope(scope.siteId) };
      if (String(segRef).startsWith('prebuilt:')) { const p = prebuilt.find((x) => `prebuilt:${x.key}` === segRef); if (!p) { setCounting(false); return; } body.definition = p.definition; }
      else body.id = segRef;
      const { data } = await supabase.functions.invoke('marketing-segments', { body });
      setCount(typeof data?.count === 'number' ? data.count : null);
    } catch { setCount(null); } finally { setCounting(false); }
  };
  const pickSegment = (segRef) => { setForm((f) => ({ ...f, segment_id: segRef })); previewCount(segRef); };
  // A new site in the control: the count is that site's.
  useEffect(() => { if (scope.ready && form.segment_id) previewCount(form.segment_id); /* eslint-disable-line react-hooks/exhaustive-deps */ }, [scope.siteId]);

  const doSend = async () => {
    if (!form.segment_id) { setSend({ err: 'Pick an audience first.' }); return; }
    if ((form.channel === 'email' || form.channel === 'both') && !form.subject.trim()) { setSend({ err: 'Add an email subject.' }); return; }
    if ((form.channel === 'sms' || form.channel === 'both') && !form.sms_body.trim()) { setSend({ err: 'Add an SMS message.' }); return; }
    if (!window.confirm(`Send now to ${count != null ? count : 'the selected'} customer${count === 1 ? '' : 's'}${scope.siteId ? ` at ${scope.siteName}` : ''}? Unique codes will be issued (if an offer is attached) and messages sent. This can't be undone.`)) return;
    setSend({ busy: true });
    try {
      const html = compileEmail(form.email_blocks || []);
      const { data, error } = await supabase.functions.invoke('marketing-campaigns', { body: { action: 'blast_send', ops_location_id: locId, blast: {
        name: form.name || 'Quick send', segment_id: form.segment_id, channel: form.channel, offer_id: form.offer_id || null,
        subject: form.subject || null, email_html: html, email_blocks: form.email_blocks || null, sms_body: form.sms_body || null,
        location_ids: defaultScope(scope.siteId),
      } } });
      if (error) throw new Error(error.message);
      if (data?.error) throw new Error(data.error);
      setSend({ summary: data.summary, campaign_id: data.campaign_id, continuing: !!data.continuing });
    } catch (e) { setSend({ err: e.message || 'Send failed' }); }
  };

  const downloadCsv = async () => {
    try {
      const { data } = await supabase.functions.invoke('marketing-campaigns', { body: { action: 'blast_recipients', ops_location_id: locId, campaign_id: send.campaign_id } });
      const rows = data?.recipients || [];
      const csv = ['customer_id,name,email,phone,promo_code,status', ...rows.map((r) => [r.customer_id, csvCell(r.name), csvCell(r.email), csvCell(r.phone), r.promo_code, r.status].join(','))].join('\n');
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
      const a = document.createElement('a'); a.href = url; a.download = `quicksend-${send.campaign_id}.csv`; a.click(); URL.revokeObjectURL(url);
    } catch (e) { alert(e.message); }
  };

  const segmentOptions = () => (
    <>
      {prebuilt.length > 0 && <optgroup label="Prebuilt audiences">{prebuilt.map((p) => <option key={p.key} value={`prebuilt:${p.key}`}>{p.name}</option>)}</optgroup>}
      {segments.length > 0 && <optgroup label="Your segments">{segments.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>}
    </>
  );
  const smsLen = (form.sms_body || '').length;
  const smsSeg = smsLen === 0 ? 0 : smsLen <= 160 ? 1 : Math.ceil(smsLen / 153);

  if (loading) return <div style={S.empty}>Loading…</div>;
  if (!supabase || !locId) return <div style={S.empty}>Pick a location to send.</div>;

  // ---- result screen ----
  if (send.summary) {
    const sm = send.summary;
    return (
      <div className="sv-form sv-report" style={{ padding: '24px 32px 40px', overflowY: 'auto', height: '100%', boxSizing: 'border-box' }}>
        <div className="sv-hello" style={{ display: 'block' }}><div className="sv-where">Customers</div><h1 className="sv-h1">Quick send</h1></div>
        <div style={S.card}>
          {(() => {
            const pr = progress;
            const stillGoing = pr ? (pr.pending > 0 || pr.run?.status === 'running') : !!send.continuing;
            const stalled = pr && pr.pending > 0 && pr.run && pr.run.status !== 'running';
            return (
              <>
                <div style={{ fontSize: 16, fontWeight: 800, color: stillGoing ? 'var(--t1)' : 'var(--grn)', marginBottom: 6 }}>{stillGoing ? 'Sending…' : '✓ Sent'}</div>
                {pr && (
                  <div style={{ fontSize:16, color: 'var(--t2)', marginBottom: 6 }}>
                    {pr.done} of {pr.total} done · <b>{pr.sent} sent</b> · {pr.skipped} skipped{pr.failed ? ` · ${pr.failed} failed` : ''}{pr.pending ? ` · ${pr.pending} to go` : ''}
                    {stalled && <button style={{ ...S.ghost, marginLeft: 10 }} disabled={continuing === send.campaign_id} onClick={() => continueBlast(send.campaign_id)}>{continuing === send.campaign_id ? 'Continuing…' : 'Continue sending'}</button>}
                  </div>
                )}
              </>
            );
          })()}
          <div style={{ fontSize:17, color: 'var(--t1)' }}>{sm.candidates} matched · <b>{sm.sent} sent</b> · {sm.skipped} skipped{sm.failed ? ` · ${sm.failed} failed` : ''}</div>
          <div style={{ ...S.hint, marginTop: 6 }}>Skipped = no consent, suppressed, or unreachable on the chosen channel. Sandbox mode logs instead of delivering until a provider is configured.</div>
          <div style={{ display: 'flex', gap: 10, marginTop: 16 }}>
            <button style={S.ghost} onClick={downloadCsv}>⬇ Download recipients (CSV)</button>
            <button style={S.btn} onClick={() => { setSend({}); setForm({ name: '', segment_id: '', channel: 'email', offer_id: '', subject: '', email_blocks: STARTER_BLOCKS(), sms_body: '' }); setCount(null); }}>New quick send</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="sv-form sv-report" style={{ padding: '24px 32px 40px', overflowY: 'auto', height: '100%', boxSizing: 'border-box' }}>
      <div className="sv-hello" style={{ display: 'block' }}><div className="sv-where">Customers</div><h1 className="sv-h1">Quick send</h1></div>
      {recent.some((b) => b.progress && b.progress.pending > 0) && (
        <div style={{ ...S.card, borderColor: 'var(--amb-b, #f0c060)' }}>
          <div style={{ fontSize:17, fontWeight: 800, marginBottom: 6 }}>A quick send stopped before it finished</div>
          {recent.filter((b) => b.progress && b.progress.pending > 0).map((b) => (
            <div key={b.id} style={{ display: 'flex', gap: 12, alignItems: 'center', fontSize:16, marginBottom: 6 }}>
              <span><b>{b.name || 'Quick send'}</b> · {atVenue(b.created_at)} · {b.progress.sent} sent · {b.progress.failed} failed · {b.progress.pending} still to go</span>
              <button style={S.btn} disabled={continuing === b.id} onClick={() => continueBlast(b.id)}>{continuing === b.id ? 'Continuing…' : 'Continue sending'}</button>
            </div>
          ))}
          <div style={S.hint}>Continue picks up exactly where it stopped. Nobody who already received it gets it twice.</div>
        </div>
      )}
      <div style={S.sub}>Blast an offer to a segment right now. Pick the audience, write the message, attach an offer for unique single-use codes, and send. Consent &amp; suppression are always checked.</div>
      <MarketingSitesBar scope={scope} what="customers" onSite="The count and the send are the customers who have visited {site}." />

      <div style={S.card}>
        <div style={S.row3}>
          <div style={S.field}><label style={S.label}>Audience</label>
            <select style={S.input} value={form.segment_id} onChange={(e) => pickSegment(e.target.value)}>
              <option value="">Select…</option>
              {segmentOptions()}
            </select>
          </div>
          <div style={S.field}><label style={S.label}>Channel</label>
            <select style={S.input} value={form.channel} onChange={(e) => setForm({ ...form, channel: e.target.value })}><option value="email">Email</option><option value="sms">SMS</option><option value="both">Email + SMS</option></select>
          </div>
          <div style={S.field}><label style={S.label}>Attach offer <span style={{ color: 'var(--t4)', fontWeight: 500 }}>opt.</span></label>
            <select style={S.input} value={form.offer_id} onChange={(e) => setForm({ ...form, offer_id: e.target.value })}><option value="">No code</option>{offers.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
          </div>
        </div>
        <div style={{ marginTop: 2, marginBottom: 6 }}>
          {form.segment_id
            ? <span style={S.count}>{counting ? 'Counting…' : count != null ? `${count} customer${count === 1 ? '' : 's'} in this audience` : 'Count unavailable'}</span>
            : <span style={{ ...S.hint, marginTop: 0 }}>Pick an audience to see how many it reaches.</span>}
          <span style={{ ...S.hint, marginTop: 0, marginLeft: 8 }}>Not everyone is reachable — those without consent or who unsubscribed are skipped at send.</span>
        </div>
      </div>

      <div style={S.card}>
        <div style={S.field}><label style={S.label}>Internal name <span style={{ color: 'var(--t4)', fontWeight: 500 }}>(for your reports)</span></label><input style={S.input} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Friday flash offer" /></div>
        {(form.channel === 'email' || form.channel === 'both') && (
          <>
            <div style={S.field}><label style={S.label}>Email subject</label><input style={S.input} value={form.subject} onChange={(e) => setForm({ ...form, subject: e.target.value })} placeholder="A little something for you, {{first_name}}" /></div>
            <div style={S.field}><label style={S.label}>Email content</label><EmailBuilder blocks={form.email_blocks} onChange={(b) => setForm({ ...form, email_blocks: b })} locationId={locId} /></div>
          </>
        )}
        {(form.channel === 'sms' || form.channel === 'both') && (
          <div style={S.field}><label style={S.label}>SMS message</label>
            <div style={{ marginBottom: 6 }}>{MERGE_TAGS.map(([t]) => <button key={t} type="button" onClick={() => setForm((f) => ({ ...f, sms_body: (f.sms_body || '') + t }))} style={{ ...S.ghost, padding: '3px 8px', marginRight: 5, fontFamily: 'var(--font-mono,monospace)', fontSize:15 }}>{t}</button>)}</div>
            <textarea style={S.ta} value={form.sms_body} onChange={(e) => setForm({ ...form, sms_body: e.target.value })} placeholder="Hi {{first_name}}, today only: {{promo_code}}" />
            <div style={S.hint}>{smsLen} chars · {smsSeg} SMS segment{smsSeg === 1 ? '' : 's'} · a “Reply STOP” line is appended automatically.</div>
          </div>
        )}
        <div style={S.hint}>Merge tags: <code>{'{{first_name}}'}</code> <code>{'{{promo_code}}'}</code> (with an offer) <code>{'{{offer}}'}</code>. Unsubscribe / STOP footer added automatically.</div>
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', marginTop: 16 }}>
          <button style={S.btn} onClick={doSend} disabled={send.busy || !form.segment_id}>{send.busy ? 'Sending…' : `Send now${count != null ? ` → ${count}` : ''}`}</button>
          {send.err && <span style={S.err}>{send.err}</span>}
        </div>
      </div>
    </div>
  );
}

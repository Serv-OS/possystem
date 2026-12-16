// src/backoffice/sections/workforce/WfExitSurveys.jsx
//
// 5.12.220 (HR feedback, 5 Dec 2026): exit surveys in Back Office.
//   ExitSurveySettingsCard  Workforce, Settings: on or off, who gets the answers.
//   ExitSummaryCard         Workforce, Staff, Leavers: "Why people leave" across every answered survey.
//   ExitSurveyCell          the Exit survey column on the Leavers list (state, Send, Answers).
//   ExitAnswersModal        one leaver's answers.
// Rules, questions and words: supabase/functions/_shared/exitSurvey.js (the server uses the same file).

import { useState } from 'react';
import { Card, Badge, inputStyle, labelStyle } from '../../../staff/wfUi';
import * as wf from '../../../staff/wfData';
import { localeDateString } from '../../../lib/venueDates';
import { exitSurveyCfg, badEmails, parseEmails, reasonWords, EXIT_RATINGS, YES_MAYBE_NO } from '../../../../supabase/functions/_shared/exitSurvey.js';
import { getActiveCurrencyCode } from '../../../lib/currency';
import { activeUsWords, activeWord } from '../../../lib/venueWords.js';   // 5.12.311: UK and US words

const day = (iso) => (iso ? localeDateString(new Date(iso), { day: 'numeric', month: 'short', year: 'numeric' }) : '');
const ynm = (v) => YES_MAYBE_NO.find((x) => x.key === v)?.label || 'Not answered';

export function ExitSurveySettingsCard({ ctx, settings, showToast, onSettingsSaved }) {
  const cfg = exitSurveyCfg(settings?.settings);
  const [enabled, setEnabled] = useState(cfg.enabled);
  const [managersGet, setManagersGet] = useState(cfg.managersGet);
  const [extra, setExtra] = useState(cfg.extraEmails.join(', '));
  const [saving, setSaving] = useState(false);
  const bad = badEmails(extra);

  const save = async () => {
    if (bad.length) { showToast(`Not an email address: ${bad.join(', ')}`, 'error'); return; }
    setSaving(true);
    try {
      // The whole settings row is written back with only exitSurvey changed (saveSettings writes every column).
      const patch = { ...(settings || {}), settings: { ...(settings?.settings || {}), exitSurvey: { enabled, managersGet, extraEmails: parseEmails(extra) } } };
      const saved = await wf.saveSettings(patch, ctx.locationId, ctx.orgId);
      onSettingsSaved?.(saved || patch);
      showToast('Exit survey settings saved', 'success');
    } catch (e) {
      showToast(e.message || 'Could not save the exit survey settings', 'error');
    } finally { setSaving(false); }
  };

  return (
    <Card>
      <div style={{ fontSize: 15, fontWeight: 700 }}>Exit surveys</div>
      <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 2, lineHeight: 1.6, maxWidth: 560 }}>
        When you archive someone {activeUsWords() ? 'who has left' : 'as a leaver'}, they are sent a 2 minute survey by email and text (and the staff app, if they have it): why they left, a few ratings, and what you could do better. Their answers are emailed to the people below and kept under Staff, {activeWord('Leavers')}.
      </div>
      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginTop: 14, cursor: 'pointer' }}>
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} style={{ marginTop: 3 }} data-testid="exit-survey-enabled" />
        <span><span style={{ fontWeight: 600 }}>Send an exit survey when someone leaves</span>
          <span style={{ display: 'block', fontSize:15, color: 'var(--t3)', marginTop: 2 }}>Off means nothing is sent automatically. You can still send one by hand from Staff, {activeWord('Leavers')}.</span></span>
      </label>
      <div style={{ marginTop: 14, fontSize:17, fontWeight: 600 }}>Who gets the answers</div>
      <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 4 }}>The owner always does.</div>
      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginTop: 10, cursor: 'pointer' }}>
        <input type="checkbox" checked={managersGet} onChange={(e) => setManagersGet(e.target.checked)} style={{ marginTop: 3 }} />
        <span><span style={{ fontWeight: 600 }}>Site managers too</span>
          <span style={{ display: 'block', fontSize:15, color: 'var(--t3)', marginTop: 2 }}>Managers are emailed the answers and can read them in Back Office. Leave this off if {activeWord('leavers')} may be talking about their manager.</span></span>
      </label>
      <div style={{ marginTop: 12, maxWidth: 520 }}>
        <label style={labelStyle} htmlFor="exit-extra">Also email (for example your head office people team)</label>
        <input id="exit-extra" style={inputStyle} value={extra} onChange={(e) => setExtra(e.target.value)} placeholder="people@yourcompany.co.uk, hr@yourcompany.co.uk" />
        {bad.length > 0 && <div style={{ fontSize:15, color: 'var(--red)', marginTop: 4 }}>Not an email address: {bad.join(', ')}</div>}
      </div>
      <div style={{ marginTop: 14 }}>
        <button className="btn btn-acc" onClick={save} disabled={saving || bad.length > 0}>{saving ? 'Saving…' : 'Save'}</button>
      </div>
    </Card>
  );
}

export function ExitSummaryCard({ data }) {
  const s = data?.summary;
  if (!data?.canRead || !s || !s.sent) return null;
  const pct = (v) => (v == null ? '–' : `${Math.round(v * 100)}%`);
  const total = s.answered || 0;
  return (
    <Card style={{ marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ fontSize: 15, fontWeight: 700 }}>Why people leave</div>
        <div style={{ fontSize:16, color: 'var(--t3)' }}>{s.answered} of {s.sent} surveys answered ({pct(s.responseRate)})</div>
      </div>
      {total === 0 ? (
        <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 10 }}>No answers yet. They show here as {activeWord('leavers')} reply.</div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 18, marginTop: 12 }}>
          <div>
            <div style={{ fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 8 }}>Main reasons</div>
            <div style={{ display: 'grid', gap: 7 }}>
              {s.reasons.slice(0, 6).map((r) => (
                <div key={r.key}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize:16 }}><span>{r.label}</span><span className="mono">{r.count}</span></div>
                  <div style={{ height: 6, borderRadius: 3, background: 'var(--inset)', marginTop: 3 }}><div style={{ height: 6, borderRadius: 3, width: `${Math.max(4, (r.count / total) * 100)}%`, background: 'var(--acc)' }} /></div>
                </div>
              ))}
            </div>
          </div>
          <div>
            <div style={{ fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 8 }}>Average ratings (out of 5)</div>
            <div style={{ display: 'grid', gap: 6 }}>
              {EXIT_RATINGS.map((r) => (
                <div key={r.key} style={{ display: 'flex', justifyContent: 'space-between', fontSize:16 }}>
                  <span>{r.label}</span>
                  <span className="mono" style={{ fontWeight: 700, color: s.ratings[r.key] == null ? 'var(--t4)' : s.ratings[r.key] < 3 ? 'var(--red)' : 'var(--t1)' }}>{s.ratings[r.key] == null ? '–' : s.ratings[r.key].toFixed(1)}</span>
                </div>
              ))}
            </div>
            <div style={{ fontSize:16, marginTop: 12, color: 'var(--t2)', lineHeight: 1.6 }}>
              Would work here again: <b>{s.wouldReturn.yes}</b> yes, {s.wouldReturn.maybe} maybe, {s.wouldReturn.no} no<br />
              Would recommend us: <b>{s.recommend.yes}</b> yes, {s.recommend.maybe} maybe, {s.recommend.no} no
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}

/** The Exit survey cell on the Leavers list. */
export function ExitSurveyCell({ person, survey, canRead, busy, onSend, onOpen }) {
  const state = survey?.state || 'none';
  const noContact = !person?.email && !person?.mobile;
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
      {state === 'answered' && <Badge tone="green">Answered</Badge>}
      {state === 'sent' && <Badge tone="blue" >Sent {day(survey.sentAt)}</Badge>}
      {state === 'expired' && <Badge tone="grey">Link expired</Badge>}
      {state === 'none' && <span style={{ fontSize:15, color: 'var(--t4)' }}>{noContact ? 'No email or mobile' : 'Not sent'}</span>}
      {state === 'answered' && canRead && <button className="btn btn-ghost btn-xs" onClick={() => onOpen?.(survey)}>Answers</button>}
      {state !== 'answered' && !noContact && (
        <button className="btn btn-ghost btn-xs" disabled={busy} onClick={() => onSend?.(person)}>{busy ? 'Sending…' : state === 'none' ? 'Send survey' : 'Send again'}</button>
      )}
    </span>
  );
}

export function ExitAnswersModal({ person, survey, onClose }) {
  const a = survey?.answers || {};
  const rows = [
    ['Main reason', reasonWords(a, getActiveCurrencyCode())],
    ...EXIT_RATINGS.map((r) => [r.label, a.ratings?.[r.key] ? `${a.ratings[r.key]} out of 5` : 'Not answered']),
    ['Would work here again', ynm(a.wouldReturn)],
    ['Would recommend us as a place to work', ynm(a.recommend)],
    ['What we could have done better', a.better || 'Nothing written'],
    ['Anything else', a.anythingElse || 'Nothing written'],
  ];
  return (
    <div className="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 560 }}>
        <div style={{ fontSize: 17, fontWeight: 700 }}>Exit survey: {person?.name || activeWord('leaver')}</div>
        <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 4 }}>Answered {day(survey?.completedAt)}</div>
        <div style={{ marginTop: 14, display: 'grid', gap: 0 }}>
          {rows.map(([k, v]) => (
            <div key={k} style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 40%) 1fr', gap: 12, padding: '9px 0', borderBottom: '1px solid var(--bdr)' }}>
              <div style={{ fontSize:16, color: 'var(--t3)' }}>{k}</div>
              <div style={{ fontSize:16, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{v}</div>
            </div>
          ))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

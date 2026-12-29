// src/backoffice/sections/workforce/WfOnboarding.jsx
//
// Workforce › Onboarding — a real new-starter pipeline, per person:
//   1. Offer letter  — email the offer to the candidate (send-receipt)
//   2. Right to Work — upload the RTW document (private storage + compliance row)
//   3. Contract      — upload the contract + send a sign link; candidate signs
//                      via the public /sign/<token> page (lightweight e-sign)
//   4. Bank details  — captured for payroll (full details on the staff profile)
//   5. POS access    — set them up as a till user (auto-detected from posUserId)
// Each step writes through to wf_onboarding (steps + meta jsonb). Cases where
// every step is done show under the "Completed" tab.

import { useState, useEffect, useRef, useMemo } from 'react';
import { Icon } from '../../../components/ServOSIcons';
import { Card, EmptyState, Badge, RoleChip, initials, inputStyle, labelStyle, LoadingCard } from '../../../staff/wfUi';
import * as wf from '../../../staff/wfData';
import { activeRegionPack, docLabel } from '../../../lib/regionPack';
import { localeDateString } from '../../../lib/venueDates';
import { inviteState } from '../../../lib/staffInvite';
import { searchAndSort, noMatchWords } from '../../../staff/staffSearch';
// 5.12.57: what onboarding says when a venue has no contract of its own to offer.
import { noTemplateWords } from '../../../staff/docTemplates';
import { signedCopyPath } from '../../../../supabase/functions/_shared/docPaths.js';
import { activeUsWords, activeWord } from '../../../lib/venueWords.js';   // 5.12.311: UK and US words

export const STEPS = [
  { key: 'offer', label: 'Offer letter' },
  // 5.12.57: the work document's name follows the venue (Right to Work in the UK, Form I-9 in the US).
  { key: 'rtw', get label() { return activeRegionPack().workDocLabel; } },
  { key: 'contract', label: 'Contract' },
  { key: 'bank', label: 'Bank details' },
  { key: 'posUser', label: 'POS access' },
];
export const freshSteps = () => STEPS.map(s => ({ key: s.key, status: 'pending', completedAt: null }));

// A case counts as done when every step is complete, treating POS access as
// done if the staff record is already linked to a till user (that step is
// inferred from posUserId rather than ticked by hand).
export const caseDone = (c, member) => (c.steps || []).length > 0 && (c.steps || []).every(s => s.status === 'complete' || (s.key === 'posUser' && !!member?.posUserId));
/** Which onboarding steps are still outstanding, as human labels — the rota
 *  gate names them so "you can't schedule Jane" comes with a reason. */
export const missingSteps = (c, member) => (c?.steps || [])
  .filter(s => !(s.status === 'complete' || (s.key === 'posUser' && !!member?.posUserId)))
  .map(s => (STEPS.find(x => x.key === s.key)?.label || s.key));

// Older cases stored label-style step keys ("Right to work", "Bank & tax
// details", 7 steps). markStep matches on the short keys above, so against a
// legacy array it silently updates NOTHING — actions worked (email sent, doc
// uploaded, bank saved) but never ticked. Heal on load: rebuild the steps from
// the current STEPS, inferring completion from the meta evidence each action
// leaves behind. The healed shape persists on the next save.
const LEGACY_KEY_MAP = { 'Offer accepted': 'offer', 'Right to work': 'rtw', 'Contract signed': 'contract', 'Bank & tax details': 'bank', 'POS user created': 'posUser' };
//
// v5.6.1 — DERIVE ALWAYS, for every case, not just legacy ones. This used to
// early-return whenever a case already carried the five modern keys, so the
// evidence inference only ever healed LEGACY rows. For a modern case the step
// status was purely whatever some write path had imperatively ticked — and any
// writer that forgot left it "pending" forever with the evidence sitting right
// there. That is exactly what happened when bank details were added from the
// staff app: wf_staff.bank_account_masked was set, the step stayed pending.
//
// The staff RECORD is evidence too, not just onboarding meta. Bank details and
// POS access live on wf_staff, so wherever they are entered — staff app, Back
// Office, Manager app — the step closes with no write site needing to know.
// Explicitly-complete steps are never downgraded.
export function normalizeCase(c, staff = null) {
  const meta = c.meta || {};
  const legacy = {};
  (c.steps || []).forEach(s => { const k = LEGACY_KEY_MAP[s.key] || s.key; legacy[k] = s; });
  const inferred = {
    offer: meta.offerAccepted ? { status: 'complete', completedAt: meta.offerAccepted.acceptedAt || null }
      : meta.offerSentAt ? { status: 'complete', completedAt: meta.offerSentAt } : null,
    rtw: meta.rtwPath ? { status: 'complete', completedAt: null } : null,
    contract: meta.signature ? { status: 'complete', completedAt: meta.signature.signedAt || null }
      : (meta.contractHtml || meta.contractPath) ? { status: 'sent', completedAt: null } : null,
    // Either source counts — the staff record is the one that actually pays them.
    // v5.11.101: a US venue pays through its payroll provider, which holds bank details: nothing to
    // capture here, so the step is done by itself (and never holds someone off the rota).
    bank: (meta.bankMasked || staff?.bankMasked || !activeRegionPack().bankDetails) ? { status: 'complete', completedAt: meta.bankCapturedAt || null } : null,
    posUser: staff?.posUserId ? { status: 'complete', completedAt: null } : null,
  };
  const steps = STEPS.map(({ key }) => {
    const old = legacy[key];
    if (old?.status === 'complete') return { key, status: 'complete', completedAt: old.completedAt || null };
    const inf = inferred[key];
    if (inf) return { key, ...inf };
    return { key, status: old?.status || 'pending', completedAt: old?.completedAt || null };
  });
  const status = steps.every(s => s.status === 'complete') ? 'complete' : 'inProgress';
  return { ...c, steps, status };
}
export const genToken = () => (crypto?.randomUUID ? crypto.randomUUID().replace(/-/g, '') : `${Date.now()}${Math.random().toString(36).slice(2)}`) + Math.random().toString(36).slice(2, 8);
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const toHtml = text => `<div style="white-space:pre-wrap;font-family:system-ui,-apple-system,sans-serif;line-height:1.6;font-size:14px;color:#111">${esc(text)}</div>`;

// Pick an offer/contract template, merge in this person's details, preview, send.
// Exported — the staff profile reuses it to regenerate contracts post-onboarding.
export function PickTemplateModal({ kind, member, role, ctx, title, cta, onClose, onConfirm }) {
  const [tpls, setTpls] = useState([]);
  const [selId, setSelId] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    (async () => {
      const all = await wf.loadTemplates(ctx.locationId, kind).catch(() => []);
      const scoped = kind === 'contract' ? all.filter(t => !t.contractType || t.contractType === member.contractType) : all;
      const list = scoped.length ? scoped : all;
      if (!live) return;
      setTpls(list); setSelId(list[0]?.id || ''); setLoading(false);
    })();
    return () => { live = false; };
  }, []);
  const sel = tpls.find(t => t.id === selId);
  const vars = wf.templateVars(member, role, ctx.locName);
  const merged = sel ? wf.mergeTemplate(sel.body, vars) : '';
  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 620, maxHeight: '88vh', overflowY: 'auto' }}>
        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>{title}</div>
        <div style={{ fontSize:16, color: 'var(--t3)', marginBottom: 14 }}>For {member.name}. Pick a template — their details are merged in automatically. Edit templates in Workforce → Settings.</div>
        {/* 5.12.57: with nothing to offer (a US venue has no built in contract) say where to add one. */}
        {loading ? <div style={{ color: 'var(--t3)', fontSize:16 }}>Loading templates…</div> : !tpls.length ? <div style={{ color: 'var(--amber)', fontSize:16, lineHeight: 1.5 }}>{noTemplateWords(kind)}</div> : (<>
          <div style={{ marginBottom: 12 }}><label style={labelStyle}>Template</label><select style={inputStyle} value={selId} onChange={e => setSelId(e.target.value)}>{tpls.map(t => <option key={t.id} value={t.id}>{t.name}{t.builtin ? ' (built-in)' : ''}</option>)}</select></div>
          <label style={labelStyle}>Preview</label>
          <div style={{ maxHeight: 320, overflowY: 'auto', padding: 14, borderRadius: 10, background: 'var(--bg3)', border: '1px solid var(--bdr2)', fontSize:16, lineHeight: 1.6, whiteSpace: 'pre-wrap' }}>{merged}</div>
        </>)}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-acc" disabled={busy || !sel} onClick={async () => { setBusy(true); try { await onConfirm(merged, sel); } finally { setBusy(false); } }}>{busy ? 'Sending…' : cta}</button>
        </div>
      </div>
    </div>
  );
}

export default function WfOnboarding({ ctx, staff = [], leavers = [], roles, sections, settings, week, showToast, onSetPos, staffQuery = '', aToZ = false }) {
  const [cases, setCases] = useState([]);
  const [loading, setLoading] = useState(true);
  const [picking, setPicking] = useState(false);
  const [tab, setTab] = useState('active'); // active | done | archived
  const rolesMap = (roles && roles.map) || {};
  const nameOf = id => (staff.find(s => s.id === id) || {});

  async function reload() {
    setLoading(true);
    try {
      const byId = Object.fromEntries((staff || []).map(x => [x.id, x]));
      setCases((await wf.loadOnboarding(ctx.locationId) || []).map(c => normalizeCase(c, byId[c.staffId])));
    }
    catch (e) { showToast(e.message || 'Could not load onboarding', 'error'); }
    finally { setLoading(false); }
  }
  useEffect(() => { reload(); /* eslint-disable-next-line */ }, [ctx.locationId]);

  const onboardedIds = useMemo(() => new Set(cases.map(c => c.staffId)), [cases]);
  const candidates = staff.filter(s => !onboardedIds.has(s.id));

  const patchCase = async (c, patch) => {
    const next = { ...c, ...patch };
    const steps = next.steps || [];
    next.status = steps.length && steps.every(s => s.status === 'complete') ? 'complete' : 'inProgress';
    setCases(prev => prev.map(x => x.id === c.id ? next : x));
    // Rethrow on failure — callers show their own toast. Swallowing here let
    // actions report success while the step save had actually failed.
    try { const saved = await wf.saveOnboarding(next, ctx.locationId, ctx.orgId); setCases(prev => prev.map(x => x.id === c.id ? normalizeCase(saved, (staff || []).find(m => m.id === saved.staffId)) : x)); return saved; }
    catch (e) { reload(); throw e; }
  };

  const markStep = (c, key, status = 'complete', meta) =>
    patchCase(c, {
      steps: (c.steps || []).map(s => s.key === key ? { ...s, status, completedAt: status === 'complete' ? new Date().toISOString() : null } : s),
      ...(meta ? { meta: { ...(c.meta || {}), ...meta } } : {}),
    });

  const startOnboarding = async (member) => {
    setPicking(false);
    const tmp = { id: `tmp-${Date.now()}`, staffId: member.id, roleKey: member.role, steps: freshSteps(), status: 'inProgress', meta: {} };
    setCases(prev => [tmp, ...prev]);
    try {
      const saved = await wf.saveOnboarding(tmp, ctx.locationId, ctx.orgId);
      setCases(prev => prev.map(x => x.id === tmp.id ? saved : x));
      // THE INVITE IS THE MANAGER'S TO SEND (Peter, 21 Sep 2026): "I actually
      // dont think it should trigger the email straight away, we should manully
      // click it so the manager can create all the documents etc."
      //
      // v5.5.996 sent it automatically here, the moment onboarding started. That
      // emailed the new starter before their offer, contract or anything else
      // existed, and it fired ONCE: a record with no email yet (the common case
      // while somebody is still being set up) never got one at all, with no way
      // to send it afterwards. It is now a button on the card, pressed when the
      // manager is ready.
      showToast('Onboarding started. Send the staff app invite from their card when you are ready.', 'success');
      // New-starter training templates: any active module flagged auto-assign
      // (matching their position) lands in their staff app right away.
      try {
        const { assigned } = await wf.autoAssignTraining(member, ctx.locationId, ctx.orgId, ctx?.actor?.name);
        if (assigned > 0) showToast(`${assigned} training module${assigned === 1 ? '' : 's'} assigned automatically`, 'info');
      } catch (e) { console.warn('[onboarding] auto-assign training:', e?.message); }
    }
    catch (e) { showToast(e.message || 'Could not start onboarding', 'error'); setCases(prev => prev.filter(x => x.id !== tmp.id)); }
  };

  if (loading) return <LoadingCard label="Loading onboarding…" />;

  // 5.12.89 (HR feedback, 23 Nov 2026: "Unknown" cards on Onboarding). A case whose person has been
  // archived as a leaver used to stay in the list with no name (the staff list leaves leavers out, so
  // the card read "Unknown" and its buttons acted on nobody). Those cases now sit under Archived,
  // read only, with the person's name and the day they left. Reinstating the person brings the case back.
  const staffIds = new Set((staff || []).map(m => m.id));
  const leaverById = Object.fromEntries((leavers || []).map(m => [m.id, m]));
  const isArchived = c => !String(c.id).startsWith('tmp-') && !staffIds.has(c.staffId) && (!!leaverById[c.staffId] || staffIds.size > 0);
  const archivedCases = cases.filter(isArchived);
  const liveCases = cases.filter(c => !isArchived(c));
  const activeCases = liveCases.filter(c => !caseDone(c, nameOf(c.staffId)));
  const doneCases = liveCases.filter(c => caseDone(c, nameOf(c.staffId)));
  // 5.12.219: the search box and A to Z narrow and order the cards on every tab (the counts stay whole).
  const caseOpts = { query: staffQuery, aToZ, personOf: c => nameOf(c.staffId) };
  const shown = searchAndSort(tab === 'archived' ? archivedCases : tab === 'done' ? doneCases : activeCases, caseOpts);
  const archivedShown = searchAndSort(archivedCases, { query: staffQuery, aToZ, personOf: c => leaverById[c.staffId] || {} });
  const searching = !!String(staffQuery).trim();

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 17, fontWeight: 700 }}>{activeWord('New starters')}</div>
          {/* 5.12.57: the work document and the bank step follow the venue (a UK venue reads as before). */}
          <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 2 }}>{activeRegionPack().country === 'US' ? `Take each new hire from offer to first shift: offer letter, ${activeRegionPack().workDocLabel}, signed contract and POS access.` : 'Take each new hire from offer to first shift: offer letter, Right to Work, signed contract, bank details and POS access.'}</div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn btn-ghost btn-sm" onClick={reload} title="Refresh (e.g. after a candidate signs)"><Icon name="status" size={14} /> Refresh</button>
          <button className="btn btn-acc" disabled={!candidates.length} onClick={() => setPicking(true)}><Icon name="plus" size={14} /> Start onboarding</button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: 6, marginBottom: 14 }}>
        {[['active', `In progress (${activeCases.length})`], ['done', `Completed (${doneCases.length})`], ...(archivedCases.length || tab === 'archived' ? [['archived', `Archived (${archivedCases.length})`]] : [])].map(([k, lbl]) => (
          <button key={k} onClick={() => setTab(k)} className={tab === k ? 'btn btn-acc btn-sm' : 'btn btn-ghost btn-sm'}>{lbl}</button>
        ))}
      </div>

      {tab === 'archived' ? (
        archivedCases.length === 0
          ? <EmptyState icon="team" title="Nothing archived" body={activeUsWords() ? 'When someone who was being onboarded leaves and is archived, their onboarding moves here.' : 'When someone who was being onboarded is archived as a leaver, their onboarding moves here.'} />
          : archivedShown.length === 0
            ? <EmptyState icon="team" title="No match" body={noMatchWords(staffQuery)} />
            : <ArchivedCases cases={archivedShown} leaverById={leaverById} rolesMap={rolesMap} />
      ) : shown.length === 0 && searching ? (
        <EmptyState icon="team" title="No match" body={noMatchWords(staffQuery)} />
      ) : shown.length === 0 ? (
        tab === 'done'
          ? <EmptyState icon="team" title="No completed onboardings yet" body={activeUsWords() ? 'Once every step for a new hire is checked off (including POS access), they move here automatically.' : 'Once every step on a starter is checked off (including POS access), they move here automatically.'} />
          : <EmptyState icon="team" title="No one onboarding" body={candidates.length ? (activeRegionPack().country === 'US' ? `Start onboarding a new hire to email their offer, collect their ${activeRegionPack().workDocLabel} and get the contract signed.` : 'Start onboarding a new hire to email their offer, collect Right to Work, get the contract signed and capture bank details.') : 'Add a staff member first, then onboard them here.'} cta={candidates.length ? 'Start onboarding' : undefined} onCta={candidates.length ? () => setPicking(true) : undefined} />
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          {shown.map(c => <OnboardingCard key={c.id} c={c} member={nameOf(c.staffId)} rolesMap={rolesMap} ctx={ctx} showToast={showToast} markStep={markStep} patchCase={patchCase} onStaffChanged={reload} onSetPos={onSetPos} />)}
        </div>
      )}

      {picking && <PickStaffModal candidates={candidates} rolesMap={rolesMap} onClose={() => setPicking(false)} onPick={startOnboarding} />}
    </>
  );
}

// 5.12.89: onboarding cases of people who have left. Read only: who, when they left, and how far the
// onboarding got. Nothing here can be sent or ticked (the person is no longer on the team).
function ArchivedCases({ cases, leaverById, rolesMap }) {
  const day = iso => iso ? localeDateString(new Date(String(iso).slice(0, 10) + 'T00:00:00'), { day: '2-digit', month: 'short', year: 'numeric' }) : '';
  return (
    <Card style={{ padding: 0, overflow: 'hidden' }}>
      <div style={{ padding: '12px 16px', fontSize:16, color: 'var(--t3)', borderBottom: '1px solid var(--bdr)', lineHeight: 1.5 }}>
        These people have left, so their onboarding is closed. To bring someone back, reinstate them from Workforce, Staff, {activeWord('Leavers')}: their onboarding returns to the lists above.
      </div>
      {cases.map(c => {
        const m = leaverById[c.staffId] || null;
        const steps = c.steps || [];
        const done = steps.filter(st => st.status === 'complete');
        return (
          <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', borderBottom: '1px solid var(--bdr)', flexWrap: 'wrap' }}>
            <span style={{ width: 32, height: 32, borderRadius: 9, background: 'var(--inset)', border: '1px solid var(--inset-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize:15, fontWeight: 700, color: 'var(--t3)' }}>{initials(m?.name || '')}</span>
            <div style={{ flex: 1, minWidth: 180 }}>
              <div style={{ fontSize:17, fontWeight: 700, color: 'var(--t2)' }}>{m?.name || 'Former team member'}</div>
              <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 2 }}>
                {m ? <>{m.leaverDate ? `Left ${day(m.leaverDate)}` : 'Left'}{(m.role || c.roleKey) ? <> · <RoleChip role={m.role || c.roleKey} roles={rolesMap} /></> : null}</> : 'Their staff record is no longer on this site.'}
              </div>
            </div>
            <div style={{ fontSize:15, color: 'var(--t3)', textAlign: 'right' }}>
              <Badge tone="grey">{done.length} of {steps.length} steps done</Badge>
              {done.length > 0 && <div style={{ marginTop: 4, fontSize:15, color: 'var(--t4)' }}>{done.map(st => STEPS.find(x => x.key === st.key)?.label || st.key).join(', ')}</div>}
            </div>
          </div>
        );
      })}
    </Card>
  );
}

function OnboardingCard({ c, member, rolesMap, ctx, showToast, markStep, patchCase, onStaffChanged, onSetPos }) {
  const meta = c.meta || {};
  const stepStatus = k => (c.steps || []).find(s => s.key === k)?.status || 'pending';
  const posDone = !!member.posUserId || stepStatus('posUser') === 'complete';
  const done = STEPS.filter(s => (s.key === 'posUser' ? posDone : stepStatus(s.key) === 'complete')).length;
  const pct = Math.round((done / STEPS.length) * 100);
  const allDone = done === STEPS.length;

  return (
    <Card style={allDone ? { borderColor: 'var(--grn-b)' } : undefined}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
        <span style={{ width: 38, height: 38, borderRadius: 10, background: 'var(--inset)', border: '1px solid var(--inset-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize:17, fontWeight: 800, color: 'var(--t2)' }}>{initials(member.name)}</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 15, fontWeight: 700 }}>{member.name || 'Unknown'}</div>
          <RoleChip role={member.role} roles={rolesMap} />
        </div>
        {allDone ? <Badge tone="green">Complete</Badge> : <Badge tone="amber">{done}/{STEPS.length} done</Badge>}
      </div>
      <div style={{ height: 6, borderRadius: 999, background: 'var(--inset)', overflow: 'hidden', marginBottom: 14 }}>
        <div style={{ height: '100%', width: `${pct}%`, background: allDone ? 'var(--grn)' : 'var(--acc)', transition: 'width .25s' }} />
      </div>

      {/* THE STAFF APP INVITE (21 Sep 2026). It used to fire once, inside "Start
          onboarding", and only if the record already had an email. Add the email a
          minute later, as anybody does when setting a person up, and there was no way
          to send it at all. Now it lives here, where you can see whether it went and
          send it again. */}
      <StaffAppInvite member={member} showToast={showToast} onSent={onStaffChanged} />

      <div style={{ display: 'grid', gap: 8 }}>
        <StepRow done={stepStatus('offer') === 'complete'} label="Offer letter" hint={
          meta.offerAccepted ? `Accepted ${localeDateString(new Date(meta.offerAccepted.acceptedAt))}${meta.offerAccepted.via === 'manual' ? ' (marked by manager)' : ''}`
            : meta.offerSentAt ? `Sent ${localeDateString(new Date(meta.offerSentAt))} — awaiting acceptance`
              : (member.email ? 'Email the offer to the candidate' : 'No email on file — add one in Staff')}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <SignedCopyButton c={c} kind="offer" locationId={ctx.locationId} showToast={showToast} />
            <OfferAction c={c} member={member} role={rolesMap[member.role]} ctx={ctx} showToast={showToast} markStep={markStep} done={stepStatus('offer') === 'complete'} />
          </span>
        </StepRow>

        {/* v5.11.101: the work document follows the venue (Right to Work in the UK, Form I-9 in the US). */}
        <StepRow done={stepStatus('rtw') === 'complete'} label={activeRegionPack().workDocLabel} hint={meta.rtwPath ? `Uploaded. Approve it in Compliance to complete the ${activeRegionPack().workDocLabel} check` : `Upload their ${activeRegionPack().workDocLabel}`}>
          <UploadAction type={activeRegionPack().requiredDocs[0]} c={c} member={member} ctx={ctx} showToast={showToast} markStep={markStep} metaKey="rtwPath" stepKey="rtw" done={stepStatus('rtw') === 'complete'} />
        </StepRow>

        <StepRow done={stepStatus('contract') === 'complete'} label="Contract" hint={meta.signature ? `Signed by ${meta.signature.name} · ${localeDateString(new Date(meta.signature.signedAt))}` : (meta.contractHtml || meta.contractPath) ? (meta.contractSentAt ? 'Emailed — awaiting signature (or Sign now)' : 'Ready — Sign now on device, or email it') : 'Generate from a template or upload a PDF'}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <SignedCopyButton c={c} kind="contract" locationId={ctx.locationId} showToast={showToast} />
            <ContractAction c={c} member={member} role={rolesMap[member.role]} ctx={ctx} showToast={showToast} patchCase={patchCase} />
          </span>
        </StepRow>

        {activeRegionPack().bankDetails ? <StepRow done={stepStatus('bank') === 'complete'} label="Bank details" hint={meta.bankMasked ? `On file · ${meta.bankMasked}` : 'Capture for payroll (stored masked)'}>
          <BankAction c={c} member={member} ctx={ctx} showToast={showToast} markStep={markStep} done={stepStatus('bank') === 'complete'} />
        </StepRow> : null}

        {/* 5.12.91 (HR feedback batch 2, 24 Nov 2026): till access is given here. It used to say "In Staff"
            and send the manager to another page. The same box as Staff, Set as POS user: role, a PIN
            (Generate picks a free one) and a tick to text it to them. */}
        <StepRow done={posDone} label="POS access" hint={posDone ? 'POS user created' : 'Give them a POS login and PIN. Generate picks a PIN for you and can text it to them.'}>
          {posDone ? <Badge tone="green">Done</Badge>
            : onSetPos && member?.id ? <button className="btn btn-acc btn-sm" onClick={() => onSetPos(member)}><Icon name="plus" size={13} /> Set up POS access</button>
            : <span style={{ fontSize:15, color: 'var(--t4)' }}>In Staff</span>}
        </StepRow>
      </div>
    </Card>
  );
}

/** 5.12.350: the signed offer letter or contract, kept as a PDF on the person's file (also under Signed
 *  documents in Compliance). Shows once it is accepted or signed; makes the copy first if it is not there. */
function SignedCopyButton({ c, kind, locationId, showToast }) {
  const [busy, setBusy] = useState(false);
  if (!signedCopyPath(kind, c.meta, locationId, c.staffId) || String(c.id).startsWith('tmp-')) return null;
  const open = async () => {
    setBusy(true);
    const win = window.open('', '_blank');   // opened on the click, so Safari does not block it
    try {
      const path = await wf.ensureSignedCopy(c.id, kind);
      const url = path ? await wf.signedDocUrl(path, 120) : null;
      if (!url) throw new Error('Could not open the signed copy');
      if (win) win.location.href = url; else window.open(url, '_blank', 'noopener');
    } catch (e) {
      if (win) win.close();
      showToast(e.message || 'Could not open the signed copy', 'error');
    } finally { setBusy(false); }
  };
  return <button className="btn btn-ghost btn-sm" disabled={busy} onClick={open}><Icon name="tag" size={13} /> {busy ? 'Opening…' : 'Signed copy'}</button>;
}

function StepRow({ done, label, hint, children }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '8px 10px', borderRadius: 10, background: done ? 'var(--grn-d)' : 'var(--inset)', border: `1px solid ${done ? 'var(--grn-b)' : 'var(--inset-border)'}` }}>
      <span style={{ width: 22, height: 22, borderRadius: '50%', flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: done ? 'var(--grn)' : 'transparent', border: `1.5px solid ${done ? 'var(--grn)' : 'var(--bdr2)'}`, color: '#06130C' }}>{done && <Icon name="check" size={12} stroke={2.5} />}</span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize:17, fontWeight: 600 }}>{label}</div>
        <div style={{ fontSize:15, color: 'var(--t3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{hint}</div>
      </div>
      <div style={{ flexShrink: 0 }}>{children}</div>
    </div>
  );
}

const offerAcceptBlock = link => `<p style="margin-top:20px"><a href="${link}" style="display:inline-block;background:#15C26A;color:#06130C;font-weight:700;padding:12px 20px;border-radius:10px;text-decoration:none">Review &amp; accept your offer</a></p>
<p style="color:#666;font-size:13px">Or paste this link into your browser:<br/>${link}</p>`;

/**
 * The staff app invite: one email with a one-use link to create their login.
 *
 * It is a row of its own rather than a sixth step, because it is not part of
 * the legal pipeline and it can be sent at any point, as many times as needed
 * (a lost email, a typo'd address, an invite that ran out). The rule for what
 * it says and whether it can be pressed is lib/staffInvite.js.
 */
function StaffAppInvite({ member, showToast, onSent }) {
  const [busy, setBusy] = useState(false);
  const state = inviteState(member, Date.now(), activeRegionPack().currency);
  const send = async () => {
    if (busy || !state.can) return;
    setBusy(true);
    try {
      await wf.sendPortalInvite(member.id);
      showToast(`Staff app invite emailed to ${member.email}`, 'success');
      onSent?.();
    } catch (e) {
      showToast(`Could not send the invite: ${e.message || 'error'}`, 'error');
    } finally { setBusy(false); }
  };
  return (
    <div style={{
      display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap',
      padding: '9px 11px', marginBottom: 12, borderRadius: 10,
      background: 'var(--inset)', border: '1px solid var(--inset-border)',
    }}>
      <Icon name="user" size={15} />
      <div style={{ flex: 1, minWidth: 180 }}>
        <div style={{ fontSize:17, fontWeight: 700, color: 'var(--t1)' }}>Staff app</div>
        <div style={{ fontSize:15, color: 'var(--t4)', lineHeight: 1.45 }}>{state.hint}</div>
      </div>
      {state.kind === 'has_app'
        ? <Badge tone="green">Has the app</Badge>
        : (
          <button className="btn btn-ghost btn-sm" disabled={busy || !state.can} onClick={send}
            title={state.can ? state.hint : 'Add an email to their record in Staff first'}>
            {busy ? 'Sending…' : state.label}
          </button>
        )}
    </div>
  );
}

function OfferAction({ c, member, role, ctx, showToast, markStep, done }) {
  const [pick, setPick] = useState(false);
  const [busy, setBusy] = useState(false);
  const meta = c.meta || {};
  if (meta.offerAccepted) return <Badge tone="green">Accepted</Badge>;
  if (!member.email) return <span style={{ fontSize:15, color: 'var(--t4)' }}>Add email</span>;

  const send = async (merged) => {
    const token = meta.signToken || genToken();
    const offerHtml = toHtml(merged);
    const link = `${window.location.origin}/sign/${token}`;
    await wf.sendEmail(member.email, `Your offer from ${ctx.locName}`, offerHtml + offerAcceptBlock(link), ctx.locationId);
    try {
      await markStep(c, 'offer', 'complete', { offerSentAt: new Date().toISOString(), offerHtml, signToken: token });
    } catch (e) {
      showToast('Offer emailed, but progress could not be saved: ' + (e.message || 'error'), 'error');
      setPick(false);
      return;
    }
    showToast(done ? 'Offer letter re-sent' : 'Offer letter emailed — they can accept from the link inside', 'success');
    setPick(false);
  };

  const markAccepted = async () => {
    setBusy(true);
    try {
      await markStep(c, 'offer', 'complete', { offerAccepted: { acceptedAt: new Date().toISOString(), via: 'manual' } });
      showToast('Offer marked as accepted', 'success');
      // 5.12.350: keep the signed copy on their file now (best effort; Signed copy makes it later if this fails).
      if (c.meta?.offerHtml) wf.ensureSignedCopy(c.id, 'offer').catch(() => {});
    } catch (e) { showToast(e.message || 'Could not save', 'error'); }
    finally { setBusy(false); }
  };

  return (<>
    {done ? (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        <button className="btn btn-ghost btn-xs" disabled={busy} onClick={() => setPick(true)}>Resend</button>
        <button className="btn btn-acc btn-xs" disabled={busy} onClick={markAccepted} title="e.g. they accepted by reply or in person">Mark accepted</button>
      </div>
    ) : (
      <button className="btn btn-acc btn-xs" onClick={() => setPick(true)}>Send offer</button>
    )}
    {pick && <PickTemplateModal kind="offer" member={member} role={role} ctx={ctx} title={done ? 'Resend offer letter' : 'Send offer letter'} cta={done ? 'Resend offer' : 'Send offer'} onClose={() => setPick(false)}
      onConfirm={async (m) => { try { await send(m); } catch (e) { showToast('Could not send: ' + (e.message || 'error'), 'error'); } }} />}
  </>);
}

function UploadAction({ type, c, member, ctx, showToast, markStep, metaKey, stepKey, done }) {
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  if (done) return <Badge tone="green">On file</Badge>;
  const pick = async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) { showToast('File must be under 10MB', 'error'); return; }
    setBusy(true);
    try {
      const { path } = await wf.uploadWfDocument(file, ctx.locationId, member.id, type);
      // One current doc per person per type — re-uploads replace, never duplicate.
      // Lands as 'pending': a manager must review + approve it in Compliance
      // (that's the actual RTW check), setting issued/expiry dates there.
      await wf.upsertStaffDocument({ staffId: member.id, type, fileUrl: path, status: 'pending' }, ctx.locationId, ctx.orgId).catch(() => {});
      await markStep(c, stepKey, 'complete', { [metaKey]: path });
      showToast(`${docLabel(type)} uploaded. Approve it in Compliance to complete the check`, 'success');
    } catch (err) { showToast('Upload failed: ' + (err.message || 'error'), 'error'); }
    finally { setBusy(false); }
  };
  return (<>
    <input ref={ref} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic" style={{ display: 'none' }} onChange={pick} />
    <button className="btn btn-acc btn-xs" disabled={busy} onClick={() => ref.current?.click()}>{busy ? 'Uploading…' : 'Upload'}</button>
  </>);
}

export const signEmailHtml = (name, locName, link) => `<div style="font-family:system-ui,sans-serif;max-width:560px"><p>Dear ${esc(name)},</p>
<p>Your contract with ${esc(locName)} is ready to sign. Please review and sign it here:</p>
<p><a href="${link}" style="display:inline-block;background:#15C26A;color:#06130C;font-weight:700;padding:12px 20px;border-radius:10px;text-decoration:none">Review &amp; sign your contract</a></p>
<p style="color:#666;font-size:13px">Or paste this link into your browser:<br/>${link}</p>
<p>Warm regards,<br/>${esc(locName)}</p></div>`;

function ContractAction({ c, member, role, ctx, showToast, patchCase }) {
  const meta = c.meta || {};
  const [pick, setPick] = useState(false);
  const [busy, setBusy] = useState(false);
  const ref = useRef(null);
  if (meta.signature) return <Badge tone="green">Signed</Badge>;

  const hasContract = !!(meta.contractHtml || meta.contractPath);
  const token = meta.signToken;
  const signUrl = token ? `${window.location.origin}/sign/${token}` : null;

  // Generate the contract from a template (no email required — sign in-app or email).
  const generate = async (merged) => {
    const t = meta.signToken || genToken();
    await patchCase(c, { meta: { ...meta, contractHtml: toHtml(merged), contractPath: null, signToken: t }, steps: (c.steps || []).map(s => s.key === 'contract' ? { ...s, status: 'sent' } : s) });
    showToast('Contract ready — tap "Sign now" to sign on this device, or email it', 'success');
    setPick(false);
  };

  // Upload a ready-made PDF instead.
  const uploadContract = async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    setBusy(true);
    try {
      const { path } = await wf.uploadWfDocument(file, ctx.locationId, member.id, 'contract');
      await wf.saveDocument({ staffId: member.id, type: 'other', fileUrl: path, status: 'valid' }, ctx.locationId, ctx.orgId).catch(() => {});
      const t = meta.signToken || genToken();
      await patchCase(c, { meta: { ...meta, contractPath: path, contractHtml: null, signToken: t }, steps: (c.steps || []).map(s => s.key === 'contract' ? { ...s, status: 'sent' } : s) });
      showToast('Contract uploaded — tap "Sign now" or email it', 'success');
    } catch (err) { showToast('Upload failed: ' + (err.message || 'error'), 'error'); }
    finally { setBusy(false); }
  };

  const emailLink = async () => {
    if (!member.email) { showToast('Add an email for this person in Staff first', 'error'); return; }
    setBusy(true);
    try {
      await wf.sendEmail(member.email, `Sign your contract — ${ctx.locName}`, signEmailHtml(member.name, ctx.locName, signUrl), ctx.locationId);
      await patchCase(c, { meta: { ...meta, contractSentAt: new Date().toISOString() } });
      showToast(`Contract emailed to ${member.email}`, 'success');
    } catch (e) { showToast('Email failed: ' + (e.message || 'error'), 'error'); }
    finally { setBusy(false); }
  };
  const copyLink = async () => { try { await navigator.clipboard.writeText(signUrl); showToast('Sign link copied', 'success'); } catch { showToast(signUrl || '', 'info'); } };

  return (<>
    <input ref={ref} type="file" accept=".pdf,.doc,.docx" style={{ display: 'none' }} onChange={uploadContract} />
    {hasContract && token ? (
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
        <button className="btn btn-acc btn-xs" onClick={() => signUrl && window.open(signUrl, '_blank', 'noopener')}>Sign now</button>
        <button className="btn btn-ghost btn-xs" disabled={busy} onClick={emailLink}>{meta.contractSentAt ? 'Re-email' : 'Email'}</button>
        <button className="btn btn-ghost btn-xs" onClick={copyLink}>Copy link</button>
      </div>
    ) : (
      <div style={{ display: 'flex', gap: 6 }}>
        <button className="btn btn-acc btn-xs" disabled={busy} onClick={() => setPick(true)}>Generate</button>
        <button className="btn btn-ghost btn-xs" disabled={busy} onClick={() => ref.current?.click()} title="Upload a PDF instead">{busy ? '…' : 'Upload'}</button>
      </div>
    )}
    {pick && <PickTemplateModal kind="contract" member={member} role={role} ctx={ctx} title="Generate contract" cta="Generate" onClose={() => setPick(false)}
      onConfirm={async (m) => { try { await generate(m); } catch (e) { showToast('Could not generate: ' + (e.message || 'error'), 'error'); } }} />}
  </>);
}

function BankAction({ c, member, ctx, showToast, markStep, done }) {
  const [open, setOpen] = useState(false);
  const [sort, setSort] = useState('');
  const [acct, setAcct] = useState('');
  const [acctName, setAcctName] = useState(member?.name || '');   // v5.5.973 holder name
  const [busy, setBusy] = useState(false);
  if (done) return <Badge tone="green">Captured</Badge>;
  const save = async () => {
    setBusy(true);
    try {
      const { masked } = await wf.saveStaffBank(member.id, sort, acct, acctName);
      await markStep(c, 'bank', 'complete', { bankMasked: masked, bankCapturedAt: new Date().toISOString() });
      setOpen(false); setSort(''); setAcct(''); setAcctName(member?.name || '');
      showToast('Bank details captured (stored masked)', 'success');
    } catch (e) { showToast(e.message || 'Could not save', 'error'); }
    finally { setBusy(false); }
  };
  return (<>
    <button className="btn btn-acc btn-xs" onClick={() => setOpen(true)}>Enter</button>
    {open && (
      <div className="modal-back" onClick={e => e.target === e.currentTarget && setOpen(false)}>
        <div className="modal-box" style={{ maxWidth: 400 }}>
          <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Bank details — {member.name}</div>
          <div style={{ fontSize:16, color: 'var(--t3)', marginBottom: 16 }}>For payroll. Stored on their staff profile (org-fenced) — you can view or change them there any time.</div>
          <div style={{ marginBottom: 12 }}><label style={labelStyle}>Account name</label><input style={inputStyle} value={acctName} onChange={e => setAcctName(e.target.value)} placeholder="Name on the bank account" /></div>
          <div style={{ marginBottom: 12 }}><label style={labelStyle}>{activeWord('Sort code')}</label><input style={inputStyle} value={sort} onChange={e => setSort(e.target.value)} placeholder="00-00-00" inputMode="numeric" /></div>
          <div style={{ marginBottom: 18 }}><label style={labelStyle}>Account number</label><input style={inputStyle} value={acct} onChange={e => setAcct(e.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="12345678" inputMode="numeric" /></div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
            <button className="btn btn-ghost" onClick={() => setOpen(false)}>Cancel</button>
            <button className="btn btn-acc" disabled={busy || acct.replace(/\D/g, '').length < 4} onClick={save}>{busy ? 'Saving…' : 'Save (masked)'}</button>
          </div>
        </div>
      </div>
    )}
  </>);
}

// The first-shift onboarding step was removed. Both the placeholder and the
// original implementation are gone; nothing referenced either.

function PickStaffModal({ candidates, rolesMap, onClose, onPick }) {
  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 440 }}>
        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Start onboarding</div>
        <div style={{ fontSize:16, color: 'var(--t3)', marginBottom: 16 }}>Pick the {activeWord('new starter')} to begin their onboarding checklist.</div>
        <div style={{ display: 'grid', gap: 6, maxHeight: 320, overflowY: 'auto' }}>
          {candidates.map(s => (
            <button key={s.id} onClick={() => onPick(s)} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 10, background: 'var(--inset)', border: '1px solid var(--inset-border)', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}>
              <span style={{ minWidth:38, minHeight:38, borderRadius: '50%', background: 'var(--bg3)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize:15, fontWeight: 700, color: 'var(--t2)' }}>{initials(s.name)}</span>
              <span style={{ flex: 1, fontSize:17, fontWeight: 600 }}>{s.name}</span>
              <RoleChip role={s.role} roles={rolesMap} />
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}><button className="btn btn-ghost" onClick={onClose}>Cancel</button></div>
      </div>
    </div>
  );
}

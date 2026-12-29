// src/backoffice/sections/workforce/WfCompliance.jsx
//
// Workforce › Compliance — the document vault. One row per required/held
// document per staff member. Uploads (e.g. RTW from Onboarding) arrive as
// 'pending' and must be reviewed — a manager opens the file, keys the
// issued/expiry dates off it and approves (or rejects) it; only then does the
// expiry traffic-light apply. Flags staff missing legally-required docs
// (Right to Work always; SIA licence when their role requires it).

import { useState, useEffect, useMemo, useRef, Fragment } from 'react';
import { Icon } from '../../../components/ServOSIcons';
import { Card, EmptyState, Badge, RoleChip, th, td, inputStyle, labelStyle, initials, LoadingCard } from '../../../staff/wfUi';
import * as wf from '../../../staff/wfData';
import { activeRegionPack, DOC_INFO } from '../../../lib/regionPack';
import { localeDateString } from '../../../lib/venueDates';
import { HIDDEN_WORDS } from '../../../staff/privateDetails';
import { searchAndSort, noMatchWords } from '../../../staff/staffSearch';
// 5.12.89 (HR feedback, 23 Nov 2026): a rejection carries its reason, and any document can be asked for again.
import { rejectNoteProblem, askedWords } from '../../../../supabase/functions/_shared/docRequests.js';
import { activeText, activeWord } from '../../../lib/venueWords.js';   // 5.12.311: UK and US words

/** Open a stored document via a short-lived signed URL (private bucket). */
function ViewDocLink({ path }) {
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState(false);
  const open = async () => {
    setBusy(true);
    // 5.12.59 (Peter's decision 2.4): identity files (right to work: passports, visas, I-9 papers; and W-4s from 5.12.349) open
    // only for owners, admins and logins with Can see payroll details (20261121a). The row stays, the
    // file says Hidden.
    try { const url = await wf.signedDocUrl(path, 120); if (url) window.open(url, '_blank', 'noopener'); else setRefused(true); }
    finally { setBusy(false); }
  };
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
      <button className="btn btn-ghost btn-xs" disabled={busy} onClick={open}><Icon name="tag" size={13} /> {busy ? '…' : 'View'}</button>
      {refused && <span style={{ fontSize:15, color: 'var(--t3)' }}>{HIDDEN_WORDS}</span>}
    </span>
  );
}

export const DOC_TYPES = ['RTW', 'foodHygieneL2', 'allergenTraining', 'SIA', 'firstAid', 'other'];
// v5.11.101: every type any region uses (the region pack's DOC_INFO): a US venue adds Form I-9,
// Form W-4 and the food handler permit. The UK labels are unchanged.
export const DOC_LABEL = Object.fromEntries(Object.entries(DOC_INFO).map(([k, v]) => [k, v.label]));
// v5.5.994 — the vault was one flat alphabetical list per person, so legal
// documents (RTW, SIA) sat interleaved with training certificates. Grouped by
// what the document IS: legal-to-employ vs evidence-of-training. 'other' gets
// its own tail group rather than polluting either.
export const DOC_GROUP = Object.fromEntries(Object.entries(DOC_INFO).map(([k, v]) => [k, v.group]));
export const GROUP_ORDER = ['compliance', 'signed', 'training', 'other'];
export const GROUP_LABEL = { compliance: 'Compliance', signed: 'Signed documents', training: 'Training', other: 'Other' };
const EXPIRING_DAYS = 30;

const todayIso = () => new Date().toISOString().slice(0, 10);
const fmtDate = iso => iso ? localeDateString(new Date(iso + 'T00:00:00'), { day: '2-digit', month: 'short', year: 'numeric' }) : '—';   // 5.12.57: the venue's way
const daysBetween = (a, b) => Math.round((new Date(a + 'T00:00:00') - new Date(b + 'T00:00:00')) / 86400000);

/** Status: review state first (an upload is only an upload — a manager must
 *  approve it before it counts), then the expiry traffic-light. */
function docStatus(doc) {
  if (!doc) return 'missing';
  if (doc.status === 'pending') return 'pending';
  if (doc.status === 'rejected') return 'rejected';
  // Approved (or manually keyed by a manager): traffic-light from expiry. A doc
  // with no expiry — e.g. a British passport RTW check — stays valid once approved.
  if (!doc.expiry) return doc.fileUrl ? 'valid' : 'missing';
  const d = daysBetween(doc.expiry, todayIso());
  if (d < 0) return 'expired';
  if (d <= EXPIRING_DAYS) return 'expiring';
  return 'valid';
}
const STATUS_TONE = { valid: 'green', expiring: 'amber', expired: 'red', missing: 'grey', pending: 'amber', rejected: 'red' };
const STATUS_LBL = { valid: 'Valid', expiring: 'Expiring', expired: 'Expired', missing: 'Missing', pending: 'Pending review', rejected: 'Rejected' };
const NEEDS_ATTENTION = new Set(['expiring', 'expired', 'missing', 'pending', 'rejected']);
// 5.12.89: what a staff-portal from before 5.12.89 answers to the new request_document action.
const OLD_SERVER = /not signed in|unknown action/i;
// 5.12.89: the states a document can be asked for again in (Resend / Request on the row).
const CAN_ASK_AGAIN = new Set(['expiring', 'expired', 'missing', 'rejected']);

/** Required docs for a staff member: the region's work documents (UK: Right to Work; US: Form I-9
 *  and Form W-4), plus the SIA licence when the role requires it at a venue that uses it. */
function requiredTypes(member, rolesMap) {
  const pack = activeRegionPack();
  const req = [...pack.requiredDocs];
  const role = rolesMap && rolesMap[member.role];
  if (role && role.requiresSIA && pack.documentTypes.includes('SIA')) req.push('SIA');
  return req;
}

export default function WfCompliance({ ctx, staff, leavers = [], roles, sections, settings, week, showToast, staffQuery = '', aToZ = false }) {
  const [docs, setDocs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [reviewing, setReviewing] = useState(null); // { doc, member }
  const [asking, setAsking] = useState('');         // the row id a Resend is in flight for
  // 5.12.91 (HR feedback batch 2, 24 Nov 2026): filters. The page was one long list of everyone; a
  // manager can now see only what needs attention, what is waiting for review, what was rejected,
  // or the documents kept for people who have left (read only, for an audit).
  const [view, setView] = useState('all');          // all | attention | pending | rejected | leavers
  const rolesMap = (roles && roles.map) || {};

  useEffect(() => {
    let live = true;
    setLoading(true);
    wf.loadDocuments(ctx.locationId)
      .then(rows => { if (live) setDocs(rows || []); })
      .catch(() => { if (live) setDocs([]); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [ctx.locationId]);

  // Group held docs by staff, fold in the required-but-missing placeholders.
  const byStaff = useMemo(() => {
    const map = new Map();
    (docs || []).forEach(d => {
      if (!map.has(d.staffId)) map.set(d.staffId, []);
      map.get(d.staffId).push(d);
    });
    return map;
  }, [docs]);

  const rowsFor = member => {
    const held = byStaff.get(member.id) || [];
    const req = requiredTypes(member, rolesMap);
    const missing = req
      .filter(t => !held.some(d => d.type === t))
      .map(t => ({ id: `req-${member.id}-${t}`, staffId: member.id, type: t, expiry: null, issuedOn: null, fileUrl: null, _placeholder: true }));
    // Grouped (Compliance → Training → Other), alphabetical within each group.
    const gIdx = d => GROUP_ORDER.indexOf(DOC_GROUP[d.type] || 'other');
    return [...held, ...missing].sort((a, b) => gIdx(a) - gIdx(b) || String(a.type).localeCompare(String(b.type)));
  };

  const attentionCount = useMemo(() => {
    let n = 0;
    (staff || []).forEach(m => rowsFor(m).forEach(d => { if (NEEDS_ATTENTION.has(docStatus(d))) n++; }));
    return n;
  }, [staff, byStaff, rolesMap]);

  const inView = (st) => view === 'all' || (view === 'attention' && NEEDS_ATTENTION.has(st)) || (view === 'pending' && st === 'pending') || (view === 'rejected' && st === 'rejected');
  const viewCounts = useMemo(() => {
    const c = { all: 0, attention: 0, pending: 0, rejected: 0 };
    (staff || []).forEach(m => rowsFor(m).forEach(d => {
      const st = docStatus(d);
      c.all++; if (NEEDS_ATTENTION.has(st)) c.attention++; if (st === 'pending') c.pending++; if (st === 'rejected') c.rejected++;
    }));
    return c;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [staff, byStaff, rolesMap]);
  // People who have left and still have documents on file, newest leaver first (the list arrives that way).
  const leaversWithDocs = useMemo(() => (leavers || []).filter(m => (byStaff.get(m.id) || []).length > 0), [leavers, byStaff]);
  // 5.12.219: the search box narrows the people shown; staff come in A to Z already when it is on.
  const shownStaff = useMemo(() => searchAndSort(staff, { query: staffQuery }), [staff, staffQuery]);
  const shownLeavers = useMemo(() => searchAndSort(leaversWithDocs, { query: staffQuery, aToZ }), [leaversWithDocs, staffQuery, aToZ]);
  const searching = !!String(staffQuery).trim();

  async function handleSave(form) {
    // Keyed in by a manager → they've seen the document, so it's reviewed
    // (status from the expiry traffic-light). Candidate uploads via Onboarding
    // arrive as 'pending' instead. Upsert: one current doc per person per type.
    const doc = { staffId: form.staffId, type: form.type, issuedOn: form.issuedOn || null, expiry: form.expiry || null, fileUrl: form.fileUrl || null };
    doc.status = !doc.expiry ? (doc.fileUrl ? 'valid' : 'missing')
      : daysBetween(doc.expiry, todayIso()) < 0 ? 'expired' : 'valid';
    setAdding(false);
    try {
      const saved = await wf.upsertStaffDocument(doc, ctx.locationId, ctx.orgId);
      setDocs(prev => { const rest = prev.filter(d => d.id !== saved.id); return [...rest, saved]; });
      showToast('Document saved', 'success');
    } catch (err) {
      showToast((err && err.message) || 'Could not save document', 'error');
      const fresh = await wf.loadDocuments(ctx.locationId).catch(() => []);
      setDocs(fresh || []);
    }
  }

  async function handleReview({ issuedOn, expiry, verdict, note }) {
    const { doc, member } = reviewing;
    setReviewing(null);
    try {
      // 5.12.89 (HR feedback, 23 Nov 2026): a rejection goes through the server with its reason. The
      // person is emailed why, their staff app asks for a new upload, and the toast says what they
      // were actually told. Before this a rejection told nobody and could not be asked for again.
      if (verdict === 'reject') {
        let r;
        try { r = await wf.requestDocument({ docId: doc.id, verdict: 'reject', note }); }
        catch (e) {
          // The server half of 5.12.89 is not live yet (it answers "not signed in" or "unknown action"
          // to an action it does not know): reject the old way, and say plainly nobody was told.
          if (!OLD_SERVER.test(String(e?.message || ''))) throw e;
          const saved = await wf.reviewDocument(doc.id, { issuedOn, expiry, verdict: 'reject' });
          setDocs(prev => prev.map(d => (d.id === doc.id ? saved : d)));
          showToast(`Rejected. ${member?.name ? member.name.split(' ')[0] : 'They'} has NOT been told: the 5.12.89 server update is not live yet, so tell them yourself.`, 'info');
          return;
        }
        if (r?.doc) setDocs(prev => prev.map(d => (d.id === doc.id ? r.doc : d)));
        showToast(askedWords({ name: member?.name, rejected: true, answer: r, hasEmail: !!member?.email }), r?.emailed ? 'success' : 'info');
        return;
      }
      const saved = await wf.reviewDocument(doc.id, { issuedOn, expiry, verdict });
      setDocs(prev => prev.map(d => (d.id === doc.id ? saved : d)));
      showToast(verdict === 'approve' ? 'Document approved' : 'Sent back for review', verdict === 'approve' ? 'success' : 'info');
    } catch (err) { showToast((err && err.message) || 'Could not save review', 'error'); }
  }

  // 5.12.89: Resend. Ask for a document again (rejected, expired, expiring, or required and never
  // sent). The person is emailed and their staff app asks for it until a new file arrives.
  async function handleAskAgain(doc, member) {
    setAsking(doc.id);
    try {
      const r = await wf.requestDocument(doc._placeholder ? { staffId: member.id, type: doc.type } : { docId: doc.id });
      if (r?.doc) setDocs(prev => (prev.some(d => d.id === r.doc.id) ? prev.map(d => (d.id === r.doc.id ? r.doc : d)) : [...prev, r.doc]));
      showToast(askedWords({ name: member?.name, answer: r, hasEmail: !!member?.email }), r?.emailed ? 'success' : 'info');
    } catch (err) { showToast(OLD_SERVER.test(String(err?.message || '')) ? 'Asking again needs the 5.12.89 server update, which is not live yet.' : ((err && err.message) || 'Could not ask for the document'), 'error'); }
    finally { setAsking(''); }
  }

  async function handleDelete(doc) {
    if (!window.confirm(`Remove this ${DOC_LABEL[doc.type] || doc.type} record? The stored file stays in the vault until replaced.`)) return;
    setDocs(prev => prev.filter(d => d.id !== doc.id));
    try { await wf.deleteDocument(doc.id); showToast('Document removed', 'success'); }
    catch (err) {
      showToast((err && err.message) || 'Could not remove document', 'error');
      const fresh = await wf.loadDocuments(ctx.locationId).catch(() => []);
      setDocs(fresh || []);
    }
  }

  if (loading) return <LoadingCard label="Loading documents…" />;

  // 5.12.91: a site with no current team but documents kept for leavers still gets the page (for the Leavers view).
  if ((!staff || staff.length === 0) && leaversWithDocs.length === 0) {
    return (
      <EmptyState
        icon="team"
        title="No staff to track yet"
        body={activeRegionPack().country === 'US' ? 'Add team members in the Staff section first. Compliance documents (Form I-9, Form W-4, food handler permits) appear here per person once you have a team.' : 'Add team members in the Staff section first. Compliance documents — Right to Work, SIA, food hygiene — appear here per person once you have a team.'}
      />
    );
  }

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 17, fontWeight: 700 }}>Compliance vault</div>
          {/* 5.12.57: the work document follows the venue (Right to Work in the UK, Form I-9 in the US). */}
          <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 2 }}>{activeRegionPack().country === 'US' ? `${activeRegionPack().workDocLabel}, W-4, permits and training records: one row per document.` : 'Right to Work, licences and training records — one row per document.'}</div>
        </div>
        <button className="btn btn-acc" onClick={() => setAdding(true)}>
          <Icon name="plus" size={14} /> Add document
        </button>
      </div>

      <AttentionBanner count={attentionCount} />

      <div style={{ display: 'flex', gap: 6, marginBottom: 14, flexWrap: 'wrap' }}>
        {[['all', `All documents (${viewCounts.all})`], ['attention', `Needs attention (${viewCounts.attention})`], ['pending', `Pending review (${viewCounts.pending})`], ['rejected', `Rejected (${viewCounts.rejected})`], ['leavers', `${activeWord('Leavers')} (${leaversWithDocs.length})`]].map(([k, lbl]) => (
          <button key={k} onClick={() => setView(k)} className={view === k ? 'btn btn-acc btn-sm' : 'btn btn-ghost btn-sm'}>{lbl}</button>
        ))}
      </div>

      {view === 'leavers' ? (
        leaversWithDocs.length === 0
          ? <EmptyState icon="team" title={activeText('No documents kept for [[leavers]]')} body="When someone who has documents on file is archived, their documents are kept and listed here, read only." />
          : (searching && !shownLeavers.length ? <EmptyState icon="team" title="No match" body={noMatchWords(staffQuery)} /> : <LeaverDocs leavers={shownLeavers} byStaff={byStaff} rolesMap={rolesMap} />)
      ) : view !== 'all' && viewCounts[view] === 0 ? (
        <EmptyState icon="check" title="Nothing here" body={view === 'pending' ? 'No uploads are waiting for review.' : view === 'rejected' ? 'No documents are rejected.' : 'No documents need attention.'} />
      ) : (
      <div style={{ display: 'grid', gap: 14 }}>
        {searching && !shownStaff.length && <EmptyState icon="team" title="No match" body={noMatchWords(staffQuery)} />}
        {shownStaff.map(member => {
          const everyRow = rowsFor(member);
          const rows = view === 'all' ? everyRow : everyRow.filter(d => inView(docStatus(d)));
          if (!rows.length) return null;
          const role = rolesMap[member.role];
          // 5.12.89: a required document that has been Requested is a real row now, and still missing:
          // it keeps the red flag until a file arrives (the flag used to count placeholders only).
          const flagged = everyRow.some(d => requiredTypes(member, rolesMap).includes(d.type) && docStatus(d) === 'missing');
          return (
            <Card key={member.id} style={flagged ? { borderColor: 'var(--red-b)' } : undefined}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <span style={{ width: 32, height: 32, borderRadius: 9, background: 'var(--inset)', border: '1px solid var(--inset-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize:15, fontWeight: 700, color: 'var(--t2)' }}>{initials(member.name)}</span>
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontSize:17, fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{member.name}</div>
                  <RoleChip role={member.role} roles={rolesMap} />
                </div>
                {flagged && (
                  <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 6, fontSize:15, fontWeight: 700, color: 'var(--red)' }}>
                    <Icon name="warn" size={14} /> Missing required docs
                  </span>
                )}
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={th}>Document</th>
                    <th style={th}>Status</th>
                    <th style={th}>Issued</th>
                    <th style={th}>Expiry</th>
                    <th style={th}>File</th>
                    <th style={{ ...th, textAlign: 'right' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((d, i) => {
                    const st = docStatus(d);
                    const req = requiredTypes(member, rolesMap).includes(d.type);
                    // A thin heading row whenever the group changes (v5.5.994) —
                    // legal documents first, then training certificates.
                    const grp = DOC_GROUP[d.type] || 'other';
                    const prevGrp = i > 0 ? (DOC_GROUP[rows[i - 1].type] || 'other') : null;
                    const heading = grp !== prevGrp ? (
                      <tr key={`${d.id}-hdr`}>
                        <td colSpan={6} style={{ padding: '8px 8px 3px', fontSize:15, fontWeight: 700, color: 'var(--t4)', borderBottom: '1px solid var(--inset-border)' }}>
                          {GROUP_LABEL[grp]}
                        </td>
                      </tr>
                    ) : null;
                    return (
                      <Fragment key={d.id}>
                      {heading}
                      <tr>
                        <td style={td}>
                          <span style={{ fontWeight: 600 }}>{DOC_LABEL[d.type] || d.type}</span>
                          {req && <span style={{ marginLeft: 6, fontSize:15, fontWeight: 700, color: 'var(--t4)', fontFamily: 'var(--font-mono)' }}>REQ</span>}
                        </td>
                        <td style={td}>
                          <Badge tone={STATUS_TONE[st]}>{STATUS_LBL[st]}</Badge>
                          {/* 5.12.89: why it was rejected, and when it was last asked for again. */}
                          {st === 'rejected' && d.reviewNote && <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 4, maxWidth: 260, lineHeight: 1.4 }}>Reason: {d.reviewNote}</div>}
                          {d.requestedAt && st !== 'pending' && <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 3 }}>Asked again {fmtDate(String(d.requestedAt).slice(0, 10))}</div>}
                        </td>
                        <td style={td} className="mono" >{fmtDate(d.issuedOn)}</td>
                        <td style={td} className="mono">{fmtDate(d.expiry)}</td>
                        <td style={td}>
                          {d.fileUrl ? <ViewDocLink path={d.fileUrl} /> : <span style={{ color: 'var(--t4)' }}>—</span>}
                        </td>
                        <td style={{ ...td, textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {/* 5.12.350: a signed copy is the record of what they signed: open it, nothing else. */}
                          {DOC_GROUP[d.type] === 'signed' ? <span style={{ fontSize: 15, color: 'var(--t4)' }}>Kept by ServOS</span> : <>
                          {/* 5.12.89: ask for it again. Not while an upload is waiting for review. */}
                          {CAN_ASK_AGAIN.has(st) && (
                            <button className="btn btn-ghost btn-xs" style={{ marginRight: 6 }} disabled={asking === d.id}
                              title={member.email ? `Email ${member.name} and ask for it in their staff app` : `Ask for it in ${member.name}'s staff app (no email on file)`}
                              onClick={() => handleAskAgain(d, member)}>
                              <Icon name="status" size={12} /> {asking === d.id ? 'Asking…' : d._placeholder ? 'Request' : 'Resend'}
                            </button>
                          )}
                          {!d._placeholder && (<>
                            {st === 'pending'
                              ? <button className="btn btn-acc btn-xs" onClick={() => setReviewing({ doc: d, member })}>Review</button>
                              : <button className="btn btn-ghost btn-xs" onClick={() => setReviewing({ doc: d, member })}>Edit dates</button>}
                            <button className="btn btn-ghost btn-xs" style={{ marginLeft: 6, color: 'var(--t4)' }} title="Remove this document record" onClick={() => handleDelete(d)}><Icon name="close" size={12} /></button>
                          </>)}
                          </>}
                        </td>
                      </tr>
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </Card>
          );
        })}
      </div>
      )}

      {adding && (
        <AddDocModal
          staff={staff}
          ctx={ctx}
          onClose={() => setAdding(false)}
          onSave={handleSave}
        />
      )}
      {reviewing && (
        <ReviewDocModal
          doc={reviewing.doc}
          member={reviewing.member}
          onClose={() => setReviewing(null)}
          onSave={handleReview}
        />
      )}
    </>
  );
}

// 5.12.91: documents kept for people who have left. Read only: who, when they left, what is held and
// until when. Nothing can be asked for, reviewed or removed here (they are no longer on the team).
function LeaverDocs({ leavers, byStaff, rolesMap }) {
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <div style={{ fontSize:16, color: 'var(--t3)', lineHeight: 1.5 }}>These people have left. Their documents are kept for your records and cannot be changed here. Their full record is under Workforce, Staff, {activeWord('Leavers')}.</div>
      {leavers.map(member => {
        const rows = [...(byStaff.get(member.id) || [])].sort((a, b) => GROUP_ORDER.indexOf(DOC_GROUP[a.type] || 'other') - GROUP_ORDER.indexOf(DOC_GROUP[b.type] || 'other') || String(a.type).localeCompare(String(b.type)));
        return (
          <Card key={member.id}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <span style={{ width: 32, height: 32, borderRadius: 9, background: 'var(--inset)', border: '1px solid var(--inset-border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize:15, fontWeight: 700, color: 'var(--t3)' }}>{initials(member.name)}</span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize:17, fontWeight: 700, color: 'var(--t2)' }}>{member.name}</div>
                <RoleChip role={member.role} roles={rolesMap} />
              </div>
              <span style={{ marginLeft: 'auto' }}><Badge tone="grey">{member.leaverDate ? `Left ${fmtDate(String(member.leaverDate).slice(0, 10))}` : 'Left'}</Badge></span>
            </div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr><th style={th}>Document</th><th style={th}>Status</th><th style={th}>Issued</th><th style={th}>Expiry</th><th style={th}>File</th></tr></thead>
              <tbody>
                {rows.map(d => { const st = docStatus(d); return (
                  <tr key={d.id}>
                    <td style={td}><span style={{ fontWeight: 600 }}>{DOC_LABEL[d.type] || d.type}</span></td>
                    <td style={td}><Badge tone={STATUS_TONE[st]}>{STATUS_LBL[st]}</Badge></td>
                    <td style={td} className="mono">{fmtDate(d.issuedOn)}</td>
                    <td style={td} className="mono">{fmtDate(d.expiry)}</td>
                    <td style={td}>{d.fileUrl ? <ViewDocLink path={d.fileUrl} /> : <span style={{ color: 'var(--t4)' }}>None</span>}</td>
                  </tr>
                ); })}
              </tbody>
            </table>
          </Card>
        );
      })}
    </div>
  );
}

// Review an uploaded document: view the file, key the issued/expiry dates off
// it, then approve (the RTW check) or reject. Also used to edit dates later.
function ReviewDocModal({ doc, member, onClose, onSave }) {
  const [issuedOn, setIssuedOn] = useState(doc.issuedOn || '');
  const [expiry, setExpiry] = useState(doc.expiry || '');
  const [busy, setBusy] = useState(false);
  // 5.12.89 (HR feedback, 23 Nov 2026): Reject opens a reason box. The reason is required: it is
  // what the person reads in the email and in their staff app, so they know what to send instead.
  const [rejecting, setRejecting] = useState(false);
  const [note, setNote] = useState('');
  const [noteErr, setNoteErr] = useState('');
  const pending = doc.status === 'pending';
  const act = async (verdict) => { setBusy(true); try { await onSave({ issuedOn, expiry, verdict, note }); } finally { setBusy(false); } };
  const reject = () => { const bad = rejectNoteProblem(note); if (bad) { setNoteErr(bad); return; } act('reject'); };
  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 440 }}>
        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>{pending ? 'Review' : 'Edit'} — {DOC_LABEL[doc.type] || doc.type}</div>
        <div style={{ fontSize:16, color: 'var(--t3)', marginBottom: 14 }}>
          {member?.name}. {pending ? 'Open the file, check it’s genuine and belongs to them, key the dates off the document, then approve.' : 'Update the dates from the document; saving re-approves it.'}
        </div>
        {doc.fileUrl && <div style={{ marginBottom: 14 }}><ViewDocLink path={doc.fileUrl} /></div>}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 18 }}>
          <div>
            <label style={labelStyle}>Issued</label>
            <input type="date" style={inputStyle} value={issuedOn} onChange={e => setIssuedOn(e.target.value)} />
          </div>
          <div>
            <label style={labelStyle}>Expiry <span style={{ color: 'var(--t4)', textTransform: 'none', letterSpacing: 0 }}>(blank = no expiry)</span></label>
            <input type="date" style={inputStyle} value={expiry} onChange={e => setExpiry(e.target.value)} />
          </div>
        </div>
        {rejecting && (
          <div style={{ marginBottom: 16 }}>
            <label style={labelStyle}>Why is it rejected?</label>
            <textarea autoFocus style={{ ...inputStyle, height: 84, padding: '10px 12px', resize: 'vertical', lineHeight: 1.45 }} maxLength={500}
              value={note} onChange={e => { setNote(e.target.value); setNoteErr(''); }}
              placeholder="e.g. The photo is blurred. Please send a clear photo of the photo page of your passport." />
            <div style={{ fontSize:15, color: noteErr ? 'var(--red)' : 'var(--t4)', marginTop: 5, lineHeight: 1.45 }}>
              {noteErr || `${member?.name ? member.name.split(' ')[0] : 'They'} will read this in an email and in their staff app, with a button to upload it again.`}
            </div>
          </div>
        )}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          <button className="btn btn-ghost" onClick={rejecting ? () => { setRejecting(false); setNoteErr(''); } : onClose}>{rejecting ? 'Back' : 'Cancel'}</button>
          {rejecting ? (
            <button className="btn btn-acc" disabled={busy} style={{ background: 'var(--red)', borderColor: 'var(--red)' }} onClick={reject}>{busy ? 'Rejecting…' : 'Reject and ask again'}</button>
          ) : (<>
            {/* 5.12.89: any document that is not already rejected can be rejected with a reason (it was pending only). */}
            {doc.status !== 'rejected' && <button className="btn btn-ghost" disabled={busy} style={{ color: 'var(--red)' }} onClick={() => setRejecting(true)}>Reject</button>}
            {!pending && <button className="btn btn-ghost" disabled={busy} onClick={() => act('pending')} title="Clear the approval so it goes through review again">Send back to review</button>}
            <button className="btn btn-acc" disabled={busy} onClick={() => act('approve')}><Icon name="check" size={14} /> {busy ? 'Saving…' : pending ? 'Approve' : 'Save'}</button>
          </>)}
        </div>
      </div>
    </div>
  );
}

function AttentionBanner({ count }) {
  const ok = count === 0;
  return (
    <Card style={{ marginBottom: 14, display: 'flex', alignItems: 'center', gap: 12, borderColor: ok ? 'var(--grn-b)' : 'var(--amber)', background: ok ? 'var(--grn-d)' : 'rgba(245,166,35,.10)' }}>
      <span style={{ width: 34, height: 34, borderRadius: 10, display: 'flex', alignItems: 'center', justifyContent: 'center', background: ok ? 'var(--grn-d)' : 'rgba(245,166,35,.18)', color: ok ? 'var(--grn)' : 'var(--amber)' }}>
        <Icon name={ok ? 'check' : 'warn'} size={18} />
      </span>
      <div>
        <div style={{ fontSize:17, fontWeight: 700, color: ok ? 'var(--grn)' : 'var(--amber)' }}>
          {ok ? 'All documents in order' : `${count} document${count === 1 ? ' needs' : 's need'} attention`}
        </div>
        <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 2 }}>
          {ok ? 'No missing, expired or expiring documents across the team.' : `Expiring within ${EXPIRING_DAYS} days, already expired, or required but not yet held.`}
        </div>
      </div>
    </Card>
  );
}

function AddDocModal({ staff, ctx, onClose, onSave }) {
  const [form, setForm] = useState({ staffId: (staff[0] && staff[0].id) || '', type: activeRegionPack().requiredDocs[0], issuedOn: '', expiry: '', fileUrl: '', fileName: '' });
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const valid = form.staffId && form.type;
  const [uploading, setUploading] = useState(false);
  const [upErr, setUpErr] = useState('');
  const fileRef = useRef(null);
  // 5.12.349: the file is named for the person and type chosen when it was picked (a W-4 is stored as
  // W4-..., which keeps it private). Changing either afterwards clears the file, so it is picked again.
  // The picked file is also removed from storage (best effort), so no misnamed copy is left behind.
  const [mustRepick, setMustRepick] = useState(false);
  const pickBefore = (k, v) => {
    if (uploading) return;   // the selects are disabled while a file uploads
    if (form.fileUrl && v !== form[k]) {
      wf.removeWfDocument(form.fileUrl);
      setForm(f => ({ ...f, [k]: v, fileUrl: null, fileName: null }));
      setUpErr('Pick the file again, so it is saved for this person and document type.');
      setMustRepick(true);
    } else set(k, v);
  };
  const onPickFile = async (e) => {
    const file = e.target.files?.[0]; e.target.value = '';
    if (!file) return;
    setUpErr('');
    if (file.size > 10 * 1024 * 1024) { setUpErr('File must be under 10MB'); return; }
    setUploading(true);
    try {
      const { path, name } = await wf.uploadWfDocument(file, ctx.locationId, form.staffId, form.type);
      setForm(f => ({ ...f, fileUrl: path, fileName: name }));
      setMustRepick(false);
    } catch (err) { setUpErr((err && err.message) || 'Upload failed'); }
    finally { setUploading(false); }
  };

  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 480 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <div style={{ fontSize: 16, fontWeight: 700 }}>Add document</div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><Icon name="close" size={14} /></button>
        </div>

        <div style={{ marginBottom: 12 }}>
          <label style={labelStyle}>Staff member</label>
          <select style={inputStyle} value={form.staffId} disabled={uploading} onChange={e => pickBefore('staffId', e.target.value)}>
            {staff.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}
          </select>
        </div>

        <div style={{ marginBottom: 12 }}>
          <label style={labelStyle}>Document type</label>
          <select style={inputStyle} value={form.type} disabled={uploading} onChange={e => pickBefore('type', e.target.value)}>
            {/* 5.12.350: a group with nothing to pick (Signed documents are made by ServOS) shows no heading. */}
            {GROUP_ORDER.filter(g => activeRegionPack().documentTypes.some(t => (DOC_GROUP[t] || 'other') === g)).map(g => (
              <optgroup key={g} label={GROUP_LABEL[g]}>
                {activeRegionPack().documentTypes.filter(t => (DOC_GROUP[t] || 'other') === g).map(t => <option key={t} value={t}>{DOC_LABEL[t]}</option>)}
              </optgroup>
            ))}
          </select>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginBottom: 12 }}>
          <div>
            <label style={labelStyle}>Issued</label>
            <input type="date" style={inputStyle} value={form.issuedOn} onChange={e => set('issuedOn', e.target.value)} />
          </div>
          <div>
            <label style={labelStyle}>Expiry</label>
            <input type="date" style={inputStyle} value={form.expiry} onChange={e => set('expiry', e.target.value)} />
          </div>
        </div>

        <div style={{ marginBottom: 18 }}>
          <label style={labelStyle}>Document file</label>
          <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic,.doc,.docx" style={{ display: 'none' }} onChange={onPickFile} />
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <button type="button" className="btn btn-ghost" disabled={uploading} onClick={() => fileRef.current?.click()}>
              <Icon name={uploading ? 'clock' : 'plus'} size={14} /> {uploading ? 'Uploading…' : (form.fileUrl ? 'Replace file' : 'Upload file')}
            </button>
            {form.fileName && <span style={{ fontSize:16, color: 'var(--grn)', display: 'inline-flex', alignItems: 'center', gap: 5 }}><Icon name="check" size={13} /> {form.fileName}</span>}
          </div>
          {upErr && <div style={{ fontSize:15, color: 'var(--red)', marginTop: 6 }}>{upErr}</div>}
          <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 6 }}>PDF or image, under 10MB. Stored privately — opened via a short-lived signed link.</div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-acc" disabled={!valid || uploading || mustRepick} onClick={() => onSave(form)}>
            <Icon name="check" size={14} /> Save document
          </button>
        </div>
      </div>
    </div>
  );
}

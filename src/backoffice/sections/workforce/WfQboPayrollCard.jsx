// src/backoffice/sections/workforce/WfQboPayrollCard.jsx (5.12.267)
//
// Workforce, Payroll, QuickBooks payroll (US). Peter, 9 Dec 2026: "we need this to work so when we
// on board a new member of staff it sends the record" and "no third parties". Straight to the
// employer's QuickBooks company, through the connection made in Settings, QuickBooks:
//   1. Staff: each person is made in QuickBooks (or matched to the employee already there) and
//      kept in step. With the switch on, a new starter, a change and a leaver go by themselves.
//   2. Hours, overtime and tips are NOT sent from here (5.12.269): they go in the payroll file
//      built when payroll is approved (WfPayroll.jsx), so nothing is counted twice.
// What Intuit gives no app a way to send (bank details, W-4, pay rate, tips, the pay run itself)
// is said on the card, never hidden. Server: supabase/functions/qbo-payroll.

import { useEffect, useMemo, useState } from 'react';
import { Card, inputStyle } from '../../../staff/wfUi';
import { payPeriod, payCfgFrom } from '../../../staff/wfWeek';
import {
  qboPayrollStatus, qboPayrollSaveSettings, qboPayrollPeople, qboPayrollLink, qboPayrollEmployees, qboPayrollPayDone,
} from '../../../lib/qbo';
import { payJobWords } from '../../../../supabase/functions/_shared/qboPayrollPlan.js';
import { activeText, activeUsWords, activeWord } from '../../../lib/venueWords.js';   // 5.12.311: UK and US words

const STAFF_RESULT = {
  made: 'Added to QuickBooks', updated: 'Details updated in QuickBooks', left: 'Marked as left in QuickBooks',
  in_step: 'Already up to date', needs: 'Not added yet', error: 'Failed',
  match_gone: 'Their QuickBooks employee is no longer there. Choose the match again',
  left_never_sent: 'Left before they were ever in QuickBooks: nothing sent',
  removed: 'NOT in QuickBooks',
  inactive_in_qbo: 'They are marked inactive in QuickBooks. Make them active there, or choose another match here',
};
const sub = { fontSize: 16, color: 'var(--t3)', lineHeight: 1.6 };

export default function WfQboPayrollCard({ ctx, settings, showToast }) {
  const cfg = useMemo(() => payCfgFrom(settings, 'US'), [settings]);
  const period = useMemo(() => payPeriod(cfg), [cfg]);
  const [st, setSt] = useState(undefined);
  const [data, setData] = useState(null);
  const [staffResults, setStaffResults] = useState(null);
  const [busy, setBusy] = useState('');
  const loc = ctx?.locationId;

  async function load() {
    try { setSt(await qboPayrollStatus(loc)); }
    catch (e) { setSt({ ok: false, error: e.message }); }
  }
  useEffect(() => { if (loc) load(); }, [loc]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function loadPeople() {
    setBusy('load');
    try {
      const r = await qboPayrollPeople(loc, period.startIso, period.endIso);
      if (r.gaps?.length) { showToast?.(r.gaps[0], 'error'); return null; }
      if (r.ok === false) { showToast?.(r.error || 'QuickBooks did not answer.', 'error'); return null; }
      setData(r);
      return r;
    } catch (e) { showToast?.(e.message, 'error'); return null; }
    finally { setBusy(''); }
  }
  async function setAuto(on) {
    setBusy('auto');
    try { await qboPayrollSaveSettings(loc, on); await load(); showToast?.(on ? activeText(`On: [[new starters]], changes and ${activeUsWords() ? 'departures' : 'leavers'} now go to QuickBooks by themselves.`) : 'Off: nothing is sent until you press a button here.', 'success'); }
    catch (e) { showToast?.('Could not save: ' + e.message, 'error'); }
    finally { setBusy(''); }
  }
  async function link(personKey, employeeId) {
    try {
      await qboPayrollLink(loc, personKey, employeeId || null);
      setData((d) => ({ ...d, people: d.people.map((p) => (p.key === personKey ? { ...p, employeeId: employeeId || null, suggested: null } : p)) }));
    } catch (e) { showToast?.('Could not save the match: ' + e.message, 'error'); }
  }
  async function sendStaff() {
    const people = data?.people || [];
    const fresh = people.filter((p) => !p.employeeId && !p.left && !p.suggested && !(p.needs || []).length).length;
    if (!window.confirm(`Send staff to QuickBooks${data?.companyName ? ` (${data.companyName})` : ''}?\n\n${fresh ? `${fresh} ${fresh === 1 ? 'person' : 'people'} will be ADDED as new employees.\n` : ''}People already matched are brought up to date (name, address, contact, start and leaving dates). Bank details, tax forms and pay rate are never touched.`)) return;
    setBusy('staff'); setStaffResults(null);
    try { const r = await qboPayrollEmployees(loc); if (r.ok === false) throw new Error(r.error || r.gaps?.[0] || 'QuickBooks did not answer.'); setStaffResults(r.results || []); await loadPeople(); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(''); }
  }
  async function payDone(p) {
    if (!window.confirm(`Have you set ${p.name}'s pay in QuickBooks exactly as shown here?\n\n${(p.payTask?.jobs || []).map(payJobWords).join('\n')}\n\nServOS will take them off this list until their pay changes again.`)) return;
    setBusy('pay');
    try { const r = await qboPayrollPayDone(loc, p.key); if (r.ok === false || r.error) throw new Error(r.error || 'Could not save.'); await loadPeople(); await load(); }
    catch (e) { showToast?.('Could not save: ' + e.message, 'error'); }
    finally { setBusy(''); }
  }
  const people = data?.people || [];
  const payTasks = people.filter((p) => p.payTask);
  const employees = data?.employees || [];
  const empName = (id) => employees.find((e) => e.id === id)?.name || 'QuickBooks employee';
  const notIn = people.filter((p) => !p.employeeId && !p.left).length;

  return (
    <Card>
      <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>QuickBooks payroll</div>
      <div style={{ ...sub, maxWidth: 760, marginBottom: 12 }}>
        Your staff go straight into QuickBooks from here. Their hours go when you approve payroll at the top of this page (Run payroll, check it, Approve and send to QuickBooks).
      </div>
      {st === undefined && <div style={sub}>Loading…</div>}
      {st && st.ok === false && <div style={{ fontSize: 16, color: 'var(--red)' }}>{st.error}</div>}
      {st?.ok && (
        <>
          {(st.gaps || []).map((g, i) => <div key={i} style={{ fontSize: 16, color: 'var(--amber)', marginBottom: 6 }}>{g}</div>)}
          {st.qboError && <div style={{ fontSize: 16, color: 'var(--red)', marginBottom: 8 }}>{st.qboError}</div>}
          {!(st.gaps || []).length && !st.qboError && (
            <>
              <div style={{ fontSize: 16, color: 'var(--t2)', marginBottom: 10 }}>
                Company: <b>{st.companyName || 'QuickBooks'}</b>. {st.payrollOn ? 'QuickBooks Payroll is on.' : 'QuickBooks Payroll is not switched on in this company yet: staff can still be sent, ready for when it is.'}
              </div>

              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, fontSize: 16, marginBottom: 14, cursor: 'pointer', maxWidth: 760 }}>
                <input type="checkbox" checked={!!st.settings?.auto} disabled={busy === 'auto'} onChange={(e) => setAuto(e.target.checked)} style={{ width: 20, height: 20, marginTop: 3, flexShrink: 0 }} />
                <span><b>Send {activeWord('new starters')}, changes and {activeUsWords() ? 'departures' : 'leavers'} to QuickBooks automatically.</b><br />
                  <span style={{ color: 'var(--t3)' }}>When you add or change a person in Workforce, Staff, their QuickBooks employee is made or updated straight away.</span></span>
              </label>

              <div style={{ marginBottom: 12 }}>
                <button className="btn btn-acc btn-sm" disabled={!!busy} onClick={loadPeople}>{busy === 'load' ? 'Reading QuickBooks…' : data ? 'Refresh' : 'Show staff'}</button>
              </div>

              {!data && st.payTasks > 0 && (
                <div style={{ fontSize: 16, color: 'var(--amber)', marginBottom: 12 }}>{st.payTasks} {st.payTasks === 1 ? 'person needs' : 'people need'} their pay set or updated in QuickBooks. Press Show staff to see them.</div>
              )}
              {data && payTasks.length > 0 && (
                <div style={{ border: '1.5px solid var(--amber)', borderRadius: 10, padding: 14, marginBottom: 14 }}>
                  <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>To do in QuickBooks ({payTasks.length})</div>
                  <div style={{ ...sub, marginBottom: 10 }}>QuickBooks gives no software a way to set pay, so it is copied in by hand. Open each person in QuickBooks (Payroll, Employees), set their pay to match, then press Done here.</div>
                  {payTasks.map((p) => (
                    <div key={p.key} style={{ borderTop: '1px solid var(--bdr)', padding: '10px 0', fontSize: 16, lineHeight: 1.6 }}>
                      <b>{p.name}</b>{p.payrollNumber ? <span style={{ color: 'var(--t3)' }}> (employee number {p.payrollNumber})</span> : null}
                      <div style={{ color: 'var(--amber)' }}>{p.payTask.kind === 'new' ? 'New in QuickBooks: set their pay' : 'Their pay has changed in ServOS: update QuickBooks'}{p.startDate && p.payTask.kind === 'new' ? `. Start date ${p.startDate}` : ''}</div>
                      {p.payTask.kind === 'changed' && (p.payTask.before || []).map((j, i) => <div key={'b' + i} style={{ color: 'var(--t3)', textDecoration: 'line-through' }}>{payJobWords(j)}</div>)}
                      {p.payTask.jobs.map((j, i) => <div key={'n' + i} style={{ color: j.kind === 'none' ? 'var(--red)' : 'var(--t1)' }}>{payJobWords(j)}</div>)}
                      <button className="btn btn-acc btn-sm" style={{ marginTop: 8 }} disabled={!!busy} onClick={() => payDone(p)}>Done in QuickBooks</button>
                    </div>
                  ))}
                </div>
              )}
              {data && (
                <>
                  <div style={{ overflowX: 'auto' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(170px,1fr) minmax(240px,1.4fr)', gap: '10px 14px', fontSize: 16, alignItems: 'center', minWidth: 460 }}>
                      <b>ServOS</b><b>QuickBooks employee</b>
                      {people.map((p) => <Row key={p.key} p={p} employees={employees} empName={empName} onLink={link} />)}
                    </div>
                  </div>
                  {!people.length && <div style={sub}>Nobody works for this employer yet.</div>}
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
                    <button className="btn btn-acc btn-sm" disabled={!!busy} onClick={sendStaff}>{busy === 'staff' ? 'Sending staff…' : notIn ? `Send staff to QuickBooks (${notIn} new)` : 'Update staff in QuickBooks'}</button>
                  </div>
                </>
              )}
              {staffResults && <Results title="Staff" list={staffResults} words={STAFF_RESULT} />}

              <div style={{ ...sub, fontSize: 15, marginTop: 14, maxWidth: 760 }}>
                QuickBooks takes from ServOS: the person, their address and contact details, date of birth, and start and leaving dates.
                QuickBooks gives no software a way to send bank details, the W-4, pay rate, tips or the pay run itself: those are entered in QuickBooks.
                Hours go to QuickBooks when you approve payroll. Tips are entered on the pay run in QuickBooks.
              </div>
            </>
          )}
        </>
      )}
    </Card>
  );
}

function Row({ p, employees, empName, onLink }) {
  return (
    <>
      <div>
        {p.name}{p.left ? <span style={{ color: 'var(--t3)' }}> (left)</span> : null}
      </div>
      <div>
        <select style={{ ...inputStyle, width: '100%' }} value={p.employeeId || ''} onChange={(e) => onLink(p.key, e.target.value)} aria-label={`QuickBooks employee for ${p.name}`}>
          <option value="">{p.suggested ? `Found in QuickBooks: ${empName(p.suggested.employeeId)} (matched when you send staff)` : 'Not in QuickBooks yet: added when you send staff'}</option>
          {employees.map((e) => <option key={e.id} value={e.id}>{e.name}{e.active ? '' : ' (inactive)'}</option>)}
        </select>
        {!p.employeeId && (p.needs || []).map((n, i) => <div key={i} style={{ fontSize: 15, color: 'var(--amber)', marginTop: 4 }}>{n}</div>)}
      </div>
    </>
  );
}

function Results({ title, list, words }) {
  return (
    <div style={{ marginTop: 12, fontSize: 16 }}>
      <b>{title}</b>
      {!list.length && <div style={{ color: 'var(--t3)' }}>Nothing needed sending.</div>}
      {list.map((r) => (
        <div key={r.key} style={{ color: ['error', 'needs', 'removed', 'inactive_in_qbo', 'match_gone'].includes(r.result) ? 'var(--red)' : 'var(--t2)' }}>
          {r.name}: {words[r.result] || r.result}{r.hours != null ? ` (${Number(r.hours).toFixed(2)} h)` : ''}{r.error ? `: ${r.error}` : ''}
        </div>
      ))}
    </div>
  );
}

// src/backoffice/sections/workforce/WfQboPayrollCard.jsx (5.12.267)
//
// Workforce, Payroll, QuickBooks payroll (US). Peter, 9 Dec 2026: "we need this to work so when we
// on board a new member of staff it sends the record" and "no third parties". Straight to the
// employer's QuickBooks company, through the connection made in Settings, QuickBooks:
//   1. Staff: each person is made in QuickBooks (or matched to the employee already there) and
//      kept in step. With the switch on, a new starter, a change and a leaver go by themselves.
//   2. Hours: each person's approved hours for a pay period, one entry per day.
// What Intuit gives no app a way to send (bank details, W-4, pay rate, tips, the pay run itself)
// is said on the card, never hidden. Server: supabase/functions/qbo-payroll.

import { useEffect, useMemo, useState } from 'react';
import { Card, inputStyle } from '../../../staff/wfUi';
import { payPeriod, payCfgFrom, shiftPayPeriod } from '../../../staff/wfWeek';
import {
  qboPayrollStatus, qboPayrollSaveSettings, qboPayrollPeople, qboPayrollLink, qboPayrollEmployees, qboPayrollSend,
} from '../../../lib/qbo';

const STAFF_RESULT = {
  made: 'Added to QuickBooks', updated: 'Details updated in QuickBooks', left: 'Marked as left in QuickBooks',
  in_step: 'Already up to date', needs: 'Not added yet', error: 'Failed',
  match_gone: 'Their QuickBooks employee is no longer there. Choose the match again',
  left_never_sent: 'Left before they were ever in QuickBooks: nothing sent',
};
const HOURS_RESULT = {
  sent: 'Sent', replaced: 'Sent again (changed days replaced)', in_step: 'Already up to date', removed: 'No approved hours now: taken out of QuickBooks',
  not_linked: 'Not sent: not in QuickBooks yet. Add them first', error: 'Failed',
  shared_employee: 'Not sent: matched to the same QuickBooks employee as someone else. Change the match',
};

const sub = { fontSize: 16, color: 'var(--t3)', lineHeight: 1.6 };

export default function WfQboPayrollCard({ ctx, settings, showToast }) {
  const cfg = useMemo(() => payCfgFrom(settings, 'US'), [settings]);
  const [period, setPeriod] = useState(() => shiftPayPeriod(cfg, payPeriod(cfg).startIso, -1));
  const [st, setSt] = useState(undefined);
  const [data, setData] = useState(null);
  const [staffResults, setStaffResults] = useState(null);
  const [hoursResults, setHoursResults] = useState(null);
  const [busy, setBusy] = useState('');
  const loc = ctx?.locationId;

  async function load() {
    try { setSt(await qboPayrollStatus(loc)); }
    catch (e) { setSt({ ok: false, error: e.message }); }
  }
  useEffect(() => { if (loc) load(); }, [loc]);   // eslint-disable-line react-hooks/exhaustive-deps

  function step(n) { setPeriod((p) => shiftPayPeriod(cfg, p.startIso, n)); setData(null); setStaffResults(null); setHoursResults(null); }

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
    try { await qboPayrollSaveSettings(loc, on); await load(); showToast?.(on ? 'On: new starters, changes and leavers now go to QuickBooks by themselves.' : 'Off: nothing is sent until you press a button here.', 'success'); }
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
  async function sendHours() {
    const people = data?.people || [];
    const ready = people.filter((p) => p.employeeId && (p.hours > 0 || p.sent?.status === 'ok'));
    if (!ready.length) { showToast?.('Nobody is ready: add people to QuickBooks first, and approve their timesheets.', 'error'); return; }
    const pending = people.reduce((s, p) => s + (p.pending || 0), 0);
    if (!window.confirm(`Send hours for ${period.startIso} to ${period.endIso} to QuickBooks for ${ready.length} ${ready.length === 1 ? 'person' : 'people'}?${pending ? `\n\n${pending} timesheet${pending === 1 ? ' is' : 's are'} still pending in ServOS and will NOT be sent. Approve them first if they should be paid.` : ''}`)) return;
    setBusy('hours'); setHoursResults(null);
    try { const r = await qboPayrollSend(loc, period.startIso, period.endIso); if (r.ok === false) throw new Error(r.error || r.gaps?.[0] || 'QuickBooks did not answer.'); setHoursResults(r.results || []); await loadPeople(); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(''); }
  }

  const people = data?.people || [];
  const employees = data?.employees || [];
  const empName = (id) => employees.find((e) => e.id === id)?.name || 'QuickBooks employee';
  const notIn = people.filter((p) => !p.employeeId && !p.left).length;

  return (
    <Card>
      <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>QuickBooks payroll</div>
      <div style={{ ...sub, maxWidth: 760, marginBottom: 12 }}>
        Sends your staff and their approved hours straight into QuickBooks. You then check and submit the pay run in QuickBooks.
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
                Company: <b>{st.companyName || 'QuickBooks'}</b>. {st.payrollOn ? 'QuickBooks Payroll is on.' : 'QuickBooks Payroll is not switched on in this company yet: staff and hours can still be sent, ready for when it is.'}
              </div>

              <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, fontSize: 16, marginBottom: 14, cursor: 'pointer', maxWidth: 760 }}>
                <input type="checkbox" checked={!!st.settings?.auto} disabled={busy === 'auto'} onChange={(e) => setAuto(e.target.checked)} style={{ width: 20, height: 20, marginTop: 3, flexShrink: 0 }} />
                <span><b>Send new starters, changes and leavers to QuickBooks automatically.</b><br />
                  <span style={{ color: 'var(--t3)' }}>When you add or change a person in Workforce, Staff, their QuickBooks employee is made or updated straight away.</span></span>
              </label>

              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginBottom: 12 }}>
                <button className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => step(-1)} aria-label="Earlier pay period">‹</button>
                <div style={{ fontSize: 16, fontWeight: 700 }}>Pay period {period.startIso} to {period.endIso}</div>
                <button className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => step(1)} aria-label="Later pay period">›</button>
                <button className="btn btn-acc btn-sm" disabled={!!busy} onClick={loadPeople}>{busy === 'load' ? 'Reading QuickBooks…' : data ? 'Refresh' : 'Show staff and hours'}</button>
              </div>

              {data && (
                <>
                  <div style={{ overflowX: 'auto' }}>
                    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(170px,1.1fr) minmax(240px,1.4fr) 90px minmax(170px,1fr)', gap: '10px 14px', fontSize: 16, alignItems: 'center', minWidth: 720 }}>
                      <b>ServOS</b><b>QuickBooks employee</b><b style={{ textAlign: 'right' }}>Hours</b><b>Hours sent</b>
                      {people.map((p) => <Row key={p.key} p={p} employees={employees} empName={empName} onLink={link} />)}
                    </div>
                  </div>
                  {!people.length && <div style={sub}>Nobody works for this employer yet.</div>}
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
                    <button className="btn btn-acc btn-sm" disabled={!!busy} onClick={sendStaff}>{busy === 'staff' ? 'Sending staff…' : notIn ? `Send staff to QuickBooks (${notIn} new)` : 'Update staff in QuickBooks'}</button>
                    <button className="btn btn-acc btn-sm" disabled={!!busy} onClick={sendHours}>{busy === 'hours' ? 'Sending hours…' : 'Send hours to QuickBooks'}</button>
                  </div>
                </>
              )}
              {staffResults && <Results title="Staff" list={staffResults} words={STAFF_RESULT} />}
              {hoursResults && <Results title="Hours" list={hoursResults} words={HOURS_RESULT} />}

              <div style={{ ...sub, fontSize: 15, marginTop: 14, maxWidth: 760 }}>
                QuickBooks takes from ServOS: the person, their address and contact details, date of birth, start and leaving dates, and hours.
                QuickBooks gives no software a way to send bank details, the W-4, pay rate, tips or the pay run itself: those are entered in QuickBooks.
                Tips and the overtime split are on the QuickBooks payroll file below.
              </div>
            </>
          )}
        </>
      )}
    </Card>
  );
}

function Row({ p, employees, empName, onLink }) {
  const sent = p.sent ? (p.sent.status === 'ok' ? `${Number(p.sent.hours || 0).toFixed(2)} h on ${String(p.sent.at || '').slice(0, 10)}` : 'Failed: press Send hours again') : 'Not yet';
  return (
    <>
      <div>
        {p.name}{p.left ? <span style={{ color: 'var(--t3)' }}> (left)</span> : null}
        {p.pending ? <div style={{ fontSize: 15, color: 'var(--amber)' }}>{p.pending} pending, not sent</div> : null}
      </div>
      <div>
        <select style={{ ...inputStyle, width: '100%' }} value={p.employeeId || ''} onChange={(e) => onLink(p.key, e.target.value)} aria-label={`QuickBooks employee for ${p.name}`}>
          <option value="">{p.suggested ? `Found in QuickBooks: ${empName(p.suggested.employeeId)} (matched when you send staff)` : 'Not in QuickBooks yet: added when you send staff'}</option>
          {employees.map((e) => <option key={e.id} value={e.id}>{e.name}{e.active ? '' : ' (inactive)'}</option>)}
        </select>
        {!p.employeeId && (p.needs || []).map((n, i) => <div key={i} style={{ fontSize: 15, color: 'var(--amber)', marginTop: 4 }}>{n}</div>)}
      </div>
      <div className="mono" style={{ textAlign: 'right' }}>{Number(p.hours || 0).toFixed(2)}</div>
      <div style={{ color: p.sent?.status === 'error' ? 'var(--red)' : 'var(--t3)' }}>{sent}</div>
    </>
  );
}

function Results({ title, list, words }) {
  return (
    <div style={{ marginTop: 12, fontSize: 16 }}>
      <b>{title}</b>
      {!list.length && <div style={{ color: 'var(--t3)' }}>Nothing needed sending.</div>}
      {list.map((r) => (
        <div key={r.key} style={{ color: r.result === 'error' || r.result === 'needs' ? 'var(--red)' : 'var(--t2)' }}>
          {r.name}: {words[r.result] || r.result}{r.hours != null ? ` (${Number(r.hours).toFixed(2)} h)` : ''}{r.error ? `: ${r.error}` : ''}
        </div>
      ))}
    </div>
  );
}

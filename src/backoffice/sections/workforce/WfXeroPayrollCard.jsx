// src/backoffice/sections/workforce/WfXeroPayrollCard.jsx (5.12.150)
//
// Workforce, Payroll, Send hours to Xero Payroll (UK). For one Xero pay period it sends each
// person's approved hours, from every site of their employer, as an approved Xero timesheet. The
// manager then posts the pay run in Xero: Xero lets no app create or post a UK pay run.
// Tips (tronc) are not sent: Xero timesheets carry hours only; they stay on the CSV for the bureau.
// Server: supabase/functions/xero-payroll. Rules: _shared/xeroPayrollPlan.js.

import { useEffect, useState } from 'react';
import { Card, inputStyle, labelStyle } from '../../../staff/wfUi';
import {
  xeroPayrollConnect, xeroPayrollStatus, xeroPayrollSaveSettings, xeroPayrollPeople, xeroPayrollLink, xeroPayrollSend,
} from '../../../lib/xero';

const RESULT = {
  sent: 'Sent', replaced: 'Sent again (replaced)', not_linked: 'Not matched to a Xero employee',
  no_hours: 'No approved hours', already_paid: 'Already in a posted pay run in Xero: left as it is', error: 'Failed',
  removed: 'No approved hours now: the timesheet sent before was taken out of Xero',
  shared_employee: 'Not sent: matched to the same Xero employee as someone else. Link them as one person, or change the match',
};

export default function WfXeroPayrollCard({ ctx, showToast }) {
  const [st, setSt] = useState(undefined);
  const [periodKey, setPeriodKey] = useState('previous');
  const [people, setPeople] = useState(null);
  const [employees, setEmployees] = useState([]);
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState(null);
  const loc = ctx?.locationId;

  async function load() {
    try { setSt(await xeroPayrollStatus(loc)); }
    catch (e) { setSt({ ok: false, error: e.message }); }
  }
  useEffect(() => {
    if (!loc) return;
    const p = new URLSearchParams(window.location.search);
    const x = p.get('xero');
    if (x) {
      setFlash(x);
      p.delete('xero');
      const q = p.toString();
      window.history.replaceState({}, '', window.location.pathname + (q ? '?' + q : '') + window.location.hash);
    }
    load();
  }, [loc]);   // eslint-disable-line react-hooks/exhaustive-deps

  const period = (st?.periods || []).find((p) => p.key === periodKey) || null;

  async function connect() {
    setBusy(true);
    try { const { url } = await xeroPayrollConnect(loc, window.location.href); if (url) window.location.href = url; }
    catch (e) { showToast?.(e.message, 'error'); setBusy(false); }
  }
  async function saveSettings(calendarId, earningsRateId) {
    setBusy(true);
    try { await xeroPayrollSaveSettings(loc, calendarId, earningsRateId); setPeople(null); setResults(null); await load(); }
    catch (e) { showToast?.('Could not save: ' + e.message, 'error'); }
    finally { setBusy(false); }
  }
  async function loadPeople() {
    if (!period) return;
    setBusy(true); setResults(null);
    try {
      const r = await xeroPayrollPeople(loc, period.start, period.end);
      if (r.gaps?.length) { showToast?.(r.gaps[0], 'error'); return; }
      setPeople(r.people || []); setEmployees(r.employees || []);
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  }
  async function link(personKey, employeeId) {
    try { await xeroPayrollLink(loc, personKey, employeeId || null); setPeople((ps) => ps.map((p) => (p.key === personKey ? { ...p, employeeId: employeeId || null, suggested: null } : p))); }
    catch (e) { showToast?.('Could not save the match: ' + e.message, 'error'); }
  }
  async function acceptSuggestions() {
    for (const p of people || []) if (!p.employeeId && p.suggested) await link(p.key, p.suggested.employeeID);   // eslint-disable-line no-await-in-loop
  }
  async function send() {
    // A person sent before who has no approved hours now is sent too: their old Xero timesheet is taken out.
    const ready = (people || []).filter((p) => p.employeeId && (p.hours > 0 || p.sent?.status === 'ok'));
    if (!ready.length) { showToast?.('Nobody is ready to send: match people to their Xero employee first.', 'error'); return; }
    const pending = (people || []).reduce((s, p) => s + (p.pending || 0), 0);
    if (!window.confirm(`Send ${ready.length} timesheet${ready.length === 1 ? '' : 's'} to Xero Payroll for ${period.start} to ${period.end}?${pending ? `\n\n${pending} timesheet${pending === 1 ? ' is' : 's are'} still pending in ServOS and will NOT be sent. Approve them first if they should be paid.` : ''}\n\nA timesheet already in Xero for this period is replaced, unless it is in a posted pay run.`)) return;
    setBusy(true);
    try { const r = await xeroPayrollSend(loc, period.start, period.end); setResults(r.results || []); await loadPeople(); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  }

  const empName = (id) => employees.find((e) => e.id === id)?.name || 'Xero employee';
  const suggestedCount = (people || []).filter((p) => !p.employeeId && p.suggested).length;

  return (
    <Card>
      <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Send hours to Xero Payroll</div>
      <div style={{ fontSize: 12.5, color: 'var(--t3)', lineHeight: 1.6, maxWidth: 680, marginBottom: 12 }}>
        Sends each person&apos;s approved hours for one Xero pay period, from every site of their employer, as an approved timesheet in Xero.
        You then check and post the pay run in Xero. Tips are not sent (Xero timesheets carry hours only): use the CSV below for them.
      </div>
      {flash === 'payroll_refused' && <div style={{ fontSize: 12.5, color: 'var(--red)', marginBottom: 10 }}>Xero did not allow the payroll connection. Xero must first give ServOS partner permission for UK payroll, and the person connecting must be a Xero payroll administrator.</div>}
      {flash === 'connected' && <div style={{ fontSize: 12.5, color: 'var(--green, #15C26A)', marginBottom: 10 }}>Xero connected.</div>}
      {st === undefined && <div style={{ fontSize: 13, color: 'var(--t3)' }}>Loading…</div>}
      {st && st.ok === false && <div style={{ fontSize: 13, color: 'var(--red)' }}>{st.error}</div>}
      {st?.ok && (
        <>
          {(st.gaps || []).map((g, i) => <div key={i} style={{ fontSize: 12.5, color: 'var(--amber)', marginBottom: 6 }}>{g}</div>)}
          {st.connected && !st.payrollScopes && (
            <button className="btn btn-acc btn-sm" disabled={busy} onClick={connect} style={{ marginBottom: 10 }}>Connect Xero Payroll</button>
          )}
          {st.xeroError && <div style={{ fontSize: 12.5, color: 'var(--red)', marginBottom: 8 }}>{st.xeroError}</div>}
          {st.payrollScopes && !st.xeroError && (
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 12 }}>
              <div style={{ minWidth: 220 }}>
                <label style={labelStyle}>Xero payroll calendar</label>
                <select style={inputStyle} disabled={busy} value={st.settings?.calendarId || ''} onChange={(e) => saveSettings(e.target.value, st.settings?.earningsRateId)}>
                  <option value="">Choose…</option>
                  {(st.calendars || []).map((c) => <option key={c.id} value={c.id}>{c.name} ({c.type})</option>)}
                </select>
              </div>
              <div style={{ minWidth: 220 }}>
                <label style={labelStyle}>Hours are paid on</label>
                <select style={inputStyle} disabled={busy} value={st.settings?.earningsRateId || ''} onChange={(e) => saveSettings(st.settings?.calendarId, e.target.value)}>
                  <option value="">Choose…</option>
                  {(st.rates || []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                </select>
              </div>
              {st.periods?.length > 0 && (
                <div style={{ minWidth: 220 }}>
                  <label style={labelStyle}>Pay period</label>
                  <select style={inputStyle} value={periodKey} onChange={(e) => { setPeriodKey(e.target.value); setPeople(null); setResults(null); }}>
                    {st.periods.map((p) => <option key={p.key} value={p.key}>{p.key === 'current' ? 'This period' : 'Last period'}: {p.start} to {p.end}</option>)}
                  </select>
                </div>
              )}
              {!(st.gaps || []).length && period && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={loadPeople}>Show people and hours</button>}
            </div>
          )}

          {people && (
            <>
              {suggestedCount > 0 && <button className="btn btn-ghost btn-sm" style={{ marginBottom: 8 }} onClick={acceptSuggestions}>Accept {suggestedCount} suggested match{suggestedCount === 1 ? '' : 'es'}</button>}
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(140px,1fr) minmax(200px,1.3fr) 80px minmax(120px,1fr)', gap: '6px 12px', fontSize: 12.5, alignItems: 'center' }}>
                <b>ServOS</b><b>Xero employee</b><b style={{ textAlign: 'right' }}>Hours</b><b>Sent</b>
                {people.map((p) => (
                  <Row key={p.key} p={p} employees={employees} empName={empName} onLink={link} />
                ))}
              </div>
              <button className="btn btn-acc btn-sm" style={{ marginTop: 12 }} disabled={busy} onClick={send}>{busy ? 'Sending…' : 'Send to Xero Payroll'}</button>
            </>
          )}
          {results && (
            <div style={{ marginTop: 12, fontSize: 12.5 }}>
              {results.map((r) => <div key={r.key} style={{ color: r.result === 'error' ? 'var(--red)' : 'var(--t2)' }}>{r.name}: {RESULT[r.result] || r.result}{r.hours != null ? ` (${r.hours} h)` : ''}{r.error ? `: ${r.error}` : ''}</div>)}
            </div>
          )}
        </>
      )}
    </Card>
  );
}

function Row({ p, employees, empName, onLink }) {
  return (
    <>
      <div>{p.name}{p.pending ? <div style={{ fontSize: 10.5, color: 'var(--amber)' }}>{p.pending} pending, not sent</div> : null}</div>
      <div>
        <select style={{ ...inputStyle, padding: '4px 6px', fontSize: 12.5 }} value={p.employeeId || ''} onChange={(e) => onLink(p.key, e.target.value)}>
          <option value="">{p.suggested ? `Suggested: ${empName(p.suggested.employeeID)}` : 'Not matched'}</option>
          {employees.map((e) => <option key={e.id} value={e.id}>{e.name}{e.endDate ? ' (left)' : ''}</option>)}
        </select>
      </div>
      <div className="mono" style={{ textAlign: 'right' }}>{Number(p.hours || 0).toFixed(2)}</div>
      <div style={{ color: p.sent?.status === 'error' ? 'var(--red)' : 'var(--t3)' }}>{p.sent ? (p.sent.status === 'ok' ? `Sent ${String(p.sent.at || '').slice(0, 10)}` : p.sent.status === 'removed' ? 'Taken out of Xero' : 'Failed') : 'Not yet'}</div>
    </>
  );
}

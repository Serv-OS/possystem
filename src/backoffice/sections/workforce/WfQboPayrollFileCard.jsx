// src/backoffice/sections/workforce/WfQboPayrollFileCard.jsx (5.12.151)
//
// Workforce, Payroll, QuickBooks payroll file (US). One file per EMPLOYER for one pay period,
// from the payroll of every site of that employer: regular and overtime hours, Paycheck Tips and
// Cash Tips, named as QuickBooks names its pay types. The manager uploads it in QuickBooks:
// Payroll, Run payroll, Add from file (Workforce Premium or Elite), checks it against the check
// sheet, and presses Submit in QuickBooks. ServOS never runs pay. Rules: _shared/qboPayrollFile.js.

import { useMemo, useState } from 'react';
import { Card } from '../../../staff/wfUi';
import * as wf from '../../../staff/wfData';
import { payPeriod, payCfgFrom, shiftPayPeriod } from '../../../staff/wfWeek';
import { employerPayroll, uploadCsv, checkSheetCsv } from '../../../../supabase/functions/_shared/qboPayrollFile.js';

const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;
const download = (text, name) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
};

export default function WfQboPayrollFileCard({ ctx, settings, showToast }) {
  const cfg = useMemo(() => payCfgFrom(settings, 'US'), [settings]);
  const [period, setPeriod] = useState(() => shiftPayPeriod(cfg, payPeriod(cfg).startIso, -1));
  const [rep, setRep] = useState(null);
  const [employer, setEmployer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  function step(n) { setPeriod((p) => shiftPayPeriod(cfg, p.startIso, n)); setRep(null); }

  async function build() {
    setBusy(true); setMsg(null); setRep(null);
    try {
      const [emps, sites] = await Promise.all([wf.loadEmployers(ctx.orgId), wf.loadOrgPayrollSites(ctx.orgId)]);
      if (emps === null || sites === null) { setMsg('This needs the database update 20261224a (employers).'); return; }
      const here = sites.find((s) => s.id === ctx.locationId);
      const emp = (emps || []).find((e) => e.id === here?.employerId);
      if (!emp) { setMsg('Choose this site\'s employer first: Workforce, Settings, Employer for payroll.'); return; }
      setEmployer(emp);
      const mine = sites.filter((s) => s.employerId === emp.id);
      const [runs, records, ids] = await Promise.all([
        Promise.all(mine.map((s) => wf.invokeCompute('payroll.period', { location_id: s.id, from: period.startIso, to: period.endIso })
          .then((run) => ({ locationId: s.id, name: s.name, run }))
          .catch((e) => ({ locationId: s.id, name: s.name, run: { ok: false, error: e.message } })))),
        wf.loadCompanyStaffRecords(ctx.orgId, { strict: true }),
        wf.loadPayrollIds(emp.id),
      ]);
      setRep(employerPayroll({ sites: runs, records, ids }));
    } catch (e) { showToast?.('Could not build the file: ' + e.message, 'error'); }
    finally { setBusy(false); }
  }

  const slug = (employer?.legalName || 'employer').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  return (
    <Card>
      <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>QuickBooks payroll file</div>
      <div style={{ fontSize: 12.5, color: 'var(--t3)', lineHeight: 1.6, maxWidth: 700, marginBottom: 12 }}>
        One file for the employer, from every one of its sites: hours, overtime, Paycheck Tips and Cash Tips. In QuickBooks go to Payroll, Run payroll, Add from file, upload it,
        check it against the check sheet, then press Submit in QuickBooks. Close each site&apos;s payroll above once it is paid.
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        <button className="btn btn-ghost btn-xs" disabled={busy} onClick={() => step(-1)}>Earlier</button>
        <span className="mono" style={{ fontSize: 13 }}>{period.startIso} to {period.endIso}</span>
        <button className="btn btn-ghost btn-xs" disabled={busy} onClick={() => step(1)}>Later</button>
        <button className="btn btn-acc btn-sm" disabled={busy} onClick={build}>{busy ? 'Building…' : 'Build the file'}</button>
      </div>
      {msg && <div style={{ fontSize: 12.5, color: 'var(--amber)' }}>{msg}</div>}
      {rep && (
        <>
          <div style={{ fontSize: 12.5, marginBottom: 8 }}><b>{employer?.legalName}</b>{employer?.taxRef ? ` (EIN ${employer.taxRef})` : ''}</div>
          {rep.checks.map((c, i) => (
            <div key={i} style={{ fontSize: 12.5, marginBottom: 4, color: c.level === 'stop' ? 'var(--red)' : c.level === 'warn' ? 'var(--amber)' : 'var(--t3)' }}>{c.text}</div>
          ))}
          {rep.people.length === 0 ? (
            <div style={{ fontSize: 13, color: 'var(--t3)', marginTop: 6 }}>Nothing to pay in this period.</div>
          ) : (
            <div style={{ overflowX: 'auto', marginTop: 8 }}>
              <table style={{ borderCollapse: 'collapse', fontSize: 12.5, minWidth: 620 }}>
                <thead>
                  <tr style={{ textAlign: 'right', color: 'var(--t3)' }}>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Employee</th><th style={{ padding: '4px 8px' }}>Regular</th><th style={{ padding: '4px 8px' }}>Overtime</th>
                    <th style={{ padding: '4px 8px' }}>Paycheck Tips</th><th style={{ padding: '4px 8px' }}>Cash Tips</th><th style={{ padding: '4px 8px' }}>Tip make up</th>
                  </tr>
                </thead>
                <tbody>
                  {rep.people.map((p) => (
                    <tr key={p.key} style={{ textAlign: 'right', borderTop: '1px solid var(--bdr)' }}>
                      <td style={{ textAlign: 'left', padding: '4px 8px' }}>{p.name}{p.sites.length > 1 && <span style={{ color: 'var(--t3)' }}> ({p.sites.join(', ')})</span>}{!p.employeeId && <div style={{ fontSize: 10.5, color: 'var(--t4)' }}>no payroll number</div>}</td>
                      <td className="mono" style={{ padding: '4px 8px' }}>{p.regular.toFixed(2)}</td>
                      <td className="mono" style={{ padding: '4px 8px' }}>{p.overtime.toFixed(2)}</td>
                      <td className="mono" style={{ padding: '4px 8px' }}>{money(p.paycheckTips)}</td>
                      <td className="mono" style={{ padding: '4px 8px' }}>{money(p.cashTips)}</td>
                      <td className="mono" style={{ padding: '4px 8px' }}>{p.tipCreditTopUp ? money(p.tipCreditTopUp) : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div style={{ display: 'flex', gap: 8, marginTop: 12, flexWrap: 'wrap' }}>
            <button className="btn btn-acc btn-sm" disabled={!rep.ready} title={rep.ready ? '' : 'Fix the red items first'}
              onClick={() => download(uploadCsv(rep), `quickbooks-payroll-${slug}-${period.startIso}-to-${period.endIso}.csv`)}>Download the QuickBooks file</button>
            <button className="btn btn-ghost btn-sm" disabled={!rep.people.length}
              onClick={() => download(checkSheetCsv(rep, { employerName: employer?.legalName, from: period.startIso, to: period.endIso }), `payroll-check-sheet-${slug}-${period.startIso}-to-${period.endIso}.csv`)}>Download the check sheet</button>
          </div>
        </>
      )}
    </Card>
  );
}

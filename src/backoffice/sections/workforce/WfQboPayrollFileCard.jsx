// src/backoffice/sections/workforce/WfQboPayrollFileCard.jsx (5.12.151)
//
// Workforce, Payroll, QuickBooks payroll file (US). One file per EMPLOYER for one pay period,
// from the payroll of every site of that employer: regular and overtime hours, Paycheck Tips and
// Cash Tips, named as QuickBooks names its pay types. The manager uploads it in QuickBooks:
// Payroll, Run payroll, Add from file (Workforce Premium or Elite), checks it against the check
// sheet, and presses Submit in QuickBooks. ServOS never runs pay. Rules: _shared/qboPayrollFile.js.

import { useMemo, useState } from 'react';
import { Card } from '../../../staff/wfUi';
import { payPeriod, payCfgFrom, shiftPayPeriod } from '../../../staff/wfWeek';
import { buildEmployerFile, downloadUploadFile, downloadCheckSheet } from './qboPayrollFileBuild';

const money = (n) => `$${(Number(n) || 0).toFixed(2)}`;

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
      const r = await buildEmployerFile(ctx, period);
      if (r.msg) { setMsg(r.msg); return; }
      setEmployer(r.employer); setRep(r.rep);
    } catch (e) { showToast?.('Could not build the file: ' + e.message, 'error'); }
    finally { setBusy(false); }
  }

  return (
    <Card>
      <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>QuickBooks payroll file</div>
      <div style={{ fontSize:16, color: 'var(--t3)', lineHeight: 1.6, maxWidth: 700, marginBottom: 12 }}>
        One file for the employer, from every one of its sites: hours, overtime, Paycheck Tips and Cash Tips. In QuickBooks go to Payroll, Run payroll, Add from file, upload it,
        check it against the check sheet, then press Submit in QuickBooks. Only use this file if hours were NOT sent to QuickBooks when payroll was approved: uploading it as well would count the hours twice.
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 10 }}>
        <button className="btn btn-ghost btn-xs" disabled={busy} onClick={() => step(-1)}>Earlier</button>
        <span className="mono" style={{ fontSize:16 }}>{period.startIso} to {period.endIso}</span>
        <button className="btn btn-ghost btn-xs" disabled={busy} onClick={() => step(1)}>Later</button>
        <button className="btn btn-acc btn-sm" disabled={busy} onClick={build}>{busy ? 'Building…' : 'Build the file'}</button>
      </div>
      {msg && <div style={{ fontSize:16, color: 'var(--amber)' }}>{msg}</div>}
      {rep && (
        <>
          <div style={{ fontSize:16, marginBottom: 8 }}><b>{employer?.legalName}</b>{employer?.taxRef ? ` (EIN ${employer.taxRef})` : ''}</div>
          {rep.checks.map((c, i) => (
            <div key={i} style={{ fontSize:16, marginBottom: 4, color: c.level === 'stop' ? 'var(--red)' : c.level === 'warn' ? 'var(--amber)' : 'var(--t3)' }}>{c.text}</div>
          ))}
          {rep.people.length === 0 ? (
            <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 6 }}>Nothing to pay in this period.</div>
          ) : (
            <div style={{ overflowX: 'auto', marginTop: 8 }}>
              <table style={{ borderCollapse: 'collapse', fontSize:16, minWidth: 620 }}>
                <thead>
                  <tr style={{ textAlign: 'right', color: 'var(--t3)' }}>
                    <th style={{ textAlign: 'left', padding: '4px 8px' }}>Employee</th><th style={{ padding: '4px 8px' }}>Regular</th><th style={{ padding: '4px 8px' }}>Overtime</th>
                    <th style={{ padding: '4px 8px' }}>Paycheck Tips</th><th style={{ padding: '4px 8px' }}>Cash Tips</th><th style={{ padding: '4px 8px' }}>Tip make up</th>
                  </tr>
                </thead>
                <tbody>
                  {rep.people.map((p) => (
                    <tr key={p.key} style={{ textAlign: 'right', borderTop: '1px solid var(--bdr)' }}>
                      <td style={{ textAlign: 'left', padding: '4px 8px' }}>{p.name}{p.sites.length > 1 && <span style={{ color: 'var(--t3)' }}> ({p.sites.join(', ')})</span>}{!p.employeeId && <div style={{ fontSize:15, color: 'var(--t4)' }}>no payroll number</div>}</td>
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
              onClick={() => downloadUploadFile(rep, employer, period)}>Download the QuickBooks file</button>
            <button className="btn btn-ghost btn-sm" disabled={!rep.people.length}
              onClick={() => downloadCheckSheet(rep, employer, period)}>Download the check sheet</button>
          </div>
        </>
      )}
    </Card>
  );
}

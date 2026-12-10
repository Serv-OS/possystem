// src/backoffice/sections/workforce/qboPayrollFileBuild.js (5.12.269)
//
// Builds the QuickBooks payroll file for ONE employer and ONE pay period, from the payroll of every
// site of that employer. Used by the file card (any period) and by Approve payroll (the period just
// approved). Rules: supabase/functions/_shared/qboPayrollFile.js.
//
// Returns { msg } when it cannot be built, else { employer, rep, waiting } where waiting is the
// names of the employer's sites that have NOT approved this period yet (their hours can still
// change, so the file is not final until they approve).

import * as wf from '../../../staff/wfData';
import { employerPayroll, uploadCsv, checkSheetCsv } from '../../../../supabase/functions/_shared/qboPayrollFile.js';

export async function buildEmployerFile(ctx, period) {
  const [emps, sites] = await Promise.all([wf.loadEmployers(ctx.orgId), wf.loadOrgPayrollSites(ctx.orgId)]);
  if (emps === null || sites === null) return { msg: 'This needs the database update 20261224a (employers).' };
  const here = sites.find((s) => s.id === ctx.locationId);
  const employer = (emps || []).find((e) => e.id === here?.employerId);
  if (!employer) return { msg: 'Choose this site\'s employer first: Workforce, Settings, Employer for payroll.' };
  const mine = sites.filter((s) => s.employerId === employer.id);
  const [runs, records, ids] = await Promise.all([
    Promise.all(mine.map((s) => wf.invokeCompute('payroll.period', { location_id: s.id, from: period.startIso, to: period.endIso })
      .then((run) => ({ locationId: s.id, name: s.name, run }))
      .catch((e) => ({ locationId: s.id, name: s.name, run: { ok: false, error: e.message } })))),
    wf.loadCompanyStaffRecords(ctx.orgId, { strict: true }),
    wf.loadPayrollIds(employer.id),
  ]);
  const waiting = runs.filter((s) => s.run && s.run.ok !== false && !s.run.closedRun && (s.run.staff || []).length > 0).map((s) => s.name);
  return { employer, rep: employerPayroll({ sites: runs, records, ids }), waiting };
}

const slugOf = (employer) => (employer?.legalName || 'employer').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const save = (text, name) => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'text/csv' }));
  a.download = name; a.click(); URL.revokeObjectURL(a.href);
};

export function downloadUploadFile(rep, employer, period) {
  save(uploadCsv(rep), `quickbooks-payroll-${slugOf(employer)}-${period.startIso}-to-${period.endIso}.csv`);
}
export function downloadCheckSheet(rep, employer, period) {
  save(checkSheetCsv(rep, { employerName: employer?.legalName, from: period.startIso, to: period.endIso }), `payroll-check-sheet-${slugOf(employer)}-${period.startIso}-to-${period.endIso}.csv`);
}

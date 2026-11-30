// qboPayrollFile.js (5.12.151): the QuickBooks Payroll (US) file. ServOS never runs pay: for one pay
// period it builds ONE file per EMPLOYER (wf_employers: one EIN, one QuickBooks company), from the
// payroll of every site of that employer, and the manager uploads it in QuickBooks:
// Payroll, Run payroll, Add from file (QuickBooks Workforce Premium or Elite; on Core the manager
// types the same figures in). Research: "US restaurant payroll to QuickBooks" (29 Nov 2026).
//
//   Hours: regular and overtime per person, added up across the employer's sites. Overtime is
//     counted by payroll across every linked site (multiSiteOvertime.js); each overtime hour is on
//     the site where it was worked, so it lands with that site's employer.
//   Paycheck Tips: tips QuickBooks pays on the paycheck (card tips and the tip pool, less any
//     handed over in cash at close: tipLedger.js). Payroll's journal then clears Tips payable.
//   Cash Tips: taxed but NOT paid again: tips handed over in cash at close plus cash tips the
//     person declared at clock out.
//   The upload file holds only those columns, named as QuickBooks names its pay types, so its
//   column matching has nothing else to guess at. Everything else (blended rate, ServOS's own
//   overtime premium, tip credit make up, tips by job, which sites) is on a separate check sheet.
//
// PURE: no imports; runs under node --test and in the browser.

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

/** The person a line belongs to: linked records share person_id, else the record itself. */
const keyOf = (rec) => rec?.person_id || rec?.personId || rec?.id || null;

/**
 * Combine the payroll of an employer's sites into one line per person.
 *   sites:   [{ locationId, name, run }]  run = workforce-compute payroll.period result
 *   records: wf_staff rows of the organisation [{ id, name, person_id, location_id, role_key }]
 *   ids:     Map(personKey -> { payrollNumber, qboEmployeeId })
 * Returns { people: [...], checks: [{ level, text }], totals }.
 */
export function employerPayroll({ sites = [], records = [], ids = new Map() } = {}) {
  const recById = new Map(records.map((r) => [r.id, r]));
  const people = new Map();
  const checks = [];
  let pending = 0; let unattributed = 0; let missing = 0;

  for (const s of sites) {
    const run = s.run;
    if (!run || run.ok === false || !Array.isArray(run.staff)) {
      checks.push({ level: 'stop', text: `${s.name}: payroll could not be worked out${run?.error ? ` (${run.error})` : ''}.` });
      continue;
    }
    pending += Number(run.pendingTimesheets) || 0;
    if (Number(run.pendingTimesheets) > 0) checks.push({ level: 'stop', text: `${s.name}: ${run.pendingTimesheets} timesheet${run.pendingTimesheets === 1 ? ' is' : 's are'} still pending. Approve or delete them, then build the file again.` });
    unattributed += Number(run.unattributedTips) || 0;
    if (Number(run.unattributedTips) > 0) checks.push({ level: 'warn', text: `${s.name}: $${r2(run.unattributedTips).toFixed(2)} of tips are on checks with no known server, so they are on nobody's line.` });
    for (const f of run.tipFlags || []) {
      const rec = recById.get(f.staffId);
      checks.push({ level: 'warn', text: f.code === 'refund_over_tips'
        ? `${rec?.name || 'Someone'} at ${s.name} had $${r2(f.amount).toFixed(2)} more tips refunded (sales from an earlier period) than tips earned in this one. Their tips here are $0.00; settle the rest by hand if needed.`
        : `${rec?.name || 'Someone'} at ${s.name} was handed $${r2(f.amount).toFixed(2)} more in cash tips than they earned in the period.` });
    }
    for (const line of run.staff) {
      const found = recById.get(line.staff_id);
      // 5.12.152: a line whose staff record was not read would go in as "Unknown" with no
      // employee id and unlinked from the same person's other sites: stop the file instead.
      if (!found) { missing += 1; }
      const rec = found || { id: line.staff_id };
      const key = keyOf(rec);
      if (!key) continue;
      const p = people.get(key) || {
        key, name: rec.name || 'Unknown', sites: [], regular: 0, overtime: 0, doubleTime: 0, overtimePremium: 0,
        paycheckTips: 0, cashTips: 0, paidCash: 0, declaredCash: 0, tipCreditTopUp: 0, gross: 0, rateHours: 0, rateWeighted: 0, byRole: {},
        ptoHours: 0, ptoPay: 0, premiumPay: 0, mealPremium: 0, salary: 0,
      };
      if (!p.sites.includes(s.name)) p.sites.push(s.name);
      const ot = Number(line.overtime_hours || 0);
      const dt = Number(line.double_time_hours || 0);
      // 5.12.152: Regular = every PAID hour (worked plus paid breaks, overtime exempt sheets too)
      // less overtime and double time. regular_hours alone left paid breaks and exempt hours out.
      const reg = line.paid_hours != null
        ? Math.max(0, Number(line.paid_hours) - ot - dt)
        : Number(line.regular_hours ?? line.hours ?? 0);
      p.regular += reg;
      p.overtime += ot;
      p.doubleTime += dt;
      p.ptoHours += Number(line.holiday_hours || 0);
      p.ptoPay += Number(line.holiday_pay || 0);
      p.premiumPay += Number(line.premium_pay || 0);
      p.mealPremium += Number(line.meal_premium || 0);
      p.salary += Number(line.salary || 0);
      p.overtimePremium += Number(line.overtime_premium || 0);
      const tipsAll = Number(line.tips ?? (Number(line.tips_direct || 0) + Number(line.tips_tronc || 0)));
      p.paycheckTips += Number(line.tips_on_payroll ?? tipsAll);
      p.paidCash += Number(line.tips_paid_cash || 0);
      p.declaredCash += Number(line.tips_cash_declared || 0);
      p.tipCreditTopUp += Number(line.tip_credit_topup || 0);
      p.gross += Number(line.pay || 0);
      if (line.regular_rate != null && reg > 0) { p.rateHours += reg; p.rateWeighted += reg * Number(line.regular_rate); }
      for (const [role, v] of Object.entries(line.tips_by_role || {})) p.byRole[role] = r2((p.byRole[role] || 0) + Number(v));
      people.set(key, p);
    }
  }

  const out = [...people.values()].map((p) => {
    const id = ids.get(p.key) || {};
    return {
      ...p,
      regular: r2(p.regular), overtime: r2(p.overtime), doubleTime: r2(p.doubleTime), overtimePremium: r2(p.overtimePremium),
      paycheckTips: r2(p.paycheckTips), paidCash: r2(p.paidCash), declaredCash: r2(p.declaredCash),
      cashTips: r2(p.paidCash + p.declaredCash), tipCreditTopUp: r2(p.tipCreditTopUp), gross: r2(p.gross),
      ptoHours: r2(p.ptoHours), ptoPay: r2(p.ptoPay), premiumPay: r2(p.premiumPay), mealPremium: r2(p.mealPremium), salary: r2(p.salary),
      blendedRate: p.rateHours > 0 ? Math.round((p.rateWeighted / p.rateHours) * 10000) / 10000 : null,
      employeeId: id.payrollNumber || id.qboEmployeeId || '',
    };
  }).filter((p) => p.regular || p.overtime || p.doubleTime || p.paycheckTips || p.cashTips || p.tipCreditTopUp
    || p.ptoHours || p.premiumPay || p.mealPremium || p.salary)
    .sort((a, b) => a.name.localeCompare(b.name));

  const topUps = out.filter((p) => p.tipCreditTopUp > 0);
  if (topUps.length) checks.push({ level: 'warn', text: `Tip credit make up is owed to ${topUps.length} ${topUps.length === 1 ? 'person' : 'people'} (on the check sheet). Add it in QuickBooks as an extra pay line for them: it is not in the upload file.` });
  if (missing) checks.push({ level: 'stop', text: `${missing} ${missing === 1 ? 'payroll line has' : 'payroll lines have'} no staff record we could read, so ${missing === 1 ? 'it' : 'they'} would go in as Unknown. Build the file again; if it stays, ask ServOS.` });
  const extra = out.filter((p) => p.premiumPay > 0 || p.mealPremium > 0 || p.salary > 0);
  if (extra.length) checks.push({ level: 'warn', text: `${extra.length} ${extra.length === 1 ? 'person has' : 'people have'} other pay that is not in the upload file (pay premiums, California meal premium or salary, on the check sheet). Add it in QuickBooks as an extra pay line.` });
  const shared = out.filter((p) => p.sites.length > 1);
  if (shared.length) checks.push({ level: 'info', text: `${shared.length} ${shared.length === 1 ? 'person works' : 'people work'} at more than one site of this employer: one line each, hours added up.` });

  const sum = (k) => r2(out.reduce((s, p) => s + p[k], 0));
  return {
    people: out,
    checks,
    totals: { regular: sum('regular'), overtime: sum('overtime'), doubleTime: sum('doubleTime'), paycheckTips: sum('paycheckTips'), cashTips: sum('cashTips'), tipCreditTopUp: sum('tipCreditTopUp'), overtimePremium: sum('overtimePremium'),
      ptoHours: sum('ptoHours'), ptoPay: sum('ptoPay'), premiumPay: sum('premiumPay'), mealPremium: sum('mealPremium'), salary: sum('salary') },
    pending, unattributed: r2(unattributed),
    ready: !checks.some((c) => c.level === 'stop') && out.length > 0,
  };
}

/** A spreadsheet cell, safe from formula injection. */
const cell = (v) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return `"${s.replace(/"/g, '""')}"`; };
const toCsv = (rows) => rows.map((r) => r.map(cell).join(',')).join('\n');

/** The file to upload in QuickBooks Run payroll: payroll columns only, named as QuickBooks names them. */
export function uploadCsv(rep) {
  const withDouble = rep.people.some((p) => p.doubleTime > 0);
  const withPto = rep.people.some((p) => p.ptoHours > 0);   // 5.12.152: paid time off hours
  const head = ['Employee', 'Employee ID', 'Regular Pay', 'Overtime Pay', ...(withDouble ? ['Double Overtime Pay'] : []), ...(withPto ? ['Vacation Pay'] : []), 'Paycheck Tips', 'Cash Tips'];
  const rows = rep.people.map((p) => [p.name, p.employeeId, p.regular.toFixed(2), p.overtime.toFixed(2), ...(withDouble ? [p.doubleTime.toFixed(2)] : []), ...(withPto ? [p.ptoHours.toFixed(2)] : []), p.paycheckTips.toFixed(2), p.cashTips.toFixed(2)]);
  return toCsv([head, ...rows]);
}

/** The check sheet: everything a manager or bookkeeper needs to compare before pressing Submit. */
export function checkSheetCsv(rep, { employerName = '', from = '', to = '' } = {}) {
  const head = ['Employee', 'Employee ID', 'Sites', 'Regular hours', 'Overtime hours', 'Double time hours', 'Blended regular rate', 'ServOS overtime premium',
    'Paycheck Tips', 'Tips paid in cash at close', 'Cash tips declared', 'Cash Tips (total)', 'Tip credit make up', 'Straight time pay',
    'Paid time off hours', 'Paid time off pay', 'Pay premiums', 'Meal premium (CA)', 'Salary', 'Tips by job'];
  const rows = rep.people.map((p) => [p.name, p.employeeId, p.sites.join('; '), p.regular.toFixed(2), p.overtime.toFixed(2), p.doubleTime.toFixed(2),
    p.blendedRate != null ? p.blendedRate.toFixed(4) : '', p.overtimePremium.toFixed(2), p.paycheckTips.toFixed(2), p.paidCash.toFixed(2), p.declaredCash.toFixed(2),
    p.cashTips.toFixed(2), p.tipCreditTopUp.toFixed(2), p.gross.toFixed(2),
    p.ptoHours.toFixed(2), p.ptoPay.toFixed(2), p.premiumPay.toFixed(2), p.mealPremium.toFixed(2), p.salary.toFixed(2), Object.entries(p.byRole).map(([k, v]) => `${k}: ${Number(v).toFixed(2)}`).join('; ')]);
  const t = rep.totals;
  return toCsv([
    [`${employerName} payroll ${from} to ${to}`],
    head, ...rows,
    ['TOTAL', '', '', t.regular.toFixed(2), t.overtime.toFixed(2), t.doubleTime.toFixed(2), '', t.overtimePremium.toFixed(2), t.paycheckTips.toFixed(2), '', '', t.cashTips.toFixed(2), t.tipCreditTopUp.toFixed(2), '',
      t.ptoHours.toFixed(2), t.ptoPay.toFixed(2), t.premiumPay.toFixed(2), t.mealPremium.toFixed(2), t.salary.toFixed(2), ''],
    [],
    ['How to use it'],
    ['1. In QuickBooks: Payroll, Run payroll, Add from file. Upload the QuickBooks file (not this sheet).'],
    ['2. Check each person\'s hours and tips in QuickBooks against this sheet before you press Submit.'],
    ['3. Overtime: QuickBooks pays overtime at its own overtime rate for the person. ServOS overtime premium is the half time on the week\'s blended rate across every site (federal FLSA). If QuickBooks shows less, add the difference as an extra pay line.'],
    ['4. Tip credit make up is owed when a tipped person\'s cash wage plus tips was below the minimum wage for a week. Add it in QuickBooks as an extra pay line: it is not in the upload file.'],
    ['5. Paycheck Tips are paid on the paycheck. Cash Tips are taxed but already in the person\'s hands (handed over at close, or declared at clock out): QuickBooks does not pay them again.'],
    ['6. Tips by job are kept for the new W-2 tipped job codes. Not in the upload file.'],
    ['7. Paid time off hours go in the Vacation Pay column: if your QuickBooks pay type for paid time off has another name, match the column to it. Pay premiums, the California meal premium and salary are not in the upload file: add them as extra pay lines.'],
    ['8. Regular hours include paid breaks.'],
  ]);
}

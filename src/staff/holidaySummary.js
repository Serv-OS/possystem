// src/staff/holidaySummary.js
/**
 * 5.12.219 (HR feedback, 5 Dec 2026): per person { accrued, taken, remaining } in hours, for the payroll
 * export (so payslips can show holiday). taken = the ledger's 'taken' lines (as a positive number);
 * accrued = every other line (accruals plus adjustments and hours brought over), so
 * accrued - taken = remaining, the same balance the Staff page shows.
 */
export function holidaySummary(rows) {
  const out = {};
  (rows || []).forEach(r => {
    const id = r.staffId; if (!id) return;
    const h = Number(r.accruedHours || 0);
    const o = out[id] || (out[id] = { accrued: 0, taken: 0, remaining: 0 });
    if (r.kind === 'taken') o.taken -= h; else o.accrued += h;
    o.remaining += h;
  });
  Object.values(out).forEach(o => { o.accrued = Math.round(o.accrued * 100) / 100; o.taken = Math.round(o.taken * 100) / 100; o.remaining = Math.round(o.remaining * 100) / 100; });
  return out;
}

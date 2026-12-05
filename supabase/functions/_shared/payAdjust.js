// supabase/functions/_shared/payAdjust.js
//
// 5.12.221 (HR feedback, 5 Dec 2026): payroll adjustments. A manager adds a one off amount to a
// person's next payroll: money added (a bonus, a correction, an expenses refund) or taken off (an
// advance being paid back, an overpayment, an attachment of earnings order). Each one is before tax
// (changes gross pay) or after tax (changes net pay), always has a note, and lands in the first
// pay period that is closed on or after its date. Closing payroll stamps it with that run, so it is
// paid once and the closed run always shows the same figures.
//
// The adjustments are NOT added into Total / Gross total: payroll software works out tax and NI on
// the before tax ones and takes the after tax ones off net pay. They go in their own columns.
//
// One copy of the rules, shared by workforce-compute and Back Office (tested from
// src/lib/payAdjust.test.js). Pure: no network, no database.

/**
 * The kinds of adjustment. sign: 'add' | 'deduct' | 'either' (what the form offers first);
 * tax: the usual treatment (the manager can change it). us: the US words where they differ.
 */
export const ADJ_TYPES = [
  { key: 'correction', label: 'Pay correction (hours or rate)', sign: 'either', tax: 'before' },
  { key: 'bonus', label: 'Bonus or commission', sign: 'add', tax: 'before' },
  { key: 'holiday', label: 'Holiday pay correction', us: 'PTO pay correction', sign: 'either', tax: 'before' },
  { key: 'expenses', label: 'Expenses paid back', us: 'Expense reimbursement', sign: 'add', tax: 'after' },
  { key: 'overpayment', label: 'Overpayment recovery', sign: 'deduct', tax: 'after' },
  { key: 'advance', label: 'Advance paid back', us: 'Pay advance repayment', sign: 'deduct', tax: 'after' },
  { key: 'sacrifice', label: 'Salary sacrifice', us: 'Pre-tax deduction', sign: 'deduct', tax: 'before' },
  { key: 'jury', label: 'Jury service', us: 'Jury duty', sign: 'either', tax: 'before' },
  { key: 'attachment', label: 'Attachment of earnings (HMRC, DWP, council, court)', us: 'Wage garnishment', sign: 'deduct', tax: 'after' },
  { key: 'equipment', label: 'Uniform, equipment or damage', sign: 'deduct', tax: 'after' },
  { key: 'other', label: 'Something else', sign: 'either', tax: 'before' },
];

export const ADJ_NOTE_MAX = 300;
export const ADJ_MAX_AMOUNT = 100000;

const TYPE_KEYS = new Set(ADJ_TYPES.map((t) => t.key));
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
// Control characters become spaces (a pasted new line must not join two words).
const stripControl = (t) => Array.from(String(t ?? '')).map((ch) => (ch.charCodeAt(0) < 32 ? ' ' : ch)).join('');

/** A type's words for the venue's country ('US' or anything else). */
export function adjTypeLabel(key, country) {
  const t = ADJ_TYPES.find((x) => x.key === key);
  if (!t) return 'Adjustment';
  return country === 'US' && t.us ? t.us : t.label;
}

/** Types for a form, with the venue's words. */
export function adjTypeOptions(country) {
  return ADJ_TYPES.map((t) => ({ ...t, label: adjTypeLabel(t.key, country) }));
}

const isIsoDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));

/**
 * Check what the manager typed. raw: { staff_id, apply_on, type, direction: 'add'|'deduct',
 * amount (positive, a string or number), tax: 'before'|'after', note }.
 * Answers { ok: true, adj: { staff_id, apply_on, type, amount (signed), tax, note } } or
 * { ok: false, error } with words the screen can show.
 */
export function cleanAdjustment(raw) {
  const a = raw && typeof raw === 'object' ? raw : {};
  const staffId = String(a.staff_id || '').trim();
  if (!staffId) return { ok: false, error: 'Choose who the adjustment is for.' };
  if (!TYPE_KEYS.has(a.type)) return { ok: false, error: 'Choose the kind of adjustment.' };
  if (a.direction !== 'add' && a.direction !== 'deduct') return { ok: false, error: 'Choose Add to pay or Take off pay.' };
  const amt = Number(String(a.amount ?? '').replace(/[^\d.]/g, ''));
  if (!Number.isFinite(amt) || amt <= 0) return { ok: false, error: 'Enter an amount more than 0.' };
  if (amt > ADJ_MAX_AMOUNT) return { ok: false, error: `That amount is too large. The most is ${ADJ_MAX_AMOUNT.toLocaleString('en-GB')}.` };
  if (a.tax !== 'before' && a.tax !== 'after') return { ok: false, error: 'Choose Before tax or After tax.' };
  if (!isIsoDay(a.apply_on)) return { ok: false, error: 'Choose the date it applies from.' };
  const note = stripControl(a.note).trim().replace(/\s+/g, ' ').slice(0, ADJ_NOTE_MAX);
  if (note.length < 3) return { ok: false, error: 'Write a short note saying why (it goes in the payroll file and the audit log).' };
  const cents = Math.round(amt * 100);
  return {
    ok: true,
    adj: { staff_id: staffId, apply_on: String(a.apply_on), type: a.type, amount: (a.direction === 'deduct' ? -cents : cents) / 100, tax: a.tax, note },
  };
}

/** Is this row one that still counts (not deleted)? */
const live = (r) => r && !r.deleted_at;

/**
 * The adjustments that belong to a pay period.
 *   closed run: the rows stamped with that run.
 *   open period: rows not in any run, dated on or before the period's last day (an older one that
 *   was missed is paid in the next period closed, like a late timesheet).
 */
export function adjustmentsForPeriod(rows, { to, runId }) {
  return (rows || []).filter((r) => live(r) && (runId ? r.payroll_run_id === runId : !r.payroll_run_id && String(r.apply_on) <= String(to)));
}

/**
 * Per person sums: { [staff_id]: { before, after, lines: [{ id, type, amount, tax, note, apply_on }] } }.
 * before / after are signed (a deduction is negative).
 */
export function adjustmentSums(rows) {
  const out = {};
  for (const r of rows || []) {
    if (!live(r)) continue;
    const id = String(r.staff_id);
    const o = (out[id] ||= { before: 0, after: 0, lines: [] });
    const amt = round2(r.amount);
    if (r.tax === 'after') o.after = round2(o.after + amt); else o.before = round2(o.before + amt);
    o.lines.push({ id: r.id, type: r.type, amount: amt, tax: r.tax === 'after' ? 'after' : 'before', note: r.note || '', apply_on: r.apply_on });
  }
  for (const o of Object.values(out)) o.lines.sort((x, y) => String(x.apply_on).localeCompare(String(y.apply_on)));
  return out;
}

/** "Advance paid back -50.00 (after tax): paid back in 2" for the payroll file. */
export function adjLineWords(line, country) {
  const amt = round2(line.amount);
  const sign = amt < 0 ? '-' : '+';
  return `${adjTypeLabel(line.type, country)} ${sign}${Math.abs(amt).toFixed(2)} (${line.tax === 'after' ? 'after tax' : 'before tax'})${line.note ? `: ${line.note}` : ''}`;
}

/** Every line of one person, joined for a single CSV cell. */
export function adjDetails(lines, country) {
  return (lines || []).map((l) => adjLineWords(l, country)).join('; ');
}

/** The note printed under the payroll file when it has adjustments. */
export function adjFileNote(country) {
  return country === 'US'
    ? 'Adjustments are not in Total. Before tax adjustments change gross wages (taxes are worked out on them, a negative one is a pre-tax deduction). After tax adjustments are added to or taken from net pay. Wage garnishments must follow the order and federal and state limits.'
    : 'Adjustments are not in Gross total. Before tax adjustments change gross pay (tax and NI are worked out on them, a negative one is taken off before tax). After tax adjustments are added to or taken from net pay. A deduction must not take pay for the hours worked below the National Minimum Wage, unless it is an advance or overpayment being paid back. Attachment of earnings orders follow the order.';
}

// src/staff/timesheetHistory.js (5.12.147): the words for one timesheet's history
// (wf_timesheet_history, SQL 20261223a), as Back Office shows it under Timesheets, History.
// PURE: imports only the pure word list, so node tests drive it.

import { usWords, venueWordsIn } from '../../supabase/functions/_shared/venueWords.js';

const LABELS = {
  clock_in: 'Clock in',
  clock_out: 'Clock out',
  break_taken: 'Break (min)',
  paid_break_mins: 'Paid break (min)',
  breaks: 'Breaks',
  actual_hours: 'Hours worked',
  scheduled_hours: 'Hours on the rota',
  variance: 'Difference from the rota',
  effective_rate: 'Pay rate',
  rate_source: 'Rate from',
  pay_amount: 'Pay',
  status: 'Status',
  approved_by: 'Approved by',
  approved_at: 'Approved at',
  payroll_run_id: 'Pay run',
  declared_cash_tips: 'Cash tips declared',
  role_key: 'Job',
  staff_id: 'Person',
  location_id: 'Site',
  shift_id: 'Rota shift',
  break_open_at: 'Break started',
  clock_in_source: 'Clocked in on',
  clock_out_source: 'Clocked out on',
  punch_id: 'Clock punch',
  times_estimated: 'Times estimated',
  currency: 'Currency',
};
// Shown on a change only; never worth a line on their own.
const QUIET = new Set(['id', 'org_id', 'created_at', 'updated_at', 'edit_reason', 'overtime_hours', 'overtime_premium', 'approved_by', 'punch_id']);
const TIMES = new Set(['clock_in', 'clock_out', 'approved_at', 'break_open_at']);
const STATUS = { pending: 'Pending', approved: 'Approved', paid: 'Paid (closed pay run)', missing: 'Missing', disputed: 'Disputed' };

export const fieldLabel = (k, venue = null) => (LABELS[k] ? venueWordsIn(LABELS[k], ['rota'], venue) : k.replace(/_/g, ' '));

/** One value in words. Times in the site's time zone. */
export function valueWords(key, v, { tz = 'Europe/London', locale = 'en-GB', venue = null } = {}) {
  if (v === null || v === undefined || v === '') return 'none';
  if (TIMES.has(key)) {
    const d = new Date(v);
    if (Number.isNaN(d.getTime())) return String(v);
    return d.toLocaleString(usWords(venue) ? 'en-US' : locale, { timeZone: tz, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  }
  if (key === 'status') return STATUS[v] || String(v);
  if (key === 'breaks') return Array.isArray(v) ? `${v.length} break${v.length === 1 ? '' : 's'}` : String(v);
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  return String(v);
}

/** Who made a change, in words. */
export function whoWords(row) {
  const role = String(row?.by_role || '');
  if (role === 'authenticated') return 'Back Office user';
  if (role === 'service_role') return 'Time Clock, POS or Manager app';
  if (role === 'postgres' || role === 'supabase_admin') return 'Database (by hand)';
  return role || 'Unknown';
}

/** One history row to { at, action, who, lines: ['Clock out: none to 17:00'], reason }. */
export function describeChange(row, opts = {}) {
  const action = row?.action;
  const lines = [];
  if (action === 'update') {
    for (const k of row.changed || []) {
      if (QUIET.has(k)) continue;
      lines.push(`${fieldLabel(k, opts.venue)}: ${valueWords(k, row.before?.[k], opts)} to ${valueWords(k, row.after?.[k], opts)}`);
    }
  } else {
    const src = action === 'insert' ? row.after : row.before;
    for (const k of ['clock_in', 'clock_out', 'actual_hours', 'role_key', 'status']) {
      if (src && src[k] != null && src[k] !== '') lines.push(`${fieldLabel(k, opts.venue)}: ${valueWords(k, src[k], opts)}`);
    }
  }
  return {
    at: row?.at || null,
    action: action === 'insert' ? 'Made' : action === 'delete' ? 'Deleted' : 'Changed',
    who: whoWords(row),
    lines,
    reason: row?.reason || null,
  };
}

/** A typed reason, trimmed and capped; '' when there is none. */
export function cleanReason(v) {
  return String(v ?? '').trim().slice(0, 500);
}
/** The database answer when wf_timesheets has no edit_reason column yet (SQL 20261223a not run). */
export function missingReasonColumn(error) {
  return /edit_reason/.test(String(error?.message || '')) && /column|schema cache/i.test(String(error?.message || ''));
}

// src/staff/leaverReasons.js (5.12.354)
//
// Why someone left: the type and reason a manager picks when archiving a leaver in Workforce.
// When the company's BambooHR link is connected the words are BambooHR's own lists (so the link can
// send them, matched by name); otherwise these built in lists. Kept on wf_staff.leaver_type and
// wf_staff.leaver_reason (20270214a).

/** The built in leaving types. A US venue says Termination, a UK venue Dismissal. */
export function builtInLeaverTypes(country = 'GB') {
  return ['Resignation', country === 'US' ? 'Termination' : 'Dismissal', 'End of contract', 'Retirement', 'Death', 'Other'];
}

/** The built in leaving reasons. */
export const BUILT_IN_LEAVER_REASONS = [
  'Better pay elsewhere', 'Another job', 'Hours did not suit', 'Relocation', 'Education', 'Personal or family reasons',
  'Health', 'Performance', 'Conduct', 'Attendance', 'Job abandonment', 'End of season', 'Business needs', 'Reason not given', 'Other',
];

/**
 * The lists the archive dialog shows. bamboo: the answer of bambooLeaverOptions (or null when it failed).
 * BambooHR's lists are used when connected and it gave a types list; else the built in ones.
 * Answers { types, reasons, source: 'bamboohr' | 'builtin' }.
 */
export function leaverChoices(bamboo, country = 'GB') {
  const clean = (xs) => [...new Set((Array.isArray(xs) ? xs : []).map((x) => String(x || '').replace(/\s+/g, ' ').trim()).filter(Boolean))];
  const types = clean(bamboo?.types);
  if (bamboo?.connected && types.length) return { types, reasons: clean(bamboo.reasons), source: 'bamboohr' };
  return { types: builtInLeaverTypes(country), reasons: [...BUILT_IN_LEAVER_REASONS], source: 'builtin' };
}

/** "Resignation, Relocation" (either may be missing); '' when neither. */
export function leaverWhyWords(type, reason) {
  return [type, reason].map((x) => String(x || '').trim()).filter(Boolean).join(', ');
}

// supabase/functions/_shared/xeroRentJournal.js
//
// 5.12.355 (owner request, 31 Dec 2026: the rent goes "into Xero and QuickBooks as rent income"): a food
// hall OFFICE SITE's takings are the rent from its kitchens (_shared/hallRentTakings.js). Each
// business day it goes to Xero as ONE manual journal, apart from the day's sales (the office site
// sells little or nothing, and the sales invoice or bank transactions stay exactly as before):
//   DEBIT  Rent due from kitchens   (mapping.rentDueAccount)
//   CREDIT Rent income              (mapping.rentIncomeAccount)
// No tax (NoTax): the rent is a share of the kitchens' net sales; any VAT on rent is the
// accountant's call and is never guessed here. Either account not chosen: nothing is sent and the
// day says "map Rent income" (never a wrong account). Pure JS, no network: xero-sales posts what
// this plans and src/lib/accounting/hallRentPosting.test.js drives it.

import { rentJournalLines, dayWords } from './qboDailyPlan.js';
import { accountRef } from './xeroPostingPlan.js';

export const RENT_KIND = 'hall_rent';   // xero_sync_log kind, one row per office site per day

/** The journal's narration: also how a lost answer is found again in Xero. */
export function rentNarration(siteName, date) {
  return `ServOS food hall rent, ${String(siteName || 'office site').slice(0, 80)}, ${dayWords(date)}`;
}

/**
 * Plan the day's rent journal.
 *   rent     { pence, kitchens } (minor units) or null
 *   mapping  xero_config.mapping (rentIncomeAccount, rentDueAccount, tracking)
 * Returns { send, pence, warning, lines, payload, narration }. send false: nothing to post
 * (no rent, or an account is not chosen: warning says which).
 */
export function planXeroRentJournal({ rent, mapping = {}, date, siteName = '' } = {}) {
  const acc = { rentIncome: mapping?.rentIncomeAccount || null, rentDue: mapping?.rentDueAccount || null };
  const r = rentJournalLines(rent, acc, 'Xero');
  const narration = rentNarration(siteName, date);
  if (!r.lines.length) return { send: false, pence: r.pence, warning: r.warning, lines: [], payload: null, narration };
  const t = mapping?.tracking;
  const tracking = t?.categoryName && t?.optionName ? [{ Name: String(t.categoryName), Option: String(t.optionName) }] : null;
  const journalLines = r.lines.map((l) => {
    const ref = accountRef(l.account) || {};
    return {
      // Xero: a positive line is a debit. The shared rule is + credit, - debit.
      LineAmount: Math.round(-l.amount) / 100,
      ...(ref.AccountID ? { AccountID: ref.AccountID } : { AccountCode: ref.AccountCode }),
      Description: l.description,
      ...(tracking ? { Tracking: tracking } : {}),
    };
  });
  return {
    send: true, pence: r.pence, warning: null, lines: r.lines, narration,
    payload: { Narration: narration, Date: date, Status: 'POSTED', LineAmountTypes: 'NoTax', JournalLines: journalLines },
  };
}

/** The Idempotency-Key for one office site, one day, one amount (a changed amount is a new send). */
export function rentIdempotencyKey(locationId, date, pence) {
  return `servos-hall-rent-${locationId}-${date}-${pence}`;
}

/**
 * Review 31 Dec 2026: checks or refunds that arrive after the day's rent was sent change the rent.
 * A re-send corrects it with an ADJUSTMENT journal for the difference (the first journal is never
 * edited, so what the accountant may already have reconciled stays): more rent credits Rent income
 * again, less rent debits it back. n is the adjustment's number for the day (1, 2 ...).
 * Returns the same shape as planXeroRentJournal, with diffPence (signed).
 */
export function planXeroRentAdjustment({ sentPence = 0, nowPence = 0, mapping = {}, date, siteName = '', n = 1 } = {}) {
  const diff = Math.round(Number(nowPence) || 0) - Math.round(Number(sentPence) || 0);
  const narration = `${rentNarration(siteName, date)}, adjustment ${n}`;
  if (!diff) return { send: false, diffPence: 0, pence: 0, warning: null, lines: [], payload: null, narration };
  const plan = planXeroRentJournal({ rent: { pence: Math.abs(diff) }, mapping, date, siteName });
  if (!plan.send) return { ...plan, diffPence: diff, narration };
  const sign = diff > 0 ? 1 : -1;
  const words = diff > 0 ? 'more' : 'less';
  const lines = plan.lines.map((l) => ({ ...l, amount: l.amount * sign, description: `${l.description}: ${words} after late checks or refunds` }));
  const journalLines = plan.payload.JournalLines.map((j, i) => ({ ...j, LineAmount: j.LineAmount * sign, Description: lines[i].description }));
  return { send: true, diffPence: diff, pence: Math.abs(diff), warning: null, lines, narration, payload: { ...plan.payload, Narration: narration, JournalLines: journalLines } };
}

/** What the rent journals already sent for a day add up to (postings 'rent' and 'adj<n>'). */
export function rentSentPence(postings = {}) {
  let total = 0;
  for (const [k, p] of Object.entries(postings || {})) {
    if (p?.status !== 'posted') continue;
    const v = Math.round(Number(p.pence) || 0);
    total += k === 'rent' ? v : Math.round(Number(p.diffPence) || 0);
  }
  return total;
}

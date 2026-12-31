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

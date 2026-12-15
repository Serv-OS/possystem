/**
 * stock/portionsRule.js (5.12.304): does THIS database divide a sale by the portions a recipe makes?
 *
 * The owner's rule (14 Dec 2026): a recipe's Yield is how many portions it makes, and a sale of 1 takes
 * every recipe line divided by it; the plate cost is the recipe total divided by it. The database does
 * that from 20270129a_OPS_stock_recipe_yield.sql, which the owner runs by hand, and the app may go live
 * before he has run it. On a database before it, a sale takes every line once whatever the Yield says.
 * So every screen asks this module first and follows the database it is on:
 *   - the plate cost and GP are the recipe total over the portions only once the database does that
 *     (costing.js salePortions); before it they are the whole recipe, the very thing a sale takes
 *   - the "Portions this recipe makes" box waits, read only, so nobody sets a recipe to 4 portions that
 *     every sale would then take 4 times over
 *   - a recipe import saves a dish of more than 1 portion as 1 portion (importMappers.js)
 * On live every recipe a POS product sells is 1 portion, so both rules give the same figures there.
 *
 * The answer comes from the database itself: stock_recipe_portions (new in 20270129a, open to signed in
 * logins, reads nothing) answers 4 for (4, 'each'). A database before 20270129a has no such function.
 * Until the answer is in, the old rule holds (false). A read that failed for any other reason (no
 * session yet, no network) is asked again by the next screen that asks.
 *
 *   portionsRuleLive()            true once this database divides a sale by the portions
 *   setPortionsRuleLive(v)        the probe's answer (tests set it too)
 *   onPortionsRule(fn)            subscribe; a screen re-renders when the answer comes in
 *   checkPortionsRule(client)     ask the database once for every screen; resolves to the rule
 *   portionsRuleFromAnswer(res)   the pure reading of the answer: 'live', 'old' or 'unknown'
 *   resetPortionsRule()           forget the answer (tests)
 *   PORTIONS_WAIT_WORDS           the words under a Portions box that waits
 */

import { isMissingFunctionError } from './phase0Rules.js';

export const PORTIONS_RULE_FN = 'stock_recipe_portions';

/** The words under a Portions box that waits for the database (both recipe screens). */
export const PORTIONS_WAIT_WORDS = 'Waiting for a database update. Until it runs, each sale takes every amount in full.';

let live = false;
let asked = null;
const subs = new Set();

/** True once this database divides a sale by the portions a recipe makes (20270129a has run). */
export function portionsRuleLive() {
  return live;
}

/** Set the rule and tell every subscriber when it changes. */
export function setPortionsRuleLive(v) {
  const next = v === true;
  if (next === live) return;
  live = next;
  for (const fn of [...subs]) {
    try { fn(); } catch { /* one screen's trouble never stops the others */ }
  }
}

/** Subscribe to the rule (useSyncExternalStore's shape): answers the unsubscribe. */
export function onPortionsRule(fn) {
  subs.add(fn);
  return () => { subs.delete(fn); };
}

/**
 * The answer of stock_recipe_portions(4, 'each'):
 *   'live'     it answered 4: the database divides a sale by the portions
 *   'old'      no such function (a database before 20270129a), or an answer that is not 4
 *   'unknown'  any other failure (no session yet, no network): ask again later
 */
export function portionsRuleFromAnswer(res) {
  if (res?.error) return isMissingFunctionError(res.error) ? 'old' : 'unknown';
  return Number(res?.data) === 4 ? 'live' : 'old';
}

/** Ask the database once for every screen. Resolves to portionsRuleLive() after the answer. */
export function checkPortionsRule(client) {
  if (!client || typeof client.rpc !== 'function') return Promise.resolve(live);
  if (asked) return asked;
  asked = Promise.resolve()
    .then(() => client.rpc(PORTIONS_RULE_FN, { p_qty: 4, p_unit: 'each' }))
    .then((res) => res, (e) => ({ data: null, error: e || new Error('No answer') }))
    .then((res) => {
      const a = portionsRuleFromAnswer(res);
      if (a === 'unknown') asked = null;
      else setPortionsRuleLive(a === 'live');
      return live;
    });
  return asked;
}

/** Forget the answer (tests). */
export function resetPortionsRule() {
  asked = null;
  setPortionsRuleLive(false);
}

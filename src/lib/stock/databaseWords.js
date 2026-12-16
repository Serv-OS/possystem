// src/lib/stock/databaseWords.js
//
// 5.12.315 (Peter, 16 Dec 2026: "change tick to check for everyone"): the app says check; a few refusals
// are written inside the database's own functions and still say tick. They are put in the app's words here,
// as they arrive, so no database update is needed. Whole known sentences only: an item, site or recipe
// name inside a message is never touched. When one of those functions is next changed, write check in it
// and take its line off this list.
//
// PURE, node tested (databaseWords.test.js).

const SAID = Object.freeze([
  [/^Tick sites on the Sites tab\.$/, 'Check the boxes for the sites on the Sites tab.'],
  [/^Tick at least one (site|item)\.$/, 'Check at least one $1.'],
  [/^(.* is not on at .*)\. Tick it there first\.$/, '$1. Check its box there first.'],
  [/^That tick is from an earlier day\.$/, 'That was checked off on an earlier day.'],
  [/^A site cannot be ticked and unticked at once\.$/, 'A site cannot be checked and unchecked at once.'],
  [/^(.* cannot deliver to .* yet)\. Tick (.*) on the supplier's Sites tab first\.$/, "$1. Switch $2 on in the supplier's Sites tab first."],
  [/^Tick today or yesterday only\.$/, 'Check off today or yesterday only.'],
  [/^Tick the recipe on at this site first\.$/, 'Switch the recipe on at this site first.'],
  [/(so it has no agreed prices\.) Untick Accept price changes/, '$1 Uncheck Accept price changes'],
  [/Then untick Accept price changes on the supplier/, 'Then uncheck Accept price changes on the supplier'],
]);

/** One message from the database, in the app's words. Anything not on the list comes back as it was. */
export function databaseWords(text) {
  if (typeof text !== 'string' || !/tick/i.test(text)) return text;
  return SAID.reduce((t, [from, to]) => t.replace(from, to), text);
}

/** The same error with its message in the app's words: its code, hint and details are kept. */
export function saidError(error) {
  const words = databaseWords(error?.message);
  if (!error || words === error.message) return error;
  try { error.message = words; } catch { /* a frozen error keeps the words it came with */ }
  return error;
}

/** An import check's answer: the problem on each row, in the app's words. */
export function saidProblems(data) {
  if (!data || !Array.isArray(data.rows)) return data;
  return { ...data, rows: data.rows.map((r) => (r && typeof r.problem === 'string' ? { ...r, problem: databaseWords(r.problem) } : r)) };
}

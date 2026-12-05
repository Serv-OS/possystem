// 5.12.219 (HR feedback, 5 Dec 2026): rota summary figures.
//   Per day:    headcount (people with a shift), total hours, wage cost.
//   Per person: shifts, hours and projected gross wages for the week, in a column after the last day,
//               so a manager can answer "how many hours am I working next week" before publishing.
// Every figure reads the SAME shifts and the same computedHours / computedCost as the Scheduled wage
// row, so the rows and the column always add up to the same week.

const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const r2 = (v) => Math.round(v * 100) / 100;

/** { [iso]: { headcount, hours, wage } } for each day given (days with nothing read 0). */
export function dayTotals(shifts, isoDays) {
  const out = {};
  const people = {};
  (isoDays || []).forEach((iso) => { out[iso] = { headcount: 0, hours: 0, wage: 0 }; people[iso] = new Set(); });
  (shifts || []).forEach((s) => {
    const d = out[s?.date];
    if (!d) return;
    if (s.staffId) people[s.date].add(s.staffId);
    d.hours += n(s.computedHours);
    d.wage += n(s.computedCost);
  });
  Object.keys(out).forEach((iso) => { out[iso].headcount = people[iso].size; out[iso].hours = r2(out[iso].hours); out[iso].wage = r2(out[iso].wage); });
  return out;
}

/** The whole week: { headcount (different people), hours, wage, shifts }. */
export function weekTotals(shifts, isoDays) {
  const days = new Set(isoDays || []);
  const people = new Set();
  let hours = 0; let wage = 0; let count = 0;
  (shifts || []).forEach((s) => {
    if (!days.has(s?.date)) return;
    if (s.staffId) people.add(s.staffId);
    hours += n(s.computedHours); wage += n(s.computedCost); count += 1;
  });
  return { headcount: people.size, hours: r2(hours), wage: r2(wage), shifts: count };
}

/** One person's week: { shifts, hours, wage }. */
export function personWeek(shifts, staffId, isoDays) {
  const mine = (shifts || []).filter((s) => s?.staffId === staffId);
  const { hours, wage, shifts: count } = weekTotals(mine, isoDays);
  return { shifts: count, hours, wage };
}

/** "1.5" / "8" style hours, no trailing zeros. */
export function hoursWords(h) {
  const v = r2(n(h));
  return `${Number.isInteger(v) ? v : v.toFixed(2).replace(/0$/, '')}h`;
}

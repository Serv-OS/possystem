// forecastNav.js: moving around the Purchasing > Forecast screen (v5.12.288). The screen shows one
// week; a year of forecast needs a way to get to any week in one click. Pure helpers, no data calls.

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const isYmd = (v) => YMD.test(String(v || ''));

export function addDaysYmd(ymd, n) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** The first day of the week that holds `ymd`, for a week that starts on `weekStartDow` (0 Sunday). */
export function weekStartOf(ymd, weekStartDow = 1) {
  if (!isYmd(ymd)) return null;
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay();
  const ws = Number.isInteger(Number(weekStartDow)) ? Number(weekStartDow) : 1;
  return addDaysYmd(ymd, -((dow - ws + 7) % 7));
}

/** The first day of the month `n` months from the month that holds `ymd`. */
export function monthStartYmd(ymd, n = 0) {
  const [y, m] = String(ymd).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10);
}

/** "Jan 2027" for "2027-01" or any day in that month. */
export function monthWords(ym) {
  const [y, m] = String(ym || '').split('-').map(Number);
  if (!y || !m || m < 1 || m > 12) return '';
  return `${MONTHS[m - 1]} ${y}`;
}

/**
 * A day → amount map rolled up by month, oldest first:
 * [{ ym, label, days, total, firstDay }]. `days` counts the days that hold a forecast (a closed day
 * at 0 counts: it was set). `firstDay` is the first day of the month with a forecast, where a
 * click lands.
 */
export function forecastMonths(byDay) {
  const out = new Map();
  for (const day of Object.keys(byDay || {}).sort()) {
    if (!isYmd(day)) continue;
    const amount = Number(byDay[day]);
    if (!Number.isFinite(amount)) continue;
    const ym = day.slice(0, 7);
    const row = out.get(ym) || { ym, label: monthWords(ym), days: 0, total: 0, firstDay: day };
    row.days += 1;
    row.total = Math.round((row.total + amount) * 100) / 100;
    out.set(ym, row);
  }
  return [...out.values()];
}

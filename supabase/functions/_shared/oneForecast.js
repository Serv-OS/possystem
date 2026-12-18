/**
 * _shared/oneForecast.js: ONE forecast everywhere (20270205a, 5.12.322). Pure: no imports. The browser
 * and the edge functions both import it; Node's test runner loads it.
 *
 * Peter, 18 Dec 2026, Coffee Boy Barnsley: "there is 2 opposing forecasts in the system". The rota's AI
 * figure came from sales WITH VAT, the Forecast page's from net sales, the stock plan used a plain
 * average, and a site with no forecast set showed none on the Owner and Manager apps.
 *
 * The rule now: the forecast for a day is the saved one, else the AI one. Both are net sales (no VAT),
 * from the site's own sales day totals, worked out once in the database (forecast_days: forecast__ai is
 * suggestForecast word for word). Every screen reads that answer through these helpers.
 *
 * A forecast_days answer: { location_id, today, days: [{ day, forecast, source, saved, ai, samples,
 * actual, reason, reason_note, edited_by_name }] }. source: 'saved' | 'ai' | 'none'.
 */

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

/** { 'YYYY-MM-DD': { forecast, source, saved, ai, samples, actual, reason, reason_note, edited_by_name } } */
export function forecastDayMap(answer) {
  const out = {};
  for (const d of Array.isArray(answer?.days) ? answer.days : []) {
    const day = String(d?.day ?? '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
    const saved = num(d.saved), ai = num(d.ai);
    const forecast = saved ?? ai;
    out[day] = {
      forecast, source: saved != null ? 'saved' : ai != null ? 'ai' : 'none', saved, ai,
      samples: num(d.samples), actual: num(d.actual),
      reason: d.reason || null, reason_note: d.reason_note || null, edited_by_name: d.edited_by_name || null,
    };
  }
  return out;
}

/** The AI figures in suggestForecast's own shape, { iso: { amount, samples } }, so a screen can swap one for the other. */
export function aiSuggestions(answer) {
  const out = {};
  for (const [day, d] of Object.entries(forecastDayMap(answer))) if (d.ai != null) out[day] = { amount: d.ai, samples: d.samples ?? 0 };
  return out;
}

/** Actual net sales by day, { iso: amount }, for days up to today that have any. */
export function actualByDay(answer) {
  const out = {};
  for (const [day, d] of Object.entries(forecastDayMap(answer))) if (d.actual != null) out[day] = d.actual;
  return out;
}

/**
 * The forecast of each day from a map of saved figures and one site's forecast_days answer:
 * { amounts: { iso: n }, ai: { iso: true } }. A saved figure always wins (the saved map is the
 * truth the screen already read); a day with none takes the AI figure; a day with neither is left out.
 */
export function fillForecast(saved = {}, answer = null) {
  const amounts = {}, ai = {};
  for (const [day, v] of Object.entries(saved || {})) { const n = num(v); if (n != null) amounts[day] = n; }
  for (const [day, d] of Object.entries(forecastDayMap(answer))) {
    if (amounts[day] != null || d.ai == null) continue;
    amounts[day] = d.ai; ai[day] = true;
  }
  return { amounts, ai };
}

/** The word in front of an AI figure on every screen: "AI £1,210". */
export const AI_WORD = 'AI';

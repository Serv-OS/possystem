/**
 * stock/prepPlan.js: the prep plan for the next 7 days on the Prep list (v5.12.293, the stock
 * forecast flow steps 4 and 5). Pure shaping of stock_prep_plan's answer and the words the screen
 * shows; no React, no data calls, so node --test drives every line (prepPlan.test.js).
 *
 *   plan = { business_day, from, ahead, today_share, days: [{ k, day, dow, amount, source }], basis,
 *            rows: [{ recipe_id, site_recipe_id, output_item_id, name, unit, on_hand, batch,
 *                     lead_days, keeps_days, prep_days, need: [], make: [], suggested: [], short: [],
 *                     changed: { k: { qty, by_name, at } }, runs_out_k, runs_out, first_ready_k,
 *                     late, done_qty, ticks }] }
 *   Every amount is in the made item's base unit. A batch is the recipe's yield in that unit.
 *
 * A number is always shown in the unit a person says out loud, with the unit next to it: batches
 * first ('2 batches'), and how many that is ('288 each') beside it.
 */

import { unitWord } from './forecastPlan.js';

const num = (v, fallback = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
};
const list = (v) => (Array.isArray(v) ? v : []);

const DAY_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** The days of the week in the order a rota shows them, Monday first: [{ dow, label }]. */
export const WEEK_DAYS = Object.freeze([1, 2, 3, 4, 5, 6, 0].map((dow) => Object.freeze({ dow, label: DAY_SHORT[dow] })));

/** 237, 1.6, 0.4, 1,297: whole where it is whole, one decimal under 100, none over. */
export function amountText(q) {
  const v = num(q);
  const r = Math.abs(v) >= 100 ? Math.round(v) : Math.round(v * 10) / 10;
  return r.toLocaleString('en-GB', { maximumFractionDigits: 1 });
}

/** stock_prep_plan's answer with every figure a number: { businessDay, days, rows }. */
export function planFromServer(data) {
  // ahead: how many days after today the plan starts (0 = it starts today; v5.12.294). rel is a
  // day's distance from today, so 'today' and 'tomorrow' are only ever said about those days.
  const ahead = Math.max(0, Math.round(num(data?.ahead)));
  const days = list(data?.days).map((d) => ({ k: num(d?.k), rel: num(d?.k) + ahead, day: String(d?.day || '').slice(0, 10), dow: num(d?.dow), amount: num(d?.amount), source: d?.source || 'none' }))
    .sort((a, b) => a.k - b.k);
  const n = days.length;
  const arr = (v) => Array.from({ length: n }, (_, i) => num(list(v)[i]));
  const rows = list(data?.rows).map((r) => {
    const changed = {};
    for (const [k, c] of Object.entries(r?.changed || {})) {
      if (Number(k) < n) changed[Number(k)] = { qty: num(c?.qty), byName: c?.by_name || '', at: c?.at || null };
    }
    const batch = num(r?.batch);
    return {
      recipeId: r?.recipe_id ?? null, outputItemId: r?.output_item_id ?? null, name: r?.name || '', unit: unitWord(r?.unit),
      onHand: num(r?.on_hand), batch: batch > 0 ? batch : null,
      leadDays: num(r?.lead_days), keepsDays: r?.keeps_days == null ? null : num(r.keeps_days),
      prepDays: Array.isArray(r?.prep_days) && r.prep_days.length ? r.prep_days.map(Number) : null,
      need: arr(r?.need), make: arr(r?.make), suggested: arr(r?.suggested), short: arr(r?.short), changed,
      runsOutK: r?.runs_out_k == null ? null : num(r.runs_out_k), runsOut: r?.runs_out || null,
      firstReadyK: r?.first_ready_k == null ? null : num(r.first_ready_k), late: !!r?.late,
      doneQty: num(r?.done_qty),
      // 5.12.308, the Prep page (20270130a). null on a database before it: the page then hides the par
      // and forecast boxes and works from need and make alone.
      siteRecipeId: r?.site_recipe_id ?? null,
      baseUnit: r?.unit || null,
      useForecast: r?.use_forecast == null ? null : r.use_forecast !== false,
      par: Array.isArray(r?.par) && r.par.length === 7 ? r.par.map((v) => num(v)) : null,
      needFrom: Array.from({ length: n }, (_, i) => (list(r?.need_from)[i] === 'forecast' || list(r?.need_from)[i] === 'par' ? list(r.need_from)[i] : null)),
      scheduled: arr(r?.scheduled), planned: arr(r?.planned),
      ticks: list(r?.ticks).map((t) => ({ id: t?.id ?? null, qty: num(t?.qty), by_name: t?.by_name || '', at: t?.at || null })),
    };
  });
  // items (20270130a): every item the site makes in batches, for + Add a line. null before that file.
  const items = Array.isArray(data?.items)
    ? data.items.map((x) => ({ recipeId: x?.recipe_id ?? null, siteRecipeId: x?.site_recipe_id ?? null, outputItemId: x?.output_item_id ?? null,
      name: x?.name || '', unit: unitWord(x?.unit), baseUnit: x?.unit || null, batch: num(x?.batch) > 0 ? num(x.batch) : null }))
    : null;
  return { businessDay: data?.business_day || null, from: data?.from || data?.business_day || null, ahead, days, rows, items, pageReady: items !== null };
}

/** True when the item is made in batches bigger than one of its unit (a batch of 144, of 10 l). */
export const hasBatch = (row) => num(row?.batch) > 1;

/** '288 each', '10 l': the amount in the item's own unit, the unit beside the number. */
export function unitsWords(qty, row) {
  return `${amountText(qty)}${row?.unit ? ` ${row.unit}` : ''}`;
}

/** '2 batches', '1 batch', '2.5 batches'; '' for an item with no batch size. */
export function batchWords(qty, row) {
  if (!hasBatch(row)) return '';
  const b = Math.round((num(qty) / row.batch) * 100) / 100;
  return `${b.toLocaleString('en-GB', { maximumFractionDigits: 2 })} ${b === 1 ? 'batch' : 'batches'}`;
}

/**
 * What to make, the way a kitchen says it: { main, sub }. '2 batches' with '288 each' under it;
 * just '37 each' for an item with no batch size; { main: '', sub: '' } when there is nothing to make.
 */
export function makeParts(qty, row) {
  if (!(num(qty) > 0)) return { main: '', sub: '' };
  if (!hasBatch(row)) return { main: unitsWords(qty, row), sub: '' };
  return { main: batchWords(qty, row), sub: unitsWords(qty, row) };
}

/**
 * 'today', 'tomorrow', then 'Fri 18 Dec', for a day of the plan by its k. k may run past the days
 * shown (a batch ready next week): the date is counted on from the first day.
 */
export function dayName(k, days) {
  const first = list(days)[0];
  if (!first || !/^\d{4}-\d{2}-\d{2}$/.test(first.day)) return k === 0 ? 'today' : k === 1 ? 'tomorrow' : `in ${k} days`;
  const rel = k - first.k + num(first.rel, first.k);
  if (rel === 0) return 'today';
  if (rel === 1) return 'tomorrow';
  const [y, m, dd] = first.day.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, dd + (k - first.k)));
  return dayHead({ day: dt.toISOString().slice(0, 10) });
}

/** A column head for a day of the plan: 'Sat 12 Dec'. */
export function dayHead(d) {
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d.day)) return '';
  const [y, m, dd] = d.day.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, dd));
  return `${DAY_SHORT[dt.getUTCDay()]} ${dd} ${dt.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' })}`;
}

/** The days the plan still falls short on, as their k: [0, 1, 2]. */
export const shortDays = (row) => list(row?.short).map((q, k) => (q > 0.0001 ? k : -1)).filter((k) => k >= 0);

/**
 * The red line under an item, or '' when it is fine:
 *   'Runs out today. A new batch cannot be ready until Tue 15 Dec.'   (made ahead, started too late)
 *   'Short on Wed 16 Dec: it does not keep long enough between prep days.'
 */
export function warnWords(row, days) {
  const sd = shortDays(row);
  if (!sd.length) return '';
  const first = sd[0];
  if (row.late || (row.firstReadyK != null && first < row.firstReadyK)) {
    const out = row.runsOutK == null ? first : row.runsOutK;
    const ready = row.firstReadyK == null ? '' : ` A new batch cannot be ready until ${dayName(row.firstReadyK, days)}.`;
    return `Runs out ${dayName(out, days)}.${ready}`;
  }
  if (row.keepsDays != null) return `Short ${shortOn(first, days)}: it does not keep long enough between prep days.`;
  return `Short ${shortOn(first, days)}. Make more on an earlier day.`;
}
/** A day inside a sentence: 'today', 'tomorrow', 'on Fri 18 Dec'. */
export function onDay(k, days) {
  const name = dayName(k, days);
  return name === 'today' || name === 'tomorrow' ? name : `on ${name}`;
}
const shortOn = onDay;

/** True when the plan looks ahead: it starts on a later day than today. */
export const isAhead = (plan) => num(plan?.ahead) > 0;

/** True when a person may set an amount for that day: the database takes today and the 13 days after. */
export const canChange = (d) => num(d?.rel, 99) <= 13;

/** 'Lasts until Fri 18 Dec' for what is on hand now, '' when it lasts the whole look ahead or there is none to speak of. */
export function lastsWords(row, days) {
  if (row?.runsOutK == null) return '';
  return `Runs out ${dayName(row.runsOutK, days)}`;
}

/** How this site preps the item, in one line: 'Made 2 days ahead. Keeps 3 days. Prep days Mon, Thu.' */
export function ruleWords(row) {
  const parts = [];
  parts.push(row?.leadDays > 0 ? `Made ${row.leadDays} ${row.leadDays === 1 ? 'day' : 'days'} ahead` : 'Made the same day');
  if (row?.keepsDays != null) parts.push(`Keeps ${row.keepsDays} ${row.keepsDays === 1 ? 'day' : 'days'}`);
  parts.push(row?.prepDays ? `Prep days ${WEEK_DAYS.filter((d) => row.prepDays.includes(d.dow)).map((d) => d.label).join(', ')}` : 'Any day');
  return `${parts.join('. ')}.`;
}

/** For an item made ahead: 'for Fri 18 Dec' (the day a batch made on day k is ready). '' when made the same day. */
export function readyWords(k, row, days) {
  if (!(row?.leadDays > 0)) return '';
  const r = k + row.leadDays;
  return `for ${dayName(r, days)}`;
}

/** 'Changed by Jane Tester' for a day a person set, '' otherwise. */
export function changedWords(row, k) {
  const c = row?.changed?.[k];
  if (!c) return '';
  return c.byName ? `Changed by ${c.byName}` : 'Changed by hand';
}

/**
 * The amount box of the change sheet: a kitchen types batches when the item has a batch size, else
 * the item's unit. boxValue gives the text the box starts with; boxToQty turns what was typed back
 * into the base unit, or null when it is not a number of 0 or more.
 */
export function boxValue(qty, row) {
  const v = hasBatch(row) ? num(qty) / row.batch : num(qty);
  return String(Math.round(v * 100) / 100);
}
export function boxToQty(typed, row) {
  const t = String(typed ?? '').trim().replace(',', '.');
  if (t === '' || !/^\d*\.?\d+$/.test(t)) return null;
  const v = Number(t);
  if (!Number.isFinite(v) || v < 0) return null;
  return Math.round((hasBatch(row) ? v * row.batch : v) * 10000) / 10000;
}
export const boxUnit = (row) => (hasBatch(row) ? 'batches' : (row?.unit || ''));

/** The plan's rows in the order a kitchen needs them: trouble first, then the most to make today, then by name. */
export function sortRows(rows) {
  return [...list(rows)].sort((a, b) => (shortDays(b).length > 0) - (shortDays(a).length > 0)
    || (b.make[0] || 0) / (b.batch || 1) - (a.make[0] || 0) / (a.batch || 1)
    || String(a.name).localeCompare(String(b.name), 'en-GB', { numeric: true, sensitivity: 'base' }));
}

/** The rows whose name holds every word typed, in any order and case; all of them when nothing is typed. */
export function findRows(rows, typed) {
  const words = String(typed || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return list(rows);
  return list(rows).filter((r) => { const n = String(r.name || '').toLowerCase(); return words.every((w) => n.includes(w)); });
}

/**
 * Today's line of the plan in the shape the Prep list's Done tick already works with
 * (lib/stock/prepList.js: remaining, rowState, defaultTickQty, tickWords).
 */
export function todayRow(row) {
  return {
    recipe_id: row.recipeId, output_item_id: row.outputItemId, name: row.name, unit: row.unit,
    on_hand: row.onHand, expected: row.need[0] || 0, scheduled: 0, planned: 0, make: row.make[0] || 0,
    done_qty: row.doneQty, ticks: row.ticks, horizon: null,
  };
}

/** The prep days a rule sheet sends: null for any day (none picked, or all seven), else the picked days in order. */
export function prepDaysToSave(picked) {
  const set = [...new Set(list(picked).map(Number).filter((d) => d >= 0 && d <= 6))].sort((a, b) => a - b);
  return set.length === 0 || set.length === 7 ? null : set;
}

/** Days made ahead from the box: a whole number 0 to 14, or null when it is not one. */
export function leadDaysToSave(typed) {
  const t = String(typed ?? '').trim();
  if (t === '') return 0;
  if (!/^\d+$/.test(t)) return null;
  const v = Number(t);
  return v >= 0 && v <= 14 ? v : null;
}


// ── The Prep page (5.12.308, Peter 16 Dec 2026: the forecast always wins, top ups in whole batches) ──

/** '1 batch' for an item made in batches, else '10 l': an amount said the way a kitchen cooks it. */
export function cookWords(qty, row) {
  return hasBatch(row) ? batchWords(qty, row) : unitsWords(qty, row);
}

/**
 * Why a line says what it says, for the From column: 'Set by Sam Tester', or the parts that make it:
 * '1 batch scheduled, 1 batch top up (forecast)', '1 batch top up (prep par 15 l)', '2 batches planned by hand'.
 * '' when there is nothing to make that day.
 */
export function fromWords(row, k) {
  const make = num(row?.make?.[k]);
  const c = row?.changed?.[k];
  if (c) return c.byName ? `Set by ${c.byName}` : 'Set by hand';
  if (!(make > 0.0001)) return '';
  // a database before 20270130a does not say which part is the schedule
  if (row?.useForecast == null) return 'Fixed schedule and the forecast';
  const sched = num(row?.scheduled?.[k]);
  const planned = num(row?.planned?.[k]);
  const top = Math.max(0, Math.round((make - sched - planned) * 10000) / 10000);
  const parts = [];
  if (sched > 0.0001) parts.push(`${cookWords(sched, row)} scheduled`);
  if (planned > 0.0001) parts.push(`${cookWords(planned, row)} planned by hand`);
  if (top > 0.0001) {
    // the day the top up is for: the day it is ready, else the first day after with a need
    const from = list(row?.needFrom);
    const ready = k + num(row?.leadDays);
    let src = from[ready] || null;
    for (let j = ready; !src && j < from.length; j++) src = from[j] || null;
    const why = src === 'par' && row?.par ? 'prep par' : 'forecast';
    parts.push(`${cookWords(top, row)} top up (${why})`);
  }
  return parts.join(', ');
}

/** The rows with something to make on day k (or a person's own amount, even 0), trouble first. */
export function dayRows(rows, k) {
  return sortRows(list(rows).filter((r) => num(r?.make?.[k]) > 0.0001 || r?.changed?.[k] || num(r?.short?.[k]) > 0.0001 || (k === 0 && num(r?.doneQty) > 0)))
    .sort((a, b) => num(b?.make?.[k]) / (b?.batch || 1) - num(a?.make?.[k]) / (a?.batch || 1)
      || String(a.name).localeCompare(String(b.name), 'en-GB', { numeric: true, sensitivity: 'base' }));
}

/** The items + Add a line offers for day k: every item made here in batches without an amount that day. */
export function addableItems(plan, k) {
  const shown = new Set(dayRows(plan?.rows, k).map((r) => r.recipeId));
  return list(plan?.items).filter((x) => x.recipeId && !shown.has(x.recipeId))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'en-GB', { numeric: true, sensitivity: 'base' }));
}

/** The prep par boxes, Monday first, from a row's par (Sunday first): ['', '15', ...]. */
export function parBoxes(par) {
  return WEEK_DAYS.map((d) => (par && num(par[d.dow]) > 0 ? String(num(par[d.dow])) : ''));
}

/** The prep par to save from the boxes (Monday first): 7 numbers Sunday first, 0 for none; null when a box is not a number of 0 or more. */
export function parToSave(boxes) {
  const out = [0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < WEEK_DAYS.length; i++) {
    const t = String(list(boxes)[i] ?? '').trim().replace(',', '.');
    if (t === '') continue;
    if (!/^\d*\.?\d+$/.test(t)) return null;
    out[WEEK_DAYS[i].dow] = Number(t);
  }
  return out;
}

/** The prep par in one line: 'Prep par Fri 15 l, Sat 20 l.' or ''. */
export function parWords(row) {
  if (!row?.par) return '';
  const on = WEEK_DAYS.filter((d) => num(row.par[d.dow]) > 0).map((d) => `${d.label} ${unitsWords(row.par[d.dow], row)}`);
  return on.length ? `Prep par ${on.join(', ')}.` : '';
}

/**
 * Today's line once something is made (review, 16 Dec 2026): { left, made, words }. left is the day's
 * amount less what was made today (the prep ticks, or a mark this page made itself that the server has
 * not shown yet: localMade); words: 'Made 30 l by Sam Tester' or '' when nothing is made yet.
 */
export function madeToday(row, localMade = 0) {
  const made = Math.max(num(row?.doneQty), num(localMade));
  const left = Math.max(0, Math.round((num(row?.make?.[0]) - made) * 10000) / 10000);
  if (!(made > 0)) return { left, made: 0, words: '' };
  const names = [...new Set(list(row?.ticks).map((t) => t?.by_name).filter(Boolean))];
  return { left, made, words: `Made ${unitsWords(made, row)}${names.length ? ` by ${names.join(', ')}` : ''}` };
}

/**
 * A fixed schedule line as the Settings sheet shows it and as it is saved (review, 16 Dec 2026): saved
 * in the item's own base unit, so the plan counts it right before and after 20270130a (the older plan
 * added '1 batch' as 1 l). typed is in batches for an item made in batches.
 */
export function schedShown(s, row) {
  const u = String(s?.unit || '').trim().toLowerCase();
  const base = String(row?.baseUnit || row?.unit || '').trim().toLowerCase();
  if (hasBatch(row) && (u === 'batch' || u === 'batches')) return { typed: s?.qty == null ? '' : String(s.qty), unit: 'batches', convert: true };
  if (hasBatch(row) && u === base) return { typed: s?.qty == null ? '' : String(Math.round((num(s.qty) / row.batch) * 100) / 100), unit: 'batches', convert: true };
  return { typed: s?.qty == null ? '' : String(s.qty), unit: s?.unit || row?.unit || '', convert: false };
}
/** { qty, unit } to save for a schedule line: batches turned into the base unit; any other unit kept. null when not a number above 0. */
export function schedToSave(typed, shown, row) {
  const t = String(typed ?? '').trim().replace(',', '.');
  if (!/^\d*\.?\d+$/.test(t) || !(Number(t) > 0)) return null;
  if (shown?.convert && hasBatch(row)) return { qty: Math.round(Number(t) * row.batch * 10000) / 10000, unit: row.baseUnit || row.unit };
  return { qty: Number(t), unit: shown?.unit || row?.baseUnit || row?.unit || '' };
}

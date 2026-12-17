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
import { activeUsWords } from '../venueWords.js';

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
      // 5.12.308, the Prep page (20270130a). Today's make is what is LEFT. made: what the day's done batches
      // put on the shelf and who made them. unreadable: cooks waiting in a unit that cannot be read.
      made: { qty: num(r?.made?.qty), batches: list(r?.made?.batches).map((b) => ({ id: b?.id ?? null, qty: num(b?.qty), byName: b?.by_name || '', at: b?.at || null })) },
      unreadable: list(r?.unreadable).map((u) => ({ scheduleId: u?.schedule_id ?? null, name: u?.name || '', qty: num(u?.qty), unit: u?.unit || '' })),
      siteRecipeId: r?.site_recipe_id ?? null,
      baseUnit: r?.unit || null,
      useForecast: r?.use_forecast == null ? null : r.use_forecast !== false,
      par: Array.isArray(r?.par) && r.par.length === 7 ? r.par.map((v) => num(v)) : null,
      needFrom: Array.from({ length: n }, (_, i) => (list(r?.need_from)[i] === 'forecast' || list(r?.need_from)[i] === 'par' ? list(r.need_from)[i] : null)),
      scheduled: arr(r?.scheduled), planned: arr(r?.planned),
      // 5.12.316 (20270201a): why each day's top up is there: the days it is for, the prep par, the dishes forecast
      why: Object.fromEntries(Object.entries(r?.why || {}).filter(([k]) => Number(k) < n).map(([k, w]) => [Number(k), {
        fcFrom: num(w?.fc_from, Number(k)), fcTo: num(w?.fc_to, Number(k)), parFrom: num(w?.par_from, Number(k)), parTo: num(w?.par_to, Number(k)),
        par: num(w?.par), forecast: num(w?.forecast), more: num(w?.more),
        dishes: list(w?.dishes).map((d) => ({ name: d?.name || '', n: num(d?.n) })).filter((d) => d.name && d.n > 0),
      }])),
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
export function dayHead(d, opts = {}) {
  if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(d.day)) return '';
  const [y, m, dd] = d.day.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, dd));
  const month = dt.toLocaleDateString('en-GB', { month: 'short', timeZone: 'UTC' });
  const year = opts.year ? ` ${y}` : '';
  // a US venue reads the month first: 'Fri Dec 18'
  return activeUsWords() ? `${DAY_SHORT[dt.getUTCDay()]} ${month} ${dd}${year && `,${year}`}` : `${DAY_SHORT[dt.getUTCDay()]} ${dd} ${month}${year}`;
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

/** 'Mon to Sat', 'Mon, Thu', 'Mon to Wed, Sat': picked weekdays, runs of three or more said as a run. */
export function weekdayRuns(dows) {
  const at = WEEK_DAYS.map((d, i) => (list(dows).includes(d.dow) ? i : -1)).filter((i) => i >= 0);
  const out = [];
  for (let i = 0; i < at.length;) {
    let j = i;
    while (j + 1 < at.length && at[j + 1] === at[j] + 1) j++;
    if (j - i >= 2) out.push(`${WEEK_DAYS[at[i]].label} to ${WEEK_DAYS[at[j]].label}`);
    else for (let x = i; x <= j; x++) out.push(WEEK_DAYS[at[x]].label);
    i = j + 1;
  }
  return out.join(', ');
}

/**
 * The quiet line under an item on the Prep page: only what is special about it (5.12.316), so a plain item
 * says one short thing. 'Made 1 day ahead · Keeps 3 days · Prepped Mon to Sat · Forecast off'.
 */
export function factWords(row) {
  const out = [];
  if (row?.leadDays > 0) out.push(`Made ${row.leadDays} ${row.leadDays === 1 ? 'day' : 'days'} ahead`);
  if (row?.keepsDays != null) out.push(`Keeps ${row.keepsDays} ${row.keepsDays === 1 ? 'day' : 'days'}`);
  if (row?.prepDays) out.push(`Prepped ${weekdayRuns(row.prepDays)}`);
  if (row?.useForecast === false) out.push('Forecast off');
  return out.join(' \u00b7 ');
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

/** '20 Lasagne', '55 Lasagne, 12 Pizza and 2 more': the dishes a top up is for, the biggest takers first. */
export function dishWords(why) {
  const said = list(why?.dishes).map((d) => `${Math.max(1, Math.round(d.n)).toLocaleString('en-GB')} ${d.name}`);
  if (!said.length) return '';
  return why.more > 0 ? `${said.join(', ')} and ${why.more} more` : said.join(', ');
}

/** 'Fri', 'Fri to Sun', 'today to Thu': the days from a to b; '' when that is only the very day k it is made. */
export function forDays(a, b, k, days) {
  if (a === k && b === k) return '';
  const name = (j) => {
    const d = list(days).find((x) => x.k === j);
    if (d && num(d.rel, 1) === 0) return 'today';
    return DAY_SHORT[d ? d.dow : (num(list(days)[0]?.dow) + j) % 7];
  };
  return a === b ? name(a) : `${name(a)} to ${name(b)}`;
}

/**
 * Why a line says what it says, as the parts that make it (5.12.316): [{ amount, what, why }].
 *   { amount: '1 batch', what: 'Fixed schedule' }
 *   { amount: '1 batch', what: 'Top up', why: 'Forecast Fri to Sun: 55 Lasagne, 12 Pizza and 2 more' }
 *   { amount: '1 batch', what: 'Top up', why: 'Prep par 15 l' }
 *   { what: 'Set by Sam Tester' }   { what: 'Added by Sam Tester' } (nothing was planned that day)
 * [] when there is nothing to make that day. Before 20270201a a top up says only Forecast or Prep par.
 */
export function fromParts(row, k, days = []) {
  const make = num(row?.make?.[k]);
  const c = row?.changed?.[k];
  if (c) {
    // today's suggested amount is what is LEFT, so once some is made nobody can say it was added: 'Set by' then
    const added = !(num(row?.suggested?.[k]) > 0.0001) && c.qty > 0 && !(k === 0 && num(row?.made?.qty) > 0);
    return [{ amount: '', what: added ? (c.byName ? `Added by ${c.byName}` : 'Added by hand') : (c.byName ? `Set by ${c.byName}` : 'Set by hand'), why: '' }];
  }
  if (!(make > 0.0001)) return [];
  // a database before 20270130a does not say which part is the schedule
  if (row?.useForecast == null) return [{ amount: '', what: 'Fixed schedule and the forecast', why: '' }];
  const sched = num(row?.scheduled?.[k]);
  const planned = num(row?.planned?.[k]);
  const top = Math.max(0, Math.round((make - sched - planned) * 10000) / 10000);
  const parts = [];
  if (sched > 0.0001) parts.push({ amount: cookWords(sched, row), what: 'Fixed schedule', why: '' });
  if (planned > 0.0001) parts.push({ amount: cookWords(planned, row), what: 'Planned by hand', why: '' });
  if (top > 0.0001) parts.push({ amount: cookWords(top, row), what: 'Top up', why: topUpWhy(row, k, days) });
  return parts;
}

function topUpWhy(row, k, days) {
  const w = row?.why?.[k];
  if (!w) {
    // the day the top up is for: the day it is ready, else the first day after with a need
    const from = list(row?.needFrom);
    const ready = k + num(row?.leadDays);
    let src = from[ready] || null;
    for (let j = ready; !src && j < from.length; j++) src = from[j] || null;
    return src === 'par' && row?.par ? 'Prep par' : 'Forecast';
  }
  const said = [];
  if (w.forecast > 0) {
    const on = forDays(w.fcFrom, w.fcTo, k, days);
    said.push(`Forecast${on ? ` ${on}` : ''}: ${dishWords(w) || unitsWords(w.forecast, row)}`);
  }
  if (w.par > 0) {
    const on = forDays(w.parFrom, w.parTo, k, days);
    said.push(`Prep par ${on ? `${on}: ` : ''}${unitsWords(w.par, row)}`);
  }
  return said.join('. ') || 'Forecast';
}

/** The same in one line, for a screen reader and the Manager app: '1 batch fixed schedule, 1 batch top up (Forecast: 20 Lasagne)'. */
export function fromWords(row, k, days = []) {
  return fromParts(row, k, days).map((p) => (p.amount ? `${p.amount} ${p.what[0].toLowerCase()}${p.what.slice(1)}${p.why ? ` (${p.why})` : ''}` : p.what)).join(', ');
}

/** The rows with something to make on day k (or a person's own amount, even 0), trouble first. */
export function dayRows(rows, k) {
  return sortRows(list(rows).filter((r) => num(r?.make?.[k]) > 0.0001 || r?.changed?.[k] || num(r?.short?.[k]) > 0.0001 || (k === 0 && (num(r?.made?.qty) > 0 || list(r?.unreadable).length > 0))))
    // by the whole day's amount, so a line does not move when it is made
    .sort((a, b) => wholeDay(b, k) / (b?.batch || 1) - wholeDay(a, k) / (a?.batch || 1)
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

/**
 * Today's line: { left, made, words }. left is what is still to make (the plan's own figure); words:
 * 'Made 30 l by Sam Tester, Alex Tester' from the done batches, '' when nothing is made yet.
 */
export function madeToday(row) {
  const left = Math.max(0, num(row?.make?.[0]));
  const made = num(row?.made?.qty);
  if (!(made > 0)) return { left, made: 0, words: '' };
  const names = [...new Set(list(row?.made?.batches).map((b) => b.byName).filter(Boolean))];
  return { left, made, words: `Made ${unitsWords(made, row)}${names.length ? ` by ${names.join(', ')}` : ''}` };
}

/** A person's amount for the whole of today, what the box opens with: what they set, else what is left and made. */
export const wholeDay = (row, k) => (row?.changed?.[k] ? num(row.changed[k].qty) : num(row?.make?.[k]) + (k === 0 ? num(row?.made?.qty) : 0));

/**
 * The cooks waiting in a unit that cannot be read, by name, or '':
 *   'Tub cook (3 tub) is not counted here: tub is not a unit Bolognese is measured in. Fix the unit on the
 *   prep schedule in Back Office for the next cook.'
 */
export function unreadableWords(row) {
  const u = list(row?.unreadable);
  if (!u.length) return '';
  const units = [...new Set(u.map((x) => x.unit || 'no unit'))].join(' and ');
  return `${u.map((x) => `${x.name || 'A cook'} (${amountText(x.qty)} ${x.unit || 'no unit'})`).join(', ')} ${u.length === 1 ? 'is' : 'are'} not counted here: ${units} is not a unit ${row.name} is measured in. Fix the unit on the prep schedule in Back Office for the next cook.`;
}

// ── The Made checks (5.12.316) ──

/**
 * What a check on a line may still record, after the list has reloaded: { recipeId: { on, typed, seen } } with only
 * the checks whose line nobody has touched since. seen is what was made when the person checked it: if a colleague
 * has recorded some (or all) of it since, the check goes, so the same batch is never made twice. `dropped` names
 * them, to be said on screen.
 */
export function keepChecks(made, rows) {
  const keep = {}; const dropped = [];
  for (const [id, m] of Object.entries(made || {})) {
    if (!m?.on) continue;
    const row = list(rows).find((r) => r.recipeId === id);
    if (row && Math.abs(num(row.made?.qty) - num(m.seen)) < 0.0001 && madeToday(row).left > 0.0001) keep[id] = m;
    else if (row) dropped.push(row.name);
  }
  return { keep, dropped };
}

/** How much a checked line records: what the person typed, else what is left now (a changed Make is followed). */
export function checkedQty(m, row) {
  return m?.typed == null || m.typed === '' ? madeToday(row).left : boxToQty(m.typed, row);
}

// ── Following the recipe (5.12.317) ──

/**
 * What the kitchen is making when it opens the steps of a line: { recipeId, title, making, times }. The
 * amounts are for what is left to make on that day (or the amount typed beside Made); when nothing is left,
 * for one batch. times is how many times the recipe, so every ingredient is that many times its line, and
 * null when the recipe does not say what it makes (the screen then says the amounts are for one recipe).
 */
export function followingOf(row, k = 0, checked = null) {
  const typed = k === 0 && checked?.on ? checkedQty(checked, row) : null;
  const left = k === 0 ? madeToday(row).left : num(row?.make?.[k]);
  const qty = typed > 0 ? typed : left > 0.0001 ? left : (row?.batch || 0);
  const parts = qty > 0 ? makeParts(qty, row) : { main: '', sub: '' };
  return {
    recipeId: row?.recipeId ?? null, title: row?.name || '',
    making: [parts.main, parts.sub].filter(Boolean).join(', '),
    // what one recipe makes, even one of its unit (6 kg of a 1 kg recipe is 6 times); null: it does not say
    times: row?.batch > 0 ? (qty > 0 ? qty / row.batch : 1) : (qty > 0 ? null : 1),
  };
}

// ── A day already passed (5.12.316, 20270201a stock_prep_past): what was made, to read ──

/** The server's past day as rows: what was made and by whom, what was planned and never recorded, what somebody set. */
export function pastFromServer(data) {
  const rows = list(data?.rows).map((r) => ({
    itemId: r?.output_item_id ?? null, name: r?.name || '', unit: unitWord(r?.unit), batch: num(r?.batch) > 0 ? num(r.batch) : null,
    made: num(r?.made?.qty),
    batches: list(r?.made?.batches).map((b) => ({ id: b?.id ?? null, qty: num(b?.qty), byName: b?.by_name || '', at: b?.at || null, day: b?.day ? String(b.day).slice(0, 10) : null })),
    notMade: list(r?.not_made).map((x) => ({ name: x?.name || '', qty: num(x?.qty), unit: x?.unit || '' })),
    set: r?.changed ? { qty: num(r.changed.qty), byName: r.changed.by_name || '' } : null,
  }));
  return { businessDay: data?.business_day || null, day: data?.day || null, tz: data?.tz || null, rows };
}

/** '1 batch', '2 batches', '6 l': an amount as the batch itself holds it. */
export function plannedWords(x) {
  const u = String(x?.unit || '').toLowerCase();
  if (u === 'batch' || u === 'batches') return `${amountText(x.qty)} ${num(x.qty) === 1 ? 'batch' : 'batches'}`;
  return `${amountText(x.qty)}${x?.unit ? ` ${unitWord(x.unit)}` : ''}`;
}

/** The day in one line: '3 items made. 1 planned and not recorded.' '' when nothing happened. */
export function pastSummary(past) {
  const made = list(past?.rows).filter((r) => r.made > 0).length;
  const not = list(past?.rows).filter((r) => r.notMade.length > 0).length;
  const out = [];
  if (made) out.push(`${made} ${made === 1 ? 'item' : 'items'} made.`);
  if (not) out.push(`${not} ${not === 1 ? 'item' : 'items'} planned and not recorded.`);
  return out.join(' ');
}

/** Add n days to a 'YYYY-MM-DD' day. */
export function addDays(ymd, n) {
  const [y, m, d] = String(ymd).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

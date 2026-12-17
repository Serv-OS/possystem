// src/lib/recipeSteps.js
//
// Step by step recipes (5.12.317, spec of 16 Dec 2026 part 1, database 20270202a): the rules, with no
// screen and no database in them. A recipe's steps are a list of
//   { id, kind: 'step' | 'heading', text, media?: { path, type: 'image' | 'video' } }
// saved by stock_save_recipe_steps and sent back by stock_recipe_detail and stock_recipe_card. The
// database keeps the plain method beside them in the same words, so a database before 20270202a (or a
// screen that has only the method) still reads as steps here.
//
//   stepsOf(card)            the steps of a card or a recipe, however old the database
//   editing                  addAfter, changeAt, copyAt, removeAt, moveTo, splitAt, pasteAt, cleanSteps, sameSteps
//   stepRows(steps)          headings and numbered steps, in order
//   followPages(steps)       one page a step for the kitchen: its heading, its number, how many
//   timesFor(make, card)     how many times the recipe an amount is (6 kg of a recipe that makes 1 kg: 6)
//   amountsFor(build, times) the ingredients for that many batches, weighed out before trim
//   mediaCheck(file)         whether a photo or a video can go on a step, in words

import { cardSteps } from './recipeCard.js';
import { globalFactor } from '../../supabase/functions/_shared/stockUnits.js';
import { unitWord } from './stock/forecastPlan.js';

export const MAX_STEPS = 100;
export const MAX_TEXT = 2000;
export const MAX_HEADING = 80;
export const MAX_FILE_MB = 50;
export const MAX_VIDEO_SECONDS = 60;

const text = (v) => (v == null ? '' : String(v));
const num = (v) => { const n = Number(v); return v == null || v === '' || !Number.isFinite(n) ? null : n; };

let seq = 0;
/** A new step's id: unlike any other, with no need for crypto (an old kitchen tablet has none on http). */
export function newId() {
  seq += 1;
  return `s-${Date.now().toString(36)}-${seq.toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export const newStep = (words = '', kind = 'step') => ({ id: newId(), kind, text: words });

/** The steps of a recipe card or a recipe. A database before 20270202a sends only the method: read as steps. */
export function stepsOf(source) {
  const given = source?.steps;
  if (Array.isArray(given) && given.length) {
    return given.filter((s) => s && typeof s === 'object').map((s, i) => {
      const kind = s.kind === 'heading' ? 'heading' : 'step';
      const media = kind === 'step' && typeof s.media?.path === 'string' ? { path: s.media.path, type: s.media.type === 'video' ? 'video' : 'image' } : null;
      return { id: text(s.id) || `n-${i}`, kind, text: text(s.text), ...(media ? { media } : {}) };
    });
  }
  return cardSteps(source?.method).map((t, i) => ({ id: `m-${i}`, kind: 'step', text: t }));
}

// ── Editing ──────────────────────────────────────────────────────────────────

/** What a save sends: the words tidied, empty steps left out. */
export function cleanSteps(steps) {
  return (steps || []).map((s) => {
    const heading = s.kind === 'heading';
    const words = heading ? text(s.text).replace(/\s+/g, ' ').trim().replace(/\s*:+$/, '') : text(s.text).replace(/\r\n?/g, '\n').replace(/\n\s*\n/g, '\n').trim();
    return { id: s.id, kind: heading ? 'heading' : 'step', text: words, ...(!heading && s.media?.path ? { media: { path: s.media.path, type: s.media.type === 'video' ? 'video' : 'image' } } : {}) };
  }).filter((s) => s.text || s.media);
}

/** True when a save would change nothing. */
export const sameSteps = (a, b) => JSON.stringify(cleanSteps(a)) === JSON.stringify(cleanSteps(b));

/** Why these steps cannot be saved, in words; '' when they can. */
export function stepsProblem(steps) {
  const list = cleanSteps(steps);
  if (list.length > MAX_STEPS) return `A recipe can have up to ${MAX_STEPS} steps. This one has ${list.length}.`;
  let n = 0;
  for (const s of list) {
    if (s.kind === 'heading') { if (s.text.length > MAX_HEADING) return `The heading "${s.text.slice(0, 30)}..." is too long. Keep it under ${MAX_HEADING} letters.`; continue; }
    n += 1;
    if (s.text.length > MAX_TEXT) return `Step ${n} is too long. Make it two steps.`;
  }
  return '';
}

const at = (list, i, ...put) => [...list.slice(0, i), ...put, ...list.slice(i)];
export const addAfter = (list, i, step) => at(list, i + 1, step);
export const changeAt = (list, id, patch) => list.map((s) => (s.id === id ? { ...s, ...patch } : s));
export const removeAt = (list, id) => list.filter((s) => s.id !== id);
/** A copy goes straight under the step it copies, with its photo or video. */
export function copyAt(list, id) {
  const i = list.findIndex((s) => s.id === id);
  return i < 0 ? list : at(list, i + 1, { ...list[i], id: newId() });
}
/** One step or heading to another place in the list. */
export function moveTo(list, id, to) {
  const from = list.findIndex((s) => s.id === id);
  const end = Math.max(0, Math.min(list.length - 1, to));
  if (from < 0 || from === end) return list;
  const out = list.filter((s) => s.id !== id);
  out.splice(end, 0, list[from]);
  return out;
}

/** Enter in the middle of a step makes two: the photo stays with the first. Answers { list, focus }. */
export function splitAt(list, id, cursor) {
  const i = list.findIndex((s) => s.id === id);
  if (i < 0) return { list, focus: id };
  const words = text(list[i].text);
  const c = cursor == null ? words.length : cursor;
  const next = newStep(words.slice(c).replace(/^\s+/, ''));
  const out = [...list];
  out[i] = { ...list[i], text: words.slice(0, c).replace(/\s+$/, '') };
  out.splice(i + 1, 0, next);
  return { list: out, focus: next.id };
}

/** Several lines pasted into a step become several steps (a method copied out of a document). One line: null. */
export function pasteAt(list, id, pasted, start, end) {
  const bare = (l) => l.replace(/^\s*(?:\d+[.)]|[-*\u2022])\s+/, '').trim();
  const lines = cardSteps(pasted).map(bare).filter(Boolean);
  const i = list.findIndex((s) => s.id === id);
  if (i < 0 || lines.length < 2) return null;
  const words = text(list[i].text);
  const before = words.slice(0, start ?? words.length);
  const after = words.slice(end ?? words.length);
  const more = lines.slice(1).map((l) => newStep(l));
  if (after.trim()) more[more.length - 1].text += ` ${after.trim()}`;
  const out = [...list];
  out[i] = { ...list[i], text: `${before}${lines[0]}` };
  out.splice(i + 1, 0, ...more);
  return { list: out, focus: more[more.length - 1].id };
}

// ── Reading ──────────────────────────────────────────────────────────────────

/** Headings and steps in order, each step with its number: [{ ...step, n }]. A heading has no n. */
export function stepRows(steps) {
  let n = 0;
  return (steps || []).map((s) => (s.kind === 'heading' ? { ...s, n: null } : { ...s, n: (n += 1) }));
}

/** One page for each step, for the kitchen: { id, n, of, heading, text, media }. */
export function followPages(steps) {
  const rows = stepRows(steps);
  const of = rows.filter((r) => r.n).length;
  let heading = ''; let open = [];
  const out = [];
  for (const r of rows) {
    if (r.kind === 'heading') open.push(r);   // two together are read together: no word of the recipe is left out
    else {
      if (open.length) { heading = open.map((h) => h.text).join(': '); open = []; }
      out.push({ id: r.id, n: r.n, of, heading, text: r.text, media: r.media || null });
    }
  }
  // a heading with nothing under it is shown as words, on a page of its own at the end
  if (open.length && out.length) out.push({ id: open[0].id, n: null, of, heading: '', text: open.map((h) => h.text).join('\n'), media: null });
  return out;
}

export const mediaPaths = (steps) => [...new Set((steps || []).map((s) => s?.media?.path).filter(Boolean))];

/** '4 steps, 2 photos or videos'; 'No steps yet'. */
export function stepsSummary(steps) {
  const n = (steps || []).filter((s) => s.kind !== 'heading').length;
  if (!n) return 'No steps yet';
  const m = (steps || []).filter((s) => s.media).length;
  return `${n} step${n === 1 ? '' : 's'}${m ? `, ${m} with a photo or video` : ''}`;
}

// ── The amounts for what is being made ───────────────────────────────────────

const BIGGER = { g: ['kg', 1000], ml: ['l', 1000] };
/** '8 kg', '4.44 kg', '250 g', '2 slices'. Grams and millilitres step up at 1,000. */
export function amountWords(qty, unit) {
  let q = num(qty);
  let u = unitWord(text(unit).trim());   // 'cup_us' is said cup
  if (q == null) return u;
  const up = BIGGER[u.toLowerCase()];
  if (up && Math.abs(q) >= up[1]) { q /= up[1]; u = up[0]; }
  const places = Math.abs(q) >= 100 ? 0 : Math.abs(q) >= 1 ? 2 : 3;
  return [q.toLocaleString('en-GB', { maximumFractionDigits: places }), u].filter(Boolean).join(' ');
}

/**
 * How many times the recipe an amount is: { qty, unit } against what the card says the recipe makes.
 * 'batch' is the recipe itself. Null when the two cannot be compared (a tub of a recipe measured in litres,
 * or a recipe that does not say what it makes): the screen then says the amounts are for one recipe.
 */
export function timesFor(make, card) {
  const q = num(make?.qty);
  if (!(q > 0)) return 1;
  const unit = text(make?.unit).trim().toLowerCase();
  if (/^batch(es)?$/.test(unit)) return q;
  const y = num(card?.yield_qty);
  if (!(y > 0)) return null;
  const same = unit === text(card?.yield_unit).trim().toLowerCase();
  const f = same ? 1 : globalFactor(unit, card?.yield_unit);
  return f ? (q * f) / y : null;
}

/** True when the words of a step hold an amount (4 kg, 2 cups), which is for one recipe whatever is being made. */
export const saysAmount = (words) => /\d\s*(kg|g|mg|l|ml|cl|oz|lbs?|fl ?oz|cups?|pints?|quarts?|qt|gal(lons?)?|lit(re|er)s?|grams?|kilos?|pounds?|ounces?|tbsp|tsp|each|x)\b/i.test(text(words));

/**
 * The ingredients for `times` batches: [{ name, words, after }]. A line that loses weight to trim (Usable %)
 * is the amount to weigh out, which is what stock takes; `after` is what is left once it is trimmed.
 */
export function amountsFor(build, times = 1) {
  const k = num(times) > 0 ? num(times) : 1;
  return (Array.isArray(build) ? build : []).filter(Boolean).map((l) => {
    const q = num(l.qty);
    const pct = num(l.usable_pct);
    const name = text(l.name).trim() || 'Ingredient';
    if (q == null) return { name, words: text(l.unit).trim(), after: '' };
    const trims = pct != null && pct > 0 && pct < 100;
    // an ingredient made here has steps of its own, at the amount this line takes
    const made = l.recipe_id ? { recipeId: l.recipe_id, times: num(l.recipe_times) > 0 ? num(l.recipe_times) * k : null } : null;
    return { name, words: amountWords((q * k) / (trims ? pct / 100 : 1), l.unit), after: trims ? amountWords(q * k, l.unit) : '', ...(made ? { made } : {}) };
  });
}

// ── A photo or a video ───────────────────────────────────────────────────────

const IMAGES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'jpg', 'image/heif': 'jpg' };
const VIDEOS = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm', 'video/x-m4v': 'mp4' };
const BY_NAME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm' };
const mb = (bytes) => Math.max(1, Math.round(bytes / 1024 / 1024));

/** { type: 'image' | 'video', ext } or { error } in words. Both are made smaller before they go up. */
export function mediaCheck(file) {
  const mime = text(file?.type).toLowerCase() || BY_NAME[text(file?.name).toLowerCase().split('.').pop()] || '';
  if (IMAGES[mime]) return { type: 'image', ext: IMAGES[mime], mime };
  if (VIDEOS[mime]) {
    return { type: 'video', ext: VIDEOS[mime], mime: mime === 'video/x-m4v' ? 'video/mp4' : mime };
  }
  return { error: 'Use a photo, or a video from a phone (MP4 or MOV).' };
}

/** Why a video this browser could not make smaller cannot go up as it is, in words; ''. */
export function asItIsProblem({ size, hevc } = {}) {
  if (hevc) return 'Some kitchen tablets cannot play this video, and this browser cannot change it. Add it from Safari on a Mac or an iPhone, or film it with the iPhone set to Most Compatible (Settings, Camera, Formats).';
  if (size > MAX_FILE_MB * 1024 * 1024) return `This video is ${mb(size)} MB and this browser cannot make it smaller. The most is ${MAX_FILE_MB} MB. Add it from Safari or Chrome on a computer, or make it shorter.`;
  return '';
}

/** Why a video that opened cannot go on a step, in words; ''. */
export function videoProblem({ seconds, hasPicture } = {}) {
  if (hasPicture === false) return 'This video does not open. Save it as MP4 and try again.';
  if (num(seconds) != null && seconds > MAX_VIDEO_SECONDS + 1) return `This video is ${Math.round(seconds)} seconds. Keep it to 1 minute, so it opens fast in the kitchen.`;
  return '';
}

/** True when the bytes of a video name the iPhone's HEVC format, which many Android tablets cannot play. */
export function isHevc(bytes) {
  const b = bytes || [];
  for (let i = 0; i + 3 < b.length; i += 1) {
    if (b[i] === 0x68 && (b[i + 1] === 0x76 || b[i + 1] === 0x65) && (b[i + 2] === 0x63 || b[i + 2] === 0x76) && b[i + 3] === 0x31) {
      const four = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
      if (four === 'hvc1' || four === 'hev1') return true;
    }
  }
  return false;
}

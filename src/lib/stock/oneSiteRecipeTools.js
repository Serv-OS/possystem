/**
 * stock/oneSiteRecipeTools.js: the rules behind the extra tools on the one site Recipes screen
 * (5.12.304, owner's rule 14 Dec 2026: no feature only for many sites).
 *
 * A one site company sees RecipesSite (Dishes, Prep). It used to miss tools the company recipe page
 * has. They are now added to that screen by reusing the company components, which read and write
 * through the same company recipe the screen already saves to (stock_save_recipe). These are the
 * pure rules of that wiring:
 *
 *   shelfLifeInput(text)         the Shelf life (days) box of a batch or prep recipe
 *   usablePctInput(v)            the Usable % box of a line
 *   withUsableDefaults(draft)    a draft with a blank (or not above 0) Usable % read as 100, for costing only
 *   unusablePctLine(draft)       the first line whose Usable % cannot be saved, or null
 *   toolsFor(draft, detail)      which tools show for a saved recipe
 *   detailKeyOf(draft)           the id the company read of the open recipe asks for (the site recipe's own)
 *   readRecipeTools(api, key)    the company read of a saved recipe, joined to its company when it has none
 *   joinRefusalWords(error)      the database's own words when the join refused; '' for a passing failure
 *   joinBeforeSwap(api, recipes) join every recipe with no company record before Swap an ingredient opens
 *   swapJoinWords(answer)        the words in the Swap dialog for a recipe Swap cannot change yet
 *   toolsWaitWords(state, why)   the words under a saved recipe while its tools are not shown
 *   oneSiteToolsCompany(...)     the company Recipe missing and Swap work in, and whether the company tools show
 *   draftIsSaved(draft, saved)   true when the draft says what the saved recipe says
 *   linkableProducts(...)        the POS products a copy of a dish may be sold as
 *   cloneSites(siteId, menuId)   the one site list a Clone sends
 *   unlinkedDishes(recipes)      dish recipes with no POS product (copies and sizes start here)
 *   portionsShown(draft)         the Portions box of a dish (its Yield as the portions a sale divides by)
 *   portionsInput(v)             what the Portions box may save
 *   costingDraft(draft, live)    a draft fit to cost while a person types (blank Usable % 100, blank portions 1;
 *                                1 portion while the database does not divide a sale by the portions)
 *   siteLineCost(line, comp, ctx) the '= cost' beside a line: over its Usable %, as the plate adds it
 *   allPortionsLabel(portions)   the stat beside Plate cost when a dish makes more than 1 portion
 *   keepOpen(draft)              what a reload keeps open after a tool changes saved recipes
 *   afterRecipesRead(...)        what the screen does when its read of the recipes failed (closes, changes wait)
 *   savedFirstWords(error)       the toast when a Save was refused because someone saved the recipe first
 *   COST_UNREADABLE              the words where Plate cost shows when the cost cannot be worked out
 *   holdsUnsavedChanges(...)     true when the open recipe holds changes that are not saved
 *   SWAP_WAITS                   the words when Swap waits for a save
 *   sizesNoteWords(kind)         the words of the one site Make sizes box
 *   sizesDoneWords(n, kind)      the toast after Make sizes on one site
 *   cloneProblemWords(detail, name) why a recipe cannot be copied as it is, in words
 *   cloneMadeItemWords(madeName) the Clone box of a prep or batch: the copy starts with no made item
 *   madeItemSharedWords(...)     the line under a prep's made item when another recipe here makes it too
 *   yieldUnitForMade(unit, base) the yield unit a prep keeps when its made item is picked
 *   sellsAsHint(count)           the words under a Sells as picker (the POS products with no recipe)
 */

import { cloneFields, editorLinesOf, toCompanyLines, recipeFields, detailsDraft, sizesMadeWords } from './recipeRules.js';
import { recipePortions, componentUnitCost } from './costing.js';
import { portionsRuleLive } from './portionsRule.js';
import { toBase } from './uom.js';
import { unitDimension } from './units.js';
import { isNotFoundRefusal } from './saveRules.js';
import { scopeFromRpc, oneSiteScope } from './siteScope.js';

const text = (v) => (v == null ? '' : String(v).trim());

/** The Shelf life box: blank is no limit (null); else a whole number of days, 0 or more. */
export function shelfLifeInput(v) {
  const t = text(v);
  if (t === '') return { value: null, error: null };
  const n = Number(t);
  if (!Number.isInteger(n) || n < 0) return { value: null, error: 'Shelf life is a whole number of days.' };
  return { value: n, error: null };
}

/** The Usable % of a line: blank is 100; else a number above 0 up to 100. */
export function usablePctInput(v) {
  const t = text(v);
  if (t === '') return { value: 100, error: null };
  const n = Number(t);
  if (!Number.isFinite(n) || n <= 0 || n > 100) return { value: null, error: 'Usable % is a number above 0, up to 100.' };
  return { value: n, error: null };
}

/**
 * A draft whose blank Usable % read as 100, so the live cost never throws while a person types.
 * 5.12.304 (review): a Usable % that is not above 0 (0, 00 on the way to 0.5, a minus number) reads as 100
 * here too. This is the live cost only: the line itself shows a dash (siteLineCost) and Save stops with plain
 * words (unusablePctLine), so the header never shows the costing engine's own error in their place.
 */
export function withUsableDefaults(draft) {
  if (!draft) return draft;
  const usable = (v) => text(v) !== '' && Number(text(v)) > 0;
  return { ...draft, lines: (draft.lines || []).map((l) => (l && !usable(l.usablePct) ? { ...l, usablePct: 100 } : l)) };
}

/** The words where Plate cost shows when the cost cannot be worked out (never the costing engine's own text). */
export const COST_UNREADABLE = 'The cost cannot be worked out yet. Check the amount and unit of each line, and the Yield.';

/**
 * 5.12.304 (the owner's rule, 14 Dec 2026): a dish's Yield is how many portions it makes, and a sale of 1
 * takes each amount divided by it. The Portions box shows the typed value while the yield is in each (or
 * no unit); an old dish saved in another unit shows the portions a sale divides by (2 dozen: 24, 4 kg: 1).
 */
export function portionsShown(draft) {
  const u = text(draft?.yieldUnit).toLowerCase();
  if (u === '' || u === 'each') return draft?.yieldQty == null ? '1' : String(draft.yieldQty);
  return String(recipePortions(draft?.yieldQty, draft?.yieldUnit));
}

/** The Portions box: a number above 0 (blank is not a number of portions). */
export function portionsInput(v) {
  const t = text(v);
  const n = t === '' ? NaN : Number(t);
  if (!Number.isFinite(n) || n <= 0) return { value: null, error: 'Portions is a number above 0.' };
  return { value: n, error: null };
}

/**
 * A draft fit to cost while a person types: blank Usable % read as 100, and a dish's blank or 0 portions
 * as 1. live (portionsRule.js): on a database that does not divide a sale by the portions yet, a sale
 * takes every line once, so a dish costs as 1 portion there (its plate is the whole recipe).
 */
export function costingDraft(draft, live = portionsRuleLive()) {
  const d = withUsableDefaults(draft);
  if (!d || (d.recipeType || 'MENU') !== 'MENU') return d;
  if (live && !portionsInput(d.yieldQty).error) return d;
  return { ...d, yieldQty: 1, yieldUnit: 'each' };
}

/** 5.12.304: the stat beside Plate cost when a dish makes more than 1 portion: 'Cost of all 4 portions'. */
export function allPortionsLabel(portions) {
  const p = Math.round(Number(portions) * 1000) / 1000;
  return `Cost of all ${p} portions`;
}

/**
 * The '= cost' beside a line of the one site recipe screen: its amount in the item's base unit over its
 * Usable % (blank is 100), times the item's unit cost. It is the very sum computeRecipe adds into the
 * plate, so the lines add up to the recipe total (1 kg of pasta at 4.00 a kg, 80% usable: 5.00).
 * null when the Usable % is not above 0 (unusablePctLine says why). Throws, as computeRecipe does, when
 * the unit cannot be read or the item has no cost (the screen shows 'unit?').
 */
export function siteLineCost(line, comp, ctx) {
  const usable = text(line?.usablePct) === '' ? 100 : Number(line.usablePct);
  if (!(usable > 0)) return null;
  return (toBase(Number(line.qty), line.unit, comp) / (usable / 100)) * componentUnitCost(line.componentItemId, ctx);
}

/** The first line (with an amount) whose Usable % cannot be saved: { index, error }, or null. */
export function unusablePctLine(draft) {
  const lines = draft?.lines || [];
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l || !(Number(l.qty) > 0)) continue;
    const r = usablePctInput(l.usablePct);
    if (r.error) return { index: i, error: r.error };
  }
  return null;
}

/** 5.12.318: the same check on the company editor's lines: { name, error } of the first one, or null. */
export function unusableCompanyLine(lines) {
  const bad = unusablePctLine({ lines: (lines || []).map((l) => ({ qty: l?.qty, usablePct: l?.usable_pct })) });
  return bad ? { name: lines[bad.index]?.name || 'the ingredient', error: bad.error } : null;
}

/** The warning when a save kept the old cost of the made item (the database's cost.ok false); '' when it is fine. */
export function costNotWorkedOut(saved) {
  return saved?.cost && saved.cost.ok === false ? 'The item cost was not worked out again: check every ingredient has a price and a unit it understands.' : '';
}

/**
 * Which tools show under a saved recipe. detail is the company read (stock_recipe_detail), null while
 * it loads or when the recipe has no company record.
 *   options  the option rules (a dish only)
 *   sizes    Make sizes, clone  any saved recipe
 *   card, changes  any saved recipe
 *   shelf    the Shelf life box (a batch or prep recipe only)
 * 5.12.304: the company read is what counts, not the site row's company_ref: the read is asked by the
 * site recipe's own id and finds the company record through its link at the site (detailKeyOf), as
 * every company save does. A site row whose company_ref was never stamped still gets its tools.
 */
export function toolsFor(draft, detail) {
  const saved = !!draft?.id && !!detail?.recipe?.id;
  const dish = (draft?.recipeType || 'MENU') === 'MENU';
  return { saved, options: saved && dish, sizes: saved, clone: saved, card: saved, changes: saved, shelf: !dish };
}

/**
 * The id the company read of the open recipe asks for: the site recipe's own id (stock_recipe_detail and
 * stock_recipe_join_company take a site recipe id and find its company record through its link row, the
 * one rule every company save keeps). null for a recipe that is not saved yet.
 */
export function detailKeyOf(draft) {
  return draft?.id ? String(draft.id) : null;
}

/**
 * The codes the join (stock_recipe_join_company, 20270129c) and the guards it runs raise for a refusal of
 * their own: 42501 (not found, not allowed, not signed in), 55000 (no company, could not be joined) and 22023
 * (a bad section). Any other code (a statement or lock timeout 57014 or 55P03, a deadlock 40P01, a PostgREST
 * pool or login error PGRST003 or PGRST303) is a passing failure: its text is the database's, not words for
 * a person, and the join is asked again on the next read.
 */
export const JOIN_REFUSAL_CODES = Object.freeze(['42501', '55000', '22023']);

/** The database's own words when the join refused; '' for a passing failure (asked again next time). */
export function joinRefusalWords(error) {
  return JOIN_REFUSAL_CODES.includes(String(error?.code ?? '')) ? text(error?.message) : '';
}

/**
 * One join of a site recipe to its company, asked at most once while the screen is open (joins: site recipe
 * id to the join's answer, a promise). A read that comes while the join is on its way waits for that join.
 * Only the join's own refusal is kept: a passing failure is dropped from joins, so the next read asks again.
 * Answer { ok, made, why, fresh }: why null (passing failure), 'update' (before 20270129c) or the refusal's
 * words; fresh true when this call asked the database.
 */
async function joinOnce(api, key, joins) {
  let ask = joins ? joins.get(key) : null;
  let fresh = false;
  if (!ask) {
    fresh = true;
    ask = Promise.resolve().then(() => api.joinRecipeToCompany(key, 'produce')).catch((e) => ({ data: null, error: e }));
    if (joins) joins.set(key, ask);
  }
  const j = await ask;
  if (!j?.error) return { ok: true, made: j?.data?.made === true, why: null, fresh };
  if (j.needsUpdate) return { ok: false, made: false, why: 'update', fresh };
  const said = joinRefusalWords(j.error);
  if (!said && joins && joins.get(key) === ask) joins.delete(key);
  return { ok: false, made: false, why: said || null, fresh };
}

/**
 * The company read of a saved recipe, with its one join to its company (5.12.304). api: stockApi
 * (recipeDetail and joinRecipeToCompany, each answering { data, error, needsUpdate } and never
 * throwing). key: detailKeyOf(draft). joins: a Map the screen keeps for its visit, site recipe id to
 * the join's answer (a promise): a recipe is joined at most once, and a read that comes while its join
 * is on its way waits for that join instead of asking a second time.
 * Only 'That record was not found' (a recipe with no company record yet) asks for the join; a read that
 * failed for any other reason never does.
 * Answer: { data, failed, why, joined }:
 *   read fine                    { data: the read, failed: false }
 *   'not found', joined, read    the read after the join (its company record now exists)
 *   the join refused             { failed: true, why: the database's words } (kept: never asked twice)
 *   the join failed in passing   { failed: true, why: null } (a timeout, a lock, the network: the plain
 *                                TOOLS_UNAVAILABLE words, never the database's text; asked again next read)
 *   no join on this database     { failed: true, why: 'update' } (before 20270129c)
 *   any other failed read        { failed: true, why: null }
 */
export async function readRecipeTools(api, key, { joins = null } = {}) {
  let r = await api.recipeDetail(key);
  let joined = false;
  if (r?.error && isNotFoundRefusal(r.error)) {
    const j = await joinOnce(api, key, joins);
    joined = j.fresh;
    if (!j.ok) return { data: null, failed: true, why: j.why, joined };
    r = await api.recipeDetail(key);
  }
  if (r?.error || !r?.data?.recipe) return { data: null, failed: true, why: null, joined };
  return { data: r.data, failed: false, why: null, joined };
}

/**
 * 5.12.304 (review): Swap an ingredient works on company records only (stock_swap_ingredient reads the
 * company recipes and their lines), so a site recipe with no company record yet (companyRef null: the three
 * cases 20270129c names) would be skipped by a swap, and keep taking the old ingredient off stock. Before the
 * Swap dialog opens, each live site recipe with no company record is joined to its company, through the same
 * joins map the tools' read uses (a recipe is joined at most once while the screen is open). A recipe whose
 * record exists but whose site row was never stamped is answered with it, and nothing is written.
 * recipes: the screen's fetchRecipes rows. at: how many joins run at once.
 * Answer { made: how many records were made, left: [{ name, why }] the recipes Swap cannot change yet }.
 */
export async function joinBeforeSwap(api, recipes, { joins = null, at = 6 } = {}) {
  const todo = (recipes || []).filter((r) => r && r.id && !r.companyRef && !r.archivedAt);
  let made = 0;
  const left = [];
  for (let i = 0; i < todo.length; i += at) {
    const part = todo.slice(i, i + at);
    const answers = await Promise.all(part.map((r) => joinOnce(api, String(r.id), joins)));
    answers.forEach((a, k) => {
      if (a.ok) { if (a.made) made += 1; } else left.push({ name: text(part[k].name) || 'A recipe with no name', why: a.why });
    });
  }
  return { made, left };
}

/**
 * The words at the top of the Swap dialog when some recipes could not be joined to their company, so Swap
 * cannot change them yet (joinBeforeSwap's left). null when every recipe is ready. At most 5 names.
 *   before 20270129c   'Swap cannot change these recipes until a database update runs: Latte, Mocha. Ask ServOS to run it.'
 *   a refusal          'Swap cannot change these recipes yet: Latte. ' then the database's own words
 *   a passing failure  'Swap cannot change these recipes yet: Latte. Check the connection, then press Swap an
 *                      ingredient again.'
 */
export function swapJoinWords(answer) {
  const left = answer?.left || [];
  if (!left.length) return null;
  const names = left.map((x) => text(x?.name) || 'A recipe with no name');
  const shown = names.length > 5 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', ');
  if (left.some((x) => x?.why === 'update')) return `Swap cannot change these recipes until a database update runs: ${shown}. Ask ServOS to run it.`;
  const said = left.map((x) => text(x?.why)).find((w) => w);
  return `Swap cannot change these recipes yet: ${shown}. ${said || 'Check the connection, then press Swap an ingredient again.'}`;
}

/** The words of a recipe whose company record a join could not make, after the database's own words. */
export const TOOLS_UNAVAILABLE = 'The recipe tools are not available for this recipe right now. Reload the page to try again.';
/** The words while the database has no join yet (before 20270129c) for a recipe with no company record. */
export const TOOLS_NEED_UPDATE = 'This recipe needs a database update before its recipe tools show. Ask ServOS to run it.';

/**
 * The words under a saved recipe while its tools are not shown. state: 'loading' (the read, or the join,
 * is on its way) | 'error'. why: null (the read failed: try again) | 'update' (the database has no join
 * yet) | the database's own words when the join refused (such as 'Not allowed: this screen cannot change
 * recipes.' or 'This site is in no company yet ...').
 */
export function toolsWaitWords(state, why = null) {
  if (state === 'loading') return 'Loading the recipe tools…';
  if (why === 'update') return TOOLS_NEED_UPDATE;
  const said = text(why);
  return said ? `The recipe tools are not available for this recipe. ${said}` : TOOLS_UNAVAILABLE;
}

/**
 * The company the one site screen's company tools work in (Recipe missing, Swap an ingredient), and
 * whether the company tools show at all (Options, Make sizes, Clone, the card, the changes, Shelf life).
 * scope: the stock scope (useStockScope). check: stock_site_scope asked again by this screen for its own
 * site (stockApi.siteScope: { data, error }), only when the scope was not read; null while it is on its way.
 *   the scope was read             its company (null for a venue in no company); the tools show
 *   not read, check on its way     no company yet; the tools wait ('checking')
 *   not read, check says one site  that company; the tools show
 *   not read, check says many sites, or the check failed too: no company and no tools ('none'). A scope
 *       that was not read falls back to the one site screen, never to a wider view (siteScopeLoad.js), and
 *       a site manager at a many site company would only meet 'Not allowed: this is set by head office.'
 *       Reloading the page reads the scope again; a many site company then gets the company recipe page.
 * Answer: { orgId, tools: 'ready' | 'checking' | 'none' }.
 */
export function oneSiteToolsCompany({ scope = null, check = null, siteId = null } = {}) {
  if (scope && !scope.failed) return { orgId: text(scope.orgId) || null, tools: 'ready' };
  if (!check) return { orgId: null, tools: 'checking' };
  const read = check.error ? oneSiteScope(siteId) : scopeFromRpc(check.data, siteId);
  if (!read.failed && read.multi === false && text(read.orgId)) return { orgId: text(read.orgId), tools: 'ready' };
  return { orgId: null, tools: 'none' };
}

const lineKey = (l) => [l.componentItemId, Number(l.qty) || 0, l.unit || '', text(l.usablePct) === '' ? 100 : Number(l.usablePct),
  Array.isArray(l.orderTypes) && l.orderTypes.length ? [...l.orderTypes].sort().join('|') : '', l.note || ''].join('~');

/**
 * True when the draft says what the saved recipe (a fetchRecipes row) says. Make sizes and Clone read
 * the SAVED lines, so they wait for a save instead of copying something older than the screen.
 * savedShelf: the Shelf life the company record holds, as text ('' for none); null when not read.
 */
export function draftIsSaved(draft, saved, savedShelf = null) {
  if (!draft || !saved) return false;
  const same = (a, b) => String(a ?? '') === String(b ?? '');
  const head = same(draft.name, saved.name) && same(draft.yieldQty, saved.yieldQty) && same(draft.yieldUnit, saved.yieldUnit)
    && same(draft.wastagePct, saved.wastagePct) && same(draft.gpTargetPct, saved.gpTargetPct) && same(draft.method, saved.method)
    && same(draft.outputItemId, saved.outputItemId) && same(draft.menuItemId, saved.menuItemId);
  if (!head) return false;
  if (draft.shelfLifeDays !== undefined && savedShelf != null && !same(text(draft.shelfLifeDays), savedShelf)) return false;
  const a = (draft.lines || []).filter((l) => Number(l.qty) > 0).map(lineKey);
  const b = (saved.lines || []).filter((l) => Number(l.qty) > 0).map(lineKey);
  return a.length === b.length && a.every((k, i) => k === b[i]);
}

/**
 * What a reload keeps open after a tool changed saved recipes (Swap, Make sizes, Save): the open dish
 * by its POS product, else the open recipe by its id; undefined when nothing saved is open. The reload
 * then puts the saved recipe on screen, so the screen never holds lines older than the database (a
 * Save of those would put a swapped ingredient back).
 */
export function keepOpen(draft) {
  if (!draft) return undefined;
  if ((draft.recipeType || 'MENU') === 'MENU' && draft.menuItemId) return { menuItemId: String(draft.menuItemId) };
  return draft.id ? { recipeId: draft.id } : undefined;
}

/** The toast when the recipes could not be read again after a change: the open recipe is closed. */
export const RECIPE_CLOSED_NOT_READ = 'The recipes could not be read again, so the open recipe is closed. Check the connection, then press Try again.';
/**
 * The line while the screen's last read of the recipes failed. 5.12.304 (review): changes wait as well as
 * saving (every box of the open recipe is read only), so nothing typed is lost when Try again puts the
 * saved recipe on screen.
 */
export const RECIPES_NOT_READ = 'The recipes could not be read, so changes wait. Check the connection, then press Try again.';

/**
 * What the screen does after it read the recipes (5.12.304 review). failed: the read of the recipes failed
 * (fetchRecipes answers { data: [], error }). keep: what the reload was asked to keep open (keepOpen), given
 * when a tool or a Save just changed saved recipes.
 *   the read worked   nothing more: the lists are the database's
 *   the read failed   the lists stay as they were (never an empty list, which would show every dish as
 *                     having no recipe), changes and saving wait until a read works (saveWaits: every box
 *                     of the open recipe is read only, so Try again never throws away what was typed), and
 *                     when a tool just changed saved recipes the open recipe is closed: it may hold lines
 *                     older than the database, and a Save of those would put a swapped ingredient back.
 * Answer: { closeDraft, saveWaits, toast }.
 */
export function afterRecipesRead({ keep = undefined, failed = false } = {}) {
  if (!failed) return { closeDraft: false, saveWaits: false, toast: null };
  return { closeDraft: !!keep, saveWaits: true, toast: keep ? RECIPE_CLOSED_NOT_READ : RECIPES_NOT_READ };
}

/**
 * True when the open recipe is saved and the screen holds changes to it that are not saved yet. A new
 * recipe (no id) is never touched by a tool that changes saved recipes, so it does not count.
 */
export function holdsUnsavedChanges(draft, saved, savedShelf = null) {
  if (!draft?.id) return false;
  return !draftIsSaved(draft, saved, savedShelf);
}

/**
 * The toast when a Save was refused because someone saved the recipe first (stock_save_recipe checks the
 * site recipe's version; a Swap on another screen moves it, 20270129d). The screen then reads the saved
 * recipe again, so the next Save sends its new version instead of being refused the same way.
 * error: the refusal ('Sam saved this first at 14:17. Reload to see the change, then save again.').
 */
export function savedFirstWords(error) {
  const said = text(error?.message).replace(/\s*Reload to see the change, then save again\.?$/i, '').trim();
  return `${said || 'Someone saved this recipe first.'} Your changes were not saved. The recipe now shows what is saved: make your change again, then save.`;
}

/** The words when Swap an ingredient waits: it changes saved recipes, and the open one holds changes. */
export const SWAP_WAITS = 'Save this recipe first, or pick another. Swap an ingredient changes saved recipes, and this one has changes that are not saved.';

/**
 * The words of the Make sizes box on the one site screen. A one site company has no Sites tab: a dish
 * size is sold as a POS product picked under Recipes with no POS product yet; a prep or batch size
 * needs the made item it produces, picked under Prep.
 */
export function sizesNoteWords(kind) {
  return (kind || 'dish') === 'dish'
    ? 'Each size becomes its own recipe with every amount scaled by its factor. Pick the POS product each one sells as under Recipes with no POS product yet.'
    : 'Each size becomes its own prep recipe with every amount scaled by its factor. Then open each one under Prep, pick the made item it produces and save it.';
}

/** The toast after Make sizes on the one site screen: where each size waits and what it needs. */
export function sizesDoneWords(n, kind) {
  return (kind || 'dish') === 'dish'
    ? `${sizesMadeWords(n)} Each waits under Recipes with no POS product yet.`
    : `${sizesMadeWords(n)} Open each one under Prep, pick the made item it produces and save it.`;
}

/**
 * Why a recipe cannot be copied as it is, in words; null when it can. The same check cloneFields makes
 * (the Details rules on a copy named name), so the words say exactly what stops the copy: most often a
 * prep or batch (a size made on one site) that has no made item yet.
 */
export function cloneProblemWords(detail, name = '') {
  const r = detail?.recipe;
  if (!r) return 'This recipe is not read yet. Reload the page and try again.';
  const d = detailsDraft(r);
  d.name = String(name ?? '').trim() || `${r.name || 'Recipe'} (copy)`;
  d.msm_product_id = null;
  const { error } = recipeFields(d);
  if (!error) return null;
  if ((r.kind || 'dish') !== 'dish' && !r.output_item_id) return 'This recipe makes no item yet. Pick the made item it produces and save it, then clone it.';
  return `This recipe cannot be copied yet. ${error}`;
}

/** Dish recipes with no POS product yet (a copy or a size starts here), by name. */
export function unlinkedDishes(recipes) {
  return (recipes || []).filter((r) => r && r.recipeType === 'MENU' && !r.menuItemId && !r.archivedAt)
    .sort((x, y) => String(x.name || '').localeCompare(String(y.name || '')));
}

/**
 * The POS products a copy of a dish may be sold as: the ones with no recipe yet. A product that has a
 * recipe is left out on purpose: linking it would take it off the recipe it has.
 * products: [{ m, label, recipe }] (RecipesSite's dishProducts).
 */
export function linkableProducts(products) {
  return (products || []).filter((x) => x && x.m && !x.recipe).map((x) => ({ id: String(x.m.id), label: x.label }));
}

/** The one site list a Clone sends: the site switched on, with the POS product when one was picked. */
export function cloneSites(siteId, menuItemId = null) {
  return siteId ? [{ location_id: siteId, on: true, menu_item_id: menuItemId ? String(menuItemId) : null }] : [];
}

/**
 * What Clone sends to stock_save_recipe (through stockApi.saveRecipe): the copy's fields, every saved
 * line in the company form, and the one site switched on (with the POS product for a dish). null when
 * the recipe cannot be copied as it is.
 * 5.12.304 (review): a copy of a prep or batch starts with no made item, as Make sizes makes its copies
 * (stock_co__make_size). The database costs a made item, and makes it to order, from the newest saved
 * recipe that makes it, so a copy that kept the made item would set the original item's cost and what its
 * sales take as soon as it was saved. The copy waits under Prep until the chef picks the item it makes.
 */
export function cloneRequest(detail, name, siteId, menuItemId = null) {
  const fields = cloneFields(detail, name);
  if (!fields || !siteId) return null;
  const dish = (detail?.recipe?.kind || 'dish') === 'dish';
  const recipe = dish ? { ...fields, location_id: siteId } : { ...fields, output_item_id: null, location_id: siteId };
  return { recipe, lines: toCompanyLines(editorLinesOf(detail?.lines)), sites: cloneSites(siteId, dish ? menuItemId : null), version: null, section: 'produce' };
}

/**
 * The Clone toast, by the kind of recipe copied (5.12.304 review).
 *   a dish     where the copy is: sold as the POS product picked, else under Recipes with no POS product yet
 *   a prep or batch   the copy is under Prep with no made item yet (cloneRequest): it waits there until the
 *              chef picks the made item it produces and saves it
 * opts: { kind: 'dish' | 'prep' | 'batch', madeName: the made item of the recipe copied (not used: the copy
 * makes none yet) }.
 */
export function cloneDoneWords(name, soldAs, { kind = 'dish' } = {}) {
  if ((kind || 'dish') !== 'dish') return `${name} saved under Prep with no made item yet. Open it, pick the made item it produces and save it.`;
  return soldAs ? `${name} saved. It sells as ${soldAs}.` : `${name} saved. It waits under Recipes with no POS product yet.`;
}

/**
 * The words in the Clone box of a prep or batch, before the copy is made: the copy starts with no made item,
 * so the item the recipe makes keeps its own cost and prep plan.
 * 'The copy starts with no made item, so Bolognese keeps its own cost and prep plan. Once the copy is saved,
 * open it under Prep and pick the made item it produces.'
 */
export function cloneMadeItemWords(madeName = '') {
  const m = text(madeName) || 'the item this recipe makes';
  return `The copy starts with no made item, so ${m} keeps its own cost and prep plan. Once the copy is saved, open it under Prep and pick the made item it produces.`;
}

/**
 * The line under a prep or batch's made item when other live recipes at this site make the same item
 * (a pick by hand): the prep plan asks for the whole need of a made item for each recipe that makes it, so
 * it would ask for it twice; and the database costs the item, and makes it to order, from whichever of them
 * was saved last. null when no other recipe makes it.
 * draft: the open recipe (outputItemId, id); recipes: the site's recipes (fetchRecipes rows);
 * itemName(id): the made item's name.
 * 'Another recipe here, Bolognese, makes Bolognese too, so the prep plan asks for Bolognese twice, and its
 * cost and what its sales take follow whichever of them was saved last. Pick another made item, or remove
 * the recipe you do not use.'
 */
export function madeItemSharedWords(draft, recipes, itemName = () => '') {
  if (!draft || (draft.recipeType || 'MENU') === 'MENU' || !draft.outputItemId) return null;
  const others = (recipes || []).filter((r) => r && r.id !== draft.id && !r.archivedAt && (r.recipeType || 'MENU') !== 'MENU'
    && String(r.outputItemId || '') === String(draft.outputItemId));
  if (!others.length) return null;
  const made = text(itemName(draft.outputItemId)) || 'this item';
  const who = others.length === 1
    ? `Another recipe here, ${text(others[0].name) || 'with no name'}, makes ${made} too`
    : `${others.length} other recipes here make ${made} too`;
  const times = others.length === 1 ? 'twice' : `${others.length + 1} times`;
  return `${who}, so the prep plan asks for ${made} ${times}, and its cost and what its sales take follow whichever of them was saved last. Pick another made item, or remove the recipe you do not use.`;
}

/**
 * The yield unit a prep or batch keeps when its made item is picked (5.12.304 review). Its own unit when that
 * is the same kind of measure as the made item's base unit (a 10 l batch that makes Bolognese kept in ml
 * stays 10 l: a copy picks its made item after it is saved); else the made item's base unit (a new prep at
 * 1 each that makes dough kept in g: g), as the picker always did.
 */
export function yieldUnitForMade(current, baseUnit) {
  const dim = unitDimension(current);
  return dim && dim === unitDimension(baseUnit) ? text(current) : baseUnit;
}

/** The words when no POS product is free to pick (every one has a recipe). */
export const NO_FREE_PRODUCTS = 'Every POS product has a recipe. Add the product in Menu manager first, then pick it here.';

/**
 * The words under a Sells as picker (the POS products with no recipe yet, linkableProducts). count: how
 * many it lists. clone: the Clone box, where the picker may be left empty.
 *   none listed   why the list is empty and what to do (add the product in Menu manager first)
 *   some listed   which products are listed, so a manager looking for a new size knows where to add it
 */
export function sellsAsHint(count, { clone = false } = {}) {
  const some = Number(count) > 0;
  if (clone) {
    return some
      ? 'A POS product with no recipe yet. You can leave this empty and pick it later.'
      : 'Every POS product has a recipe, so the copy waits under Recipes with no POS product yet. Add the product in Menu manager first, then pick it there.';
  }
  return some
    ? 'Only POS products with no recipe yet are listed. A new product, such as a Large size, is added in Menu manager first.'
    : NO_FREE_PRODUCTS;
}

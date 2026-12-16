// bulkScope.js — set the sharing of many products at once, safely.
//
// Peter, 23 Sep 2026: "we need a way to bulk set the sharing status's of
// products either local, shared or global and it changes them in bulk".
//
// Sharing is a PRODUCT level property (setMenuItemScope, lib/db.js): promoting
// a product copies it to every peer venue in the organisation, auto-promotes
// its category first, and copies its modifier groups. Two of those running at
// the same time on products in the same category would race to create the peer
// category twice. So a bulk run is SEQUENTIAL, one product after another, and
// it reports exactly what happened to each rather than a single thumbs up.
//
// Pure orchestration: the actual scope change is injected, so node:test can
// prove the rules without a database.

/**
 * Which items a bulk change touches: top-level products only (never a size
 * child or a sub-item, which inherit), never archived, and only those that are
 * not already at the target scope.
 */
import { isOptionOnlyItem, shareNameTakenSummary, shareCopyNameCheck, itemDisplayName } from './menuRules.js';
import { activeWord } from './venueWords.js';   // 5.12.314: UK and US words

export function bulkScopeTargets(items, scope, { includeSame = false } = {}) {
  return (items || []).filter((i) => i && !i.archived && !i.parentId && !isOptionOnlyItem(i)   // v5.9.75: a sold-alone sub item is a product
    && (includeSame ? scope !== 'local' : (i.scope || 'local') !== scope));
}

/**
 * Re-sending: a product already Shared or Global is pushed to every venue
 * again. 23 Sep 2026: Location 2 held 7 copies pointing at a category that no
 * longer existed there, and one archived since July. Since the share now
 * upserts the whole product at every peer, re-applying the level repairs them.
 */
export function bulkScopeResendWords(count, scope) {
  return `Re-send ${count} product${count === 1 ? '' : 's'} already ${scope} to every venue in your ${activeWord('organisation')}, refreshing every copy (name, price rules, modifiers, tax, category). Continue?`;
}

/**
 * Run the change one product at a time.
 *
 * @param {{ targets: object[], scope: string, setScope: (item, scope) => Promise<any>,
 *           onProgress?: (p: {done:number,total:number,item:object}) => void,
 *           shouldStop?: () => boolean }} f
 * @returns {Promise<{ total:number, done:number, ok:object[], failed:Array<{item:object,error:string}>,
 *           promoted:number, rescoped:number, demoted:number, copies:number, stopped:boolean }>}
 */
export async function runBulkScope({ targets, scope, setScope, onProgress, shouldStop } = {}) {
  const out = { total: (targets || []).length, done: 0, ok: [], failed: [], promoted: 0, rescoped: 0, demoted: 0, copies: 0, stopped: false };
  for (const item of targets || []) {
    if (shouldStop && shouldStop()) { out.stopped = true; break; }
    let r;
    try { r = await setScope(item, scope); }
    catch (e) { r = { ok: false, error: e }; }
    out.done++;
    if (r && r.ok) {
      out.ok.push(item);
      if (r.skippedPeers) out.notReached = (out.notReached || 0) + Number(r.skippedPeers);
      if (Array.isArray(r.unmapped)) out.unmapped = [...(out.unmapped || []), ...r.unmapped.map((u) => `${item.menuName || item.name}: ${String(u).replace('|', ': ')}`)];
      // Rule 12 at the other sites (lib/menuRules.js shareCopyNameCheck): copies a taken name stopped.
      if (Array.isArray(r.nameTaken) && r.nameTaken.length) out.nameTaken = [...new Set([...(out.nameTaken || []), ...r.nameTaken])];
      if (r.action === 'promoted') { out.promoted++; out.copies += Number(r.createdCount) || 0; }
      else if (r.action === 'rescoped') out.rescoped++;
      else if (r.action === 'demoted') out.demoted++;
    } else {
      const err = r && r.error;
      out.failed.push({ item, error: (err && (err.message || String(err))) || 'unknown error' });
    }
    if (onProgress) onProgress({ done: out.done, total: out.total, item });
  }
  return out;
}

/** The sentence the operator reads when it is over. */
export function bulkScopeWords(result, scope) {
  const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
  const bits = [];
  if (result.promoted) bits.push(`${n(result.promoted, 'product', 'products')} shared out to other venues (${n(result.copies, 'copy', 'copies')} made)`);
  if (result.rescoped) bits.push(`${n(result.rescoped, 'product', 'products')} rescoped to ${scope} everywhere`);
  if (result.demoted) bits.push(`${n(result.demoted, 'product', 'products')} set to local here`);
  let s = bits.length ? bits.join(', ') : 'nothing changed';
  if (result.failed.length) s += `. ${n(result.failed.length, 'product', 'products')} failed: ${result.failed.slice(0, 3).map((f) => `${f.item.menuName || f.item.name} (${f.error})`).join('; ')}${result.failed.length > 3 ? '…' : ''}`;
  if (result.notReached) s += `. NOT reached at ${result.notReached} venue(s), run it again`;
  if (result.unmapped && result.unmapped.length) s += `. No equivalent at: ${result.unmapped.slice(0, 3).join('; ')}${result.unmapped.length > 3 ? '…' : ''}`;
  if (result.stopped) s += '. Stopped early';
  s = s.charAt(0).toUpperCase() + s.slice(1) + '.';
  // Whole sentences of their own, after the summary (15 Dec 2026: one name, one item at a site).
  const taken = shareNameTakenSummary(result.nameTaken);
  return taken ? `${s} ${taken}` : s;
}

/** What the confirm box says before anything moves. */
export function bulkScopeConfirmWords(count, scope, venues) {
  const what = scope === 'local'
    ? `set ${count} product${count === 1 ? '' : 's'} to Local at this venue only. Copies at other venues are left as they are`
    : scope === 'shared'
      ? `share ${count} product${count === 1 ? '' : 's'} with every venue in your ${activeWord('organisation')}${venues ? ` (${venues} other venue${venues === 1 ? '' : 's'})` : ''}. Each venue can then override price, category and image`
      : `make ${count} product${count === 1 ? '' : 's'} Global: managed centrally, no overrides at any venue${venues ? ` (${venues} other venue${venues === 1 ? '' : 's'})` : ''}`;
  return `This will ${what}. It runs one product at a time and cannot be undone in one click. Continue?`;
}


/**
 * Which organisation masters have no copy at a venue yet (23 Sep 2026, Peter:
 * "if we add a new location these products hit that location also").
 * A copy at a venue is `<master id>_<last 8 of the venue id>`.
 */
export function missingMasters(masters, presentIds, venueId) {
  const suffix = String(venueId || '').slice(-8);
  const present = new Set(presentIds || []);
  return (masters || []).filter((m) => m && !m.archived && !m.parent_id && !isOptionOnlyItem(m)
    && ['shared', 'global'].includes(m.scope || 'local')
    && (!m.master_id || m.master_id === m.id)
    && String(m.location_id) !== String(venueId)
    && !present.has(`${m.id}_${suffix}`));
}

/**
 * Rule 12 (lib/menuRules.js shareCopyNameCheck, 15 Dec 2026 review): of the masters missing at a
 * venue, the ones the venue already has its own live item of that name for. A share never copies
 * those there ('skip'), so they were listed as "not here yet" for good and every Pull was refused
 * again. The same check the share makes, on the same names, so the two never disagree.
 *   masters    missingMasters' answer
 *   venueRows  the venue's live items (id, name, menu_name, type, parent_id, archived, master_id)
 * Returns { missing, held: [{ master, clash }] }: missing is what a Pull can bring in.
 */
export function splitHeldByName(masters, venueRows, venueId) {
  const suffix = String(venueId || '').slice(-8);
  const missing = [];
  const held = [];
  for (const m of masters || []) {
    if (!m) continue;
    const masterId = m.master_id || m.id;
    const check = shareCopyNameCheck(venueRows, { name: itemDisplayName(m).trim(), type: m.type || 'simple', ownIds: [`${masterId}_${suffix}`], masterId });
    if (check?.action === 'skip') held.push({ master: m, clash: check.clash });
    else missing.push(m);
  }
  return { missing, held };
}

/** One plain line for splitHeldByName's held list ('' when there are none). */
export function heldByNameWords(held) {
  const list = (Array.isArray(held) ? held : []).filter((h) => h && h.master);
  if (!list.length) return '';
  const rule = 'Two items at one site cannot share a name.';
  if (list.length === 1) {
    const name = itemDisplayName(list[0].master).trim();
    const own = itemDisplayName(list[0].clash).trim() || name;
    return `"${name}" is shared from another venue, but this venue already has its own item called "${own}", so it was not copied here. ${rule} Rename one of them to get both.`;
  }
  const names = list.map((h) => itemDisplayName(h.master).trim());
  const shown = names.length > 5 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', ');
  return `${list.length} shared products from your other venues were not copied here, because this venue already has its own item of the same name: ${shown}. ${rule} Rename one of each pair to get both.`;
}

// src/lib/msm/msmBringIn.js
//
// MULTI SITE MENU, ROUND 2 (17 Oct 2026, v5.11.75, design 3.1): BRING A SITE'S OWN PRODUCTS INTO THE
// MULTI SITE MENU. Pure, tested (msmBringIn.test.js).
//
// A site sells products the Multi site menu does not manage (made there by hand, or left out at the
// first import). For each one the person picks:
//   * "Link to Latte": it becomes this site's copy of Latte in the Multi site menu, or
//   * "Bring in as a new product": a new Multi site menu product, on at this site only.
// It goes into the draft as product (and size) creates and product_site creates carrying the
// EXISTING venue item id. The option groups it uses come in with it: a group the Multi site menu
// already manages here is used as it is; a group with the same family or name that is not here yet
// is linked (its options matched by sub item and name, a site option the group does not have comes
// in as a new option on at this site only); otherwise it comes in as a new group. "Then ask" groups
// first.
//
// THE RULE: BRINGING IN WRITES NOTHING AT THE SITE. Every value the site has that differs from the
// Multi site menu's becomes this site's own (kept, its own price, an option off or its own name), worked
// out with the real planner (msmPlan.planSite) with every field of everything brought in touched,
// until it plans zero writes. If it cannot get there, nothing is staged and the reason is said in
// words. The guard in the database refuses a venue item that is already managed.
//
// BRING IN THIS GROUP (2 Nov 2026, v5.12.29): the same for one of a site's own option groups (a
// modifier group at the venue the Multi site menu does not manage). A site built its groups by hand and
// had no way to get them into the Multi site menu: Bring in only carried a group riding on a product, and
// a site's own group is not drift, so the Sites screen said "in sync". Now the Sites screen lists
// them (ownGroups) with "Link to Which syrup" or "Bring in as a new group" (bringInGroupChanges):
// the same rules, the same machinery, the same proof. Head office then puts the group on products
// with Add to products on the group and publishes.

import { planSite, touchedFromChanges, groupOptionRows } from '../../../supabase/functions/_shared/msmPlan.js';
import { applyChanges } from '../../../supabase/functions/_shared/msmDiff.js';
import { deepChains, centralGroups, NESTED_WORDS, chainWords } from '../../../supabase/functions/_shared/nestedGroups.js';
import { MAIN_MENU, extraMenus, extraMenuAt, menuKeysValue } from '../../../supabase/functions/_shared/msmMenus.js';
import { touchEverything, comboWithSteps } from '../../../supabase/functions/_shared/msmImport.js';
// 5.12.124: a site's Combo comes in WITH its steps (the same rules as everywhere: src/lib/combo.js).
import { comboStepsOf, comboColumnValue, comboProductIds, mapStepProducts, stepProductBlock, stepsSummary, unmetSteps, stepIncluded } from '../combo.js';
import { comboColumnReady } from './msmComboRows.js';
import { importTaxByType, sizeKeptTax, mapRateDescriptor } from '../../../supabase/functions/_shared/msmTax.js';
import {
  familyOf, normName, has, samePrice, sameValue, money2, KEPT_COLUMNS, GROUP_KEPT_COLUMNS, PUBLISHED_CHANNELS,
} from '../../../supabase/functions/_shared/msmModel.js';
import { activeTaxText } from '../taxWords.js';

const listOf = (v) => (Array.isArray(v) ? v : []);
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const gidOf = (a) => (typeof a === 'string' ? a : a && typeof a === 'object' ? (a.groupId ?? a.id ?? null) : null);
const nameOf = (row) => row?.menu_name || row?.name || 'A product';
const optionOnly = (row) => row?.type === 'subitem' && row?.sold_alone !== true;


const defaultUuid = () => {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
};

// The venue categories in the venue menu the Multi site menu writes into (by menu_id or a link), with
// their parents: a product of a site's second menu (catering, say) is never offered.
// 5.12.116: with several menus in the Multi site menu, every menu it manages at the site counts (its
// main one and its other menus there), so a product of the site's Catering menu IS offered once
// the Multi site menu has a Catering menu matched to it.
function categoriesInMenu(raw, venueMenuId, alsoMenuIds = []) {
  const cats = listOf(raw?.categories);
  const mine = new Set([venueMenuId, ...listOf(alsoMenuIds)].filter(Boolean));
  const linked = new Set(listOf(raw?.links).filter((l) => mine.has(l.menu_id)).map((l) => l.category_id));
  const byId = new Map(cats.map((c) => [c.id, c]));
  const out = new Set(cats.filter((c) => mine.has(c.menu_id) || linked.has(c.id)).map((c) => c.id));
  for (const id of [...out]) { let p = byId.get(id)?.parent_id, n = 0; while (p && byId.has(p) && n++ < 20) { out.add(p); p = byId.get(p).parent_id; } }
  return { inMenu: out, known: new Set(cats.map((c) => c.id)) };
}

/**
 * The site's own products (not managed by the Multi site menu), each with what it looks like.
 *   central   the Multi site menu (the draft applied)
 *   raw       readVenueRaw(...) of that site
 * Returns [{ id, name, row, sizes, archived, match: { productId, name, how } | null, groups: [names] }],
 * products on sale first, then by name. Sizes come with their product; option only sub items come
 * with the options that use them (never listed alone).
 */

// 30 Dec 2026: what is brought in may not make a group nested inside a nested group ("Then ask"
// two levels deep): no ordering screen shows the second level. Words when it would, else null.
function tooDeepWords(central, changes) {
  const key = (c) => `${c.parentId}|${c.childId}|${c.grandId}`;
  const before = new Set(deepChains(centralGroups(central)).map(key));
  const made = deepChains(centralGroups(applyChanges(central, changes).central)).filter((c) => !before.has(key(c)));
  return made.length ? `${chainWords(made[0])} ${NESTED_WORDS.refused} At the site, set the nested group on "${made[0].parentName}" or on "${made[0].childName}" to None first. Nothing was added to the draft.` : null;
}

export function ownProducts(central, locationId, raw) {
  const managed = new Set(listOf(central?.productSites).filter((ps) => ps.location_id === locationId).map((ps) => ps.venue_item_id));
  const site = listOf(central?.sites).find((s) => s.location_id === locationId);
  const { inMenu, known } = categoriesInMenu(raw, site?.venue_menu_id || null, extraMenusHere(central, locationId, raw).map((x) => x.venueMenuId));
  const items = listOf(raw?.items).filter(Boolean);
  const groupName = new Map(listOf(raw?.groups).map((g) => [g.id, g.name || 'Options']));
  const out = [];
  for (const row of items) {
    if (managed.has(row.id) || row.parent_id || optionOnly(row) || row.type === 'spacer' || String(row.id).startsWith('demo-')) continue;
    const cats = [row.cat, ...listOf(row.cats)].filter((c) => c && known.has(c));
    if (cats.length && !cats.some((c) => inMenu.has(c))) continue;          // another menu at the site
    const sizes = items.filter((i) => i.parent_id === row.id && !managed.has(i.id));
    out.push({
      id: row.id, name: nameOf(row), row, sizes, archived: row.archived === true,
      match: matchFor(central, locationId, row),
      groups: [...new Set(listOf(row.assigned_modifier_groups).map(gidOf).filter(Boolean).map((g) => groupName.get(g)).filter(Boolean))],
    });
  }
  return out.sort((a, b) => (Number(a.archived) - Number(b.archived)) || a.name.localeCompare(b.name));
}

// "Looks like Latte in the Multi site menu": the same shared family, else the same normalised name and
// type, among products not at this site yet (a product has one row per site).
/** The Multi site menu's other menus that are at this site: [{ id, venueMenuId }] (5.12.116). */
function extraMenusHere(central, loc, raw) {
  const menus = new Map(listOf(raw?.menus).filter(Boolean).map((m) => [m.id, m]));
  return extraMenus(central?.menu).map((m) => ({ id: m.id, venueMenuId: extraMenuAt(m, loc, menus).id })).filter((x) => x.venueMenuId);
}

function matchFor(central, loc, row) {
  const here = new Set(listOf(central?.productSites).filter((ps) => ps.location_id === loc).map((ps) => ps.product_id));
  const free = listOf(central?.products).filter((p) => p && !p.archived && !p.parent_product_id && !here.has(p.id));
  const fam = familyOf(row);
  const famOf = new Map();
  for (const ps of listOf(central?.productSites)) if (!famOf.has(ps.product_id)) famOf.set(ps.product_id, familyOf({ id: ps.venue_item_id }));
  const byFamily = free.find((p) => p.family_base === fam || famOf.get(p.id) === fam);
  if (byFamily) return { productId: byFamily.id, name: byFamily.menu_name || byFamily.name, how: 'family' };
  const n = normName(nameOf(row));
  const byName = free.find((p) => normName(p.menu_name || p.name) === n && (p.type || 'simple') === (row.type || 'simple'));
  return byName ? { productId: byName.id, name: byName.menu_name || byName.name, how: 'name' } : null;
}

/**
 * The draft changes that bring one of a site's own products in, settled so publishing them writes
 * nothing at the site.
 *   central      the Multi site menu with the draft applied (eff)
 *   locationId   the site
 *   raw          readVenueRaw(...) of that site
 *   venueItemId  the site's product
 *   opts         { linkTo: central product id | null, idGen, siteName }
 * Returns { ok, changes, words: [sentences], problems: [words] }.
 */
export function bringInChanges(central, locationId, raw, venueItemId, opts = {}) {
  const idGen = opts.idGen || defaultUuid;
  const loc = locationId;
  const siteName = opts.siteName || 'this site';
  const items = listOf(raw?.items).filter(Boolean);
  const row = items.find((i) => i.id === venueItemId);
  const fail = (w) => ({ ok: false, changes: [], words: [], problems: [w] });
  if (!row) return fail('That product is no longer at the site. Check the sites again.');
  if (listOf(central?.productSites).some((ps) => ps.location_id === loc && ps.venue_item_id === row.id)) return fail(`${nameOf(row)} is already in the Multi site menu.`);
  if (!listOf(central?.sites).some((s) => s.location_id === loc)) return fail('That site is not in the Multi site menu yet. Add the site first.');
  const link = opts.linkTo ? listOf(central?.products).find((p) => p.id === opts.linkTo && !p.archived) : null;
  if (opts.linkTo && !link) return fail('The product to link to is not in the Multi site menu any more.');
  if (link && listOf(central?.productSites).some((ps) => ps.product_id === link.id && ps.location_id === loc)) return fail(`${link.name} is already at ${siteName}. Bring this one in as a new product instead.`);

  const changes = [];
  const words = [];
  const C = applyChanges(central, []).central;          // a working copy we add to as we go
  const productOfItem = new Map(listOf(C.productSites).filter((ps) => ps.location_id === loc).map((ps) => [ps.venue_item_id, ps.product_id]));
  const groupsHere = new Map(listOf(raw?.groups).filter(Boolean).map((g) => [g.id, g]));
  const affected = { products: new Set(), groups: new Set() };
  const siteRows = { ps: new Map(), gs: new Map(), os: new Map() };   // our create changes, to settle
  const { productFields, addProductSite, mapGroup } = bringMachinery({ C, changes, loc, raw, items, idGen, siteName, words, productOfItem, siteRows, affected, groupsHere });

  // ── Products (the product and its sizes) ──────────────────────────────────
  // One top level row of the site, with its sizes, as a product of the Multi site menu: linked to `lk`
  // (a Multi site menu product) or new. The product pressed comes first; a Combo's step products come
  // after it (5.12.124), each exactly as if it had been brought in by itself.
  const brought = [];                    // [{ row, sizes, link }]
  let comboNotHere = [];                 // a Combo's step products that are switched off or gone here
  // One of the site's variants as a variant of Multi site menu product `lk`: the group's variant of that
  // name that is not at this site yet, else a new one on at this site only. (siteRows.ps holds every
  // product this call has put at the site, so nothing is ever taken twice.)
  const bringSize = (lk, s2) => {
    const hit = listOf(C.products).find((p) => p.parent_product_id === lk.id && !p.archived && !siteRows.ps.has(p.id)
      && normName(p.menu_name || p.name) === normName(nameOf(s2))
      && !listOf(C.productSites).some((ps) => ps.product_id === p.id && ps.location_id === loc));
    if (hit) { addProductSite(hit.id, s2, hit); return; }
    const sid = idGen();
    const f = productFields(s2, lk.id);
    changes.push({ target: 'product', entity_id: sid, location_id: null, op: 'create', after: f });
    C.products.push({ id: sid, ...f });
    addProductSite(sid, s2, f);
    words.push(`${nameOf(s2)} comes in as a new variant of ${lk.name}, on at ${siteName} only.`);
  };
  const bringOne = (r, lk, first) => {
    let id;
    const sz = items.filter((i) => i.parent_id === r.id && !productOfItem.has(i.id));
    const say = (w) => (first ? words.unshift(w) : words.push(w));
    if (lk) {
      id = lk.id;
      addProductSite(id, r, lk);
      for (const s2 of sz) bringSize(lk, s2);
      say(`${nameOf(r)} at ${siteName} becomes ${siteName}'s copy of ${lk.menu_name || lk.name}.`);
    } else {
      id = idGen();
      const f = productFields(r, null);
      changes.push({ target: 'product', entity_id: id, location_id: null, op: 'create', after: f });
      C.products.push({ id, ...f });
      addProductSite(id, r, f);
      for (const s2 of sz) {
        const sid = idGen();
        const sf = productFields(s2, id);
        changes.push({ target: 'product', entity_id: sid, location_id: null, op: 'create', after: sf });
        C.products.push({ id: sid, ...sf });
        addProductSite(sid, s2, sf);
      }
      say(`${nameOf(r)} comes into the Multi site menu as a product on at ${siteName} only${sz.length ? `, with its ${sz.length} variant${sz.length === 1 ? '' : 's'}` : ''}.`);
    }
    brought.push({ row: r, sizes: sz, link: lk });
    return id;
  };
  const mainId = bringOne(row, link, true);

  // ── A Combo's steps come with it (5.12.124, stage 2 of Combo products) ─────
  // Peter, 27 Nov 2026: "make sure its also in the multi site menu manager properly". The site's
  // steps list the site's own items. In the Multi site menu each becomes a product of the Multi site menu:
  // the one that item already is at this site, or, for a product the Multi site menu does not manage
  // yet, that product brought in with the Combo (linked to the group product that looks like it,
  // else new, exactly as Bring in all does). A step product that cannot come in stops the Combo,
  // in words, and nothing is added to the draft. A product that is no longer at the site is left
  // out of the step (the settle below then keeps the site's own list, so nothing changes there).
  if (comboWithSteps(row)) {
    // The Multi site menu can hold steps once SQL 20261216a has run (its products then carry the column).
    // Before that the database would refuse the draft with a code: it is said here, in words. (A
    // Multi site menu with no products yet cannot tell either way, and is let through.)
    if (listOf(C.products).length && !comboColumnReady(C.products)) return fail(`${nameOf(row)} is a Combo with steps. The Multi site menu can hold its steps once one database update has run (SQL 20261216a). Ask ServOS to run it. Nothing was added to the draft.`);
    const steps0 = comboStepsOf(row.combo);
    const stepNameOf = new Map();
    for (const st of steps0) for (const x of st.products) if (!stepNameOf.has(x.itemId)) stepNameOf.set(x.itemId, st.name);
    const notHere = [];                    // step products that cannot be picked at the site today
    // Only products on the menus the Multi site menu writes into at this site come in (review of 27 Nov
    // 2026: a step product from the site's Catering menu came in and then blocked the publish).
    const siteHere = listOf(C.sites).find((x) => x.location_id === loc);
    const { inMenu, known } = categoriesInMenu(raw, siteHere?.venue_menu_id || null, extraMenusHere(C, loc, raw).map((x) => x.venueMenuId));
    const onThisMenu = (r) => { const cats = [r.cat, ...listOf(r.cats)].filter((c) => c && known.has(c)); return !cats.length || cats.some((c) => inMenu.has(c)); };
    for (const iid of comboProductIds(row.combo)) {
      const it = items.find((i) => i.id === iid);
      if (!it) { notHere.push(null); continue; }               // gone from the site: the POS never offers it
      const stop = (why) => fail(`${nameOf(row)} cannot come in yet. Its step "${stepNameOf.get(iid)}" lists ${nameOf(it)}: ${why} Nothing was added to the draft.`);
      // What no step may hold (another Combo, an option only sub item, a pizza builder product): the
      // POS never offers it and the Multi site menu would refuse the step, so it is said here, in words.
      const bad = stepProductBlock(it, { comboId: row.id });
      if (bad) return stop(`${bad} Take it out of the step at ${siteName} first.`);
      if (it.archived === true) notHere.push(nameOf(it));      // switched off here: listed, never offered
      if (productOfItem.has(iid)) continue;                    // the Multi site menu has it here already
      if (it.archived === true) continue;                      // switched off and the site's own: it stays out
      // A linked Combo keeps the Multi site menu's steps (the site keeps its own, below): nothing more
      // needs to come in for it (review: products were brought in that nothing would use).
      if (link) continue;
      const top = it.parent_id ? items.find((i) => i.id === it.parent_id) : it;
      if (!top) return stop(`it is a variant of a product that is no longer at the site. Take it out of the step at ${siteName} first.`);
      if (String(top.id).startsWith('demo-')) return stop('it is a demo product.');
      const why = top === it ? null : stepProductBlock(top, { comboId: row.id });
      if (why) return stop(`${why} Take it out of the step at ${siteName} first.`);
      if (!onThisMenu(top)) return stop(`it is on another of ${siteName}'s menus, not the one the Multi site menu manages there. Take it out of the step, or move it onto that menu at ${siteName}, first.`);
      // A variant the site added to a product the Multi site menu already has here: it comes in as a
      // variant of that product (the step lists the variant, so the product alone is not enough).
      if (productOfItem.has(top.id)) {
        const parent = listOf(C.products).find((p) => p.id === productOfItem.get(top.id) && !p.archived);
        if (!parent) return stop(`its product is no longer in the Multi site menu. Take it out of the step at ${siteName} first.`);
        bringSize(parent, it);
        brought.push({ row: it, sizes: [], link: parent });
        continue;
      }
      const m = matchFor(C, loc, top);
      const lk = m && !siteRows.ps.has(m.productId) ? (listOf(C.products).find((p) => p.id === m.productId && !p.archived) || null) : null;
      // The group product it looks like must be one a step may hold (review: a family match can be a
      // sub item that is only an option in the Multi site menu).
      if (lk && stepProductBlock(lk, {})) return stop(`it is the Multi site menu's ${lk.menu_name || lk.name}, which no step may hold there (${stepProductBlock(lk, {})}) Change that in the Multi site menu first.`);
      bringOne(top, lk, false);
    }
    // A NEW Combo takes the site's steps, with every product swapped for the Multi site menu's. A linked
    // one keeps the Multi site menu's steps (the site's own are kept by the settle below when they differ).
    if (!link) {
      const { steps: mapped, left: leftOut } = mapStepProducts(steps0, (iid) => productOfItem.get(iid) || null);
      // 5.12.176: an included item is always in the Combo. One that cannot come in stops it, in words.
      const lostIncluded = leftOut.find((l) => steps0.some((s) => s.id === l.stepId && stepIncluded(s)));
      if (lostIncluded) {
        const off = [...new Set(notHere.filter(Boolean))];
        return fail(`${nameOf(row)} cannot come in yet. An included item of "${lostIncluded.stepName}" cannot come into the Multi site menu${off.length ? ` (${off.slice(0, 3).join(', ')} ${off.length === 1 ? 'is' : 'are'} switched off at ${siteName})` : ''}. Turn it on at ${siteName}, or take it out of the step, first. Nothing was added to the draft.`);
      }
      // A step customers must answer that would have too few products in the Multi site menu (its
      // products are switched off at the site, or gone) would block every publish of the draft: it
      // stops here, in words (review of 27 Nov 2026).
      for (const u of unmetSteps(mapped)) {
        const off = [...new Set(notHere.filter(Boolean))];
        return fail(`${nameOf(row)} cannot come in yet. Its step "${u.step.name}" must be answered, ${u.need > 1 ? `needs ${u.need} different products` : 'needs a product'}, and ${u.have ? `only ${u.have} can` : 'none can'} come into the Multi site menu${off.length ? ` (${off.slice(0, 3).join(', ')} ${off.length === 1 ? 'is' : 'are'} switched off at ${siteName})` : ''}. Turn ${u.need > 1 ? 'them' : 'one'} on at ${siteName}, or let customers skip that step, first. Nothing was added to the draft.`);
      }
      const pc = changes.find((c) => c.target === 'product' && c.entity_id === mainId);
      const steps = comboColumnValue(mapped);
      if (pc && steps) {
        pc.after.combo = steps;
        const cp = C.products.find((p) => p.id === mainId);
        if (cp) cp.combo = steps;
        words.push(`Its steps come with it: ${stepsSummary(steps)}.`);
      }
    }
    comboNotHere = notHere;
  }

  // ── Option groups (Then ask first) ────────────────────────────────────────
  const problems = [];

  const usedGroups = new Set();
  for (const bt of brought) for (const r of [bt.row, ...bt.sizes]) for (const a of listOf(r.assigned_modifier_groups)) { const g = gidOf(a); if (g) usedGroups.add(g); }
  const mapped = new Map();
  for (const vgid of usedGroups) { const g = mapGroup(vgid); if (g) mapped.set(vgid, g); }
  // A NEW product takes the site's groups, mapped (a linked product keeps the Multi site menu's; the
  // site's own list is kept by the settle below).
  for (const bt of brought) {
    if (bt.link) continue;
    for (const r of [bt.row, ...bt.sizes]) {
      const pid = productOfItem.get(r.id);
      const pc = changes.find((c) => c.target === 'product' && c.entity_id === pid);
      if (!pc) continue;
      pc.after.modifier_groups = listOf(r.assigned_modifier_groups).map((a) => {
        const g = mapped.get(gidOf(a));
        if (!g) return null;
        return typeof a === 'string' ? { groupId: g } : { ...a, groupId: g };
      }).filter(Boolean);
    }
  }

  // ── The settle: every value that differs becomes the site's own, until nothing is written ──
  const vItem = new Map(items.map((i) => [i.id, i]));
  const last = settleAtSite({ central, changes, loc, raw, affected, siteRows, groupsHere, items });
  const { follow, rest } = stepFollowUps(last.lines, affected.products);
  if (rest.length) {
    for (const l of rest.slice(0, 3)) problems.push(`${l.table === 'groups' ? 'An option group' : nameOf(vItem.get(l.id) || row)} at ${siteName} would change (${String(l.column).replace(/[()._]/g, ' ').trim()}), so nothing was added to the draft. Tell ServOS if this stays.`);
    return { ok: false, changes: [], words: [], problems };
  }
  // A problem that would block the publish at the site (a copy on another of its menus, say) stops
  // it here, in its own words (review of 27 Nov 2026: Bring in said ok and the publish then failed).
  const blocks = blockingFor(last.problems, affected.products);
  if (blocks.length) return { ok: false, changes: [], words: [], problems: blocks.slice(0, 3).map((pr) => `${pr.words} Nothing was added to the draft.`) };
  words.push(...followUpWords(follow, C, affected.products, siteName));
  // What the site keeps, in words.
  const keptCols = new Set();
  let noPrice = false;
  for (const c of siteRows.ps.values()) {
    for (const k of Object.keys(c.after.kept || {})) { if (k === 'no_price') noPrice = true; else keptCols.add(k); }
    if (c.after.price != null) keptCols.add('price');
  }
  if (noPrice) words.push(`"${nameOf(row)}" has no price at ${siteName}, and keeps none there until someone sets one in the Multi site menu.`);
  // 5.12.124: a new Combo whose steps the site keeps. The usual reason is a step that lists a
  // product switched off (or gone) there: the Multi site menu leaves it out there, the site's own list
  // still names it, and bringing in never writes at the site. Said, so nobody wonders why later.
  if (!link && has(siteRows.ps.get(mainId)?.after?.kept, 'combo')) {
    const named = [...new Set(comboNotHere.filter(Boolean))];
    const why = named.length ? ` (${named.slice(0, 3).join(', ')}${named.length > 3 ? ' and more' : ''} ${named.length === 1 ? 'is' : 'are'} switched off there)`
      : comboNotHere.length ? ' (a step lists a product that is no longer there)' : '';
    words.push(`${siteName} keeps its own steps for ${nameOf(row)}${why}. Changes to the steps in the Multi site menu reach ${siteName} once you tell it to use the group's.`);
  }
  if (keptCols.size && link) {
    const w = { price: 'its own price', cat: 'its own category', name: 'its own name', menu_name: 'its own name', image: 'its own photo', tax_rate_id: activeTaxText('its own VAT'), tax_overrides: activeTaxText('its own VAT by order type'), assigned_modifier_groups: 'its own option groups', combo: 'its own steps', description: 'its own description', allergens: 'its own allergens' };
    const list = [...new Set([...keptCols].map((k) => w[k] || 'some settings of its own'))];
    const said = list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
    words.push(`${siteName} keeps ${said}, so nothing changes there until someone changes it in the Multi site menu.`);
  } else {
    words.push(`Nothing changes at ${siteName}: the POS keeps selling it exactly as it does now.`);
  }
  const deepWords = tooDeepWords(central, changes);
  if (deepWords) return fail(deepWords);
  return { ok: true, changes: orderForGuard(changes), words, problems: [], productId: mainId };
}

// ── A Combo the Multi site menu already has here offers what was brought in (review of 27 Nov 2026) ──
// Bringing a product in can make a Combo of the Multi site menu, already at this site, offer it in its
// steps: the group's own rule, published as any change is (the preview names it). Those lines are
// not "something at the site would change behind your back", so they never stop Bring in; they are
// said in words instead. Every other line still does.
function stepFollowUps(lines, broughtIds) {
  const follow = [], rest = [];
  for (const l of listOf(lines)) {
    if (l.table === 'items' && l.column === 'combo' && l.productId && !broughtIds.has(l.productId)) follow.push(l); else rest.push(l);
  }
  return { follow, rest };
}
// The Multi site menu products a set of Bring in changes puts at this site.
function broughtIn(changes, loc) {
  return new Set(listOf(changes).filter((c) => c && c.target === 'product_site' && c.op === 'create' && c.location_id === loc).map((c) => c.entity_id));
}
function followUpWords(follow, C, broughtIds, siteName) {
  const nameOfP = (id) => { const p = listOf(C?.products).find((x) => x && x.id === id); return p ? (p.menu_name || p.name || 'A Combo') : 'A Combo'; };
  const out = [];
  for (const l of listOf(follow)) {
    const combo = listOf(C?.products).find((x) => x && x.id === l.productId);
    const joined = comboProductIds(combo?.combo).filter((id) => broughtIds.has(id)).map(nameOfP);
    out.push(`${nameOfP(l.productId)} at ${siteName} will offer ${joined.length ? joined.join(', ') : 'it'} in its steps once this is published.`);
  }
  return [...new Set(out)];
}
// The problems of the settled plan that would block the publish for a product brought in.
function blockingFor(problems, broughtIds) {
  return listOf(problems).filter((pr) => pr && pr.level === 'block' && pr.productId && broughtIds.has(pr.productId));
}

// In the order the database guard checks references: a group before the products that use it, a
// product before its site rows and the options that offer it, an option before its site rows.
function orderForGuard(changes) {
  const RANK = { category: -1, modifier_group: 0, product: 1, product_site: 2, modifier_group_site: 3, modifier_option: 4, modifier_option_site: 5 };
  // 5.12.124: a Combo with steps goes after the other products, so the products its steps name are
  // in the draft before it (the guard checks each one is in the Multi site menu or new in this draft).
  const rank = (c) => RANK[c.target] + (c.target === 'product' && c.after && c.after.combo ? 0.5 : 0);
  return changes.map((c, i) => ({ c, i })).sort((a, b) => (rank(a.c) - rank(b.c)) || (a.i - b.i)).map((x) => x.c);
}

// "Looks like Which syrup in the Multi site menu": the same shared family, else the same normalised
// name, among groups not at this site yet. The one rule for a product's groups, a Then ask group
// and Bring in this group.
function groupLike(C, loc, vg) {
  const fam = familyOf(vg);
  const free = listOf(C?.groups).filter((g) => g && !g.archived && !listOf(C?.groupSites).some((gs) => gs.group_id === g.id && gs.location_id === loc));
  const byFamily = free.find((g) => g.family_base === fam);
  if (byFamily) return { group: byFamily, how: 'family' };
  const byName = free.find((g) => normName(g.name) === normName(vg.name));
  return byName ? { group: byName, how: 'name' } : null;
}

// The machinery Bring in (a product, its sizes and its groups), Bring in this group, Bring the sub
// items in and Bring in all share. It adds to ctx.changes, ctx.C (the working copy), ctx.siteRows,
// ctx.affected and ctx.words as it goes.
//   ctx: { C, changes, loc, raw, items, idGen, siteName, words, productOfItem, siteRows, affected, groupsHere }
function bringMachinery(ctx) {
  const { C, changes, loc, raw, items, idGen, siteName, words, productOfItem, siteRows, affected, groupsHere } = ctx;
  const vItem = new Map(items.map((i) => [i.id, i]));
  const ratesOf = () => listOf(raw?.taxRates);
  // THE CATEGORY COMES IN TOO (5.12.102). Peter, Mozz, 25 Nov 2026: "I just brought in some items
  // from sandy that have categories but it hasnt pulled the category in". Only a category the group
  // menu already had at this site was known; any other left the product with NO category (Sandy's
  // Caesar Salad, Garden Salad, Cheese Bread and Garlic Bread). Now, in this order:
  //   1. the group category already mapped to the site's category;
  //   2. a group category of the same name and parent that has no category at this site yet;
  //   3. a new group category, a copy of the site's (name, icon, colour, order), its parent first.
  // In 2 and 3 publish maps it to the site's own category (msmPlan ensureCategory takes it, it does
  // not make a second one), so nothing is written at the site.
  const vCats = new Map(listOf(raw?.categories).filter(Boolean).map((c) => [c.id, c]));
  // The Multi site menu's menus a site's category is on (null = the main menu only, or no other menus).
  const menuKeysAtSite = (v) => {
    const extras = extraMenusHere(C, loc, raw);
    if (!extras.length) return null;
    const mainVid = listOf(C.sites).find((x) => x.location_id === loc)?.venue_menu_id || null;
    const on = (mid) => !!mid && (v.menu_id === mid || listOf(raw?.links).some((l) => l.menu_id === mid && l.category_id === v.id));
    const keys = [];
    if (on(mainVid)) keys.push(MAIN_MENU);
    for (const x of extras) if (on(x.venueMenuId)) keys.push(x.id);
    return menuKeysValue(keys, C.menu);
  };
  const catOf = (vcat, depth = 0) => {
    if (!vcat) return null;
    const mapped = listOf(C.catSites).find((cs) => cs.location_id === loc && cs.venue_category_id === vcat)?.category_id || null;
    if (mapped) return mapped;
    const v = vCats.get(vcat);
    if (!v || depth > 8) return null;
    const parentId = v.parent_id ? catOf(v.parent_id, depth + 1) : null;
    if (v.parent_id && !parentId) return null;      // its parent is not a category at the site: left for a person
    const label = String(v.label ?? '').trim();
    if (!label) return null;
    const here = new Set(listOf(C.catSites).filter((cs) => cs.location_id === loc).map((cs) => cs.category_id));
    const like = listOf(C.categories).find((c) => c && !c.archived && !here.has(c.id)
      && (c.parent_id || null) === (parentId || null) && normName(c.label) === normName(label));
    if (like) return like.id;
    // 5.12.145 (Peter, 28 Nov 2026: the same name "needs to combine them"): a category of this
    // name that this site already has in the Multi site menu takes the product. Never a twin.
    const sameHere = listOf(C.categories).find((c) => c && !c.archived && here.has(c.id)
      && (c.parent_id || null) === (parentId || null) && normName(c.label) === normName(label));
    if (sameHere) {
      words.push(`${siteName} has two categories called "${label}". The product goes into the one the Multi site menu already has, so they are combined.`);
      return sameHere.id;
    }
    const id = idGen();
    const after = {
      label, parent_id: parentId, route_like_id: null, icon: v.icon ?? null, color: v.color ?? null,
      accounting_group: v.accounting_group ?? '', default_course: v.default_course ?? 1, sort_order: v.sort_order ?? 0,
      image: v.image ?? null, archived: false,
    };
    // 5.12.116: a top category comes in on the menus the site has it on (its Catering menu, say),
    // so publish finds the site's own category there and writes nothing.
    if (!parentId) {
      const keys = menuKeysAtSite(v);
      if (keys) after.menu_keys = keys;
    }
    changes.push({ target: 'category', entity_id: id, location_id: null, op: 'create', after, before: {} });
    C.categories = [...listOf(C.categories), { id, ...after }];
    words.push(`The category "${label}" comes into the Multi site menu with it. ${siteName} keeps its own "${label}": nothing changes there.`);
    return id;
  };
  const rateOf = (id) => listOf(raw?.taxRates).find((r) => r.id === id) || null;
  const productFields = (r, parentId) => {
    // 5.12.104: a real tax profile on the site's item comes in as its NAME (no percent), so the
    // group product names it and every site uses its own profile of that name.
    const ownProfile = r.tax_profile_id ? listOf(raw?.taxProfiles).find((x) => x && String(x.id) === String(r.tax_profile_id) && x.active !== false && !(x.generated_from_rate_id ?? x.generatedFromRateId)) : null;
    const rate = ownProfile ? { name: ownProfile.name, rate: null } : (r.tax_rate_id ? rateOf(r.tax_rate_id) : null);
    const channels = {};
    for (const k of PUBLISHED_CHANNELS) channels[k] = num(r.pricing?.[k]);
    return {
      category_id: catOf(r.cat), extra_category_ids: listOf(r.cats).map(catOf).filter(Boolean), parent_product_id: parentId,
      type: r.type || 'simple', name: r.name ?? r.menu_name ?? 'Item', menu_name: r.menu_name ?? null, receipt_name: r.receipt_name ?? null,
      kitchen_name: r.kitchen_name ?? null, description: r.description ?? '', default_price: num(r.pricing?.base) ?? 0,
      default_channels: channels, tax_rate_name: rate ? rate.name : null, tax_rate_percent: rate && rate.rate != null ? Number(rate.rate) : null,
      allergens: listOf(r.allergens), tags: listOf(r.tags), image: r.image ?? null, modifier_groups: [],
      visibility: r.visibility ?? null, sold_alone: !!r.sold_alone, item_code: r.item_code ?? null, site_only_location_id: null,
      archived: false, sort_order: r.sort_order ?? 0, family_base: familyOf(r),
      tax_by_type: parentId ? null : importTaxByType([{ loc, row: r }], ratesOf, loc).taxByType,
    };
  };
  const addProductSite = (pid, r, product) => {
    const price = num(r.pricing?.base);
    const ch = {};
    for (const k of PUBLISHED_CHANNELS) {
      const v = num(r.pricing?.[k]);
      const def = num(product?.default_channels?.[k]);
      if (v != null && !samePrice(v, def)) ch[k] = v;
    }
    // VAT by order type: what this site has that differs from the product's, and its other keys
    // (counter, drive-thru, collection, an explicit null), kept as they are (as the import does).
    const hasOwnTax = r.tax_overrides && typeof r.tax_overrides === 'object' && Object.keys(r.tax_overrides).length;
    // A size follows its product's row at the site (17 Oct recheck): it keeps only what differs.
    const sizeOf = product?.parent_product_id && r.parent_id ? items.find((i) => i && i.id === r.parent_id) : null;
    const taxKept = sizeOf ? sizeKeptTax(r, sizeOf)
      : hasOwnTax ? importTaxByType([{ loc, row: r }], ratesOf, loc, product?.tax_by_type || {}).kept.get(loc) : null;
    const after = {
      venue_item_id: r.id, active: r.archived !== true,
      price: price == null || samePrice(price, product?.default_price) ? null : price,
      channel_prices: Object.keys(ch).length ? ch : null, kept: taxKept ? { tax_overrides: taxKept } : {},
    };
    const c = { target: 'product_site', entity_id: pid, location_id: loc, op: 'create', after };
    changes.push(c);
    siteRows.ps.set(pid, c);
    productOfItem.set(r.id, pid);
    affected.products.add(pid);
  };


  // AN OPTION'S SUB ITEM (2 Nov 2026, 5.12.31). A site option points at a sub item of the site's
  // own (Gouda, say). It used to stay the site's own link (kept item_link, product_id null), so head
  // office could not pick Gouda for another group or send it to another site, and the Multi site menu did
  // not manage it. Now it comes in as a product: linked to the Multi site menu product that looks like it
  // (same family, or same name and kind) or new (type and sold on its own as the row is, hidden on the
  // menus when the row says nothing), with a product site carrying the EXISTING venue item id, so the
  // option's product_id points at it and publishing writes nothing. A sub item already managed here
  // is used, never doubled. A size, a product with sizes or a demo row stays the site's own link.
  // Returns the Multi site menu product id, or null.
  function bringSubItem(itemId) {
    if (!itemId) return null;
    if (productOfItem.has(itemId)) return productOfItem.get(itemId);
    const r = vItem.get(itemId);
    if (!r || r.parent_id || r.type === 'spacer' || String(r.id).startsWith('demo-') || items.some((i) => i && i.parent_id === r.id)) return null;
    const m = matchFor(C, loc, r);
    const existing = m ? listOf(C.products).find((p) => p.id === m.productId) : null;
    if (existing) {
      addProductSite(existing.id, r, existing);
      words.push(`Sub item ${nameOf(r)} at ${siteName} becomes ${siteName}'s copy of the Multi site menu's ${existing.menu_name || existing.name}.`);
      return existing.id;
    }
    const pid = idGen();
    const f = productFields(r, null);
    if (!f.visibility) f.visibility = { pos: false, kiosk: false, online: false, onlineDelivery: false };
    changes.push({ target: 'product', entity_id: pid, location_id: null, op: 'create', after: f });
    C.products.push({ id: pid, ...f });
    addProductSite(pid, r, f);
    words.push(`Sub item ${nameOf(r)} comes into the Multi site menu too, on at ${siteName} only.`);
    return pid;
  }
  const centralOfVenueGroup = new Map(listOf(C.groupSites).filter((gs) => gs.location_id === loc).map((gs) => [gs.venue_group_id, gs.group_id]));
  const visiting = new Set();
  // link: undefined = the Multi site menu group that looks like it, if any (a product's groups, a Then
  // ask group); null = a new group whatever is there; a Multi site menu group = that one (Bring in this
  // group's choice). top = the group the person pressed (its own sentence).
  function mapGroup(vgid, link, top = false) {
    if (centralOfVenueGroup.has(vgid)) return centralOfVenueGroup.get(vgid);
    const vg = groupsHere.get(vgid);
    if (!vg || visiting.has(vgid)) return null;
    visiting.add(vgid);
    for (const e of listOf(vg.options)) if (e && e.subGroupId) mapGroup(e.subGroupId);
    const existing = link === undefined ? (groupLike(C, loc, vg)?.group || null) : link;
    let gid;
    if (existing) {
      gid = existing.id;
      const gsC = { target: 'modifier_group_site', entity_id: gid, location_id: loc, op: 'create', after: { venue_group_id: vg.id, kept: {} } };
      changes.push(gsC);
      siteRows.gs.set(gid, gsC);
      C.groupSites.push({ group_id: gid, location_id: loc, venue_group_id: vg.id, kept: {} });
      centralOfVenueGroup.set(vg.id, gid);
      linkOptions(existing, vg);
      words.push(`${vg.name || 'An option group'} at ${siteName} becomes ${siteName}'s copy of the Multi site menu's ${existing.name}.`);
    } else {
      gid = idGen();
      const g = { name: vg.name || 'Options', min: Number(vg.min ?? 0), max: Number(vg.max ?? 1), selection_type: vg.selection_type || 'single', sort_order: Number(vg.sort_order ?? 0), family_base: familyOf(vg) };
      changes.push({ target: 'modifier_group', entity_id: gid, location_id: null, op: 'create', after: g });
      C.groups.push({ id: gid, archived: false, options: [], ...g });
      const gsC = { target: 'modifier_group_site', entity_id: gid, location_id: loc, op: 'create', after: { venue_group_id: vg.id, kept: {} } };
      changes.push(gsC);
      siteRows.gs.set(gid, gsC);
      C.groupSites.push({ group_id: gid, location_id: loc, venue_group_id: vg.id, kept: {} });
      centralOfVenueGroup.set(vg.id, gid);
      let i = 0;
      for (const e of listOf(vg.options)) {
        if (!e || typeof e !== 'object' || e.id == null || e.id === '') continue;
        newOption(gid, e, i++, true);
      }
      words.push(top
        ? `Option group ${vg.name || 'Options'} comes into the Multi site menu, on at ${siteName} only, with its ${i} option${i === 1 ? '' : 's'}.`
        : `Option group ${vg.name || 'Options'} comes in too (new in the Multi site menu, at ${siteName} only).`);
    }
    affected.groups.add(gid);
    visiting.delete(vgid);
    return gid;
  }
  // A site option the Multi site menu does not have: a new option, on here (same venue id), off elsewhere.
  function newOption(gid, e, sortOrder, onlyHere) {
    const oid = idGen();
    const pid = bringSubItem(e.itemId);
    const sub = e.subGroupId ? centralOfVenueGroup.get(e.subGroupId) || null : null;
    const o = { group_id: gid, name: e.name ?? 'Option', price: Number(e.price ?? 0), product_id: pid, sub_group_id: sub, sort_order: sortOrder };
    changes.push({ target: 'modifier_option', entity_id: oid, location_id: null, op: 'create', after: o });
    C.options.push({ id: oid, archived: false, ...o });
    const osC = { target: 'modifier_option_site', entity_id: oid, location_id: loc, op: 'create', after: { venue_option_id: e.id, active: true, price: null, kept: keptForEntry(o, e) } };
    changes.push(osC);
    siteRows.os.set(oid, osC);
    C.optionSites.push({ option_id: oid, location_id: loc, ...osC.after });
    if (!onlyHere) {
      for (const gs of listOf(C.groupSites).filter((x) => x.group_id === gid && x.location_id !== loc)) {
        changes.push({ target: 'modifier_option_site', entity_id: oid, location_id: gs.location_id, op: 'create', after: { active: false, price: null } });
        C.optionSites.push({ option_id: oid, location_id: gs.location_id, venue_option_id: null, active: false, price: null, kept: {} });
      }
    }
    return oid;
  }
  // What a site keeps on one option: its own name, its own sub item link (or none), its own Then ask.
  function keptForEntry(o, e) {
    const kept = {};
    if ((e.name ?? 'Option') !== (o.name ?? 'Option')) kept.name = e.name ?? null;
    // A sub item or a Then ask group the site does not have would be ADDED there by publish: the
    // site keeps its own link instead (or none), so nothing is written.
    const wantItem = o.product_id ? (listOf(C.productSites).find((ps) => ps.product_id === o.product_id && ps.location_id === loc)?.venue_item_id || productItemAfter(o.product_id)) : null;
    if ((o.product_id && !wantItem) || (e.itemId || null) !== (wantItem || null)) kept.item_link = e.itemId || false;
    const wantSub = o.sub_group_id ? listOf(C.groupSites).find((gs) => gs.group_id === o.sub_group_id && gs.location_id === loc)?.venue_group_id || null : null;
    if ((o.sub_group_id && !wantSub) || (e.subGroupId || null) !== (wantSub || null)) kept.sub_group = e.subGroupId || false;
    return kept;
  }
  // The venue item of a product brought in by this same set (its product site is not in C yet).
  function productItemAfter(pid) {
    if (!pid) return null;
    return siteRows.ps.get(pid)?.after?.venue_item_id || null;
  }
  // An existing Multi site menu group linked to this site's group: options matched by sub item and name.
  function linkOptions(g, vg) {
    const { rows } = groupOptionRows(g, C.options);
    const taken = new Set();
    let next = rows.length;
    for (const e of listOf(vg.options)) {
      if (!e || typeof e !== 'object' || e.id == null || e.id === '') continue;
      const pid = bringSubItem(e.itemId);
      const nk = normName(e.name);
      const free = rows.filter((o) => !taken.has(o.id) && !o.archived);
      const hit = (pid && free.find((o) => o.product_id === pid && normName(o.name) === nk))
        || (pid && free.find((o) => o.product_id === pid))
        || free.find((o) => normName(o.name) === nk && (!o.product_id || !pid || o.product_id === pid)) || null;
      if (!hit) { newOption(g.id, e, next++, false); continue; }
      taken.add(hit.id);
      const after = { venue_option_id: e.id, active: true, price: samePrice(e.price ?? 0, hit.price) ? null : Number(e.price ?? 0), kept: keptForEntry(hit, e) };
      const osC = { target: 'modifier_option_site', entity_id: hit.id, location_id: loc, op: 'create', after };
      changes.push(osC);
      siteRows.os.set(hit.id, osC);
      C.optionSites.push({ option_id: hit.id, location_id: loc, ...after });
    }
    // The group's options this site does not have: off here (an explicit row).
    for (const o of rows) {
      if (taken.has(o.id) || o.archived || siteRows.os.has(o.id)) continue;
      if (listOf(C.optionSites).some((os) => os.option_id === o.id && os.location_id === loc)) continue;
      const osC = { target: 'modifier_option_site', entity_id: o.id, location_id: loc, op: 'create', after: { active: false, price: null } };
      changes.push(osC);
      siteRows.os.set(o.id, osC);
      C.optionSites.push({ option_id: o.id, location_id: loc, venue_option_id: null, active: false, price: null, kept: {} });
    }
  }
  return { productFields, addProductSite, mapGroup, bringSubItem, catOf };
}

// THE SETTLE, then the proof: every value the site has that differs from what the create changes
// say becomes the site's own (mutating the create changes in siteRows), with the real planner and
// every field of everything brought in touched, until it plans zero writes (six passes at most).
// Returns the final plan: lines.length === 0 is the proof.
// touchGroups false (Bring the sub items in): the groups are published already, so only the changes
// themselves are touched there (a price changed by hand at the site in that group is not our business).
function settleAtSite({ central, changes, loc, raw, affected, siteRows, groupsHere, items, touchGroups = true }) {
  const vItem = new Map(items.map((i) => [i.id, i]));
  const planNow = () => {
    const after = applyChanges(central, changes).central;
    const touched = touchedFromChanges([...touchEverything({
      products: listOf(after.products).filter((p) => affected.products.has(p.id)),
      productSites: listOf(after.productSites).filter((ps) => ps.location_id === loc && affected.products.has(ps.product_id)),
      groups: touchGroups ? listOf(after.groups).filter((g) => affected.groups.has(g.id)) : [],
      options: touchGroups ? listOf(after.options).filter((o) => affected.groups.has(o.group_id)) : [],
      optionSites: touchGroups ? listOf(after.optionSites).filter((os) => os.location_id === loc && listOf(after.options).some((o) => o.id === os.option_id && affected.groups.has(o.group_id))) : [],
    }), ...(touchGroups ? [] : changes)]);
    return { after, plan: planSite({ central: after, touched, locationId: loc, orgId: null, venue: raw }) };
  };
  for (let pass = 0; pass < 6; pass++) {
    const { after, plan } = planNow();
    let changed = 0;
    for (const pr of plan.problems) {
      if (!pr.productId || pr.level !== 'block') continue;
      const c = siteRows.ps.get(pr.productId);
      const vr = c && vItem.get(c.after.venue_item_id);
      const col = pr.code === 'no_tax_rate' ? 'tax_rate_id' : pr.code === 'size_parent_missing' ? 'parent_id' : null;
      if (vr && col && !has(c.after.kept, col)) { c.after.kept[col] = vr[col] ?? null; changed++; }
    }
    for (const l of plan.lines) {
      if (l.table === 'items' && l.column !== '(new)') {
        const pid = l.productId;
        const c = siteRows.ps.get(pid);
        const vr = vItem.get(l.id);
        if (!c || !vr) continue;
        if (l.column === 'archived') { c.after.active = vr.archived !== true; changed++; continue; }
        if (l.column.startsWith('pricing.')) {
          const k = l.column.slice(8);
          // No Standard price at the site (17 Oct recheck): it keeps "no price", as the import does.
          if (k === 'base' && num(vr.pricing?.base) == null) { c.after.price = null; c.after.kept = { ...(c.after.kept || {}), no_price: true }; changed++; continue; }
          if (k === 'base') c.after.price = num(vr.pricing?.base);
          else c.after.channel_prices = { ...(c.after.channel_prices || {}), [k]: num(vr.pricing?.[k]) };
          changed++;
          continue;
        }
        if (l.column.startsWith('tax_overrides.')) {
          const k = l.column.slice(14);
          const cur = vr.tax_overrides && typeof vr.tax_overrides === 'object' ? vr.tax_overrides : {};
          c.after.kept.tax_overrides = { ...(c.after.kept.tax_overrides || {}), [k]: has(cur, k) ? cur[k] : false };
          changed++;
          continue;
        }
        // 5.12.104: a tax profile the group would put on (or take off) the site's own row: the site
        // keeps its own tax, the same kept key as its rate (a kept tax is never written, either way).
        if (l.column === 'tax_profile_id') { if (!has(c.after.kept, 'tax_rate_id')) { c.after.kept.tax_rate_id = vr.tax_rate_id ?? null; changed++; } continue; }
        if (KEPT_COLUMNS.includes(l.column) && !sameValue(c.after.kept[l.column], vr[l.column] ?? null)) { c.after.kept[l.column] = vr[l.column] ?? null; changed++; }
        else if (KEPT_COLUMNS.includes(l.column) && !has(c.after.kept, l.column)) { c.after.kept[l.column] = vr[l.column] ?? null; changed++; }
        continue;
      }
      if (l.table === 'groups' && l.column !== '(new)' && l.groupId && siteRows.gs.has(l.groupId)) {
        const vg = groupsHere.get(l.id);
        if (!vg) continue;
        if (GROUP_KEPT_COLUMNS.includes(l.column)) { siteRows.gs.get(l.groupId).after.kept[l.column] = l.column === 'name' ? (vg.name ?? null) : (l.column === 'selection_type' ? (vg.selection_type || 'single') : Number(vg[l.column] ?? 0)); changed++; continue; }
        const osC = l.optionId ? siteRows.os.get(l.optionId) : null;
        if (!osC) continue;
        if (l.column === '(option added)') { osC.after.active = false; changed++; continue; }
        if (l.column === '(option off)') { osC.after.active = true; changed++; continue; }
        if (l.column === 'option') {
          const e = listOf(vg.options).find((x) => x && x.id === osC.after.venue_option_id);
          if (!e) continue;
          const o = listOf(after.options).find((x) => x.id === l.optionId);
          for (const k of listOf(l.keys)) {
            if (k === 'price') osC.after.price = samePrice(e.price ?? 0, o?.price) ? null : Number(e.price ?? 0);
            else if (k === 'name') osC.after.kept = { ...(osC.after.kept || {}), name: e.name ?? null };
            else if (k === 'itemId') osC.after.kept = { ...(osC.after.kept || {}), item_link: e.itemId || false };
            else if (k === 'subGroupId') osC.after.kept = { ...(osC.after.kept || {}), sub_group: e.subGroupId || false };
          }
          changed++;
        }
      }
    }
    if (!changed) break;
  }
  return planNow().plan;
}

/**
 * JOIN A SITE THAT ALREADY SELLS THE GROUP'S PRODUCTS (Builder B recheck, item 6). Add a site is for
 * a site that sells none of them (it writes every product there); Bring in only worked for a site
 * already in the Multi site menu. A site of the company that sells the group's products as its own
 * (the same shared products, made by the sharing engine) had no way in. Now it joins in ONE draft:
 * the site row, writing into the site's own menu, and each of its products that IS one of the group
 * menu's (the same family) linked to it with Bring in, so everything it does differently stays its
 * own. The whole set is planned once more and must write NOTHING at the site, or nothing is staged.
 * Products it sells that are not the group's stay its own (Bring them in from the Sites tab later);
 * the group's products it does not sell stay off there (turn them on from Products when wanted).
 *   live         the Multi site menu as published
 *   opts         { locationId, venueMenuId (one of the site's menus), raw (readVenueRaw), idGen, siteName, orgId }
 * Returns { ok, changes, linked: [names], own: [names], notSold, words: [sentences], problems: [words] }.
 */
export function planJoinSite(live, opts = {}) {
  const steps = joinSteps(live, opts);
  for (;;) { const n = steps.next(); if (n.done) return n.value; }
}

/**
 * The same, a product at a time, so a screen can show its progress and stay responsive (a site with
 * 280 of the group's products takes some seconds: each link is proven to write nothing).
 *   onProgress(done, total)   after each product
 *   shouldStop()              true stops it (the sheet was closed): resolves null
 */
export async function planJoinSiteAsync(live, opts = {}, { onProgress = () => {}, shouldStop = () => false, pause = () => new Promise((r) => setTimeout(r, 0)) } = {}) {
  const steps = joinSteps(live, opts);
  for (;;) {
    const n = steps.next();
    if (n.done) return n.value;
    if (shouldStop()) return null;
    try { onProgress(n.value.done, n.value.total); } catch { /* a progress line is never a reason to stop */ }
    await pause();
  }
}

/** Products of the site that are the group's own (the same family): the ones a join links. */
export function joinableProducts(live, locationId, raw, venueMenuId) {
  if (!locationId || !raw || !venueMenuId) return [];
  const C = applyChanges(live, [{ target: 'menu_site', entity_id: live?.menu?.id || null, location_id: locationId, op: 'create', after: { venue_menu_id: venueMenuId } }]).central;
  return ownProducts(C, locationId, raw).filter((o) => !o.archived && o.match && o.match.how === 'family');
}

function* joinSteps(live, opts) {
  const loc = opts.locationId;
  const raw = opts.raw;
  const siteName = opts.siteName || 'This site';
  const fail = (w) => ({ ok: false, changes: [], linked: [], own: [], notSold: 0, words: [], problems: [w] });
  if (!loc || !raw) return fail('Pick a site.');
  if (listOf(live?.sites).some((s) => s.location_id === loc)) return fail(`${siteName} is already in the Multi site menu.`);
  const menus = listOf(raw.menus).filter((m) => m && m.is_active !== false);
  if (!opts.venueMenuId || !menus.some((m) => m.id === opts.venueMenuId)) return fail(`Pick the menu ${siteName}'s products are in.`);
  let changes = [{ target: 'menu_site', entity_id: live?.menu?.id || null, location_id: loc, op: 'create', after: { venue_menu_id: opts.venueMenuId } }];
  let C = applyChanges(live, changes).central;
  const linked = [], own = [], problems = [];
  const list = ownProducts(C, loc, raw).filter((o) => !o.archived);
  let done = 0;
  for (const o of list) {
    done++;
    if (!o.match || o.match.how !== 'family') own.push(o.name);
    else {
      const r = bringInChanges(C, loc, raw, o.id, { linkTo: o.match.productId, idGen: opts.idGen, siteName });
      if (!r.ok) { own.push(o.name); problems.push(...r.problems); } else {
        changes = [...changes, ...r.changes];
        C = applyChanges(C, r.changes).central;
        linked.push(o.name);
      }
    }
    yield { done, total: list.length };
  }
  if (!linked.length) return { ...fail(`${siteName} sells none of the Multi site menu's products as its own copy. Use Add a site with a new menu instead.`), own };
  // The whole set, planned as the server will: it must write nothing at the site.
  const plan = planSite({ central: C, touched: touchedFromChanges(changes), locationId: loc, orgId: opts.orgId || null, venue: raw });
  const joinRest = stepFollowUps(plan.lines, broughtIn(changes, loc)).rest;
  if (joinRest.length) return { ...fail(`Joining would change ${joinRest.length} thing${joinRest.length === 1 ? '' : 's'} at ${siteName}, so nothing was put in a draft. Ask ServOS to look at it.`), own };
  const here = new Set(listOf(C.productSites).filter((ps) => ps.location_id === loc).map((ps) => ps.product_id));
  const notSold = listOf(C.products).filter((p) => !p.archived && !p.parent_product_id && !optionOnly(p) && !here.has(p.id)).length;
  const words = [
    `${siteName} joins the Multi site menu with the ${linked.length} product${linked.length === 1 ? '' : 's'} of the group's it already sells, writing into its menu as it is. Nothing changes at ${siteName} when you publish: what it does differently stays its own.`,
  ];
  if (own.length) words.push(`${own.length} product${own.length === 1 ? '' : 's'} it sells ${own.length === 1 ? 'is' : 'are'} not the group's (like ${own.slice(0, 2).join(' and ')}). ${own.length === 1 ? 'It stays' : 'They stay'} its own: bring ${own.length === 1 ? 'it' : 'them'} in from the Sites tab after publishing, if you want.`);
  if (notSold) words.push(`${notSold} of the group's products ${notSold === 1 ? 'is' : 'are'} not sold there and stay off. Turn them on there from Products when you want.`);
  return { ok: true, changes, linked, own, notSold, words, problems };
}

/** "Leeds has 17 products of its own, not in the Multi site menu." */
export function ownCountWords(n, siteName) {
  if (!n) return `Every product ${siteName} sells is in the Multi site menu.`;
  return `${siteName} has ${n} product${n === 1 ? '' : 's'} of its own, not in the Multi site menu.`;
}

/**
 * The site's own option groups (not managed by the Multi site menu), each with what it looks like.
 *   central   the Multi site menu (the draft applied)
 *   raw       readVenueRaw(...) of that site
 * Returns [{ id, name, row, options, usedBy: [product names], thenAskOf: [group names],
 *            match: { groupId, name, how } | null }], by name. A group already in the Multi site menu
 * here (a modifier_group_site row) is never listed; a Then ask group of another own group is (it
 * comes in with its parent, and drops out of the list once it is in the draft).
 */
export function ownGroups(central, locationId, raw) {
  const managed = new Set(listOf(central?.groupSites).filter((gs) => gs.location_id === locationId).map((gs) => gs.venue_group_id));
  const groups = listOf(raw?.groups).filter((g) => g && g.id != null && g.id !== '');
  const items = listOf(raw?.items).filter(Boolean);
  const out = [];
  for (const vg of groups) {
    if (managed.has(vg.id) || String(vg.id).startsWith('demo-')) continue;
    const entries = listOf(vg.options).filter((e) => e && typeof e === 'object' && e.id != null && e.id !== '');
    const usedBy = items.filter((i) => i.archived !== true && !i.parent_id && listOf(i.assigned_modifier_groups).some((a) => gidOf(a) === vg.id)).map(nameOf);
    const thenAskOf = groups.filter((g) => g.id !== vg.id && listOf(g.options).some((e) => e && e.subGroupId === vg.id)).map((g) => g.name || 'Options');
    const like = groupLike(central, locationId, vg);
    out.push({
      id: vg.id, name: vg.name || 'Options', row: vg, options: entries.length,
      usedBy: [...new Set(usedBy)], thenAskOf: [...new Set(thenAskOf)],
      match: like ? { groupId: like.group.id, name: like.group.name, how: like.how } : null,
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The draft changes that bring one of a site's own option groups in, settled so publishing them
 * writes nothing at the site.
 *   central        the Multi site menu with the draft applied (eff)
 *   locationId     the site
 *   raw            readVenueRaw(...) of that site
 *   venueGroupId   the site's group
 *   opts           { linkTo: central group id | null, idGen, siteName }
 * Linked: the site's group becomes this site's copy of that Multi site menu group; its options are
 * matched by sub item and name (the site's own price kept), a site option the group does not have
 * comes in as a new option on here and off at the other sites, the group's options the site does not
 * offer stay off here, and a rule the site has of its own (name, Choose up to) is kept. New: a new
 * group on at this site only, with every option. A Then ask group it asks comes in first, by the
 * same rules. Returns { ok, changes, words: [sentences], problems: [words], groupId }.
 */
export function bringInGroupChanges(central, locationId, raw, venueGroupId, opts = {}) {
  const idGen = opts.idGen || defaultUuid;
  const loc = locationId;
  const siteName = opts.siteName || 'this site';
  const items = listOf(raw?.items).filter(Boolean);
  const groupsHere = new Map(listOf(raw?.groups).filter(Boolean).map((g) => [g.id, g]));
  const vg = groupsHere.get(venueGroupId);
  const fail = (w) => ({ ok: false, changes: [], words: [], problems: [w] });
  if (!vg) return fail('That option group is no longer at the site. Check the sites again.');
  const gname = vg.name || 'That option group';
  if (listOf(central?.groupSites).some((gs) => gs.location_id === loc && gs.venue_group_id === vg.id)) return fail(`${gname} is already in the Multi site menu.`);
  if (!listOf(central?.sites).some((s) => s.location_id === loc)) return fail('That site is not in the Multi site menu yet. Add the site first.');
  const link = opts.linkTo ? listOf(central?.groups).find((g) => g.id === opts.linkTo && !g.archived) : null;
  if (opts.linkTo && !link) return fail('The option group to link to is not in the Multi site menu any more.');
  if (link && listOf(central?.groupSites).some((gs) => gs.group_id === link.id && gs.location_id === loc)) return fail(`${link.name} is already at ${siteName}. Bring this one in as a new group instead.`);

  const changes = [];
  const words = [];
  const C = applyChanges(central, []).central;
  const productOfItem = new Map(listOf(C.productSites).filter((ps) => ps.location_id === loc).map((ps) => [ps.venue_item_id, ps.product_id]));
  const affected = { products: new Set(), groups: new Set() };
  const siteRows = { ps: new Map(), gs: new Map(), os: new Map() };
  const { mapGroup } = bringMachinery({ C, changes, loc, raw, items, idGen, siteName, words, productOfItem, siteRows, affected, groupsHere });
  const gid = mapGroup(vg.id, link || null, true);
  if (!gid) return fail(`${gname} could not be worked out. Check the sites again.`);
  // The pressed group's sentence first, then the Then ask groups that came with it.
  const mine = words.pop();
  words.unshift(mine);

  const last = settleAtSite({ central, changes, loc, raw, affected, siteRows, groupsHere, items });
  if (last.lines.length) {
    const problems = last.lines.slice(0, 3).map((l) => `${groupsHere.get(l.id)?.name || gname} at ${siteName} would change (${String(l.column).replace(/[()._]/g, ' ').trim()}), so nothing was added to the draft. Tell ServOS if this stays.`);
    return { ok: false, changes: [], words: [], problems };
  }

  // What the site keeps, in words.
  const gsC = siteRows.gs.get(gid);
  const keptRule = Object.keys(gsC?.after?.kept || {});
  const mineOs = changes.filter((c) => c.target === 'modifier_option_site' && c.location_id === loc && listOf(C.options).find((o) => o.id === c.entity_id)?.group_id === gid);
  const ownPrices = mineOs.filter((c) => c.after.venue_option_id && c.after.price != null).length;
  const ownNames = mineOs.filter((c) => c.after.venue_option_id && has(c.after.kept, 'name')).length;
  const offHere = mineOs.filter((c) => !c.after.venue_option_id && c.after.active === false).length;
  const newOpts = changes.filter((c) => c.target === 'modifier_option' && c.after.group_id === gid).map((c) => c.after.name);
  if (link) {
    const kept = [];
    if (keptRule.includes('name')) kept.push('its own name for it');
    if (keptRule.some((k) => k !== 'name')) kept.push('its own rule (how many to choose)');
    if (ownPrices) kept.push(`its own price on ${ownPrices} option${ownPrices === 1 ? '' : 's'}`);
    if (ownNames) kept.push(`its own name on ${ownNames} option${ownNames === 1 ? '' : 's'}`);
    if (kept.length) words.push(`${siteName} keeps ${kept.length === 1 ? kept[0] : `${kept.slice(0, -1).join(', ')} and ${kept[kept.length - 1]}`}, so nothing changes there until someone changes it in the Multi site menu.`);
    if (newOpts.length) words.push(`${newOpts.join(', ')} ${newOpts.length === 1 ? 'is' : 'are'} new in the Multi site menu: on at ${siteName}, off at the other sites.`);
    if (offHere) words.push(`${offHere} of ${link.name}'s options ${offHere === 1 ? 'is' : 'are'} not offered at ${siteName} and ${offHere === 1 ? 'stays' : 'stay'} off there.`);
  }
  words.push(`Nothing changes at ${siteName}: the POS keeps asking it exactly as it does now.`);
  if (!link) words.push('Put it on products from Option groups (Add to products), then publish.');
  const deepWords = tooDeepWords(central, changes);
  if (deepWords) return fail(deepWords);
  return { ok: true, changes: orderForGuard(changes), words, problems: [], groupId: gid };
}

/**
 * OPTIONS THAT POINT AT SUB ITEMS THE MULTI SITE MENU DOES NOT MANAGE (2 Nov 2026, 5.12.31): the groups
 * brought in before the sub items came with them (and an option brought in from Find changes made
 * at sites). The option is managed here (a site row with the venue option id), the venue entry has a
 * sub item, that sub item is not a managed product here, and the option has no sub item of its own.
 * Returns [{ optionId, optionName, groupId, groupName, itemId, itemName }], by group then option.
 */
export function unmanagedSubItems(central, locationId, raw) {
  const loc = locationId;
  const managedItem = new Set(listOf(central?.productSites).filter((ps) => ps.location_id === loc).map((ps) => ps.venue_item_id));
  const vItem = new Map(listOf(raw?.items).filter(Boolean).map((i) => [i.id, i]));
  const vGroup = new Map(listOf(raw?.groups).filter(Boolean).map((g) => [g.id, g]));
  const out = [];
  for (const gs of listOf(central?.groupSites).filter((x) => x.location_id === loc && x.venue_group_id)) {
    const g = listOf(central?.groups).find((x) => x.id === gs.group_id && !x.archived);
    const vg = vGroup.get(gs.venue_group_id);
    if (!g || !vg) continue;
    for (const o of groupOptionRows(g, central?.options).rows) {
      if (o.archived || o.product_id || String(o.id).startsWith('legacy:')) continue;
      const os = listOf(central?.optionSites).find((x) => x.option_id === o.id && x.location_id === loc);
      if (!os || !os.venue_option_id || os.active === false) continue;
      const e = listOf(vg.options).find((x) => x && x.id === os.venue_option_id);
      if (!e || !e.itemId || managedItem.has(e.itemId)) continue;
      const r = vItem.get(e.itemId);
      if (!r || r.parent_id || String(r.id).startsWith('demo-')) continue;
      out.push({ optionId: o.id, optionName: e.name ?? o.name, groupId: g.id, groupName: g.name, itemId: e.itemId, itemName: nameOf(r) });
    }
  }
  return out;
}

/**
 * BRING THE SUB ITEMS IN (the repair): for every option listed by unmanagedSubItems, the sub item
 * comes in as a product (bringSubItem: linked or new, the EXISTING venue item id), the option's
 * product_id is set to it, and the site's kept item_link goes. Planned with the real planner (the
 * products with every field touched, the options by the changes) until it writes nothing at the site.
 *   opts   { idGen, siteName, only: [optionId] (default every one) }
 * Returns { ok, changes, words, problems, count }.
 */
export function repairSubItemsChanges(central, locationId, raw, opts = {}) {
  const idGen = opts.idGen || defaultUuid;
  const loc = locationId;
  const siteName = opts.siteName || 'this site';
  const items = listOf(raw?.items).filter(Boolean);
  const fail = (w) => ({ ok: false, changes: [], words: [], problems: [w], count: 0 });
  if (!listOf(central?.sites).some((s) => s.location_id === loc)) return fail('That site is not in the Multi site menu yet. Add the site first.');
  let list = unmanagedSubItems(central, loc, raw);
  if (opts.only) list = list.filter((u) => opts.only.includes(u.optionId));
  if (!list.length) return fail(`Every sub item ${siteName}'s options use is in the Multi site menu.`);

  const changes = [];
  const words = [];
  const C = applyChanges(central, []).central;
  const productOfItem = new Map(listOf(C.productSites).filter((ps) => ps.location_id === loc).map((ps) => [ps.venue_item_id, ps.product_id]));
  const groupsHere = new Map(listOf(raw?.groups).filter(Boolean).map((g) => [g.id, g]));
  const affected = { products: new Set(), groups: new Set() };
  const siteRows = { ps: new Map(), gs: new Map(), os: new Map() };
  const { bringSubItem } = bringMachinery({ C, changes, loc, raw, items, idGen, siteName, words, productOfItem, siteRows, affected, groupsHere });
  const problems = [];
  let count = 0;
  const elsewhere = new Set();
  for (const u of list) {
    const pid = bringSubItem(u.itemId);
    if (!pid) { problems.push(`${u.itemName} (${u.groupName}: ${u.optionName}) has variants or is a variant, so it stays ${siteName}'s own.`); continue; }
    const o = listOf(C.options).find((x) => x.id === u.optionId);
    changes.push({ target: 'modifier_option', entity_id: u.optionId, location_id: null, op: 'update', after: { product_id: pid }, before: { product_id: o?.product_id ?? null } });
    o.product_id = pid;
    const os = listOf(C.optionSites).find((x) => x.option_id === u.optionId && x.location_id === loc);
    if (os && has(os.kept, 'item_link')) {
      const kept = { ...os.kept };
      delete kept.item_link;
      changes.push({ target: 'modifier_option_site', entity_id: u.optionId, location_id: loc, op: 'update', after: { kept }, before: { kept: os.kept } });
      os.kept = kept;
    }
    for (const x of listOf(C.optionSites)) if (x.option_id === u.optionId && x.location_id !== loc && x.active !== false) elsewhere.add(x.location_id);
    affected.groups.add(u.groupId);
    count++;
  }
  if (!count) return { ok: false, changes: [], words: [], problems, count: 0 };

  const last = settleAtSite({ central, changes, loc, raw, affected, siteRows, groupsHere, items, touchGroups: false });
  if (last.lines.length) {
    const vItem = new Map(items.map((i) => [i.id, i]));
    for (const l of last.lines.slice(0, 3)) problems.unshift(`${l.table === 'groups' ? (groupsHere.get(l.id)?.name || 'An option group') : nameOf(vItem.get(l.id))} at ${siteName} would change (${String(l.column).replace(/[()._]/g, ' ').trim()}), so nothing was added to the draft. Tell ServOS if this stays.`);
    return { ok: false, changes: [], words: [], problems, count: 0 };
  }
  const groups = new Set(list.filter((u) => changes.some((c) => c.target === 'modifier_option' && c.entity_id === u.optionId)).map((u) => u.groupId));
  words.unshift(`${count} option${count === 1 ? '' : 's'} in ${groups.size} group${groups.size === 1 ? '' : 's'} at ${siteName} now ${count === 1 ? 'points' : 'point'} at ${count === 1 ? 'a sub item' : 'sub items'} the Multi site menu manages.`);
  words.push(`Nothing changes at ${siteName}: the POS keeps selling them exactly as it does now.`);
  if (elsewhere.size) words.push(`${elsewhere.size} other site${elsewhere.size === 1 ? ' has' : 's have'} ${count === 1 ? 'this option' : 'these options'} on without the sub item${count === 1 ? '' : 's'}: the next publish puts ${count === 1 ? 'it' : 'them'} there, hidden from the menus.`);
  return { ok: true, changes: orderForGuard(changes), words, problems, count };
}

/** "Provo: 23 options in 3 groups point at sub items the Multi site menu does not manage." */
export function subItemCountWords(list, siteName) {
  const n = listOf(list).length;
  if (!n) return `Every sub item ${siteName}'s options use is in the Multi site menu.`;
  const g = new Set(list.map((u) => u.groupId)).size;
  return `${siteName}: ${n} option${n === 1 ? '' : 's'} in ${g} group${g === 1 ? '' : 's'} point${n === 1 ? 's' : ''} at sub items the Multi site menu does not manage.`;
}

/**
 * BRING IN ALL (Sync from sites, 5.12.31): everything a site has that the Multi site menu does not, in
 * one set of changes: its own option groups first (linked to the group that looks like them, else
 * new), then its own products (linked to the product that looks like them, by family or name, else
 * new, with their sizes), then the sub items its managed options still point at. Each step is worked
 * out on the draft as the steps before it left it, and each must write nothing at the site on its
 * own (a step that cannot is left out and said). Then the whole set is planned once more and must
 * write nothing. Returns { ok, changes, words, problems, counts: { groups, products, subItems } }.
 */
// ── CATEGORIES WITH NOTHING IN THEM (5.12.159) ───────────────────────────────────────────────
// Peter, 30 Nov 2026: "catagories with nothing in them dont come in and they need to". A category
// only came into the Multi site menu with a product, so one a site made first (to build its menu
// categories first, then products) never did. Now a site's own category on a menu the Multi site
// menu manages is listed and brought in like a product: by the same rule (catOf), so a category of
// the same name is used, never a twin, and nothing is written at the site.

/** The site's categories (on a menu the Multi site menu manages) that the Multi site menu does not have. */
export function ownCategories(central, locationId, raw) {
  const loc = locationId;
  const site = listOf(central?.sites).find((s) => s.location_id === loc);
  if (!site) return [];
  const { inMenu } = categoriesInMenu(raw, site.venue_menu_id || null, extraMenusHere(central, loc, raw).map((x) => x.venueMenuId));
  const mapped = new Set(listOf(central?.catSites).filter((cs) => cs.location_id === loc).map((cs) => cs.venue_category_id));
  const here = new Set(listOf(central?.catSites).filter((cs) => cs.location_id === loc).map((cs) => cs.category_id));
  const vCats = listOf(raw?.categories).filter(Boolean);
  const byId = new Map(vCats.map((c) => [c.id, c]));
  const labelOf = (c) => String(c?.label ?? '').trim();
  const anySite = new Set(listOf(central?.catSites).map((cs) => cs.category_id));
  const out = [];
  for (const v of vCats) {
    if (!inMenu.has(v.id) || mapped.has(v.id) || v.is_special || v.archived === true || !labelOf(v)) continue;
    // A category of the same name the Multi site menu already has HERE is the same one (5.12.145): not listed.
    const parentCentral = v.parent_id ? listOf(central?.catSites).find((cs) => cs.location_id === loc && cs.venue_category_id === v.parent_id)?.category_id || null : null;
    // So is one at no site yet (brought in or made in the draft): publish takes the site's own for it.
    if (listOf(central?.categories).some((c) => c && !c.archived && (here.has(c.id) || !anySite.has(c.id)) && (c.parent_id || null) === parentCentral && normName(c.label) === normName(labelOf(v)))) continue;
    out.push({ id: v.id, name: labelOf(v), parent: v.parent_id ? labelOf(byId.get(v.parent_id)) || null : null });
  }
  return out.sort((a, b) => (a.parent || a.name).localeCompare(b.parent || b.name) || a.name.localeCompare(b.name));
}

/** "Leeds has 2 categories of its own, not in the Multi site menu." */
export function ownCategoryCountWords(n, siteName) {
  return `${siteName} has ${n} categor${n === 1 ? 'y' : 'ies'} of its own, not in the Multi site menu.`;
}

/**
 * The draft changes that bring the site's own categories in (all of them, or venueCatIds only).
 * Returns { ok, changes, words, problems, count }.
 */
export function bringInCategoriesChanges(central, locationId, raw, opts = {}) {
  const loc = locationId;
  const siteName = opts.siteName || 'this site';
  const idGen = opts.idGen || defaultUuid;
  const fail = (w) => ({ ok: false, changes: [], words: [], problems: [w], count: 0 });
  if (!raw) return fail('Read the sites first.');
  if (!listOf(central?.sites).some((s) => s.location_id === loc)) return fail('That site is not in the Multi site menu yet. Add the site first.');
  const C = applyChanges(central, []).central;
  const changes = [];
  const words = [];
  const items = listOf(raw?.items).filter(Boolean);
  const productOfItem = new Map(listOf(C.productSites).filter((ps) => ps.location_id === loc).map((ps) => [ps.venue_item_id, ps.product_id]));
  const groupsHere = new Map(listOf(raw?.groups).filter(Boolean).map((g) => [g.id, g]));
  const { catOf } = bringMachinery({ C, changes, loc, raw, items, idGen, siteName, words, productOfItem,
    siteRows: { ps: new Map(), gs: new Map(), os: new Map() }, affected: { products: new Set(), groups: new Set() }, groupsHere });
  const want = opts.venueCatIds ? new Set(opts.venueCatIds) : null;
  const list = ownCategories(C, loc, raw).filter((x) => !want || want.has(x.id));
  if (!list.length) return fail(`Every category ${siteName} has is in the Multi site menu.`);
  let count = 0;
  for (const x of list) {
    const before = changes.length;
    const id = catOf(x.id);
    if (!id) { words.push(`"${x.name}" was left out: its parent category is not at ${siteName}.`); continue; }
    if (changes.length === before) {
      // A Multi site menu category of the same name that is not at this site yet: it is touched, so
      // publish takes the site's own category for it (nothing is written at the site).
      const c = listOf(C.categories).find((k) => k.id === id);
      changes.push({ target: 'category', entity_id: id, location_id: null, op: 'update', after: { label: c?.label ?? x.name }, before: { label: c?.label ?? x.name } });
      words.push(`"${x.name}" at ${siteName} becomes ${siteName}'s copy of the Multi site menu's "${c?.label ?? x.name}".`);
    }
    count++;
  }
  if (!changes.length) return { ...fail(words.join(' ') || `Nothing to bring in from ${siteName}.`) };
  words.push(`Nothing changes at ${siteName} when you publish. The other sites get ${count === 1 ? 'this category' : 'these categories'} when you publish, empty until products go in.`);
  return { ok: true, changes, words, problems: [], count };
}

export function bringInAllChanges(central, locationId, raw, opts = {}) {
  const loc = locationId;
  const siteName = opts.siteName || 'this site';
  const idGen = opts.idGen || defaultUuid;
  const fail = (w) => ({ ok: false, changes: [], words: [], problems: [w], counts: { groups: 0, products: 0, subItems: 0 } });
  if (!raw) return fail('Read the sites first.');
  if (!listOf(central?.sites).some((s) => s.location_id === loc)) return fail('That site is not in the Multi site menu yet. Add the site first.');
  let C = applyChanges(central, []).central;
  let changes = [];
  const words = [];
  const problems = [];
  const counts = { groups: 0, products: 0, subItems: 0, categories: 0 };
  const take = (r, kind) => {
    if (!r.ok) { problems.push(...r.problems); return false; }
    changes = [...changes, ...r.changes];
    C = applyChanges(C, r.changes).central;
    counts[kind]++;
    return true;
  };
  for (const g of ownGroups(C, loc, raw)) {
    if (listOf(C.groupSites).some((gs) => gs.location_id === loc && gs.venue_group_id === g.id)) continue;   // came in as a Then ask group
    const r = bringInGroupChanges(C, loc, raw, g.id, { linkTo: g.match?.groupId || null, idGen, siteName });
    if (take(r, 'groups')) words.push(r.words[0]);
  }
  for (const o of ownProducts(C, loc, raw).filter((x) => !x.archived)) {
    if (listOf(C.productSites).some((ps) => ps.location_id === loc && ps.venue_item_id === o.id)) continue;   // came in as a sub item
    const r = bringInChanges(C, loc, raw, o.id, { linkTo: o.match?.productId || null, idGen, siteName });
    if (take(r, 'products')) words.push(r.words[0]);
  }
  const subs = unmanagedSubItems(C, loc, raw);
  if (subs.length) {
    const r = repairSubItemsChanges(C, loc, raw, { idGen, siteName });
    if (r.ok) { changes = [...changes, ...r.changes]; C = applyChanges(C, r.changes).central; counts.subItems = r.count; words.push(r.words[0]); }
    problems.push(...r.problems);
  }
  // 5.12.159: the site's categories still not in (empty ones: the rest came in with their products).
  if (ownCategories(C, loc, raw).length) {
    const r = bringInCategoriesChanges(C, loc, raw, { idGen, siteName });
    if (r.ok) { changes = [...changes, ...r.changes]; C = applyChanges(C, r.changes).central; counts.categories = r.count; words.push(`${r.count} categor${r.count === 1 ? 'y' : 'ies'} with nothing in ${r.count === 1 ? 'it' : 'them'} yet come${r.count === 1 ? 's' : ''} in too.`); }
  }
  // 5.12.123: what was left out (a Combo with steps stays at its site for now) is not "in the group
  // menu": then it is everything ELSE, and the reason follows.
  if (!changes.length) {
    const all = `Everything ${problems.length ? 'else ' : ''}${siteName} sells is in the Multi site menu.`;
    return { ...fail(all), problems: [all, ...problems] };
  }
  // The whole set, planned as the server will: it must write nothing at the site.
  const plan = planSite({ central: C, touched: touchedFromChanges(changes), locationId: loc, orgId: opts.orgId || null, venue: raw });
  const allSplit = stepFollowUps(plan.lines, broughtIn(changes, loc));
  if (allSplit.rest.length) return { ...fail(`Bringing everything in would change ${allSplit.rest.length} thing${allSplit.rest.length === 1 ? '' : 's'} at ${siteName}, so nothing was put in the draft. Bring them in one at a time to see which.`), problems };
  words.push(...followUpWords(allSplit.follow, C, broughtIn(changes, loc), siteName));
  words.push(`Nothing changes at ${siteName} when you publish: what it does differently stays its own.`);
  return { ok: true, changes, words, problems, counts };
}

/** "Leeds has 3 option groups of its own, not in the Multi site menu." */
export function ownGroupCountWords(n, siteName) {
  if (!n) return `Every option group ${siteName} asks is in the Multi site menu.`;
  return `${siteName} has ${n} option group${n === 1 ? '' : 's'} of its own, not in the Multi site menu.`;
}

// ── A draft made before 5.12.102: products brought in with NO category ─────────────────────────
// Peter, Mozz, 25 Nov 2026: "What about the catagories that still is not fixed". The fix above only
// helps a product brought in after it. His draft already held 8 products with no category, and
// "throw the draft away and bring them in again" is not an answer. This puts each such product in
// the category its own site has it in, by the same rule as Bring in (catOf), and adds to the draft.

/** The products (draft applied) that have no category and need one (an option only sub item needs none). */
// 5.12.187: a variant whose parent has a category follows it, so it never needs one of its own.
export function productsWithNoCategory(central) {
  const byId = new Map(listOf(central?.products).filter(Boolean).map((p) => [p.id, p]));
  // 5.12.188: a variant of an option only sub item (a tea picked inside a drink) needs none either.
  const followsParent = (p) => {
    const par = p.parent_product_id ? byId.get(p.parent_product_id) : null;
    return !!(par && (par.category_id || (par.type === 'subitem' && par.sold_alone !== true)));
  };
  return listOf(central?.products).filter((p) => p && !p.archived && !p.category_id && !(p.type === 'subitem' && p.sold_alone !== true) && !followsParent(p));
}

/**
 * The draft changes that put every product with no category into the category its site has it in.
 *   central     the Multi site menu with the draft applied (eff)
 *   rawBySite   { locationId: readVenueRaw(...) } for the sites those products are at
 *   opts        { idGen, siteNames: { locationId: name } }
 * Returns { changes, words, fixed: [names], left: [names] }.
 * A product's tax rate is cleared too when it names a rate that the site it came from no longer
 * holds on that product and that no site read here has (it would block every publish).
 */
export function repairNoCategoryChanges(central, rawBySite, opts = {}) {
  const idGen = opts.idGen || defaultUuid;
  const C = applyChanges(central, []).central;
  const changes = [];
  const words = [];
  const fixed = [];
  const left = [];
  const raws = rawBySite || {};
  const machines = new Map();
  const machineFor = (loc) => {
    if (!machines.has(loc)) {
      const raw = raws[loc];
      const items = listOf(raw?.items).filter(Boolean);
      machines.set(loc, bringMachinery({
        C, changes, loc, raw, items, idGen, siteName: opts.siteNames?.[loc] || 'the site', words,
        productOfItem: new Map(), siteRows: { ps: new Map(), gs: new Map(), os: new Map() },
        affected: { products: new Set(), groups: new Set() }, groupsHere: new Map(listOf(raw?.groups).filter(Boolean).map((g) => [g.id, g])),
      }));
    }
    return machines.get(loc);
  };
  const someSiteHasRate = (p) => Object.values(raws).some((raw) => mapRateDescriptor({ name: p.tax_rate_name, percent: p.tax_rate_percent }, raw?.taxRates).ok);
  for (const p of productsWithNoCategory(C)) {
    let done = false;
    for (const ps of listOf(C.productSites).filter((x) => x.product_id === p.id)) {
      const raw = raws[ps.location_id];
      const row = raw ? listOf(raw.items).find((i) => i && i.id === ps.venue_item_id) : null;
      if (!row || !row.cat) continue;
      const f = machineFor(ps.location_id).productFields(row, p.parent_product_id || null);
      if (!f.category_id) continue;
      const after = { category_id: f.category_id };
      if (f.extra_category_ids.length && !listOf(p.extra_category_ids).length) after.extra_category_ids = f.extra_category_ids;
      if ((p.tax_rate_name || p.tax_rate_percent != null) && !row.tax_rate_id && !someSiteHasRate(p)) { after.tax_rate_name = null; after.tax_rate_percent = null; }
      changes.push({ target: 'product', entity_id: p.id, location_id: null, op: 'update', after, before: {} });
      Object.assign(listOf(C.products).find((x) => x.id === p.id) || {}, after);
      fixed.push(p.menu_name || p.name || 'Product');
      done = true;
      break;
    }
    if (!done) left.push(p.menu_name || p.name || 'Product');
  }
  return { changes: orderForGuard(changes), words: [...new Set(words)], fixed, left };
}

export { money2 };

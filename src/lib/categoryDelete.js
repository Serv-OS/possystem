// src/lib/categoryDelete.js
//
// 5.12.132: ADDING AND DELETING A CATEGORY AT A SITE (its own Back Office: Menu Manager and the
// menu builder). Peter, 28 Nov 2026:
//   * "lets you create a duplicate named category, shouldnt";
//   * "when you click the cross from the menu builder it removes it but doesnt delete it from drop
//     downs" (the Multi site menu still had it, so it came back);
//   * deleting a category that still has products: "You still have products in this category.
//     Move them before deleting.";
//   * a category the Multi site menu manages: "lock it" (remove it there, on its Categories tab).
//
// One place says yes or no, for every button that adds or deletes one, and for the store.
// PURE but for the managed list (lib/msm/msmManaged.js), so node --test can load it.

import { isOptionOnlyItem } from './menuRules.js';
import { msmCategoryDeleteWords } from './msm/msmManaged.js';

const listOf = (v) => (Array.isArray(v) ? v : []);
const nameKey = (s) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const parentOf = (c) => (c ? (c.parentId ?? c.parent_id ?? null) : null) || null;

/** A category of this name in this place (same parent) at the site, other than exceptId. */
export function siteCategoryTwin(categories, label, parentId = null, exceptId = null) {
  const want = nameKey(label);
  if (!want) return null;
  return listOf(categories).find((c) => c && c.id !== exceptId && !c.archived && parentOf(c) === (parentId || null) && nameKey(c.label) === want) || null;
}

/** Why a new category with this name cannot be added here ('' when it can). */
export function siteCategoryAddWords(categories, label, parentId = null) {
  const twin = siteCategoryTwin(categories, label, parentId);
  return twin ? `There is already a category called ${twin.label}. Use that one, or pick another name.` : '';
}

/** The products in a category at the site (its own and "Also in"), never a removed one or a sub item that is only an option. */
export function siteCategoryProducts(items, categoryId) {
  return listOf(items).filter((i) => i && !i.archived && !isOptionOnlyItem(i)
    && (i.cat === categoryId || i.categoryId === categoryId || listOf(i.cats).includes(categoryId)));
}

/** Why this category cannot be deleted at the site ('' when it can). */
export function siteCategoryDeleteWords(categoryId, categories, items) {
  const managed = msmCategoryDeleteWords(categoryId);
  if (managed) return managed;
  const n = siteCategoryProducts(items, categoryId).length;
  if (n) return `You still have products in this category. Move them before deleting. (${n} product${n === 1 ? '' : 's'}.)`;
  const kids = listOf(categories).filter((c) => c && !c.archived && parentOf(c) === categoryId);
  if (kids.length) return `This category has sub categories (${kids.slice(0, 3).map((k) => k.label).join(', ')}${kids.length > 3 ? ' and more' : ''}). Delete or move them first.`;
  return '';
}

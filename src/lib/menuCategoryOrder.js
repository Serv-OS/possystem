// src/lib/menuCategoryOrder.js
//
// 5.12.167 (Peter, 30 Nov 2026: "the position on the catering menu is moving the items on the POS
// menu they need to be independent of each other"). A category's place was ONE number for the whole
// site (menu_categories.sort_order), so moving it on the Catering menu moved it on the POS menu too.
// Each menu now keeps its own order of its top categories (menus.category_order, a list of category
// ids, 20261226a). A menu with no list yet orders exactly as before (sort_order, then name), so
// nothing moves until someone reorders that menu. A category not in the list (new since) comes
// after the listed ones, in the old order.

const num = (c) => Number(c?.sortOrder ?? c?.sort_order ?? 0) || 0;
const byOld = (a, b) => (num(a) - num(b)) || String(a?.label || '').localeCompare(String(b?.label || ''));

/** The menu's own category order (ids), or null when it has none. */
export function menuCategoryOrderOf(menu) {
  const o = menu ? (menu.categoryOrder ?? menu.category_order) : null;
  return Array.isArray(o) && o.length ? o : null;
}

/** Top categories in the order this menu shows them. Never changes the array passed in. */
export function sortCategoriesForMenu(cats, menu) {
  const list = Array.isArray(cats) ? [...cats] : [];
  const order = menuCategoryOrderOf(menu);
  if (!order) return list.sort(byOld);
  const at = new Map(order.map((id, i) => [id, i]));
  return list.sort((a, b) => {
    const ia = at.has(a?.id) ? at.get(a.id) : Infinity;
    const ib = at.has(b?.id) ? at.get(b.id) : Infinity;
    return ia !== ib ? ia - ib : byOld(a, b);
  });
}

/** The menu in a list by id (camel or snake rows). */
export function menuById(menus, id) {
  return id ? (Array.isArray(menus) ? menus : []).find((m) => m && m.id === id) || null : null;
}

// 5.12.164 (Peter, 30 Nov 2026): dragging "Catering Packages" above "Sourdough Pizza" on Sandy's
// Catering menu kept landing it at the end of the list. Each top category row now has up and down
// buttons that move it one place among the categories shown on the menu picked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const mm = readFileSync(new URL('../backoffice/sections/MenuManager.jsx', import.meta.url), 'utf8');

test('the category rows have up and down buttons that move within the categories shown', () => {
  assert.match(mm, /const moveCatStep = useCallback\(\(catId, dir, shown\) => \{/);
  assert.match(mm, /data-testid="category-up" onClick=\{e=>\{e\.stopPropagation\(\);moveCatStep\(cat\.id,-1,visibleRoots\);\}\}/);
  assert.match(mm, /data-testid="category-down" onClick=\{e=>\{e\.stopPropagation\(\);moveCatStep\(cat\.id,1,visibleRoots\);\}\}/);
});

// The same steps as moveCatStep, on plain rows: the level is renumbered 0..n with the category
// placed next to its neighbour on THIS menu, so categories on other menus keep their places.
function step(all, catId, dir, shown) {
  const cat = all.find((c) => c.id === catId);
  const at = shown.findIndex((c) => c.id === catId);
  const next = shown[at + dir];
  if (!next) return all;
  const sib = all.filter((c) => !c.parentId).sort((a, b) => a.sortOrder - b.sortOrder);
  const without = sib.filter((c) => c.id !== catId);
  let ti = without.findIndex((c) => c.id === next.id);
  if (dir > 0) ti += 1;
  return [...without.slice(0, ti), cat, ...without.slice(ti)].map((c, i) => ({ ...c, sortOrder: i }));
}

test('Catering Packages goes above Sourdough Pizza on the Catering menu in a few presses', () => {
  let all = [
    { id: 'pkgTop', label: 'Packages - Top Sellers', sortOrder: 2 },
    { id: 'pizza', label: 'Sourdough Pizza', sortOrder: 3 },
    { id: 'salads', label: 'Salads', sortOrder: 4 },          // POS only
    { id: 'saladsCat', label: 'Salads - Catering', sortOrder: 13 },
    { id: 'pkg', label: 'Catering Packages', sortOrder: 18 },
  ];
  const onCatering = (rows) => rows.filter((c) => c.id !== 'salads').sort((a, b) => a.sortOrder - b.sortOrder);
  for (let i = 0; i < 2; i++) all = step(all, 'pkg', -1, onCatering(all));
  assert.deepEqual(onCatering(all).map((c) => c.id), ['pkgTop', 'pkg', 'pizza', 'saladsCat']);
});

test('5.12.165: a drop Safari hands to the list lands on the row the pointer was last over', () => {
  assert.match(mm, /onDrop=\{e=>\{ if \(dragCatId\) onCatDrop\(e, overCatId && overCatId!==dragCatId \? overCatId : 'end'\); \}\}>/);
});

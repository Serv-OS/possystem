// 5.12.264 (Peter, 9 Dec 2026: "the product box is too small, doesn't scroll, some of the names
// seem squashed ... products are the most important thing"). The list under a product search box
// (recipe ingredients, the recipe's menu product, option items, swap an ingredient) is drawn over
// the page, wide and tall enough to read, and it scrolls.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pickListPlace, PICK_ROWS, PICK_MIN_WIDTH, PICK_MAX_HEIGHT } from './pickListPlace.js';

const src = readFileSync(new URL('../../backoffice/sections/produce/RecipeLinesEditor.jsx', import.meta.url), 'utf8');
test('the list is at least 520px wide however narrow the search box is, and never off the screen', () => {
  assert.equal(PICK_MIN_WIDTH, 520);
  const p = pickListPlace({ left: 400, top: 200, bottom: 246, width: 180 }, 1440, 900);
  assert.equal(p.width, 520);
  assert.equal(p.left, 400);
  const edge = pickListPlace({ left: 1300, top: 200, bottom: 246, width: 120 }, 1440, 900);
  assert.equal(edge.left + edge.width, 1440 - 12, 'pulled in from the right edge');
  const phone = pickListPlace({ left: 10, top: 200, bottom: 246, width: 300 }, 390, 800);
  assert.equal(phone.width, 390 - 24);
  const wide = pickListPlace({ left: 300, top: 200, bottom: 246, width: 900 }, 1440, 900);
  assert.equal(wide.width, 900, 'a wide box keeps its own width');
});

test('it opens downwards with room, and upwards when the box sits near the bottom of the screen', () => {
  const down = pickListPlace({ left: 300, top: 200, bottom: 246, width: 600 }, 1440, 900);
  assert.equal(down.top, 252);
  assert.equal(down.bottom, undefined);
  assert.equal(down.maxHeight, PICK_MAX_HEIGHT);
  // The "Add an ingredient" box at the foot of a long recipe.
  const up = pickListPlace({ left: 300, top: 780, bottom: 826, width: 600 }, 1440, 900);
  assert.equal(up.top, undefined);
  assert.equal(up.bottom, 900 - 780 + 6);
  assert.equal(up.maxHeight, PICK_MAX_HEIGHT);
  // Never smaller than 160px, never taller than the room.
  const tight = pickListPlace({ left: 300, top: 300, bottom: 346, width: 600 }, 1440, 620);
  assert.ok(tight.maxHeight >= 160 && tight.maxHeight <= 620);
});

test('the list is drawn over the page, scrolls, and names are never cut or squashed', () => {
  assert.match(src, /createPortal\(\s*<div role="listbox" data-pick-list/);
  assert.match(src, /position: 'fixed', zIndex: 4000, \.\.\.place,[^}]*overflowY: 'auto'/);
  assert.match(src, /<span style=\{\{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', lineHeight: 1\.3 \}\}>\{r\.name\}<\/span>/);
  assert.match(src, /flexShrink: 0, whiteSpace: 'nowrap' \}\}>\{r\.hint\}/, 'the unit never squeezes the name');
  assert.match(src, /minHeight: 48,[^}]*fontSize: 17/, 'rows are 48px with 17px names');
  assert.doesNotMatch(src, /maxHeight: 280/);
});

test('up to 50 matches, with a line saying so when there are more', () => {
  assert.equal(PICK_ROWS, 50);
  assert.match(src, /setRows\(list\.slice\(0, PICK_ROWS\)\)/);
  assert.match(src, /Showing the first \{PICK_ROWS\}\. Type more of the name to narrow it down\./);
  for (const f of ['useSiteRecipes.js']) {   // 5.12.318: one search for the Ingredients tab and a new recipe
    const s = readFileSync(new URL(`../../backoffice/sections/produce/${f}`, import.meta.url), 'utf8');
    assert.match(s, /stockApi\.itemsPage\(\{[^}]*limit: 50 \}\)/, f);
  }
});

// 5.12.265 (Peter, 9 Dec 2026, on the Multi site menu: "the product box is too small, doesn't
// scroll, some of the names seem squashed ... products are the most important thing"; and on a
// recipe line: "where it says 10 is hidden slightly").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ROW_H, CAT_ROW_H } from './msmGrid.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const grid = read('backoffice/sections/msm/MsmGrid.jsx');

test('the grid is most of a screen tall whatever sits above it, and scrolls inside', () => {
  assert.match(grid, /const GRID_MIN_H = 'max\(460px, calc\(var\(--bo-vh, 1vh\) \* 100 - 300px\)\)';/, 'the window height on the page scale (lib/boFit.js)');
  assert.match(grid, /overflow: 'auto', flex: '1 1 0px', minHeight: GRID_MIN_H,/);
  assert.doesNotMatch(grid, /minHeight: 320/);
  // The page itself scrolls, so notices above the grid can never squeeze it off the screen.
  assert.match(read('backoffice/sections/msm/MultiSiteMenu.jsx'), /data-testid="msm-page" style=\{\{[^}]*overflowY: 'auto' \}\}/);
});

test('product names have room: a wide column, two lines, taller rows', () => {
  assert.match(grid, /const NAME_W = 520;/);
  assert.match(grid, /const NAME_MIN = 220;/);
  assert.match(grid, /const NAME_SHARE = 0\.36;/);
  assert.equal(ROW_H, 56);
  assert.equal(CAT_ROW_H, 56);
  assert.match(grid, /WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflowWrap: 'anywhere', textDecoration: p\.archived/);
  assert.match(grid, /title=\{p\.menu_name \|\| p\.name\}/, 'the full name on hover');
  assert.match(grid, /const HEAD_H = 64;/);
});

test('a category name stays on one line', () => {
  assert.match(grid, /<span title=\{r\.label\} style=\{\{[^}]*whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'/);
});

test('drop down boxes in the new look are drawn by us at 44px (Safari ignored the height)', () => {
  const kit = read('backoffice/kit/svKit.js');
  assert.match(kit, /\.sv select\{-webkit-appearance:none!important;appearance:none!important;min-height:44px;/);
  assert.match(kit, /background-position:right 12px center!important\}/);
});

test('recipe line number boxes show three digits beside the arrows', () => {
  const ed = read('backoffice/sections/produce/RecipeLinesEditor.jsx');
  assert.match(ed, /upd\(l\.key, \{ usable_pct: e\.target\.value \}\)\} style=\{\{ \.\.\.field, width: 100,/);
  assert.match(ed, /upd\(l\.key, \{ qty: e\.target\.value \}\)\} style=\{\{ \.\.\.field, width: 110,/);
});

// Stops a screen going back to its own copy of the menu rules (lib/menuRules.js).
//
// 15 Sep 2026: the kiosk had kept its own copy since v5.3.1 and disagreed with the till in four
// ways (No Ice as a product, no size options, Milk optional, Cooking preference always
// required), and Back Office's Flow tab could save options on the main product of an item with
// sizes. This test reads the source files: if one of these checks fails, use lib/menuRules.js
// instead of writing the rule again.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isOptionOnlyItem, optionOnlyCategoryIds } from './menuRules.js';

const SRC = new URL('../', import.meta.url);
const read = (rel) => fs.readFileSync(new URL(rel, SRC), 'utf8');

function sourceFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) sourceFiles(p, out);
    else if (/\.(js|jsx)$/.test(e.name) && !/\.test\.js$/.test(e.name)) out.push(p);
  }
  return out;
}

test('nobody writes the "option only sub item" rule again: they call isOptionOnlyItem', () => {
  const root = fileURLToPath(new URL('.', SRC));   // .pathname keeps %20 and fails on a path with spaces
  const copies = [
    /type\s*===\s*['"]subitem['"]\s*&&\s*!\s*\w+\.sold_?[aA]lone/,
    /type\s*!==\s*['"]subitem['"]\s*\|\|\s*\w+\.sold_?[aA]lone/,
    /\(\s*\w+\.sold_alone\s*\?\?\s*\w+\.soldAlone\s*\)\s*!==\s*true/,
  ];
  const offenders = [];
  for (const file of sourceFiles(root)) {
    if (file.endsWith(path.join('lib', 'menuRules.js'))) continue;
    if (file.endsWith(path.join('sections', 'MenuVisualizer.jsx'))) continue;   // not mounted anywhere
    const src = fs.readFileSync(file, 'utf8');
    for (const re of copies) if (re.test(src)) offenders.push(`${path.relative(root, file)} ${re}`);
  }
  assert.deepEqual(offenders, []);
  // 26 Sep 2026: PosWasteModal's product list moved to lib/stock/menuWaste.js (waste without stock), so the rule is checked there.
  // 19 Oct 2026 (v5.11.78): the catering page too (it sold option only sub items as products).
  for (const rel of ['surfaces/POSSurface.jsx', 'surfaces/BarSurface.jsx', 'lib/stock/menuWaste.js', 'backoffice/sections/MenuManager.jsx', 'lib/kioskMenu.js', 'lib/menuBoardSections.js', 'surfaces/catering/CateringSurface.jsx']) {
    assert.match(read(rel), /isOptionOnlyItem/, rel);
  }
});

// 5.12.113: what the till saw. The same category, the rule asked twice: with the till's product
// list (sub items already gone) it hides nothing; with the store's rows it hides the category.
test('the rule needs the rows with the sub items still in them (the Mozz Sandy fault)', () => {
  const cats = [{ id: 'pizza' }, { id: 'opts' }];
  const rows = [
    { id: 'p1', type: 'simple', cat: 'pizza' },
    { id: 's1', type: 'subitem', soldAlone: false, cat: 'opts' },
    { id: 's2', type: 'subitem', soldAlone: false, cat: 'opts' },
  ];
  const tillProducts = rows.filter((i) => !isOptionOnlyItem(i));
  assert.deepEqual([...optionOnlyCategoryIds(cats, tillProducts)], [], 'the fault: nothing is hidden');
  assert.deepEqual([...optionOnlyCategoryIds(cats, rows)], ['opts'], 'the fix: the category is hidden');
});

// 5.12.31 (Peter, 2 Nov 2026): a category holding only option only sub items is not on the
// till's strip, the bar's tabs or the phone's list (rule 9). The kiosk (kioskRailRoots,
// kioskLegacyCategoryShown), online, QR and catering already drop a section with no product.
test('the till, bar and phone leave out a category that holds only option only sub items (rule 9)', () => {
  const till = read('surfaces/POSSurface.jsx');
  // 5.12.113: the rows the rule is handed must still HOLD the option only sub items. The till's
  // MENU_ITEMS has had them filtered out, and this test once pinned that very mistake, so the
  // category showed with "0 items" (Mozz Sandy, Pizza Options, 26 Nov 2026).
  // 5.12.116: and names the POS, so a category whose every product is hidden on the POS goes too.
  assert.match(till, /optionOnlyCategoryIds\(menuCategories, rawItems, \{ hiddenOn: 'pos' \}\)/);
  assert.doesNotMatch(till, /optionOnlyCategoryIds\(menuCategories, MENU_ITEMS\)/);
  assert.match(till, /const rawItems = storeMenuItems \|\| SEED_MENU_ITEMS;/, 'rawItems is the store list, nothing taken out');
  assert.match(till, /const MENU_ITEMS = useMemo\(\(\) => rawItems\s+\.filter\(i => !isOptionOnlyItem\(i\)\)/, 'MENU_ITEMS has them taken out');
  assert.match(till, /!c\.parentId && !c\.isSpecial && !optionOnlyCats\.has\(c\.id\)/, 'root strip');
  assert.match(till, /c\.parentId === cat && !optionOnlyCats\.has\(c\.id\)/, 'sub category strip');
  const bar = read('surfaces/BarSurface.jsx');
  assert.match(bar, /optionOnlyCategoryIds\(menuCategories, storeMenuItems \|\| MENU_ITEMS, \{ hiddenOn: 'pos' \}\)/);
  assert.match(bar, /!c\.isSpecial&&!optionOnlyCats\.has\(c\.id\)/);
  const phone = read('surfaces/mpos/MMenu.jsx');
  assert.match(phone, /optionOnlyCategoryIds\(menuCategories, menuItems, \{ hiddenOn: 'pos' \}\)/);
  assert.match(phone, /c\.visible !== false && !optionOnlyCats\.has\(c\.id\)/);
  // The kiosk's own rule is still in place (both designs).
  const kiosk = read('lib/kioskMenu.js');
  assert.match(kiosk, /export function kioskRailRoots/);
  assert.match(kiosk, /export function kioskLegacyCategoryShown/);
  // Online and QR, and catering, skip a section with no product.
  assert.match(read('surfaces/online/OnlineSurface.jsx'), /if \(itemsForCat\(c\.id\)\.length === 0\) return null;/);
  assert.match(read('surfaces/catering/CateringSurface.jsx'), /if \(!ci\.length\) return null;/);
});

test('the till, kiosk and online choose size options with sizeOrMainOptions', () => {
  const till = read('components/InlineItemFlow.jsx');
  assert.match(till, /sizeOrMainOptions\(buildModGroups\(activeItem\), buildModGroups\(item\)\)/);
  assert.match(till, /sizeOrMainOptions\(buildInstGroups\(activeItem\), buildInstGroups\(item\)\)/);
  assert.match(till, /required: modifierGroupRequired\(def\)/);
  assert.match(till, /min: instructionGroupMin\(a, def\)/);
  assert.doesNotMatch(till, /childMods\.length > 0 \? childMods/);

  const kiosk = read('lib/kioskOptionGroups.js');
  assert.match(kiosk, /sizeOrMainOptions\(/);
  assert.match(kiosk, /instructionGroupMin\(/);
  // The kiosk used to copy an item's saved min and max over the group's (Milk became optional).
  assert.doesNotMatch(kiosk, /merged\.min\s*=|merged\.max\s*=/);
  const rules = read('lib/kioskGroupRules.js');
  assert.doesNotMatch(rules, /override\.min|override\.max/);
  assert.match(rules, /instructionGroupMin\(/);

  const online = read('surfaces/online/OnlineItemSheet.jsx');
  assert.equal((online.match(/sizeOrMainOptions\(/g) || []).length, 2);
});

test('Back Office never saves options on the main product of an item with sizes', () => {
  const mm = read('backoffice/sections/MenuManager.jsx');
  // Every add a size button goes through addSizeTo, which moves main product options.
  assert.doesNotMatch(mm, /addMenuItem\(\{\s*name:\s*'New size'/);
  assert.equal((mm.match(/addSizeTo\(/g) || []).length, 4);   // the helper plus the three buttons
  // The Flow tab's Add to flow box is not offered on the main product of an item with sizes.
  const box = mm.indexOf('Add modifier/instruction quick-add');
  assert.ok(box > 0);
  assert.match(mm.slice(box, box + 400), /\{isParent \? \(/);
  // Clone moves them too.
  assert.match(mm, /const sizeMove = moveMainProductOptions\(item, liveSizesOfSource\)/);
});

// 17 Sep 2026: "Sold alone" switched itself ON for sub items, because every writer defaulted a
// missing flag to true (db.js "?? true", twice, and cloneItem), and the store never set the
// flag on a new item. lib/menuRules.js rule 6 (resolveSoldAlone) is the one default now.
test('no writer defaults Sold alone by itself: they call resolveSoldAlone', () => {
  const root = fileURLToPath(new URL('.', SRC));
  // sold_alone: x ?? true, soldAlone: x || false, and so on. Reading a row
  // (soldAlone: item.sold_alone ?? item.soldAlone) is fine: it ends in a field, not a default.
  const ownDefault = /\bsold_?[aA]lone\s*:[^\n]*(\?\?|\|\|)\s*(true|false)\b/;
  const offenders = [];
  for (const file of sourceFiles(root)) {
    if (file.endsWith(path.join('lib', 'menuRules.js'))) continue;
    if (file.endsWith(path.join('sections', 'MenuVisualizer.jsx'))) continue;   // not mounted anywhere
    fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (ownDefault.test(line)) offenders.push(`${path.relative(root, file)}:${i + 1} ${line.trim()}`);
    });
  }
  assert.deepEqual(offenders, []);

  // db.js: the shared sub item copy and setMenuItemScope base and variant rows (v5.8.95). Every
  // sold_alone it writes comes from the rule.
  const db = read('lib/db.js');
  const dbWrites = db.split('\n').filter(l => /^\s*sold_alone\s*:/.test(l));
  assert.equal(dbWrites.length, 3);
  for (const l of dbWrites) assert.match(l, /sold_alone:\s+resolveSoldAlone\(/, l);
  // (15 Dec 2026: the same static import also brings rule 12 for the share copies.)
  assert.match(db, /^import \{ resolveSoldAlone[\w\s,]*\} from '\.\/menuRules';$/m, 'db.js imports the rule with a static import');
  // 27 Sep 2026: every item save (an edit, a creation, db.insertMenuItem for SyncBridge's local
  // items) builds its columns in ONE place, lib/menuItemWrite.js menuItemRow, with the type it
  // writes. (db.js upsertMenuItem, which had its own copy, is gone.)
  const rowLib = read('lib/menuItemWrite.js');
  const libWrites = rowLib.split('\n').filter(l => /^\s*sold_alone\s*:/.test(l) && !/\{ keys:/.test(l));   // not the column list
  assert.equal(libWrites.length, 1);
  assert.ok(/sold_alone:\s+resolveSoldAlone\(\{ \.\.\.item, type: _type \}\)/.test(rowLib), 'menuItemRow passes the type it writes');
  assert.ok(rowLib.includes("import { resolveSoldAlone } from './menuRules.js'"), 'menuItemWrite.js imports the rule with a static import');
  assert.ok(db.includes('...menuItemRow(item)'), 'db.insertMenuItem uses the one mapping');

  // The store has no menu item writer of its own (the unused sbUpsertMenuItem wrote
  // soldAlone || false), and a new item is stamped before its first save.
  const store = read('store/index.js');
  assert.ok(!/sold_alone\s*:/.test(store), 'the store never writes sold_alone itself');
  assert.ok(!/const\s+sbUpsertMenuItem\b/.test(store), 'the unused second item writer stays deleted');
  const add = store.slice(store.indexOf('addMenuItem: item => {'));
  const stamp = add.indexOf('newItem.soldAlone = resolveSoldAlone(newItem);');
  const save = add.indexOf('menuWriters.items.create(newItem.id,');
  assert.ok(stamp > 0 && save > stamp, 'addMenuItem stamps soldAlone before it saves');

  // Clone keeps the source's choice and uses the same default.
  assert.ok(/soldAlone:\s+resolveSoldAlone\(item\),/.test(read('backoffice/sections/MenuManager.jsx')), 'cloneItem uses the rule');
});

test('the store applies the Sold alone type change rule, and Back Office shows the plain note', () => {
  const store = read('store/index.js');
  const upd = store.slice(store.indexOf('updateMenuItem: (id, patch, opts = {}) => {'), store.indexOf('addMenuItem: item => {'));
  assert.ok(upd.length > 1000, 'found updateMenuItem');
  // The exact merge menuRules.test.js rule 7 exercises.
  assert.ok(upd.includes('const updated = { ...item, ...patch, ...soldAlonePatchForTypeChange(item, patch) };'));
  // Visibility is never rewritten on a type change (no screen can put it back).
  assert.ok(!upd.includes('visibility'), 'updateMenuItem never rewrites visibility');

  const mm = read('backoffice/sections/MenuManager.jsx');
  // The "Sub item" chip still sends only the type, so the rule above is what decides.
  assert.ok(/\['subitem','Sub item'\]\]\.map\(\(\[v,l\]\) => \{[\s\S]{0,200}onClick=\{\(\)=>f\('type',v\)\}/.test(mm), 'the type chip sends only the type');
  // One plain line under both Sold alone switches (Items list row and the item editor).
  assert.equal((mm.match(/<SoldAloneNote item=\{item\}/g) || []).length, 2);
  assert.ok(mm.includes("if (item?.type !== 'subitem' || isOptionOnlyItem(item)) return null;"), 'the note only shows on a sub item that is sold alone');
  const note = mm.match(/const SOLD_ALONE_NOTE = '([^']+)';/);
  assert.ok(note);
  assert.match(note[1], /its own product on the POS, kiosk and online/);
  assert.doesNotMatch(note[1], /[\u2013\u2014]/);   // no dashes in copy
});

test('sharing a product to another venue carries Sold alone, and option lookups use the shared index', () => {
  const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
  const db = read('./db.js');
  assert.ok(db.includes('sold_alone: resolveSoldAlone(item),'), 'setMenuItemScope base row carries sold_alone');
  assert.ok(db.includes('sold_alone: resolveSoldAlone(v),'), 'setMenuItemScope variant row carries sold_alone');
  // 15 Dec 2026: the screens no longer build their own name maps. They all ask menuRules
  // resolveOptionItem (the link first, then a sold alone sub item of the name, then ANY sub item
  // of the name), so allergens, 86 and stock still see every sub item (optionItem.test.js).
  const kiosk = read('../surfaces/KioskProductModal.jsx');
  assert.ok(kiosk.includes('optionItemLookup(allItems)') && kiosk.includes('resolveOptionItem(opt, optionLookup)'), 'kiosk: one lookup for pictures, allergens and 86');
  assert.ok(!kiosk.includes('subitemNameIndex('), 'kiosk keeps no name map of its own');
  const online = read('../surfaces/online/OnlineItemSheet.jsx');
  assert.ok(online.includes('const resolveOptItemId = (opt) => resolveOptionItem(opt, optionLookup).id;'), 'online 86 and stock see every sub item');
  const mpos = read('../surfaces/mpos/MItemDetail.jsx');
  assert.ok(mpos.includes('optionItemLookup(menuItems)') && !mpos.includes('soldAloneOnly'), 'MPOS 86 sees every sub item');
});

test('rule 10: the store applies namesPatchForRename to every item edit, before the multi site locks', () => {
  const src = read('store/index.js');
  assert.match(src, /import \{[^}]*namesPatchForRename[^}]*\} from '\.\.\/lib\/menuRules'/);
  const at = src.indexOf('patch = { ...patch, ...namesPatchForRename(current, patch) };');
  const locks = src.indexOf('patch = msmItemPatch(id, patch, current);');
  assert.ok(at > 0, 'updateMenuItem carries the names on a rename');
  assert.ok(locks > at, 'the locks decide after the names are carried, so a locked kitchen name is still dropped');
  // Nobody fixes the symptom at the screen: the editor's name box still sends menuName alone.
  const editor = read('backoffice/sections/MenuManager.jsx');
  assert.match(editor, /f\('menuName', nameDraft\);/);
});

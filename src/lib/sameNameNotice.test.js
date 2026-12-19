// Back Office Menu: the notice for names more than one live item has (15 Dec 2026; lib/menuRules.js
// rule 12). New pairs cannot be made any more, but a site can already have some (Hot Chick &
// Twisted Burger's two "Hot Chick Miso Mayo" sub items). The notice lists each name with a button
// to open every item that has it. It only reads: nothing is ever changed for the venue.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { duplicateNameGroups, duplicateNameWords } from './menuRules.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MM = readFileSync(path.join(here, '../backoffice/sections/MenuManager.jsx'), 'utf8');
const deepFreeze = (o) => { Object.values(o).forEach((v) => v && typeof v === 'object' && deepFreeze(v)); return Object.freeze(o); };

const menu = deepFreeze([
  { id: 'mayo-1', name: 'Hot Chick Miso Mayo', menuName: 'Hot Chick Miso Mayo', type: 'subitem', soldAlone: false },
  { id: 'burger', name: 'Hot Chick', menuName: 'Hot Chick', type: 'modifiable' },
  { id: 'mayo-2', name: 'Hot Chick Miso Mayo', menuName: 'hot chick miso mayo ', type: 'subitem', soldAlone: false },
  { id: 'cola-p', name: 'Cola', menuName: 'Cola', type: 'simple' },
  { id: 'cola-s', name: 'Cola', menu_name: 'Cola', type: 'subitem' },              // a raw row: snake_case
  { id: 'small-1', name: 'Small', menuName: 'Small', type: 'simple', parentId: 'burger' },
  { id: 'small-2', name: 'Small', menuName: 'Small', type: 'simple', parent_id: 'cola-p' },
  { id: 'gone', name: 'Hot Chick', menuName: 'Hot Chick', type: 'simple', archived: true },
  { id: 'sp1', name: 'Spacer', menuName: '', type: 'spacer' },
  { id: 'sp2', name: 'Spacer', menuName: '', type: 'spacer' },
]);

test('each name more than one live item has, with every item, in name order; never changes the menu', () => {
  const before = JSON.stringify(menu);
  const g = duplicateNameGroups(menu);
  assert.deepEqual(g, [
    { name: 'Cola', items: [{ id: 'cola-p', name: 'Cola', kind: 'product' }, { id: 'cola-s', name: 'Cola', kind: 'sub item' }] },
    { name: 'Hot Chick Miso Mayo', items: [{ id: 'mayo-1', name: 'Hot Chick Miso Mayo', kind: 'sub item' }, { id: 'mayo-2', name: 'hot chick miso mayo', kind: 'sub item' }] },
  ]);
  assert.equal(JSON.stringify(menu), before, 'reads only');
  assert.deepEqual(duplicateNameGroups([]), []);
  assert.deepEqual(duplicateNameGroups(null), []);
});

test('sizes, spacers and archived items are never listed', () => {
  const ids = duplicateNameGroups(menu).flatMap((g) => g.items.map((x) => x.id));
  for (const id of ['small-1', 'small-2', 'gone', 'sp1', 'sp2', 'burger']) assert.ok(!ids.includes(id), id);
});

test('the words are plain, say nothing changes on its own, and are empty when no name is shared', () => {
  assert.equal(duplicateNameWords([]), '');
  const one = duplicateNameWords(duplicateNameGroups(menu).slice(0, 1));
  assert.equal(one, '1 name is used by more than one item at this site. Two items with one name get mixed up (an option can show the other one\'s picture). Open them and rename one. Nothing changes until you do.');
  assert.match(duplicateNameWords(duplicateNameGroups(menu)), /^2 names are used/);
  assert.doesNotMatch(one, /[–—]|\btill\b/i);
});

test('Menu manager shows the notice above its tabs, and Open takes you to the item on the Items tab', () => {
  assert.match(MM, /const sameNames = useMemo\(\(\) => duplicateNameGroups\(menuItems\), \[menuItems\]\);/);
  assert.match(MM, /\{sameNames\.length > 0 && <SameNameNotice groups=\{sameNames\} onOpen=\{openFromNotice\} \/>\}/);
  assert.match(MM, /const openFromNotice = useCallback\(\(id\) => \{ setTab\('items'\); setOpenItem\(\(o\) => \(\{ id, n: \(o\?\.n \|\| 0\) \+ 1 \}\)\); \}, \[\]\);/);
  assert.match(MM, /\{tab==='items' {8}&& <ItemsLibrary key=\{openItem\?\.n \|\| 0\} openItem=\{openItem\} \/>\}/, 'each Open mounts the tab afresh: no filter hides the item');
  assert.match(MM, /onClick=\{\(\)=>\{ setTab\(id\); setOpenItem\(\(o\) => \(o\?\.id \? \{ id: null, n: o\.n \} : o\)\); \}\}/, 'a tab picked by hand never reopens that item');
  const lib = MM.slice(MM.indexOf('function ItemsLibrary('), MM.indexOf('function ItemsLibrary(') + 4000);
  assert.match(lib, /const \[selItemId, {2}setSelItemId\] {2}= useState\(\(\) => openItem\?\.id \|\| null\);/, 'its editor opens');
});

test('the notice only reads: no save, archive or toast from it', () => {
  const notice = MM.slice(MM.indexOf('function SameNameNotice('), MM.indexOf('export default function MenuManager('));
  assert.ok(notice.length > 200);
  assert.doesNotMatch(notice, /updateMenuItem|addMenuItem|archiveMenuItem|showToast|markBOChange|supabase|useStore/);
  assert.match(notice, /onClick=\{\(\) => onOpen\(x\.id\)\}/, 'each item has its own Open button');
  assert.match(notice, /minHeight:48/, 'design language: 48 px buttons');
  // Many sites: an item the Multi site menu manages is renamed there (Back Office shows it read only).
  assert.match(notice, /An item your Multi site menu manages is renamed there\./);
});

// 19 Dec 2026: Peter: the notices took half the screen and the menu could not be worked on.
test('the notices start one line high and open on a press', async () => {
  const { duplicateNameShortWords } = await import('./menuRules.js');
  assert.equal(duplicateNameShortWords([]), '');
  assert.equal(duplicateNameShortWords(duplicateNameGroups(menu)), '2 names are used by more than one item here. Rename one of each.');
  const notice = MM.slice(MM.indexOf('function SameNameNotice('), MM.indexOf('export default function MenuManager('));
  assert.match(notice, /const \[open, setOpen\] = useState\(false\);/, 'closed by default');
  assert.match(notice, /\{open \? duplicateNameWords\(groups\) : duplicateNameShortWords\(groups\)\}/);
  assert.match(notice, /\{open && shown\.map/, 'the Open buttons only show once opened');
  assert.match(notice, /\{open \? 'Hide' : 'Show them'\}/);
  assert.match(MM, /\{heldShared\.length > 0 && <OneLineNote text=\{heldByNameWords\(heldShared\)\} \/>\}/, 'the held back note is one line');
  assert.match(MM, /textOverflow:'ellipsis' \}\}>\{missingShared\.slice\(0,4\)/, 'the not here yet names are one line');
});

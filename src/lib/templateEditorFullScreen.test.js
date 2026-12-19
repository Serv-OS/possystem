// 5.12.307 (Peter, 16 Dec 2026): the offer letter and contract template editor fills the screen,
// takes a Word or text file, and puts a merge field at the cursor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../backoffice/sections/workforce/WfSettings.jsx', import.meta.url), 'utf8');
const ed = src.slice(src.indexOf('function TemplateEditor('), src.indexOf('function SectionModal('));

import { insertAt, readTemplateFile } from '../staff/templateFile.js';
const helpers = readFileSync(new URL('../staff/templateFile.js', import.meta.url), 'utf8');

test('the editor fills the screen and the body and preview take the height', () => {
  assert.match(ed, /width: 'calc\(var\(--bo-vw, 1vw\) \* 100\)', height: 'calc\(var\(--bo-vh, 1dvh\) \* 100\)'/, 'the whole window at any Back Office scale');
  assert.doesNotMatch(ed, /maxWidth: 760/, 'the old 760 wide box is gone');
  assert.doesNotMatch(ed, /height: 300/, 'no fixed 300 high body or preview');
  assert.match(ed, /const pane = \{ flex: 1, minHeight: 0/);
});

test('a Word or text file can be uploaded into the body', () => {
  assert.match(ed, /accept="\.docx,\.txt,\.md,/);
  assert.match(ed, /Upload Word or text file/);
  assert.match(helpers, /import\('mammoth\/mammoth\.browser\.min\.js'\)/, 'the Word reader loads only when needed');
  assert.match(helpers, /old Word file \(\.doc\)/);
  assert.match(helpers, /A PDF cannot be read here/);
  assert.match(ed, /window\.confirm\(`Replace the text in the box with/, 'never overwrites typed text without asking');
});

test('a merge field goes where the cursor is', () => {
  assert.deepEqual(insertAt('Dear , welcome', 'first_name', 5, 5), { body: 'Dear {{first_name}}, welcome', caret: 19 });
  assert.deepEqual(insertAt('Dear X, hi', 'first_name', 5, 6), { body: 'Dear {{first_name}}, hi', caret: 19 }, 'replaces the selection');
  assert.equal(insertAt('abc', 'today').body, 'abc{{today}}', 'no cursor: on the end');
  assert.equal(insertAt('abc', 'today', 99, 99).body, 'abc{{today}}');
});

test('a file that is not Word or text says what to do', async () => {
  assert.match((await readTemplateFile({ name: 'x.pdf' })).error, /PDF/);
  assert.match((await readTemplateFile({ name: 'x.doc' })).error, /Save As/);
  assert.equal((await readTemplateFile({ name: 'a.txt', text: async () => 'Hello {{first_name}}' })).text, 'Hello {{first_name}}');
});

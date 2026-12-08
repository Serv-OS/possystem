// 5.12.233: the AI Manager in Back Office (screen, Overview strip, bell) and the morning brief switch.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { doneTimeline } from './aiActions.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-08T15:00:00Z');

test('Done by AI: the last 24 hours, newest first, with who said so', () => {
  const rows = doneTimeline([
    { id: 'p', status: 'pending', title: 'waiting', created_at: '2026-12-08T14:00:00Z' },
    { id: 'old', status: 'done', title: 'old', finished_at: '2026-12-07T10:00:00Z' },
    { id: 'a', status: 'done', title: 'Printer moved', decided_by_kind: 'automatic', finished_at: '2026-12-08T11:00:00Z', venue: 'Preston', result_words: 'Fixed.' },
    { id: 'b', status: 'declined', title: 'Order oat milk', decided_by_name: 'Sam', decided_at: '2026-12-08T13:00:00Z' },
    { id: 'c', status: 'failed', title: 'Reprint', decided_by_name: 'Jo', finished_at: '2026-12-08T12:00:00Z' },
    { id: 'd', status: 'expired', title: 'Approve', finished_at: '2026-12-08T09:00:00Z' },
  ], NOW);
  assert.deepEqual(rows.map((r) => r.id), ['b', 'c', 'a', 'd']);
  assert.equal(rows.find((r) => r.id === 'a').who, 'By itself');
  assert.equal(rows.find((r) => r.id === 'b').who, 'No from Sam');
  assert.equal(rows.find((r) => r.id === 'c').who, 'Yes from Jo');
  assert.equal(rows.find((r) => r.id === 'c').tone, 'failed');
  assert.equal(rows.find((r) => r.id === 'd').who, 'Nobody answered');
  assert.deepEqual(doneTimeline(null, NOW), []);
});

test('the server: the morning brief can be turned on or off by an owner or admin, nothing else new', () => {
  const fn = read('../../supabase/functions/ai-actions/index.ts');
  assert.match(fn, /const BRIEF_LEVELS = \['suggest', 'off'\];/);
  assert.match(fn, /if \(!mayChangeAgents\) return json\(\{ error: 'Only an owner or admin can change this\.' \}, 403\);/);
  assert.match(fn, /return json\(\{ error: 'That AI agent cannot be changed here\.' \}, 400\);/);
  assert.match(fn, /finished_at: item\.finished_at \|\| null/);
  // The brief cron already skips a company whose morning brief is off.
  assert.match(read('../../supabase/functions/ai-morning-brief/index.ts'), /autonomyOf\(\(r as any\)\.autonomy\) === 'off'/);
});

test('Back Office: its own sidebar item, a slim Overview strip, a bell, one load for all three', () => {
  const bo = read('../backoffice/BackOfficeApp.jsx');
  assert.match(bo, /const aiItems = useActionItems\(\{ skip: isMock \|\| !authUser \|\| !secondStepOk \|\| !orgCtx \|\| !canOpen\('ai-manager'\), pollMs: 120000 \}\);/);
  assert.match(bo, /<AiBell source=\{aiItems\} onOpen=\{\(\) => setSection\('ai-manager'\)\} \/>/);
  assert.match(bo, /\{section === 'ai-manager' && <AiManager source=\{aiItems\} canOpen=\{canOpen\} setSection=\{setSection\} userName=\{[^}]+\} \/>\}/);
  assert.match(bo, /\{aiItems && <AiManagerStrip source=\{aiItems\} onOpen=\{\(\) => setSection\('ai-manager'\)\} \/>\}/);
  const ui = read('../backoffice/sections/AiManager.jsx');
  // The strip shows at most one item: it never pushes the sales down.
  assert.match(ui, /hideHead limit=\{1\} showAnswered=\{false\}/);
  for (const p of ['../backoffice/sections/AiManager.jsx', './aiActions.js', '../surfaces/shared/AiActionItems.jsx']) {
    const src = read(p);
    assert.doesNotMatch(src, /[–—]/, p);
    assert.doesNotMatch(src, /\p{Extended_Pictographic}/u, p);
    assert.doesNotMatch(src, /\btills?\b/i, p);
  }
});

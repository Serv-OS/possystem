// 5.12.170 (Peter, 30 Nov 2026, the Mozz catering page next to Toast's): a card shows the start of
// the description (two lines, then "..."), and the full description keeps its own line breaks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

test('the catering card shows two lines of the description, like the online card', () => {
  assert.match(read('../surfaces/catering/CateringSurface.jsx'), /tItemDescription\(item\) && <div style=\{\{ fontSize: 15, lineHeight: 1\.45, color: '#64748b', marginTop: 4, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' \}\}>/);
});

test('the full description keeps its line breaks on every product sheet', () => {
  for (const f of ['../surfaces/online/OnlineItemSheet.jsx', '../surfaces/online/OnlineComboSheet.jsx', '../surfaces/KioskProductModal.jsx', '../surfaces/kiosk/KioskItemSheet.jsx']) {
    assert.match(read(f), /whiteSpace: 'pre-line'/, f);
  }
});

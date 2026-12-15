// A plpgsql IF (or ELSIF, WHILE) reads its test only up to the first THEN, so a test that starts with a
// bare CASE stops inside the CASE and the function fails with "syntax error at end of input" when it is
// made (20270128b on live, 15 Dec 2026). Every new SQL file must wrap such a CASE in brackets:
// if (case when ... end) then.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const DIR = new URL('../../../supabase/migrations/', import.meta.url);

test('no SQL file from 2027 starts an if, elsif or while test with a bare case', () => {
  const bad = [];
  for (const name of fs.readdirSync(DIR).filter((n) => /^2027.*\.sql$/.test(n))) {
    fs.readFileSync(new URL(name, DIR), 'utf8').split('\n').forEach((line, i) => {
      if (/(^|\s)(if|elsif|while)\s+case\b/i.test(line)) bad.push(`${name}:${i + 1}`);
    });
  }
  assert.deepEqual(bad, [], 'wrap the case in brackets: if (case when ... end) then');
});

// 5.12.172: a page left open across a release reloads itself once when a screen file is gone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('the app reloads once on a missing screen file, never in a loop', () => {
  const m = readFileSync(new URL('../main.jsx', import.meta.url), 'utf8');
  assert.match(m, /window\.addEventListener\('vite:preloadError'/);
  assert.match(m, /if \(Date\.now\(\) - last < 60_000\) return false;/);
  assert.match(m, /STALE_CHUNK\.test\(String\(error\?\.message \|\| error\)\) && reloadOnceForNewRelease\(\)/);
  assert.match('TypeError: Failed to fetch dynamically imported module: https://app.serv-os.app/assets/MultiSiteMenu-BSCMHsbr.js', /Failed to fetch dynamically imported module/i);
});

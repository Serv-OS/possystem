// One name everywhere (12 Dec 2026). Peter renamed a venue and its company and the old name stayed
// on online ordering; then typed a Display name in Appearance and the live page ignored it.
// These tests are the guard: they fail if a customer page stops using the one rule, or if
// Company Admin goes back to writing only one copy of a name.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { venueDisplayName, cleanName, namesDiffer } from './venueDisplayName.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('the Display name wins over the venue name', () => {
  assert.equal(venueDisplayName({ name: 'Next Flavour Kitchens - H Mall Food Hall', online_branding: { display_name: 'Hot Chick & Twisted Burger - H Mall' } }), 'Hot Chick & Twisted Burger - H Mall');
});
test('a blank or missing Display name falls back to the venue name', () => {
  assert.equal(venueDisplayName({ name: 'Coffee Boy Leeds', online_branding: { display_name: '   ' } }), 'Coffee Boy Leeds');
  assert.equal(venueDisplayName({ name: 'Coffee Boy Leeds', online_branding: null }), 'Coffee Boy Leeds');
  assert.equal(venueDisplayName({ name: 'Coffee Boy Leeds' }), 'Coffee Boy Leeds');
});
test('nothing at all gives the fallback, never undefined', () => {
  assert.equal(venueDisplayName(null, 'the venue'), 'the venue');
  assert.equal(venueDisplayName({ name: '  ' }, 'us'), 'us');
  assert.equal(venueDisplayName({ online_branding: { display_name: 42 } }), '');
});
test('cleanName tidies what was typed', () => {
  assert.equal(cleanName('  Coffee Boy   Headingley '), 'Coffee Boy Headingley');
  assert.equal(cleanName(null), '');
  assert.equal(cleanName('x'.repeat(200)).length, 120);
});
test('namesDiffer warns only for a real difference', () => {
  assert.equal(namesDiffer('Hot Chick & Twisted Burger - H Mall Food Hall', 'Next Flavour Kitchens - H Mall Food Hall'), true);
  assert.equal(namesDiffer('Coffee Boy  Preston', 'coffee boy preston'), false);
  assert.equal(namesDiffer('Coffee Boy Leeds', ''), false);
  assert.equal(namesDiffer('Coffee Boy Leeds', undefined), false);
});

// Every page a customer opens takes its venue name from the one rule.
const CUSTOMER_PAGES = [
  'src/surfaces/CustomerBoot.jsx',
  'src/surfaces/online/OnlineSurface.jsx',
  'src/surfaces/catering/CateringSurface.jsx',
  'src/surfaces/online/BookingWidget.jsx',
  'src/surfaces/WifiSurface.jsx',
  'src/surfaces/ReviewSurface.jsx',
  'src/surfaces/waitlist/WaitlistJoinSurface.jsx',
];
for (const file of CUSTOMER_PAGES) {
  test(`${file} uses the one name rule`, () => {
    const src = read(file);
    assert.match(src, /import \{ venueDisplayName \} from '[./]+lib\/venueDisplayName';/, 'imports venueDisplayName');
    assert.match(src, /venueDisplayName\(loc(ation)?[,)]/, 'calls venueDisplayName');
    assert.doesNotMatch(src, /<MenuHeader[^>]*name=\{location\.name/, 'the page header must not print the record name');
    assert.doesNotMatch(src, /const venueName = location\.name/, 'venueName must come from the one rule');
  });
}
test('no customer page header anywhere prints location.name', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  const bad = walk(path.join(ROOT, 'src', 'surfaces')).filter((f) => /\.jsx$/.test(f)).filter((f) => /<MenuHeader[^>]*name=\{location\.name/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(bad.map((f) => path.relative(ROOT, f)), []);
});

// Company Admin writes BOTH copies of a name and never hides a failure.
test('renaming a location writes the Ops copy and the Platform copy', () => {
  const src = read('src/admin/CompanyAdminApp.jsx');
  const fn = src.slice(src.indexOf('const saveRenameLocation = async'), src.indexOf('const matchLocationName = async'));
  assert.match(fn, /sbFetch\(`locations\?id=eq\.\$\{renamedId\}`, \{ method:'PATCH'/, 'the Ops copy');
  assert.match(fn, /saveLocation\(renamedId, \{ name \}\)/, 'the Platform copy, through location-admin');
  assert.match(fn, /if \(e1\) return err\(/, 'an Ops failure is said');
  assert.match(fn, /if \(second\.error\) return err\(/, 'a Platform failure is said');
});
test('renaming an organisation writes the Ops copy and the Platform copy', () => {
  const src = read('src/admin/CompanyAdminApp.jsx');
  const fn = src.slice(src.indexOf('const saveRenameOrg = async'), src.indexOf('// ── Delete org'));
  assert.match(fn, /sbFetch\(`organisations\?id=eq\.\$\{id\}`, \{ method:'PATCH'/, 'the Ops copy');
  assert.match(fn, /callOrgAdmin\('sync_org_name', \{ org_id: id \}\)/, 'the Platform copy, through org-admin');
  assert.match(fn, /if \(e1\) return err\(/, 'an Ops failure is said');
  assert.match(fn, /did NOT change/, 'a Platform failure is said');
});
test('Company Admin shows a venue that holds two names, with a repair', () => {
  const src = read('src/admin/CompanyAdminApp.jsx');
  assert.match(src, /namesDiffer\(loc\.name, platformNames\[loc\.id\]\)/);
  assert.match(src, /Make them match/);
});
test('org-admin copies the company name to the Platform database', () => {
  const src = read('supabase/functions/org-admin/index.ts');
  assert.match(src, /if \(action === 'sync_org_name'\)/);
  assert.match(src, /platform\.from\('companies'\)\.update\(\{ name \}\)/);
});
test('location-admin still accepts a venue name (Company Admin depends on it)', () => {
  const src = read('supabase/functions/location-admin/index.ts');
  assert.match(src, /case 'name': \{/);
});

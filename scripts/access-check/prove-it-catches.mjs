// scripts/access-check/prove-it-catches.mjs
//
// PROVES THE ACCESS CHECK CAN FAIL (11 Dec 2026). A check that has only ever passed proves
// nothing: on 13 Oct a review made 81 small breaks in the card reader fix and 11 survived every
// test. This breaks the REAL code one fault at a time (the four faults of 11 Dec 2026 first) and
// requires src/lib/access/accessMatrix.test.js to go red for each, by a test that walks a person
// through a door, not by a line that only matches text.
//
//   node scripts/access-check/prove-it-catches.mjs      (from the repository root)
//
// Every file is put back from a copy taken before the change, even if a run throws. It is not
// part of `npm test` (it rewrites source files while it runs). Run it after changing the access
// check, create-user, staff-portal, boPrincipal.js, siteLinkRules.js or boDoor.js. A fault listed
// as SKIPPED means its text was not found: the code moved, so bring the list up to date.
// 11 Dec 2026: 20 of 20 caught.
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

const F = {
  portal: 'supabase/functions/staff-portal/index.ts',
  cu: 'supabase/functions/create-user/index.ts',
  door: 'src/lib/boDoor.js',
  rule: 'supabase/functions/_shared/boPrincipal.js',
  link: 'supabase/functions/_shared/siteLinkRules.js',
};
const M = [
  ['6 Aug fault: the staff reset refuses any login with a profile row', F.portal, "if (isBackOfficeLogin(prof, !!locs?.length)) {", "if (prof || locs?.length) {"],
  ['11 Dec fault: Back Office opens on the switch alone', F.door, "return profile.bo_access !== false && isBackOfficeLogin(profile, Number(accessibleCount) > 0);", "return profile.bo_access !== false;"],
  ['11 Dec fault: the off switch leaves the site link', F.cu, "const { error: delErr } = await supabaseAdmin.from('user_locations').delete().eq('user_id', targetId).eq('location_id', locationId);", "const delErr = null;"],
  ['root fault: an empty login given access keeps its birth label', F.cu, "emptyLogin = !held.error && !links.error && !isBackOfficeLogin(held.data, !!links.data?.length);", "emptyLogin = false;"],
  ['a new Back Office login is left to the default switch', F.cu, "      bo_access: true,\n", ""],
  ['staff-portal stops labelling a new staff login', F.portal, ".update({ ...NO_ACCESS_PROFILE })", ".update({ full_name: null })"],
  ["yesterday's rule: a company or site on the profile makes a Back Office login", F.rule, "return role === 'owner' && !!profile.org_id;", "return !!(profile.org_id || profile.location_id);"],
  ['a manager can switch off an owner whose link says manager', F.link, "const targetRank = Math.max(rankOf(targetSiteRole), ownerOfThisCompany ? SITE_RANK.owner : 0);", "const targetRank = rankOf(targetSiteRole);"],
  ['old payroll and stock rights follow a login to another company', F.cu, ".update({ payroll_details: false, stock_control: null })", ".update({ full_name: fullName || email })"],
  ['a manager can make an owner', F.cu, "role = (RANK[wanted] && RANK[wanted] <= callerRank) ? wanted : 'manager';", "role = wanted;"],
  ['the company comes from the request, not the venue', F.cu, "orgId = locRow.org_id;                                  // server truth, not the body", "// orgId left as sent"],
  ['a short password is accepted', F.portal, "if (password.length < 12) return json", "if (password.length < 1) return json"],
  ['anybody signed in can invite at any venue', F.portal, "  if (!ul?.length) return { ok: false };\n  // Inviting mints a credential", "  if (!ul?.length) return { ok: true, id: uid, name: 'x' };\n  // Inviting mints a credential"],
  ['the switch ignores its own rules', F.cu, "if (!plan.ok) return reply({ error: plan.error }, plan.status);", "if (!plan.ok) { /* ignored */ }"],
  ['a person can switch their own login', F.link, "if (callerId === targetId) return refuse(403, 'You cannot change your own Back Office access.');", ""],
  ['a login that holds something is rewritten by another venue', F.cu, "if (alreadyExisted && !isSuper && !emptyLogin) {", "if (false) {"],
  ['create-user skips the second step', F.cu, "const secondStepBlock = await secondStepRefusal(req); if (secondStepBlock) return secondStepBlock; // docs/SECOND_STEP.md", "// second step skipped"],
  ['a limited manager hands out everything', F.cu, "const plan = planLoginSections({ asked: askedSections, callerSections, role: loginRole });", "const plan = planLoginSections({ asked: askedSections, callerSections: null, role: loginRole });"],
  ['a used set up link stays alive', F.portal, ".update({ portal_user_id: userId, portal_invite_hash: null, portal_invite_expires: null })", ".update({ portal_user_id: userId })"],
  ['a venue manager may set an existing login\'s password', F.cu, "if (isSuper && password) {", "if (password) {"],
];

const run = () => {
  const r = spawnSync('node', ['--test', 'src/lib/access/accessMatrix.test.js'], { encoding: 'utf8' });
  const out = r.stdout + r.stderr;
  const failed = [...new Set([...out.matchAll(/^\s*✖ (.+?) \(\d/gm)].map((m) => m[1]).filter((n) => !/^ACCESS CHECK on/.test(n)))];
  return { ok: r.status === 0, failed, out };
};

const base = run();
console.log(`unbroken code: ${base.ok ? 'green' : 'RED (stop: the check must pass before it is tested)'}`);
if (!base.ok) { console.log(base.out.slice(-1500)); process.exit(2); }

let survived = 0;
for (const [name, file, find, put] of M) {
  const before = fs.readFileSync(file, 'utf8');
  const n = before.split(find).length - 1;
  if (n !== 1) { console.log(`SKIPPED  ${name}: the text was found ${n} times in ${file}`); survived++; continue; }
  fs.writeFileSync(file, before.replace(find, put));
  let res;
  try { res = run(); } finally { fs.writeFileSync(file, before); }
  const behaviour = res.failed.filter((t) => !/the doors this file asks|the stand in for the database/.test(t));
  if (res.ok || behaviour.length === 0) { survived++; console.log(`SURVIVED ${name}${res.ok ? '' : ' (only a text pin failed)'}`); }
  else console.log(`caught   ${name}\n           by: ${behaviour.slice(0, 2).map((t) => t.slice(0, 95)).join(' | ')}`);
}
const after = run();
console.log(`\nfiles restored, unbroken code again: ${after.ok ? 'green' : 'RED'}`);
console.log(`${M.length - survived} of ${M.length} faults caught, ${survived} survived`);
process.exit(survived || !after.ok ? 1 : 0);

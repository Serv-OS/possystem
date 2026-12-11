/**
 * accessMatrix.test.js (11 Dec 2026): THE ACCESS CHECK. EVERY KIND OF LOGIN, AT EVERY DOOR.
 *
 * Peter, 11 Dec 2026: "I built and tested all this stuff and it was definitely working ... when
 * did it get broken and why and how do we stop this moving forward" and "user privileges and only
 * being able to access certain things is very very important".
 *
 * WHAT WENT WRONG THAT DAY, and why no test saw it. A member of staff could not reset her
 * password, was shown the Back Office menus as an owner, and switching her off left her link to
 * the venue. Every piece had tests. None of them walked a PERSON through the doors: they read the
 * text of the functions, or ran one rule alone, and the staff app's guard was tested against a
 * database that did not behave like the real one (it assumed a staff app login has no profile
 * row; the database gives every login one).
 *
 * SO THIS FILE RUNS THE REAL THING. It bundles the two real edge functions that make logins and
 * give access (create-user and staff-portal, with the rolldown vite already brings), points their
 * supabase-js import at an in memory database that does what the real one does when a login is
 * made (accessMockDb.js), and walks people through:
 *   a member of staff sets up the staff app, forgets the password, is given Back Office access,
 *   is limited, is switched off, is switched back on, is given access by another company.
 * After each step it asks every door, with the app's own rules:
 *   Back Office screens      lib/boDoor.js backOfficeDoorOpen (what BackOfficeApp asks)
 *   the database             the same three lines as public.user_accessible_locations
 *   staff app password reset the real staff-portal accept_invite
 *   "opens everything"       _shared/boSectionRules.js allowedKeys
 *
 * Every flow runs twice, on both starting points a login can be born with (accessMockDb.js), so
 * it holds before 20270118a is run on the database, after it, and after a rollback.
 *
 * IT CAN NOT REACH A REAL HOST. fetch is replaced outright and refuses anything it does not
 * script. It is part of `npm test`, which is the gate every release must pass.
 *
 * WHAT IT DOES NOT COVER: the browser (a reset email landing on the right screen is pinned by
 * boPrincipal.test.js), and the database's own row rules beyond user_accessible_locations.
 */

import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Buffer } from 'node:buffer';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { db, authUsers, tokens, table, resetWorld, makeLogin } from './accessMockDb.js';
import { backOfficeDoorOpen } from '../boDoor.js';
import { isBackOfficeLogin } from '../../../supabase/functions/_shared/boPrincipal.js';
import { allowedKeys } from '../../../supabase/functions/_shared/boSectionRules.js';

// ── load the two real functions ──────────────────────────────────────────────

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MOCK_DB_URL = new URL('./accessMockDb.js', import.meta.url).href;
const SERVICE = 'access-check-service-role';
const OPS_URL = 'http://ops.mock.invalid';
const ENV = { SUPABASE_URL: OPS_URL, SUPABASE_SERVICE_ROLE_KEY: SERVICE, PUBLIC_APP_BASE: 'https://app.mock.invalid' };

let served = null;
globalThis.Deno = { env: { get: (k) => ENV[k] }, serve: (h) => { served = h; } };

// The only "network" there is. The second step switch is ON, as it is on the live database.
const mails = [];
globalThis.fetch = async (input, init = {}) => {
  const url = String(typeof input === 'string' ? input : input?.url);
  const answer = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (url.startsWith(`${OPS_URL}/rest/v1/second_step_settings`)) return answer([{ enforce: true }]);
  if (url.startsWith(`${OPS_URL}/rest/v1/rpc/second_step_demo_only`)) return answer(false);
  if (url.startsWith(`${OPS_URL}/auth/v1/admin/users`)) {
    const want = new URL(url).searchParams.get('filter') || '';
    return answer({ users: authUsers.filter((u) => String(u.email || '').toLowerCase().includes(want)).map((u) => ({ id: u.id, email: u.email })) });
  }
  if (url === `${OPS_URL}/functions/v1/send-receipt`) { mails.push(JSON.parse(init.body)); return answer({ ok: true }); }
  throw new Error(`the access check tried to reach ${url}: nothing here may leave this process`);
};

const require = createRequire(import.meta.url);
const { build } = await import(pathToFileURL(createRequire(require.resolve('vite/package.json')).resolve('rolldown')).href);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'servos-access-check-'));
after(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

async function loadFunction(name) {
  const file = path.join(tmp, `${name}.bundle.mjs`);
  await build({ cwd: ROOT, input: path.join(ROOT, 'supabase/functions', name, 'index.ts'), external: [/^https:\/\//], output: { file, format: 'esm' }, logLevel: 'warn' });
  const src = fs.readFileSync(file, 'utf8');
  const swapped = src.replace(/["']https:\/\/esm\.sh\/@supabase\/supabase-js@2["']/g, JSON.stringify(MOCK_DB_URL));
  assert.notEqual(swapped, src, `${name}: the supabase-js import was not found in the bundle`);
  assert.ok(!/from\s+["']https:\/\//.test(swapped), `${name}: a remote import is left in the bundle`);
  fs.writeFileSync(file, swapped);
  served = null;
  await import(pathToFileURL(file).href);
  assert.equal(typeof served, 'function', `${name}: the function did not call Deno.serve`);
  return served;
}

const realError = console.error;
console.error = () => {};            // the functions log their own refusals; the asserts say what matters
after(() => { console.error = realError; });
const createUser = await loadFunction('create-user');
const staffPortal = await loadFunction('staff-portal');

// ── the world ────────────────────────────────────────────────────────────────

const O1 = 'org-coffee-co', O2 = 'org-other-co';
const A = 'venue-leeds', B = 'venue-barnsley', C = 'venue-elsewhere';
const SAM = { id: 'staff-sam', email: 'sam@example.test' };
const TIA = { id: 'staff-tia', email: 'tia@example.test' };
const LEG = { id: 'staff-leg', email: 'leg@example.test' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims) => `${b64({ alg: 'none' })}.${b64({ role: 'authenticated', ...claims })}.sig`;
let W = {};

function seed(startingPoint) {
  resetWorld(startingPoint);
  mails.length = 0;
  table('organisations').push({ id: O1, name: 'Coffee Co' }, { id: O2, name: 'Other Co' });
  table('locations').push({ id: A, org_id: O1, name: 'Leeds' }, { id: B, org_id: O1, name: 'Barnsley' }, { id: C, org_id: O2, name: 'Elsewhere' });
  // Logins that exist already, in the shapes that were live on 11 Dec 2026. Signed in with their
  // second step done (aal2), as Back Office requires.
  const person = (email, profile, links) => {
    const u = makeLogin({ email, password: `pw-of-${email}` });
    Object.assign(table('user_profiles').find((p) => p.id === u.id), profile);
    for (const [location_id, role] of links) table('user_locations').push({ user_id: u.id, location_id, role });
    const token = jwt({ sub: u.id, aal: 'aal2' });
    tokens[token] = u.id;
    return { id: u.id, email, token };
  };
  W = {
    owner: person('olive@example.test', { role: 'owner', org_id: O1, location_id: A, bo_access: true }, [[A, 'owner']]),
    // a real owner whose links say "manager" (five of them on 11 Dec)
    ownerMgrLink: person('oscar@example.test', { role: 'owner', org_id: O1, location_id: B, bo_access: true }, [[B, 'manager']]),
    mgr: person('mo@example.test', { role: 'manager', org_id: O1, location_id: A, bo_access: true }, [[A, 'manager']]),
    limited: person('lee@example.test', { role: 'manager', org_id: O1, location_id: A, bo_access: true, bo_sections: ['menu', 'team'] }, [[A, 'manager']]),
    other: person('otto@example.test', { role: 'manager', org_id: O2, location_id: C, bo_access: true }, [[C, 'manager']]),
    servos: person('servos@example.test', { role: 'super_admin', bo_access: true }, []),
  };
  const device = makeLogin({ is_anonymous: true });
  const deviceToken = jwt({ sub: device.id, is_anonymous: true });
  tokens[deviceToken] = device.id;
  W.device = { id: device.id, token: deviceToken };
  for (const s of [SAM, TIA]) {
    table('wf_staff').push({ id: s.id, name: s === SAM ? 'Sam Staff' : 'Tia Team', email: s.email, org_id: O1, location_id: A, status: 'active', portal_user_id: null, portal_invite_hash: null, portal_invite_expires: null });
  }
  // A staff app login made BEFORE 11 Dec 2026: its profile is whatever the database gave it at
  // birth and nothing has ever written to it since. On the old starting point that is role owner
  // with Back Office on: the 17 logins that were live that day, one of them Hidaya's.
  const legacy = makeLogin({ email: LEG.email, password: 'legs-first-password', user_metadata: { staff_portal: true } });
  table('wf_staff').push({ id: LEG.id, name: 'Leg Acy', email: LEG.email, org_id: O1, location_id: A, status: 'active', portal_user_id: legacy.id, portal_invite_hash: null, portal_invite_expires: null });
  W.legacy = { id: legacy.id, email: LEG.email };
}

async function call(handler, token, body) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await handler(new Request(`${OPS_URL}/functions/v1/x`, { method: 'POST', headers, body: JSON.stringify(body) }));
  let json = null;
  try { json = await res.json(); } catch { json = null; }
  return { status: res.status, body: json };
}

const profileOf = (id) => table('user_profiles').find((p) => p.id === id) || null;
const linksOf = (id) => table('user_locations').filter((l) => l.user_id === id);
const loginOf = (email) => authUsers.find((u) => u.email === email) || null;
const snapshot = () => JSON.stringify({ db, users: authUsers });
const inviteToken = (email) => {
  const mail = [...mails].reverse().find((m) => m.to === email);
  assert.ok(mail, `an email was sent to ${email}`);
  const m = /[?&]invite=([0-9a-f]{64})/.exec(mail.text);
  assert.ok(m, 'the email carries a set up link');
  return m[1];
};
/** Sign in with an email and password: a staff app session is password only (aal1) by design. */
function signIn(email, password) {
  const u = loginOf(email);
  if (!u || u.password !== password) return null;
  const token = jwt({ sub: u.id, aal: 'aal1' });
  tokens[token] = u.id;
  return token;
}

// The flows, each through the real function.
async function setsUpStaffApp(staff, password) {
  const r = await call(staffPortal, W.mgr.token, { action: 'invite', staff_id: staff.id });
  assert.equal(r.status, 200, `the manager's invite is sent: ${JSON.stringify(r.body)}`);
  return call(staffPortal, null, { action: 'accept_invite', token: inviteToken(staff.email), password });
}
async function forgotPassword(staff, newPassword) {
  const sent = mails.length;
  const r = await call(staffPortal, null, { action: 'reset_start', email: staff.email });
  assert.equal(r.status, 200);
  assert.equal(mails.length, sent + 1, 'a fresh link is emailed');
  return call(staffPortal, null, { action: 'accept_invite', token: inviteToken(staff.email), password: newPassword });
}
const TYPED = 'typed-by-the-manager-1';
const givesAccess = (caller, staff, extra = {}) => call(createUser, caller.token, {
  email: staff.email, password: TYPED, fullName: 'From The Form', orgId: O1, locationId: A, role: 'manager', ...extra,
});
const siteLink = (caller, userId, on, locationId = A) => call(createUser, caller.token, { action: 'site_link', userId, locationId, on });
/** The switch on the staff screen (StaffManager toggleBOAccess): the same two steps, in its order. */
async function flipsSwitch(caller, userId, on) {
  if (on) {
    const r = await siteLink(caller, userId, true);
    if (r.status !== 200) return r;
    profileOf(userId).bo_access = true;
    return r;
  }
  profileOf(userId).bo_access = false;
  return siteLink(caller, userId, false);
}

/** Every door, for one login, as things stand now. */
function doors(id) {
  const p = profileOf(id);
  const links = linksOf(id);
  const device = authUsers.find((u) => u.id === id)?.is_anonymous === true;
  // public.user_accessible_locations, read from the live database on 11 Dec 2026: the links, every
  // venue for ServOS staff, and every venue of the company for its owner. A device gets none.
  const reads = new Set(device ? [] : links.map((l) => l.location_id));
  if (!device && p?.role === 'super_admin') for (const l of table('locations')) reads.add(l.id);
  if (!device && p?.role === 'owner' && p?.org_id) for (const l of table('locations')) if (l.org_id === p.org_id) reads.add(l.id);
  // lib/db.js fetchAccessibleLocations: what the app lists (the links, plus the profile's venue).
  const listed = new Set(links.map((l) => l.location_id));
  if (p?.location_id) listed.add(p.location_id);
  const sections = allowedKeys({ role: p?.role, sections: p?.bo_sections });
  return {
    backOffice: !device && backOfficeDoorOpen(p, listed.size),
    reads: [...reads].sort().join(',') || 'nothing',
    staffReset: !isBackOfficeLogin(p, links.length > 0),
    opens: sections === null ? 'everything' : sections.join(','),
  };
}
/** The two things that must never be true of anybody, whatever else happens. */
function neverBroken(where) {
  for (const p of table('user_profiles')) {
    const d = doors(p.id);
    assert.ok(!(d.backOffice && d.reads === 'nothing'), `${where}: ${p.email} is shown Back Office with nothing behind it`);
    const companyOwner = p.role === 'owner' && !!p.org_id;
    assert.ok(!(p.bo_access === false && d.reads !== 'nothing' && !companyOwner && p.role !== 'super_admin'),
      `${where}: ${p.email} is switched off but the database still gives them ${d.reads}`);
  }
}

const STARTS = [['old', 'the database as it was (a login is born "owner", Back Office on)'], ['new', 'the database after 20270118a (a login is born with nothing)']];

for (const [start, words] of STARTS) {
  describe(`ACCESS CHECK on ${words}`, () => {
    test('THE TABLE: every kind of login, at every door', async () => {
      seed(start);
      // staff app only
      assert.equal((await setsUpStaffApp(SAM, 'sams-first-password')).status, 200);
      const sam = loginOf(SAM.email).id;
      const staffOnly = doors(sam);
      // given Back Office access by a manager
      assert.equal((await givesAccess(W.mgr, SAM)).status, 200);
      const asManager = doors(sam);
      // switched off again
      assert.equal((await flipsSwitch(W.mgr, sam, false)).status, 200);
      const switchedOff = doors(sam);
      // a second member of staff, given access by a LIMITED manager
      assert.equal((await setsUpStaffApp(TIA, 'tias-first-password')).status, 200);
      assert.equal((await givesAccess(W.limited, TIA)).status, 200);
      const tia = loginOf(TIA.email).id;

      const table_ = {
        'a device (POS, kiosk, online)':        [doors(W.device.id),       { backOffice: false, reads: 'nothing', opens: null }],
        'staff app only':                       [staffOnly,                { backOffice: false, reads: 'nothing', staffReset: true }],
        'staff app only, made before 11 Dec':   [doors(W.legacy.id),       { backOffice: false, reads: 'nothing', staffReset: true }],
        'staff, given Back Office access':      [asManager,                { backOffice: true,  reads: A, staffReset: false, opens: 'everything' }],
        'staff, then switched off':             [switchedOff,              { backOffice: false, reads: 'nothing', staffReset: true }],
        'staff, given access by a limited manager': [doors(tia),           { backOffice: true,  reads: A, staffReset: false, opens: 'menu,team' }],
        'a manager':                            [doors(W.mgr.id),          { backOffice: true,  reads: A, staffReset: false, opens: 'everything' }],
        'a limited manager':                    [doors(W.limited.id),      { backOffice: true,  reads: A, staffReset: false, opens: 'menu,team' }],
        'an owner':                             [doors(W.owner.id),        { backOffice: true,  reads: `${B},${A}`, staffReset: false, opens: 'everything' }],
        'an owner whose link says manager':     [doors(W.ownerMgrLink.id), { backOffice: true,  reads: `${B},${A}`, staffReset: false, opens: 'everything' }],
        "another company's manager":            [doors(W.other.id),        { backOffice: true,  reads: C, staffReset: false }],
        'ServOS staff':                         [doors(W.servos.id),       { backOffice: true,  reads: `${B},${C},${A}`, staffReset: false, opens: 'everything' }],
      };
      for (const [who, [got, want]] of Object.entries(table_)) {
        for (const [door, value] of Object.entries(want)) {
          if (value === null) continue;
          assert.equal(got[door], value, `${who}: ${door}`);
        }
      }
      neverBroken('the table');
    });

    test('a member of staff who forgets their password can set a new one (refused from 6 Aug to 11 Dec 2026)', async () => {
      seed(start);
      assert.equal((await setsUpStaffApp(SAM, 'sams-first-password')).status, 200);
      const sam = loginOf(SAM.email);
      // what the database gave the new login, and what the function then said about it
      assert.deepEqual({ role: profileOf(sam.id).role, bo_access: profileOf(sam.id).bo_access }, { role: 'staff', bo_access: false }, 'a staff app login holds nothing, on either starting point');
      assert.equal(linksOf(sam.id).length, 0);
      assert.ok(signIn(SAM.email, 'sams-first-password'), 'they can sign in');

      const r = await forgotPassword(SAM, 'sams-second-password');
      assert.equal(r.status, 200, `the reset is accepted: ${JSON.stringify(r.body)}`);
      assert.equal(r.body.ok, true);
      assert.ok(signIn(SAM.email, 'sams-second-password'), 'the new password works');
      assert.equal(signIn(SAM.email, 'sams-first-password'), null, 'the old one does not');
      assert.equal(authUsers.filter((u) => u.email === SAM.email).length, 1, 'no second login was made');
      assert.equal(table('wf_staff').find((s) => s.id === SAM.id).portal_user_id, sam.id);
      neverBroken('after a reset');
    });

    test('a staff app login made before 11 Dec can reset its password too, and is never shown Back Office', async () => {
      seed(start);
      assert.equal(doors(W.legacy.id).backOffice, false, 'whatever the database wrote on it at birth');
      const r = await forgotPassword(LEG, 'legs-second-password');
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.ok(signIn(LEG.email, 'legs-second-password'));
      assert.equal(signIn(LEG.email, 'legs-first-password'), null);
      // and giving it access sets it up as a manager, not as the owner it was labelled
      assert.equal((await givesAccess(W.mgr, LEG)).status, 200);
      assert.equal(profileOf(W.legacy.id).role, 'manager');
      assert.equal(doors(W.legacy.id).reads, A);
      neverBroken('a login from before');
    });

    test('the set up link works once, needs a real password, and tells a stranger nothing', async () => {
      seed(start);
      await call(staffPortal, W.mgr.token, { action: 'invite', staff_id: SAM.id });
      const token = inviteToken(SAM.email);
      assert.equal((await call(staffPortal, null, { action: 'accept_invite', token, password: 'short' })).status, 400, 'under 12 characters is refused');
      assert.equal(loginOf(SAM.email), null, 'and no login was made');
      assert.equal((await call(staffPortal, null, { action: 'accept_invite', token, password: 'sams-first-password' })).status, 200);
      assert.equal((await call(staffPortal, null, { action: 'accept_invite', token, password: 'somebody-elses-try' })).status, 400, 'a used link is dead');
      assert.ok(signIn(SAM.email, 'sams-first-password'));
      assert.equal((await call(staffPortal, null, { action: 'accept_invite', token: 'f'.repeat(64), password: 'a-guessed-link-12' })).status, 400);
      const sent = mails.length;
      const r = await call(staffPortal, null, { action: 'reset_start', email: 'nobody@example.test' });
      assert.equal(r.status, 200, 'an unknown email gets the same answer');
      assert.equal(mails.length, sent, 'and no email');
    });

    test('only a manager of THAT venue can invite, and never a staff login or a device', async () => {
      seed(start);
      const before = snapshot();
      for (const [who, token] of [["another company's manager", W.other.token], ['a device', W.device.token], ['nobody', null]]) {
        const r = await call(staffPortal, token, { action: 'invite', staff_id: SAM.id });
        assert.equal(r.status, 403, `${who} is refused`);
      }
      assert.equal(snapshot(), before, 'nothing changed');
      assert.equal((await setsUpStaffApp(TIA, 'tias-first-password')).status, 200);
      const r = await call(staffPortal, signIn(TIA.email, 'tias-first-password'), { action: 'invite', staff_id: SAM.id });
      assert.equal(r.status, 403, 'a staff login cannot invite a colleague');
      assert.equal(table('wf_staff').find((s) => s.id === SAM.id).portal_invite_hash, null);
    });

    test('giving Back Office access to a staff app login sets it up properly (it used to stay labelled "owner")', async () => {
      seed(start);
      assert.equal((await setsUpStaffApp(SAM, 'sams-first-password')).status, 200);
      const sam = loginOf(SAM.email).id;
      const r = await givesAccess(W.mgr, SAM, { role: 'owner', orgId: O2 });   // asks for more than a manager may give
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.alreadyExisted, true);
      assert.equal(r.body.wasEmpty, true);
      const p = profileOf(sam);
      assert.equal(p.role, 'manager', 'a manager can only ever make a manager');
      assert.equal(p.org_id, O1, "the company is the venue's own, never the one in the request");
      assert.equal(p.location_id, A);
      assert.equal(p.bo_access, true, 'the switch is written on, not left to a default');
      assert.deepEqual(linksOf(sam).map((l) => `${l.location_id}:${l.role}`), [`${A}:manager`]);
      assert.ok(signIn(SAM.email, 'sams-first-password'), 'they keep their own password');
      assert.equal(signIn(SAM.email, TYPED), null, 'the password typed on the form is never set on an existing login');
      assert.notEqual(allowedKeys({ role: p.role, sections: ['menu'] }), null, 'so a limit can apply to them');
      neverBroken('after access is given');
    });

    test('a limited manager can never hand out more than they have', async () => {
      seed(start);
      assert.equal((await setsUpStaffApp(SAM, 'sams-first-password')).status, 200);
      const r = await givesAccess(W.limited, SAM, { sections: ['menu', 'team', 'reports', 'settings'] });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const p = profileOf(loginOf(SAM.email).id);
      assert.deepEqual(allowedKeys({ role: p.role, sections: p.bo_sections }), ['menu', 'team'], 'only the parts the giver has');
      // and a brand new email is held to the same rule
      const fresh = await call(createUser, W.limited.token, { email: 'new@example.test', password: 'a-long-password-1', fullName: 'New Person', orgId: O1, locationId: A, role: 'owner' });
      assert.equal(fresh.status, 200, JSON.stringify(fresh.body));
      const np = profileOf(loginOf('new@example.test').id);
      assert.equal(np.role, 'manager');
      assert.deepEqual(allowedKeys({ role: np.role, sections: np.bo_sections }), ['menu', 'team']);
    });

    test('a brand new Back Office login is switched on by whoever gives it, and can sign in', async () => {
      seed(start);
      const r = await call(createUser, W.owner.token, { email: 'nina@example.test', password: 'ninas-long-password', fullName: 'Nina New', orgId: O1, locationId: A, role: 'manager' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.alreadyExisted, false);
      const nina = loginOf('nina@example.test');
      const p = profileOf(nina.id);
      assert.deepEqual({ role: p.role, org_id: p.org_id, location_id: p.location_id, bo_access: p.bo_access }, { role: 'manager', org_id: O1, location_id: A, bo_access: true });
      assert.ok(signIn('nina@example.test', 'ninas-long-password'));
      assert.deepEqual(doors(nina.id), { backOffice: true, reads: A, staffReset: false, opens: 'everything' });
      // an owner may make an owner
      const o = await call(createUser, W.owner.token, { email: 'omar@example.test', password: 'omars-long-password', fullName: 'Omar', orgId: O1, locationId: A, role: 'owner' });
      assert.equal(o.status, 200);
      assert.equal(profileOf(loginOf('omar@example.test').id).role, 'owner');
      neverBroken('after new logins');
    });

    test('nobody without the right to can give access: other companies, staff, devices, a password only sign in', async () => {
      seed(start);
      assert.equal((await setsUpStaffApp(SAM, 'sams-first-password')).status, 200);
      assert.equal((await setsUpStaffApp(TIA, 'tias-first-password')).status, 200);
      const sam = loginOf(SAM.email).id;
      const before = snapshot();
      const tiaPasswordOnly = signIn(TIA.email, 'tias-first-password');
      const tiaWithPasskey = jwt({ sub: loginOf(TIA.email).id, aal: 'aal1', amr: [{ method: 'webauthn' }] });
      tokens[tiaWithPasskey] = loginOf(TIA.email).id;
      const moPasswordOnly = jwt({ sub: W.mgr.id, aal: 'aal1' });
      tokens[moPasswordOnly] = W.mgr.id;
      const tries = [
        ["another company's manager", W.other.token],
        ['a staff login (password only)', tiaPasswordOnly],
        ['a staff login that set up Face ID, as happened on 11 Dec', tiaWithPasskey],
        ['a device', W.device.token],
        ['a real manager who has not done their second step', moPasswordOnly],
        ['nobody', null],
      ];
      for (const [who, token] of tries) {
        for (const body of [
          { email: SAM.email, password: TYPED, orgId: O1, locationId: A, role: 'owner' },
          { email: 'made-up@example.test', password: TYPED, orgId: O1, locationId: A, role: 'owner' },
          { action: 'site_link', userId: sam, locationId: A, on: true },
          { action: 'site_link', userId: W.mgr.id, locationId: A, on: false },
        ]) {
          const r = await call(createUser, token, body);
          assert.ok(r.status === 401 || r.status === 403, `${who} is refused (${r.status}) for ${body.action || body.email}`);
        }
      }
      assert.equal(snapshot(), before, 'and not one row changed');
    });

    test('a login that already holds something is never rewritten by another venue', async () => {
      seed(start);
      const ownerBefore = JSON.stringify(profileOf(W.owner.id));
      const r = await call(createUser, W.other.token, { email: W.owner.email, password: TYPED, fullName: 'Hijack', orgId: O2, locationId: C, role: 'manager' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.wasEmpty, undefined, 'it took the careful path');
      assert.equal(JSON.stringify(profileOf(W.owner.id)), ownerBefore, "the owner's profile is untouched");
      assert.ok(signIn(W.owner.email, `pw-of-${W.owner.email}`), 'and so is their password');
      assert.ok(linksOf(W.owner.id).some((l) => l.location_id === C && l.role === 'manager'), 'they only gained a manager link to that one venue');
      const s = await call(createUser, W.other.token, { email: W.servos.email, password: TYPED, orgId: O2, locationId: C, role: 'manager' });
      assert.equal(s.status, 403, 'a ServOS login is never touched');
      assert.equal(linksOf(W.servos.id).length, 0);
    });

    test('switching off removes the link, switching on puts it back, and the staff app reset follows', async () => {
      seed(start);
      assert.equal((await setsUpStaffApp(SAM, 'sams-first-password')).status, 200);
      const sam = loginOf(SAM.email).id;
      assert.equal((await givesAccess(W.mgr, SAM)).status, 200);
      // While they are a Back Office login, a staff app link must NOT reset that password.
      let r = await forgotPassword(SAM, 'tried-while-a-manager');
      assert.equal(r.status, 403, 'refused: this is a Back Office login now');
      assert.ok(signIn(SAM.email, 'sams-first-password'), 'the password did not change');

      r = await flipsSwitch(W.mgr, sam, false);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.change, 'remove');
      assert.equal(linksOf(sam).length, 0, 'the link is gone, not only the screens');
      assert.deepEqual(doors(sam), { backOffice: false, reads: 'nothing', staffReset: true, opens: 'everything' });
      neverBroken('after switching off');
      r = await forgotPassword(SAM, 'sams-third-password');
      assert.equal(r.status, 200, `switched off, they are staff again and can reset: ${JSON.stringify(r.body)}`);
      assert.ok(signIn(SAM.email, 'sams-third-password'));

      r = await flipsSwitch(W.mgr, sam, true);
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(linksOf(sam).map((l) => `${l.location_id}:${l.role}`), [`${A}:manager`], 'back as a manager');
      assert.equal(doors(sam).backOffice, true);
      assert.equal(doors(sam).reads, A);
      neverBroken('after switching back on');
    });

    test('who may use the switch: never on an owner, on yourself, on ServOS, or beyond your own limit', async () => {
      seed(start);
      const before = snapshot();
      let r = await siteLink(W.mgr, W.owner.id, false);
      assert.equal(r.status, 403, 'a manager cannot switch off an owner');
      r = await siteLink(W.mgr, W.ownerMgrLink.id, false, B);
      assert.equal(r.status, 403, 'a manager with no link to that venue is refused');
      r = await siteLink(W.mgr, W.mgr.id, false);
      assert.equal(r.status, 403, 'nobody switches themselves');
      r = await siteLink(W.owner, W.servos.id, false);
      assert.equal(r.status, 403, 'an owner cannot touch a ServOS login');
      r = await siteLink(W.other, W.mgr.id, false);
      assert.equal(r.status, 403, 'another company cannot touch this venue');
      assert.equal(snapshot(), before, 'nothing changed');

      // An owner of the company ranks as an owner even where their link says "manager".
      table('user_locations').push({ user_id: W.ownerMgrLink.id, location_id: A, role: 'manager' });
      r = await siteLink(W.mgr, W.ownerMgrLink.id, false);
      assert.equal(r.status, 403, 'a manager cannot switch off a real owner whose link says manager');
      assert.ok(linksOf(W.ownerMgrLink.id).some((l) => l.location_id === A));

      // A limited manager may switch OFF, but may only switch ON a login that opens no more than they do.
      r = await siteLink(W.limited, W.mgr.id, false);
      assert.equal(r.status, 200);
      r = await siteLink(W.limited, W.mgr.id, true);
      assert.equal(r.status, 403, 'a limited manager cannot switch an unlimited login back on');
      assert.equal(linksOf(W.mgr.id).length, 0);
      r = await siteLink(W.owner, W.mgr.id, true);
      assert.equal(r.status, 200, 'the owner can');
      // ServOS can act at a venue it holds no link at.
      r = await siteLink(W.servos, W.mgr.id, false);
      assert.equal(r.status, 200);
    });

    test('a manager switched off in one company starts clean when another company gives them access', async () => {
      seed(start);
      assert.equal((await setsUpStaffApp(SAM, 'sams-first-password')).status, 200);
      const sam = loginOf(SAM.email).id;
      assert.equal((await givesAccess(W.mgr, SAM)).status, 200);
      // the first company's owner gave them a limit and two extra rights
      Object.assign(profileOf(sam), { bo_sections: ['menu'], payroll_details: true, stock_control: 'all' });
      assert.equal((await flipsSwitch(W.mgr, sam, false)).status, 200);

      const r = await call(createUser, W.other.token, { email: SAM.email, password: TYPED, fullName: 'Sam Staff', orgId: O2, locationId: C, role: 'manager' });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.body.wasEmpty, true, 'the database gave them nothing, so they are set up like a new login');
      const p = profileOf(sam);
      assert.deepEqual({ role: p.role, org_id: p.org_id, location_id: p.location_id, bo_access: p.bo_access }, { role: 'manager', org_id: O2, location_id: C, bo_access: true });
      assert.equal(p.payroll_details, false, '"can see payroll details" does not follow them to another company');
      assert.equal(p.stock_control, null, 'nor does their stock control level');
      assert.equal(p.bo_sections, null, 'nor an old limit: the new company decides');
      assert.deepEqual(doors(sam), { backOffice: true, reads: C, staffReset: false, opens: 'everything' });
      assert.ok(signIn(SAM.email, 'sams-first-password'), 'their password is their own throughout');
      neverBroken('after a move between companies');
    });
  });
}

// ── the check checks itself ───────────────────────────────────────────────────
// A stand in that drifts from the real thing is how the staff app reset stayed broken for four
// months. These pin the stand ins to the real files, so if one changes this file must be looked at.

const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

test('the stand in for the database gives a new login what 20270118a gives it', () => {
  const mig = read('supabase/migrations/20270118a_OPS_new_login_no_access.sql');
  assert.ok(mig.includes("case when new.is_anonymous then 'owner' else 'staff' end,"));
  assert.match(mig, /else 'staff' end,\s+false\)/);
  const rollback = read('supabase/migrations/20270118a_OPS_new_login_no_access_ROLLBACK.sql');
  assert.ok(rollback.includes("'owner',  -- SERVER-SIDE LITERAL.") && rollback.includes('case when new.is_anonymous then false else true end)'));
  const mock = read('src/lib/access/accessMockDb.js');
  assert.ok(mock.includes("? { role: 'owner', bo_access: !device }"), "the 'old' starting point is the rollback's");
  assert.ok(mock.includes(": { role: device ? 'owner' : 'staff', bo_access: false };"), "the 'new' starting point is the migration's");
  for (const start of ['old', 'new']) {
    resetWorld(start);
    const person = makeLogin({ email: 'p@example.test', user_metadata: { role: 'super_admin' } });
    const device = makeLogin({ is_anonymous: true });
    const pp = table('user_profiles').find((p) => p.id === person.id);
    const dp = table('user_profiles').find((p) => p.id === device.id);
    assert.notEqual(pp.role, 'super_admin', 'a role sent by the client is never used');
    assert.deepEqual({ role: dp.role, bo_access: dp.bo_access }, { role: 'owner', bo_access: false }, 'a device is born the same on both');
    assert.deepEqual({ role: pp.role, bo_access: pp.bo_access }, start === 'old' ? { role: 'owner', bo_access: true } : { role: 'staff', bo_access: false });
  }
});

test('the doors this file asks are the doors the app uses', () => {
  const bo = read('src/backoffice/BackOfficeApp.jsx');
  assert.ok(bo.includes("import { backOfficeDoorOpen } from '../lib/boDoor';"));
  assert.ok(bo.includes('boAccess: backOfficeDoorOpen(profile, accessibleIds ? accessibleIds.size : 0),'));
  const portal = read('supabase/functions/staff-portal/index.ts');
  assert.ok(portal.includes('if (isBackOfficeLogin(prof, !!locs?.length)) {'), 'the staff app reset asks the same rule');
  const screen = read('src/backoffice/sections/StaffManager.jsx');
  const fn = screen.slice(screen.indexOf('const toggleBOAccess = async'), screen.indexOf('// saveSections (8 Oct 2026)'));
  assert.ok(fn.indexOf('siteLink(link.authUserId, true') < fn.indexOf('.update({ bo_access: next })'), 'on: the link, then the flag (flipsSwitch above does the same)');
  assert.ok(fn.indexOf('.update({ bo_access: next })') < fn.indexOf('siteLink(link.authUserId, false'), 'off: the flag, then the link');
  const lister = read('src/lib/db.js');
  const list = lister.slice(lister.indexOf('export const fetchAccessibleLocations'), lister.indexOf('export const fetchAccessibleLocations') + 2600);
  assert.ok(list.includes(".from('user_locations')") && list.includes('location_id'), 'the app lists the links and the profile venue, as doors() does');
});

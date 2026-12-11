// src/lib/siteLinkRules.test.js
//
// 11 Dec 2026: Peter switched a member of staff's Back Office access off at Next Flavour Kitchens
// H Mall and still had to remove her link to the venue by hand, in SQL. The switch flipped
// user_profiles.bo_access only; the database reads user_locations. This pins who may remove and
// restore that link (supabase/functions/_shared/siteLinkRules.js) and that the switch calls it.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { planSiteLink } from '../../supabase/functions/_shared/siteLinkRules.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const staffLogin = { role: 'owner', org_id: null, sections: null };       // the empty profile every login is given
const base = { callerId: 'me', targetId: 'them', venueOrgId: 'org1', callerSections: null, target: staffLogin };

describe('switching off', () => {
  it('a manager of the venue removes a manager link', () => {
    assert.deepEqual(planSiteLink({ ...base, on: false, callerSiteRole: 'manager', targetSiteRole: 'manager' }), { ok: true, change: 'remove' });
  });
  it('ServOS staff remove it at a venue they hold no link at (the 11 Dec case)', () => {
    assert.deepEqual(planSiteLink({ ...base, on: false, isSuper: true, callerSiteRole: null, targetSiteRole: 'manager' }), { ok: true, change: 'remove' });
  });
  it('nothing to remove is not an error', () => {
    assert.deepEqual(planSiteLink({ ...base, on: false, callerSiteRole: 'owner', targetSiteRole: null }), { ok: true, change: 'none' });
  });
  it('a manager cannot remove an owner', () => {
    const r = planSiteLink({ ...base, on: false, callerSiteRole: 'manager', targetSiteRole: 'owner' });
    assert.equal(r.ok, false); assert.equal(r.status, 403);
  });
  it('5.12.287: an owner of THIS company ranks as an owner even where their link says manager', () => {
    // five real owners held only manager links on 11 Dec 2026, and the database gives an owner
    // every venue of the company with no link at all
    const companyOwner = { role: 'owner', org_id: 'org1', sections: null };
    const r = planSiteLink({ ...base, on: false, callerSiteRole: 'manager', target: companyOwner, targetSiteRole: 'manager' });
    assert.equal(r.ok, false); assert.equal(r.status, 403);
    assert.equal(planSiteLink({ ...base, on: false, callerSiteRole: 'manager', target: companyOwner, targetSiteRole: null }).ok, false, 'nor with no link');
    assert.equal(planSiteLink({ ...base, on: false, callerSiteRole: 'owner', target: companyOwner, targetSiteRole: 'manager' }).change, 'remove', 'an owner may');
    // an "owner" label from ANOTHER company, or with no company, is just a manager here
    assert.equal(planSiteLink({ ...base, on: false, callerSiteRole: 'manager', target: { role: 'owner', org_id: 'other', sections: null }, targetSiteRole: 'manager' }).change, 'remove');
    assert.equal(planSiteLink({ ...base, on: false, callerSiteRole: 'manager', target: staffLogin, targetSiteRole: 'manager' }).change, 'remove');
  });
  it('an owner removes an owner', () => {
    assert.equal(planSiteLink({ ...base, on: false, callerSiteRole: 'owner', targetSiteRole: 'owner' }).change, 'remove');
  });
  it('a limited login may still switch OFF', () => {
    assert.equal(planSiteLink({ ...base, on: false, callerSiteRole: 'manager', callerSections: ['menu'], targetSiteRole: 'manager' }).change, 'remove');
  });
});

describe('who may not', () => {
  it('somebody with no link to the venue', () => {
    for (const on of [true, false]) {
      const r = planSiteLink({ ...base, on, callerSiteRole: null, targetSiteRole: 'manager' });
      assert.equal(r.ok, false); assert.equal(r.status, 403);
    }
  });
  it('a role that is neither owner nor manager', () => {
    assert.equal(planSiteLink({ ...base, on: false, callerSiteRole: 'staff', targetSiteRole: 'manager' }).ok, false);
  });
  it('never your own login', () => {
    for (const on of [true, false]) {
      assert.equal(planSiteLink({ ...base, on, targetId: 'me', callerSiteRole: 'owner', targetSiteRole: 'manager' }).ok, false);
      assert.equal(planSiteLink({ ...base, on, targetId: 'me', isSuper: true, targetSiteRole: 'manager' }).ok, false);
    }
  });
  it('a venue owner never touches a ServOS login; ServOS staff may', () => {
    const servos = { role: 'super_admin', org_id: 'x', sections: null };
    assert.equal(planSiteLink({ ...base, on: false, callerSiteRole: 'owner', target: servos, targetSiteRole: 'owner' }).ok, false);
    assert.equal(planSiteLink({ ...base, on: false, isSuper: true, target: servos, targetSiteRole: 'owner' }).change, 'remove');
  });
  it('a login with no profile, or no target at all', () => {
    assert.equal(planSiteLink({ ...base, on: false, callerSiteRole: 'owner', target: null }).status, 404);
    assert.equal(planSiteLink({ ...base, on: false, callerSiteRole: 'owner', targetId: '' }).status, 400);
    assert.equal(planSiteLink({ ...base, on: false, callerId: '', callerSiteRole: 'owner' }).status, 401);
  });
});

describe('switching on', () => {
  it('puts the link back as a manager', () => {
    assert.deepEqual(planSiteLink({ ...base, on: true, callerSiteRole: 'manager', targetSiteRole: null }), { ok: true, change: 'add', role: 'manager' });
  });
  it('the word "owner" on an empty profile is NOT enough to come back as an owner', () => {
    // the database writes role owner on every new login; only an owner OF THIS COMPANY is one
    assert.equal(planSiteLink({ ...base, on: true, callerSiteRole: 'owner', targetSiteRole: null }).role, 'manager');
    assert.equal(planSiteLink({ ...base, on: true, isSuper: true, target: { role: 'owner', org_id: 'other', sections: null } }).role, 'manager');
  });
  it('an owner of this company comes back as an owner, when an owner or ServOS does it', () => {
    const owner = { role: 'owner', org_id: 'org1', sections: null };
    assert.equal(planSiteLink({ ...base, on: true, callerSiteRole: 'owner', target: owner }).role, 'owner');
    assert.equal(planSiteLink({ ...base, on: true, isSuper: true, target: owner }).role, 'owner');
    assert.equal(planSiteLink({ ...base, on: true, callerSiteRole: 'manager', target: owner }).role, 'manager');
  });
  it('a link that is already there is left alone', () => {
    assert.deepEqual(planSiteLink({ ...base, on: true, callerSiteRole: 'owner', targetSiteRole: 'owner' }), { ok: true, change: 'none' });
  });
  it('a limited login switches on only a login that opens no more than it does', () => {
    const limited = { role: 'manager', org_id: 'org1', sections: ['menu'] };
    assert.equal(planSiteLink({ ...base, on: true, callerSiteRole: 'manager', callerSections: ['menu', 'reports'], target: limited }).change, 'add');
    const wider = { role: 'manager', org_id: 'org1', sections: ['menu', 'inventory'] };
    assert.equal(planSiteLink({ ...base, on: true, callerSiteRole: 'manager', callerSections: ['menu', 'reports'], target: wider }).ok, false);
    // a login that opens everything (null) is never within a limit
    assert.equal(planSiteLink({ ...base, on: true, callerSiteRole: 'manager', callerSections: ['menu'], target: staffLogin }).ok, false);
  });
});

describe('wiring', () => {
  it('create-user answers site_link before it reads anything about a new login', () => {
    const src = read('../../supabase/functions/create-user/index.ts');
    const at = src.indexOf("if (body?.action === 'site_link')");
    assert.ok(at > -1);
    assert.ok(at < src.indexOf('auth.admin.createUser('));
    assert.ok(src.includes('planSiteLink({'));
    const block = src.slice(at, src.indexOf('// v5.6.7', at));
    assert.ok(!block.includes('updateUserById'), 'site_link never sets a password');
    assert.ok(!block.includes("from('user_profiles').update"), 'site_link never rewrites a profile');
  });
  it('the switch removes the link when off and restores it before switching on', () => {
    const src = read('../backoffice/sections/StaffManager.jsx');
    assert.ok(src.includes("action: 'site_link'"));
    const fn = src.slice(src.indexOf('const toggleBOAccess = async'), src.indexOf('// saveSections (8 Oct 2026)'));
    const onAt = fn.indexOf('siteLink(link.authUserId, true');
    const flagAt = fn.indexOf(".update({ bo_access: next })");
    const offAt = fn.indexOf('siteLink(link.authUserId, false');
    assert.ok(onAt > -1 && flagAt > onAt, 'on: the link goes back before the flag');
    assert.ok(offAt > flagAt, 'off: the flag first, then the link');
  });
});

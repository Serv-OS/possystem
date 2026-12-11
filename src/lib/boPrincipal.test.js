// src/lib/boPrincipal.test.js
//
// 11 Dec 2026: a member of staff at Next Flavour Kitchens H Mall could not reset her password.
// The staff app link was refused 19 times ("That email is a Back Office login") because the check
// was "a user_profiles row exists", and the database makes that row for every login. The Back
// Office link signed her in and never showed the new password form, because the form waited for
// an event that had already fired. This pins both rules and the wiring.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isBackOfficeLogin } from '../../supabase/functions/_shared/boPrincipal.js';
import { isRecoveryLink } from './recoveryLanding.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('isBackOfficeLogin', () => {
  it('the empty profile the database makes for a staff app login is NOT a Back Office login', () => {
    // exactly the row 13 of the 17 staff app logins had on 11 Dec
    assert.equal(isBackOfficeLogin({ id: 'u1', role: 'owner', org_id: null, location_id: null }, false), false);
  });
  it('no profile at all is not a Back Office login', () => {
    assert.equal(isBackOfficeLogin(null, false), false);
    assert.equal(isBackOfficeLogin(undefined, false), false);
  });
  it('a site row makes it a Back Office login, whatever the profile says', () => {
    assert.equal(isBackOfficeLogin({ role: 'owner', org_id: null, location_id: null }, true), true);
    assert.equal(isBackOfficeLogin(null, true), true);
  });
  it('a profile tied to a company or a site is a Back Office login', () => {
    assert.equal(isBackOfficeLogin({ role: 'manager', org_id: 'o1', location_id: null }, false), true);
    assert.equal(isBackOfficeLogin({ role: 'manager', org_id: null, location_id: 'l1' }, false), true);
  });
  it('the super admin is always a Back Office login', () => {
    assert.equal(isBackOfficeLogin({ role: 'super_admin', org_id: null, location_id: null }, false), true);
    assert.equal(isBackOfficeLogin({ role: 'SUPER_ADMIN' }, false), true);
  });
});

describe('isRecoveryLink', () => {
  it('knows a reset link by the address it lands with', () => {
    assert.equal(isRecoveryLink('#access_token=abc&expires_in=3600&refresh_token=r&token_type=bearer&type=recovery'), true);
  });
  it('an ordinary sign in link, an invite or no hash is not a reset', () => {
    assert.equal(isRecoveryLink('#access_token=abc&type=magiclink'), false);
    assert.equal(isRecoveryLink('#access_token=abc&type=invite'), false);
    assert.equal(isRecoveryLink(''), false);
    assert.equal(isRecoveryLink(null), false);
    assert.equal(isRecoveryLink('#section'), false);
  });
  it('a link that failed (expired or used) is not a reset in progress', () => {
    assert.equal(isRecoveryLink('#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid&type=recovery'), false);
    assert.equal(isRecoveryLink('#type=recovery'), false);
  });
});

describe('wiring', () => {
  it('staff-portal decides with the rule, not with "a profile row exists"', () => {
    const src = read('../../supabase/functions/staff-portal/index.ts');
    assert.ok(src.includes("import { isBackOfficeLogin } from '../_shared/boPrincipal.js'"));
    assert.ok(src.includes('if (isBackOfficeLogin(prof, !!locs?.length))'));
    assert.ok(!src.includes('if (prof || locs?.length)'));
  });
  it('the reset marker is read in the first bundle, before any client is built', () => {
    const src = read('./supabase.js');
    const at = src.indexOf("export { RECOVERY_LANDING } from './recoveryLanding'");
    assert.ok(at > -1);
    assert.ok(at < src.indexOf('createClient('));
  });
  it('Back Office refuses a login that can open nothing there', () => {
    const src = read('../backoffice/BackOfficeApp.jsx');
    assert.ok(src.includes("(profile.bo_access !== false && isBackOfficeLogin(profile, !!(accessibleIds && accessibleIds.size)))"));
  });
  it('Back Office and Company Admin start on the new password form from that marker', () => {
    assert.ok(read('../backoffice/BackOfficeApp.jsx').includes('useState(() => !isMock && RECOVERY_LANDING)'));
    assert.ok(read('../admin/CompanyAdminApp.jsx').includes('useState(() => !!supabase && RECOVERY_LANDING)'));
  });
});

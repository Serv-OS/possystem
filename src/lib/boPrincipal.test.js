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
  it('an OWNER of a company is a Back Office login with no link at all (the database gives them every venue)', () => {
    assert.equal(isBackOfficeLogin({ role: 'owner', org_id: 'o1', location_id: null }, false), true);
    assert.equal(isBackOfficeLogin({ role: 'Owner', org_id: 'o1', location_id: 'l1' }, false), true);
  });
  it('5.12.287: a company or a site on the profile is NOT enough: the database gives a manager with no link nothing', () => {
    // a manager whose access was switched off keeps both on their profile; the staff app refused
    // their password reset as "a Back Office login" until the access check found it
    assert.equal(isBackOfficeLogin({ role: 'manager', org_id: 'o1', location_id: 'l1' }, false), false);
    assert.equal(isBackOfficeLogin({ role: 'manager', org_id: 'o1', location_id: null }, false), false);
    assert.equal(isBackOfficeLogin({ role: 'staff', org_id: null, location_id: 'l1' }, false), false);
    assert.equal(isBackOfficeLogin({ role: 'owner', org_id: null, location_id: 'l1' }, false), false, 'an owner label with no company owns nothing');
    // with a link they are one again
    assert.equal(isBackOfficeLogin({ role: 'manager', org_id: 'o1', location_id: 'l1' }, true), true);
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
    assert.ok(src.includes("import { isBackOfficeLogin, NO_ACCESS_PROFILE } from '../_shared/boPrincipal.js'"));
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
    // 5.12.287: the rule is lib/boDoor.js, so the access check (access/accessMatrix.test.js) runs it.
    const src = read('../backoffice/BackOfficeApp.jsx');
    assert.ok(src.includes('boAccess: backOfficeDoorOpen(profile, accessibleIds ? accessibleIds.size : 0),'));
    const door = read('./boDoor.js');
    assert.ok(door.includes("if (profile.role === 'super_admin') return true;"));
    assert.ok(door.includes('return profile.bo_access !== false && isBackOfficeLogin(profile, Number(accessibleCount) > 0);'));
  });
  it('Back Office and Company Admin start on the new password form from that marker', () => {
    assert.ok(read('../backoffice/BackOfficeApp.jsx').includes('useState(() => !isMock && RECOVERY_LANDING)'));
    assert.ok(read('../admin/CompanyAdminApp.jsx').includes('useState(() => !!supabase && RECOVERY_LANDING)'));
  });
});

// ── 5.12.286: A NEW LOGIN STARTS WITH NO ACCESS ──────────────────────────────────────────────────
// The database labelled every new login "owner" with Back Office on. Peter, 11 Dec 2026: "user
// privileges and only being able to access certain things is very very important". These pin the
// new starting point in all four places a login is made or given access, and the database file.
import { NO_ACCESS_ROLE, NO_ACCESS_PROFILE } from '../../supabase/functions/_shared/boPrincipal.js';
import { isEverythingRole, allowedKeys } from '../../supabase/functions/_shared/boSectionRules.js';

describe('a login that has been given nothing', () => {
  it('carries a label that is not a rank, with Back Office off', () => {
    assert.equal(NO_ACCESS_ROLE, 'staff');
    assert.deepEqual({ ...NO_ACCESS_PROFILE }, { role: 'staff', bo_access: false });
    assert.equal(isEverythingRole(NO_ACCESS_ROLE), false, 'never "opens everything"');
    assert.ok(Object.isFrozen(NO_ACCESS_PROFILE));
  });
  it('is not a Back Office login, so Back Office refuses it and the staff app may reset it', () => {
    assert.equal(isBackOfficeLogin({ role: 'staff', org_id: null, location_id: null }, false), false);
  });
  it('a limit applies to it the day it is given access (it is not an "everything" role)', () => {
    assert.deepEqual(allowedKeys({ role: 'manager', sections: ['menu'] }), ['menu']);
    assert.equal(allowedKeys({ role: 'owner', sections: ['menu'] }), null, 'the old label ignored the limit: the fault');
  });
});

describe('5.12.286 wiring: the three makers of logins write what they give', () => {
  const createUser = read('../../supabase/functions/create-user/index.ts');
  it('create-user switches Back Office ON itself when it gives access', () => {
    const upsert = createUser.slice(createUser.indexOf("from('user_profiles').upsert({"), createUser.indexOf("}, { onConflict: 'id' }).select('id, role')"));
    assert.ok(upsert.includes('bo_access: true'));
    assert.ok(upsert.includes("role: role || 'owner'"));
  });
  it('create-user sets an EMPTY existing login up like a new one, and only when it is sure', () => {
    assert.ok(createUser.includes('emptyLogin = !held.error && !links.error && !isBackOfficeLogin(held.data, !!links.data?.length);'));
    assert.ok(createUser.includes('if (alreadyExisted && !isSuper && !emptyLogin) {'));
    assert.ok(!createUser.includes('if (alreadyExisted && !isSuper) {\n      // The email already has an account.'));
    // it starts false: a failed read can never make a real login look empty
    assert.ok(createUser.includes('let emptyLogin = false;'));
    assert.ok(createUser.includes('wasEmpty: emptyLogin'));
    // an empty login's password is never set by a venue caller
    const emptyBlock = createUser.slice(createUser.indexOf('let emptyLogin = false;'), createUser.indexOf('if (alreadyExisted && !isSuper && !emptyLogin) {'));
    assert.ok(!emptyBlock.includes('updateUserById'));
  });
  it('staff-portal labels a brand new staff app login as holding nothing', () => {
    const src = read('../../supabase/functions/staff-portal/index.ts');
    const at = src.indexOf('userId = created.user.id;');
    assert.ok(at > -1);
    assert.ok(src.slice(at, at + 700).includes(".update({ ...NO_ACCESS_PROFILE }).eq('id', userId)"));
  });
  it('signup-provision switches the new owner on itself', () => {
    const src = read('../../supabase/functions/signup-provision/index.ts');
    const upsert = src.slice(src.indexOf("from('user_profiles').upsert({"), src.indexOf("}, { onConflict: 'id' }).select('id, role, org_id')"));
    assert.ok(upsert.includes("role: 'owner'") && upsert.includes('bo_access: true'));
  });
  it('the screen fails closed for an empty login too, and says whose password it is', () => {
    const src = read('../backoffice/sections/StaffManager.jsx');
    assert.ok(src.includes('if (!limitSaved && (!result.alreadyExisted || result.wasEmpty === true)) {'));
    assert.ok(src.includes('already had a ServOS login, so they sign in with their own password. The one typed here was not used.'));
  });
});

describe('20270118a: the database starting point', () => {
  const MIG = read('../../supabase/migrations/20270118a_OPS_new_login_no_access.sql');
  const RB = read('../../supabase/migrations/20270118a_OPS_new_login_no_access_ROLLBACK.sql');
  const body = (s) => s.slice(s.indexOf('as $function$'), s.indexOf('$function$;'));
  it('both files: ASCII only, no exclamation mark, OPS only, one transaction, 3 s lock wait, a visible check', () => {
    for (const [name, s] of [['migration', MIG], ['rollback', RB]]) {
      assert.ok([...s].every((c) => c.charCodeAt(0) < 128), `${name} is ASCII`);
      assert.ok(!s.includes('!'), `${name} has no exclamation mark (zsh pastes)`);
      assert.match(s, /to_regclass\('public\.billing_state'\) is not null/, `${name} refuses the Platform database`);
      assert.match(s, /set local lock_timeout = '3s';/);
      assert.ok(s.indexOf('begin;') < s.indexOf('do $guard$') && s.indexOf('do $guard$') < s.indexOf('create or replace function'), `${name}: the guard runs before any change`);
      assert.ok(s.indexOf('commit;') < s.indexOf('-- VISIBLE CHECK'), `${name}: the check is after the commit`);
      assert.match(s, /security definer\s+set search_path = public, pg_temp/);
    }
  });
  it('a device login is written exactly as before; any other new login starts with nothing', () => {
    const b = body(MIG);
    assert.ok(b.includes("case when new.is_anonymous then 'owner' else 'staff' end,"));
    assert.match(b, /else 'staff' end,\s+false\)/);
    assert.ok(b.includes('on conflict (id) do update set email = coalesce(public.user_profiles.email, excluded.email);'));
    assert.ok(!/raw_user_meta_data->>'role'/.test(b), 'the role never comes from the client');
  });
  it('the column defaults say the same', () => {
    assert.ok(MIG.includes("alter column role set default 'staff';"));
    assert.ok(MIG.includes('alter column bo_access set default false;'));
  });
  it('only logins that hold NOTHING are relabelled: no company, no site, no site link, not a device', () => {
    const step3 = MIG.slice(MIG.indexOf('-- 3. Logins that hold nothing'), MIG.indexOf('-- 4. An'));
    for (const must of ["set role = 'staff', bo_access = false", 'not coalesce(u.is_anonymous, false)', "p.role = 'owner'", 'p.org_id is null', 'p.location_id is null', 'not exists (select 1 from public.user_locations ul where ul.user_id = p.id)'])
      assert.ok(step3.includes(must), must);
  });
  it('an owner label with no company and only manager links becomes manager; a company or an owner link is never touched', () => {
    const step4 = MIG.slice(MIG.indexOf('-- 4. An'), MIG.indexOf('commit;'));
    for (const must of ["set role = 'manager'", "p.role = 'owner'", 'p.org_id is null', "lower(ul.role) = 'owner'", 'not coalesce(u.is_anonymous, false)'])
      assert.ok(step4.includes(must), must);
    const updates = MIG.slice(MIG.indexOf('-- 3. Logins that hold nothing'), MIG.indexOf('commit;'));
    assert.equal((updates.match(/\bupdate public\.user_profiles\b/g) || []).length, 2);
    assert.equal((updates.match(/p\.org_id is null/g) || []).length, 2, 'both updates leave every login with a company alone');
    assert.ok(!/delete\s+from|user_locations\s+set|encrypted_password/i.test(MIG), 'no link removed, no password touched');
  });
  it('the rollback restores the live definition and the old defaults', () => {
    const b = body(RB);
    assert.ok(b.includes("'owner',  -- SERVER-SIDE LITERAL. Never from raw_user_meta_data."));
    assert.ok(b.includes('case when new.is_anonymous then false else true end)'));
    assert.ok(RB.includes("alter column role set default 'owner';") && RB.includes('alter column bo_access set default true;'));
  });
});

// supabase/functions/_shared/boPrincipal.js
//
// IS THIS LOGIN A BACK OFFICE LOGIN? (11 Dec 2026, Hidaya Yakubu, Next Flavour Kitchens H Mall)
//
// WHY. staff-portal accept_invite sets a password, so before it does it refuses any login that is
// a Back Office one: those have their own reset and must never be re-passworded from a staff app
// link. It decided that with "does a user_profiles row exist". But the database makes a
// user_profiles row for EVERY login the moment it is created (handle_new_user on auth.users), so
// the answer was yes for every member of staff. The first invite worked (a new login skips the
// check); every "Forgotten password" link after that was refused with "That email is a Back
// Office login". On 11 Dec all 17 staff app logins were in that state and one person was refused
// 19 times in 50 minutes.
//
// THE RULE. A login is a Back Office login only when it can actually open something there:
//   - it has a site row (user_locations), or
//   - its profile is the ServOS super admin, or
//   - its profile is tied to a company or a site (org_id / location_id).
// The empty profile the database makes for a staff app login (no company, no site, no site row)
// opens nothing, so resetting its password gives nobody anything they did not have.
//
// Pure, so src/lib/boPrincipal.test.js can run it.

export function isBackOfficeLogin(profile, hasSiteRow) {
  if (hasSiteRow) return true;
  if (!profile) return false;
  if (String(profile.role || '').toLowerCase() === 'super_admin') return true;
  return !!(profile.org_id || profile.location_id);
}

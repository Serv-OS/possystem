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
// THE RULE. A login is a Back Office login only when the DATABASE gives it something. That is
// public.user_accessible_locations, read from the live database on 11 Dec 2026, and nothing else:
//   - it has a site link (a user_locations row), or
//   - its profile is the ServOS super admin, or
//   - its profile is an OWNER of a company (role owner AND a company): the database gives an
//     owner every venue of their company with no link at all.
// 5.12.287: it used to say "tied to a company or a site". A manager whose access was switched
// off keeps the company and site on their profile but has no link, so the database gives them
// nothing, yet the staff app still refused their password reset as "a Back Office login". The
// access check (src/lib/access/accessMatrix.test.js) found it. A login the database gives nothing
// is not a Back Office login, whatever is written on its profile.
//
// Pure, so src/lib/boPrincipal.test.js can run it.

export function isBackOfficeLogin(profile, hasSiteRow) {
  if (hasSiteRow) return true;
  if (!profile) return false;
  const role = String(profile.role || '').toLowerCase();
  if (role === 'super_admin') return true;
  return role === 'owner' && !!profile.org_id;
}

// ── A NEW LOGIN STARTS WITH NOTHING (11 Dec 2026, 5.12.286) ─────────────────────────────────────
// The database used to label EVERY new login "owner" with Back Office switched on (handle_new_user
// and the column defaults). Only the missing site link kept a staff app login out of a venue, and
// when a manager later gave such a login Back Office access, the label stayed "owner": the "what
// this login can open" ticks could not limit it. Peter: "user privileges and only being able to
// access certain things is very very important".
//
// Now a login that nobody has given anything carries this label and has Back Office switched off.
// It is not a rank: it opens nothing anywhere. Access is something a person GIVES (create-user,
// signup-provision), and those write the real role, the company, the site and the switch.
export const NO_ACCESS_ROLE = 'staff';

/** What a login that has been given nothing looks like. One place, so no writer drifts. */
export const NO_ACCESS_PROFILE = Object.freeze({ role: NO_ACCESS_ROLE, bo_access: false });

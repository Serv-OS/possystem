// src/lib/boDoor.js
//
// THE BACK OFFICE DOOR, AS ONE RULE (11 Dec 2026).
//
// Who is shown Back Office at all, once signed in. It was an expression inside BackOfficeApp, so
// no test could run it; on 11 Dec a staff app login was shown the Back Office menus as an owner.
// Now BackOfficeApp asks this, and the access check (src/lib/access/accessMatrix.test.js) asks it
// for every kind of login.
//
//   profile          the login's own user_profiles row
//   accessibleCount  how many venues the app could list for it (its site links, plus the venue on
//                    its profile): lib/db.js fetchAccessibleLocations
//
// ServOS staff always pass. Anybody else needs the switch on (bo_access is not false) AND to be a
// login the database gives something to (supabase/functions/_shared/boPrincipal.js).

import { isBackOfficeLogin } from '../../supabase/functions/_shared/boPrincipal.js';

export function backOfficeDoorOpen(profile, accessibleCount) {
  if (!profile) return false;
  if (profile.role === 'super_admin') return true;
  return profile.bo_access !== false && isBackOfficeLogin(profile, Number(accessibleCount) > 0);
}

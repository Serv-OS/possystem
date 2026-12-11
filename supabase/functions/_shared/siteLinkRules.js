// supabase/functions/_shared/siteLinkRules.js
//
// SWITCHING BACK OFFICE ACCESS OFF REMOVES THE SITE LINK (11 Dec 2026)
//
// WHY. The "Enabled / Disabled" switch on a member of staff only flipped user_profiles.bo_access,
// which hides the Back Office screens. The link to the site (user_locations) stayed, and that
// link is what the DATABASE reads: every fence (user_accessible_locations and the rest) asks for
// a user_locations row and never looks at the switch. So a "disabled" login still held the
// venue's data, and the staff app went on treating it as a Back Office login and refused its
// password reset. On 11 Dec Peter switched a member of staff off at Next Flavour Kitchens H Mall
// and still had to remove her site link by hand, in SQL.
//
// NOW. Off removes this venue's link. On puts it back. A venue caller cannot write
// user_locations (only ServOS staff and the login itself can), so create-user does it, and this
// file is the whole decision, pure, so src/lib/siteLinkRules.test.js can run every case.
//
// THE RULES.
//   who     ServOS staff, or an owner or manager OF THIS VENUE. Never on your own login. Only
//           ServOS staff touch a ServOS login.
//   off     never above your own rank: a manager cannot remove an owner's link.
//   on      a limited login switches on only a login that opens no more than it does (the same
//           rule as the switch itself, boSections canSwitchLoginOn).
//   role    put back as owner only for an owner of THIS company, by an owner or ServOS. Anybody
//           else comes back as a manager. The profile's own word "owner" is not enough: the
//           database writes that word on every new login.

import { withinSections } from './boSectionRules.js';

export const SITE_RANK = Object.freeze({ manager: 1, owner: 2 });

const rankOf = (role) => SITE_RANK[String(role || '').toLowerCase()] || 0;
const refuse = (status, error) => ({ ok: false, status, error });

/**
 * @param on              true = put the link back, false = remove it
 * @param isSuper         the caller is ServOS staff
 * @param callerId / targetId
 * @param callerSiteRole  the caller's own user_locations role at this venue (null = none)
 * @param callerSections  null = opens everything, a list = limited
 * @param target          the target's profile { role, org_id, sections } or null (no profile row)
 * @param targetSiteRole  the target's user_locations role at this venue (null = no link)
 * @param venueOrgId      the company this venue belongs to
 * @returns { ok:false, status, error } | { ok:true, change:'none'|'remove'|'add', role? }
 */
export function planSiteLink({ on, isSuper = false, callerId, targetId, callerSiteRole = null, callerSections = null, target = null, targetSiteRole = null, venueOrgId = null } = {}) {
  if (!targetId) return refuse(400, 'Pick a person first.');
  if (!callerId) return refuse(401, 'Sign in again.');
  if (callerId === targetId) return refuse(403, 'You cannot change your own Back Office access.');
  if (!target) return refuse(404, 'That login could not be found.');
  const targetIsSuper = String(target.role || '').toLowerCase() === 'super_admin';
  if (targetIsSuper && !isSuper) return refuse(403, 'That is a ServOS login. It cannot be changed here.');

  const callerRank = isSuper ? 99 : rankOf(callerSiteRole);
  if (!callerRank) return refuse(403, 'Only an owner or manager of this venue can change Back Office access.');

  // An owner of THIS company is an owner whatever their link to this venue says: on 11 Dec 2026
  // five real owners held only "manager" links, and the database gives an owner every venue of
  // the company with no link at all (user_accessible_locations).
  const ownerOfThisCompany = String(target.role || '').toLowerCase() === 'owner' && !!venueOrgId && target.org_id === venueOrgId;
  const targetRank = Math.max(rankOf(targetSiteRole), ownerOfThisCompany ? SITE_RANK.owner : 0);

  if (!on) {
    if (targetRank > callerRank) return refuse(403, 'Only an owner can switch off an owner.');
    if (!targetSiteRole) return { ok: true, change: 'none' };
    return { ok: true, change: 'remove' };
  }

  if (callerSections !== null && !withinSections(target.sections, callerSections)) {
    return refuse(403, 'Only the owner can switch this login on.');
  }
  if (targetSiteRole) return { ok: true, change: 'none' };
  const role = ownerOfThisCompany && callerRank >= SITE_RANK.owner ? 'owner' : 'manager';
  return { ok: true, change: 'add', role };
}

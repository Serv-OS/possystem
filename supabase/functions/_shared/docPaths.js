// 5.12.349: which stored file a server function may open for someone, in one place.
// Files in wf-documents live at <locationId>/<staffId>/<type>-<stamp>.<ext> (staff papers) and
// <locationId>/training/<stamp>-<name>.<ext> (training). Functions that sign a file with the service role
// (the signing page, the staff app's training files, the BambooHR copy) used to trust a path written by the
// browser, so a manager could point one at someone's I-9 or W-4. Now each only opens the kind of file it is for.

/** Mirrors public.wf_is_identity_doc (20270213a): files only payroll-allowed logins may open. */
export const IDENTITY_DOC_RE = /(^|\/)(RTW|rtw|I9|i9|W4|w4|passport|visa|id)-[0-9]+\.[A-Za-z0-9]+$/;
export function isIdentityDocPath(path) {
  return IDENTITY_DOC_RE.test(String(path || ''));
}

const SAFE_ID = /^[A-Za-z0-9-]+$/;

/** The uploaded contract of this onboarding case, or null: only <location>/<staff>/contract-<stamp>.<ext>. */
export function contractPathFor(path, locationId, staffId) {
  const p = String(path || ''), loc = String(locationId || ''), staff = String(staffId || '');
  if (!SAFE_ID.test(loc) || !SAFE_ID.test(staff)) return null;
  return new RegExp(`^${loc}/${staff}/contract-[0-9]+\\.[A-Za-z0-9]+$`).test(p) ? p : null;
}

/** A training material of this site, or null: only <location>/training/<one file name>, never a staff paper. */
export function trainingPathFor(path, locationId) {
  const p = String(path || ''), loc = String(locationId || '');
  if (!SAFE_ID.test(loc) || p.includes('..')) return null;
  const prefix = `${loc}/training/`;
  if (!p.startsWith(prefix)) return null;
  const name = p.slice(prefix.length);
  return name && !name.includes('/') && !isIdentityDocPath(p) ? p : null;
}

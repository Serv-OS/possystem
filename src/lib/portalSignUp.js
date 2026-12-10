// src/lib/portalSignUp.js (5.12.278)
//
// THE LOYALTY SIGN UP FORM'S DETAILS, WAITING FOR THE CODE.
//
// Peter, Mozz Sandy, 10 Dec 2026: "I filled in the loyalty sign up form, asked for a code, a code
// eventually worked, added me as unnamed despite me filling in the form."
// What happened: the code text was slow, he pressed "Resend code", and the resend moved the page
// from the SIGN UP code screen to the SIGN IN code screen. The page saved the form's details only
// when it was on the sign up code screen, so the code signed him in with no name.
//
// The details now decide it, not the screen: if the form was filled in for the number the code
// was sent to, they are saved when the code is accepted.
//
// PURE: no imports. Tests: src/lib/portalSignUp.test.js.

const digits = (s) => String(s ?? '').replace(/[^0-9+]/g, '');

/**
 * The sign up details to save once the code is accepted, or null.
 *   regData: what the form collected ({ name, phone, email, birthday, marketingOptIn }) or null
 *   phone:   the number the code was sent to (as typed)
 * null when there are none, they have no name, or they were typed for a different number (the
 * person went back and signed in with another phone: their details must not land on it).
 */
export function pendingSignUp(regData, phone) {
  if (!regData || typeof regData !== 'object') return null;
  if (!String(regData.name || '').trim()) return null;
  const a = digits(regData.phone), b = digits(phone);
  if (!a || !b || a !== b) return null;
  return regData;
}

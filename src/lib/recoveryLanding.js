// src/lib/recoveryLanding.js
//
// DID THIS PAGE OPEN FROM A PASSWORD RESET LINK? (11 Dec 2026)
//
// WHY. Back Office showed its "Set a new password" form only when it heard supabase-js say
// PASSWORD_RECOVERY. supabase-js says that ONCE, a moment after the page starts, and never again.
// Back Office is loaded on demand, so its listener was often not there yet: the person was simply
// signed in, sent through the second step set up, and never asked for a new password. On 11 Dec a
// member of staff at Next Flavour Kitchens pressed the link in her email, was made to set up Face
// ID, and still had no password she knew.
//
// THE FIX. The reset link lands with "type=recovery" in the part of the address after the #.
// supabase-js wipes that part once it has read it, so it is read HERE, the moment this file
// loads. lib/supabase.js imports this file before it builds any client, and lib/supabase.js is in
// the first bundle, so the answer is kept however late Back Office itself arrives.

export function isRecoveryLink(hash) {
  const h = String(hash || '').replace(/^#/, '');
  if (!h) return false;
  let params;
  try { params = new URLSearchParams(h); } catch { return false; }
  // A link that failed (expired, already used) comes back with error=..., and no session: that
  // is not a reset in progress, and the form would have nothing to save against.
  if (params.get('error') || params.get('error_code')) return false;
  return params.get('type') === 'recovery' && !!params.get('access_token');
}

export const RECOVERY_LANDING = typeof window !== 'undefined' && isRecoveryLink(window.location?.hash);

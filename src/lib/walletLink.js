// src/lib/walletLink.js (24 Dec 2026)
//
// "Add to Apple Wallet" on the web pages (loyalty portal, online ordering welcome).
// Safari shows Apple's Add pass sheet only when the PAGE OPENS a link that answers with the pass,
// not for a file built inside the page (the old blob download did nothing on many iPhones). So
// the page asks wallet-pass for a 10 minute link (apple_link) and opens it.
//
// The availability check is asked once per page load and shared.

let checkPromise = null;

/** { apple, google } from wallet-pass 'check'; both false when the call fails. */
export function walletAvailability(fnUrl, headers = {}, fetchImpl = fetch) {
  if (!checkPromise) {
    checkPromise = fetchImpl(fnUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ action: 'check' }),
    })
      .then((r) => r.json())
      .then((j) => ({ apple: j?.apple === true, google: j?.google === true }))
      .catch(() => {
        checkPromise = null; // ask again next time
        return { apple: false, google: false };
      });
  }
  return checkPromise;
}

/** Test hook. */
export function resetWalletAvailability() {
  checkPromise = null;
}

/**
 * Opens the member's pass. type 'apple' asks for the pass link, 'google' for the save link.
 * open(url) defaults to the current tab for Apple (Safari then shows the sheet and stays on the
 * page) and a new tab for Google. Throws with a message a customer can read.
 */
export async function openWalletPass({ type, fnUrl, headers = {}, token, fetchImpl = fetch, open }) {
  if (!token) throw new Error('Please sign in again');
  const res = await fetchImpl(fnUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify({ action: type === 'apple' ? 'apple_link' : 'google', token }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j?.url) throw new Error(j?.error || 'Could not make your card. Please try again.');
  const go = open || (type === 'apple'
    ? (u) => { window.location.href = u; }
    : (u) => { window.open(u, '_blank'); });
  go(j.url);
  return j.url;
}

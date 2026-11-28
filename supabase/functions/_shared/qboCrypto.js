// supabase/functions/_shared/qboCrypto.js
//
// QuickBooks tokens are stored encrypted (Intuit's security requirements: store the refresh
// token and realm id encrypted, AES preferred). AES-GCM with a 256 bit key held only in the
// edge function secret QBO_TOKEN_KEY (base64 of 32 random bytes). Web Crypto only, so the
// same file runs in Deno (edge functions) and node (tests).
//
// Stored form: "v1.<iv base64url>.<ciphertext base64url>". A fresh random IV every time, so
// the same token never stores the same twice; the compare and set on refresh compares the
// stored text, which is what was read.

const enc = new TextEncoder();
const dec = new TextDecoder();

function b64urlFromBytes(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function bytesFromB64(s) {
  let t = String(s || '').replace(/-/g, '+').replace(/_/g, '/');
  while (t.length % 4) t += '=';
  const bin = atob(t);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** The key from QBO_TOKEN_KEY, or null when it is missing or not 32 bytes. */
export async function tokenKey(raw) {
  if (!raw) return null;
  let bytes;
  try { bytes = bytesFromB64(String(raw).trim()); } catch { return null; }
  if (bytes.length !== 32) return null;
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export async function sealToken(key, plain) {
  if (!key) throw new Error('QBO_TOKEN_KEY is not set, so ServOS cannot store a QuickBooks sign in.');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(String(plain))));
  return `v1.${b64urlFromBytes(iv)}.${b64urlFromBytes(ct)}`;
}

export async function openToken(key, sealed) {
  if (!key) throw new Error('QBO_TOKEN_KEY is not set, so ServOS cannot read the QuickBooks sign in.');
  const [v, iv, ct] = String(sealed || '').split('.');
  if (v !== 'v1' || !iv || !ct) throw new Error('The stored QuickBooks sign in is unreadable. Connect again.');
  try {
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytesFromB64(iv) }, key, bytesFromB64(ct));
    return dec.decode(plain);
  } catch {
    throw new Error('The stored QuickBooks sign in could not be opened (the key changed?). Connect again.');
  }
}

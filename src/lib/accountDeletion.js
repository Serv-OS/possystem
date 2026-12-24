// src/lib/accountDeletion.js
// 5.12.348: reads ?app= and ?email= for the public Delete your account page (AccountDeletionSurface).
// The app name is shown as text only; the email is kept only when it is a plain address.

const EMAIL_RE = /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[A-Za-z]{2,}$/;

export function readDeletionParams(search) {
  const q = new URLSearchParams(search || '');
  const rawApp = (q.get('app') || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);
  const rawEmail = (q.get('email') || '').trim().slice(0, 120);
  return { app: rawApp, email: EMAIL_RE.test(rawEmail) ? rawEmail : '' };
}

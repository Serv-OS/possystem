// src/surfaces/AccountDeletionSurface.jsx
//
// 5.12.348: the public "Delete your account" page for the native customer app (route: /delete-account).
// Google Play asks every app that has sign in for a web page that explains how to delete the account
// and what happens to the data. One page serves every brand's app: the store listing links to
//   /delete-account?app=<app name>&email=<the brand's contact email>
// Both are optional and only ever shown as text (React escapes it); the email becomes a mailto link
// only when it is a plain email address. No sign in, no network calls: the deletion itself happens in
// the app (customer-app edge function, action delete_account), which this page describes.
// Scrolling: globals.css sets overflow:hidden on html/body/#root (POS shell), so this page owns its
// scrolling, like the exit survey and contract signing pages.

import { useEffect } from 'react';

const EMAIL_RE = /^[^\s@<>"'()]+@[^\s@<>"'()]+\.[A-Za-z]{2,}$/;

export function readDeletionParams(search) {
  const q = new URLSearchParams(search || '');
  const rawApp = (q.get('app') || '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 60);
  const rawEmail = (q.get('email') || '').trim().slice(0, 120);
  return { app: rawApp, email: EMAIL_RE.test(rawEmail) ? rawEmail : '' };
}

const h2 = { fontSize: 17, fontWeight: 700, color: 'var(--t1)', margin: '26px 0 10px' };
const p = { fontSize: 16, lineHeight: 1.55, color: 'var(--t2)', margin: '0 0 10px' };
const li = { fontSize: 16, lineHeight: 1.55, color: 'var(--t2)', marginBottom: 6 };

export default function AccountDeletionSurface() {
  const { app, email } = readDeletionParams(typeof window !== 'undefined' ? window.location.search : '');
  const appName = app || 'the app';

  useEffect(() => {
    const el = document.documentElement;
    el.setAttribute('data-skin', 'servos');
    let theme = 'light';
    try { theme = localStorage.getItem('rpos-theme') || 'light'; } catch { /* private window */ }
    el.setAttribute('data-theme', theme);
    document.title = app ? `Delete your ${app} account` : 'Delete your account';
  }, [app]);

  return (
    <div style={{ height: '100%', overflowY: 'auto', WebkitOverflowScrolling: 'touch', display: 'flex', padding: 16, background: 'var(--bg1)' }}>
      <div style={{ margin: 'auto', width: '100%', maxWidth: 620, background: 'var(--glass-bg)', border: '1px solid var(--glass-border)', boxShadow: 'var(--glass-shadow), var(--glass-hi)', borderRadius: 20, padding: 28, boxSizing: 'border-box' }}>
        <h1 style={{ fontSize: 26, fontWeight: 800, color: 'var(--t1)', margin: '0 0 8px', textWrap: 'balance' }}>
          {app ? `Delete your ${app} account` : 'Delete your account'}
        </h1>
        <p style={p}>
          {app ? `${app} is a loyalty and ordering app run on ServOS. ` : 'This page is for loyalty and ordering apps run on ServOS. '}
          You can delete your account at any time, for free.
        </p>

        <h2 style={h2}>Delete it in the app</h2>
        <ol style={{ paddingLeft: 22, margin: 0 }}>
          <li style={li}>Open {appName} and sign in.</li>
          <li style={li}>Tap <b>More</b>, then <b>Your account</b>.</li>
          <li style={li}>Tap <b>Delete my account</b>, then <b>Delete</b>.</li>
        </ol>
        <p style={{ ...p, marginTop: 10 }}>Your account is deleted straight away and you are signed out on every phone.</p>

        <h2 style={h2}>Can't use the app?</h2>
        {email ? (
          <p style={p}>
            Email <a href={`mailto:${email}?subject=${encodeURIComponent('Please delete my account')}`} style={{ color: 'var(--acc)', fontWeight: 700 }}>{email}</a> from
            the email address or with the mobile number on your account, and ask for your account to be deleted.
            We will do it within 30 days and email you when it is done.
          </p>
        ) : (
          <p style={p}>
            Contact the shop or restaurant whose app you use, from the email address or with the mobile number on
            your account, and ask for your account to be deleted. They will do it within 30 days.
          </p>
        )}

        <h2 style={h2}>What is deleted</h2>
        <ul style={{ paddingLeft: 22, margin: 0 }}>
          <li style={li}>Your name, email address, mobile number and birthday.</li>
          <li style={li}>Your loyalty membership, points and stamps.</li>
          <li style={li}>Your marketing choices, and the link to any card you saved, so it can no longer be used from your account.</li>
          <li style={li}>Every sign in to the app.</li>
        </ul>

        <h2 style={h2}>What is kept</h2>
        <ul style={{ paddingLeft: 22, margin: 0 }}>
          <li style={li}>Records of past orders and payments. These can still show the name and mobile number given at the time of each order. The business must keep them for as long as tax and accounting law requires.</li>
          <li style={li}>Gift card balances stay with the gift card itself, so a card you gave someone still works.</li>
        </ul>

        <p style={{ ...p, marginTop: 24, fontSize: 13.5, color: 'var(--t3)' }}>Deleting your account cannot be undone. You can always sign up again later as a new member.</p>
      </div>
    </div>
  );
}

/**
 * xeroSignInLost.test.js: the "Xero is disconnected" warning (3 Dec 2026). Coffee Boy's five
 * sites on one Xero login stopped posting on 1 Dec and nobody knew for 3 days.
 * Run: `npm test`.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  isSignInRefused, signInLostWords, signInLostNotice, signInLostNoticeId, SIGN_IN_LOST_CODE,
} from '../../../supabase/functions/_shared/xeroTokens.js';
import { getValidAccessToken } from '../../../supabase/functions/_shared/xero.ts';

const RAW = 'Xero token refresh failed: 400 {"error":"invalid_grant","error_description":"Refresh token has been consumed"}';

test('isSignInRefused: the raw Xero refusal, the plain words, and the coded error', () => {
  assert.equal(isSignInRefused(RAW), true);
  assert.equal(isSignInRefused(new Error(RAW)), true);
  assert.equal(isSignInRefused(signInLostWords(RAW)), true);
  assert.equal(isSignInRefused({ code: SIGN_IN_LOST_CODE, message: 'x' }), true);
});

test('isSignInRefused: other failures are not a lost sign in', () => {
  assert.equal(isSignInRefused('No clearing account is chosen for Gift cards (1.33).'), false);
  assert.equal(isSignInRefused('Xero not connected for this location'), false);
  assert.equal(isSignInRefused(null), false);
  assert.equal(isSignInRefused(''), false);
});

test('signInLostWords: plain words, Xero\'s own reason, what to press, no raw JSON', () => {
  const w = signInLostWords(RAW);
  assert.match(w, /Xero said: Refresh token has been consumed\./);
  assert.match(w, /Reconnect Xero/);
  assert.match(w, /same Xero login/);
  assert.doesNotMatch(w, /invalid_grant|\{/);
  assert.doesNotMatch(w, /[–—]/);
});

test('signInLostNotice: names the site and the organisation, an action notice', () => {
  const n = signInLostNotice({ siteName: 'Coffee Boy Preston', orgName: 'MAIH Limited' });
  assert.equal(n.kind, 'action');
  assert.equal(n.title, 'Xero is disconnected');
  assert.match(n.body, /^Coffee Boy Preston: /);
  assert.match(n.body, /to MAIH Limited\./);
  assert.doesNotMatch(n.body, /[–—]/);
  assert.match(signInLostNotice({}).body, /^This site: .* to Xero\./);
});

test('signInLostNoticeId: one per site and sign in', () => {
  const a = signInLostNoticeId('loc-1', 'ev-1');
  assert.equal(a, signInLostNoticeId('loc-1', 'ev-1'));
  assert.notEqual(a, signInLostNoticeId('loc-2', 'ev-1'));
  assert.notEqual(a, signInLostNoticeId('loc-1', 'ev-2'));
  assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});

// getValidAccessToken over a fake database and a Xero that refuses the refresh.

function fakeDb(rows) {
  const written = [];
  const q = (table) => {
    const f = { filters: [], neq: null };
    const api = {
      select() { return api; },
      eq(k, v) { f.filters.push([k, v]); return api; },
      neq(k, v) { f.neq = [k, v]; return api; },
      async maybeSingle() {
        if (table === 'locations') return { data: { name: 'Coffee Boy Preston' }, error: null };
        const r = rows.find((x) => f.filters.every(([k, v]) => x[k] === v));
        return { data: r || null, error: null };
      },
      then(res) { return Promise.resolve({ data: rows.filter((x) => !f.neq || x[f.neq[0]] !== f.neq[1]), error: null }).then(res); },
      upsert(list) { written.push(...list.map((r) => ({ table, ...r }))); return Promise.resolve({ error: null }); },
      update() { return api; },
    };
    return api;
  };
  return { from: q, written };
}

test('getValidAccessToken: a refused sign in throws plain words and writes ONE venue notice', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: false, status: 400, text: async () => '{"error":"invalid_grant","error_description":"Refresh token has been consumed"}' });
  try {
    const row = { location_id: 'loc-1', tenant_id: 't', tenant_name: 'MAIH Limited', access_token: 'x.e30.y', refresh_token: 'r', expires_at: '2026-12-01T00:00:00Z' };
    const db = fakeDb([row]);
    await assert.rejects(getValidAccessToken(db, 'loc-1', 'id', 'secret'), (e) => {
      assert.equal(e.code, SIGN_IN_LOST_CODE);
      assert.match(e.message, /Reconnect Xero/);
      return true;
    });
    const notes = db.written.filter((w) => w.table === 'venue_messages');
    assert.equal(notes.length, 1);
    assert.equal(notes[0].title, 'Xero is disconnected');
    assert.match(notes[0].body, /^Coffee Boy Preston: .*MAIH Limited/);
  } finally { globalThis.fetch = realFetch; }
});

// appReviewDemoSignin.test.js: the App Store reviewer's way into a customer app.
//
// 22 Dec 2026. The customer apps (Coffee Boy first) sign in with a mobile number and a six
// digit SMS code. An App Store reviewer has no UK mobile, so they cannot get in and the app is
// refused for incomplete access. We lost weeks to exactly this on the Owner app, so this is
// Apple's own first suggestion: one demo record with a standing code.
//
// What must stay true, or a real customer's account becomes reachable without their phone:
//   - the column is NULL by default and nothing sets it automatically;
//   - only a six digit value counts, so a typo cannot become a wildcard;
//   - a wrong code on the demo number is still refused;
//   - every other number still goes through Twilio, exactly as before;
//   - a failed read falls back to Twilio, never to "let them in".
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (p) => fs.readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const SQL = read('../../supabase/migrations/20261222a_OPS_app_review_demo_signin.sql');
const BACK = read('../../supabase/migrations/20261222a_OPS_app_review_demo_signin_ROLLBACK.sql');
const FN = read('../../supabase/functions/loyalty-otp/index.ts');

test('the column is off by default and only takes a six digit code', () => {
  const body = SQL.replace(/--.*$/gm, '');
  assert.match(body, /add column if not exists demo_otp_code text/);
  // No default: a new customer row has NULL, which is the Twilio path.
  assert.ok(!/demo_otp_code text[^\n;]*default/i.test(body), 'never give it a default');
  assert.match(body, /check \(demo_otp_code is null or demo_otp_code ~ '\^\[0-9\]\{6\}\$'\)/,
    'a value that is not six digits is refused by the database');
  // The migration must not switch it on for anybody: Peter picks the record by hand.
  assert.ok(!/^\s*update\s+public\.customers\s+set\s+demo_otp_code/mi.test(body),
    'the migration never sets a code itself');
});

test('the function reads the standing code safely', () => {
  // Only a six digit value is honoured, whatever is in the column.
  assert.match(FN, /\/\^\[0-9\]\{6\}\$\/\.test\(code\) \? code : null/);
  // A failed read answers null, which means Twilio, never "accept anything".
  assert.match(FN, /catch \{\s*return null;\s*\}/);
  // It is scoped to one org and one phone: it cannot match a different customer.
  assert.match(FN, /orgId: org\.orgId, phone, region: phoneRegion, cols: 'id, demo_otp_code'/);
});

test('send does not text the demo number, and still texts everyone else', () => {
  const send = FN.slice(FN.indexOf("if (action === 'send')"), FN.indexOf("if (action === 'verify')"));
  assert.match(send, /if \(await demoCodeForThisPhone\(\)\) \{/);
  assert.match(send, /return json\(\{ sent: true \}\);/);
  // The real path is untouched below it.
  assert.match(send, /startVerification\(phone!, \{ channel: 'sms'/);
});

test('verify accepts only that code for that number, and Twilio for everyone else', () => {
  const ver = FN.slice(FN.indexOf("if (action === 'verify')"));
  assert.match(ver, /const demoCode = await demoCodeForThisPhone\(\);/);
  // A wrong code on the demo number is refused, not passed to Twilio.
  assert.match(ver, /if \(demoCode && code !== demoCode\) \{[\s\S]{0,120}401\)/);
  // Twilio is skipped only for the demo number.
  assert.match(ver, /const candidates = demoCode \? \[\] : await listCompanyVerifySids\(companyId\);/);
  assert.match(ver, /vr = demoCode[\s\S]{0,140}: await checkVerification\(phone!, code, candidates\[0\]/);
  // Without a demo code the "not configured" guard still fires.
  assert.match(ver, /if \(!demoCode && !verifyConfigured\(\)\)/);
});

test('it can be switched off without a deploy, and the rollback drops it', () => {
  assert.match(SQL, /update public\.customers set demo_otp_code = null where demo_otp_code is not null/);
  const back = BACK.replace(/--.*$/gm, '');
  assert.match(back, /drop column if exists demo_otp_code/);
  assert.match(back, /drop constraint if exists customers_demo_otp_code_shape/);
});

// welcomeOnePart.test.js: the default welcome text is billed as ONE text part (1 Jan 2027).
// The Twilio bill: about 900 welcome texts a month at 220 characters = 2 parts each.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fitWelcomeSms, smsParts, WELCOME_SMS_DEFAULT } from '../../supabase/functions/_shared/welcomeLink.js';
import { withStopWords } from '../../supabase/functions/_shared/regionPack.js';

const read = (rel) => fs.readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const UK = (t) => withStopWords(t, 'GBP');
const US = (t) => withStopWords(t, 'USD');

test('parts are counted the way Twilio bills them', () => {
  assert.equal(smsParts('a'.repeat(160)), 1);
  assert.equal(smsParts('a'.repeat(161)), 2);
  assert.equal(smsParts('a'.repeat(306)), 2);
  assert.equal(smsParts('a'.repeat(307)), 3);
  assert.equal(smsParts('€'.repeat(80)), 1, 'an extended character counts as 2');
  assert.equal(smsParts('€'.repeat(81)), 2);
  assert.equal(smsParts('ë' + 'a'.repeat(69)), 1, 'one non GSM character makes the text UCS-2: 70 a part');
  assert.equal(smsParts('ë' + 'a'.repeat(70)), 2);
});

test('the old welcome was 2 parts; the new one is 1 (worked example)', () => {
  const url = 'https://corner-cafe-high-street.serv-os.app/account/register';
  const old = `Hi Sam! Welcome to Corner Cafe High Street! You're now earning loyalty points on every order. Earn rewards, track gift cards, and more.\n\nView your account: ${url}`;
  assert.equal(smsParts(old), 2);
  const now = fitWelcomeSms({ firstName: 'Sam', venueName: 'Corner Cafe High Street', portalUrl: url, finish: UK });
  assert.equal(now, `Hi Sam, welcome to Corner Cafe High Street rewards! See your account: ${url}`);
  assert.equal(smsParts(now), 1);
});

test('a US welcome keeps the STOP line and still fits one part', () => {
  const url = 'https://burger-and-chicken-food-hall-unit-12.serv-os.app/account/register';
  const t = fitWelcomeSms({ firstName: 'Alexandra', venueName: 'Burger & Chicken Food Hall Unit 12', portalUrl: url, finish: US });
  assert.match(t, /Reply STOP to opt out\.$/);
  assert.ok(t.includes(url), 'the link always stays');
  assert.equal(smsParts(t), 1);
});

test('a long name and venue shorten the words, never drop the link', () => {
  const url = 'https://' + 'a'.repeat(60) + '.serv-os.app/account/register';
  const t = fitWelcomeSms({ firstName: 'Bartholomew', venueName: 'The Very Long Named Restaurant And Bar Of Somewhere', portalUrl: url, finish: US });
  assert.ok(t.includes(url));
  assert.equal(smsParts(t), 1);
});

test('a name with an emoji or rare accent drops the name rather than go to 3 parts', () => {
  const url = 'https://corner-cafe-station.serv-os.app/account/register';
  const t = fitWelcomeSms({ firstName: 'Zoë 🌸', venueName: 'Corner Cafe Station', portalUrl: url, finish: UK });
  assert.equal(smsParts(t), 1);
  assert.ok(t.includes(url));
  assert.ok(!t.includes('🌸'));
});

test('no link: a short welcome with no dangling label', () => {
  const t = fitWelcomeSms({ firstName: '', venueName: 'Corner Cafe', portalUrl: '', finish: UK });
  assert.equal(t, 'Hi there, welcome to Corner Cafe rewards! You now earn rewards on every order.');
  assert.ok(!/:\s*$/.test(t));
});

test('a curly quote in a venue name keeps the venue and one part', () => {
  const url = 'https://joes-pizza.serv-os.app/account/register';
  const t = fitWelcomeSms({ firstName: 'Sam', venueName: 'Joe\u2019s Pizza', portalUrl: url, finish: UK });
  assert.equal(t, `Hi Sam, welcome to Joe's Pizza rewards! See your account: ${url}`);
  assert.equal(smsParts(t), 1);
});

test('no venue name reads "our rewards", never "us rewards"', () => {
  const t = fitWelcomeSms({ firstName: 'Sam', venueName: '', portalUrl: 'https://x.serv-os.app/account/register', finish: UK });
  assert.equal(t, 'Hi Sam, welcome to our rewards! See your account: https://x.serv-os.app/account/register');
});

test('a US venue with Stop in its name still gets the opt out line', () => {
  const url = 'https://pit-stop-diner.serv-os.app/account/register';
  const t = fitWelcomeSms({ firstName: 'Sam', venueName: 'Pit Stop Diner', portalUrl: url, finish: US });
  assert.match(t, /Reply STOP to opt out\.$/);
  assert.equal(smsParts(t), 1);
  assert.equal(withStopWords('Ready. Text stop to end.', 'USD'), 'Ready. Text stop to end.');
  assert.equal(withStopWords('Ready. Reply "STOP" to opt out.', 'USD'), 'Ready. Reply "STOP" to opt out.');
});

test('the Back Office default, the sender and the fitter use the same words', () => {
  const types = read('../../supabase/functions/_shared/message-types.ts');
  assert.ok(types.includes('body: `' + WELCOME_SMS_DEFAULT + '`'), 'message-types default = WELCOME_SMS_DEFAULT');
  const sender = read('../../supabase/functions/send-welcome/index.ts');
  assert.match(sender, /rendered\?\.isCustom\s*\?\s*finish\(dropEmptyLinkLines\(rendered\.body\)\)\s*:\s*fitWelcomeSms\(/, 'a saved custom welcome is sent as written');
});

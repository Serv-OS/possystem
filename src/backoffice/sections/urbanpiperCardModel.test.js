// node --test: the words and rules of the Back Office UrbanPiper card (urbanpiperCardModel.js), and
// text pins on the card (UrbanPiperCard.jsx, which node cannot load) and its place on the
// 3rd Party orders page. House rules checked: the item's own name in every menu sentence, short
// plain words, no dashes, never "till" or "tick", 15px and up, 44px and up buttons.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  UP_PLATFORMS, platformsForCountry, TABLET_DEFAULT, platformName, namesList, introSentence,
  platformStateWords, platformRows, countsWords, menuStateWords, warningSentence, errorSentence, sentenceList,
  timingsToForm, timingsFromForm, storeFormFrom, storeFormProblems, storeBodyFrom, copyMondayToAll,
  connectProblem, acceptsFor, settingsPlatforms, prepMinutesProblem, refsCsv, whenWords, DAYS,
  PLATFORM_STATE_WORDS, refsCsvFromRows, autoAcceptFor, isTabletOnly, tabletOnlyReason, storePlatformChoices, menuStepWords, publishLines, splitAlcoholWarnings, alcoholSentence, stockErrorSentence, keyWords,
} from './urbanpiperCardModel.js';
import { CHANNEL_NAMES, TABLET_ACCEPTED_PLATFORMS, buildUpMenu } from '../../../supabase/functions/_shared/urbanpiper-map.ts';
import { menuInput } from '../../lib/urbanpiper/menuFixture.js';

const read = (p) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
const NO_DASH = /[\u2013\u2014]/;

test('platforms: the same names and tablet default as the Stage 2 mapper', () => {
  for (const p of UP_PLATFORMS) assert.equal(p.name, CHANNEL_NAMES[p.code], p.code);
  assert.deepEqual([...TABLET_DEFAULT], [...TABLET_ACCEPTED_PLATFORMS]);
  assert.deepEqual(platformsForCountry('GB'), ['deliveroo', 'ubereats', 'justeat']);
  assert.deepEqual(platformsForCountry('us'), ['doordash', 'ubereats', 'grubhub']);
  assert.equal(platformName('skip_the_dishes'), 'Skip The Dishes');
  assert.equal(platformName(''), 'Delivery app');
  assert.equal(namesList(['deliveroo', 'ubereats', 'justeat']), 'Deliveroo, Uber Eats and Just Eat');
  assert.equal(introSentence('GB'), 'UrbanPiper brings your Deliveroo, Uber Eats and Just Eat orders into ServOS, and sends them your menu and stock.');
  assert.match(introSentence('US'), /DoorDash, Uber Eats and Grubhub/);
});

test('each delivery app state in words: exactly the four the server reports', () => {
  assert.deepEqual(platformStateWords('waiting'), { words: 'Waiting for UrbanPiper to link it', tone: 'quiet' });
  assert.deepEqual(platformStateWords('live'), { words: 'Live', tone: 'good' });
  assert.deepEqual(platformStateWords('paused'), { words: 'Paused', tone: 'warn' });
  assert.deepEqual(platformStateWords('not_linked'), { words: 'Not ordering', tone: 'bad' });
  assert.deepEqual(Object.keys(PLATFORM_STATE_WORDS), ['waiting', 'live', 'paused', 'not_linked']);
  for (const other of [null, '', 'publish', 'enable', 'disable', 'disconnect']) {
    assert.deepEqual(platformStateWords(other), { words: 'Waiting for UrbanPiper to link it', tone: 'quiet' }, String(other));
  }
  assert.deepEqual(platformStateWords('live', { pausedNow: true }), { words: 'Paused', tone: 'warn' }, 'paused from ServOS, callback not in yet');
  assert.deepEqual(platformStateWords('not_linked', { pausedNow: true }), { words: 'Not ordering', tone: 'bad' });

  const status = {
    platforms: [
      { code: 'deliveroo', name: 'Deliveroo', state: 'live', last_action: 'publish', last_action_ok: true, updated_at: 't1' },
      { code: 'ubereats', name: 'Uber Eats', state: 'live' },
      { code: 'justeat', name: 'Just Eat', state: 'not_linked', last_action: 'enable', last_action_ok: false, reason: 'Store closed by the app.', editable: false },
    ],
    store: { platforms: ['deliveroo', 'ubereats', 'justeat', 'doordash'] },
    paused: { until: null, platforms: ['ubereats'] },
  };
  const rows = platformRows(status);
  assert.deepEqual(rows.map((r) => [r.code, r.name, r.words]), [
    ['deliveroo', 'Deliveroo', 'Live'], ['ubereats', 'Uber Eats', 'Paused'], ['justeat', 'Just Eat', 'Not ordering'], ['doordash', 'DoorDash', 'Waiting for UrbanPiper to link it'],
  ]);
  assert.equal(rows[0].why, '', 'a publish that went changes nothing on screen');
  assert.equal(rows[2].why, 'Store closed by the app. Only Just Eat support can turn it back on.');
  assert.equal(platformRows({ platforms: [{ code: 'deliveroo', state: 'live', last_action: 'disable', last_action_ok: false }] })[0].why, 'UrbanPiper could not make the last change.');
  const allPaused = platformRows({ ...status, paused: { until: null, platforms: [] } });
  assert.deepEqual(allPaused.slice(0, 2).map((r) => r.words), ['Paused', 'Paused'], 'no platforms named = every app paused');
  assert.deepEqual(platformRows({}), []);
});

test('menu steps, publish, alcohol said once, stock errors, whose key', () => {
  assert.equal(menuStepWords('master'), 'Step 1 of 3: the shared menu.');
  assert.equal(menuStepWords('store'), "Step 2 of 3: this site's prices and stock.");
  assert.equal(menuStepWords('publish'), 'Step 3 of 3: putting it live on the delivery apps.');
  assert.equal(menuStepWords(null), '');
  assert.deepEqual(publishLines({ deliveroo: { state: 'done' }, ubereats: { state: 'failed', message: 'Menu rejected.' }, justeat: { state: 'sent' }, all: { state: 'unknown' } }).map((l) => l.text), [
    'Deliveroo: live.', 'Uber Eats: not put live. Menu rejected.', 'Just Eat: waiting for UrbanPiper to put it live.', 'The delivery apps: UrbanPiper has not said yet.',
  ]);
  assert.deepEqual(publishLines(null), []);

  const ws = [
    { code: 'alcohol_unknown', ref: 'i1', name: 'Latte', platform: 'justeat', message: 'x' },
    { code: 'alcohol_unknown', ref: 'i1', name: 'Latte', platform: 'deliveroo', message: 'x' },
    { code: 'alcohol_unknown', ref: 'i2', name: 'Lager', message: 'x' },
    { code: 'one_size', ref: 'i3', name: 'Flat white', message: 'Flat white has only one size.' },
  ];
  const { others, alcoholItems } = splitAlcoholWarnings(ws);
  assert.equal(alcoholItems, 2, 'counted by item, not by app');
  assert.deepEqual(others.map((w) => w.code), ['one_size']);
  assert.equal(alcoholSentence(2, null), 'The delivery apps need to know which items contain alcohol. Pick your alcohol categories in Settings; until then every item gets a warning.');
  assert.equal(alcoholSentence(1, ['c1']), 'The delivery apps need to know if 1 item contains alcohol. Check your alcohol categories in Settings.');
  assert.equal(alcoholSentence(0, []), null);

  assert.equal(stockErrorSentence({ ref: 'item-9', platform: 'ubereats', platform_name: 'Uber Eats', message: 'Item not found on the store.', at: 't' }), 'Uber Eats did not change item item-9: Item not found on the store.');
  assert.equal(stockErrorSentence({ ref: 'x', platform: 'justeat', message: '' }), 'Just Eat did not change item x: not changed');
  assert.equal(stockErrorSentence('Plain words.'), 'Plain words.');
  assert.equal(keyWords(true), "Uses this site's own UrbanPiper key");
  assert.equal(keyWords(false), 'Uses the ServOS key');
});

test('menu: state words, counts, and the result of the callback', () => {
  const fmt = () => 'today at 14:02';
  assert.equal(menuStateWords(null).words, 'The menu has not been sent yet.');
  assert.equal(menuStateWords({ state: 'waiting' }).busy, true);
  assert.match(menuStateWords({ state: 'waiting' }).words, /up to 10 minutes/);
  assert.deepEqual(menuStateWords({ state: 'done', done_at: 't', errors: [] }, fmt), { words: 'Done. UrbanPiper took the menu today at 14:02.', tone: 'good', busy: false });
  assert.equal(menuStateWords({ state: 'done', errors: [{}, {}] }, fmt).tone, 'warn');
  assert.equal(menuStateWords({ state: 'failed', errors: [{}] }).words, 'UrbanPiper could not take the menu. Fix these and send again.');
  assert.equal(menuStateWords({ state: 'failed' }).words, 'The menu did not go through. Send it again.');
  assert.equal(countsWords({ categories: 2, items: 80, option_groups: 1, options: 0 }), '2 categories, 80 items and 1 option group');
  assert.equal(countsWords({ items: 1 }), '1 item');
  assert.equal(countsWords(null), '');
});

test('every warning and error is one sentence with the item name in it', () => {
  assert.equal(warningSentence({ name: 'Bacon roll', message: 'Deliveroo needs calories and servings for Bacon roll.' }), 'Deliveroo needs calories and servings for Bacon roll.');
  assert.equal(warningSentence({ name: 'Bacon roll', message: 'Needs a picture.' }), 'Bacon roll: Needs a picture.');
  assert.equal(warningSentence({ message: 'Deliveroo needs a hero picture for the store, set in UrbanPiper.' }), 'Deliveroo needs a hero picture for the store, set in UrbanPiper.');
  assert.equal(errorSentence({ entity: 'item', ref: 'i1', name: 'Latte', message: 'The price must be 0 or more.' }), 'Latte: The price must be 0 or more.');
  assert.equal(errorSentence({ entity: 'option', ref: 'o9', message: 'Bad title.' }), 'Option o9: Bad title.');
  assert.equal(errorSentence({}), 'UrbanPiper refused it.');
  const many = Array.from({ length: 35 }, (_, i) => ({ name: `Item ${i}`, message: 'x' }));
  const { lines, more } = sentenceList([...many, many[0]], warningSentence);
  assert.equal(lines.length, 30);
  assert.equal(more, 5, 'deduped, then cut with "and N more"');

  // The Stage 2 menu builder's own warnings all name their item, so the card can show them as they are.
  const { warnings } = buildUpMenu(menuInput(), { scope: 'master', platforms: ['deliveroo', 'ubereats', 'justeat'] });
  assert.ok(warnings.length > 0, 'the fixture menu raises some');
  for (const w of warnings) {
    const s = warningSentence(w);
    assert.ok(s.length > 0);
    assert.doesNotMatch(s, NO_DASH);
    if (w.name) assert.ok(s.includes(w.name), s);
  }
});

test('store details: form in and out, problems as sentences', () => {
  const t = timingsToForm([{ day: 'monday', slots: [{ start_time: '11:00:00', end_time: '22:00:00' }] }, { day: 'friday', slots: [{ start: '9:30', end: '23:00' }] }]);
  assert.equal(t.length, 7);
  assert.deepEqual(t[0], { day: 'monday', slots: [{ start: '11:00', end: '22:00' }] });
  assert.deepEqual(t[4], { day: 'friday', slots: [{ start: '09:30', end: '23:00' }] });
  assert.deepEqual(t[6], { day: 'sunday', slots: [] });
  assert.deepEqual(timingsFromForm(t), [{ day: 'monday', slots: [{ start: '11:00', end: '22:00' }] }, { day: 'friday', slots: [{ start: '09:30', end: '23:00' }] }]);
  assert.deepEqual(copyMondayToAll(t).map((d) => d.slots.length), [1, 1, 1, 1, 1, 1, 1]);
  assert.deepEqual(DAYS.map(([d]) => d), ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']);

  const f = storeFormFrom({ store: { name: 'Site', city: 'Town', min_pickup_minutes: 15 } }, 'US');
  assert.deepEqual(f.platforms, ['doordash', 'ubereats', 'grubhub'], 'nothing saved yet: the country picks');
  assert.equal(f.min_pickup_minutes, 15);
  assert.deepEqual(storeFormProblems({ ...f, timings: copyMondayToAll(timingsToForm([{ day: 'monday', slots: [{ start: '11:00', end: '22:00' }] }])) }), []);
  assert.deepEqual(storeFormProblems({ ...f, name: '', city: ' ', platforms: [] }), ['Type the site name.', 'Type the town or city.', 'Pick at least one delivery app.']);
  assert.deepEqual(storeFormProblems({ ...f, timings: timingsToForm([]) }), ['Just Eat and Uber Eats need opening times.']);
  assert.match(storeFormProblems({ ...f, timings: [{ day: 'monday', slots: [{ start: '22:00', end: '02:00' }] }] })[0], /^Monday closes before it opens/);
  assert.deepEqual(storeFormProblems({ ...f, platforms: ['doordash'], min_pickup_minutes: 'abc', timings: [] }), ['Pickup minutes must be a number.']);

  const body = storeBodyFrom({ ...f, name: ' Site ', min_delivery_minutes: '', timings: t, platforms: ['doordash', 'doordash'] });
  assert.deepEqual(Object.keys(body), ['name', 'address', 'city', 'zip', 'phone', 'email', 'timings', 'platforms', 'min_pickup_minutes']);
  assert.equal(body.name, 'Site');
  assert.deepEqual(body.platforms, ['doordash']);
  for (const p of [...storeFormProblems({}), 'x']) assert.doesNotMatch(p, NO_DASH);
});

test('connect: the business id is needed, the key pair is both or neither', () => {
  assert.equal(connectProblem({ biz_id: '' }), 'Type your UrbanPiper business id.');
  assert.equal(connectProblem({ biz_id: '1', api_username: 'u' }), 'Type both the API user and the API key, or leave both empty.');
  assert.equal(connectProblem({ biz_id: '1' }), null, 'ServOS holds the key');
  assert.match(connectProblem({ biz_id: '1' }, { configured: false }), /no UrbanPiper key yet/);
  assert.equal(connectProblem({ biz_id: '1', api_username: 'u', api_key: 'k' }, { configured: false }), null);
});

test('settings: tablet or ServOS per app, prep minutes', () => {
  assert.deepEqual(acceptsFor({}, ['deliveroo', 'ubereats', 'justeat']), { deliveroo: true, ubereats: false, justeat: true });
  assert.deepEqual(acceptsFor({ platform_accepts: { deliveroo: false } }, ['deliveroo', 'doordash']), { deliveroo: true, doordash: false }, 'Deliveroo is always on its tablet (round 3)');
  assert.deepEqual(settingsPlatforms({ store: { platforms: ['deliveroo'] }, platforms: [{ code: 'ubereats' }] }, 'GB'), ['deliveroo', 'ubereats']);
  assert.deepEqual(settingsPlatforms({}, 'US'), ['doordash', 'ubereats', 'grubhub']);
  assert.equal(prepMinutesProblem('20'), null);
  assert.equal(prepMinutesProblem(''), 'Type the prep time in minutes.');
  assert.equal(prepMinutesProblem('0'), 'Prep time must be between 1 and 180 minutes.');
});

test('menu refs CSV: every category, item, size, option group and option, quoted', () => {
  const { csv, count } = refsCsv({
    categories: [{ id: 'c1', label: 'Hot "drinks"' }],
    items: [{ id: 'i1', name: 'Latte' }, { id: 'i2', name: 'Large', parent_id: 'i1' }, { id: 'i3', name: 'Gone', archived: true }],
    groups: [{ id: 'g1', name: 'Milk', options: [{ id: 'o1', name: 'Oat', itemId: 'i9' }, { id: 'o2', name: 'Soy' }] }],
  });
  assert.equal(count, 6);
  assert.deepEqual(csv.split('\n'), [
    '"Type","Name","UrbanPiper ref"',
    '"Category","Hot ""drinks""","c1"',
    '"Item","Latte","i1"',
    '"Size","Large","i2"',
    '"Option group","Milk","g1"',
    '"Option","Oat","i9"',
    '"Option","Soy","o2"',
  ]);
});

test('times in words', () => {
  const now = new Date(2026, 11, 17, 15, 0).getTime();
  assert.equal(whenWords(null, now), 'never');
  assert.equal(whenWords('nonsense', now), 'never');
  assert.match(whenWords(new Date(2026, 11, 17, 14, 2).toISOString(), now, 'en-GB'), /^today at 14:02$/);
  assert.match(whenWords(new Date(2026, 11, 15, 9, 0).toISOString(), now, 'en-GB'), /^Tuesday at 09:00$/);
  assert.match(whenWords(new Date(2026, 10, 3, 9, 0).toISOString(), now, 'en-GB'), /^3 Nov at 09:00$/);
});

// ── the card and the page (text pins) ────────────────────────────────────────

test('page: the UrbanPiper card heads the 3rd Party orders page (HubRise is gone); the header talks about delivery apps', () => {
  const page = read('src/backoffice/sections/DeliveryApps.jsx');
  const card = page.indexOf('<UrbanPiperCard locationId={locId}');
  assert.ok(card > 0, 'the card is on the page');
  assert.ok(!page.includes('<div style={S.h2}>Connection</div>'), 'no HubRise connection card');
  assert.ok(page.includes("import UrbanPiperCard from './UrbanPiperCard';"));
  assert.ok(page.includes('3rd Party orders</h1>'));
  assert.ok(page.includes("'Take Deliveroo, Uber Eats and Just Eat orders straight into the Orders Hub"));
  assert.ok(page.includes("'Take DoorDash, Uber Eats and Grubhub orders straight into the Orders Hub"));
  assert.doesNotMatch(page, /3rd Party orders \u2014 HubRise/);
  assert.ok(read('src/backoffice/BackOfficeApp.jsx').includes("{section === 'hubrise'    && <DeliveryApps />}"), 'section key kept');
});

test('card: sets the POS flags after status, has every section, and follows the house rules', () => {
  const src = read('src/backoffice/sections/UrbanPiperCard.jsx');
  for (const s of [
    'setUrbanpiperConnected(locationId, !!s.connected);',
    'setUrbanpiperAutoReceipt(locationId, s.policy?.auto_print_receipt !== false);',
    'setUrbanpiperDefaultPrep(locationId, s.policy?.default_prep_minutes);',
    'setUrbanpiperPaused(locationId, s.paused || null);',
    "['apps', 'Delivery apps'], ['store', 'Store details'], ['menu', 'Menu and stock'], ['pause', 'Pause orders'], ['settings', 'Settings']",
    'urbanpiperConnect(locationId, f)', 'urbanpiperSaveStore(locationId, storeBodyFrom(f))', 'urbanpiperPreviewMenu(locationId)',
    'urbanpiperSendMenu(locationId)', 'urbanpiperResyncStock(locationId)', 'urbanpiperPause(locationId, { minutes, platforms: picked })',
    'urbanpiperResume(locationId)', 'urbanpiperDisconnect(locationId)', 'urbanpiperRegisterWebhooks(locationId)',
    '<Lines list={menu.errors} toSentence={errorSentence} tone="bad" />',
    'Save and send', 'Send menu', 'Resync stock', 'Download menu refs', 'Disconnect', 'Keep connected',
    'Which categories contain alcohol?', 'urbanpiperSetPolicy(locationId, { alcohol_category_ids: picked })',
    'urbanpiperSetPolicy(locationId, { auto_menu: e.target.checked })', 'Send the menu to the delivery apps by itself when it changes',
    'const { others, alcoholItems } = splitAlcoholWarnings(warnings);', '{keyWords(status.own_key)}',
    '<Lines list={status.stock?.errors} toSentence={stockErrorSentence} tone="bad" />',
    "(r) => (r?.skipped ? { kind: 'warn', text: r.skipped } : 'Stock sent to UrbanPiper.')",
  ]) assert.ok(src.includes(s), s);
  // Words on screen: JSX text and string literals.
  const words = (src.match(/'[^'\n]*'|`[^`\n]*`|>[^<>{}\n]+</g) || []).join(' ');
  assert.doesNotMatch(words, NO_DASH, 'no em or en dashes');
  assert.doesNotMatch(words, /\btill\b|\btick\b/i);
  assert.doesNotMatch(src, /…/, 'no ellipsis characters');
  // 15px floor for anything to read.
  for (const m of src.matchAll(/fontSize:\s*(\d+)/g)) assert.ok(Number(m[1]) >= 15, `fontSize ${m[1]}`);
  for (const m of src.matchAll(/font-size:(\d+)px/g)) assert.ok(Number(m[1]) >= 15, `font-size ${m[1]}`);
  // Buttons come from the kit (48px, 44px small) or carry 48px in the page CSS.
  assert.ok(src.includes("import { svBtn, svBtnGo, svBtnSmall, svField, svLabel } from '../kit/svKit.js';"));
  assert.ok(src.includes('.upc-tab{min-height:48px'));
  const model = read('src/backoffice/sections/urbanpiperCardModel.js');
  const modelWords = (model.match(/'[^'\n]*'|`[^`\n]*`/g) || []).join(' ');
  assert.doesNotMatch(modelWords, NO_DASH);
  assert.doesNotMatch(modelWords, /\btill\b|\btick\b/i);
});

test('round 2: refs CSV from what was last sent (menu_refs), auto accept per app, flush behind a confirm', () => {
  const { csv, count } = refsCsvFromRows([
    { kind: 'category', name: 'Hot "drinks"', ref: 'c1', local_id: 'c1' },
    { kind: 'item', name: 'Latte', ref: 'msm-i1', local_id: 'i1' },
    { kind: 'option', name: 'Oat', ref: 'g1~o1', local_id: 'o1' },
    { kind: 'option_group', name: 'Milk', ref: 'g1' },
    { kind: 'item', name: 'No ref' },
  ]);
  assert.equal(count, 4);
  assert.deepEqual(csv.split('\n'), [
    '"Type","Name","UrbanPiper ref","ServOS id"',
    '"Category","Hot ""drinks""","c1","c1"',
    '"Item","Latte","msm-i1","i1"',
    '"Option","Oat","g1~o1","o1"',
    '"Option group","Milk","g1",""',
  ]);
  assert.deepEqual(autoAcceptFor({ auto_accept: { ubereats: true, doordash: false } }, ['ubereats', 'doordash', 'grubhub']), { ubereats: true, doordash: false, grubhub: false });
  assert.deepEqual(autoAcceptFor({}, ['ubereats']), { ubereats: false }, 'off unless switched on');
  const src = read('src/backoffice/sections/UrbanPiperCard.jsx');
  for (const s of [
    'const r = await urbanpiperMenuRefs(locationId);',
    'if (Array.isArray(r?.rows) && r.rows.length) built = refsCsvFromRows(r.rows);',
    'onClick={() => setConfirmFlush(true)}>Replace the whole menu</button>',
    'urbanpiperSendMenu(locationId, { flush: true })',
    'urbanpiperSetPolicy(locationId, { auto_accept: { ...autoAccept, [code]: e.target.checked } })',
    '{!isTabletOnly(code) && accepts[code] === false && (',
  ]) assert.ok(src.includes(s), s);
});

test('round 3: Deliveroo and Just Eat are always on their tablet, with the reason; the country apps; Collection or Pickup words; the pill words', () => {
  assert.equal(isTabletOnly('deliveroo'), true);
  assert.equal(isTabletOnly('JustEat'), true);
  assert.equal(isTabletOnly('ubereats'), false);
  assert.equal(tabletOnlyReason('deliveroo'), 'Deliveroo does not take Accept or Reject from the POS, so Deliveroo orders are accepted on the Deliveroo tablet.');
  assert.doesNotMatch(tabletOnlyReason('justeat'), NO_DASH);
  assert.deepEqual(acceptsFor({ platform_accepts: { justeat: false, ubereats: true } }, ['justeat', 'ubereats']), { justeat: true, ubereats: true });
  assert.deepEqual(storePlatformChoices('GB', ['deliveroo']), ['deliveroo', 'ubereats', 'justeat']);
  assert.deepEqual(storePlatformChoices('US', []), ['doordash', 'ubereats', 'grubhub']);
  assert.deepEqual(storePlatformChoices('US', ['deliveroo']), ['doordash', 'ubereats', 'grubhub', 'deliveroo'], 'one already picked stays visible');
  const src = read('src/backoffice/sections/UrbanPiperCard.jsx');
  for (const s of [
    '{isTabletOnly(code) ? (',
    '<span style={S.pill(\'good\')}>On the {name} tablet</span>',
    '{tabletOnlyReason(code)}',
    '{!isTabletOnly(code) && accepts[code] === false && (',
    "{storePlatformChoices(country, f.platforms).map((code) => (",
    "{venueWord('Collection', { country })} ready in (minutes)",
    'A new delivery app reads &quot;Waiting for UrbanPiper to link it&quot; until UrbanPiper links it to your listing.',
  ]) assert.ok(src.includes(s), s);
  assert.ok(!src.includes('Pickup ready in (minutes)'));
});

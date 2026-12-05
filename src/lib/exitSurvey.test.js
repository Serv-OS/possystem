// 5.12.220: exit surveys (HR feedback, 5 Dec 2026). Rules in supabase/functions/_shared/exitSurvey.js.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  cleanAnswers, reasonWords, exitSurveyCfg, parseEmails, badEmails, answerRecipients, canReadAnswers,
  surveyState, exitSummary, inviteMessages, answersEmail, EXIT_REASONS,
} from '../../supabase/functions/_shared/exitSurvey.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');

describe('answers', () => {
  it('the reason is the only required answer', () => {
    assert.equal(cleanAnswers({}).ok, false);
    assert.equal(cleanAnswers({ reason: 'made-up' }).ok, false);
    const r = cleanAnswers({ reason: 'pay' });
    assert.equal(r.ok, true);
    assert.deepEqual(r.answers, { reason: 'pay', ratings: {}, better: '', anythingElse: '' });
  });
  it('keeps good ratings and choices, drops bad ones, trims and caps text', () => {
    const r = cleanAnswers({ reason: 'other', reasonOther: '  moving abroad ', ratings: { overall: 4, management: 9, training: '2', team: 2.5, bogus: 5 }, wouldReturn: 'yes', recommend: 'perhaps', better: 'x'.repeat(5000), anythingElse: 'ok\u0007' });
    assert.equal(r.answers.reasonOther, 'moving abroad');
    assert.deepEqual(r.answers.ratings, { overall: 4, training: 2 });
    assert.equal(r.answers.wouldReturn, 'yes');
    assert.equal(r.answers.recommend, undefined);
    assert.equal(r.answers.better.length, 2000);
    assert.equal(r.answers.anythingElse, 'ok');
  });
  it('reason words', () => {
    assert.equal(reasonWords({ reason: 'other', reasonOther: 'moving abroad' }), 'Something else: moving abroad');
    assert.equal(reasonWords({ reason: 'pay' }), 'Pay');
    assert.equal(reasonWords({}), 'Not given');
  });
});

describe('settings', () => {
  it('defaults: on, managers off, no extra emails', () => {
    assert.deepEqual(exitSurveyCfg(null), { enabled: true, managersGet: false, extraEmails: [] });
    assert.deepEqual(exitSurveyCfg({ exitSurvey: { enabled: false, managersGet: true, extraEmails: 'A@x.com; bad, b@y.co.uk a@x.com' } }), { enabled: false, managersGet: true, extraEmails: ['a@x.com', 'b@y.co.uk'] });
  });
  it('emails', () => {
    assert.deepEqual(parseEmails(['x@y.com', 'nope', 'X@Y.com']), ['x@y.com']);
    assert.deepEqual(badEmails('a@b.com, nope, c@d'), ['nope', 'c@d']);
    assert.equal(parseEmails(Array.from({ length: 15 }, (_, i) => `p${i}@x.com`)).length, 10);
  });
});

describe('who gets and reads the answers', () => {
  const people = [
    { email: 'Owner@x.com', role: 'owner' }, { email: 'mgr@x.com', role: 'manager' },
    { email: 'support@servos.app', role: 'super_admin' }, { email: 'owner@x.com', role: 'owner' }, { email: '', role: 'owner' },
  ];
  it('owners always, managers only when ticked, ServOS support never, extras added once', () => {
    assert.deepEqual(answerRecipients(people, { managersGet: false, extraEmails: ['hr@x.com', 'owner@x.com'] }), ['owner@x.com', 'hr@x.com']);
    assert.deepEqual(answerRecipients(people, { managersGet: true, extraEmails: [] }), ['owner@x.com', 'mgr@x.com']);
  });
  it('reading in Back Office follows the same rule', () => {
    assert.equal(canReadAnswers('owner', { managersGet: false }), true);
    assert.equal(canReadAnswers('manager', { managersGet: false }), false);
    assert.equal(canReadAnswers('manager', { managersGet: true }), true);
    assert.equal(canReadAnswers('staff', { managersGet: true }), false);
  });
});

describe('state and summary', () => {
  const now = Date.parse('2026-12-10T12:00:00Z');
  it('state', () => {
    assert.equal(surveyState(null), 'none');
    assert.equal(surveyState({ completed_at: '2026-12-01' }, now), 'answered');
    assert.equal(surveyState({ expires_at: '2026-12-09T00:00:00Z' }, now), 'expired');
    assert.equal(surveyState({ expires_at: '2027-01-09T00:00:00Z' }, now), 'sent');
  });
  it('summary counts reasons, averages ratings, counts yes / maybe / no', () => {
    const s = exitSummary([
      { completed_at: 'x', answers: { reason: 'pay', ratings: { overall: 4, management: 2 }, wouldReturn: 'yes', recommend: 'no' } },
      { completed_at: 'x', answers: { reason: 'pay', ratings: { overall: 3 }, wouldReturn: 'maybe' } },
      { completed_at: 'x', answers: { reason: 'management', ratings: {} } },
      { completed_at: null, answers: null },
    ]);
    assert.equal(s.sent, 4); assert.equal(s.answered, 3); assert.equal(s.responseRate, 0.75);
    assert.deepEqual(s.reasons.map((r) => [r.key, r.count]), [['pay', 2], ['management', 1]]);
    assert.deepEqual(s.ratings, { overall: 3.5, management: 2, training: null, team: null });
    assert.deepEqual(s.wouldReturn, { yes: 1, maybe: 1, no: 0 });
    assert.deepEqual(s.recommend, { yes: 0, maybe: 0, no: 1 });
    assert.equal(exitSummary([]).responseRate, null);
  });
});

describe('messages', () => {
  it('the invite names the venue, carries the link, and escapes HTML', () => {
    const m = inviteMessages({ name: 'Sam <b>Lee</b>', venueName: 'Cafe & Co', url: 'https://app.serv-os.app/exit/abc' });
    assert.ok(m.sms.includes('https://app.serv-os.app/exit/abc'));
    assert.ok(m.sms.startsWith('Cafe & Co:'));
    assert.ok(m.html.includes('Cafe &amp; Co'));
    assert.ok(!m.html.includes('<b>Lee'));
    assert.ok(m.sms.length < 160 + 60);
  });
  it('the answers email lists every answer and escapes what the leaver typed', () => {
    const m = answersEmail({ name: 'Sam Lee', venueName: 'Cafe', leftOn: '4 Dec 2026', answers: { reason: 'pay', ratings: { overall: 2 }, better: '<script>x</script>' }, boUrl: 'https://app.serv-os.app' });
    assert.equal(m.subject, 'Exit survey: Sam Lee (Cafe)');
    assert.ok(m.text.includes('Main reason: Pay'));
    assert.ok(m.text.includes('Working here overall: 2 out of 5'));
    assert.ok(m.html.includes('&lt;script&gt;'));
    assert.ok(!m.html.includes('<script>'));
  });
  it('13 reasons, keys unique', () => {
    assert.equal(new Set(EXIT_REASONS.map((r) => r.key)).size, EXIT_REASONS.length);
  });
});

describe('wiring', () => {
  it('the server: public get/submit by hashed token, send and list need a site manager', () => {
    const fn = read('../../supabase/functions/workforce-exit/index.ts');
    assert.match(fn, /\.eq\('token_hash', await sha256\(token\)\)/);
    assert.match(fn, /\.is\('completed_at', null\)\.select\('id'\)\.maybeSingle\(\)/, 'answers are saved once');
    assert.match(fn, /if \(action === 'send'\)[\s\S]*?const who = await caller\(req, staff\.location_id\);\s*if \(!who\.ok\)/);
    assert.match(fn, /if \(action === 'list'\)[\s\S]*?const who = await caller\(req, locationId\);\s*if \(!who\.ok\)/);
    assert.match(fn, /answers: read \? \(r\.answers \|\| null\) : null/, 'answers only for logins allowed to read them');
    assert.match(fn, /if \(body\.auto && !cfg\.enabled\) return/);
  });
  it('the table is closed to browsers', () => {
    const sql = read('../../supabase/migrations/20270106a_OPS_wf_exit_surveys.sql');
    assert.match(sql, /enable row level security/);
    assert.match(sql, /revoke all on public\.wf_exit_surveys from anon, authenticated/);
    assert.doesNotMatch(sql, /create policy/i);
  });
  it('the public page route and Back Office pieces', () => {
    assert.match(read('../App.jsx'), /\/\^\\\/exit\\\/\(\[a-f0-9\]\{64\}\)\\\/\?\$\//);
    const wf = read('../backoffice/sections/Workforce.jsx');
    assert.match(wf, /if \(gone\) sendSurvey\(gone, \{ auto: true \}\);/);
    assert.match(wf, /'Exit survey', ''\]/);
    assert.match(read('../backoffice/sections/workforce/WfSettings.jsx'), /<ExitSurveySettingsCard /);
  });
});

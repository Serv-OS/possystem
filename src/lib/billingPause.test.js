// 5.12.218: billing lock parts 2 and 3, PAUSE and UNLOCK. Pause decision, master switch, trading day
// deferral, fail open, what stays open, the pay link, the SQL and where it is mounted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  cleanNotice, noticeText, pauseWords, moneyText, tradingStartOn, nextTradingStart, pauseStartsAt,
  stepSession, pauseView, tillOpenWhilePaused, openChecks, BO_OPEN_WHILE_PAUSED, MANAGER_OPEN_WHILE_PAUSED,
  PAUSED_POLL_MS, mposOpenWhilePaused,
} from './billingNotice.js';
import { billingPatch, payLink } from '../../supabase/functions/_shared/crmPlanSyncRules.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const LONDON = { timezone: 'Europe/London', businessDayStart: '06:00' };
const DENVER = { timezone: 'America/Denver', businessDayStart: '05:30' };
const PAY = 'https://posupject.vercel.app/i/0123456789abcdef0123456789abcdef';
const PAUSED = { overdue_since: '2026-11-20', days_overdue: 14, pause_in_days: 0, amount: 149, currency: 'GBP', paused: true, pay_url: PAY };
const at = (iso) => Date.parse(iso);

test('paused only when the database says exactly true and the days agree (master switch off = never)', () => {
  assert.equal(cleanNotice(PAUSED).paused, true);
  // master switch off: the database answers paused false, the warning still shows
  const off = cleanNotice({ ...PAUSED, paused: false });
  assert.equal(off.paused, false);
  assert.match(noticeText(off), /due to pause on this site today/);
  for (const bad of ['true', 1, null, undefined]) assert.equal(cleanNotice({ ...PAUSED, paused: bad }).paused, false, String(bad));
  assert.equal(cleanNotice({ ...PAUSED, days_overdue: 13, pause_in_days: 1 }).paused, false);
  assert.equal(cleanNotice({ ...PAUSED, pause_in_days: 2 }).paused, false);
  // fail open: no answer = nothing at all
  assert.equal(cleanNotice(null), null);
  assert.deepEqual(pauseView(null, null, Date.now()), { paused: false, waiting: false });
});

test('the pay link: https on the CRM own address only', () => {
  assert.equal(cleanNotice(PAUSED).pay_url, PAY);
  assert.equal(payLink('https://billing.serv-os.app/i/abc_DEF-123'), 'https://billing.serv-os.app/i/abc_DEF-123');
  for (const bad of ['http://posupject.vercel.app/i/x', 'https://evil.example/i/x', 'https://posupject.vercel.app.evil.example/i/x',
    'javascript:alert(1)', 'https://posupject.vercel.app/i/<script>', `https://posupject.vercel.app/i/${'a'.repeat(400)}`, null, 42]) {
    assert.equal(payLink(bad), null, String(bad));
    assert.equal(cleanNotice({ ...PAUSED, pay_url: bad }).pay_url, null);
  }
});

test('the words: tomorrow, the next trading day, paused, and the kitchen keeps working', () => {
  assert.match(noticeText({ days_overdue: 13, pause_in_days: 1 }), /ServOS pauses at the start of trading tomorrow\./);
  assert.match(noticeText({ days_overdue: 5, pause_in_days: 9 }), /ServOS pauses on this site in 9 days\./);
  assert.match(noticeText(PAUSED, { waiting: true }), /ServOS pauses at the start of the next trading day\./);
  assert.match(noticeText(PAUSED, { paused: true }), /^ServOS is paused on this site\. Your ServOS invoice is 14 days overdue\. An owner/);
  assert.match(noticeText(PAUSED, { paused: true, kitchen: true }), /Kitchen screens keep working\./);
  const w = pauseWords(PAUSED);
  assert.equal(w.title, 'ServOS is paused on this site');
  assert.equal(w.lead, 'Your ServOS invoice is 14 days overdue.');
  assert.equal(w.amount, '£149.00');
  assert.equal(w.payUrl, PAY);
  assert.equal(moneyText(349, 'USD'), '$349.00');
  assert.equal(moneyText(0, 'GBP'), '');
  for (const t of [noticeText(PAUSED, { paused: true, kitchen: true }), noticeText(PAUSED, { waiting: true }), ...Object.values(w).filter((x) => typeof x === 'string'),
    read('src/components/BillingPause.jsx').match(/>[^<>{}\n]{3,}</g).join(' ')]) {
    assert.doesNotMatch(t, /[–—]| - /, t);
    assert.doesNotMatch(t, /\btill\b/i, t);
  }
});

test('trading day start in the site own time', () => {
  assert.equal(new Date(tradingStartOn('2026-12-04', LONDON)).toISOString(), '2026-12-04T06:00:00.000Z');
  assert.equal(new Date(tradingStartOn('2026-07-04', LONDON)).toISOString(), '2026-07-04T05:00:00.000Z'); // summer time
  assert.equal(new Date(nextTradingStart(at('2026-12-04T10:00:00Z'), LONDON)).toISOString(), '2026-12-05T06:00:00.000Z');
  assert.equal(new Date(nextTradingStart(at('2026-12-04T02:00:00Z'), LONDON)).toISOString(), '2026-12-04T06:00:00.000Z');
  // 20:00 in Denver on 3 Dec: the next start is 05:30 Denver on 4 Dec
  assert.equal(new Date(nextTradingStart(at('2026-12-04T03:00:00Z'), DENVER)).toISOString(), '2026-12-04T12:30:00.000Z');
  assert.equal(new Date(pauseStartsAt(PAUSED, LONDON)).toISOString(), '2026-12-04T06:00:00.000Z');
  assert.equal(tradingStartOn('2026-12-04', null), null);
  assert.equal(tradingStartOn('2026-12-04', { timezone: 'Nowhere/Land', businessDayStart: '06:00' }), null);
  assert.equal(nextTradingStart(Date.now(), { timezone: 'Europe/London', businessDayStart: 'soon' }), null);
});

test('opened while paused: paused from the pause day trading start', () => {
  // app opened at 10:00 on the pause day: paused now
  const s = stepSession(null, PAUSED, at('2026-12-04T10:00:00Z'), LONDON);
  assert.deepEqual(pauseView(PAUSED, s, at('2026-12-04T10:00:00Z')), { paused: true, waiting: false });
  // app opened at 02:00 (a late bar still serving): waits for 06:00
  const early = stepSession(null, PAUSED, at('2026-12-04T02:00:00Z'), LONDON);
  assert.deepEqual(pauseView(PAUSED, early, at('2026-12-04T02:00:00Z')), { paused: false, waiting: true });
  assert.deepEqual(pauseView(PAUSED, early, at('2026-12-04T06:00:00Z')), { paused: true, waiting: false });
  // clock unknown: paused now (the database already said so)
  const noClock = stepSession(null, PAUSED, at('2026-12-04T02:00:00Z'), null);
  assert.equal(pauseView(PAUSED, noClock, at('2026-12-04T02:00:00Z')).paused, true);
});

test('never in the middle of service: a running screen waits for the next trading day start', () => {
  let s = stepSession(null, { ...PAUSED, paused: false, days_overdue: 13, pause_in_days: 1 }, at('2026-12-03T18:00:00Z'), LONDON);
  assert.deepEqual(s, { sawRunning: true, pauseFrom: null });
  // the database turns paused at midnight; this POS has been open all evening
  s = stepSession(s, PAUSED, at('2026-12-04T00:01:00Z'), LONDON);
  assert.equal(new Date(s.pauseFrom).toISOString(), '2026-12-04T06:00:00.000Z');
  assert.deepEqual(pauseView(PAUSED, s, at('2026-12-04T05:59:00Z')), { paused: false, waiting: true });
  // later answers keep the same moment
  assert.equal(stepSession(s, PAUSED, at('2026-12-04T03:00:00Z'), LONDON), s);
  assert.deepEqual(pauseView(PAUSED, s, at('2026-12-04T06:00:00Z')), { paused: true, waiting: false });
  // a screen running at 11:00 when the owner switches the pause on: waits for tomorrow 06:00
  const day = stepSession({ sawRunning: true, pauseFrom: null }, PAUSED, at('2026-12-04T11:00:00Z'), LONDON);
  assert.equal(new Date(day.pauseFrom).toISOString(), '2026-12-05T06:00:00.000Z');
  // clock unknown: never pauses until the app is opened again
  const blind = stepSession({ sawRunning: true, pauseFrom: null }, PAUSED, at('2026-12-04T11:00:00Z'), null);
  assert.equal(blind.pauseFrom, Infinity);
  assert.equal(pauseView(PAUSED, blind, at('2027-01-01T00:00:00Z')).paused, false);
});

test('unlock: paid = not paused on the very next answer', () => {
  const s = stepSession(null, PAUSED, at('2026-12-04T10:00:00Z'), LONDON);
  assert.equal(pauseView(PAUSED, s, at('2026-12-04T10:00:00Z')).paused, true);
  const after = stepSession(s, null, at('2026-12-04T10:01:00Z'), LONDON);
  assert.deepEqual(after, { sawRunning: true, pauseFrom: null });
  assert.deepEqual(pauseView(null, after, at('2026-12-04T10:01:00Z')), { paused: false, waiting: false });
  assert.equal(PAUSED_POLL_MS, 60000);
  const hook = read('src/lib/useBillingNotice.js');
  assert.match(hook, /const every = fast \? PAUSED_POLL_MS : CACHE_MS;/);
  assert.match(hook, /setThanked\(true\)/);
  assert.match(read('src/components/BillingNotice.jsx'), /Thanks, ServOS is running again\./);
});

test('POS: only what closes open checks stays open', () => {
  const tables = [{ id: 't1', label: '4', session: { items: [{}, {}] } }, { id: 't2', label: '5', session: { items: [] } }, { id: 't3', label: '6' }];
  const tabs = [{ id: 'b1', name: 'Sam', status: 'open', total: 12.5 }, { id: 'b2', name: 'Jo', status: 'closed' }];
  assert.equal(tillOpenWhilePaused({ surface: 'orders' }), true);
  assert.equal(tillOpenWhilePaused({ surface: 'pos', activeTableId: 't1', tables }), true);
  assert.equal(tillOpenWhilePaused({ surface: 'pos', activeTableId: 't2', tables }), false);
  assert.equal(tillOpenWhilePaused({ surface: 'pos', tables }), false);
  assert.equal(tillOpenWhilePaused({ surface: 'pos', walkInOrder: { items: [{}] } }), true);
  assert.equal(tillOpenWhilePaused({ surface: 'bar', activeTabId: 'b1', tabs }), true);
  assert.equal(tillOpenWhilePaused({ surface: 'bar', activeTabId: 'b2', tabs }), false);
  assert.equal(tillOpenWhilePaused({ surface: 'bar', tabs }), false);
  for (const s of ['tables', 'gift', 'ai', 'kds', undefined]) assert.equal(tillOpenWhilePaused({ surface: s, tables, tabs }), false, String(s));
  assert.deepEqual(openChecks({ tables, tabs }), [
    { kind: 'table', id: 't1', label: '4', count: 2 },
    { kind: 'tab', id: 'b1', label: 'Sam', total: 12.5 },
  ]);
  assert.deepEqual(openChecks(), []);
});

test('Back Office and manager app keep Billing and Reports open', () => {
  for (const s of ['billing', 'reports', 'eod']) assert.ok(BO_OPEN_WHILE_PAUSED.includes(s), s);
  assert.ok(!BO_OPEN_WHILE_PAUSED.includes('menu'));
  assert.ok(MANAGER_OPEN_WHILE_PAUSED.includes('reports'));
});

test('CRM sync: pay_url written only when sent, cleared when nothing is overdue', () => {
  const NOW = '2026-12-04T10:00:00.000Z';
  assert.equal(billingPatch({ overdue_since: '2026-11-20', overdue_amount: 10, pay_url: PAY }, NOW).billing_pay_url, PAY);
  assert.equal(billingPatch({ overdue_since: '2026-11-20', overdue_amount: 10, pay_url: 'https://evil.example/i/x' }, NOW).billing_pay_url, null);
  assert.equal(billingPatch({ overdue_since: null, overdue_amount: 0, pay_url: PAY }, NOW).billing_pay_url, null);
  assert.equal(billingPatch({ overdue_since: '2026-11-20', overdue_amount: 10, billing_exempt: true, pay_url: PAY }, NOW).billing_pay_url, null);
  // an older CRM that sends no pay_url leaves the column alone
  assert.ok(!('billing_pay_url' in billingPatch({ overdue_since: '2026-11-20', overdue_amount: 10 }, NOW)));
  // payments-admin carries on without the column until 20270105a is run
  const src = read('supabase/functions/payments-admin/index.ts');
  assert.match(src, /missingColumn\(upErr, \/billing_pay_url\/\)/);
  assert.match(src, /delete patch\.billing_pay_url/);
});

test('the SQL: switch off by default, paused respects it, pay link checked, same access check', () => {
  const sql = read('supabase/migrations/20270105a_OPS_billing_pause.sql');
  assert.match(sql, /add column if not exists billing_pay_url text/);
  assert.match(sql, /new\.billing_pay_url := old\.billing_pay_url/);
  assert.match(sql, /pause_enabled boolean not null default false/);
  assert.match(sql, /values \(1, false\) on conflict \(id\) do nothing/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on table public\.billing_lock_settings from public, anon, authenticated/);
  assert.match(sql, /'paused', v_on and v_days >= 14/);
  assert.match(sql, /v_on := coalesce\(v_on, false\)/);
  assert.match(sql, /public\.pos_can_access\(p_location_id\)/);
  assert.match(sql, /interval '3 days'/);
  assert.match(sql, /s\.plan is null or s\.plan = 'free'/);
  assert.match(sql, /billing_exempt/);
  assert.match(sql, /\^https:\/\/\(posupject/);
  // the switch is never turned on by the file itself
  for (const line of sql.split('\n')) {
    if (/set pause_enabled = true/.test(line)) assert.match(line, /^--/, line);
  }
  assert.doesNotMatch(sql, /raise exception '(?!no access)/);
});

test('mounted: POS, Back Office, manager app; never a customer screen; kitchen never paused', () => {
  const app = read('src/App.jsx');
  assert.equal((app.match(/<TillPauseGate/g) || []).length, 1);
  const gate = app.slice(app.indexOf('<TillPauseGate'), app.indexOf('</TillPauseGate>'));
  for (const s of ["surface==='pos'", "surface==='tables'", "surface==='bar'", "surface==='orders'"]) assert.ok(gate.includes(s), s);
  assert.ok(read('src/backoffice/BackOfficeApp.jsx').includes('open={BO_OPEN_WHILE_PAUSED.includes(section)}'));
  assert.ok(read('src/surfaces/ManagerSurface.jsx').includes('open={MANAGER_OPEN_WHILE_PAUSED.includes(active)}'));
  assert.doesNotMatch(read('src/surfaces/kds/KDSSurface.jsx'), /BillingPause|PauseGate/);
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.jsx?$/.test(f)) files.push(p); } };
  walk(new URL('../surfaces', import.meta.url).pathname);
  const users = files.filter((f) => /BillingPause|PauseGate/.test(readFileSync(f, 'utf8'))).map((f) => f.split('/src/')[1]).sort();
  assert.deepEqual(users, ['surfaces/MPOSSurface.jsx', 'surfaces/ManagerSurface.jsx']);
});

test('phone POS (MPOS): payments in progress, open table checks, Orders and Me stay open; nothing new starts', () => {
  const tables = [{ id: 't1', label: '4', session: { items: [{}] } }, { id: 't2', label: '5', session: { items: [] } }];
  for (const screen of ['tender', 'card', 'receipt', 'done', 'sentConfirm', 'history', 'queueDetail', 'orderDetail']) {
    assert.equal(mposOpenWhilePaused({ screen, tables }), true, screen);
  }
  for (const screen of ['newOrder', 'customerCapture', 'pickTable', 'covers', 'somethingNew']) {
    assert.equal(mposOpenWhilePaused({ screen, tableId: 't1', tables, walkInOrder: { items: [{}] } }), false, screen);
  }
  assert.equal(mposOpenWhilePaused({ screen: 'tableView', tableId: 't1', tables }), true);
  assert.equal(mposOpenWhilePaused({ screen: 'tableView', tableId: 't2', tables }), false);
  assert.equal(mposOpenWhilePaused({ screen: 'menu', activeTableId: 't1', tables }), true);
  assert.equal(mposOpenWhilePaused({ screen: 'menu', tables }), false);
  assert.equal(mposOpenWhilePaused({ screen: 'cart', tables, walkInOrder: { items: [{}] } }), true);
  assert.equal(mposOpenWhilePaused({ screen: 'tableView', tables, walkInOrder: { items: [{}] } }), false);
  assert.equal(mposOpenWhilePaused({ tab: 'orders' }), true);
  assert.equal(mposOpenWhilePaused({ tab: 'me' }), true);
  assert.equal(mposOpenWhilePaused({ tab: 'home' }), false);
  assert.equal(mposOpenWhilePaused({ tab: 'tables' }), false);
  const src = read('src/surfaces/MPOSSurface.jsx');
  assert.match(src, /<BillingNotice locationId=\{billLoc\} compact \/>/);
  assert.match(src, /!mposOpenWhilePaused\(/);
  assert.match(src, /tab !== 'me' && !billPaused/);
});

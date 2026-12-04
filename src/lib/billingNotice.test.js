// 5.12.217: billing lock part 1, WARNING ONLY. Rules, CRM sync decision, SQL and where it is mounted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cleanNotice, noticeWords, noticeText, cacheFresh, CACHE_MS } from './billingNotice.js';
import { billingPatch, billingEntries, billingDate, billingDays } from '../../supabase/functions/_shared/crmPlanSyncRules.js';
import { normalizeVenueCode } from '../../supabase/functions/_shared/boBillingRules.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const NOW = '2026-12-04T10:00:00.000Z';

test('the warning words, plain and calm', () => {
  const n = { overdue_since: '2026-12-01', days_overdue: 3, pause_in_days: 11, amount: 149, currency: 'GBP' };
  assert.equal(noticeText(n), 'Your ServOS invoice is 3 days overdue. ServOS pauses on this site in 11 days. An owner can pay in Back Office, Settings, Billing.');
  assert.equal(noticeText({ days_overdue: 1, pause_in_days: 13 }), 'Your ServOS invoice is 1 day overdue. ServOS pauses on this site in 13 days. An owner can pay in Back Office, Settings, Billing.');
  assert.match(noticeText({ days_overdue: 20, pause_in_days: 0 }), /due to pause on this site today\./);
  assert.equal(noticeWords(n).link, 'Billing');
});

test('no dashes and no "till" in anything staff see', () => {
  for (const d of [1, 3, 14, 30]) {
    const t = noticeText({ days_overdue: d, pause_in_days: Math.max(0, 14 - d) });
    assert.doesNotMatch(t, /[–—]| - /);
    assert.doesNotMatch(t, /\btill\b/i);
  }
});

test('fail open: anything odd is no warning', () => {
  for (const bad of [null, undefined, 'x', [], {}, { days_overdue: 0, pause_in_days: 14 }, { days_overdue: -2, pause_in_days: 3 },
    { days_overdue: 2.5, pause_in_days: 3 }, { days_overdue: 3, pause_in_days: 15 }, { days_overdue: 3, pause_in_days: -1 }, { days_overdue: '3', pause_in_days: null }]) {
    assert.equal(cleanNotice(bad), null, JSON.stringify(bad));
    assert.equal(noticeText(bad), '');
  }
  assert.deepEqual(cleanNotice({ days_overdue: 3, pause_in_days: 11, amount: 'x', currency: 'pounds' }),
    { overdue_since: null, days_overdue: 3, pause_in_days: 11, amount: null, currency: null, paused: false, pay_url: null });
});

test('a cached answer lasts 30 minutes', () => {
  assert.equal(cacheFresh({ at: 1000 }, 1000 + CACHE_MS - 1), true);
  assert.equal(cacheFresh({ at: 1000 }, 1000 + CACHE_MS), false);
  assert.equal(cacheFresh(null, 1), false);
});

test('days overdue and days to the pause (same sums as location_billing_notice)', () => {
  assert.deepEqual(billingDays('2026-12-01', '2026-12-04'), { days_overdue: 3, pause_in_days: 11 });
  assert.deepEqual(billingDays('2026-11-20', '2026-12-04'), { days_overdue: 14, pause_in_days: 0 });
  assert.deepEqual(billingDays('2026-11-01', '2026-12-04'), { days_overdue: 33, pause_in_days: 0 });
  assert.equal(billingDays('2026-12-04', '2026-12-04'), null);
  assert.equal(billingDays('2026-12-09', '2026-12-04'), null);
  assert.equal(billingDays('nope', '2026-12-04'), null);
  // across the clocks going back
  assert.deepEqual(billingDays('2026-10-20', '2026-10-30'), { days_overdue: 10, pause_in_days: 4 });
});

test('CRM sync: the billing columns written for one venue', () => {
  assert.deepEqual(billingPatch({ venue_code: 'SV-1', overdue_since: '2026-11-20', overdue_amount: 149.004, billing_currency: 'gbp', billing_exempt: false }, NOW), {
    billing_overdue_since: '2026-11-20', billing_overdue_amount: 149, billing_currency: 'GBP', billing_exempt: false, billing_checked_at: NOW,
  });
  // nothing overdue clears the warning and still stamps the check
  assert.deepEqual(billingPatch({ overdue_since: null, overdue_amount: 0, billing_exempt: false }, NOW), {
    billing_overdue_since: null, billing_overdue_amount: null, billing_currency: null, billing_exempt: false, billing_checked_at: NOW,
  });
  // free of charge is never overdue
  assert.equal(billingPatch({ overdue_since: '2026-11-20', overdue_amount: 10, billing_exempt: true }, NOW).billing_overdue_since, null);
  assert.equal(billingPatch({ overdue_since: '2026-11-20', overdue_amount: 10, billing_exempt: true }, NOW).billing_exempt, true);
  // a bad date is no date
  assert.equal(billingPatch({ overdue_since: '2026-02-30' }, NOW).billing_overdue_since, null);
  assert.equal(billingDate('2026-02-28'), '2026-02-28');
  // an older CRM that sends no billing fields writes nothing
  assert.equal(billingPatch({ venue_code: 'SV-1', plan: 'growth', currency: 'GBP' }, NOW), null);
  assert.equal(billingPatch(null, NOW), null);
});

test('CRM sync: plan entries and the billing only list, one per venue, plan entry first', () => {
  const m = billingEntries(
    [{ venue_code: 'sv-1012', plan: 'growth', overdue_since: '2026-11-01' }, { venue_code: 'SV-1013', plan: 'scale' }],
    [{ venue_code: 'SV-1012', overdue_since: null }, { venue_code: 'SV-1014', overdue_since: '2026-11-10', billing_exempt: false }, { venue_code: '', overdue_since: '2026-11-10' }],
    normalizeVenueCode,
  );
  assert.deepEqual([...m.keys()], ['SV-1012', 'SV-1014']);
  assert.equal(m.get('SV-1012').overdue_since, '2026-11-01');
  assert.equal(billingEntries(undefined, undefined, normalizeVenueCode).size, 0);
});

test('payments-admin: billing writes are apart from the plan and never count as billed', () => {
  const src = read('supabase/functions/payments-admin/index.ts');
  const fn = src.slice(src.indexOf('async function crmPlanSync'), src.indexOf('async function crmCardFigures'));
  // the billed set (fees to 0 for the rest) is still built from the plan venues only
  assert.match(fn, /const billed = new Set\(entries\.map/);
  assert.ok(!/body\.billing[^\n]*billed/.test(fn));
  assert.match(fn, /writeBilling\(billingEntries\(body\.venues, body\.billing, normalizeVenueCode\), byCode\)/);
  assert.match(fn, /42703/);
});

test('the SQL: columns, guard, notice function, fail open and grants', () => {
  const sql = read('supabase/migrations/20270104a_OPS_billing_warning.sql');
  for (const c of ['billing_overdue_since date', 'billing_overdue_amount numeric', 'billing_currency text', 'billing_exempt boolean', 'billing_checked_at timestamptz']) {
    assert.ok(sql.includes(`add column if not exists ${c}`), c);
  }
  assert.match(sql, /create or replace function public\.location_billing_notice\(p_location_id uuid\)/);
  assert.match(sql, /security definer set search_path = public/);
  assert.match(sql, /public\.pos_can_access\(p_location_id\)/);
  assert.match(sql, /s\.plan is null or s\.plan = 'free'/);
  assert.match(sql, /billing_exempt/);
  assert.match(sql, /interval '3 days'/);
  assert.match(sql, /v_demo/);
  assert.match(sql, /greatest\(0, 14 - v_days\)/);
  assert.match(sql, /revoke all on function public\.location_billing_notice\(uuid\) from public, anon;/);
  assert.match(sql, /grant execute on function public\.location_billing_notice\(uuid\) to authenticated, service_role;/);
  assert.match(sql, /drop trigger if exists subscriptions_billing_guard/);
  // warning only: nothing in this file blocks anything
  assert.doesNotMatch(sql, /raise exception '(?!no access)/);
});

test('mounted on staff screens only', () => {
  const app = read('src/App.jsx');
  assert.ok(app.includes('<BillingNotice locationId={pairedDevice?.locationId || null} compact />'));
  const shell = app.slice(app.indexOf('<ShiftBar version={VERSION}'), app.indexOf('// Kiosk card problems park over EVERY staff body'));
  assert.ok(shell.includes('<BillingNotice'), 'till shell');
  assert.ok(app.includes('<KDSSurface billingNotice />'), 'paired kitchen screen');
  assert.equal((app.match(/<BillingNotice/g) || []).length, 1);
  assert.ok(read('src/surfaces/kds/KDSSurface.jsx').includes('{billingNotice && live && <BillingNotice locationId={locationId} kitchen />}'));
  assert.ok(read('src/backoffice/BackOfficeApp.jsx').includes("onOpenBilling={canOpen('billing') ? () => setSection('billing') : null}"));
  assert.ok(read('src/surfaces/ManagerSurface.jsx').includes('<BillingNotice locationId={ctx.loc}'));
  // never on a customer screen
  const files = [];
  const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (/\.jsx?$/.test(f)) files.push(p); } };
  walk(new URL('../surfaces', import.meta.url).pathname);
  const users = files.filter((f) => readFileSync(f, 'utf8').includes('BillingNotice')).map((f) => f.split('/src/')[1]).sort();
  assert.deepEqual(users, ['surfaces/MPOSSurface.jsx', 'surfaces/ManagerSurface.jsx', 'surfaces/kds/KDSSurface.jsx']);
});

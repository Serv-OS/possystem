// 5.12.149: payroll shared core part 3, the tip ledger.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasPg, startPg } from './marketingPgHarness.js';
import { tipLedger, sellerIndex, checkTipsByKind, refundTipMinor, cleanTipPayout } from '../../supabase/functions/_shared/tipLedger.js';

const W = { fromMs: Date.parse('2026-12-01T00:00:00Z'), toMs: Date.parse('2026-12-16T00:00:00Z') };
const staff = [
  { id: 'sam', name: 'Sam Lee', pos_user_id: 'pos-sam' },
  { id: 'jo', name: 'Jo Hart', pos_user_id: 'pos-jo' },
  { id: 'jay1', name: 'Jay Smith' }, { id: 'jay2', name: 'Jay Brown' },
];
const sellerOf = sellerIndex(staff);
const chk = (id, who, tip, tenders, extra = {}) => ({ id, staff_id: who, server: null, tip, total: tenders.reduce((s, t) => s + t.amount + (t.tip || 0), 0), subtotal: 0, status: 'closed', closed_at: '2026-12-05T19:00:00Z', tenders, refunds: [], ...extra });

test('who sold it: POS user, full name, a first name only one person has', () => {
  assert.equal(sellerOf({ staff_id: 'pos-jo' }), 'jo');
  assert.equal(sellerOf({ server: 'sam lee' }), 'sam');
  assert.equal(sellerOf({ server: 'Sam' }), 'sam');
  assert.equal(sellerOf({ server: 'Jay' }), null, 'two people called Jay');
});

test('tips by tender kind, and an older check with no split', () => {
  assert.deepEqual(checkTipsByKind(chk('a', 'pos-sam', 7, [{ method: 'card', amount: 30, tip: 5 }, { method: 'cash', amount: 10, tip: 2 }])), { card: 500, cash: 200, other: 0 });
  assert.deepEqual(checkTipsByKind({ tip: 4, total: 24, tenders: [{ method: 'cash', amount: 24 }] }), { card: 0, cash: 400, other: 0 });
  assert.deepEqual(checkTipsByKind({ tip: 4, total: 24, tenders: [{ method: 'card', amount: 24 }] }), { card: 400, cash: 0, other: 0 });
});

test('the six numbers: refunds come off, cash paid out comes off what payroll pays, declared cash is memo', () => {
  const a = chk('a', 'pos-sam', 10, [{ method: 'card', amount: 50, tip: 10 }]);
  const b = chk('b', 'pos-sam', 6, [{ method: 'card', amount: 30, tip: 6 }], {
    refunds: [{ id: 'r1', amount: 36, tipAmount: 6, isFullRefund: true, timestamp: '2026-12-06T10:00:00Z', tenderMethod: 'card' }],
  });
  const c = chk('c', 'pos-jo', 4, [{ method: 'cash', amount: 20, tip: 4 }]);
  const lost = chk('d', 'pos-nobody', 3, [{ method: 'card', amount: 10, tip: 3 }]);
  const roleAt = (id) => (id === 'sam' ? 'server' : 'bartender');
  const L = tipLedger({
    saleRows: [a, b, c, lost], refundRows: [b], window: W, sellerOf, directShare: 1, roleAt,
    tronc: { jo: 12.5 }, declared: { sam: 20 }, payouts: [{ staff_id: 'sam', amount: 4 }, { staff_id: 'jo', amount: 30 }],
  });
  const s = L.lines.sam;
  assert.equal(s.recorded, 16);
  assert.equal(s.refunded, 6);
  assert.equal(s.net, 10);
  assert.equal(s.direct, 10);
  assert.equal(s.paidCash, 4);
  assert.equal(s.onPayroll, 6);
  assert.equal(s.declaredCash, 20);
  assert.deepEqual(s.byRole, { server: 10 });
  const j = L.lines.jo;
  assert.equal(j.cash, 4);
  assert.equal(j.direct + j.tronc, 16.5);
  assert.equal(j.onPayroll, 0);
  assert.equal(j.overPaid, 13.5);
  assert.deepEqual(L.flags, [{ staffId: 'jo', code: 'paid_out_more_than_owed', amount: 13.5 }]);
  assert.equal(L.unattributed, 3);
  assert.equal(L.totals.onPayroll, 6);
});

test('hybrid share, and a refund outside the period is left for its own period', () => {
  const a = chk('a', 'pos-sam', 10, [{ method: 'card', amount: 50, tip: 10 }], {
    refunds: [{ id: 'r', amount: 12, tipAmount: 2, timestamp: '2026-12-20T10:00:00Z', tenderMethod: 'card' }],
  });
  const L = tipLedger({ saleRows: [a], refundRows: [a], window: W, sellerOf, directShare: 0.6 });
  assert.equal(L.lines.sam.refunded, 0);
  assert.equal(L.lines.sam.direct, 6);
  assert.equal(refundTipMinor({ amount: 12, tipAmount: 2, tenderMethod: 'card' }, a), 200);
  assert.equal(refundTipMinor({ amount: 12, tipAmount: 2, failed: true }, a), 0);
});

test('a tip payout is checked before it is saved', () => {
  assert.deepEqual(cleanTipPayout({ staffId: 'sam', amount: '$24.50', date: '2026-12-05', note: ' end of night ' }).payout, { staffId: 'sam', amount: 24.5, date: '2026-12-05', note: 'end of night' });
  assert.match(cleanTipPayout({ amount: '5', date: '2026-12-05' }).error, /who/);
  assert.match(cleanTipPayout({ staffId: 'sam', amount: '0', date: '2026-12-05' }).error, /amount/);
  assert.match(cleanTipPayout({ staffId: 'sam', amount: '5' }).error, /day/);
});

// ── the payouts table (SQL 20261225a) against a real Postgres ────────────────
const SQL = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../../supabase/migrations/20261225a_OPS_wf_tip_payouts.sql'), 'utf8');

test('tip payouts: recorded, refused inside a closed pay run, never changed', { skip: !hasPg && 'no local Postgres (pg_ctl) on this machine' }, (t) => {
  const LOC = '33333333-3333-3333-3333-333333333333';
  const ORG = '11111111-1111-1111-1111-111111111111';
  const SAM = '44444444-4444-4444-4444-444444444444';
  const sql = startPg(t);
  sql(`create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create table public.wf_staff (id uuid primary key);
    create table public.wf_payroll_runs (id uuid primary key default gen_random_uuid(), location_id uuid, period_start date, period_end date);
    create function public.user_accessible_locations() returns setof text language sql stable as $$ select '${LOC}'::text $$;`, { tuples: false });
  sql(SQL, { tuples: false });
  sql(SQL, { tuples: false });
  assert.equal(sql(SQL.slice(SQL.indexOf('select\n  to_regclass'))), 't|1|f');
  const id = sql(`insert into public.wf_tip_payouts (location_id, org_id, staff_id, amount, paid_on) values ('${LOC}', '${ORG}', '${SAM}', 24.50, '2026-12-05') returning id;`);
  assert.throws(() => sql(`update public.wf_tip_payouts set amount = 30 where id = '${id}';`), /cannot be changed/);
  sql(`insert into public.wf_payroll_runs (location_id, period_start, period_end) values ('${LOC}', '2026-12-01', '2026-12-15');`);
  assert.throws(() => sql(`delete from public.wf_tip_payouts where id = '${id}';`), /closed pay run/);
  assert.throws(() => sql(`insert into public.wf_tip_payouts (location_id, org_id, staff_id, amount, paid_on) values ('${LOC}', '${ORG}', '${SAM}', 5, '2026-12-10');`), /closed pay run/);
  sql(`insert into public.wf_tip_payouts (location_id, org_id, staff_id, amount, paid_on) values ('${LOC}', '${ORG}', '${SAM}', 5, '2026-12-16');`);
  assert.throws(() => sql(`insert into public.wf_tip_payouts (location_id, org_id, staff_id, amount, paid_on) values ('${LOC}', '${ORG}', '${SAM}', 0, '2026-12-17');`), /check/);
});

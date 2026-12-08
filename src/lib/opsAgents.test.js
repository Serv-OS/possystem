// 5.12.236: AI Manager release 4. Stock, Customers, Cards and cash: the rules and the wiring.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stockFindings, customerFindings, moneyFindings, weekOf, money, opsLevelOf, OPS_AGENTS } from '../../supabase/functions/_shared/opsAgents.js';
import { AGENTS } from '../../supabase/functions/_shared/aiActions.js';
import { isUrgent } from '../../supabase/functions/_shared/aiNotify.js';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-08T15:00:00Z');   // a Tuesday
const ago = (h) => new Date(NOW - h * 3600000).toISOString();
const noDash = (items) => items.forEach((i) => { assert.doesNotMatch(i.title + i.why, /[–—]/); assert.doesNotMatch(i.title + i.why, /\btill\b/i); });

test('stock: a price rise of 8% or more on the same item and unit, one note per invoice', () => {
  const lines = [
    { invoice_id: 'I2', matched_item_id: 'chips', description: 'Chips 10kg', unit: 'case', unit_price: 13.9, created_at: ago(5) },
    { invoice_id: 'I2', matched_item_id: 'oil', description: 'Oil 20l', unit: 'tub', unit_price: 30.5, created_at: ago(5) },
    { invoice_id: 'I2', matched_item_id: 'salt', description: 'Salt', unit: 'bag', unit_price: 2, created_at: ago(5) },
  ];
  const earlier = [
    { invoice_id: 'I1', matched_item_id: 'chips', unit: 'case', unit_price: 12.4, created_at: ago(24 * 10) },
    { invoice_id: 'I1', matched_item_id: 'oil', unit: 'tub', unit_price: 30, created_at: ago(24 * 10) },
    { invoice_id: 'I1', matched_item_id: 'salt', unit: 'kg', unit_price: 1, created_at: ago(24 * 10) },
  ];
  const out = stockFindings({ lines, earlier, invoices: [{ id: 'I2', supplier_name: 'Brakes' }], waste: [], nowMs: NOW, currency: 'GBP', today: '2026-12-08' });
  assert.equal(out.length, 1);
  assert.equal(out[0].target_key, 'price:I2');
  assert.equal(out[0].title, 'Brakes put prices up: Chips 10kg 12%');
  assert.match(out[0].why, /£12\.40 to £13\.90/);
  noDash(out);
});

test('stock: waste 1.5 times the usual week and at least 25, once a week', () => {
  const w = (h, v, name = 'Burger buns') => ({ item_name: name, cost_value: v, occurred_at: ago(h) });
  const usual = [w(24 * 10, 20), w(24 * 17, 20), w(24 * 24, 20), w(24 * 31, 20)];
  const out = stockFindings({ waste: [...usual, w(5, 30), w(30, 10, 'Lettuce')], nowMs: NOW, currency: 'USD', today: '2026-12-08' });
  assert.equal(out.length, 1);
  assert.equal(out[0].title, 'Waste is up: $40.00 this week, usually $20.00');
  assert.equal(out[0].target_key, 'waste:2026-12-07');
  assert.equal(stockFindings({ waste: [...usual, w(5, 24)], nowMs: NOW, today: '2026-12-08' }).length, 0);
  assert.equal(weekOf('2026-12-13'), '2026-12-07');
});

test('customers: a bad review with no reply after an hour; replied or resolved is left alone', () => {
  const r = (id, rating, h, extra = {}) => ({ id, customer_name: 'Sam Jones', rating, comment: 'Cold food', status: 'new', created_at: ago(h), source_platform: 'google', ...extra });
  const out = customerFindings({ reviews: [r('a', 2, 3), r('b', 5, 3), r('c', 1, 0.5), r('d', 2, 3), r('e', 2, 3, { status: 'resolved' })], replies: [{ feedback_id: 'd', status: 'sent' }], nowMs: NOW });
  assert.deepEqual(out.map((i) => i.target_key), ['review:a']);
  assert.equal(out[0].title, "Reply to Sam's 2 star review on Google");
  assert.equal(isUrgent(out[0]), false);
  assert.equal(isUrgent(customerFindings({ reviews: [r('x', 1, 3)], nowMs: NOW })[0]), true);
});

test('customers: parties of 8 or more today or tomorrow only', () => {
  const b = (id, date, covers, status = 'confirmed') => ({ id, booking_date: date, start_time: '19:30:00', covers, status, customer: { name: 'Alex Brown' } });
  const out = customerFindings({ bookings: [b('a', '2026-12-09', 12), b('b', '2026-12-09', 6), b('c', '2026-12-11', 20), b('d', '2026-12-08', 9, 'cancelled')], nowMs: NOW });
  assert.equal(out.length, 1);
  assert.equal(out[0].title, 'Party of 12 tomorrow at 19:30 (Alex Brown)');
  assert.equal(customerFindings({ bookings: [b('a', '2026-12-08', 8)], nowMs: NOW, timeZone: 'America/Denver', us: true })[0].title, 'Party of 8 today at 7:30 pm (Alex Brown)');
});

test('cards: charged but not on a check after 15 minutes is urgent', () => {
  const jobs = [
    { id: 'j1', target_terminal_id: 'T', status: 'approved', charge_minor: 2450, currency: 'GBP', created_at: ago(1), charged_at: ago(1) },
    { id: 'j2', target_terminal_id: 'T', status: 'approved', charge_minor: 100, created_at: ago(0.1), charged_at: ago(0.1) },
    { id: 'j3', target_terminal_id: 'T', status: 'approved', closed_check_id: 'c', charge_minor: 100, created_at: ago(1), charged_at: ago(1) },
  ];
  const out = moneyFindings({ jobs, terminals: [{ id: 'T', label: 'Bar reader' }], nowMs: NOW });
  assert.deepEqual(out.map((i) => i.target_key), ['cardstuck:j1']);
  assert.equal(out[0].title, '£24.50 card payment at 14:00 is not on a check');
  assert.equal(isUrgent(out[0]), true);
  noDash(out);
});

test('cards: 3 reader errors in 30 minutes; guest cancels and no money never count', () => {
  const j = (id, reason, mins, status = 'declined') => ({ id, target_terminal_id: 'T', status, decline_reason: reason, created_at: new Date(NOW - mins * 60000).toISOString() });
  const guest = [j('a', '104 Merchant cancelled tx', 2), j('b', '108 Shopper cancelled tx', 3), j('c', '210 Not enough balance', 4), j('d', '214 Declined online', 5)];
  assert.equal(moneyFindings({ jobs: guest, nowMs: NOW }).length, 0);
  const faults = [j('e', '905 Terminal busy', 2), j('f', null, 10, 'expired'), j('g', '905 Terminal busy', 20), j('h', '905 Terminal busy', 45)];
  const out = moneyFindings({ jobs: faults, terminals: [{ id: 'T', serial_number: 'S1F2L-000123' }], nowMs: NOW });
  assert.equal(out.length, 1);
  assert.equal(out[0].title, 'Reader 0123 failed 3 card payments in 30 minutes');
  assert.match(out[0].why, /Terminal busy/);
});

test('cash: a drawer still open 16 hours on, only from the last 3 days', () => {
  const d = (id, h) => ({ id, drawer_id: 'D', status: 'open', cash_in_at: ago(h) });
  const out = moneyFindings({ drawers: [d('a', 20), d('b', 10), d('c', 24 * 5)], drawerNames: { D: 'Front drawer' }, nowMs: NOW });
  assert.deepEqual(out.map((i) => i.target_key), ['cashup:a']);
  assert.equal(out[0].title, 'Front drawer was not cashed up');
});

test('wiring: agents, switches, cron, no writes but notes', () => {
  for (const a of OPS_AGENTS) assert.ok(AGENTS.includes(a), a);
  assert.equal(opsLevelOf('off'), 'off');
  assert.equal(opsLevelOf(undefined), 'suggest');
  assert.equal(money(-3.5, 'EUR'), '-€3.50');
  const fn = read('../../supabase/functions/ai-ops-agents/index.ts');
  assert.match(fn, /ai_ops_cron_ok/);
  assert.ok(!/\.(update|delete|upsert)\(/.test(fn));
  assert.equal((fn.match(/\.insert\(/g) || []).length, 1);
  assert.match(fn, /from\('ai_actions'\)\.insert/);
  const rules = read('../../supabase/functions/_shared/opsAgents.js');
  assert.ok(!/kind: '(?!note')/.test(rules));
  const sql = read('../../supabase/migrations/20270115a_OPS_ai_ops_agents.sql');
  assert.match(sql, /cron\.schedule\('ai-ops-agents'/);
  assert.match(sql, /ai_ops_cron_key/);
  const ui = read('../backoffice/sections/AiManager.jsx');
  for (const k of ['stock_watch', 'customer_care', 'cards_cash']) assert.match(ui, new RegExp(k));
  assert.match(read('../../supabase/functions/ai-actions/index.ts'), /OPS_AGENTS/);
});

// src/lib/stock/supplierOrderReminders.test.js
//
// 5.12.332 (Peter, 20 Dec 2026): "a tick box on a supplier record to turn off reminder emails, have it off by
// default". The "Order by" reminder is emailed only for a supplier with Email order reminders ticked
// (stock_co_suppliers.order_reminder_email, default false, 20270206a). The bell still shows it. These tests pin
// the database file, the save call, the tick box and the email rule that skips a person marked email_on false.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createStockApi } from './companyData.js';
import { changeWhat, changeValueText } from './supplierListRules.js';
import { planSend } from '../../../supabase/functions/_shared/stockNotifyRules.js';

const here = dirname(fileURLToPath(import.meta.url));
const read = (rel) => readFileSync(join(here, rel), 'utf8');
const MIG = read('../../../supabase/migrations/20270206a_OPS_supplier_order_reminders.sql');
const UNDO = read('../../../supabase/migrations/20270206a_OPS_supplier_order_reminders_ROLLBACK.sql');
const TAB = read('../../backoffice/sections/stock/suppliers/SupplierDetailsTab.jsx');

test('the switch starts off for every supplier, old and new', () => {
  assert.match(MIG, /add column if not exists order_reminder_email boolean default false;/);
  // stock_save_supplier inserts a whole copied row: a not null column it does not name would refuse every new supplier
  assert.doesNotMatch(MIG, /order_reminder_email boolean not null/);
  assert.match(MIG, /not coalesce\(\(select c\.order_reminder_email/, 'null means off');
  assert.doesNotMatch(MIG, /update\s+(public\.)?stock_co_suppliers\s+set\s+order_reminder_email\s*=\s*true/i, 'nothing is switched on by the file');
});

test('only an order by reminder checks the switch, and the bell is kept', () => {
  assert.match(MIG, /if v\.kind = 'order_by' then/);
  assert.match(MIG, /case when not v_off and public\.stock_co__notify_email_ok/);
  assert.match(MIG, /return v_d3 \|\| jsonb_build_object\('people'/, 'only people change: the bell rows in v_d3 stay');
  assert.match(MIG, /coalesce\(v\.payload ->> 'focus', split_part\(v\.ref, ':', 1\)\)/, 'the site supplier from the reminder, by focus or ref');
});

test('the save uses the supplier access check and writes the Changes tab', () => {
  assert.match(MIG, /stock_co__section\('purchasing', array\['purchasing'\]\)/);
  assert.match(MIG, /stock_co__guard\(v_m\.org_id, v_section, public\.stock_co__need_of\('supplier', v_id, v_loc\), array\[v_loc\]\)/);
  assert.match(MIG, /stock_co__log\(v_m\.org_id, null, 'supplier', v_id, 'order_reminder_email'/);
  assert.match(MIG, /revoke all on function public\.stock_supplier_set_order_reminders\(uuid, boolean\) from public, anon;/);
  assert.match(MIG, /revoke all on function public\.stock_notify_targets\(bigint\) from public, anon, authenticated;/);
});

test('the undo puts the email rule back as it was and removes the rest', () => {
  assert.doesNotMatch(UNDO, /v_off/);
  assert.match(UNDO, /case when public\.stock_co__notify_email_ok\(x ->> 'email'\) then x/);
  assert.match(UNDO, /drop function if exists public\.stock_supplier_set_order_reminders\(uuid, boolean\);/);
  assert.match(UNDO, /drop column if exists order_reminder_email;/);
});

test('the tick box save calls the database with the supplier and on or off', async () => {
  const calls = [];
  const client = { rpc: async (fn, args) => { calls.push([fn, args]); return { data: { ok: true, order_reminder_email: args.p_on }, error: null }; } };
  const api = createStockApi(client);
  const r = await api.setOrderReminders('sup-1', true);
  assert.equal(r.error, null);
  await api.setOrderReminders('sup-1', 'yes');
  assert.deepEqual(calls, [
    ['stock_supplier_set_order_reminders', { p_supplier: 'sup-1', p_on: true }],
    ['stock_supplier_set_order_reminders', { p_supplier: 'sup-1', p_on: false }],
  ]);
});

test('the tick box shows only once the database has the switch, and saves at once', () => {
  assert.match(TAB, /'order_reminder_email' in s && \(/);
  assert.match(TAB, /checked=\{s\.order_reminder_email === true\}/);
  assert.match(TAB, /onChange=\{\(e\) => saveReminders\(e\.target\.checked\)\}/);
  assert.match(TAB, /stockApi\.setOrderReminders\(s\.id, on\)/);
});

test('the Changes tab names the switch in plain words', () => {
  assert.equal(changeWhat({ field: 'order_reminder_email' }), 'Email order reminders');
  assert.equal(changeWhat({ field: 'order_reminder_email' }, undefined, { one: true }), 'Email order reminders');
  assert.equal(changeValueText(true, 'order_reminder_email'), 'Yes');
  assert.equal(changeValueText(false, 'order_reminder_email'), 'No');
});

test('a person the database marks email_on false gets no email; the bell still rings', () => {
  const row = { kind: 'order_by', location_id: 'l1', payload: { title: 'Order by 18:00', body: 'Amazon: nothing ordered for 2026-12-21', route: 'order-pad', focus: 's1' } };
  const off = planSend(row, { bell: ['l1'], people: [{ name: 'B', email: null, email_on: false, mobile: '+15551234567' }] }, { origin: 'https://example.com' });
  assert.equal(off.email.length, 0, 'unticked supplier: no email');
  assert.ok(off.bell.length >= 1, 'the bell still shows it');
  const on = planSend(row, { bell: ['l1'], people: [{ name: 'A', email: 'manager@venue-mail.co.uk', email_on: true }] }, { origin: 'https://example.com' });
  assert.equal(on.email.length, 1, 'ticked supplier: the email goes');
});

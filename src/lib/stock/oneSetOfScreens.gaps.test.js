// 5.12.318, the two independent reviews of 16 Dec 2026: every gap and fault they found, each with a check that
// fails if it comes back. Synthetic names only (public repo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { oneSiteDraft, detailsDraft } from './supplierListRules.js';
import { controlChoices, levelLabel, savedWords, stockControlLine } from './stockControlWords.js';
import { companyScreens, scopeAnswer, scopeFromRpc, oneSiteScope } from './siteScope.js';
import { stillOutFinding } from '../../../supabase/functions/_shared/opsAgents.js';
import { weeklyEmail } from '../../../supabase/functions/_shared/stockNotifyRules.js';

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const fn = (p) => fs.readFileSync(new URL(`../../../supabase/${p}`, import.meta.url), 'utf8');

test('Supplier, Cancel: the form goes back to what was loaded, the account number, CC and limit included', () => {
  const src = read('backoffice/sections/stock/suppliers/SupplierDetailsTab.jsx');
  assert.match(src, /setForm\(draftOf\(loaded\)\); setError\(null\);/);
  assert.equal(src.split('detailsDraft(loaded)').length - 1, 0, 'never the many sites form over the one site one');
  const row = { id: 's', name: 'Test Dairy', link: { account_number: 'A-1', cc_emails: ['cc@example.test'], approval_limit: 50 } };
  const keys = Object.keys(oneSiteDraft(row)); const many = Object.keys(detailsDraft(row));
  assert.ok(keys.length > many.length, 'the one site form holds more than the many sites one, so one can never stand in for the other');
});

test('Send: an order the database has let off its waiting mark just goes; only an older database needs the copy', () => {
  const src = read('backoffice/sections/purchasing/orderActions.js');
  assert.match(src, /if \(held && !sub\.error && sub\.data\?\.send && !sub\.data\.cleared && typeof copy === 'function'\)/);
  const sql = fn('migrations/20270203a_OPS_stock_tools_every_company.sql');
  assert.match(sql, /delete from stock_po_approvals a where a\.po_id = p_po;\n {2}return jsonb_build_object\('ok', true, 'send', true, 'po_id', p_po, 'cleared', true\);/);
});

test('Save order: one that has gone since it was opened is never turned back into a draft', () => {
  const src = read('lib/stock/purchasing.js');
  const body = src.slice(src.indexOf('export const savePurchaseOrder ='), src.indexOf("await supabase.from('po_lines').delete()"));
  assert.match(body, /\.update\(row\)\.eq\('location_id', locationId\)\.eq\('id', po\.id\)\.eq\('status', 'DRAFT'\)/);
  assert.doesNotMatch(body, /\.upsert\(/);
  assert.ok(body.indexOf('has already gone since you opened it') > 0, 'and its lines are left alone: it answers before they are touched');
});

test('Invoices: a pack priced with VAT in it is compared and priced with the VAT in it', () => {
  const sql = fn('migrations/20270203a_OPS_stock_tools_every_company.sql');
  assert.match(sql, /v_new := round\(v_l\.line_total \/ v_packs \* v_l\.tax_up, 4\);/);
});

test('Team: a one site owner can hand a manager the owner\'s stock jobs, in words for one site', () => {
  assert.deepEqual(controlChoices(true).map((c) => c.level), ['sites', 'all']);
  assert.equal(controlChoices(false).length, 3);
  for (const c of controlChoices(true)) assert.doesNotMatch(`${c.label} ${c.words}`, /\bsites?\b|head office|company/i);
  assert.equal(levelLabel('sites_full', true), 'Day to day');
  assert.equal(savedWords('all', true), 'Stock control saved: Same as the owner.');
  assert.equal(savedWords('all'), 'Stock control saved: All sites.');
  const org = 'o-1';
  assert.equal(stockControlLine({ profile: { role: 'owner', org_id: org }, companyOrgId: org, one: true }).words, 'Owner');
  assert.equal(stockControlLine({ profile: { role: 'manager', org_id: org, stock_control: 'all' }, companyOrgId: org, one: true }).words, 'Same as the owner');
  const src = read('backoffice/sections/StaffManager.jsx');
  assert.match(src, /\{stockLine && stockControlAccess\(sel\.id, link\)\}/);
  assert.match(src, /const stockLine = !isMock && stockScope\.ready && stockScope\.company;/);
});

test('A company that could not be read says so with Try again, never the older screens without a word', () => {
  for (const f of ['StockItems', 'Recipes', 'Suppliers', 'PurchaseOrders', 'PriceChanges', 'Invoices']) {
    const src = read(`backoffice/sections/${f}.jsx`);
    const a = src.indexOf('if (sc.failed) return <CompanyNotRead />;'); const b = src.indexOf('if (!sc.company) return');
    assert.ok(a > 0 && b > a, f);
  }
  assert.match(read('backoffice/components/CompanyNotRead.jsx'), /Try again/);
  const one = scopeFromRpc({ org_id: 'o-1', home_site: 'a', open_count: 1, level: 'sites', sites: [{ id: 'a', name: 'Test Cafe' }] }, 'a');
  assert.equal(companyScreens(one), true);
  const ans = scopeAnswer({ scope: one, homeId: 'a', access: { role: 'manager', sections: ['inventory'] } });
  assert.deepEqual([ans.company, ans.multi, ans.isAll, ans.oneSite.id, ans.canEditCompany('inventory'), ans.canEditCompany('purchasing')], [true, false, false, 'a', true, false]);
  const bad = scopeAnswer({ scope: oneSiteScope('a'), homeId: 'a' });
  assert.deepEqual([bad.company, bad.failed], [false, true]);
});

test('AI: one site is told what is still sold out from before today, once a day, and nothing for this shift or an old one', () => {
  const now = Date.parse('2026-12-16T12:00:00Z'); const ago = (h) => new Date(now - h * 3600000).toISOString();
  const items = [{ id: '1', name: 'Test Brownie' }, { id: '2', name: 'Test Cola' }, { id: '3', name: 'Test Pie' }, { id: '4', name: 'Gone', archived: true }];
  const f = stillOutFinding({ items, eightySix: [{ item_id: '1', created_at: ago(50) }, { item_id: '2', created_at: ago(2) }, { item_id: '3', created_at: ago(24 * 30) }, { item_id: '4', created_at: ago(50) }], nowMs: now, today: '2026-12-16' });
  assert.equal(f.title, 'Test Brownie has been sold out for 2 days');
  assert.equal(f.target_key, 'stillout:2026-12-16');
  assert.equal(stillOutFinding({ items, eightySix: [{ item_id: '2', created_at: ago(2) }], nowMs: now, today: '2026-12-16' }), null);
  assert.match(fn('functions/ai-ops-agents/index.ts'), /if \(siteIds\.size < 2\) \{[\s\S]{0,700}stillOutFinding\(/);
});

test('The weekly stock email of one site: its name, and its figures once', () => {
  const row = { location_id: 'a', site: 'Test Cafe', sales_net: 100, currency: 'GBP' };
  const one = weeklyEmail({ payload: { week_start: '2026-12-07', week_end: '2026-12-13' }, league: { rows: [row], totals: [{ ...row, location_id: null, site: null }] } });
  assert.ok(!one.html.includes('Every site') && !one.html.includes('>Company'), one.html.slice(0, 300));
  assert.ok(one.html.includes('Test Cafe, '));
  const two = weeklyEmail({ payload: {}, league: { rows: [row, { ...row, location_id: 'b', site: 'Test Bar' }], totals: [{ ...row, location_id: null, site: null }] } });
  assert.ok(two.html.includes('Every site') && two.html.includes('>Company'));
});

test('Labels: the phone prints one for what was just made, and never says no allergens because a read failed', () => {
  const b = read('components/BatchLabelButton.jsx');
  const a = b.indexOf('if (error || !card || !card.name || !Array.isArray(card.allergens))'); const p = b.indexOf('await pick()');
  assert.ok(a > 0 && p > a && b.indexOf('printLabel(') > p, 'the card is read before a printer is even asked for');
  assert.match(b, /printer: choice\.printer, locationId/);
  assert.equal(read('surfaces/manager/ManagerKitchen.jsx').split('<BatchLabelButton ').length - 1, 2, 'Prep today and Batch cooks');
  assert.match(read('surfaces/manager/ManagerRecipeCard.jsx'), /picked\.made && <div[^\n]*<BatchLabelButton /);
  assert.match(read('backoffice/sections/produce/RecipePage.jsx'), /Print label<\/Btn>/);
});

test('The phone offers Transfers only when there is another site to move stock with', () => {
  assert.match(read('surfaces/manager/ManagerKitchen.jsx'), /\(\(snap\?\.kitchen\?\.transfers\?\.sites \|\| \[\]\)\.length > 0 \|\| transfersIn > 0\) && sheetBtn\('transfers'/);
});

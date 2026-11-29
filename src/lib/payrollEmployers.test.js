// 5.12.148: payroll shared core part 2, the employer of each site.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hasPg, startPg } from './marketingPgHarness.js';
import {
  cleanTaxRef, cleanAccountsOfficeRef, cleanEmployer, employerChecks, sitesWithoutEmployer,
  personKey, countryOfCurrency, providersFor,
} from '../../supabase/functions/_shared/payrollEmployers.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const SQL = fs.readFileSync(path.join(here, '../../supabase/migrations/20261224a_OPS_wf_payroll_employers.sql'), 'utf8');

test('tax references: EIN, UK PAYE, Irish number', () => {
  assert.deepEqual(cleanTaxRef('US', '123456789'), { value: '12-3456789' });
  assert.deepEqual(cleanTaxRef('US', ' 12-3456789 '), { value: '12-3456789' });
  assert.match(cleanTaxRef('US', '12-34567').error, /9 numbers/);
  assert.deepEqual(cleanTaxRef('GB', '123/ab45678'), { value: '123/AB45678' });
  assert.deepEqual(cleanTaxRef('GB', '123AB45678'), { value: '123/AB45678' });
  assert.match(cleanTaxRef('GB', 'AB/123').error, /123\/AB45678/);
  assert.deepEqual(cleanTaxRef('IE', '1234567t'), { value: '1234567T' });
  assert.deepEqual(cleanTaxRef('US', ''), { value: null });
  assert.deepEqual(cleanAccountsOfficeRef('123pa00045678'), { value: '123PA00045678' });
  assert.match(cleanAccountsOfficeRef('123PA').error, /13 characters/);
});

test('an employer is cleaned; Accounts Office only in the UK; provider other keeps its name', () => {
  const us = cleanEmployer({ legalName: '  Mozz  Sandy LLC ', country: 'US', taxRef: '987654321', accountsOfficeRef: 'x', payrollProvider: 'quickbooks' });
  assert.deepEqual(us.employer, { legalName: 'Mozz Sandy LLC', country: 'US', taxRef: '98-7654321', accountsOfficeRef: null, payrollProvider: 'quickbooks', providerName: null });
  const uk = cleanEmployer({ legalName: 'Coffee Boy Ltd', country: 'GB', taxRef: '120/CB1234', payrollProvider: 'other', providerName: 'Smith Payroll Bureau' });
  assert.equal(uk.employer.providerName, 'Smith Payroll Bureau');
  assert.match(cleanEmployer({ country: 'US' }).error, /legal name/);
  assert.match(cleanEmployer({ legalName: 'X', country: 'FR' }).error, /country/);
  assert.equal(cleanEmployer({ legalName: 'X', country: 'US', payrollProvider: 'nope' }).employer.payrollProvider, 'none');
  assert.deepEqual(providersFor('GB').map((p) => p.key), ['none', 'xero', 'adp', 'other']);
  assert.ok(providersFor('US').some((p) => p.key === 'quickbooks'));
});

test('checks: wrong country stops; different pay periods, no tax ref, no provider warn', () => {
  const emp = { id: 'e1', legalName: 'Mozz Group LLC', country: 'US', taxRef: null, payrollProvider: 'none' };
  const sites = [
    { id: 's1', name: 'Sandy', currency: 'USD', employerId: 'e1', payPeriodType: 'biweekly', payPeriodStartDay: 1, payPeriodAnchor: '2026-11-02' },
    { id: 's2', name: 'Provo', currency: 'USD', employerId: 'e1', payPeriodType: 'semimonthly', payPeriodStartDay: 1 },
    { id: 's3', name: 'Leeds', currency: 'GBP', employerId: 'e1' },
    { id: 's4', name: 'Daybreak', currency: 'USD', employerId: null },
  ];
  const c = employerChecks(emp, sites);
  assert.equal(c[0].level, 'stop');
  assert.match(c[0].text, /^Leeds is not in the same country/);
  assert.match(c[1].text, /different pay periods \(Sandy, Provo and Leeds\)/);
  assert.match(c[2].text, /No EIN/);
  assert.match(c[3].text, /who runs the payroll/);
  assert.deepEqual(sitesWithoutEmployer(sites).map((s) => s.name), ['Daybreak']);
  assert.deepEqual(employerChecks({ ...emp, taxRef: '12-3456789', payrollProvider: 'quickbooks' }, sites.slice(0, 1)), []);
  assert.equal(personKey({ id: 'w1', personId: 'p1' }), 'p1');
  assert.equal(personKey({ id: 'w1' }), 'w1');
  assert.equal(countryOfCurrency('USD'), 'US');
  assert.equal(countryOfCurrency('GBP'), 'GB');
});

test('the SQL file states its order, undo and visible check', () => {
  assert.match(SQL, /OPS DB ONLY/);
  assert.match(SQL, /UNDO: 20261224a_OPS_wf_payroll_employers_ROLLBACK\.sql/);
  assert.doesNotMatch(SQL, /^\s*(begin|commit)\s*;/im);
});

test('employers, site link and payroll IDs against a real Postgres', { skip: !hasPg && 'no local Postgres (pg_ctl) on this machine' }, (t) => {
  const ORG = '11111111-1111-1111-1111-111111111111';
  const ORG2 = '22222222-2222-2222-2222-222222222222';
  const LOC = '33333333-3333-3333-3333-333333333333';
  const sql = startPg(t);
  sql(`create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create table public.wf_staff (id uuid primary key, person_id uuid);
    create table public.wf_venue_settings (location_id uuid primary key, org_id uuid not null, pay_period_type text);
    create function public.user_accessible_orgs() returns setof text language sql stable as $$ select '${ORG}'::text $$;
    insert into public.wf_venue_settings values ('${LOC}', '${ORG}', 'monthly');`, { tuples: false });
  sql(SQL, { tuples: false });
  sql(SQL, { tuples: false });
  assert.equal(sql(SQL.slice(SQL.indexOf('select\n  to_regclass'))), 't|t|t|1|f');

  const mine = sql(`insert into public.wf_employers (org_id, legal_name, country, tax_ref) values ('${ORG}', 'Mozz Sandy LLC', 'US', '12-3456789') returning id;`);
  const theirs = sql(`insert into public.wf_employers (org_id, legal_name, country) values ('${ORG2}', 'Other LLC', 'US') returning id;`);
  sql(`update public.wf_venue_settings set employer_id = '${mine}' where location_id = '${LOC}';`);
  assert.equal(sql(`select employer_id from public.wf_venue_settings;`), mine);
  assert.throws(() => sql(`update public.wf_venue_settings set employer_id = '${theirs}' where location_id = '${LOC}';`), /another organisation/);
  assert.throws(() => sql(`insert into public.wf_employers (org_id, legal_name, country) values ('${ORG}', 'X', 'FR');`), /check/);

  sql(`insert into public.wf_payroll_ids (org_id, employer_id, person_key, payroll_number) values ('${ORG}', '${mine}', gen_random_uuid(), 'E001');`);
  assert.throws(() => sql(`insert into public.wf_payroll_ids (org_id, employer_id, person_key) select org_id, employer_id, person_key from public.wf_payroll_ids;`), /duplicate key/);

  // Row level security: a signed in user sees only their organisation's employers.
  const seen = sql(`grant usage on schema public to authenticated; set role authenticated; select count(*) from public.wf_employers;`);
  assert.equal(seen, '1');
});

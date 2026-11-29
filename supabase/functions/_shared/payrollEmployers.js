// payrollEmployers.js (5.12.148): payroll shared core, part 2. The EMPLOYER is the legal company
// that pays a site's staff: one EIN in the US (one QuickBooks company), one PAYE scheme in the UK
// (one Xero organisation). Every payroll sender (Xero UK, QuickBooks US, later Gusto and files)
// builds one payroll per employer, never per site. Tables: wf_employers, wf_venue_settings.employer_id,
// wf_payroll_ids (SQL 20261224a).
//
// PURE: no imports; runs under node --test, in the browser and in Deno.

export const PROVIDERS = [
  { key: 'none', label: 'Not chosen yet' },
  { key: 'xero', label: 'Xero Payroll', countries: ['GB'] },
  { key: 'quickbooks', label: 'QuickBooks Payroll', countries: ['US'] },
  { key: 'gusto', label: 'Gusto', countries: ['US'] },
  { key: 'adp', label: 'ADP' },
  { key: 'paychex', label: 'Paychex', countries: ['US'] },
  { key: 'toast', label: 'Toast Payroll', countries: ['US'] },
  { key: 'other', label: 'Another provider or a bureau' },
];

/** Providers that fit a country (UK: Xero, ADP, other; US: QuickBooks, Gusto, ADP, Paychex, Toast, other). */
export function providersFor(country) {
  return PROVIDERS.filter((p) => !p.countries || p.countries.includes(country));
}

/** The words for the tax reference in a country. */
export function taxRefWords(country) {
  if (country === 'US') return { label: 'EIN (Employer Identification Number)', example: '12-3456789' };
  if (country === 'IE') return { label: 'Employer registration number', example: '1234567T' };
  return { label: 'Employer PAYE reference', example: '123/AB45678' };
}

/** A typed tax reference cleaned to its usual form, or { error } in words. Blank is allowed (later). */
export function cleanTaxRef(country, raw) {
  const s = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!s) return { value: null };
  if (country === 'US') {
    const d = s.replace(/-/g, '');
    if (!/^\d{9}$/.test(d)) return { error: 'An EIN is 9 numbers, like 12-3456789.' };
    return { value: `${d.slice(0, 2)}-${d.slice(2)}` };
  }
  if (country === 'IE') {
    if (!/^\d{7}[A-Z]{1,2}$/.test(s)) return { error: 'An employer registration number is 7 numbers and 1 or 2 letters, like 1234567T.' };
    return { value: s };
  }
  // UK PAYE reference: 3 numbers (tax office), a slash, then up to 10 letters and numbers.
  const m = /^(\d{3})\/?([A-Z0-9]{1,10})$/.exec(s);
  if (!m) return { error: 'An employer PAYE reference looks like 123/AB45678.' };
  return { value: `${m[1]}/${m[2]}` };
}

/** UK Accounts Office reference: 13 characters, like 123PA00045678. Blank is allowed. */
export function cleanAccountsOfficeRef(raw) {
  const s = String(raw ?? '').trim().toUpperCase().replace(/\s+/g, '');
  if (!s) return { value: null };
  if (!/^\d{3}P[A-Z]\d{7}[0-9X]$/.test(s)) return { error: 'An Accounts Office reference is 13 characters, like 123PA00045678.' };
  return { value: s };
}

/** Check an employer before it is saved. Returns { employer } (clean) or { error } in words. */
export function cleanEmployer(input = {}) {
  const legalName = String(input.legalName ?? '').trim().replace(/\s+/g, ' ');
  if (!legalName) return { error: 'Type the employer\'s legal name, as on its tax registration.' };
  if (legalName.length > 200) return { error: 'The legal name is too long.' };
  const country = ['US', 'GB', 'IE'].includes(input.country) ? input.country : null;
  if (!country) return { error: 'Choose the employer\'s country.' };
  const tax = cleanTaxRef(country, input.taxRef);
  if (tax.error) return { error: tax.error };
  let office = { value: null };
  if (country === 'GB') {
    office = cleanAccountsOfficeRef(input.accountsOfficeRef);
    if (office.error) return { error: office.error };
  }
  const provider = PROVIDERS.some((p) => p.key === input.payrollProvider) ? input.payrollProvider : 'none';
  const providerName = provider === 'other' ? (String(input.providerName ?? '').trim().slice(0, 80) || null) : null;
  return { employer: { legalName, country, taxRef: tax.value, accountsOfficeRef: office.value, payrollProvider: provider, providerName } };
}

/** The country a site's employer must be in, from the site's currency. */
export function countryOfCurrency(currency) {
  const c = String(currency || '').toUpperCase();
  if (c === 'USD') return 'US';
  if (c === 'EUR') return 'IE';
  return 'GB';
}

/** The person a payroll ID belongs to: linked records share person_id, else the record itself. */
export function personKey(staff) {
  return staff?.personId || staff?.person_id || staff?.id || null;
}

/**
 * Checks for one employer and the sites that use it.
 *   sites: [{ id, name, currency, employerId, payPeriodType, payPeriodStartDay, payPeriodAnchor, payDay }]
 * Returns [{ level: 'stop'|'warn', text }] in words.
 */
export function employerChecks(employer, sites = []) {
  const out = [];
  if (!employer) return out;
  const mine = sites.filter((s) => s.employerId === employer.id);
  const wrongCountry = mine.filter((s) => countryOfCurrency(s.currency) !== employer.country);
  if (wrongCountry.length) {
    out.push({ level: 'stop', text: `${names(wrongCountry)} ${wrongCountry.length === 1 ? 'is' : 'are'} not in the same country as ${employer.legalName}.` });
  }
  const sig = (s) => JSON.stringify([s.payPeriodType || 'monthly', Number(s.payPeriodStartDay ?? 1), s.payPeriodAnchor || null, s.payDay ?? null]);
  const sigs = new Set(mine.map(sig));
  if (sigs.size > 1) {
    out.push({ level: 'warn', text: `${employer.legalName} runs one payroll, but its sites have different pay periods (${names(mine)}). Set the same pay period at each of them in Workforce, Settings.` });
  }
  if (!employer.taxRef) {
    out.push({ level: 'warn', text: `No ${taxRefWords(employer.country).label} yet. The payroll provider needs it.` });
  }
  if (employer.payrollProvider === 'none') {
    out.push({ level: 'warn', text: 'Choose who runs the payroll, so ServOS knows where to send the hours.' });
  }
  return out;
}

/** Sites of an organisation with no employer yet. */
export function sitesWithoutEmployer(sites = []) {
  return sites.filter((s) => !s.employerId);
}

function names(list) {
  const n = list.map((s) => s.name || 'a site');
  if (n.length <= 1) return n.join('');
  return `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}`;
}

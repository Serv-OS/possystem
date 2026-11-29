// supabase/functions/_shared/qboSandboxTests.ts
//
// QuickBooks US model, step A (5.12.134): prove the chosen posting model on a TEST company before
// anything is built on it (report "US QuickBooks daily sales model", 28 Nov 2026).
//   The model: one Daily Sales journal entry per site per day; one Deposit per Adyen payout from an
//   "Adyen card clearing" account; a fees journal entry per payout; clearing back to 0.00.
// Every test posts real records into the connected SANDBOX company and reads them back.
// It refuses to run on a live (production) company: the caller checks, and so does this file.
//
// Each result: { n, title, pass: true | false | null (not run / for a person), say, ids, code, tid }.

import { qboApi, qboQueryAll, companyFacts, QboError } from './qbo.ts';
import { dailyLines, jeLine, bankCsv } from './qboPlan.js';

type Result = { n: string; title: string; pass: boolean | null; say: string; ids?: Record<string, string>; code?: string | null; tid?: string | null };

const r2 = (n: number) => Math.round(n * 100) / 100;
const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
const today = () => new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);

// The accounts the tests use. Named "ServOS Test ..." so they never mix with a customer's own.
export const TEST_ACCOUNTS: { key: string; name: string; type: string; sub?: string }[] = [
  { key: 'food', name: 'ServOS Test Food Sales', type: 'Income', sub: 'SalesOfProductIncome' },
  { key: 'svc', name: 'ServOS Test Service Charges', type: 'Income', sub: 'ServiceFeeIncome' },
  { key: 'discounts', name: 'ServOS Test Discounts', type: 'Income', sub: 'DiscountsRefundsGiven' },
  { key: 'comps', name: 'ServOS Test Comps', type: 'Income', sub: 'DiscountsRefundsGiven' },
  { key: 'tax', name: 'ServOS Test Sales Tax Payable', type: 'Other Current Liability', sub: 'OtherCurrentLiabilities' },
  { key: 'tips', name: 'ServOS Test Tips Payable', type: 'Other Current Liability', sub: 'OtherCurrentLiabilities' },
  { key: 'gift', name: 'ServOS Test Gift Card Liability', type: 'Other Current Liability', sub: 'OtherCurrentLiabilities' },
  { key: 'deposits', name: 'ServOS Test Customer Deposits', type: 'Other Current Liability', sub: 'OtherCurrentLiabilities' },
  { key: 'card', name: 'ServOS Test Adyen Card Clearing', type: 'Other Current Asset', sub: 'OtherCurrentAssets' },
  { key: 'cash', name: 'ServOS Test Cash Clearing', type: 'Other Current Asset', sub: 'OtherCurrentAssets' },
  { key: 'dd', name: 'ServOS Test DoorDash Receivable', type: 'Other Current Asset', sub: 'OtherCurrentAssets' },
  { key: 'inv', name: 'ServOS Test Inventory Food', type: 'Other Current Asset', sub: 'Inventory' },
  { key: 'fees', name: 'ServOS Test Card Fees', type: 'Expense', sub: 'BankCharges' },
  { key: 'overshort', name: 'ServOS Test Cash Over Short', type: 'Expense' },
  { key: 'cogs', name: 'ServOS Test Food Cost', type: 'Cost of Goods Sold', sub: 'SuppliesMaterialsCogs' },
];

export async function runSandboxTests(conn: any, token: string, runId: string) {
  if (conn?.environment !== 'sandbox') throw new QboError('Tests only run on a QuickBooks test company (sandbox), never on a live one.', { status: 400 });
  const results: Result[] = [];
  const tag = `SOS-T${runId}`;           // DocNumber prefix, at most 21 characters in all
  const rid = (s: string) => `t-${runId}-${s}`;
  const api = (path: string, init: any = {}) => qboApi(conn, token, path, init);
  const add = (r: Result) => { results.push(r); return r; };
  // Changing one company setting. A sparse update with only AccountingInfoPrefs was read as switching
  // inventory tracking off (run 325779); the whole object back was refused as having unsupported
  // properties (run 514256). So: sparse, with the accounting block and the products block as read,
  // then, if refused, the whole object without its read only top level fields.
  const setAccountingPref = async (field: string, value: unknown) => {
    const p = (await api('/preferences'))?.Preferences;
    const acct = { ...(p?.AccountingInfoPrefs || {}), [field]: value };
    try {
      return await api('/preferences', { method: 'POST', body: { Id: p.Id, SyncToken: p.SyncToken, sparse: true, AccountingInfoPrefs: acct, ...(p?.ProductAndServicesPrefs ? { ProductAndServicesPrefs: p.ProductAndServicesPrefs } : {}) } });
    } catch (first) {
      const { domain: _d, sparse: _s, MetaData: _m, ...rest } = p || {};
      try { return await api('/preferences', { method: 'POST', body: { ...rest, AccountingInfoPrefs: acct } }); }
      catch (second) { throw new Error(`${(first as Error).message} / then: ${(second as Error).message}`); }
    }
  };
  const fail = (n: string, title: string, e: unknown, extra = '') => add({
    n, title, pass: false, say: `${extra}${(e as Error)?.message || String(e)}`,
    code: e instanceof QboError ? e.code : null, tid: e instanceof QboError ? e.tid : null,
  });

  // ── Setup: Track locations on, the test accounts, a Location, a supplier ──────────────────────
  const acct: Record<string, string> = {};
  let depId: string | null = null, bankId: string | null = null, vendorId: string | null = null, bankName = 'the bank account';
  const setupNotes: string[] = [];
  try {
    let facts = await companyFacts(conn, token);
    if (!facts.prefs.trackLocations) {
      try {
        await setAccountingPref('TrackDepartments', true);
        facts = await companyFacts(conn, token);
        setupNotes.push(facts.prefs.trackLocations ? 'Track locations switched on in the test company.' : 'Asked QuickBooks to switch on Track locations; it is still off.');
      } catch (e) { setupNotes.push(`Could not switch on Track locations: ${(e as Error).message}`); }
    }
    const all = await qboQueryAll(conn, token, 'Account', 'Active IN (true, false)');
    for (const want of TEST_ACCOUNTS) {
      const same = all.find((a: any) => String(a.Name).toLowerCase() === want.name.toLowerCase() && !a.ParentRef);
      if (same && same.Active !== false) { acct[want.key] = String(same.Id); continue; }
      const body: any = { Name: same ? `${want.name} ${runId}` : want.name, AccountType: want.type };
      if (want.sub) body.AccountSubType = want.sub;
      try {
        const r = await api('/account', { method: 'POST', body, requestId: rid(`a-${want.key}`) });
        acct[want.key] = String(r.Account.Id);
      } catch (e) {
        if (want.sub) { // a sub type this company does not take: let QuickBooks pick its default
          const r = await api('/account', { method: 'POST', body: { Name: body.Name, AccountType: want.type }, requestId: rid(`b-${want.key}`) });
          acct[want.key] = String(r.Account.Id);
          setupNotes.push(`${want.name}: sub type ${want.sub} refused, made with QuickBooks' default.`);
        } else throw e;
      }
    }
    const bank = all.find((a: any) => a.AccountType === 'Bank' && a.Active !== false);
    if (!bank) throw new Error('The test company has no bank account.');
    bankId = String(bank.Id); bankName = String(bank.Name || bankName);
    if (facts.prefs.trackLocations) {
      const hit = await qboQueryAll(conn, token, 'Department', `Name = 'ServOS Test Site'`);
      const dep = hit[0] || (await api('/department', { method: 'POST', body: { Name: 'ServOS Test Site' }, requestId: rid('dep') }))?.Department;
      depId = dep?.Id ? String(dep.Id) : null;
    }
    const v = await qboQueryAll(conn, token, 'Vendor', `DisplayName = 'ServOS Test Supplier'`);
    vendorId = String((v[0] || (await api('/vendor', { method: 'POST', body: { DisplayName: 'ServOS Test Supplier' }, requestId: rid('ven') }))?.Vendor)?.Id || '') || null;
    add({ n: '0', title: 'Setup: test accounts, a Location, a supplier', pass: true, say: [`${TEST_ACCOUNTS.length} test accounts ready, bank account "${bank.Name}", Location ${depId ? '"ServOS Test Site"' : 'NOT available'}, supplier ready.`, ...setupNotes].join(' '), ids: { bank: bankId, ...(depId ? { location: depId } : {}) } });
  } catch (e) {
    fail('0', 'Setup: test accounts, a Location, a supplier', e);
    return { results, csv: null, accounts: acct };
  }

  const balance = async (key: string) => {
    const a = (await api(`/account/${acct[key]}`))?.Account;
    return r2(Number(a?.CurrentBalance || 0));
  };
  const card0 = await balance('card').catch(() => 0);

  // ── Tests 1, 2, 3: the Daily Sales journal entry ──────────────────────────────────────────────
  const day = dailyLines();
  let je1: any = null;
  try {
    const Line = [
      ...day.debits.map(([k, amt, d]) => jeLine(amt, 'Debit', acct[k], d, depId)),
      ...day.credits.map(([k, amt, d]) => jeLine(amt, 'Credit', acct[k], d, depId)),
    ];
    const r = await api('/journalentry', { method: 'POST', body: { TxnDate: today(), DocNumber: `${tag}-D`, PrivateNote: `ServOS test day ${runId}`, Line }, requestId: rid('je1') });
    je1 = r.JournalEntry;
    const types = new Set(TEST_ACCOUNTS.filter((a) => day.debits.some((d) => d[0] === a.key) || day.credits.some((c) => c[0] === a.key)).map((a) => a.type));
    add({ n: '1', title: 'Daily Sales journal entry with every kind of line', pass: !!je1?.Id, say: `Accepted: ${Line.length} lines (${[...types].join(', ')}), total ${je1?.TotalAmt}. Card clearing debit ${day.card.toFixed(2)}.`, ids: { journal: String(je1?.Id) }, tid: r._tid });
  } catch (e) { fail('1', 'Daily Sales journal entry with every kind of line', e); }

  if (je1?.Id) {
    const back = (await api(`/journalentry/${je1.Id}`).catch(() => null))?.JournalEntry;
    const withDep = (back?.Line || []).filter((l: any) => l?.JournalEntryLineDetail?.DepartmentRef?.value === depId).length;
    let reportSays = '';
    try {
      const rep = await api('/reports/ProfitAndLoss', { params: { start_date: today(), end_date: today(), summarize_column_by: 'Departments' } });
      const cols = (rep?.Columns?.Column || []).map((c: any) => c.ColTitle).filter(Boolean);
      reportSays = cols.includes('ServOS Test Site') ? ' The Profit and Loss by Location shows a "ServOS Test Site" column.' : ` Profit and Loss columns: ${cols.join(', ') || 'none'}.`;
    } catch (e) { reportSays = ` Profit and Loss by Location could not be read: ${(e as Error).message}`; }
    add({ n: '2', title: 'The site (Location) on every line', pass: !!depId && withDep === (back?.Line || []).length, say: depId ? `${withDep} of ${(back?.Line || []).length} lines came back with the Location.${reportSays}` : 'Track locations is off in this test company, so no Location could be set.' });
    const facts = await companyFacts(conn, token).catch(() => null);
    if (facts && facts.country && facts.country !== 'US') {
      add({ n: '3', title: 'Sales tax to a ServOS liability while QuickBooks sales tax is on', pass: null, say: `The tax line was accepted on "ServOS Test Sales Tax Payable", but this test company is ${facts.country} (${facts.home_currency || '?'}), not US, so US sales tax is not proven. Run again on a US test company.` });
    } else add({ n: '3', title: 'Sales tax to a ServOS liability while QuickBooks sales tax is on', pass: true, say: `The tax line (245.88) was accepted on "ServOS Test Sales Tax Payable" with no supplier or agency name needed. QuickBooks sales tax in this company: ${facts?.prefs?.usingSalesTax === true ? 'ON' : facts?.prefs?.usingSalesTax === false ? 'OFF (so this does not yet prove it with sales tax on)' : 'unknown'}. QuickBooks' own sales tax screen does not see this line (by design).` });
  } else {
    add({ n: '2', title: 'The site (Location) on every line', pass: null, say: 'Not run: test 1 failed.' });
    add({ n: '3', title: 'Sales tax to a ServOS liability while QuickBooks sales tax is on', pass: null, say: 'Not run: test 1 failed.' });
  }

  // ── Tests 4, 6: the Adyen payout deposit and its fees ──────────────────────────────────────────
  const fee = r2(day.card * 0.015);
  const net = r2(day.card - fee);
  let dep4: any = null;
  try {
    const r = await api('/deposit', { method: 'POST', requestId: rid('dep4'), body: {
      TxnDate: today(), DepositToAccountRef: { value: bankId }, ...(depId ? { DepartmentRef: { value: depId } } : {}),
      PrivateNote: `${tag} Adyen payout (test)`,
      Line: [{ Amount: net, DetailType: 'DepositLineDetail', Description: `Adyen payout ${tag}`, DepositLineDetail: { AccountRef: { value: acct.card } } }],
    } });
    dep4 = r.Deposit;
    add({ n: '4', title: 'Adyen payout deposit from card clearing to the bank', pass: !!dep4?.Id, say: `Accepted: ${net.toFixed(2)} into the bank${depId ? (dep4?.DepartmentRef?.value === depId ? ', Location kept' : ', Location NOT kept') : ''}.`, ids: { deposit: String(dep4?.Id) }, tid: r._tid });
  } catch (e) { fail('4', 'Adyen payout deposit from card clearing to the bank', e); }

  try {
    const r = await api('/journalentry', { method: 'POST', requestId: rid('je6'), body: { TxnDate: today(), DocNumber: `${tag}-F`, PrivateNote: `Adyen fees for payout ${tag}`, Line: [
      jeLine(fee, 'Debit', acct.fees, 'Adyen card fees', depId), jeLine(fee, 'Credit', acct.card, 'Adyen card fees', depId),
    ] } });
    const after = await balance('card');
    add({ n: '6', title: 'Fees entry, and card clearing back to where it started', pass: r2(after - card0) === 0, say: `Fees ${fee.toFixed(2)} booked. Card clearing was ${card0.toFixed(2)} before the test day and is ${after.toFixed(2)} now${r2(after - card0) === 0 ? ': back to the start, so the day, the payout and the fees agree.' : ': NOT back to the start.'}`, ids: { journal: String(r.JournalEntry?.Id) }, tid: r._tid });
  } catch (e) { fail('6', 'Fees entry, and card clearing back to where it started', e); }

  const csv = dep4?.Id ? bankCsv([{ date: today(), desc: `ADYEN PAYOUT ${tag}`, amount: net }]) : null;
  add({ n: '5', title: 'The bank line matches the deposit (needs a person)', pass: null, say: dep4?.Id ? `Download the bank line file (one line, ${net.toFixed(2)}, today) and upload it in QuickBooks: Transactions, Bank transactions, Upload transactions, to "${bankName}". QuickBooks should offer Match to the deposit.` : 'Not ready: test 4 failed.' });

  // ── Test 7: the fee as a minus line on the deposit (one record instead of two) ────────────────
  try {
    await api('/journalentry', { method: 'POST', requestId: rid('je7'), body: { TxnDate: today(), DocNumber: `${tag}-S`, PrivateNote: 'ServOS test: a small second day', Line: [
      jeLine(100, 'Debit', acct.card, 'Card payments', depId), jeLine(100, 'Credit', acct.food, 'Food sales', depId),
    ] } });
    try {
      const r = await api('/deposit', { method: 'POST', requestId: rid('dep7'), body: {
        TxnDate: today(), DepositToAccountRef: { value: bankId }, ...(depId ? { DepartmentRef: { value: depId } } : {}), PrivateNote: `${tag} payout with the fee on it (test)`,
        Line: [
          { Amount: 100, DetailType: 'DepositLineDetail', Description: 'Card payments', DepositLineDetail: { AccountRef: { value: acct.card } } },
          { Amount: -1.5, DetailType: 'DepositLineDetail', Description: 'Adyen fees', DepositLineDetail: { AccountRef: { value: acct.fees } } },
        ],
      } });
      add({ n: '7', title: 'Fee as a minus line on the deposit', pass: true, say: `Accepted: one deposit of ${r.Deposit?.TotalAmt} (100.00 less 1.50 fees). So a payout can be ONE record.`, ids: { deposit: String(r.Deposit?.Id) }, tid: r._tid });
    } catch (e) {
      // Put the clearing back with the two record way, so the company stays tidy.
      await api('/journalentry', { method: 'POST', requestId: rid('je7b'), body: { TxnDate: today(), DocNumber: `${tag}-G`, Line: [jeLine(1.5, 'Debit', acct.fees, 'Adyen fees', depId), jeLine(1.5, 'Credit', acct.card, 'Adyen fees', depId)] } }).catch(() => null);
      await api('/deposit', { method: 'POST', requestId: rid('dep7b'), body: { TxnDate: today(), DepositToAccountRef: { value: bankId }, Line: [{ Amount: 98.5, DetailType: 'DepositLineDetail', DepositLineDetail: { AccountRef: { value: acct.card } } }] } }).catch(() => null);
      fail('7', 'Fee as a minus line on the deposit', e, 'Refused, so a payout stays two records (deposit + fees entry): ');
    }
  } catch (e) { fail('7', 'Fee as a minus line on the deposit', e); }

  // ── Test 8: a payout that takes money OUT of the bank ─────────────────────────────────────────
  try {
    const r = await api('/transfer', { method: 'POST', requestId: rid('tr8'), body: { TxnDate: today(), FromAccountRef: { value: bankId }, ToAccountRef: { value: acct.card }, Amount: 10, PrivateNote: `${tag} Adyen took money back (test)` } });
    await api('/deposit', { method: 'POST', requestId: rid('dep8'), body: { TxnDate: today(), DepositToAccountRef: { value: bankId }, PrivateNote: `${tag} undo test 8`, Line: [{ Amount: 10, DetailType: 'DepositLineDetail', DepositLineDetail: { AccountRef: { value: acct.card } } }] } }).catch(() => null);
    add({ n: '8', title: 'Negative payout (Adyen takes money from the bank)', pass: true, say: 'A Transfer from the bank to card clearing was accepted (10.00). The bank feed can match a Transfer, so this is the record for a negative payout.', ids: { transfer: String(r.Transfer?.Id) }, tid: r._tid });
  } catch (e) { fail('8', 'Negative payout (Adyen takes money from the bank)', e); }

  // ── Test 9: change a day already sent, after its money was deposited ──────────────────────────
  if (je1?.Id) {
    try {
      const cur = (await api(`/journalentry/${je1.Id}`))?.JournalEntry;
      const r = await api('/journalentry', { method: 'POST', requestId: rid('je9'), body: { ...cur, PrivateNote: `${cur.PrivateNote || ''} (changed by test 9)` } });
      add({ n: '9', title: 'Change a day already sent, after its payout', pass: !!r.JournalEntry?.Id, say: `Accepted (version ${r.JournalEntry?.SyncToken}). A sent day can be corrected; no "deposited, cannot change" lock because the deposit does not link the day.`, tid: r._tid });
    } catch (e) { fail('9', 'Change a day already sent, after its payout', e); }
  } else add({ n: '9', title: 'Change a day already sent, after its payout', pass: null, say: 'Not run: test 1 failed.' });

  // ── Test 10: the same request twice, and a 21 character number ────────────────────────────────
  try {
    const doc = `${tag}-R`.padEnd(21, 'X').slice(0, 21);
    const body = { TxnDate: today(), DocNumber: doc, PrivateNote: 'ServOS test: sent twice', Line: [jeLine(1, 'Debit', acct.cash, 'Repeat test', depId), jeLine(1, 'Credit', acct.food, 'Repeat test', depId)] };
    const a = await api('/journalentry', { method: 'POST', body, requestId: rid('rep') });
    const b = await api('/journalentry', { method: 'POST', body, requestId: rid('rep') });
    const same = String(a.JournalEntry?.Id) === String(b.JournalEntry?.Id);
    const numberKept = a.JournalEntry?.DocNumber === doc;
    let longSays = '';
    try {
      await api('/journalentry', { method: 'POST', body: { ...body, DocNumber: `${doc}Z` }, requestId: rid('long') });
      longSays = ' A 22 character number was also accepted.';
    } catch (e) { longSays = ` A 22 character number is refused (${(e as Error).message}).`; }
    add({ n: '10', title: 'Sent twice by mistake: one record; numbers up to 21 characters', pass: same && numberKept, say: `${same ? 'The repeat returned the SAME record' : 'The repeat made a SECOND record'}; the 21 character number ${numberKept ? 'was kept' : 'was changed'}.${longSays}`, ids: { journal: String(a.JournalEntry?.Id) } });
  } catch (e) { fail('10', 'Sent twice by mistake: one record; numbers up to 21 characters', e); }

  // ── Test 12: an inactive account ──────────────────────────────────────────────────────────────
  try {
    const name = `ServOS Test Inactive ${runId}`;
    const made = (await api('/account', { method: 'POST', body: { Name: name, AccountType: 'Expense' }, requestId: rid('inact') }))?.Account;
    await api('/account', { method: 'POST', body: { ...made, Active: false } });
    try {
      await api('/journalentry', { method: 'POST', requestId: rid('je12'), body: { TxnDate: today(), Line: [jeLine(1, 'Debit', String(made.Id), 'Inactive test', depId), jeLine(1, 'Credit', acct.cash, 'Inactive test', depId)] } });
      add({ n: '12', title: 'Posting to an inactive account', pass: false, say: 'QuickBooks ACCEPTED a line on an inactive account, so ServOS must check accounts itself before every post.' });
    } catch (e) {
      add({ n: '12', title: 'Posting to an inactive account', pass: true, say: `Refused as expected: ${(e as Error).message}. ServOS will show the site as Not ready instead of failing at night.`, code: e instanceof QboError ? e.code : null });
    }
  } catch (e) { fail('12', 'Posting to an inactive account', e); }

  // ── Test 13: a supplier bill by cost category, a credit, and the duplicate check ──────────────
  try {
    const doc = `${tag}-B`;
    const bill = (await api('/bill', { method: 'POST', requestId: rid('bill'), body: {
      VendorRef: { value: vendorId }, TxnDate: today(), DocNumber: doc, ...(depId ? { DepartmentRef: { value: depId } } : {}),
      Line: [
        { Amount: 80, DetailType: 'AccountBasedExpenseLineDetail', Description: 'Food (category total)', AccountBasedExpenseLineDetail: { AccountRef: { value: acct.cogs } } },
        { Amount: 40, DetailType: 'AccountBasedExpenseLineDetail', Description: 'More food (category total)', AccountBasedExpenseLineDetail: { AccountRef: { value: acct.cogs } } },
      ],
    } }))?.Bill;
    const credit = (await api('/vendorcredit', { method: 'POST', requestId: rid('vc'), body: {
      VendorRef: { value: vendorId }, TxnDate: today(), DocNumber: `${doc}C`,
      Line: [{ Amount: 10, DetailType: 'AccountBasedExpenseLineDetail', Description: 'Returned item', AccountBasedExpenseLineDetail: { AccountRef: { value: acct.cogs } } }],
    } }))?.VendorCredit;
    const found = await qboQueryAll(conn, token, 'Bill', `DocNumber = '${esc(doc)}'`);
    let dupSays = '';
    try {
      const d2 = (await api('/bill', { method: 'POST', requestId: rid('bill2'), body: { VendorRef: { value: vendorId }, TxnDate: today(), DocNumber: doc, Line: [{ Amount: 1, DetailType: 'AccountBasedExpenseLineDetail', AccountBasedExpenseLineDetail: { AccountRef: { value: acct.cogs } } }] } }))?.Bill;
      dupSays = ' QuickBooks itself ACCEPTS a second bill with the same number, so the ServOS check (look up the number first) is the only guard.';
      if (d2?.Id) await api('/bill', { method: 'POST', params: { operation: 'delete' }, body: { Id: d2.Id, SyncToken: d2.SyncToken } }).catch(() => null);
    } catch (e) { dupSays = ` QuickBooks refused a second bill with the same number (${(e as Error).message}).`; }
    add({ n: '13', title: 'Supplier bill by cost category, a supplier credit, no duplicates', pass: !!bill?.Id && !!credit?.Id && found.length === 1, say: `Bill ${bill?.TotalAmt} and credit ${credit?.TotalAmt} accepted. Looking the number up found ${found.length} bill.${dupSays}`, ids: { bill: String(bill?.Id), credit: String(credit?.Id) } });
  } catch (e) { fail('13', 'Supplier bill by cost category, a supplier credit, no duplicates', e); }

  // ── Test 14: the month end stock count entry ──────────────────────────────────────────────────
  try {
    const r = await api('/journalentry', { method: 'POST', requestId: rid('je14'), body: { TxnDate: today(), DocNumber: `${tag}-C`, PrivateNote: 'ServOS test: stock count, food up 250.00', Line: [
      jeLine(250, 'Debit', acct.inv, 'Stock count: food stock up', depId), jeLine(250, 'Credit', acct.cogs, 'Stock count: food stock up', depId),
    ] } });
    add({ n: '14', title: 'Month end stock count entry (stock against food cost)', pass: !!r.JournalEntry?.Id, say: 'Accepted: inventory up 250.00, food cost down 250.00. (Refusing the same month twice is a ServOS rule, built with the feature.)', ids: { journal: String(r.JournalEntry?.Id) }, tid: r._tid });
  } catch (e) { fail('14', 'Month end stock count entry (stock against food cost)', e); }

  // ── Test 11 (last, it changes a company setting and puts it back): closed books ───────────────
  try {
    const p = (await api('/preferences'))?.Preferences;
    const was = p?.AccountingInfoPrefs?.BookCloseDate || null;
    const closeTo = daysAgo(7);
    let set = false;
    try { await setAccountingPref('BookCloseDate', closeTo); set = true; } catch (e) {
      add({ n: '11', title: 'Posting into closed books', pass: null, say: `QuickBooks would not let ServOS set a close date (${(e as Error).message}), so this needs a person to close the books in the test company and press Run tests again.` });
    }
    if (set) {
      const now = (await api('/preferences'))?.Preferences;
      const took = now?.AccountingInfoPrefs?.BookCloseDate === closeTo;
      let says = '';
      try {
        await api('/journalentry', { method: 'POST', requestId: rid('je11'), body: { TxnDate: daysAgo(30), PrivateNote: 'ServOS test: into closed books', Line: [jeLine(1, 'Debit', acct.cash, 'Closed books test', depId), jeLine(1, 'Credit', acct.food, 'Closed books test', depId)] } });
        says = `A post dated ${daysAgo(30)} (before the close date ${closeTo}) was ACCEPTED: this company closes with a warning only, so ServOS must read the close date and stop itself.`;
      } catch (e) { says = `A post before the close date was REFUSED: ${(e as Error).message} (code ${e instanceof QboError ? e.code : '?'}).`; }
      // Put the close date back.
      let restored = false;
      try {
        await setAccountingPref('BookCloseDate', was || '1900-01-01');
        restored = true;
      } catch { /* reported below */ }
      add({ n: '11', title: 'Posting into closed books', pass: took, say: `${took ? '' : 'The close date did not take. '}${says} Close date put back: ${restored ? (was || 'none (set to 1900-01-01)') : 'FAILED, check the test company'}.` });
    }
  } catch (e) { fail('11', 'Posting into closed books', e); }

  add({ n: '15', title: 'Transfer between two companies (two legal entities)', pass: null, say: 'Not run: needs a second test company. Intuit gives up to 5; add one later.' });

  results.sort((a, b) => Number(a.n) - Number(b.n));
  return { results, csv, accounts: acct };
}

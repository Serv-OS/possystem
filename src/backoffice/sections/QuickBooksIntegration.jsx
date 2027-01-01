// src/backoffice/sections/QuickBooksIntegration.jsx
//
// Back Office -> Settings -> "QuickBooks (accounting)". 5.12.131, QuickBooks slice 1:
//   Connection  connect this site to a QuickBooks company (or use one this company already
//               connected), see it is working, disconnect (the last site revokes at Intuit)
//   Setup       the site's QuickBooks Location and the accounts its money goes to; one press
//               makes the ServOS accounts; what is still missing. D1 (5.12.137): the US daily
//               sales accounts (sales tax, tips, comps, over and short, the bank Adyen pays
//               into), an Income account per menu category, and the site is Not ready while its
//               currency is not the company's or any line has no account
//   Daily sales 5.12.138 (D2): each business day as one journal entry, the Xero way: Check figures,
//               Send to QuickBooks / Send again, the days sent, and the morning post switch
//   Bills       5.12.141 (D5): posted supplier invoices as Bills, credit notes as Vendor Credits;
//               Setup has a Purchases account and a cost account per company stock category
//   Sales tax   5.12.144 (D4): the sales tax report for filing: each tax line by name, place and
//               rate (taxable sales, tax, refunds, what it did not cover), each day beside the
//               journal entry sent, and a CSV for the accountant. Reads only.
//   Tests       5.12.134, TEST companies only: posts the US model's test records (daily journal,
//               payout deposit, fees, bills, stock count...) and shows what passed
// Nothing posts to a live company yet: sales are slice 2. Tokens never reach the browser.

import { useCallback, useEffect, useRef, useState } from 'react';
import { tabVenue } from '../../store';
import { salesTaxCsv } from '../../../supabase/functions/_shared/salesTaxReport.js';
import { qboStatus, qboOAuthStart, qboOAuthFinish, qboLinkCompany, qboDisconnect, qboOptions, qboSaveSetup, qboMakeAccounts, qboMakeLocation, qboRunTests, qboLastTests, qboDayPreview, qboDayPost, qboDayHistory, qboDaySettings, qboBillsList, qboSendBill, qboSendCredit, qboBillsSettings, qboStockPreview, qboStockSend, qboTaxReport, methodLabel, accountsForRole, TRACK_LOCATIONS_STEPS } from '../../lib/qbo';
import { activeText } from '../../lib/venueWords.js';   // 5.12.314: UK and US words
import HallBooksNote from './HallBooksNote';

const S = {
  h1: { fontSize: 22, fontWeight: 800, color: 'var(--t1)', margin: 0, letterSpacing: '-.01em' },
  sub: { fontSize: 13, color: 'var(--t3)', marginTop: 4, marginBottom: 18, maxWidth: 660, lineHeight: 1.5 },
  card: { border: '1px solid var(--bdr)', borderRadius: 14, background: 'var(--bg1)', padding: 20, marginBottom: 14, maxWidth: 660 },
  h2: { fontSize: 15, fontWeight: 800, color: 'var(--t1)', margin: '0 0 10px' },
  btn: { padding: '11px 18px', borderRadius: 10, border: 'none', cursor: 'pointer', fontSize: 14, fontWeight: 800, fontFamily: 'inherit', background: '#2CA01C', color: '#fff' },
  acc: { padding: '10px 16px', borderRadius: 10, border: 'none', cursor: 'pointer', fontSize: 13.5, fontWeight: 800, fontFamily: 'inherit', background: 'var(--acc)', color: '#0b0c10' },
  ghost: { padding: '9px 14px', borderRadius: 9, cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit', background: 'transparent', color: 'var(--t2)', border: '1px solid var(--bdr2)' },
  note: { fontSize: 12.5, color: 'var(--t3)', lineHeight: 1.55 },
  row: { display: 'grid', gridTemplateColumns: '170px 1fr', gap: 12, alignItems: 'center', marginBottom: 10 },
  label: { fontSize: 13, fontWeight: 700, color: 'var(--t2)' },
  sel: { width: '100%', boxSizing: 'border-box', border: '1px solid var(--bdr2)', borderRadius: 9, padding: '8px 10px', fontSize: 13, fontFamily: 'inherit', color: 'var(--t1)', background: 'var(--bg2)', outline: 'none' },
  pill: (bg, fg) => ({ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 10px', borderRadius: 999, fontSize: 12, fontWeight: 800, background: bg, color: fg }),
  banner: (ok) => ({ padding: '10px 14px', borderRadius: 10, fontSize: 13, fontWeight: 700, marginBottom: 14, maxWidth: 660, background: ok ? 'rgba(46,143,78,.14)' : 'rgba(200,60,60,.14)', color: ok ? '#2f8f4e' : '#c33', border: `1px solid ${ok ? 'rgba(46,143,78,.3)' : 'rgba(200,60,60,.3)'}` }),
  tab: (on) => ({ padding: '8px 14px', borderRadius: 9, cursor: 'pointer', fontSize: 13, fontWeight: 800, fontFamily: 'inherit', border: `1px solid ${on ? 'var(--acc)' : 'var(--bdr2)'}`, background: on ? 'var(--acc)' : 'transparent', color: on ? '#0b0c10' : 'var(--t2)' }),
};

const FLASH = {
  connected: [true, 'Connected to QuickBooks.'],
  get denied() { return [false, activeText('QuickBooks was not connected: the sign in was [[cancelled]].')]; },
  expired: [false, 'That took too long. Press Connect again.'],
  invalid: [false, 'QuickBooks did not send back what ServOS needs. Press Connect again.'],
  other_company: [false, 'That QuickBooks company is already used by another ServOS customer, so it cannot be connected here.'],
  finishing: [true, 'Connecting to QuickBooks...'],
  other_user: [false, 'This QuickBooks sign in was started by someone else, so it was not connected. Press Connect yourself.'],
  error: [false, 'QuickBooks could not be connected. Press Connect again, and tell ServOS if it keeps failing.'],
};

const finishedCodes = new Set();

const fmtDate = (s) => { try { return new Date(s).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); } catch { return s; } };

function AccountSelect({ value, onChange, accounts, allow, suggestName, emptyText }) {
  const list = accountsForRole(accounts, allow);
  return (
    <select value={value || ''} onChange={(e) => onChange(e.target.value)} style={S.sel}>
      <option value="">{emptyText || (suggestName ? `Not chosen (press Make the ServOS accounts for "${suggestName}")` : 'Not chosen')}</option>
      {list.map((a) => <option key={a.id} value={a.id}>{a.number ? `${a.number} ` : ''}{a.fullName} ({a.type})</option>)}
    </select>
  );
}

// D1: an Income account per menu category. A sub category follows its parent's account unless
// it has its own; a category with neither posts to Sales (everything else). Last 14 days of
// sales beside each, so the busy ones are done first.
function SalesCategories({ opts, mapping, setCat, allCats, setAllCats }) {
  const cats = opts.categories?.list || [];
  const byId = new Map(cats.map((c) => [c.id, c]));
  const accName = (id) => { const a = (opts.accounts || []).find((x) => x.id === id); return a ? a.fullName : null; };
  const inherited = (c) => {
    const seen = new Set();
    for (let p = byId.get(c.parentId); p && !seen.has(p.id); p = byId.get(p.parentId)) {
      seen.add(p.id);
      if (mapping.categories?.[p.id]) return { from: p.label, name: accName(mapping.categories[p.id]) };
    }
    return null;
  };
  const otherName = accName(mapping.accounts?.otherSales) || 'Sales (everything else)';
  const money = (n) => { try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: opts.siteCurrency || 'USD' }).format(n); } catch { return n.toFixed(2); } };
  const sold = cats.filter((c) => c.sales > 0);
  const shown = allCats ? cats : sold;
  return (
    <>
      <div style={{ ...S.h2, fontSize: 13.5, margin: '22px 0 4px' }}>Sales categories</div>
      <div style={{ ...S.note, marginBottom: 10 }}>
        Choose an Income account for each menu category, for example Food Sales or Beer Sales. A category you leave posts to
        <b> {otherName}</b>. A sub category follows its parent. Sales are the last 14 days, before discounts.
      </div>
      {opts.categories?.error && <div style={{ ...S.banner(false), marginBottom: 10 }}>Could not read this site's sales: {opts.categories.error}</div>}
      {!cats.length && !opts.categories?.error && <div style={S.note}>This site has no menu categories yet.</div>}
      {cats.length > 0 && !sold.length && !allCats && <div style={{ ...S.note, marginBottom: 8 }}>No sales in the last 14 days.</div>}
      {shown.map((c) => {
        const inh = inherited(c);
        return (
          <div key={c.id} style={S.row}>
            <div>
              <div style={S.label}>{c.label}</div>
              <div style={{ fontSize: 11.5, color: 'var(--t3)' }}>{c.sales > 0 ? money(c.sales) : 'No sales in 14 days'}</div>
            </div>
            <AccountSelect value={mapping.categories?.[c.id]} onChange={(id) => setCat(c.id, id)} accounts={opts.accounts} allow={opts.categoryAllow || ['Income']}
              emptyText={inh ? `Same as ${inh.from} (${inh.name || 'its account'})` : `${otherName}`} />
          </div>
        );
      })}
      {cats.length > sold.length && (
        <button style={{ ...S.ghost, marginTop: 4 }} onClick={() => setAllCats(!allCats)}>
          {allCats ? 'Show only categories with sales' : `Show all ${cats.length} categories`}
        </button>
      )}
    </>
  );
}

// D2: one business day as a journal entry. Check figures reads the day and shows every line;
// Send puts it in QuickBooks (or changes the one sent before). The bookkeeper records each
// Adyen bank payout as a Transfer from card clearing, as in Xero.
const yesterday = () => { const d = new Date(Date.now() - 86400000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const STATUS = {
  ok: ['In QuickBooks', 'rgba(46,143,78,.14)', '#2f8f4e'], error: ['Failed', 'rgba(200,60,60,.14)', '#c33'], sending: ['Sending', 'rgba(90,120,220,.14)', '#4a63c9'],
  waiting: ['Waiting for card fees', 'rgba(240,160,40,.16)', '#c27a12'], not_ready: ['Not sent', 'rgba(200,60,60,.14)', '#c33'], empty: ['No sales', 'rgba(120,120,120,.14)', 'var(--t2)'],
};
function DailySales({ locId, company }) {
  const [date, setDate] = useState(yesterday());
  const [entry, setEntry] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);
  const [hist, setHist] = useState(null);
  const [startDate, setStartDate] = useState('');
  const loadHist = useCallback(async () => {
    try { const h = await qboDayHistory(locId); setHist(h); setStartDate(h.startDate || yesterday()); } catch (e) { setMsg([false, e.message || 'Could not read the days sent.']); }
  }, [locId]);
  useEffect(() => { loadHist(); }, [loadHist]);
  const check = async (d = date) => {
    setBusy('check'); setMsg(null); setEntry(null);
    try { setEntry(await qboDayPreview(locId, d)); } catch (e) { setMsg([false, e.message || 'Could not read the day.']); } finally { setBusy(''); }
  };
  const send = async () => {
    const again = entry?.sent?.qboId;
    if (!window.confirm(again ? `Change the ${date} entry already in ${company || 'QuickBooks'} to these figures?` : `Send ${date} to ${company || 'QuickBooks'} as one journal entry?`)) return;
    setBusy('send'); setMsg(null);
    try {
      const r = await qboDayPost(locId, date);
      if (r.already) setMsg([true, r.message || 'Already in QuickBooks with these figures.']);
      else if (r.ok) setMsg([true, `${r.changed ? 'Changed' : 'Sent'}: journal entry ${r.number} is in ${company || 'QuickBooks'}.`]);
      else setMsg([false, r.error || 'Not sent.']);
      await Promise.all([loadHist(), check(date)]);
    } catch (e) { setMsg([false, `${e.message || 'Not sent.'}${e.tid ? ` (Intuit reference ${e.tid})` : ''}`]); } finally { setBusy(''); }
  };
  const saveAuto = async (on) => {
    setBusy('auto'); setMsg(null);
    try { await qboDaySettings(locId, on, startDate || null); await loadHist(); setMsg([true, on ? `Each morning, ServOS sends the day before (from ${startDate}).` : 'The morning post is off.']); }
    catch (e) { setMsg([false, e.message || 'Could not save.']); } finally { setBusy(''); }
  };
  const e = entry?.entry;
  const fmt = (n) => (n ? Number(n).toFixed(2) : '');
  return (
    <>
      {msg && <div style={S.banner(msg[0])}>{msg[1]}</div>}
      <div style={{ ...S.card, maxWidth: 820 }}>
        <div style={S.h2}>Send a day</div>
        <div style={{ ...S.note, marginBottom: 12 }}>
          One journal entry per business day: sales by category, discounts, sales tax, tips, gift cards and each kind of payment into its
          clearing account, card fees taken off card clearing. When Adyen pays the bank, record that bank line in QuickBooks as a
          <b> Transfer</b> from card clearing, as in Xero.
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <input type="date" value={date} max={yesterday()} onChange={(ev) => { setDate(ev.target.value); setEntry(null); }} style={{ ...S.sel, width: 170 }} />
          <button style={S.acc} disabled={!!busy || !date} onClick={() => check()}>{busy === 'check' ? 'Reading the day...' : 'Check figures'}</button>
          {e && !e.stop && (
            <button style={S.btn} disabled={!!busy} onClick={send}>{busy === 'send' ? 'Sending...' : entry.sent?.qboId ? 'Send again' : 'Send to QuickBooks'}</button>
          )}
        </div>
        {e && (
          <div style={{ marginTop: 16 }}>
            {entry.sent?.qboId && (
              <div style={{ ...S.note, marginBottom: 8 }}>
                Sent {fmtDate(entry.sent.at)} as {entry.sent.number}. {entry.changed ? <b style={{ color: '#c27a12' }}>The day has changed since: press Send again to update it.</b> : 'The figures have not changed since.'}
              </div>
            )}
            {e.stop && <div style={S.banner(false)}>{e.stop}</div>}
            {e.wait && <div style={{ ...S.note, marginBottom: 8, color: '#c27a12' }}>{e.wait.message}</div>}
            {e.warnings?.length > 0 && (
              <ul style={{ margin: '0 0 10px', paddingLeft: 18, color: 'var(--t2)', fontSize: 12.5, lineHeight: 1.6 }}>{e.warnings.map((w, i) => <li key={i}>{w.message}</li>)}</ul>
            )}
            {e.lines.length > 0 && (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead><tr style={{ textAlign: 'left', color: 'var(--t3)', fontSize: 12 }}>
                  <th style={{ padding: '6px 4px' }}>Line</th><th style={{ padding: '6px 4px' }}>Account</th><th style={{ padding: '6px 4px', textAlign: 'right' }}>Debit</th><th style={{ padding: '6px 4px', textAlign: 'right' }}>Credit</th>
                </tr></thead>
                <tbody>
                  {e.lines.map((l, i) => (
                    <tr key={i} style={{ borderTop: '1px solid var(--bdr)' }}>
                      <td style={{ padding: '6px 4px', color: 'var(--t1)' }}>{l.description}</td>
                      <td style={{ padding: '6px 4px', color: l.accountName ? 'var(--t2)' : '#c33' }}>{l.accountName || 'No account'}</td>
                      <td style={{ padding: '6px 4px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmt(l.debit)}</td>
                      <td style={{ padding: '6px 4px', textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{fmt(l.credit)}</td>
                    </tr>
                  ))}
                  <tr style={{ borderTop: '2px solid var(--bdr2)', fontWeight: 800 }}>
                    <td style={{ padding: '6px 4px' }} colSpan={2}>Total {e.totals.debit === e.totals.credit ? '(balances)' : '(does NOT balance)'}</td>
                    <td style={{ padding: '6px 4px', textAlign: 'right' }}>{Number(e.totals.debit).toFixed(2)}</td>
                    <td style={{ padding: '6px 4px', textAlign: 'right' }}>{Number(e.totals.credit).toFixed(2)}</td>
                  </tr>
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>

      <div style={{ ...S.card, maxWidth: 820 }}>
        <div style={S.h2}>Each morning</div>
        <div style={{ ...S.note, marginBottom: 10 }}>
          ServOS sends the day before about 4 hours after it ends, from the first day you choose. A day waits (up to 16 hours) for card fees still on their way.
          A day that is not ready is not sent and shows here.
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <span style={S.label}>First day</span>
          <input type="date" value={startDate} onChange={(ev) => setStartDate(ev.target.value)} style={{ ...S.sel, width: 170 }} disabled={!!hist?.autoDaily} />
          {hist?.autoDaily
            ? <button style={S.ghost} disabled={!!busy} onClick={() => saveAuto(false)}>{busy === 'auto' ? 'Saving...' : 'Switch the morning post off'}</button>
            : <button style={S.acc} disabled={!!busy || !startDate} onClick={() => saveAuto(true)}>{busy === 'auto' ? 'Saving...' : 'Switch the morning post on'}</button>}
          {hist?.autoDaily && <span style={S.pill('rgba(46,143,78,.14)', '#2f8f4e')}>On from {hist.startDate}</span>}
        </div>
      </div>

      <div style={{ ...S.card, maxWidth: 820 }}>
        <div style={S.h2}>Days sent</div>
        {!hist && <div style={S.note}>Reading...</div>}
        {hist && !hist.days.length && <div style={S.note}>No day has been sent yet.</div>}
        {hist?.days?.map((d) => {
          const st = STATUS[d.status] || [d.status, 'rgba(120,120,120,.14)', 'var(--t2)'];
          return (
            <div key={d.date} style={{ display: 'grid', gridTemplateColumns: '110px 160px 1fr auto', gap: 10, alignItems: 'center', padding: '8px 0', borderTop: '1px solid var(--bdr)' }}>
              <div style={{ fontWeight: 800, color: 'var(--t1)' }}>{d.date}</div>
              <div><span style={S.pill(st[1], st[2])}>{st[0]}</span></div>
              <div style={S.note}>
                {d.status === 'ok' ? `${d.number}${d.totals ? `, sales ${Number(d.totals.sales || 0).toFixed(2)}` : ''}${d.auto ? ', sent by the morning post' : ''}` : (d.message || '')}
              </div>
              <button style={S.ghost} onClick={() => { setDate(d.date); check(d.date); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>Check</button>
            </div>
          );
        })}
      </div>
    </>
  );
}

// D5: Setup, Supplier bills: where a posted supplier invoice's lines go in QuickBooks.
function SupplierBillsSetup({ opts, mapping, setBill, setStockCat }) {
  const cost = opts.costAllow || ['Cost of Goods Sold', 'Expense', 'Other Expense'];
  const accName = (id) => (opts.accounts || []).find((x) => x.id === id)?.fullName || null;
  const purchasesName = accName(mapping.bills?.purchases) || 'Purchases';
  return (
    <>
      <div style={{ ...S.h2, fontSize: 13.5, margin: '22px 0 4px' }}>Supplier bills</div>
      <div style={{ ...S.note, marginBottom: 10 }}>
        Each posted supplier invoice goes to QuickBooks as a Bill, each supplier credit note as a Supplier credit. A line goes to the
        cost account of its stock category, else to Purchases. Tax on an invoice goes to Purchases.
      </div>
      <div style={S.row}>
        <div><div style={S.label}>Purchases</div><div style={{ fontSize: 11.5, color: 'var(--t3)' }}>Lines with no stock category, and tax.</div></div>
        <AccountSelect value={mapping.bills?.purchases} onChange={(id) => setBill('purchases', id)} accounts={opts.accounts} allow={cost} suggestName="ServOS Purchases" />
      </div>
      <div style={S.row}>
        <div><div style={S.label}>Stock on hand</div><div style={{ fontSize: 11.5, color: 'var(--t3)' }}>For the month end stock journal (Bills tab).</div></div>
        <AccountSelect value={mapping.bills?.inventory} onChange={(id) => setBill('inventory', id)} accounts={opts.accounts} allow={['Other Current Asset']} suggestName="ServOS Stock on Hand" />
      </div>
      {(opts.stockCategories || []).map((c) => (
        <div key={c.id} style={S.row}>
          <div style={S.label}>{c.name}</div>
          <AccountSelect value={mapping.bills?.categories?.[c.id]} onChange={(id) => setStockCat(c.id, id)} accounts={opts.accounts} allow={cost} emptyText={purchasesName} />
        </div>
      ))}
      {!(opts.stockCategories || []).length && <div style={S.note}>This company has no stock categories yet (Purchasing), so every line goes to Purchases.</div>}
    </>
  );
}

// D5 part 2: the month end stock journal, the Xero way: a LOCKED month's stock movement between
// Stock on hand and Purchases, one entry per site per month.
const lastMonth = () => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };
function MonthEndStock({ locId, company }) {
  const [month, setMonth] = useState(lastMonth());
  const [v, setV] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);
  const check = async () => {
    setBusy('check'); setMsg(null); setV(null);
    try { setV(await qboStockPreview(locId, month)); } catch (e) { setMsg([false, e.message || 'Could not read the month.']); } finally { setBusy(''); }
  };
  const send = async () => {
    if (!window.confirm(`Post the ${v.words} stock journal to ${company || 'QuickBooks'}? QuickBooks has no draft journals, so it is posted straight away.`)) return;
    setBusy('send'); setMsg(null);
    try {
      const r = await qboStockSend(locId, month);
      setMsg([true, r.already ? `${v.words} is already in QuickBooks with this movement.` : `${r.changed ? 'Changed' : 'Posted'}: the ${v.words} stock journal is in ${company || 'QuickBooks'}.`]);
      setV(await qboStockPreview(locId, month));
    } catch (e) { setMsg([false, `${e.message || 'Not sent.'}${e.tid ? ` (Intuit reference ${e.tid})` : ''}`]); } finally { setBusy(''); }
  };
  const m2 = (n) => Number(n || 0).toFixed(2);
  return (
    <div style={{ ...S.card, maxWidth: 820 }}>
      <div style={S.h2}>Month end stock</div>
      <div style={{ ...S.note, marginBottom: 10 }}>
        From a month locked in Inventory, Counts: the change in stock value goes between Stock on hand and Purchases, as the Xero closing stock journal.
        A rise in stock lowers food cost; a fall raises it.
      </div>
      {msg && <div style={S.banner(msg[0])}>{msg[1]}</div>}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setV(null); }} style={{ ...S.sel, width: 170 }} />
        <button style={S.acc} disabled={!!busy || !month} onClick={check}>{busy === 'check' ? 'Reading the month...' : 'Check figures'}</button>
        {v && !v.blocked?.length && <button style={S.btn} disabled={!!busy} onClick={send}>{busy === 'send' ? 'Sending...' : v.sent ? 'Send again' : 'Send to QuickBooks'}</button>}
      </div>
      {v && (
        <div style={{ marginTop: 12, fontSize: 13, color: 'var(--t2)', lineHeight: 1.7 }}>
          <div><b>{v.words}</b>: {v.locked ? 'locked' : 'not locked'}. Opening stock {m2(v.opening)}, closing stock {m2(v.closing)}, movement <b>{m2(v.movement)}</b>.</div>
          {v.sent && <div>In QuickBooks since {fmtDate(v.sent.at)} (movement {m2(v.sent.movement)}).</div>}
          {v.blocked?.length > 0 && <div style={{ color: '#c33', fontWeight: 700 }}>{v.blocked.join(' ')}</div>}
        </div>
      )}
    </div>
  );
}

// D4 (5.12.144): the sales tax report for filing, for a month or a quarter.
const ymdOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function lastPeriod(kind) {
  const now = new Date();
  if (kind === 'quarter') {
    const q = Math.floor(now.getMonth() / 3);
    const start = new Date(now.getFullYear(), q * 3 - 3, 1);
    return [ymdOf(start), ymdOf(new Date(start.getFullYear(), start.getMonth() + 3, 0))];
  }
  const start = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return [ymdOf(start), ymdOf(new Date(start.getFullYear(), start.getMonth() + 1, 0))];
}
const DAY_STATE = { same: ['Same', '#2f8f4e'], different: ['Different: press Send again on Daily sales', '#c33'], not_sent: ['Not sent', 'var(--amber)'], nothing: ['No sales', 'var(--t4)'] };
function SalesTax({ locId }) {
  const [[from, to], setRange] = useState(lastPeriod('month'));
  const [v, setV] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const run = async () => {
    setBusy(true); setErr(''); setV(null);
    try { setV(await qboTaxReport(locId, from, to)); } catch (e) { setErr(e.message || 'Could not read the period.'); } finally { setBusy(false); }
  };
  const pick = (r) => { setRange(r); setV(null); };
  const m2 = (n) => (Number(n || 0) / 100).toFixed(2);
  const rate = (l) => (l.rate == null ? 'per unit' : `${l.rate}%`);
  const rep = v?.report;
  const csv = () => {
    const blob = new Blob([salesTaxCsv(rep, { siteName: v.siteName, from: v.from, to: v.to, currency: v.currency })], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `sales-tax-${(v.siteName || 'site').replace(/[^a-z0-9]+/gi, '-').toLowerCase()}-${v.from}-to-${v.to}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  };
  const th = { textAlign: 'right', padding: '6px 8px', fontSize: 12, color: 'var(--t3)', fontWeight: 800, borderBottom: '1px solid var(--bdr)' };
  const td = { textAlign: 'right', padding: '6px 8px', fontSize: 13, color: 'var(--t1)', borderBottom: '1px solid var(--bdr)' };
  const daysOff = rep ? rep.daysSent.filter((d) => d.state === 'different' || d.state === 'not_sent') : [];
  return (
    <div style={{ ...S.card, maxWidth: 980 }}>
      <div style={S.h2}>Sales tax for filing</div>
      <div style={{ ...S.note, marginBottom: 10 }}>
        Each tax the POS charged at this site, by its name, place and rate: the taxable sales, the tax, and the refunds, for the period you file.
        The tax owed is the same figure as the sales tax lines of the daily entries sent to QuickBooks.
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button style={S.ghost} disabled={busy} onClick={() => pick(lastPeriod('month'))}>Last month</button>
        <button style={S.ghost} disabled={busy} onClick={() => pick(lastPeriod('quarter'))}>Last quarter</button>
        <input type="date" value={from} onChange={(e) => pick([e.target.value, to])} style={{ ...S.sel, width: 160 }} />
        <span style={S.note}>to</span>
        <input type="date" value={to} onChange={(e) => pick([from, e.target.value])} style={{ ...S.sel, width: 160 }} />
        <button style={S.acc} disabled={busy || !from || !to} onClick={run}>{busy ? 'Reading the period...' : 'Show'}</button>
        {rep && <button style={S.ghost} onClick={csv}>Download for the accountant (CSV)</button>}
      </div>
      {err && <div style={{ ...S.banner(false), marginTop: 12 }}>{err}</div>}
      {rep && (
        <div style={{ marginTop: 14 }}>
          {rep.notRecorded.length > 0 && <div style={{ color: '#c33', fontWeight: 700, fontSize: 13, marginBottom: 6 }}>{rep.notRecorded.length === 1 ? '1 sale has' : `${rep.notRecorded.length} sales have`} no tax recorded: {rep.notRecorded.slice(0, 12).join(', ')}{rep.notRecorded.length > 12 ? ' and more' : ''}. Their tax is read from the check total; fix them before you file.</div>}
          {rep.unsavedCount > 0 && <div style={{ color: 'var(--amber)', fontSize: 13, marginBottom: 6 }}>{rep.unsavedCount === 1 ? '1 sale' : `${rep.unsavedCount} sales`} charged tax but saved no tax lines (an older POS). Their tax is shown on its own line.</div>}
          {!rep.check.ok && <div style={{ color: '#c33', fontWeight: 700, fontSize: 13, marginBottom: 6 }}>The tax lines ({m2(rep.check.lines)}) do not add up to the tax booked ({m2(rep.check.booked)}). Tell ServOS support before you file.</div>}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10, margin: '6px 0 14px' }}>
            {[['Sales after discounts, before tax', rep.totals.sales], ['Sales with no tax', rep.totals.noTax], ['Tax charged', rep.sales.tax], ['Tax refunded', rep.refunds.tax], ['Tax owed', rep.totals.tax]].map(([k, n]) => (
              <div key={k} style={{ border: '1px solid var(--bdr)', borderRadius: 10, padding: '10px 12px' }}>
                <div style={{ fontSize: 12, color: 'var(--t3)', fontWeight: 700 }}>{k}</div>
                <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--t1)' }}>{m2(n)}</div>
              </div>
            ))}
          </div>
          {rep.lines.length === 0
            ? <div style={S.note}>No tax was charged in this period.</div>
            : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                  <thead><tr>
                    <th style={{ ...th, textAlign: 'left' }}>Tax</th><th style={{ ...th, textAlign: 'left' }}>Place</th><th style={th}>Rate</th>
                    <th style={th}>Taxable sales</th><th style={th}>Tax charged</th><th style={th}>Refunds taxable</th><th style={th}>Tax refunded</th>
                    <th style={th}>Net taxable</th><th style={th}>Net tax</th><th style={th}>Sales it did not cover</th>
                  </tr></thead>
                  <tbody>
                    {rep.lines.map((l) => (
                      <tr key={l.key}>
                        <td style={{ ...td, textAlign: 'left', fontWeight: 700 }}>{l.name}</td><td style={{ ...td, textAlign: 'left' }}>{l.place || ''}</td><td style={td}>{rate(l)}</td>
                        <td style={td}>{m2(l.taxable)}</td><td style={td}>{m2(l.tax)}</td><td style={td}>{m2(l.refundTaxable)}</td><td style={td}>{m2(l.refundTax)}</td>
                        <td style={{ ...td, fontWeight: 800 }}>{m2(l.netTaxable)}</td><td style={{ ...td, fontWeight: 800 }}>{m2(l.netTax)}</td><td style={td}>{m2(l.notTaxed)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          <div style={{ ...S.note, marginTop: 8 }}>
            Sales it did not cover = the period's sales less that tax's net taxable sales (what a return calls exempt or non taxable for that tax). Refunds come off on the day they were made.
          </div>
          <div style={{ ...S.h2, marginTop: 18 }}>Each day beside QuickBooks</div>
          <div style={{ ...S.note, marginBottom: 6 }}>
            {daysOff.length ? `${daysOff.length === 1 ? '1 day is' : `${daysOff.length} days are`} not in QuickBooks with these figures. Send them from the Daily sales tab before you file, so QuickBooks' Sales Tax Payable matches this report.` : 'Every day with sales is in QuickBooks with the same tax.'}
          </div>
          <div style={{ maxHeight: 320, overflowY: 'auto', border: '1px solid var(--bdr)', borderRadius: 10 }}>
            <table style={{ borderCollapse: 'collapse', width: '100%' }}>
              <thead><tr><th style={{ ...th, textAlign: 'left' }}>Day</th><th style={th}>Sales</th><th style={th}>Tax</th><th style={th}>In QuickBooks</th><th style={{ ...th, textAlign: 'left' }}>State</th></tr></thead>
              <tbody>
                {rep.daysSent.map((d) => (
                  <tr key={d.ymd}>
                    <td style={{ ...td, textAlign: 'left' }}>{fmtDate(`${d.ymd}T12:00:00`)}</td><td style={td}>{m2(d.sales)}</td><td style={td}>{m2(d.tax)}</td>
                    <td style={td}>{d.sent == null ? '' : m2(d.sent)}</td>
                    <td style={{ ...td, textAlign: 'left', color: DAY_STATE[d.state][1], fontWeight: 700 }}>{DAY_STATE[d.state][0]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}

// D5: the Bills tab: posted supplier invoices and credit notes of the last 120 days, and their state in QuickBooks.
const BILL_STATE = { ok: ['In QuickBooks', 'rgba(46,143,78,.14)', '#2f8f4e'], error: ['Failed', 'rgba(200,60,60,.14)', '#c33'], sending: ['Sending', 'rgba(90,120,220,.14)', '#4a63c9'] };
function SupplierBills({ locId, company, onSetup }) {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null);
  const load = useCallback(async () => {
    try { setData(await qboBillsList(locId)); } catch (e) { setMsg([false, e.message || 'Could not read the bills.']); }
  }, [locId]);
  useEffect(() => { load(); }, [load]);
  const send = async (d) => {
    setBusy(d.id); setMsg(null);
    try {
      const r = d.kind === 'bill' ? await qboSendBill(locId, d.id) : await qboSendCredit(locId, d.id);
      if (r.busy) setMsg([false, r.error]);
      else setMsg([true, r.already ? `${d.number || 'It'} is already in ${company || 'QuickBooks'}.` : `${d.kind === 'bill' ? 'Bill' : 'Supplier credit'} ${d.number || ''} is in ${company || 'QuickBooks'} (${Number(r.total || 0).toFixed(2)})${r.attached ? ', with its scan' : ''}.`]);
      await load();
    } catch (e) { setMsg([false, `${e.message || 'Not sent.'}${e.tid ? ` (Intuit reference ${e.tid})` : ''}`]); await load(); } finally { setBusy(''); }
  };
  const auto = async (on) => {
    setBusy('auto'); setMsg(null);
    try { await qboBillsSettings(locId, on); await load(); setMsg([true, on ? 'From now on, each invoice and credit note posted in Purchasing goes to QuickBooks by itself within 15 minutes.' : 'Automatic sending is off.']); }
    catch (e) { setMsg([false, e.message || 'Could not save.']); } finally { setBusy(''); }
  };
  return (
    <>
      {msg && <div style={S.banner(msg[0])}>{msg[1]}</div>}
      {data?.gaps?.length > 0 && (
        <div style={S.banner(false)}>{data.gaps.join(' ')} <button style={{ ...S.ghost, marginLeft: 8 }} onClick={onSetup}>Open Setup</button></div>
      )}
      <div style={{ ...S.card, maxWidth: 820 }}>
        <div style={S.h2}>Send by themselves</div>
        <div style={{ ...S.note, marginBottom: 10 }}>
          Each supplier invoice posted in Purchasing goes to QuickBooks as a Bill within 15 minutes, and each credit note as a Supplier credit.
          Only those posted after you switch this on. A refused one is tried again after 2 hours.
        </div>
        {data?.autoBills
          ? <><span style={S.pill('rgba(46,143,78,.14)', '#2f8f4e')}>On since {fmtDate(data.autoBillsSince)}</span> <button style={{ ...S.ghost, marginLeft: 8 }} disabled={!!busy} onClick={() => auto(false)}>Switch off</button></>
          : <button style={S.acc} disabled={!!busy || !!data?.gaps?.length} onClick={() => auto(true)}>{busy === 'auto' ? 'Saving...' : 'Switch on'}</button>}
      </div>
      <MonthEndStock locId={locId} company={company} />
      <div style={{ ...S.card, maxWidth: 820 }}>
        <div style={S.h2}>Supplier invoices and credit notes (last 120 days)</div>
        {!data && <div style={S.note}>Reading...</div>}
        {data && !data.docs.length && <div style={S.note}>No supplier invoices or credit notes at this site in the last 120 days.</div>}
        {data?.docs?.map((d) => {
          const st = d.qbo ? (BILL_STATE[d.qbo.status] || [d.qbo.status, 'rgba(120,120,120,.14)', 'var(--t2)']) : null;
          return (
            <div key={`${d.kind}-${d.id}`} style={{ display: 'grid', gridTemplateColumns: '92px 1fr 90px 140px auto', gap: 10, alignItems: 'center', padding: '8px 0', borderTop: '1px solid var(--bdr)' }}>
              <div style={{ fontWeight: 800, color: 'var(--t1)' }}>{d.date}</div>
              <div>
                <div style={{ color: 'var(--t1)', fontWeight: 700 }}>{d.supplier} {d.kind === 'vendor_credit' && <span style={S.pill('rgba(90,120,220,.14)', '#4a63c9')}>Credit</span>}</div>
                <div style={S.note}>{d.number || 'No number'}{d.qbo?.error && d.qbo.status === 'error' ? `: ${d.qbo.error}` : ''}</div>
              </div>
              <div style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{Number(d.total).toFixed(2)}</div>
              <div>{st ? <span style={S.pill(st[1], st[2])}>{st[0]}</span> : d.posted ? <span style={S.note}>Not sent</span> : <span style={S.note}>Not posted yet</span>}</div>
              <div>{d.posted && d.qbo?.status !== 'ok' && (
                <button style={S.acc} disabled={!!busy || !!data.gaps?.length} onClick={() => send(d)}>{busy === d.id ? 'Sending...' : d.qbo?.status === 'error' ? 'Send again' : 'Send'}</button>
              )}</div>
            </div>
          );
        })}
      </div>
    </>
  );
}

export default function QuickBooksIntegration() {
  const venueRef = useRef(null);
  const [locId, setLocId] = useState(null);
  const [status, setStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [err, setErr] = useState('');
  const [flash, setFlash] = useState('');
  const [tab, setTab] = useState('connection');
  // Setup
  const [opts, setOpts] = useState(null);
  const [optsErr, setOptsErr] = useState('');
  const [mapping, setMapping] = useState({ accounts: {}, tenders: {}, categories: {}, bills: { categories: {} } });
  const [allCats, setAllCats] = useState(false);
  const [qboLoc, setQboLoc] = useState('');
  const [dirty, setDirty] = useState(false);
  const [msg, setMsg] = useState(null);
  // Tests (test companies only)
  const [tests, setTests] = useState(null);
  const [testsErr, setTestsErr] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setErr('');
    const id = venueRef.current || tabVenue(); venueRef.current = id; setLocId(id);
    if (!id) { setLoading(false); return; }
    try { setStatus(await qboStatus(id)); } catch (e) { setErr(e.message || 'Could not read the QuickBooks connection.'); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { load(); }, [load]);

  // Back from Intuit (?qbo=finish|denied|expired|invalid|error). 5.12.154: 'finish' carries the sign in
  // code; this page finishes it as the signed in user (the server checks it is the one who started it).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const x = p.get('qbo');
    if (!x) return;
    const code = p.get('qbo_code'), realmId = p.get('qbo_realm'), state = p.get('qbo_state');
    ['qbo', 'qbo_code', 'qbo_realm', 'qbo_state'].forEach((k) => p.delete(k));
    const qs = p.toString();
    window.history.replaceState({}, '', window.location.pathname + (qs ? '?' + qs : '') + window.location.hash);
    if (x !== 'finish') { setFlash(x); return; }
    if (!code || !realmId || !state) { setFlash('invalid'); return; }
    if (finishedCodes.has(code)) return;   // a code is exchanged once, even when React runs this twice
    finishedCodes.add(code);
    setFlash('finishing');
    qboOAuthFinish(code, realmId, state)
      .then((r) => { setFlash(r?.result && FLASH[r.result] ? r.result : 'error'); if (r?.locationId) venueRef.current = r.locationId; return load(); })
      .catch(() => setFlash('error'));
  }, [load]);

  const loadOptions = useCallback(async () => {
    if (!locId) return;
    setOptsErr(''); setOpts(null);
    try {
      const o = await qboOptions(locId);
      setOpts(o);
      const b = o.link?.mapping?.bills || {};
      setMapping({ accounts: { ...(o.link?.mapping?.accounts || {}) }, tenders: { ...(o.link?.mapping?.tenders || {}) }, categories: { ...(o.link?.mapping?.categories || {}) }, bills: { ...b, categories: { ...(b.categories || {}) } } });
      setQboLoc(o.link?.qboLocationId || '');
      setDirty(false);
    } catch (e) { setOptsErr(e.message || 'Could not read the QuickBooks company.'); }
  }, [locId]);
  useEffect(() => { if (tab === 'setup' && status?.connected) loadOptions(); }, [tab, status?.connected, loadOptions]);

  useEffect(() => {
    if (tab !== 'tests' || !locId || !status?.connection?.sandbox) return;
    qboLastTests(locId).then((r) => setTests(r.last || null)).catch(() => {});
  }, [tab, locId, status?.connection?.sandbox]);
  const runTests = async () => {
    if (!window.confirm('Post the test records into this QuickBooks TEST company? About 20 records (journal entries, deposits, a bill), named ServOS Test.')) return;
    setBusy('tests'); setTestsErr('');
    try { const r = await qboRunTests(locId); setTests({ run: r.run, at: r.at, results: r.results, csv: r.csv }); }
    catch (e) { setTestsErr(e.message || 'The tests could not run.'); } finally { setBusy(''); }
  };
  const downloadCsv = () => {
    if (!tests?.csv) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([tests.csv], { type: 'text/csv' }));
    a.download = `servos-test-bank-line-${tests.run}.csv`;
    a.click();
  };

  const connect = async (environment) => {
    setBusy('connect'); setErr('');
    try {
      const { url } = await qboOAuthStart(locId, window.location.href, environment);
      if (url) window.location.href = url; else { setErr('Could not start the QuickBooks sign in.'); setBusy(''); }
    } catch (e) { setErr(e.message || 'Could not start the QuickBooks sign in.'); setBusy(''); }
  };
  const pickCompany = async (c) => {
    if (!window.confirm(`Post this site to ${c.companyName || 'this QuickBooks company'}?`)) return;
    setBusy('link'); setErr('');
    try { await qboLinkCompany(locId, c.id); setFlash('connected'); await load(); }
    catch (e) { setErr(e.message || 'Could not use that company.'); } finally { setBusy(''); }
  };
  const disconnect = async () => {
    const others = status?.otherSites || [];
    const words = others.length
      ? `Disconnect this site from QuickBooks? ${others.map((s) => s.name).join(', ')} stay${others.length === 1 ? 's' : ''} connected. This site's setup is kept for when you connect again.`
      : 'Disconnect this site from QuickBooks? It is the last site on this company, so ServOS also gives the sign in back to Intuit. The setup is kept for when you connect again.';
    if (!window.confirm(words)) return;
    setBusy('disconnect'); setErr('');
    try { await qboDisconnect(locId); setFlash(''); await load(); setTab('connection'); }
    catch (e) { setErr(e.message || 'Disconnect failed.'); } finally { setBusy(''); }
  };

  const setAcc = (key, id) => { setMapping((m) => ({ ...m, accounts: { ...m.accounts, [key]: id } })); setDirty(true); setMsg(null); };
  const setTen = (method, id) => { setMapping((m) => ({ ...m, tenders: { ...m.tenders, [method]: id } })); setDirty(true); setMsg(null); };
  const setCat = (catId, id) => { setMapping((m) => ({ ...m, categories: { ...m.categories, [catId]: id } })); setDirty(true); setMsg(null); };
  const setBill = (key, id) => { setMapping((m) => ({ ...m, bills: { ...(m.bills || {}), [key]: id } })); setDirty(true); setMsg(null); };
  const setStockCat = (catId, id) => { setMapping((m) => ({ ...m, bills: { ...(m.bills || {}), categories: { ...(m.bills?.categories || {}), [catId]: id } } })); setDirty(true); setMsg(null); };
  const save = async () => {
    setBusy('save'); setMsg(null);
    try { const r = await qboSaveSetup(locId, mapping, qboLoc || null); setDirty(false); setOpts((o) => ({ ...o, gaps: r.gaps })); setMsg([true, 'Saved.']); }
    catch (e) { setMsg([false, e.message || 'Could not save.']); } finally { setBusy(''); }
  };
  const makeAccounts = async () => {
    if (dirty && !window.confirm('You have changes not saved. Make the accounts first? Your unsaved choices are kept on screen only if you save after.')) return;
    setBusy('make'); setMsg(null);
    try {
      const r = await qboMakeAccounts(locId);
      await loadOptions();
      const parts = [];
      if (r.created?.length) parts.push(`Made in QuickBooks: ${r.created.join(', ')}.`);
      if (r.found?.length) parts.push(`Already there: ${r.found.join(', ')}.`);
      if (r.problems?.length) parts.push(r.problems.join(' '));
      setMsg([!r.problems?.length, parts.join(' ') || 'Nothing to make.']);
    } catch (e) { setMsg([false, e.message || 'Could not make the accounts.']); } finally { setBusy(''); }
  };
  const makeLocation = async () => {
    setBusy('loc'); setMsg(null);
    try {
      const r = await qboMakeLocation(locId);
      await loadOptions();
      setMsg([true, r.created ? `Made the Location ${r.location.fullName} in QuickBooks and chose it.` : `Chose ${r.location.fullName}, already in QuickBooks.`]);
    } catch (e) { setMsg([false, e.message || 'Could not make the Location.']); } finally { setBusy(''); }
  };

  if (loading) return <div style={{ padding: 30, color: 'var(--t3)' }}>Loading QuickBooks...</div>;
  if (!locId) return <div style={{ padding: 30, color: 'var(--t3)' }}>Choose a site first.</div>;

  const c = status?.connection;
  const setup = status?.setup || {};
  const live = status?.live;
  const f = FLASH[flash];
  const switchedOn = setup.production || setup.sandbox;

  return (
    <div style={{ padding: '24px 28px' }}>
      <h1 style={S.h1}>QuickBooks <span style={S.pill('rgba(240,160,40,.16)', '#c27a12')}>BETA</span></h1>
      <div style={S.sub}>
        Connect {status?.site?.name || 'this site'} to its QuickBooks Online company, then choose where its money goes.
        Each business day goes to QuickBooks as one Daily Sales journal entry.
      </div>
      {f && <div style={S.banner(f[0])}>{f[1]}</div>}
      {err && <div style={S.banner(false)}>{err}</div>}

      {c && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <button style={S.tab(tab === 'connection')} onClick={() => setTab('connection')}>Connection</button>
          <button style={S.tab(tab === 'setup')} onClick={() => setTab('setup')}>Setup</button>
          <button style={S.tab(tab === 'daily')} onClick={() => setTab('daily')}>Daily sales</button>
          <button style={S.tab(tab === 'bills')} onClick={() => setTab('bills')}>Bills</button>
          <button style={S.tab(tab === 'tax')} onClick={() => setTab('tax')}>Sales tax</button>
          {c.sandbox && <button style={S.tab(tab === 'tests')} onClick={() => setTab('tests')}>Tests</button>}
        </div>
      )}

      {(!c || tab === 'connection') && (
        <>
          {c ? (
            <div style={S.card}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
                <span style={S.pill(live?.ok === false ? 'rgba(200,60,60,.14)' : 'rgba(46,143,78,.14)', live?.ok === false ? '#c33' : '#2f8f4e')}>
                  {live?.ok === false ? 'Not working' : 'Connected'}
                </span>
                {c.sandbox && <span style={S.pill('rgba(90,120,220,.14)', '#4a63c9')}>Test company (sandbox)</span>}
              </div>
              <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--t1)' }}>{c.companyName || 'QuickBooks company'}</div>
              <div style={{ ...S.note, marginTop: 6 }}>
                {[c.country, c.currency].filter(Boolean).join(', ')}{c.country || c.currency ? '. ' : ''}
                Connected {fmtDate(c.connectedAt)}.
                {c.signInDaysLeft != null && ` The sign in lasts while ServOS uses it at least every 100 days (${c.signInDaysLeft} days left now).`}
              </div>
              {live?.ok === false && (
                <div style={{ ...S.banner(false), marginTop: 12, marginBottom: 0 }}>
                  {live.error}{live.reconnect ? ' Press Connect again below.' : ''}{live.tid ? ` (Intuit reference ${live.tid})` : ''}
                </div>
              )}
              {status.otherSites?.length > 0 && (
                <div style={{ ...S.note, marginTop: 10 }}>Also on this company: <b>{status.otherSites.map((s) => s.name).join(', ')}</b>.</div>
              )}
              <div style={{ display: 'flex', gap: 8, marginTop: 16, flexWrap: 'wrap' }}>
                {live?.ok === false && setup[c.environment] !== false && (
                  <button style={S.btn} disabled={!!busy} onClick={() => connect(c.environment)}>{busy === 'connect' ? 'Opening QuickBooks...' : 'Connect again'}</button>
                )}
                <button style={S.acc} onClick={() => setTab('setup')}>Open Setup</button>
                {c.openUrl && <a href={c.openUrl} target="_blank" rel="noreferrer" style={{ ...S.ghost, textDecoration: 'none' }}>Open QuickBooks</a>}
                <button style={S.ghost} disabled={!!busy} onClick={disconnect}>{busy === 'disconnect' ? 'Disconnecting...' : 'Disconnect'}</button>
              </div>
            </div>
          ) : (
            <>
              {status?.companies?.length > 0 && (
                <div style={S.card}>
                  <div style={S.h2}>Use a company you already connected</div>
                  <div style={{ ...S.note, marginBottom: 12 }}>Sites of the same business usually share one QuickBooks company, each with its own Location. No sign in needed.</div>
                  {status.companies.map((co) => (
                    <div key={co.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, padding: '10px 0', borderTop: '1px solid var(--bdr)' }}>
                      <div>
                        <div style={{ fontWeight: 800, color: 'var(--t1)' }}>{co.companyName || 'QuickBooks company'} {co.sandbox && <span style={S.pill('rgba(90,120,220,.14)', '#4a63c9')}>Test</span>}</div>
                        <div style={S.note}>{co.sites.length ? `Used by ${co.sites.map((s) => s.name).join(', ')}` : 'No site uses it now'}</div>
                      </div>
                      <button style={S.acc} disabled={!!busy} onClick={() => pickCompany(co)}>{busy === 'link' ? 'Linking...' : 'Use this company'}</button>
                    </div>
                  ))}
                </div>
              )}
              <div style={S.card}>
                <div style={S.h2}>{status?.companies?.length ? 'Or connect another company' : 'Connect QuickBooks'}</div>
                {!switchedOn || !setup.tokenKey ? (
                  <div style={S.note}>
                    QuickBooks is not switched on for ServOS yet. ServOS needs its Intuit app keys first.
                    {status?.isSuper && setup.missing?.length > 0 && <><br /><b>Missing secrets:</b> {setup.missing.join(', ')}.</>}
                    {status?.isSuper && setup.redirectUri && <><br /><b>Redirect URI for the Intuit app:</b> <code>{setup.redirectUri}</code></>}
                  </div>
                ) : (
                  <>
                    <div style={{ ...S.note, marginBottom: 14 }}>
                      You sign in to QuickBooks and choose the company. You need to be an admin of that QuickBooks company.
                      ServOS keeps the sign in locked (encrypted) and never shows it.
                      {status?.keptSetup && ' This site was set up before: connect the same company to get that setup back.'}
                    </div>
                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      {setup.production && <button style={S.btn} disabled={!!busy} onClick={() => connect('production')}>{busy === 'connect' ? 'Opening QuickBooks...' : 'Connect to QuickBooks'}</button>}
                      {setup.sandbox && <button style={setup.production ? S.ghost : S.btn} disabled={!!busy} onClick={() => connect('sandbox')}>{busy === 'connect' && !setup.production ? 'Opening QuickBooks...' : 'Connect a test company (sandbox)'}</button>}
                    </div>
                    {status?.isSuper && setup.missing?.length > 0 && <div style={{ ...S.note, marginTop: 10 }}>Not set yet: {setup.missing.join(', ')}.</div>}
                  </>
                )}
              </div>
            </>
          )}
        </>
      )}

      {c && tab === 'setup' && (
        <>
          {optsErr && <div style={S.banner(false)}>{optsErr}</div>}
          {!opts && !optsErr && <div style={{ padding: 20, color: 'var(--t3)' }}>Reading {c.companyName || 'QuickBooks'}...</div>}
          {opts && (
            <>
              {msg && <div style={S.banner(msg[0])}>{msg[1]}</div>}
              <div style={S.card}>
                <div style={S.h2}>Still to do</div>
                {opts.currencyNote && <div style={{ ...S.note, color: '#c27a12', marginBottom: 8 }}>{opts.currencyNote}</div>}
                {opts.gaps?.length ? (
                  <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--t2)', fontSize: 13, lineHeight: 1.7 }}>{opts.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
                ) : <div style={{ ...S.note, color: '#2f8f4e', fontWeight: 700 }}>Nothing. This site is set up: see Daily sales.</div>}
              </div>

              <div style={S.card}>
                <div style={S.h2}>{opts.prefs?.locationWord || 'Location'} in QuickBooks</div>
                {opts.prefs?.trackLocations ? (
                  <>
                    <div style={S.row}>
                      <div style={S.label}>{opts.site?.name}</div>
                      <select value={qboLoc} onChange={(e) => { setQboLoc(e.target.value); setDirty(true); setMsg(null); }} style={S.sel}>
                        <option value="">Not chosen</option>
                        {opts.departments.map((d) => <option key={d.id} value={d.id}>{d.fullName}</option>)}
                      </select>
                    </div>
                    {!qboLoc && opts.suggestedLocation && (
                      <button style={S.ghost} onClick={() => { setQboLoc(opts.suggestedLocation.id); setDirty(true); }}>Choose {opts.suggestedLocation.fullName}</button>
                    )}
                    {!qboLoc && !opts.suggestedLocation && (
                      <button style={S.ghost} disabled={!!busy} onClick={makeLocation}>{busy === 'loc' ? 'Making...' : `Make "${opts.locationName}" in QuickBooks`}</button>
                    )}
                  </>
                ) : (
                  <div style={S.note}>
                    Track locations is off in this QuickBooks company. {opts.sharedSites > 0
                      ? <b>Another site posts to this company too, so each site needs its own Location.</b>
                      : 'With one site on this company that is fine.'}{' '}
                    To switch it on (it needs QuickBooks Plus or Advanced): {TRACK_LOCATIONS_STEPS} Then come back here.
                  </div>
                )}
                {opts.closeDate && (
                  <div style={{ ...S.note, marginTop: 10 }}>
                    QuickBooks books are closed up to <b>{fmtDate(opts.closeDate)}</b>. ServOS will not post any day on or before it.
                  </div>
                )}
              </div>

              <div style={S.card}>
                <div style={S.h2}>Where the money goes</div>
                <div style={{ ...S.note, marginBottom: 12 }}>
                  ServOS can make its own accounts in QuickBooks with one press. It only fills rows that are empty, and never changes one you chose.
                </div>
                <button style={{ ...S.acc, marginBottom: 16 }} disabled={!!busy} onClick={makeAccounts}>{busy === 'make' ? 'Making accounts...' : 'Make the ServOS accounts'}</button>
                {opts.roles.map((r) => (
                  <div key={r.key} style={S.row}>
                    <div>
                      <div style={S.label}>{r.label}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--t3)', lineHeight: 1.35 }}>{r.why}</div>
                    </div>
                    <AccountSelect value={mapping.accounts[r.key]} onChange={(id) => setAcc(r.key, id)} accounts={opts.accounts} allow={r.allow}
                      suggestName={r.make === false ? null : r.name} emptyText={r.optional ? 'Not chosen (food hall office site only)' : r.make === false ? 'Not chosen (choose your bank account)' : null} />
                  </div>
                ))}
                <HallBooksNote locId={locId} system="qbo" />
                <div style={{ ...S.h2, fontSize: 13.5, margin: '18px 0 8px' }}>Payments taken at this site</div>
                {Object.keys(opts.methods || {}).map((m) => (
                  <div key={m} style={S.row}>
                    <div style={S.label}>{methodLabel(m)}</div>
                    <AccountSelect value={mapping.tenders[m]} onChange={(id) => setTen(m, id)} accounts={opts.accounts} allow={opts.tenderAllow} suggestName={opts.tenderNames?.[m] || null} />
                  </div>
                ))}
                <SalesCategories opts={opts} mapping={mapping} setCat={setCat} allCats={allCats} setAllCats={setAllCats} />
                <SupplierBillsSetup opts={opts} mapping={mapping} setBill={setBill} setStockCat={setStockCat} />
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 16 }}>
                  <button style={S.acc} disabled={!!busy || !dirty} onClick={save}>{busy === 'save' ? 'Saving...' : 'Save'}</button>
                  {dirty && <span style={S.note}>Not saved yet.</span>}
                </div>
              </div>
            </>
          )}
        </>
      )}
      {c && tab === 'daily' && <HallBooksNote locId={locId} system="qbo" />}
      {c && tab === 'daily' && <DailySales locId={locId} company={c.companyName} />}
      {c && tab === 'bills' && <SupplierBills locId={locId} company={c.companyName} onSetup={() => setTab('setup')} />}
      {c && tab === 'tax' && <SalesTax locId={locId} />}
      {c && c.sandbox && tab === 'tests' && (
        <div style={{ ...S.card, maxWidth: 820 }}>
          <div style={S.h2}>Prove the US model on this test company</div>
          <div style={{ ...S.note, marginBottom: 12 }}>
            Posts a made up day the way ServOS will post real ones: one daily journal entry, the Adyen payout deposit,
            the fees, a supplier bill, a stock count and more, then reads them back. Test companies only: a live company is refused.
            Every record is named ServOS Test.
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
            <button style={S.btn} disabled={!!busy} onClick={runTests}>{busy === 'tests' ? 'Running the tests (about a minute)...' : 'Run tests'}</button>
            {tests?.csv && <button style={S.ghost} onClick={downloadCsv}>Download the bank line (test 5)</button>}
          </div>
          {testsErr && <div style={S.banner(false)}>{testsErr}</div>}
          {tests?.results && (
            <>
              <div style={{ ...S.note, marginBottom: 8 }}>Run {tests.run}, {fmtDate(tests.at)}: <b>{tests.results.filter((r) => r.pass === true).length} passed</b>, {tests.results.filter((r) => r.pass === false).length} failed, {tests.results.filter((r) => r.pass === null).length} for a person or not run.</div>
              <div style={{ display: 'grid', gap: 6 }}>
                {tests.results.map((r) => (
                  <div key={r.n} style={{ display: 'grid', gridTemplateColumns: '34px 92px 1fr', gap: 10, alignItems: 'start', padding: '8px 10px', borderRadius: 9, background: 'var(--bg2)' }}>
                    <div style={{ fontWeight: 800, color: 'var(--t2)' }}>{r.n}</div>
                    <div>{r.pass === true ? <span style={S.pill('rgba(46,143,78,.14)', '#2f8f4e')}>Passed</span> : r.pass === false ? <span style={S.pill('rgba(200,60,60,.14)', '#c33')}>Failed</span> : <span style={S.pill('rgba(120,120,120,.14)', 'var(--t2)')}>To do</span>}</div>
                    <div>
                      <div style={{ fontWeight: 800, color: 'var(--t1)', fontSize: 13 }}>{r.title}</div>
                      <div style={{ ...S.note, marginTop: 2 }}>{r.say}{r.tid ? ` (Intuit ref ${r.tid})` : ''}</div>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

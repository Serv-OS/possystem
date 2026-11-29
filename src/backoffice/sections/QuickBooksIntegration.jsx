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
//   Tests       5.12.134, TEST companies only: posts the US model's test records (daily journal,
//               payout deposit, fees, bills, stock count...) and shows what passed
// Nothing posts to a live company yet: sales are slice 2. Tokens never reach the browser.

import { useCallback, useEffect, useRef, useState } from 'react';
import { tabVenue } from '../../store';
import { qboStatus, qboOAuthStart, qboLinkCompany, qboDisconnect, qboOptions, qboSaveSetup, qboMakeAccounts, qboMakeLocation, qboRunTests, qboLastTests, methodLabel, accountsForRole, TRACK_LOCATIONS_STEPS } from '../../lib/qbo';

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
  denied: [false, 'QuickBooks was not connected: the sign in was cancelled.'],
  expired: [false, 'That took too long. Press Connect again.'],
  invalid: [false, 'QuickBooks did not send back what ServOS needs. Press Connect again.'],
  other_company: [false, 'That QuickBooks company is already used by another ServOS customer, so it cannot be connected here.'],
  error: [false, 'QuickBooks could not be connected. Press Connect again, and tell ServOS if it keeps failing.'],
};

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
  const [mapping, setMapping] = useState({ accounts: {}, tenders: {}, categories: {} });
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

  // Back from Intuit (?qbo=connected|denied|expired|invalid|other_company|error).
  useEffect(() => {
    const p = new URLSearchParams(window.location.search);
    const x = p.get('qbo');
    if (!x) return;
    setFlash(x);
    p.delete('qbo');
    const qs = p.toString();
    window.history.replaceState({}, '', window.location.pathname + (qs ? '?' + qs : '') + window.location.hash);
  }, []);

  const loadOptions = useCallback(async () => {
    if (!locId) return;
    setOptsErr(''); setOpts(null);
    try {
      const o = await qboOptions(locId);
      setOpts(o);
      setMapping({ accounts: { ...(o.link?.mapping?.accounts || {}) }, tenders: { ...(o.link?.mapping?.tenders || {}) }, categories: { ...(o.link?.mapping?.categories || {}) } });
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
        Nothing is sent to QuickBooks yet: daily sales come in the next update.
      </div>
      {f && <div style={S.banner(f[0])}>{f[1]}</div>}
      {err && <div style={S.banner(false)}>{err}</div>}

      {c && (
        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <button style={S.tab(tab === 'connection')} onClick={() => setTab('connection')}>Connection</button>
          <button style={S.tab(tab === 'setup')} onClick={() => setTab('setup')}>Setup</button>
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
                {opts.gaps?.length ? (
                  <ul style={{ margin: 0, paddingLeft: 18, color: 'var(--t2)', fontSize: 13, lineHeight: 1.7 }}>{opts.gaps.map((g) => <li key={g}>{g}</li>)}</ul>
                ) : <div style={{ ...S.note, color: '#2f8f4e', fontWeight: 700 }}>Nothing. This site is set up. Daily sales come in the next update.</div>}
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
                      suggestName={r.make === false ? null : r.name} emptyText={r.make === false ? 'Not chosen (choose your bank account)' : null} />
                  </div>
                ))}
                <div style={{ ...S.h2, fontSize: 13.5, margin: '18px 0 8px' }}>Payments taken at this site</div>
                {Object.keys(opts.methods || {}).map((m) => (
                  <div key={m} style={S.row}>
                    <div style={S.label}>{methodLabel(m)}</div>
                    <AccountSelect value={mapping.tenders[m]} onChange={(id) => setTen(m, id)} accounts={opts.accounts} allow={opts.tenderAllow} suggestName={opts.tenderNames?.[m] || null} />
                  </div>
                ))}
                <SalesCategories opts={opts} mapping={mapping} setCat={setCat} allCats={allCats} setAllCats={setAllCats} />
                <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 16 }}>
                  <button style={S.acc} disabled={!!busy || !dirty} onClick={save}>{busy === 'save' ? 'Saving...' : 'Save'}</button>
                  {dirty && <span style={S.note}>Not saved yet.</span>}
                </div>
              </div>
            </>
          )}
        </>
      )}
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

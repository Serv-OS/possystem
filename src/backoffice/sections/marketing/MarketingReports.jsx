// src/backoffice/sections/marketing/MarketingReports.jsx
//
// Marketing → Report (slice 7): reporting & attribution dashboard. One call to the marketing-report
// edge fn (marketing_report SQL aggregation) → KPIs, channel split, per-campaign and per-offer tables.
// Revenue is the gross total of orders where a code was redeemed (attributed to the campaign/offer).

import { Fragment, useEffect, useMemo, useState } from 'react';
import { supabase, getActiveLocationSync } from '../../../lib/supabase';
import { useMarketingSites } from './useMarketingSites';
import { MarketingSitesBar } from './MarketingSites';
import { siteReportRow, siteReportRows } from '../../../lib/marketingSites';
import { money as venueMoneyText } from '../../../lib/currency';
import { dateNumeric, venueStamp } from '../../../lib/venueDates';
import { activeText, activeWord } from '../../../lib/venueWords.js';   // 5.12.314: UK and US words
// 5.12.57 (US basics batch 8): times in the venue's words on the venue's clock, not the laptop's ('' while a
// US venue's zone is not known yet); days as 11/03/2026 at a US venue (dateNumeric). A UK venue reads as before.
const atVenue = (ts) => venueStamp(ts);

const S = {
  h1: { fontSize: 22, fontWeight: 800, color: 'var(--t1)', margin: 0, letterSpacing: '-.01em' },
  sub: { fontSize:16, color: 'var(--t3)', marginTop: 4, marginBottom: 18 },
  card: { border: '1px solid var(--bdr)', borderRadius: 14, background: 'var(--bg1)', padding: 18, marginBottom: 16 },
  h2: { fontSize: 15.5, fontWeight: 800, color: 'var(--t1)', margin: '0 0 12px' },
  empty: { textAlign: 'center', padding: '60px 20px', color: 'var(--t3)', fontSize:17 },
  kpis: { display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(150px,1fr))', gap: 10, marginBottom: 16 },
  kpi: { border: '1px solid var(--bdr)', borderRadius: 12, background: 'var(--bg1)', padding: 14 },
  kpiV: { fontSize: 22, fontWeight: 800, color: 'var(--t1)', letterSpacing: '-.01em' },
  kpiL: { fontSize:15, color: 'var(--t3)', marginTop: 2, fontWeight: 600 },
  th: { textAlign: 'left', fontSize:15, fontWeight: 700, color: 'var(--t3)', padding: '6px 8px', borderBottom: '1px solid var(--bdr)' },
  td: { fontSize:16, color: 'var(--t1)', padding: '8px', borderBottom: '1px solid var(--bdr2)' },
  tdr: { fontSize:16, color: 'var(--t2)', padding: '8px', borderBottom: '1px solid var(--bdr2)', textAlign: 'right', fontFamily: 'var(--font-mono,monospace)' },
  seg: { display: 'inline-flex', border: '1px solid var(--bdr2)', borderRadius: 8, overflow: 'hidden' },
  segBtn: (on) => ({ padding: '6px 12px', fontSize:17, fontWeight: 700, cursor: 'pointer', border: 'none', background: on ? 'var(--acc)' : 'transparent', color: on ? '#0b0c10' : 'var(--t2)' }),
};
// 5.12.57: the venue's own money ($ at a US venue), never a typed pound. The CSV carries plain numbers.
const money = (n) => venueMoneyText(n || 0);
const pct = (n, d) => (d ? `${Math.round((n / d) * 100)}%` : '—');
const NO_VENUES = Object.freeze([]);

export default function MarketingReports() {
  const [locId, setLocId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState(30);
  const [report, setReport] = useState(null);
  const [busy, setBusy] = useState(false);
  // v5.5.946: the code ledger — every code, who it went to, used or still out there.
  const [codes, setCodes] = useState(null);          // { rows, total, tally }
  const [codeFilter, setCodeFilter] = useState({ status: '', campaign_id: '' });
  const [codesBusy, setCodesBusy] = useState(false);
  // 5.12.67: clicks on tracked email links, per campaign, automation and link (marketing_link_report).
  const [links, setLinks] = useState(null);     // { clicks, customers, campaigns, workflows, links } | { err }
  const [openLinks, setOpenLinks] = useState({}); // campaign or workflow id -> expanded
  // 5.12.68: the report split by venue (marketing_report_sites) and the site whose campaigns are shown.
  const [sites, setSites] = useState(null);     // { venues, unassigned, campaigns, workflows } | { err }
  const [siteView, setSiteView] = useState('');
  // 5.12.69: the Sites control (src/lib/marketingSites.js): one site's numbers on top, from the By site split.
  const reportVenues = useMemo(() => (sites && !sites.err && Array.isArray(sites.venues) ? sites.venues : NO_VENUES), [sites]);
  const scope = useMarketingSites(locId, reportVenues);
  useEffect(() => { setSiteView(scope.siteId); }, [scope.siteId]);
  const siteRow = siteReportRow(sites && !sites.err ? sites : null, scope.siteId);
  const siteRows = siteReportRows(sites && !sites.err ? sites : null, scope.siteId);

  const loadReport = async (id, d) => {
    setBusy(true);
    try {
      const [{ data }, { data: lk }, { data: st }] = await Promise.all([
        supabase.functions.invoke('marketing-report', { body: { action: 'overview', ops_location_id: id, days: d } }),
        supabase.functions.invoke('marketing-report', { body: { action: 'links', ops_location_id: id, days: d } }),
        supabase.functions.invoke('marketing-report', { body: { action: 'sites', ops_location_id: id, days: d } }),
      ]);
      setReport(data?.report || null);
      setLinks(lk?.report ? lk.report : { err: lk?.error || 'Link clicks could not be read.' });
      setSites(st?.report ? st.report : { err: st?.error || 'The per site split could not be read.' });
    } finally { setBusy(false); }
  };

  const loadCodes = async (id = locId, f = codeFilter, offset = 0, append = false) => {
    setCodesBusy(true);
    try {
      const { data } = await supabase.functions.invoke('marketing-admin', {
        body: { action: 'codes_report', ops_location_id: id, status: f.status || undefined, campaign_id: f.campaign_id || undefined, limit: 200, offset },
      });
      if (data?.error) throw new Error(data.error);
      setCodes((prev) => append && prev ? { ...data, rows: [...prev.rows, ...(data.rows || [])] } : data);
    } catch (e) { setCodes({ rows: [], total: 0, tally: {}, err: e.message }); }
    finally { setCodesBusy(false); }
  };

  const codesCsv = () => {
    const rows = codes?.rows || [];
    const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const head = 'code,status,customer,email,phone,campaign,offer,issued,expires,redeemed,redeemed_value';
    const body = rows.map((c) => [c.code, c.status, c.customer_name, c.customer_email, c.customer_phone, c.campaign_name, c.offer_name,
      c.issued_at ? atVenue(c.issued_at) : '', c.expires_at ? dateNumeric(c.expires_at) : '',
      c.redeemed_at ? atVenue(c.redeemed_at) : '', c.redeemed_value ?? ''].map(esc).join(','));
    const blob = new Blob([[head, ...body].join('\n')], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'promo-codes.csv'; a.click(); URL.revokeObjectURL(a.href);
  };

  useEffect(() => {
    (async () => {
      try { const id = await getActiveLocationSync(); setLocId(id); if (!supabase || !id) { setLoading(false); return; } await loadReport(id, days); await loadCodes(id); } catch { /* the empty state shows */ } finally { setLoading(false); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const setRange = (d) => { setDays(d); if (locId) loadReport(locId, d); };

  if (loading) return <div style={S.empty}>Loading…</div>;
  if (!supabase || !locId) return <div style={S.empty}>Pick a location to see the marketing report.</div>;

  const m = report?.messages || {}; const r = report?.redemptions || {};
  const campaigns = report?.campaigns || []; const offers = report?.offers || [];
  const workflows = report?.workflows || [];

  return (
    <div className="sv-form sv-report" style={{ padding: '24px 32px 40px', overflowY: 'auto', height: '100%', boxSizing: 'border-box' }}>
      <div className="sv-hello">
        <div><div className="sv-where">Customers</div><h1 className="sv-h1">Marketing report</h1></div>
        <div style={S.seg}>
          {[7, 30, 90].map((d) => <button key={d} style={S.segBtn(days === d)} onClick={() => setRange(d)}>{d}d</button>)}
        </div>
      </div>
      <div style={S.sub}>Sends, engagement and redemptions over the last {days} days. Revenue is the value of orders where a promo code was redeemed.{busy ? ' · refreshing…' : ''}</div>
      <MarketingSitesBar scope={scope} what="numbers" onSite={activeText('The numbers at {site} on top; everything below is the whole [[organisation]].')} />

      {/* 5.12.69: one site on top. Sent, opened, clicked and link clicks by the customer's home venue;
          redeemed, discount and revenue at the venue where the code was used. */}
      {scope.siteId && (
        <div style={{ ...S.card, borderColor: 'var(--acc-b, var(--bdr))' }}>
          <h2 style={S.h2}>At {scope.siteName}</h2>
          {!siteRow && <div style={{ fontSize:16, color: 'var(--t4)' }}>{sites?.err ? sites.err : `Nothing sent to or redeemed at ${scope.siteName} in the last ${days} days.`}</div>}
          {siteRow && (
            <>
              <div style={{ ...S.kpis, marginBottom: 12 }}>
                <div style={S.kpi}><div style={S.kpiV}>{siteRow.sent || 0}</div><div style={S.kpiL}>Messages sent</div></div>
                <div style={S.kpi}><div style={S.kpiV}>{pct(siteRow.opened, siteRow.sent)}</div><div style={S.kpiL}>Opened</div></div>
                <div style={S.kpi}><div style={S.kpiV}>{pct(siteRow.clicked, siteRow.sent)}</div><div style={S.kpiL}>Clicked</div></div>
                <div style={S.kpi}><div style={S.kpiV}>{siteRow.link_clicks || 0}</div><div style={S.kpiL}>Link clicks</div></div>
                <div style={S.kpi}><div style={S.kpiV}>{siteRow.redeemed || 0}</div><div style={S.kpiL}>Codes redeemed here</div></div>
                <div style={S.kpi}><div style={S.kpiV}>{money(siteRow.discount)}</div><div style={S.kpiL}>Discount given here</div></div>
                <div style={S.kpi}><div style={S.kpiV}>{money(siteRow.revenue)}</div><div style={S.kpiL}>Revenue here</div></div>
              </div>
              {siteRows.length === 0 ? <div style={{ fontSize:16, color: 'var(--t4)' }}>No campaign or automation had activity here in this window.</div> : (
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead><tr><th style={S.th}>Campaign / automation</th><th style={{ ...S.th, textAlign: 'right' }}>Sent</th><th style={{ ...S.th, textAlign: 'right' }}>Opened</th><th style={{ ...S.th, textAlign: 'right' }}>Clicked</th><th style={{ ...S.th, textAlign: 'right' }}>Redeemed</th><th style={{ ...S.th, textAlign: 'right' }}>Revenue</th></tr></thead>
                  <tbody>
                    {siteRows.map((x) => (
                      <tr key={`${x.kind}-${x.key}`}>
                        <td style={S.td}>{x.name} <span style={{ fontSize:15, color: 'var(--t4)' }}>· {x.kind}</span></td>
                        <td style={S.tdr}>{x.v.sent}</td><td style={S.tdr}>{x.v.opened}</td><td style={S.tdr}>{x.v.clicked}</td><td style={S.tdr}>{x.v.redeemed}</td><td style={S.tdr}>{money(x.v.revenue)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
          <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 8 }}>Everything below is the whole {activeWord('organisation')}: offers, codes and link clicks are shared across every site.</div>
        </div>
      )}

      <div style={S.kpis}>
        <div style={S.kpi}><div style={S.kpiV}>{m.total || 0}</div><div style={S.kpiL}>Messages sent</div></div>
        <div style={S.kpi}><div style={S.kpiV}>{pct(m.delivered, m.total)}</div><div style={S.kpiL}>Delivered</div></div>
        <div style={S.kpi}><div style={S.kpiV}>{pct(m.opened, m.total)}</div><div style={S.kpiL}>Opened</div></div>
        <div style={S.kpi}><div style={S.kpiV}>{pct(m.clicked, m.total)}</div><div style={S.kpiL}>Clicked</div></div>
        <div style={S.kpi}><div style={S.kpiV}>{r.count || 0}</div><div style={S.kpiL}>Codes redeemed</div></div>
        <div style={S.kpi}><div style={S.kpiV}>{money(r.discount)}</div><div style={S.kpiL}>Discount given</div></div>
        <div style={S.kpi}><div style={S.kpiV}>{money(r.revenue)}</div><div style={S.kpiL}>Revenue attributed</div></div>
        <div style={S.kpi}><div style={S.kpiV}>{m.email || 0}<span style={{ fontSize:16, color: 'var(--t3)' }}> / {m.sms || 0}</span></div><div style={S.kpiL}>Email / SMS</div></div>
      </div>

      {/* v5.5.946: the by_status breakdown was computed by the SQL all along but never
          rendered — it is the direct answer to "why didn't someone receive it". */}
      {m.by_status && Object.keys(m.by_status).some((k) => !['sent', 'delivered', 'opened', 'clicked'].includes(k) && m.by_status[k] > 0) && (
        <div style={{ ...S.card, padding: '12px 18px' }}>
          <span style={{ fontSize:17, color: 'var(--t3)', fontWeight: 700 }}>Not delivered: </span>
          {Object.entries(m.by_status)
            .filter(([k, v]) => !['sent', 'delivered', 'opened', 'clicked'].includes(k) && v > 0)
            .map(([k, v]) => (
              <span key={k} style={{ fontSize:16, color: 'var(--t2)', marginRight: 14 }}>
                <b style={{ color: 'var(--t1)' }}>{v}</b> {k === 'no_consent' ? 'no marketing consent' : k === 'unreachable' ? 'no email/phone on file' : k === 'suppressed' ? 'unsubscribed/bounced' : k === 'sandbox' ? 'sandbox (no provider live)' : k}
              </span>
            ))}
        </div>
      )}

      <div style={S.card}>
        <h2 style={S.h2}>By campaign</h2>
        {campaigns.length === 0 ? <div style={{ fontSize:16, color: 'var(--t4)' }}>No campaign activity in this window.</div> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={S.th}>Campaign</th><th style={{ ...S.th, textAlign: 'right' }}>Sent</th><th style={{ ...S.th, textAlign: 'right' }}>Open</th><th style={{ ...S.th, textAlign: 'right' }}>Click</th><th style={{ ...S.th, textAlign: 'right' }}>Redeemed</th><th style={{ ...S.th, textAlign: 'right' }}>Discount</th><th style={{ ...S.th, textAlign: 'right' }}>Revenue</th></tr></thead>
            <tbody>
              {campaigns.map((c) => (
                <tr key={c.campaign_id}>
                  <td style={S.td}>{c.name}</td>
                  <td style={S.tdr}>{c.sent}</td><td style={S.tdr}>{pct(c.opened, c.sent)}</td><td style={S.tdr}>{pct(c.clicked, c.sent)}</td>
                  <td style={S.tdr}>{c.redeemed}</td><td style={S.tdr}>{money(c.discount)}</td><td style={S.tdr}>{money(c.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div style={S.card}>
        <h2 style={S.h2}>By offer</h2>
        {offers.length === 0 ? <div style={{ fontSize:16, color: 'var(--t4)' }}>No offers yet.</div> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={S.th}>Offer</th><th style={{ ...S.th, textAlign: 'right' }}>Issued</th><th style={{ ...S.th, textAlign: 'right' }}>Redeemed</th><th style={{ ...S.th, textAlign: 'right' }}>Rate</th><th style={{ ...S.th, textAlign: 'right' }}>Discount</th></tr></thead>
            <tbody>
              {offers.map((o) => (
                <tr key={o.offer_id}>
                  <td style={S.td}>{o.name}</td>
                  <td style={S.tdr}>{o.issued}</td><td style={S.tdr}>{o.redeemed}</td><td style={S.tdr}>{pct(o.redeemed, o.issued)}</td><td style={S.tdr}>{money(o.discount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* v5.5.946: the code ledger — used / left / who each one went to. */}
      <div style={S.card}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
          <h2 style={{ ...S.h2, margin: 0 }}>Promo codes</h2>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <select style={{ fontSize:16, padding: '6px 8px', borderRadius: 8, border: '1px solid var(--bdr)', background: 'var(--bg2)', color: 'var(--t1)' }}
              value={codeFilter.status} onChange={(e) => { const f = { ...codeFilter, status: e.target.value }; setCodeFilter(f); loadCodes(locId, f); }}>
              <option value="">All statuses</option><option value="issued">Still to use</option><option value="redeemed">Used</option><option value="voided">Voided</option><option value="expired">Expired</option>
            </select>
            <select style={{ fontSize:16, padding: '6px 8px', borderRadius: 8, border: '1px solid var(--bdr)', background: 'var(--bg2)', color: 'var(--t1)', maxWidth: 200 }}
              value={codeFilter.campaign_id} onChange={(e) => { const f = { ...codeFilter, campaign_id: e.target.value }; setCodeFilter(f); loadCodes(locId, f); }}>
              <option value="">All campaigns</option>
              {campaigns.map((c) => <option key={c.campaign_id} value={c.campaign_id}>{c.name}</option>)}
            </select>
            <button style={{ fontSize:17, padding: '6px 10px', borderRadius: 8, border: '1px solid var(--bdr)', background: 'var(--bg2)', color: 'var(--t2)', cursor: 'pointer', fontWeight: 700 }} onClick={codesCsv} disabled={!codes?.rows?.length}>⬇ CSV</button>
          </div>
        </div>
        <div style={{ display: 'flex', gap: 14, margin: '10px 0 12px', fontSize:16, color: 'var(--t3)', flexWrap: 'wrap' }}>
          <span><b style={{ color: 'var(--t1)' }}>{(codes?.tally?.issued || 0)}</b> still to use</span>
          <span><b style={{ color: 'var(--grn, #3fd97b)' }}>{(codes?.tally?.redeemed || 0)}</b> used</span>
          {codes?.tally?.expired ? <span><b style={{ color: 'var(--t2)' }}>{codes.tally.expired}</b> expired</span> : null}
          {codes?.tally?.voided ? <span><b style={{ color: 'var(--t2)' }}>{codes.tally.voided}</b> voided</span> : null}
          {codesBusy ? <span>refreshing…</span> : null}
        </div>
        {codes?.err && <div style={{ fontSize:16, color: 'var(--red, #f66)' }}>{codes.err}</div>}
        {!codes?.err && (codes?.rows?.length ? (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead><tr>
                <th style={S.th}>Code</th><th style={S.th}>Sent to</th><th style={S.th}>Campaign</th><th style={S.th}>Offer</th>
                <th style={S.th}>Issued</th><th style={S.th}>Status</th><th style={{ ...S.th, textAlign: 'right' }}>Redeemed</th>
              </tr></thead>
              <tbody>
                {codes.rows.map((c) => (
                  <tr key={c.id}>
                    <td style={{ ...S.td, fontFamily: 'var(--font-mono,monospace)', fontWeight: 700 }}>{c.code}</td>
                    <td style={S.td}>{c.customer_name || (c.customer_email || c.customer_phone) || <span style={{ color: 'var(--t4)' }}>shared code</span>}
                      {c.customer_name && (c.customer_email || c.customer_phone) ? <div style={{ fontSize:15, color: 'var(--t4)' }}>{c.customer_email || c.customer_phone}</div> : null}
                    </td>
                    <td style={S.td}>{c.campaign_name || '—'}</td>
                    <td style={S.td}>{c.offer_name || '—'}</td>
                    <td style={S.td}>{c.issued_at ? dateNumeric(c.issued_at) : '—'}</td>
                    <td style={{ ...S.td, color: c.status === 'redeemed' ? 'var(--grn, #3fd97b)' : c.status === 'issued' ? 'var(--t1)' : 'var(--t4)', fontWeight: 700 }}>{c.status === 'issued' ? 'to use' : c.status}</td>
                    <td style={S.tdr}>{c.redeemed_at ? `${dateNumeric(c.redeemed_at)} · ${money(c.redeemed_value)}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {codes.total > codes.rows.length && (
              <div style={{ textAlign: 'center', padding: '10px 0' }}>
                <button style={{ fontSize:17, padding: '6px 12px', borderRadius: 8, border: '1px solid var(--bdr)', background: 'var(--bg2)', color: 'var(--t2)', cursor: 'pointer', fontWeight: 700 }}
                  onClick={() => loadCodes(locId, codeFilter, codes.rows.length, true)} disabled={codesBusy}>Show more ({codes.total - codes.rows.length} more)</button>
              </div>
            )}
          </div>
        ) : <div style={{ fontSize:16, color: 'var(--t4)' }}>No codes yet — attach an offer to a campaign and every recipient gets their own single-use code, listed here.</div>)}
      </div>

      <div style={S.card}>
        <h2 style={S.h2}>By automation</h2>
        {workflows.length === 0 ? <div style={{ fontSize:16, color: 'var(--t4)' }}>No automations yet.</div> : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead><tr><th style={S.th}>Automation</th><th style={{ ...S.th, textAlign: 'right' }}>Enrolled</th><th style={{ ...S.th, textAlign: 'right' }}>Completed</th><th style={{ ...S.th, textAlign: 'right' }}>Sent</th><th style={{ ...S.th, textAlign: 'right' }}>Open</th><th style={{ ...S.th, textAlign: 'right' }}>Click</th><th style={{ ...S.th, textAlign: 'right' }}>Redeemed</th><th style={{ ...S.th, textAlign: 'right' }}>Revenue</th></tr></thead>
            <tbody>
              {workflows.map((w) => (
                <tr key={w.workflow_id}>
                  <td style={S.td}>{w.name} {w.status !== 'active' && <span style={{ fontSize:15, color: 'var(--t4)' }}>· {w.status}</span>}</td>
                  <td style={S.tdr}>{w.enrolled}</td><td style={S.tdr}>{w.completed}<span style={{ color: 'var(--t4)' }}> ({pct(w.completed, w.enrolled)})</span></td>
                  <td style={S.tdr}>{w.sent}</td><td style={S.tdr}>{pct(w.opened, w.sent)}</td><td style={S.tdr}>{pct(w.clicked, w.sent)}</td>
                  <td style={S.tdr}>{w.redeemed}</td><td style={S.tdr}>{money(w.revenue)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 8 }}>Enrolled/Completed are over the window; “Completed (%)” is the conversion to the final step. Sent/Open/Click are this window’s step sends (open/click need the email provider’s tracking webhook). Revenue is orders where a code from this automation was redeemed.</div>
      </div>

      {/* 5.12.68: by site. Sent, opened and clicked by the customer's home venue; redeemed and revenue
          by the venue where the code was used. A site picker shows each campaign and automation there. */}
      <div style={S.card}>
        <h2 style={S.h2}>By site</h2>
        {!sites && <div style={{ fontSize:16, color: 'var(--t4)' }}>Loading…</div>}
        {sites?.err && <div style={{ fontSize:16, color: 'var(--red)' }}>{sites.err}</div>}
        {sites && !sites.err && (sites.venues || []).length < 2 && <div style={{ fontSize:16, color: 'var(--t4)' }}>One site in this company, so the report above is that site.</div>}
        {sites && !sites.err && (sites.venues || []).length >= 2 && (() => {
          const rows = sites.venues || [];
          const un = sites.unassigned || {};
          const forSite = siteView ? [
            ...(sites.campaigns || []).map((c) => ({ key: c.campaign_id, name: c.name, kind: 'Campaign', v: (c.venues || []).find((x) => x.location_id === siteView) })),
            ...(sites.workflows || []).map((w) => ({ key: w.workflow_id, name: w.name, kind: 'Automation', v: (w.venues || []).find((x) => x.location_id === siteView) })),
          ].filter((x) => x.v) : [];
          return (
            <>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={S.th}>Site</th><th style={{ ...S.th, textAlign: 'right' }}>Sent</th><th style={{ ...S.th, textAlign: 'right' }}>Opened</th><th style={{ ...S.th, textAlign: 'right' }}>Clicked</th><th style={{ ...S.th, textAlign: 'right' }}>Link clicks</th><th style={{ ...S.th, textAlign: 'right' }}>Redeemed</th><th style={{ ...S.th, textAlign: 'right' }}>Revenue</th></tr></thead>
                <tbody>
                  {rows.map((v) => (
                    <tr key={v.location_id}>
                      <td style={S.td}>{v.name}</td>
                      <td style={S.tdr}>{v.sent}</td><td style={S.tdr}>{v.opened} <span style={{ color: 'var(--t4)' }}>({pct(v.opened, v.sent)})</span></td><td style={S.tdr}>{v.clicked}</td><td style={S.tdr}>{v.link_clicks}</td>
                      <td style={S.tdr}>{v.redeemed}</td><td style={S.tdr}>{money(v.revenue)}</td>
                    </tr>
                  ))}
                  {(un.sent > 0 || un.redeemed > 0) && (
                    <tr>
                      <td style={{ ...S.td, color: 'var(--t4)' }}>No home venue yet</td>
                      <td style={S.tdr}>{un.sent}</td><td style={S.tdr}>{un.opened}</td><td style={S.tdr}>{un.clicked}</td><td style={S.tdr}></td><td style={S.tdr}>{un.redeemed}</td><td style={S.tdr}></td>
                    </tr>
                  )}
                </tbody>
              </table>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 12, fontSize:16, color: 'var(--t2)' }}>
                Campaigns and automations at
                <select style={{ fontSize:16, padding: '5px 8px', borderRadius: 7, border: '1px solid var(--bdr2)', background: 'var(--bg1)', color: 'var(--t1)', fontFamily: 'inherit' }} value={siteView} onChange={(e) => setSiteView(e.target.value)}>
                  <option value="">pick a site</option>
                  {rows.map((v) => <option key={v.location_id} value={v.location_id}>{v.name}</option>)}
                </select>
              </div>
              {siteView && (forSite.length === 0
                ? <div style={{ fontSize:16, color: 'var(--t4)', marginTop: 8 }}>Nothing sent to or redeemed at this site in the last {days} days.</div>
                : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 8 }}>
                    <thead><tr><th style={S.th}>Campaign / automation</th><th style={{ ...S.th, textAlign: 'right' }}>Sent</th><th style={{ ...S.th, textAlign: 'right' }}>Opened</th><th style={{ ...S.th, textAlign: 'right' }}>Clicked</th><th style={{ ...S.th, textAlign: 'right' }}>Redeemed</th><th style={{ ...S.th, textAlign: 'right' }}>Revenue</th></tr></thead>
                    <tbody>
                      {forSite.map((x) => (
                        <tr key={x.key}>
                          <td style={S.td}>{x.name} <span style={{ fontSize:15, color: 'var(--t4)' }}>· {x.kind}</span></td>
                          <td style={S.tdr}>{x.v.sent}</td><td style={S.tdr}>{x.v.opened}</td><td style={S.tdr}>{x.v.clicked}</td><td style={S.tdr}>{x.v.redeemed}</td><td style={S.tdr}>{money(x.v.revenue)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                ))}
              <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 8 }}>Sent, opened, clicked and link clicks count by the customer's home venue (the one they visit most). Redeemed and revenue count at the venue where the code was used, so a Leeds customer who redeems in Hudds counts for Hudds.</div>
            </>
          );
        })()}
      </div>

      {/* 5.12.67: link clicks. Every link in a campaign or automation email goes through a signed
          redirect that records the click, so this needs no provider webhook. */}
      <div style={S.card}>
        <h2 style={S.h2}>Link clicks</h2>
        {!links && <div style={{ fontSize:16, color: 'var(--t4) ' }}>Loading…</div>}
        {links?.err && <div style={{ fontSize:16, color: 'var(--red)' }}>{links.err}</div>}
        {links && !links.err && (
          <>
            <div style={{ fontSize:16, color: 'var(--t2)', marginBottom: 10 }}><b style={{ color: 'var(--t1)' }}>{links.clicks || 0}</b> clicks by <b style={{ color: 'var(--t1)' }}>{links.customers || 0}</b> customers in the last {days} days.</div>
            {[...(links.campaigns || []).map((c) => ({ ...c, key: c.campaign_id, kind: 'Campaign' })), ...(links.workflows || []).map((w) => ({ ...w, key: w.workflow_id, kind: 'Automation' }))].length === 0
              ? <div style={{ fontSize:16, color: 'var(--t4)' }}>No link clicks in this window. Links in every email sent from now on are tracked.</div>
              : (
                <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                  <thead><tr><th style={S.th}>Campaign / automation</th><th style={{ ...S.th, textAlign: 'right' }}>Clicks</th><th style={{ ...S.th, textAlign: 'right' }}>Customers</th><th style={S.th}></th></tr></thead>
                  <tbody>
                    {[...(links.campaigns || []).map((c) => ({ ...c, key: c.campaign_id, kind: 'Campaign' })), ...(links.workflows || []).map((w) => ({ ...w, key: w.workflow_id, kind: 'Automation' }))].map((c) => (
                      <Fragment key={c.key}>
                        <tr>
                          <td style={S.td}>{c.name} <span style={{ fontSize:15, color: 'var(--t4)' }}>· {c.kind}</span></td>
                          <td style={S.tdr}>{c.clicks}</td><td style={S.tdr}>{c.customers}</td>
                          <td style={{ ...S.td, textAlign: 'right' }}><button style={{ background: 'transparent', border: '1px solid var(--bdr2)', borderRadius: 7, padding: '4px 9px', fontSize:15, cursor: 'pointer', color: 'var(--t2)', fontFamily: 'inherit' }} onClick={() => setOpenLinks((o) => ({ ...o, [c.key]: !o[c.key] }))}>{openLinks[c.key] ? 'Hide links' : `Links (${(c.links || []).length})`}</button></td>
                        </tr>
                        {openLinks[c.key] && (c.links || []).map((l) => (
                          <tr key={l.url}>
                            <td style={{ ...S.td, paddingLeft: 24, fontSize:15, wordBreak: 'break-all' }}><a href={l.url} target="_blank" rel="noreferrer" style={{ color: 'var(--t2)' }}>{l.url}</a></td>
                            <td style={S.tdr}>{l.clicks}</td><td style={S.tdr}>{l.customers}</td><td style={S.td}></td>
                          </tr>
                        ))}
                      </Fragment>
                    ))}
                  </tbody>
                </table>
              )}
            <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 8 }}>A click is counted when a customer opens a link from the email; the customer's record (Customers) lists what they clicked. Some mail scanners open links before the person does, so a click can arrive early.</div>
          </>
        )}
      </div>
    </div>
  );
}

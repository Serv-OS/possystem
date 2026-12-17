// src/admin/sections/AdminRevenue.jsx
// Admin-only "Revenue" section (v5.7.3) — what the PLATFORM makes, per month
// and per location: processed card volume + count by pricing tier
// (card-present / card-not-present / Amex & business / keyed), the commission
// we earn on it (adyen_payments.commission_minor, stamped by adyen-webhook),
// SaaS fees from the ops subscriptions table, and — where settlement reports
// have landed per-payment fees — the margin after what Adyen charges us.
//
// HONESTY RULES, deliberately visible in the UI:
//   · SaaS (v5.7.4): itemized per venue — plan fee + extra devices + Delivery apps —
//     from the server catalog, with quiet advisory notes where the volume band
//     or device count disagrees with the chosen plan. A venue on Free at 0 is
//     a legitimately configured state, not a warning.
//   · Currency (27 Oct 2026): plans are priced per currency (GBP and USD). A
//     venue's SaaS is shown in its own currency, and SaaS totals and the venues
//     by plan line are kept per currency: dollars are never added to pounds.
//     Commission totals are unchanged.
//   · Costs: what Adyen charges US arrives per payment only via settlement
//     report ingestion (fee_minor). Margin is shown only where that data
//     exists; otherwise commission is shown with a note.
//   · Unclassified payments (written before migration 20260821b or before the
//     backfill ran) are counted and flagged, not hidden.
//
// Data comes from the payments-admin `revenue` action (service role, same
// super_admin fence as the rest of the admin portal).

import { useEffect, useState, useCallback } from 'react';
import { supabase } from '../../lib/supabase';
// Check a payment (10 Sep 2026): one card payment proven from Adyen's own
// records, where the money went and what ServOS made on it.
import PaymentCheck from '../components/PaymentCheck';
// 17 Sep 2026, credit and debit priced apart: the ledger can stamp two debit
// categories. The table keeps one column per channel, so a debit category's
// count, volume and earnings are added into its channel's column
// (foldDebitCategories) and the tooltip says how many were debit.
import { foldDebitCategories } from '../../lib/payments/rateCard';
// 27 Oct 2026: plan names per currency (scale is Full for a USD venue).
import { saasPlanName } from '../../lib/saasNewVenue';

const FUNCTIONS_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;

async function callPaymentsAdmin(action, payload) {
  const { data: session } = await supabase.auth.getSession();
  const token = session?.session?.access_token;
  if (!token) throw new Error('not authenticated');
  const res = await fetch(`${FUNCTIONS_URL}/payments-admin`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...payload }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

const TIERS = [
  { id: 'card_present', label: 'Card-present' },
  { id: 'card_not_present', label: 'Card-not-present' },
  { id: 'amex', label: 'Amex & business' },
  { id: 'keyed', label: 'Keyed' },
];

const S = {
  page:  { padding: 0 },
  h1:    { fontSize: 22, fontWeight: 800, color: 'var(--t1)', margin: 0, marginBottom: 4, letterSpacing: '-.01em' },
  sub:   { fontSize: 15, color: 'var(--t3)', marginBottom: 20, maxWidth: 760, lineHeight: 1.5 },
  card:  { background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 12, padding: 18, marginBottom: 14, boxShadow: 'var(--sh)' },
  label: { fontSize: 11, fontWeight: 700, color: 'var(--t3)', marginBottom: 5, display: 'block', textTransform: 'uppercase', letterSpacing: '.06em' },
  input: { padding: '8px 10px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' },
  btn:   { padding: '8px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' },
  btnGhost: { background: 'transparent', color: 'var(--t2)', border: '1px solid var(--bdr2)' },
  errorBox: { padding: 12, background: 'var(--red-d)', color: 'var(--red)', borderRadius: 8, marginBottom: 14, fontSize: 13, border: '1px solid var(--red-b)' },
  note:  { padding: 10, background: 'var(--bg3)', color: 'var(--t2)', borderRadius: 8, fontSize: 12, border: '1px solid var(--bdr2)', marginBottom: 10, lineHeight: 1.5 },
  th:    { fontSize: 11, fontWeight: 700, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.04em', padding: '8px 10px', textAlign: 'right', whiteSpace: 'nowrap' },
  td:    { fontSize: 13, padding: '8px 10px', textAlign: 'right', whiteSpace: 'nowrap', borderTop: '1px solid var(--bdr)' },
};

const monthNow = () => new Date().toISOString().slice(0, 7);

// 27 Oct 2026: a USD amount is written the US way ($149.00, not US$149.00);
// every other currency keeps the en-GB format it always had.
const fmtLocale = (cur) => (String(cur || 'GBP').toUpperCase() === 'USD' ? 'en-US' : 'en-GB');
function money(minor, cur = 'GBP') {
  return new Intl.NumberFormat(fmtLocale(cur), { style: 'currency', currency: cur || 'GBP' }).format((Number(minor) || 0) / 100);
}

// SaaS itemization (v5.7.4). Fees inside r.saas are MAJOR UNITS of the venue's
// own currency (they mirror subscriptions.monthly_fee); saas_fee_minor stays
// minor units like every other money field in this table.
const major = (v, cur = 'GBP') => new Intl.NumberFormat(fmtLocale(cur), { style: 'currency', currency: cur || 'GBP' }).format(Number(v) || 0);
const PLAN_ORDER = ['starter', 'growth', 'scale', 'free'];
const CUR_ORDER = ['GBP', 'USD'];
const sortCurrencies = (keys) => [...keys].sort((a, b) => (CUR_ORDER.indexOf(a) + 1 || 99) - (CUR_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));

// The Delivery apps add on (was the HubRise add on): the server's new names, or the old ones
// while a server from before is still deployed.
const appsOn = (s) => !!(s?.delivery_apps ?? s?.hubrise);
const appsFee = (s) => Number(s?.delivery_apps_fee ?? s?.hubrise_fee ?? 0) || 0;

function saasBreakdown(s, planLabel) {
  if (!s) return null;
  const cur = s.currency || 'GBP';
  const parts = [`${s.plan_label || planLabel(s.plan, cur)} plan${s.plan_fee != null ? ` ${major(s.plan_fee, cur)}` : ''}`];
  if (s.extra_devices > 0) parts.push(`${s.extra_devices} extra device${s.extra_devices === 1 ? '' : 's'} ${major(s.device_fee, cur)}${s.device_price_to_confirm ? ' (price to confirm)' : ''}`);
  if (appsOn(s)) parts.push(`Delivery apps ${major(appsFee(s), cur)}`);
  if (s.stale) parts.push('stored fee differs from plan pricing, re-save the venue in Processing');
  return parts.join(' · ');
}

function Tile({ label, value, hint, accent }) {
  return (
    <div style={{ flex: '1 1 150px', minWidth: 150, border: '1px solid var(--bdr)', borderRadius: 10, padding: '12px 14px', background: 'var(--bg2)' }} title={hint || undefined}>
      <div style={{ fontSize: 10.5, fontWeight: 700, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.05em', marginBottom: 5 }}>{label}</div>
      <div style={{ fontSize: 19, fontWeight: 800, color: accent ? 'var(--acc)' : 'var(--t1)' }}>{value}</div>
    </div>
  );
}

export default function AdminRevenue() {
  const [month, setMonth] = useState(monthNow());
  const [data, setData] = useState(null);      // null = loading, {error} or revenue payload
  const [loading, setLoading] = useState(true);

  const load = useCallback(async (m) => {
    setLoading(true);
    try {
      const r = await callPaymentsAdmin('revenue', { month: m });
      setData(r);
    } catch (e) {
      setData({ error: e.message });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(month); }, [load, month]);

  const cur = data?.currency || 'GBP';
  const totals = data?.totals || {};
  const rows = data?.rows || [];
  const saas = data?.saas || {};
  // Plan names per currency, from the server catalogs when sent.
  // saasPlanName is the fallback for a function deployed before 27 Oct 2026
  // (the top plan is Scale in the UK, Full in the US).
  const planLabel = (p, c = 'GBP') => saas.catalogs?.[c]?.plans?.[p]?.label ?? saasPlanName(p, c);
  // SaaS per currency. A server from before 27 Oct 2026 sends one number only,
  // which is then the report currency's.
  const saasByCur = totals.saas_fee_minor_by_currency
    ?? (totals.saas_fee_minor != null ? { [cur]: totals.saas_fee_minor } : {});
  const saasCurs = sortCurrencies(Object.keys(saasByCur));
  const otherSaasCurs = saasCurs.filter((c) => c !== cur && saasByCur[c]);
  const plansByCur = saas.plans_by_currency ?? (Object.keys(saas.plans || {}).length > 0 ? { [cur]: saas.plans } : {});
  const planCurs = sortCurrencies(Object.keys(plansByCur));

  const exportCsv = () => {
    const esc = (v) => {
      const s = String(v ?? '');
      return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const p2 = (minor) => ((Number(minor) || 0) / 100).toFixed(2);
    const header = [
      'Location', 'Currency', 'Payments', 'Volume', 'Refunds',
      ...TIERS.flatMap(t => [`${t.label} count`, `${t.label} volume`, `${t.label} commission`]),
      'Unclassified count', 'Unclassified volume',
      'Commission total', 'Processor fees (where known)', 'Margin (where known)',
      'SaaS plan', 'SaaS plan fee', 'SaaS extra devices', 'SaaS device fee', 'SaaS Delivery apps', 'SaaS Delivery apps fee', 'SaaS total', 'Platform revenue',
    ];
    const lines = [header.map(esc).join(',')];
    for (const r of rows) {
      const bc = foldDebitCategories(r.by_category);
      lines.push([
        r.name, r.currency || cur, r.payments_count, p2(r.volume_minor), p2(r.refunds_minor),
        ...TIERS.flatMap(t => {
          const c = bc[t.id] || {};
          return [c.count ?? 0, p2(c.volume_minor), p2(c.commission_minor)];
        }),
        bc.unclassified?.count ?? 0, p2(bc.unclassified?.volume_minor),
        p2(r.commission_minor),
        r.fees_minor == null ? '' : p2(r.fees_minor),
        r.margin_minor == null ? '' : p2(r.margin_minor),
        // SaaS breakdown values are MAJOR UNITS of the venue's currency already (never divide by 100)
        r.saas_plan ?? '',
        r.saas?.plan_fee == null ? '' : Number(r.saas.plan_fee).toFixed(2),
        r.saas?.extra_devices ?? '',
        r.saas == null ? '' : Number(r.saas.device_fee || 0).toFixed(2),
        r.saas == null ? '' : (appsOn(r.saas) ? 'yes' : 'no'),
        r.saas == null ? '' : appsFee(r.saas).toFixed(2),
        r.saas_fee_minor == null ? '' : p2(r.saas_fee_minor),
        p2(r.revenue_minor),
      ].map(esc).join(','));
    }
    for (const u of saas.unmapped || []) {
      const s = u.saas || null;
      lines.push([
        `${u.name} (SaaS only)`, u.currency || cur, 0, '', '', ...TIERS.flatMap(() => ['', '', '']), '', '', '', '', '',
        u.plan ?? '',
        s?.plan_fee == null ? '' : Number(s.plan_fee).toFixed(2),
        s?.extra_devices ?? '',
        s == null ? '' : Number(s.device_fee || 0).toFixed(2),
        s == null ? '' : (appsOn(s) ? 'yes' : 'no'),
        s == null ? '' : appsFee(s).toFixed(2),
        (Number(u.monthly_fee) || 0).toFixed(2),
        (Number(u.monthly_fee) || 0).toFixed(2),
      ].map(esc).join(','));
    }
    const blob = new Blob([lines.join('\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `servos-revenue-${month}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  return (
    <div style={S.page}>
      <h1 style={S.h1}>Revenue: what the platform makes</h1>
      <div style={S.sub}>
        What ServOS really makes each month, per currency (never added together): card fees the venues paid, less Adyen's cost and FranPOS's share, plus software plans. Every card payment of the month is read. Plans count from the month each venue started.
      </div>

      <PaymentCheck />

      <div style={{ display: 'flex', gap: 10, alignItems: 'center', marginBottom: 14, flexWrap: 'wrap' }}>
        <label style={{ ...S.label, marginBottom: 0 }}>Month</label>
        <input type="month" value={month} max={monthNow()} onChange={e => e.target.value && setMonth(e.target.value)} style={S.input} />
        <button onClick={() => load(month)} disabled={loading} style={{ ...S.btn, ...S.btnGhost }}>{loading ? 'Loading…' : '↻ Refresh'}</button>
        {rows.length > 0 && <button onClick={exportCsv} style={{ ...S.btn, ...S.btnGhost, marginLeft: 'auto' }}>⬇ Export CSV</button>}
      </div>

      {data?.error && <div style={S.errorBox}>{data.error}</div>}

      {data && !data.error && (
        <>
          {/* v5.12.185: one row of figures per currency, never added together. */}
          {sortCurrencies(Object.keys(data.totals_by_currency || {})).map((c) => {
            const t = data.totals_by_currency[c] || {};
            return (
              <div key={c} style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.08em', color: 'var(--t3)', marginBottom: 6 }}>{c === 'USD' ? 'US DOLLARS' : c === 'GBP' ? 'UK POUNDS' : c}</div>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <Tile label="Card takings" value={money(t.volume_minor, c)} hint={`${t.payments_count ?? 0} card payments at our venues (their money, not ours)`} />
                  <Tile label="Card fees venues paid" value={money(t.venue_fees_minor, c)} hint="What the venues paid in card fees, at their card rates" />
                  <Tile label="Adyen cost" value={money(t.adyen_cost_minor, c)} hint={t.adyen_cost_estimated ? 'Interchange, scheme and Adyen fees. Part estimated until Adyen reports every payment' : "Interchange, scheme and Adyen fees, from Adyen's reports"} />
                  <Tile label="FranPOS share" value={money(t.franpos_minor, c)} hint={`${data.buy_rate?.percent ?? 0.1}% + ${data.buy_rate?.fixedByCurrency?.[c] ?? data.buy_rate?.fixedMinor ?? ''} a payment`} />
                  <Tile label="ServOS keeps on cards" value={money(t.servos_keeps_minor, c)} accent hint="Card fees, less Adyen cost, less FranPOS share" />
                  <Tile label="Software plans" value={money(t.saas_minor, c)} hint="Each venue's monthly plan fee, from the CRM, counted from the month it started" />
                  <Tile label="Total ServOS income" value={money(t.servos_income_minor, c)} accent hint="ServOS keeps on cards + software plans" />
                </div>
              </div>
            );
          })}

          {Object.entries(data.servos_billing_card || {}).map(([c, b]) => (
            <div key={`bill-${c}`} style={S.note}>
              Not counted above: {b.payments} customer payment{b.payments === 1 ? '' : 's'} of ServOS CRM invoices by card ({money(b.volume, c)}), with {money(b.adyen_cost, c)} of Adyen fees. That is money paid to ServOS, not a venue's sales; its card fee is a ServOS cost.
            </div>
          ))}

          {planCurs.length > 0 && (
            <div style={{ fontSize: 12.5, color: 'var(--t3)', marginBottom: 14, display: 'grid', gap: 4 }}>
              {planCurs.map((c) => {
                const pc = plansByCur[c] || {};
                const keys = PLAN_ORDER.filter((k) => pc[k]).concat(Object.keys(pc).filter((k) => !PLAN_ORDER.includes(k)));
                if (keys.length === 0) return null;
                return (
                  <div key={c}>
                    Venues by plan{planCurs.length > 1 ? ` (${c})` : ''}: {keys.map((k) => `${pc[k]} ${planLabel(k, c)}`).join(' · ')}
                  </div>
                );
              })}
            </div>
          )}

          {data.classified === false && (
            <div style={S.note}>
              Payment-type columns are not live yet: migration 20260821b_adyen_rate_card.sql has not been applied, so nothing here is classified or commission-stamped. Apply the migration, deploy adyen-webhook, then run the payment backfill.
            </div>
          )}
          {data.classified !== false && (totals.unclassified_count ?? 0) > 0 && (
            <div style={S.note}>
              {totals.unclassified_count} payment{totals.unclassified_count === 1 ? ' is' : 's are'} not classified into a payment type yet (recorded before the tiered model). Run the adyen-webhook backfill to classify and commission-stamp them.
            </div>
          )}
          {saas.typed === false && (
            <div style={S.note}>
              SaaS plan details (extra devices and the Delivery apps add on) are not stored yet: apply migration 20260822_saas_plans.sql on the Ops database.
              Until then the SaaS column shows each venue's stored monthly fee without the breakdown.
            </div>
          )}
          {totals.fees_minor == null && (
            <div style={S.note}>
              Margin needs what Adyen charges us per payment, which arrives with settlement report ingestion. No payment in this month carries fee data yet, so the table shows commission without a margin column value.
            </div>
          )}
          {(data.not_live_rows ?? 0) > 0 && (
            <div style={S.note}>
              {data.not_live_rows} payment{data.not_live_rows === 1 ? ' is' : 's are'} not counted: test environment payments, or payments recorded before ServOS stamped live or test (7 Sep 2026). The FranPOS statement leaves out the same ones.
            </div>
          )}
          {data.capped && (
            <div style={S.note}>This month has more than 400,000 card payments, so the totals stop there.</div>
          )}

          <div style={{ ...S.card, padding: 0, overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: 'var(--bg2)' }}>
                  <th style={{ ...S.th, textAlign: 'left' }}>Venue</th>
                  <th style={S.th}>Payments</th>
                  <th style={S.th}>Volume</th>
                  {TIERS.map(t => <th key={t.id} style={S.th}>{t.label}</th>)}
                  <th style={S.th}>Card fees paid</th>
                  <th style={S.th}>Adyen + FranPOS</th>
                  <th style={S.th}>ServOS keeps</th>
                  <th style={S.th}>Software plan</th>
                  <th style={S.th}>ServOS income</th>
                </tr>
              </thead>
              <tbody>
                {rows.length === 0 && (
                  <tr><td colSpan={9 + TIERS.length} style={{ ...S.td, textAlign: 'center', color: 'var(--t3)', padding: 28 }}>No payments or SaaS fees recorded for {month}.</td></tr>
                )}
                {rows.map((r) => {
                  const bc = foldDebitCategories(r.by_category);
                  const rcur = r.currency || cur;
                  return (
                    <tr key={r.location_id ?? 'unmatched'}>
                      <td style={{ ...S.td, textAlign: 'left', fontWeight: 600, color: 'var(--t1)' }}>
                        {r.name}
                        {(bc.unclassified?.count ?? 0) > 0 && (
                          <span style={{ fontSize: 10.5, color: 'var(--t4)', marginLeft: 6 }} title="Payments not yet classified into a type — run the backfill.">
                            +{bc.unclassified.count} unclassified
                          </span>
                        )}
                        {/* Advisory SaaS notes — quiet, informational, never alarms */}
                        {r.saas?.recommended_plan && (
                          <div style={{ fontSize: 10.5, color: 'var(--t4)', fontWeight: 400 }}>
                            Volume suggests the {planLabel(r.saas.recommended_plan, r.saas.currency || rcur)} plan (currently {planLabel(r.saas.plan, r.saas.currency || rcur)})
                          </div>
                        )}
                        {r.saas?.devices_over && (
                          <div style={{ fontSize: 10.5, color: 'var(--t4)', fontWeight: 400 }}>
                            {r.saas.devices_over.count} devices paired, plan covers {r.saas.devices_over.allowance}
                          </div>
                        )}
                      </td>
                      <td style={S.td}>{r.payments_count}</td>
                      <td style={S.td}>{money(r.volume_minor, rcur)}</td>
                      {TIERS.map(t => {
                        const c = bc[t.id] || {};
                        return (
                          <td key={t.id} style={{ ...S.td, color: c.count ? 'var(--t2)' : 'var(--t4)' }}
                            title={c.count ? `${c.count} payment${c.count === 1 ? '' : 's'}${c.debit_count ? ` (${c.debit_count} debit)` : ''} · ${money(c.volume_minor, rcur)} volume · ${money(c.commission_minor, rcur)} commission` : 'No payments of this type'}>
                            {c.count ? `${money(c.volume_minor, rcur)} (${c.count})` : '—'}
                          </td>
                        );
                      })}
                      <td style={S.td}>{r.payments_count ? money(r.commission_minor, rcur) : '—'}</td>
                      <td style={{ ...S.td, color: 'var(--t3)' }} title={r.payments_count ? `Adyen ${money(r.adyen_cost_minor, rcur)}${r.adyen_cost_estimated ? ' (part estimated)' : ''} + FranPOS ${money(r.franpos_minor, rcur)}` : ''}>
                        {r.payments_count ? money((r.adyen_cost_minor || 0) + (r.franpos_minor || 0), rcur) : '—'}
                      </td>
                      <td style={{ ...S.td, fontWeight: 700, color: !r.payments_count ? 'var(--t4)' : (r.servos_keeps_minor < 0 ? 'var(--red)' : 'var(--grn)') }}>
                        {r.payments_count ? money(r.servos_keeps_minor, rcur) : '—'}
                      </td>
                      <td style={{ ...S.td, color: r.saas_fee_minor ? 'var(--t2)' : 'var(--t4)' }}
                        title={r.saas ? saasBreakdown(r.saas, planLabel) : (r.saas_plan ? `Plan: ${r.saas_plan}` : 'No subscription mapped to this venue')}>
                        {r.saas_fee_minor == null ? '—' : money(r.saas_fee_minor, r.saas_currency || rcur)}
                        {r.saas && (r.saas.extra_devices > 0 || appsOn(r.saas)) && (
                          <div style={{ fontSize: 10, color: 'var(--t4)', whiteSpace: 'nowrap' }}>{saasBreakdown(r.saas, planLabel)}</div>
                        )}
                      </td>
                      <td style={{ ...S.td, fontWeight: 700, color: 'var(--t1)' }}>{money(r.revenue_minor, rcur)}</td>
                    </tr>
                  );
                })}
                {(saas.unmapped || []).map((u) => (
                  <tr key={`saas-${u.ops_location_id}`}>
                    <td style={{ ...S.td, textAlign: 'left', color: 'var(--t3)' }}>{u.name} <span style={{ fontSize: 10.5, color: 'var(--t4)' }}>SaaS only — no platform mirror</span></td>
                    <td style={S.td}>—</td>
                    <td style={S.td}>—</td>
                    {TIERS.map(t => <td key={t.id} style={{ ...S.td, color: 'var(--t4)' }}>—</td>)}
                    <td style={S.td}>—</td>
                    <td style={S.td}>—</td>
                    <td style={S.td}>—</td>
                    <td style={{ ...S.td, color: 'var(--t2)' }}>{money(Math.round((Number(u.monthly_fee) || 0) * 100), u.currency || cur)}</td>
                    <td style={{ ...S.td, fontWeight: 700 }}>{money(Math.round((Number(u.monthly_fee) || 0) * 100), u.currency || cur)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div style={{ fontSize: 11, color: 'var(--t4)', lineHeight: 1.6 }}>
            Card fees are stamped on each payment at the venue's card rate when it is taken; refunds are not taken off yet.
            Adyen's cost comes from its settlement reports; payments not reported yet are estimated at the same cost per pound. FranPOS's share uses the buy rate on file for the month.
          </div>
        </>
      )}
    </div>
  );
}

// src/backoffice/sections/CardPayments.jsx
//
// "Card payments" — the dedicated ServOS Payments section (v5.6.98), modelled
// on Lightspeed's Financial services page. The Adyen payment reports moved
// here from Reports (Peter, 19 Aug: "all the adyen reports need to be in a
// separate tab called card payments... we don't want to use the word adyen as
// these are ServOS payments").
//
// Tab shape is the FUTURE shape, filled in phases:
//   Overview | Payments | Disputes | Payouts | Documents | Settings
// Payments and Disputes mount the existing self-fetching report components
// (reports/AdyenPayments, reports/AdyenDisputes) unchanged — they carry no
// Reports-shell assumptions. v5.6.99 fills Payouts (reports/AdyenPayouts:
// settlement batches with per-transaction drill-down, fed by
// adyen-report-ingest) and Documents (reports/AdyenStatements: monthly
// printable statement). v5.7.0 (Phase 3) fills Settings: a read-only
// "Processing rates" card served by the adyen-financial `settings` action —
// the venue's agreed rate (per-venue override, else the platform standard,
// set by the platform admin in AdminBillingManager) plus processing/payout
// status chips. Rates are DISPLAY only here: nothing charges from them yet —
// splits/commission collection is Phase 4.
//
// Gated on the venue's processor being 'adyen' (locations.payment_processor
// via the cached getLocationProcessor lookup, same source CardReaders uses).
// Venues on another processor get a short note instead of broken tabs.

import { useEffect, useState } from 'react';
import { supabase, isMock, getLocationId } from '../../lib/supabase';
import { getLocationProcessor } from '../../lib/payments/processor';
import { venueRateRows } from '../../lib/payments/rateCard';
import { currencyConfig } from '../../lib/currency';
import AdyenPayments from './reports/AdyenPayments';
import AdyenDisputes from './reports/AdyenDisputes';
import AdyenPayouts from './reports/AdyenPayouts';
import AdyenStatements from './reports/AdyenStatements';

const TABS = [
  { id: 'overview',  label: 'Overview' },
  { id: 'payments',  label: 'Payments' },
  { id: 'disputes',  label: 'Disputes' },
  { id: 'payouts',   label: 'Payouts' },
  { id: 'documents', label: 'Documents' },
  { id: 'settings',  label: 'Settings' },
];

const S = {
  page: { padding: '24px 32px 40px', height: '100%', overflowY: 'auto', boxSizing: 'border-box' },
  h1:   { fontSize: 30, fontWeight: 800, color: 'var(--t1)', margin: 0, marginBottom: 6, letterSpacing: '-.02em' },
  sub:  { fontSize:17, color: 'var(--t3)', marginBottom: 20, maxWidth: 760, lineHeight: 1.5 },
  card: { background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 16, padding: 22, marginBottom: 16 },
  cardTitle: { fontSize:17, fontWeight: 700, color: 'var(--t1)', marginBottom: 6 },
  cardBody:  { fontSize:16, color: 'var(--t3)', lineHeight: 1.55, margin: 0 },
  tabStrip: { display: 'flex', gap: 6, borderBottom: '1px solid var(--bdr)', marginBottom: 20, flexWrap: 'wrap' },
};

function TabBtn({ active, label, onClick }) {
  return (
    <button onClick={onClick} style={{
      padding: '0 18px', minHeight: 48, border: 'none', borderBottom: `3px solid ${active ? 'var(--acc)' : 'transparent'}`,
      background: 'transparent', color: active ? 'var(--t1)' : 'var(--t3)',
      fontSize:17, fontWeight: active ? 700 : 600, cursor: 'pointer', fontFamily: 'inherit',
      marginBottom: -1, transition: 'color .12s',
    }}>
      {label}
    </button>
  );
}

// 5.12.57: in the currency's own locale, so a USD balance reads "$1,234.00", not "US$1,234.00".
const fmtMinor = (m, cur = 'GBP') =>
  new Intl.NumberFormat(currencyConfig(cur).locale, { style: 'currency', currency: cur }).format((Number(m) || 0) / 100);

// ─── Overview: balances / payout-setup card (Phase 4, v5.7.1) ───────────────
// Driven by the adyen-financial `balances` action, which returns one of four
// states. Only `ready` (the venue's own payment account answered with real
// numbers) replaces the honest "coming" card with balance tiles — every other
// state keeps plain words about where setup actually is. Failures never show
// raw errors here; the fallback is always the honest card.
function BalancesCard({ payout, onCompleteSetup, setupBusy, setupErr }) {
  const bal = payout?.state === 'ready' && Array.isArray(payout.balances) && payout.balances.length
    ? payout.balances[0] : null;

  const completeBtn = payout?.can_complete_setup && (
    <div style={{ marginTop: 10 }}>
      <button onClick={onCompleteSetup} disabled={setupBusy} style={{
        padding: '9px 16px', borderRadius: 8, border: 'none', cursor: 'pointer',
        background: 'var(--acc)', color: '#0b0c10', fontSize:16, fontWeight: 700, fontFamily: 'inherit',
        opacity: setupBusy ? 0.6 : 1,
      }}>
        {setupBusy ? 'Opening…' : 'Complete your payout setup'}
      </button>
      <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 6, lineHeight: 1.5 }}>
        Opens a secure page from our payment partner where you confirm your business details
        and add the bank account your payouts go to. It takes a few minutes.
      </div>
      {setupErr && <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 6 }}>{setupErr}</div>}
    </div>
  );

  if (bal) {
    return (
      <div style={S.card}>
        <div style={S.cardTitle}>Balances</div>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginTop: 4 }}>
          {[['Total balance', bal.total_minor], ['Pending', bal.pending_minor]].map(([label, minor]) => (
            <div key={label} style={{ flex: '1 1 180px', maxWidth: 260, border: '1px solid var(--bdr)', borderRadius: 10, padding: '14px 16px', background: 'var(--bg2)' }}>
              <div style={{ fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 6 }}>{label}</div>
              <div style={{ fontSize: 24, fontWeight: 800, color: 'var(--t1)' }}>{fmtMinor(minor, bal.currency)}</div>
            </div>
          ))}
        </div>
        <p style={{ ...S.cardBody, marginTop: 10 }}>
          {fmtMinor(bal.available_minor, bal.currency)} of this is available now.
          Pending amounts are card payments still settling; they move into your balance automatically.
          {payout.payouts_ok
            ? ' Your balance is paid out to your bank automatically.'
            : ' Payouts to your bank switch on once your payout setup is complete.'}
        </p>
        {!payout.payouts_ok && completeBtn}
      </div>
    );
  }

  if (payout?.state === 'in_progress') {
    return (
      <div style={S.card}>
        <div style={S.cardTitle}>Payout setup in progress</div>
        <p style={S.cardBody}>
          Your venue's own payment account is being set up. Once it is finished your live
          balance appears here and payouts go straight to your bank.
          {payout.has_bank ? '' : ' If we are waiting on anything from you, the button below is the quickest way to finish.'}
        </p>
        {completeBtn}
      </div>
    );
  }

  // not_started / awaiting_enablement / unknown → the honest card, unchanged.
  return (
    <div style={S.card}>
      <div style={S.cardTitle}>Balances and payouts</div>
      <p style={S.cardBody}>
        Balances and instant payouts are coming. They need per-venue payment accounts,
        in progress with our payment partner. Until then, payouts continue on your
        existing settlement schedule.
      </p>
    </div>
  );
}

function Chip({ on, label }) {
  return (
    <span style={{
      fontSize:15, fontWeight: 700, padding: '3px 9px', borderRadius: 999,
      background: on ? 'var(--grn-d, rgba(21,194,106,.1))' : 'var(--bg2)',
      color: on ? 'var(--grn)' : 'var(--t3)',
      border: on ? 'none' : '1px solid var(--bdr)',
      textTransform: 'uppercase', letterSpacing: '.05em',
    }}>
      {label}
    </span>
  );
}

// ─── Settings tab ───────────────────────────────────────────────────────────
// Venue-facing and READ-ONLY. v5.7.3: the adyen-financial `settings` action
// now returns the venue's resolved TIERED rate card and this tab renders it
// the way Lightspeed does — one row per payment type:
//   Card-present (credit & debit) / Card-not-present (online) /
//   American Express & business cards / Manually keyed.
// Rates are set by ServOS (the platform admin) as part of the venue's
// agreement — there is deliberately no editing here. A tier with no agreed
// rate shows an honest dash; no rates at all keeps the honest empty state.
// Older server deploys return only the flat rate, and that single rate view
// is kept as the fallback so the tab never breaks on deploy order.
// 17 Sep 2026: credit and debit share one row until the venue's debit rate is
// priced apart from its credit rate; then each gets its own row
// (src/lib/payments/rateCard.js venueRateRows, so a row never claims
// "credit and debit" over a rate that only credit pays).
const RATE_ROW_IDS = ['card_present', 'card_not_present', 'amex', 'keyed'];

function SettingsTab({ status }) {
  const [data, setData] = useState(null);   // null = loading, {error} or settings payload

  useEffect(() => {
    let alive = true;
    (async () => {
      if (isMock) {
        if (alive) setData({ ok: true,
          rates: { percent: 1.4, fixed_pence: 5, source: 'platform' },
          rate_card: {
            card_present: { percent: 1.4, fixed_pence: 5, source: 'platform' },
            card_not_present: { percent: 1.9, fixed_pence: 10, source: 'platform' },
            amex: { percent: 2.5, fixed_pence: 10, source: 'platform' },
            keyed: { percent: 2.9, fixed_pence: 15, source: 'platform' },
          },
          account: {} });
        return;
      }
      try {
        const locId = await getLocationId().catch(() => null);
        const { data: { session } } = await supabase.auth.getSession();
        if (!session || !locId) { if (alive) setData({ error: 'Sign in to view your payment settings.' }); return; }
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/adyen-financial`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ action: 'settings', ops_location_id: locId }),
        });
        const j = await res.json();
        if (alive) setData(res.ok && j?.ok ? j : { error: j?.error || `HTTP ${res.status}` });
      } catch (e) { if (alive) setData({ error: e.message }); }
    })();
    return () => { alive = false; };
  }, []);

  const active = status?.ok && status?.merchant;
  const rates = data?.rates;
  const rateCard = data?.rate_card;
  const hasTiered = rateCard && RATE_ROW_IDS.some(id => rateCard[id]);
  const rateRows = venueRateRows(rateCard);
  const hasFlat = rates && (rates.percent != null || rates.fixed_pence != null);
  const hasRate = hasTiered || hasFlat;
  // "1.4% + 5p", trimming trailing zeros on the percent.
  const pctFmt = (v) => String(+Number(v ?? 0).toFixed(2));
  const rateFmt = (t) => `${pctFmt(t.percent)}% + ${Math.round(Number(t.fixed_pence ?? 0))}p`;

  return (
    <>
      <div style={S.card}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
          <div style={S.cardTitle}>Processing rates</div>
          <Chip on={!!active} label={active ? 'Processing active' : 'Processing enabled'} />
          <Chip on={!!data?.account?.payouts_ok} label={data?.account?.payouts_ok ? 'Payouts enabled' : 'Standard payout schedule'} />
        </div>
        {data == null && <p style={S.cardBody}>Loading your rates…</p>}
        {data?.error && (
          <p style={S.cardBody}>We could not load your rates right now. {data.error}</p>
        )}
        {data?.ok && hasRate && hasTiered && (
          <>
            <div style={{ border: '1px solid var(--bdr)', borderRadius: 10, background: 'var(--bg2)', maxWidth: 460, overflow: 'hidden' }}>
              <div style={{ fontSize:15, fontWeight: 700, color: 'var(--t3)', padding: '12px 16px 8px' }}>
                What you pay per card payment
              </div>
              {rateRows.map((row, i) => {
                const t = row.rate;
                return (
                  <div key={row.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 12, padding: '10px 16px', borderTop: i === 0 ? 'none' : '1px solid var(--bdr)' }}>
                    <span style={{ fontSize:16, color: 'var(--t2)' }}>{row.label}</span>
                    <span style={{ fontSize: 15, fontWeight: 800, color: t ? 'var(--t1)' : 'var(--t4)', whiteSpace: 'nowrap' }}
                      title={t ? undefined : 'No rate agreed for this payment type yet.'}>
                      {t ? rateFmt(t) : '—'}
                    </span>
                  </div>
                );
              })}
            </div>
            <p style={{ ...S.cardBody, marginTop: 10 }}>
              All-in rates, per card payment. Your rates are set in your ServOS Payments
              agreement. To review them, talk to your ServOS account manager.
            </p>
          </>
        )}
        {data?.ok && hasRate && !hasTiered && (
          <>
            {/* Fallback for an older server deploy that only returns the flat rate. */}
            <div style={{ border: '1px solid var(--bdr)', borderRadius: 10, padding: '14px 16px', background: 'var(--bg2)', maxWidth: 420 }}>
              <div style={{ fontSize:15, fontWeight: 700, color: 'var(--t3)', marginBottom: 6 }}>
                What you pay per card transaction
              </div>
              <div style={{ fontSize: 24, fontWeight: 800, color: 'var(--t1)' }}>
                {pctFmt(rates.percent)}% + {Math.round(Number(rates.fixed_pence ?? 0))}p
              </div>
              <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 6, lineHeight: 1.5 }}>
                One simple all-in rate, per card payment.
              </div>
            </div>
            <p style={{ ...S.cardBody, marginTop: 10 }}>
              Your rates are set in your ServOS Payments agreement. To review them, talk to
              your ServOS account manager.
            </p>
          </>
        )}
        {data?.ok && !hasRate && (
          <p style={S.cardBody}>
            Your processing rates are in your ServOS Payments agreement and have not been
            added to this page yet. Contact ServOS support and we will show them here.
          </p>
        )}
      </div>
      <div style={S.card}>
        <div style={S.cardTitle}>Payouts and bank details</div>
        <p style={S.cardBody}>
          Payout schedule, bank details and statement descriptor settings arrive with
          per-venue payment accounts, in progress with our payment partner. Until then,
          payouts continue on your existing settlement schedule. For card terminal
          settings, see Hardware, then Card readers.
        </p>
      </div>
    </>
  );
}

export default function CardPayments() {
  const [processor, setProcessor] = useState(null);   // null = still resolving
  const [tab, setTab] = useState('overview');
  const [status, setStatus] = useState(null);         // adyen-terminal-admin 'status' (best effort)
  const [payout, setPayout] = useState(null);         // adyen-financial 'balances' (best effort)
  const [setupBusy, setSetupBusy] = useState(false);
  const [setupErr, setSetupErr] = useState(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      if (isMock) { if (alive) setProcessor('adyen'); return; }
      const locId = await getLocationId().catch(() => null);
      const p = await getLocationProcessor(locId).catch(() => 'adyen');
      if (alive) setProcessor(p);
    })();
    return () => { alive = false; };
  }, []);

  // Overview enrichment — the same status probe the Card terminals panel uses.
  // Best effort only: a failure leaves the static copy, never an error screen.
  useEffect(() => {
    if (processor !== 'adyen' || isMock) return;
    let alive = true;
    (async () => {
      try {
        const locId = await getLocationId().catch(() => null);
        const { data: { session } } = await supabase.auth.getSession();
        if (!session || !locId) return;
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/adyen-terminal-admin`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ action: 'status', ops_location_id: locId }),
        });
        const j = await res.json();
        if (alive && res.ok && j?.ok) setStatus(j);
      } catch { /* static copy is the fallback */ }
    })();
    return () => { alive = false; };
  }, [processor]);

  // Balances / payout-setup state for the Overview card. Best effort: any
  // failure leaves the honest "coming" card, never an error screen.
  useEffect(() => {
    if (processor !== 'adyen') return;
    if (isMock) {
      setPayout({ ok: true, state: 'ready', payouts_ok: true, balances: [{ currency: 'GBP', total_minor: 123456, pending_minor: 21050, available_minor: 102406 }] });
      return;
    }
    let alive = true;
    (async () => {
      try {
        const locId = await getLocationId().catch(() => null);
        const { data: { session } } = await supabase.auth.getSession();
        if (!session || !locId) return;
        const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/adyen-financial`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
          body: JSON.stringify({ action: 'balances', ops_location_id: locId }),
        });
        const j = await res.json();
        if (alive && res.ok && j?.ok) setPayout(j);
      } catch { /* honest card is the fallback */ }
    })();
    return () => { alive = false; };
  }, [processor]);

  // "Complete your payout setup" — mints a fresh single-use hosted onboarding
  // link (they expire in 4 minutes, so never reuse a stored one) and opens it.
  // The tab MUST open synchronously, before any await, or popup blockers eat it.
  const completeSetup = async () => {
    if (setupBusy) return;
    setSetupBusy(true); setSetupErr(null);
    const w = window.open('', '_blank');
    try {
      const locId = await getLocationId().catch(() => null);
      const { data: { session } } = await supabase.auth.getSession();
      if (!session || !locId) throw new Error('no session');
      const res = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/adyen-financial`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session.access_token}` },
        // No return_url: the fn's default is the live operator host, so the
        // hosted onboarding never returns the venue to dev.serv-os.app.
        body: JSON.stringify({ action: 'payout_setup_link', ops_location_id: locId }),
      });
      const j = await res.json();
      if (res.ok && j?.ok && j.url) {
        if (w) w.location = j.url; else window.open(j.url, '_blank', 'noopener');
      } else {
        if (w) w.close();
        setSetupErr(j?.error || 'We could not open the setup page right now. Try again in a moment.');
      }
    } catch {
      if (w) w.close();
      setSetupErr('We could not open the setup page right now. Try again in a moment.');
    } finally { setSetupBusy(false); }
  };

  if (processor == null) {
    return <div className="sv-form sv-report" style={S.page}><div style={{ padding: 24, color: 'var(--t3)', fontSize:16 }}>Loading…</div></div>;
  }

  if (processor !== 'adyen') {
    return (
      <div className="sv-form sv-report" style={S.page}>
        <h1 style={S.h1}>ServOS Payments</h1>
        <div style={S.sub}>Card payment processing, disputes and payouts in one place.</div>
        <div style={S.card}>
          <div style={S.cardTitle}>ServOS Payments is not enabled for this venue</div>
          <p style={S.cardBody}>
            This venue takes cards through a different payment setup, so ServOS Payments
            reporting is not available here. Talk to ServOS if you would like to move this
            venue onto ServOS Payments.
          </p>
        </div>
      </div>
    );
  }

  const active = status?.ok && status?.merchant;

  return (
    <div className="sv-form sv-report" style={S.page}>
      <div className="sv-hello" style={{ display:'block', marginBottom:18 }}>
        <div className="sv-where">Payments</div>
        <h1 className="sv-h1">ServOS Payments</h1>
        <p className="sv-sub">Card payment processing for this venue: payments, disputes, payouts and documents.</p>
      </div>

      <div style={S.tabStrip}>
        {TABS.map(t => <TabBtn key={t.id} active={tab === t.id} label={t.label} onClick={() => setTab(t.id)} />)}
      </div>

      {tab === 'overview' && (
        <>
          <div style={S.card}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 19, fontWeight: 800, color: 'var(--t1)' }}>{status?.venue || 'This venue'}</div>
              <span style={{
                fontSize:15, fontWeight: 700, padding: '4px 12px', borderRadius: 999,
                background: 'var(--grn-d, rgba(21,194,106,.1))', color: 'var(--grn)',
              }}>
                {active ? 'Processing active' : 'Processing enabled'}
              </span>
            </div>
            <p style={{ ...S.cardBody, marginTop: 8 }}>
              Card payments at this venue are processed by ServOS Payments.
              {status?.storeId
                ? ' Card terminals are registered and payments route to this venue automatically.'
                : ''}
              {' '}Every payment, refund and dispute appears in the tabs above as it happens.
            </p>
          </div>
          <BalancesCard payout={payout} onCompleteSetup={completeSetup} setupBusy={setupBusy} setupErr={setupErr} />
        </>
      )}

      {tab === 'payments' && <AdyenPayments />}
      {tab === 'disputes' && <AdyenDisputes />}

      {tab === 'payouts' && <AdyenPayouts />}
      {tab === 'documents' && <AdyenStatements />}
      {tab === 'settings' && <SettingsTab status={status} />}
    </div>
  );
}

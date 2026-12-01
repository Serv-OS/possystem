// src/backoffice/sections/BoBilling.jsx
//
// Back Office, Settings, Billing (v5.12.180, 1 Dec 2026).
//
// Peter: a venue sees its ServOS invoices and the card that pays them, inside the Back Office,
// found by its venue code, and the code is shown to them. Everything comes from the bo-billing
// edge function, which checks this login holds the venue (owner or manager) and asks the ServOS
// CRM server to server. Pay, View and Change card open the CRM's own pages in a new tab.
import { useCallback, useEffect, useMemo, useState } from 'react';
import { supabase, isMock } from '../../lib/supabase';
import { money } from '../../lib/currency';
import { amountDue } from '../../../supabase/functions/_shared/boBillingRules.js';

const card = { background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 14, padding: 20, marginBottom: 14 };
const btn = (primary) => ({
  padding: '9px 16px', borderRadius: 10, cursor: 'pointer', fontFamily: 'inherit', fontSize: 13.5, fontWeight: 700, whiteSpace: 'nowrap',
  border: primary ? '1px solid var(--acc)' : '1px solid var(--bdr2)',
  background: primary ? 'var(--acc)' : 'transparent',
  color: primary ? 'var(--bg)' : 'var(--t1)',
});
const pill = (tone) => ({
  display: 'inline-block', padding: '3px 10px', borderRadius: 999, fontSize: 12, fontWeight: 700, whiteSpace: 'nowrap',
  background: tone === 'red' ? 'var(--red-d)' : tone === 'acc' ? 'var(--acc-d)' : 'var(--bg3)',
  color: tone === 'red' ? 'var(--red)' : tone === 'acc' ? 'var(--acc)' : 'var(--t2)',
  border: `1px solid ${tone === 'red' ? 'var(--red-b)' : tone === 'acc' ? 'var(--acc-b)' : 'var(--bdr)'}`,
});
const STATUS = { open: ['Due', 'acc'], overdue: ['Overdue', 'red'], paid: ['Paid', 'plain'] };

const MOCK = {
  ok: true, venue_code: 'SV-1012',
  billing: {
    locationName: 'Demo venue', companyName: 'Demo company', currency: 'GBP', free: false, cardsOn: true,
    card: { brand: 'visa', last4: '4242', expiry: '03/30', companyWide: true },
    invoices: [
      { id: 'a', number: 'INV-1041', issueDate: '2026-12-01', dueDate: '2026-12-15', total: 89, balance: 89, currency: 'GBP', status: 'open', siteWide: false, payUrl: null },
      { id: 'b', number: 'INV-1002', issueDate: '2026-11-01', dueDate: '2026-11-15', total: 89, balance: 0, currency: 'GBP', status: 'paid', siteWide: false, payUrl: null },
    ],
  },
};

function niceDate(iso) {
  if (!iso) return '';
  const d = new Date(`${iso}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
const brandName = (b) => ({ visa: 'Visa', mc: 'Mastercard', mastercard: 'Mastercard', amex: 'Amex', maestro: 'Maestro' }[String(b || '').toLowerCase()] || (b ? String(b) : 'Card'));

async function callBilling(locationId, action) {
  const { data, error } = await supabase.functions.invoke('bo-billing', { body: { location_id: locationId, action } });
  if (error) {
    let msg = error.message || 'Something went wrong.';
    try { const b = await error.context?.json?.(); if (b?.error) msg = b.error; } catch { /* keep the plain message */ }
    throw new Error(msg);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

export default function BoBilling({ locationId }) {
  const [state, setState] = useState({ loading: true, error: null, data: null });
  const [cardBusy, setCardBusy] = useState(false);
  const [cardError, setCardError] = useState(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (isMock) { setState({ loading: false, error: null, data: MOCK }); return; }
    if (!locationId) { setState({ loading: false, error: null, data: null }); return; }
    setState((s) => ({ ...s, loading: true, error: null }));
    try {
      setState({ loading: false, error: null, data: await callBilling(locationId, 'load') });
    } catch (e) {
      setState({ loading: false, error: e.message, data: null });
    }
  }, [locationId]);
  useEffect(() => { load(); }, [load]);

  const changeCard = async () => {
    setCardError(null);
    if (isMock) return;
    // Open the tab first, inside the tap, so a browser never blocks it as a pop up.
    const win = window.open('', '_blank');
    setCardBusy(true);
    try {
      const r = await callBilling(locationId, 'change_card');
      if (win) win.location.href = r.url; else window.location.href = r.url;
    } catch (e) {
      if (win) win.close();
      setCardError(e.message);
    } finally {
      setCardBusy(false);
    }
  };

  const copyCode = (code) => {
    try { navigator.clipboard?.writeText(code); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* nothing to do */ }
  };

  const data = state.data;
  const code = data?.venue_code || null;
  const b = data?.billing || null;
  const due = useMemo(() => amountDue(b?.invoices || []), [b]);
  const dueText = Object.entries(due).map(([cur, v]) => money(v, cur)).join(' + ');

  return (
    <div data-testid="bo-billing" style={{ maxWidth: 900 }}>
      <div style={{ fontSize: 22, fontWeight: 800, color: 'var(--t1)', marginBottom: 4 }}>Billing</div>
      <div style={{ fontSize: 13.5, color: 'var(--t2)', lineHeight: 1.55, marginBottom: 18 }}>
        Your ServOS invoices for this venue and the card that pays them each month.
      </div>

      {!locationId && !isMock && <div style={card}>Pick a venue to see its billing.</div>}
      {locationId && state.loading && <div style={{ ...card, color: 'var(--t3)' }}>Loading…</div>}
      {state.error && (
        <div style={{ ...card, color: 'var(--red)' }}>
          <div style={{ marginBottom: 12 }}>{state.error}</div>
          <button type="button" style={btn(false)} onClick={load}>Try again</button>
        </div>
      )}

      {data && !state.loading && (
        <>
          <div style={{ ...card, display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ fontSize: 13, color: 'var(--t2)', marginBottom: 4 }}>Your ServOS ID</div>
              <div data-testid="bo-billing-code" style={{ fontSize: 30, fontWeight: 800, letterSpacing: 1, color: 'var(--t1)', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace' }}>
                {code || 'Not set yet'}
              </div>
              <div style={{ fontSize: 13, color: 'var(--t3)', marginTop: 4 }}>
                {code ? 'Quote this when you contact ServOS support.' : 'ServOS has not given this venue an ID yet. Please contact ServOS support.'}
              </div>
            </div>
            {code && <button type="button" style={btn(false)} onClick={() => copyCode(code)}>{copied ? 'Copied' : 'Copy'}</button>}
          </div>

          {code && !b && (
            <div style={{ ...card, color: 'var(--t2)' }}>
              No billing is linked to {code} yet. If you think this is wrong, please contact ServOS support and quote your ID.
            </div>
          )}

          {b && (
            <>
              <div style={card}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--t1)', marginBottom: 4 }}>Card for monthly billing</div>
                    {b.free && <div style={{ fontSize: 14, color: 'var(--t2)' }}>This venue is free of charge, so it needs no card.</div>}
                    {!b.free && b.card && (
                      <div style={{ fontSize: 14, color: 'var(--t1)' }}>
                        {brandName(b.card.brand)} ending {b.card.last4 || '····'}{b.card.expiry ? `, expires ${b.card.expiry}` : ''}
                        {b.card.companyWide && b.companyName && <span style={{ color: 'var(--t3)' }}> (pays for all of {b.companyName})</span>}
                      </div>
                    )}
                    {!b.free && !b.card && <div style={{ fontSize: 14, color: 'var(--t2)' }}>No card saved. Invoices are not paid automatically until you add one.</div>}
                    {!b.free && !b.cardsOn && <div style={{ fontSize: 13, color: 'var(--t3)', marginTop: 6 }}>Saving a card is not open yet for your account. You can still pay each invoice by card.</div>}
                  </div>
                  {!b.free && b.cardsOn && (
                    <button type="button" style={btn(true)} disabled={cardBusy} onClick={changeCard}>
                      {cardBusy ? 'Opening…' : b.card ? 'Change card' : 'Add a card'}
                    </button>
                  )}
                </div>
                {cardError && <div style={{ color: 'var(--red)', fontSize: 13.5, marginTop: 10 }}>{cardError}</div>}
              </div>

              <div style={card}>
                <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
                  <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--t1)', flex: 1 }}>Invoices</div>
                  {dueText && <div style={{ fontSize: 14, color: 'var(--t1)' }}>To pay: <b>{dueText}</b></div>}
                </div>
                {b.invoices.length === 0 && <div style={{ fontSize: 14, color: 'var(--t2)' }}>No invoices yet.</div>}
                {b.invoices.map((i) => {
                  const [label, tone] = STATUS[i.status] || STATUS.open;
                  const unpaid = i.status !== 'paid' && i.balance > 0;
                  return (
                    <div key={i.id} style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '12px 0', borderTop: '1px solid var(--bdr)' }}>
                      <div style={{ flex: 1, minWidth: 200 }}>
                        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--t1)' }}>
                          {i.number}{i.siteWide && <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--t3)' }}> · whole company</span>}
                        </div>
                        <div style={{ fontSize: 13, color: 'var(--t3)' }}>
                          {i.issueDate ? `Issued ${niceDate(i.issueDate)}` : ''}{i.dueDate && i.status !== 'paid' ? ` · due ${niceDate(i.dueDate)}` : ''}
                        </div>
                      </div>
                      <div style={{ textAlign: 'right', minWidth: 110 }}>
                        <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--t1)' }}>{money(i.total, i.currency)}</div>
                        {unpaid && i.balance !== i.total && <div style={{ fontSize: 12.5, color: 'var(--t3)' }}>{money(i.balance, i.currency)} left</div>}
                      </div>
                      <span style={pill(tone)}>{label}</span>
                      {i.payUrl && (
                        <a href={i.payUrl} target="_blank" rel="noopener noreferrer" style={{ ...btn(unpaid), textDecoration: 'none' }}>
                          {unpaid ? 'Pay' : 'View'}
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}

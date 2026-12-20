// src/surfaces/foodhall/FoodHallCheckout.jsx
//
// FOOD HALL release 1 (19 Dec 2026): the hall's one checkout. Name and phone once, one card
// payment at the HALL site for every venue, then place_food_hall_order turns it into one order
// per venue (all or nothing). Each venue's share is priced by lib/foodHall/hallOrder.js with the
// same functions online ordering uses. No gift card, promo, reward, tip or delivery in release 1.

import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { fetchActiveDiscountRules } from '../../lib/db';
import { buildScheduleCtx } from '../../lib/locationTime';
import AdyenPaymentForm from '../../components/AdyenPaymentForm';
import { requestPaymentProof, ensureCustomerSession } from '../../lib/publicOrderClient';
import { money, venueCurrency } from '../../lib/currency';
import { venueDisplayName } from '../../lib/venueDisplayName';
import { checkoutPhone } from '../../lib/online/checkoutPhone';
import { hallVenueMoney, buildHallVenueOrder, newHallRef } from '../../lib/foodHall/hallOrder';
import { venuesInBasket } from '../../lib/foodHall/hallBasket';
import { isComboPick } from '../../lib/combo';

const wideId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);

const st = {
  back: { position: 'fixed', inset: 0, zIndex: 80, background: 'rgba(0,0,0,.45)', display: 'flex', alignItems: 'flex-end', justifyContent: 'center' },
  sheet: { width: '100%', maxWidth: 560, maxHeight: '92vh', overflowY: 'auto', background: '#fff', color: '#111', borderRadius: '16px 16px 0 0', padding: 20, fontSize: 17 },
  h: { fontSize: 22, fontWeight: 800, marginBottom: 12 },
  block: { border: '1px solid #e3e3e0', borderRadius: 12, padding: 12, marginBottom: 10 },
  input: { width: '100%', minHeight: 48, padding: '0 12px', borderRadius: 10, border: '1px solid #ccc', fontSize: 17, fontFamily: 'inherit', boxSizing: 'border-box', marginBottom: 10 },
  btn: { width: '100%', minHeight: 52, borderRadius: 12, border: 'none', background: '#111', color: '#fff', fontSize: 17, fontWeight: 800, fontFamily: 'inherit', cursor: 'pointer' },
  ghost: { width: '100%', minHeight: 48, borderRadius: 12, border: '1px solid #ccc', background: '#fff', color: '#111', fontSize: 16, fontWeight: 700, fontFamily: 'inherit', cursor: 'pointer', marginTop: 8 },
  err: { color: '#c62828', fontSize: 15, marginTop: 10 },
};

export default function FoodHallCheckout({ hallLocation, venues, parts, onClose, onPlaced }) {
  const [rules, setRules] = useState(null);   // opsId -> auto offer rules (null while loading)
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [step, setStep] = useState('details');   // details | pay | placing | done | stuck
  const [error, setError] = useState('');
  const [placed, setPlaced] = useState(null);
  const idsRef = useRef(null);
  if (!idsRef.current) idsRef.current = { hallRef: newHallRef(), checkKey: wideId() };
  const { hallRef } = idsRef.current;

  const inBasket = useMemo(() => venuesInBasket(venues, parts), [venues, parts]);
  const tz = hallLocation?.timezone || 'Europe/London';
  const hallOpsId = hallLocation?.ops_location_id || hallLocation?.id;

  useEffect(() => {
    let live = true;
    Promise.all(inBasket.map((v) => fetchActiveDiscountRules(v.opsId).then(({ data }) => [v.opsId, Array.isArray(data) ? data : []]).catch(() => [v.opsId, []])))
      .then((pairs) => { if (live) setRules(Object.fromEntries(pairs)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inBasket.map((v) => v.opsId).join(',')]);

  // Each venue's share, priced as online ordering prices it. Frozen once the card form opens.
  const shares = useMemo(() => {
    if (!rules) return null;
    const sched = buildScheduleCtx(tz);
    return inBasket.map((v) => {
      const p = parts[v.opsId];
      return { venue: v, part: p, money: hallVenueMoney({ cart: p.cart, taxCtx: p.taxCtx, taxRates: p.taxRates, autoRules: rules[v.opsId] || [], scheduleCtx: sched }) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rules, step === 'details' ? parts : null]);
  const totalMinor = (shares || []).reduce((s, x) => s + x.money.totalMinor, 0);
  const gate = inBasket.map((v) => parts[v.opsId]?.vatGate).find(Boolean) || null;
  const phoneRule = checkoutPhone({ phone, venue: hallLocation });

  const toPay = () => {
    if (!name.trim()) { setError('Please add your name, so each counter can call you.'); return; }
    if (!phoneRule.ok) { setError(phoneRule.problem || 'Please add a mobile number, so each counter can text you when it is ready.'); return; }
    if (gate) { setError(gate.message || 'Prices are still loading. Please wait a moment.'); return; }
    if (!shares || totalMinor <= 0) { setError('Your basket is empty.'); return; }
    setError(''); setStep('pay');
  };

  const onPaid = async (paymentIntent) => {
    setStep('placing'); setError('');
    const payId = paymentIntent?.id || null;
    const proof = await requestPaymentProof({ opsLocationId: hallOpsId, processor: 'adyen', kind: 'card', paymentRef: payId });
    if (!proof?.proofId) { setStep('stuck'); return; }
    const now = new Date();
    const customer = { name: name.trim(), phone: phoneRule.send, email: email.trim() };
    const orders = shares.map((s, i) => {
      const ref = `${hallRef}-${i + 1}`;
      const { order, check } = buildHallVenueOrder({
        venue: s.venue.opsId, money: s.money, cart: s.part.cart, ref, checkId: `chk-${ref}-${idsRef.current.checkKey}`,
        customer, menuId: s.part.menuId, payId, now, tz, hallRef, hallName: venueDisplayName(hallLocation),
      });
      return { location_id: s.venue.opsId, order, check };
    });
    await ensureCustomerSession();
    let res;
    try {
      res = await supabase.rpc('place_food_hall_order', { p_hall_location_id: hallOpsId, p_hall_ref: hallRef, p_orders: orders, p_proof_ids: [proof.proofId] });
    } catch (e) { res = { data: null, error: e }; }
    const d = res?.data;
    if (res?.error || !d?.ok) {
      setStep('stuck');
      setError(d?.message || '');
      return;
    }
    setPlaced(shares.map((s, i) => ({ name: s.venue.name, ref: `${hallRef}-${i + 1}` })));
    setStep('done');
    onPlaced?.();
  };

  return (
    <div style={st.back} role="dialog" aria-modal="true">
      <div style={st.sheet}>
        {step === 'done' ? (
          <>
            <div style={st.h}>Thank you, your order is in</div>
            <div style={{ marginBottom: 12 }}>Order {hallRef}. Each counter makes its own part. Collect from each counter when it is ready.</div>
            {(placed || []).map((p) => <div key={p.ref} style={st.block}><b>{p.name}</b><br/>Order {p.ref}</div>)}
            <button type="button" style={st.btn} onClick={onClose}>Done</button>
          </>
        ) : step === 'stuck' ? (
          <>
            <div style={st.h}>Your payment went through</div>
            <div style={{ marginBottom: 12 }}>We could not send the order to the counters yet. Please show this to a member of staff: order {hallRef}. You will not be charged twice.</div>
            {error && <div style={st.err}>{error}</div>}
            <button type="button" style={st.btn} onClick={onClose}>Close</button>
          </>
        ) : (
          <>
            <div style={st.h}>Your order</div>
            {!shares ? <div>Loading…</div> : shares.map((s) => (
              <div key={s.venue.opsId} style={st.block}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800 }}>
                  <span>{s.venue.name}</span><span>{money(s.money.totalMinor / 100)}</span>
                </div>
                {s.part.cart.filter((l) => !isComboPick(l)).map((l, i) => (
                  <div key={l.uid || i} style={{ fontSize: 15, color: '#444', marginTop: 4 }}>{l.qty || 1} x {l.name}</div>
                ))}
              </div>
            ))}
            <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, fontSize: 19, margin: '12px 0' }}>
              <span>Total</span><span>{money(totalMinor / 100)}</span>
            </div>
            {step === 'details' && (
              <>
                <input style={st.input} placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name"/>
                <input style={st.input} placeholder="Mobile (for a text when it's ready)" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel"/>
                <input style={st.input} placeholder="Email for your receipt (optional)" value={email} onChange={(e) => setEmail(e.target.value)} inputMode="email" autoComplete="email"/>
                <button type="button" style={st.btn} onClick={toPay} disabled={!shares}>Pay {money(totalMinor / 100)}</button>
              </>
            )}
            {step === 'pay' && (
              <AdyenPaymentForm
                locationId={hallLocation?.id}
                amountMinor={totalMinor}
                currency={venueCurrency()}
                reference={hallRef}
                merchantName={venueDisplayName(hallLocation)}
                customerEmail={email.trim() || undefined}
                onSuccess={onPaid}
                onError={(e) => setError(e?.message || 'Payment failed')}
              />
            )}
            {step === 'placing' && <div style={{ fontWeight: 700 }}>Sending your order to the counters…</div>}
            {error && <div style={st.err}>{error}</div>}
            {step !== 'placing' && <button type="button" style={st.ghost} onClick={onClose}>Back to the menus</button>}
          </>
        )}
      </div>
    </div>
  );
}

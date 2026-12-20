// src/surfaces/foodhall/FoodHallCheckout.jsx
//
// FOOD HALL (19 Dec 2026): the hall's one checkout. Name and phone once, one card payment at
// the HALL site for every venue. Part 2: the card is only HELD; place_food_hall_order places
// each venue's order on its own (a venue that says no is left out, Peter's rule), then
// adyen-checkout hall_settle charges the card for exactly the orders placed, split to each
// venue's own account, or releases the hold when no venue took the order. Each venue's share is priced by lib/foodHall/hallOrder.js with the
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
import { venueOpenInfo } from '../../lib/foodHall/hallOpen';
import { readFoodHall } from '../../lib/foodHall/foodHallPublic';
import { publicCheckTaxFields } from '../../lib/publicCheckTax';
import { prepMinutes, prepRuleFromLocation, liveOrderCount } from '../../lib/prepTime';
import { leadMinutesFor } from '../../lib/online/orderTiming';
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

const s_name = (s) => s?.venue?.name || 'A counter';

export default function FoodHallCheckout({ hallLocation, venues, parts, onClose, onPlaced }) {
  const [rules, setRules] = useState(null);   // opsId -> auto offer rules (null while loading)
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [step, setStep] = useState('details');   // details | pay | placing | done | refused | stuck
  const [error, setError] = useState('');
  const [placed, setPlaced] = useState(null);
  const [refused, setRefused] = useState([]);
  const idsRef = useRef(null);
  if (!idsRef.current) idsRef.current = { hallRef: newHallRef(), checkKey: wideId() };
  const { hallRef } = idsRef.current;

  const inBasket = useMemo(() => venuesInBasket(venues, parts), [venues, parts]);
  const tz = hallLocation?.timezone || 'Europe/London';
  const hallOpsId = hallLocation?.ops_location_id || hallLocation?.id;

  useEffect(() => {
    let live = true;
    Promise.all(inBasket.map(async (v) => {
      const [r, busy] = await Promise.all([
        fetchActiveDiscountRules(v.opsId).then(({ data }) => (Array.isArray(data) ? data : [])).catch(() => []),
        liveOrderCount(supabase, v.opsId).then((n) => n?.load ?? 0).catch(() => 0),
      ]);
      return [v.opsId, { rules: r, prepMin: prepMinutes(leadMinutesFor(v.row), busy, prepRuleFromLocation(v.row)).minutes }];
    })).then((pairs) => { if (live) setRules(Object.fromEntries(pairs)); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inBasket.map((v) => v.opsId).join(',')]);

  // Each venue's share, priced as online ordering prices it. Frozen once the card form opens.
  const shares = useMemo(() => {
    if (!rules) return null;
    const sched = buildScheduleCtx(tz);
    return inBasket.map((v) => {
      const p = parts[v.opsId];
      return { venue: v, part: p, prepMin: rules[v.opsId]?.prepMin || 0, money: hallVenueMoney({ cart: p.cart, taxCtx: p.taxCtx, taxRates: p.taxRates, autoRules: rules[v.opsId]?.rules || [], scheduleCtx: sched }) };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rules, step === 'details' ? parts : null]);
  const totalMinor = (shares || []).reduce((s, x) => s + x.money.totalMinor, 0);
  const gate = inBasket.map((v) => parts[v.opsId]?.vatGate).find(Boolean) || null;
  const phoneRule = checkoutPhone({ phone, venue: hallLocation });

  const toPay = async () => {
    if (!name.trim()) { setError('Please add your name, so each counter can call you.'); return; }
    if (!phoneRule.ok) { setError(phoneRule.problem || 'Please add a mobile number, so each counter can text you when it is ready.'); return; }
    if (gate) { setError(gate.message || 'Prices are still loading. Please wait a moment.'); return; }
    if (!shares || totalMinor <= 0) { setError('Your basket is empty.'); return; }
    // Checked BEFORE the card is taken (the review of 19 Dec): every counter still open, the
    // hall still switched on, and every share's tax record can be made, as OnlineCheckout does.
    const shut = shares.find((s) => venueOpenInfo(s.venue.row));
    if (shut) { setError(`${s_name(shut)} has just closed. Please take its items out of your basket.`); return; }
    for (const s of shares) {
      try { publicCheckTaxFields(s.money.chargedTaxBreakdown, { hasTaxConfig: s.money.hasTaxConfig, goods: s.money.subtotal }); }
      catch { setError(`${s_name(s)} cannot take orders right now. Please take its items out of your basket.`); return; }
    }
    setError(''); setStep('checking');
    const still = await readFoodHall(supabase, hallOpsId);
    const ids = new Set((still?.venues || []).map((v) => v.location_id));
    if (!still || shares.some((s) => !ids.has(s.venue.opsId))) { setStep('details'); setError('The food hall is not taking orders right now. Please order at a counter.'); return; }
    setStep('pay');
  };

  const onPaid = async (paymentIntent) => {
    setStep('placing'); setError('');
    try { await placeAll(paymentIntent); }
    catch (e) { console.error('[FoodHallCheckout] after payment:', e?.message); setStep('stuck'); }
  };

  const placeAll = async (paymentIntent) => {
    const payId = paymentIntent?.id || null;
    const proof = await requestPaymentProof({ opsLocationId: hallOpsId, processor: 'adyen', kind: 'preauth', paymentRef: payId });
    const release = () => supabase.functions.invoke('adyen-checkout', {
      body: { action: 'hall_release', location_id: hallLocation?.id, psp_reference: payId, hall_ref: hallRef },
    }).catch(() => null);   // lets the hold go if no order can use it; settles it if orders went in
    if (!proof?.proofId) { release(); setStep('stuck'); return; }
    const now = new Date();
    const customer = { name: name.trim(), phone: phoneRule.send, email: email.trim() };
    const orders = shares.map((s, i) => {
      const ref = `${hallRef}-${i + 1}`;
      const { order, check } = buildHallVenueOrder({
        venue: s.venue.opsId, money: s.money, cart: s.part.cart, ref, checkId: `chk-${ref}-${idsRef.current.checkKey}`,
        customer, menuId: s.part.menuId, payId, now, tz, prepMin: s.prepMin, hallRef, hallName: venueDisplayName(hallLocation),
      });
      return { location_id: s.venue.opsId, order, check };
    });
    await ensureCustomerSession();
    // A lost answer is asked again with the same ref: the server answers a repeat with the
    // orders it already placed, never twice.
    let res;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        res = await supabase.rpc('place_food_hall_order', { p_hall_location_id: hallOpsId, p_hall_ref: hallRef, p_orders: orders, p_proof_ids: [proof.proofId] });
      } catch (e) { res = { data: null, error: e }; }
      if (!res?.error) break;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    const d = res?.data;
    const nameOf = (id) => shares.find((s) => s.venue.opsId === id)?.venue?.name || 'A counter';
    const settle = () => supabase.functions.invoke('adyen-checkout', {
      body: { action: 'hall_settle', location_id: hallLocation?.id, psp_reference: payId, hall_ref: hallRef },
    }).catch(() => null);   // the sweep settles it if this is lost
    if (res?.error || !d) { release(); setStep('stuck'); return; }
    const refusedList = (d.refused || []).map((r) => ({ name: nameOf(r.location_id), amountMinor: Number(r.amount_minor) || 0, message: r.message || '' }));
    if (!d.ok && d.reason === 'refused') {
      settle();   // releases the hold: nothing is charged
      setRefused(refusedList);
      setStep('refused');
      return;
    }
    if (!d.ok) {
      // A plain no before any counter was tried (the card could not be confirmed): let the hold go.
      release();
      idsRef.current = { hallRef: newHallRef(), checkKey: wideId() };
      setStep('details');
      setError(d.message || 'We could not confirm your card. You have not been charged. Please try again.');
      return;
    }
    settle();
    setPlaced((d.orders || []).map((o) => ({ name: nameOf(o.location_id), ref: o.ref, amountMinor: Number(o.amount_minor) || 0 })));
    setRefused(refusedList);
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
            {(placed || []).map((p) => (
              <div key={p.ref} style={st.block}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800 }}><span>{p.name}</span><span>{money(p.amountMinor / 100)}</span></div>
                <div>Order {p.ref}</div>
              </div>
            ))}
            {refused.length > 0 && (
              <>
                <div style={{ fontWeight: 800, margin: '12px 0 6px' }}>Not charged</div>
                {refused.map((r) => (
                  <div key={r.name} style={{ ...st.block, background: '#fff6f6' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800 }}><span>{r.name}</span><span>{money(r.amountMinor / 100)}</span></div>
                    <div style={{ fontSize: 15 }}>{r.name} could not take this part of your order, so you have not been charged for it.{r.message ? ` (${r.message})` : ''}</div>
                  </div>
                ))}
              </>
            )}
            <div style={{ fontWeight: 800, fontSize: 19, margin: '12px 0' }}>You paid {money((placed || []).reduce((a, p) => a + p.amountMinor, 0) / 100)}</div>
            <button type="button" style={st.btn} onClick={onClose}>Done</button>
          </>
        ) : step === 'refused' ? (
          <>
            <div style={st.h}>The counters could not take your order</div>
            <div style={{ marginBottom: 12 }}>You have not been charged. Your bank may show a hold for a short time; it drops off by itself.</div>
            {refused.map((r) => (
              <div key={r.name} style={st.block}><b>{r.name}</b><div style={{ fontSize: 15 }}>{r.message || 'Could not take the order.'}</div></div>
            ))}
            <button type="button" style={st.btn} onClick={onClose}>Back to the menus</button>
          </>
        ) : step === 'stuck' ? (
          <>
            <div style={st.h}>Your card was approved</div>
            <div style={{ marginBottom: 12 }}>We could not reach the counters to send your order. <b>Please do not pay again.</b> Show this screen to a member of staff: order {hallRef}. If your order was not sent, you are not charged: the hold on your card drops off by itself.</div>
            <button type="button" style={st.btn} onClick={() => { onPlaced?.(); onClose(); }}>Close</button>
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
                captureMethod="manual"
                merchantName={venueDisplayName(hallLocation)}
                customerEmail={email.trim() || undefined}
                onSuccess={onPaid}
                onError={(e) => setError(e?.message || 'Payment failed')}
              />
            )}
            {step === 'checking' && <div style={{ fontWeight: 700 }}>Checking the counters…</div>}
            {step === 'placing' && <div style={{ fontWeight: 700 }}>Sending your order to the counters…</div>}
            {error && <div style={st.err}>{error}</div>}
            {step !== 'placing' && step !== 'checking' && <button type="button" style={st.ghost} onClick={onClose}>Back to the menus</button>}
          </>
        )}
      </div>
    </div>
  );
}

// src/surfaces/foodhall/FoodHallCheckout.jsx
//
// FOOD HALL (19 Dec 2026): the hall's one checkout. Name and phone once, one card payment at
// the HALL site for every venue. Part 2: the card is only HELD; place_food_hall_order places
// each venue's order on its own (a venue that says no is left out, Peter's rule), then
// adyen-checkout hall_settle charges the card for exactly the orders placed, split to each
// venue's own account, or releases the hold when no venue took the order. Each venue's share is priced by lib/foodHall/hallOrder.js with the
// same functions online ordering uses. Part 3: a gift card can pay all or part of the basket; it
// is shared across the counters in proportion, and a counter that says no gets its gift part put
// back on the card. No promo, reward, tip or delivery yet.
// 5.12.330 (the screens Peter approved): a full page, grouped by kitchen, lines can be changed
// here, "To my table" or "I'll collect", and on success the hall page shows each kitchen's progress.

import { useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { fetchActiveDiscountRules } from '../../lib/db';
import { buildScheduleCtx } from '../../lib/locationTime';
import AdyenPaymentForm from '../../components/AdyenPaymentForm';
import { requestPaymentProof, ensureCustomerSession } from '../../lib/publicOrderClient';
import { money, venueCurrency } from '../../lib/currency';
import { venueDisplayName } from '../../lib/venueDisplayName';
import { checkoutPhone } from '../../lib/online/checkoutPhone';
import { hallVenueMoney, buildHallVenueOrder, newHallRef, hallGiftShares, hallTableNumber } from '../../lib/foodHall/hallOrder';
import { KitchenLogo } from './HallBits';
import { stageGiftCard, commitGiftCard } from '../../lib/giftCommit';
import { giftCodeDigits } from '../../lib/online/promoEntry';

const FUNCTIONS_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;
import { venuesInBasket } from '../../lib/foodHall/hallBasket';
import { venueOpenInfo } from '../../lib/foodHall/hallOpen';
import { readOrderingClosed, closedUntilFor } from '../../lib/orderingClosed';   // 5.12.345 Close ordering early
import { readFoodHall } from '../../lib/foodHall/foodHallPublic';
import { publicCheckTaxFields } from '../../lib/publicCheckTax';
import { prepMinutes, prepRuleFromLocation, liveOrderCount } from '../../lib/prepTime';
import { leadMinutesFor } from '../../lib/online/orderTiming';
import { isComboPick } from '../../lib/combo';

const wideId = () => (typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`);


const s_name = (s) => s?.venue?.name || 'A counter';

export default function FoodHallCheckout({ hallLocation, channel = 'online', venues, parts, how, table, ways, onHow, onTable, onClose, onAddMore, onEdit, onPlaced }) {
  const [rules, setRules] = useState(null);   // opsId -> auto offer rules (null while loading)
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [step, setStep] = useState('details');   // details | pay | placing | done | refused | stuck
  const [error, setError] = useState('');
  const [refused, setRefused] = useState([]);
  const [giftCode, setGiftCode] = useState('');
  const [giftCard, setGiftCard] = useState(null);   // { card_id, code, code_last4, balance }
  const [giftBusy, setGiftBusy] = useState(false);
  const [giftErr, setGiftErr] = useState('');
  const [sending, setSending] = useState(false);   // the card form has sent the payment: no going back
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
  const giftMinor = giftCard ? Math.min(Number(giftCard.balance) || 0, totalMinor) : 0;
  const cardMinor = Math.max(0, totalMinor - giftMinor);

  const lookupGift = async () => {
    const clean = giftCodeDigits(giftCode);
    if (clean.length !== 16) { setGiftErr('A gift card code is 16 letters and numbers.'); return; }
    setGiftBusy(true); setGiftErr('');
    try {
      const token = await ensureCustomerSession();
      const res = await fetch(`${FUNCTIONS_URL}/gift-lookup`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ code: clean, location_id: hallOpsId }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || j.error) throw new Error(j.error === 'Card not found' ? 'We could not find that gift card.' : (j.error || 'We could not check that gift card.'));
      if (j.status !== 'active') throw new Error('This gift card cannot be used.');
      if (!(Number(j.balance) > 0)) throw new Error('Nothing is left on this gift card.');
      setGiftCard({ card_id: j.card_id, code: clean, code_last4: j.code_last4 || clean.slice(-4), balance: Number(j.balance) });
    } catch (e) { setGiftErr(e?.message || 'We could not check that gift card.'); }
    finally { setGiftBusy(false); }
  };

  const toPay = async () => {
    if (how === 'table' && !hallTableNumber(table)) { setError('Please add your table number, so the food finds you.'); onTable(); return; }
    if (!name.trim()) { setError('Please add your name, so each counter can call you.'); return; }
    if (!phoneRule.ok) { setError(phoneRule.problem || 'Please add a mobile number, so each counter can text you when it is ready.'); return; }
    if (gate) { setError(gate.message || 'Prices are still loading. Please wait a moment.'); return; }
    if (!shares || totalMinor <= 0) { setError('Your basket is empty.'); return; }
    // Checked BEFORE the card is taken (the review of 19 Dec): every counter still open, the
    // hall still switched on, and every share's tax record can be made, as OnlineCheckout does.
    const shut = shares.find((s) => venueOpenInfo(s.venue.row));
    if (shut) { setError(`${s_name(shut)} has just closed. Please take its items out of your basket.`); return; }
    // 5.12.345 Close ordering early: a kitchen's manager may have closed it from the POS since the page loaded.
    const closedNow = await Promise.all(shares.map((s) => readOrderingClosed(supabase, s.venue.opsId)));
    const early = shares.find((s, i) => closedUntilFor(closedNow[i], channel));
    if (early) { setError(`${s_name(early)} has stopped taking orders for today. Please take its items out of your basket.`); return; }
    for (const s of shares) {
      try { publicCheckTaxFields(s.money.chargedTaxBreakdown, { hasTaxConfig: s.money.hasTaxConfig, goods: s.money.subtotal }); }
      catch { setError(`${s_name(s)} cannot take orders right now. Please take its items out of your basket.`); return; }
    }
    setError(''); setStep('checking');
    const still = await readFoodHall(supabase, hallOpsId);
    const ids = new Set((still?.venues || []).map((v) => v.location_id));
    if (!still || shares.some((s) => !ids.has(s.venue.opsId))) { setStep('details'); setError('The food hall is not taking orders right now. Please order at a counter.'); return; }
    if (cardMinor === 0 && giftMinor > 0) { onPaid(null); return; }   // the gift card pays it all
    setStep('pay');
  };

  const onPaid = async (paymentIntent) => {
    setStep('placing'); setError('');
    try { await placeAll(paymentIntent); }
    catch (e) { console.error('[FoodHallCheckout] after payment:', e?.message); setStep('stuck'); }
  };

  const placeAll = async (paymentIntent) => {
    const payId = paymentIntent?.id || null;
    let giftKey = null;
    const release = () => supabase.functions.invoke('adyen-checkout', {
      body: { action: 'hall_release', location_id: hallLocation?.id, psp_reference: payId, hall_ref: hallRef, gift_key: giftKey },
    }).catch(() => null);   // lets the hold go and puts the gift back if no order can use them; settles them if orders went in
    const proofIds = [];
    if (payId) {
      const proof = await requestPaymentProof({ opsLocationId: hallOpsId, processor: 'adyen', kind: 'preauth', paymentRef: payId });
      if (!proof?.proofId) { release(); setStep('stuck'); return; }
      proofIds.push(proof.proofId);
    }
    // The gift card is taken only now, after the card hold (so a card that fails never spends it).
    // Exactly the amount shown, or nothing.
    let giftRec = null;
    if (giftMinor > 0) {
      const staged = stageGiftCard({ cardId: giftCard.card_id, code: giftCard.code, codeLast4: giftCard.code_last4, balanceMinor: giftCard.balance, amountDueMinor: giftMinor });
      const token = await ensureCustomerSession();
      const c = await commitGiftCard(staged, { functionsUrl: FUNCTIONS_URL, token, locationId: hallOpsId, channel: 'online', closedCheckId: `fh-${hallRef}`, allowPartial: false });
      if (!c.ok || c.applied !== giftMinor) {
        giftKey = c.idempotency_key || null;
        release();
        idsRef.current = { hallRef: newHallRef(), checkKey: wideId() };
        setGiftCard(null);
        setStep('details');
        setError('Your gift card could not be used just now, so nothing was charged. Please check it and try again.');
        return;
      }
      giftKey = c.idempotency_key;
      const gp = await requestPaymentProof({ opsLocationId: hallOpsId, processor: 'gift', kind: 'gift', paymentRef: giftKey });
      if (!gp?.proofId) { release(); setStep('stuck'); return; }
      proofIds.push(gp.proofId);
      giftRec = { card_id: c.card_id || giftCard.card_id, code_last4: giftCard.code_last4, idempotency_key: giftKey };
    }
    const giftParts = hallGiftShares(giftMinor, shares.map((s) => s.money.remainingMinor));
    const now = new Date();
    const customer = { name: name.trim(), phone: phoneRule.send, email: email.trim() };
    const orders = shares.map((s, i) => {
      const ref = `${hallRef}-${i + 1}`;
      const { order, check } = buildHallVenueOrder({
        venue: s.venue.opsId, money: s.money, cart: s.part.cart, ref, checkId: `chk-${ref}-${idsRef.current.checkKey}`,
        customer, menuId: s.part.menuId, payId, now, tz, prepMin: s.prepMin, hallRef, hallName: venueDisplayName(hallLocation),
        gift: giftRec && giftParts[i] > 0 ? { ...giftRec, minor: giftParts[i] } : null,
        table: how === 'table' ? table : null,
      });
      return { location_id: s.venue.opsId, order, check };
    });
    await ensureCustomerSession();
    // A lost answer is asked again with the same ref: the server answers a repeat with the
    // orders it already placed, never twice.
    let res;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        res = await supabase.rpc('place_food_hall_order', { p_hall_location_id: hallOpsId, p_hall_ref: hallRef, p_orders: orders, p_proof_ids: proofIds });
      } catch (e) { res = { data: null, error: e }; }
      if (!res?.error) break;
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    const d = res?.data;
    const nameOf = (id) => shares.find((s) => s.venue.opsId === id)?.venue?.name || 'A counter';
    const settle = () => supabase.functions.invoke('adyen-checkout', {
      body: { action: 'hall_settle', location_id: hallLocation?.id, psp_reference: payId || `gift:${hallOpsId}:${hallRef}`, hall_ref: hallRef },
    }).catch(() => null);   // the sweep settles it if this is lost
    if (res?.error || !d) { release(); setStep('stuck'); return; }
    const refusedList = (d.refused || []).map((r) => ({ name: nameOf(r.location_id), amountMinor: Number(r.total_minor ?? r.amount_minor) || 0, giftMinor: Number(r.gift_minor) || 0, message: r.message || '' }));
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
      setGiftCard(null);
      setStep('details');
      setError(d.message || 'We could not confirm your card. You have not been charged. Please try again.');
      return;
    }
    settle();
    // Each kitchen's tracking key: its own token (5.12.330 SQL), else the last 4 phone digits.
    const placedList = (d.orders || []).map((o) => ({ opsId: o.location_id, name: nameOf(o.location_id), ref: o.ref, amountMinor: Number(o.total_minor ?? o.amount_minor) || 0, token: o.track_token || null }));
    setStep('done');
    onPlaced?.({
      hallRef, placed: placedList, refused: refusedList, paidGift: Number(d.gift_minor) || 0,
      name: name.trim(), key: String(phoneRule.send || '').replace(/\D/g, '').slice(-4),
      table: how === 'table' ? hallTableNumber(table) : '', at: Date.now(),
    });
  };

  const busy = step === 'checking' || step === 'placing' || (step === 'pay' && sending);
  const locked = step !== 'details';
  const venueById = Object.fromEntries((venues || []).map((v) => [v.opsId, v]));

  if (step === 'refused') {
    return (
      <Page title="Not sent" onBack={onClose}>
        <div className="fh-card">
          <h3>The kitchens could not take your order</h3>
          <div className="fh-note">You have not been charged. Your bank may show a hold for a short time; it drops off by itself. Any gift card amount goes back on your gift card.</div>
          {refused.map((r) => <div key={r.name} style={{ marginTop: 10 }}><b>{r.name}</b><div className="fh-note">{r.message || 'Could not take the order.'}</div></div>)}
        </div>
        <button type="button" className="fh-pay" onClick={onClose}>Back to the kitchens</button>
      </Page>
    );
  }
  if (step === 'stuck') {
    return (
      <Page title="Your card was approved" onBack={null}>
        <div className="fh-card">
          <div className="fh-note">We could not reach the kitchens to send your order. <b>Please do not pay again.</b> Show this screen to a member of staff: order <b>{hallRef}</b>. If your order was not sent, you are not charged: the hold on your card drops off by itself, and any gift card amount goes back on your gift card.</div>
        </div>
        <button type="button" className="fh-pay" onClick={() => { onPlaced?.(null); onClose(); }}>Close</button>
      </Page>
    );
  }

  return (
    <Page title="Your order" onBack={busy ? null : onClose}>
      {!shares ? <div className="fh-note">Loading…</div> : shares.map((s) => {
        const v = venueById[s.venue.opsId] || s.venue;
        return (
          <div key={s.venue.opsId} className="fh-kbox">
            <div className="fh-khead">
              <KitchenLogo v={v} size={36} />
              <div style={{ flex: 1, minWidth: 0 }}><b style={{ display: 'block' }}>{v.name}</b><small>{s.prepMin ? `Ready in about ${s.prepMin} min` : 'Made fresh'}</small></div>
              <span style={{ fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{money(s.money.totalMinor / 100)}</span>
            </div>
            <div style={{ padding: '4px 0 8px' }}>
              {s.part.cart.filter((l) => !isComboPick(l)).map((l, i) => {
                const unit = (Number(l.price) || 0) + (l.mods || []).reduce((m, x) => m + (Number(x.price) || 0), 0);
                const mods = (l.mods || []).map((m) => m.name).filter(Boolean).join(', ');
                return (
                  <div key={l.uid || i} className="fh-kline">
                    <div className="nm">{l.name}{mods && <small>{mods}</small>}</div>
                    <span className="pp">{money(unit * (l.qty || 1))}</span>
                    {!locked && (
                      <div className="fh-step" aria-label={`How many ${l.name}`}>
                        <button type="button" aria-label={(l.qty || 1) > 1 ? `One less ${l.name}` : `Remove ${l.name}`}
                          onClick={() => ((l.qty || 1) > 1 ? onEdit(s.venue.opsId, 'setQty', l.uid, (l.qty || 1) - 1) : onEdit(s.venue.opsId, 'remove', l.uid))}>{(l.qty || 1) > 1 ? '\u2212' : '\u00d7'}</button>
                        <span>{l.qty || 1}</span>
                        <button type="button" aria-label={`One more ${l.name}`} disabled={!!l.comboId} style={l.comboId ? { opacity: 0.35 } : undefined}
                          onClick={() => onEdit(s.venue.opsId, 'setQty', l.uid, (l.qty || 1) + 1)}>+</button>
                      </div>
                    )}
                    {locked && <span style={{ color: '#7d868f', fontWeight: 700 }}>x{l.qty || 1}</span>}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
      {!locked && <button type="button" className="fh-addmore" onClick={onAddMore}>+ Add food from another kitchen</button>}

      <div className="fh-card">
        <h3>How do you want it?</h3>
        {ways.table && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
            <button type="button" className="fh-opt" aria-pressed={how === 'table'} disabled={locked} onClick={() => { onHow('table'); if (!hallTableNumber(table)) onTable(); }}>
              <span className="rad" />
              <span style={{ flex: 1 }}><b>Bring it to my table</b><small>{hallTableNumber(table) ? `Table ${hallTableNumber(table)}` : 'Add your table number'}</small></span>
            </button>
            {how === 'table' && !locked && (
              <button type="button" className="fh-ghost" style={{ marginBottom: 8 }} onClick={onTable}>{hallTableNumber(table) ? 'Change' : 'Add'}</button>
            )}
          </div>
        )}
        {ways.collect && (
          <button type="button" className="fh-opt" aria-pressed={how === 'collect'} disabled={locked} onClick={() => onHow('collect')}>
            <span className="rad" />
            <span style={{ flex: 1 }}><b>I'll collect from each counter</b><small>We text you as each kitchen's food is ready</small></span>
          </button>
        )}
      </div>

      <div className="fh-card">
        <h3>Your details</h3>
        <div className="fh-field"><label htmlFor="fh-name">Name</label>
          <input id="fh-name" value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" disabled={locked} /></div>
        <div className="fh-field"><label htmlFor="fh-phone">Mobile, {how === 'table' ? 'so you can follow your order' : 'for a text when it is ready'}</label>
          <input id="fh-phone" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="tel" autoComplete="tel" disabled={locked} /></div>
        <div className="fh-field"><label htmlFor="fh-email">Email for your receipt (optional)</label>
          <input id="fh-email" value={email} onChange={(e) => setEmail(e.target.value)} inputMode="email" autoComplete="email" disabled={locked} /></div>
      </div>

      <div className="fh-card">
        <h3>Gift card</h3>
        {giftCard ? (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span>Card ending {String(giftCard.code_last4).toUpperCase()}: {money(giftMinor / 100)} used</span>
            {!locked && <button type="button" className="fh-ghost" onClick={() => { setGiftCard(null); setGiftCode(''); }}>Remove</button>}
          </div>
        ) : (
          <div style={{ display: 'flex', gap: 8 }}>
            <div className="fh-field" style={{ flex: 1, marginTop: 0 }}>
              <input aria-label="Gift card code" placeholder="16 letters and numbers" value={giftCode} onChange={(e) => setGiftCode(e.target.value)} autoCapitalize="characters" autoComplete="off" disabled={locked} />
            </div>
            <button type="button" className="fh-ghost" onClick={lookupGift} disabled={giftBusy || locked}>{giftBusy ? 'Checking…' : 'Use'}</button>
          </div>
        )}
        {giftErr && <div className="fh-err" style={{ marginTop: 8 }}>{giftErr}</div>}
      </div>

      <div className="fh-card">
        {(shares || []).map((s) => (
          <div key={s.venue.opsId} className="fh-sum"><span>{(venueById[s.venue.opsId] || s.venue).name}</span><span>{money(s.money.totalMinor / 100)}</span></div>
        ))}
        {giftMinor > 0 && <div className="fh-sum"><span>Gift card</span><span>-{money(giftMinor / 100)}</span></div>}
        <div className="fh-sum tot"><span>{giftMinor > 0 ? 'To pay by card' : 'Total'}</span><span>{money(cardMinor / 100)}</span></div>
      </div>

      {step === 'details' && (
        <button type="button" className="fh-pay" onClick={toPay} disabled={!shares || totalMinor <= 0}>
          {cardMinor === 0 && giftMinor > 0 ? 'Pay with gift card' : `Pay ${money(cardMinor / 100)}`}
        </button>
      )}
      {step === 'pay' && (
        <div className="fh-card">
          <AdyenPaymentForm
            locationId={hallLocation?.id}
            amountMinor={cardMinor}
            currency={venueCurrency()}
            reference={hallRef}
            captureMethod="manual"
            merchantName={venueDisplayName(hallLocation)}
            customerEmail={email.trim() || undefined}
            onSuccess={onPaid}
            onSubmitting={() => setSending(true)}
            onError={(e) => { setSending(false); setError(e?.message || 'Payment failed'); }}
          />
          {!sending && <button type="button" className="fh-ghost" style={{ marginTop: 10, width: '100%' }} onClick={() => setStep('details')}>Change my order</button>}
        </div>
      )}
      {step === 'checking' && <div className="fh-note" style={{ fontWeight: 700 }}>Checking the kitchens…</div>}
      {step === 'placing' && <div className="fh-note" style={{ fontWeight: 700 }}>Sending your order to the kitchens…</div>}
      {error && <div className="fh-err" role="alert">{error}</div>}
      <div className="fh-note">One payment for everything. Each kitchen gets its own part. If a kitchen cannot take its part, you are not charged for that part.</div>
    </Page>
  );
}

function Page({ title, onBack, children }) {
  return (
    <div className="fh-page">
      <div className="fh-ptop">
        {onBack && <button type="button" className="fh-back" onClick={onBack} aria-label="Back to the kitchens">{'\u2039'} Back</button>}
        <h2>{title}</h2>
      </div>
      <div className="fh-pbody">{children}</div>
    </div>
  );
}

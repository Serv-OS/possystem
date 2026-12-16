// v5.5.120 — Live order tracker for online ordering customers.
// Subscribes to order_queue realtime + polls every 20s as a fallback (in
// case Realtime drops). Shows a step indicator: Received → Preparing →
// Ready → Collected. Status flow mirrors the operator-side
// CollectionQueue (`received` / `prep` / `ready` / `collected`).

import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { publicRead } from '../../lib/publicOrderClient';
import { trackerPaymentChecking, mergeTrackerRow, UNVERIFIED_MESSAGE } from '../../lib/publicOrder';
import { money } from '../../lib/currency';
import { trackDelivery } from '../../lib/delivery/dispatch';
import { courierPhase, courierLegs, courierLateness } from '../../lib/delivery/courierTimes';
import { collectionLabel } from '../../lib/collectionLabel';
import { Icon } from '../../components/ServOSIcons';
import { displayOrder, isComboPick } from '../../lib/combo';   // 5.12.125: a Combo's picks sit under it
import { activeText, activeWord } from '../../lib/venueWords';   // 5.12.310: UK and US words
import { localeTimeString } from '../../lib/venueDates';
import { getActiveCurrencyCode } from '../../lib/currency';

const STEPS = [
  { key: 'received', label: 'Received',  icon: 'inbox', desc: 'We\'ve got your order.' },
  { key: 'prep',     label: 'Preparing', icon: 'chef', desc: 'The kitchen is on it.' },
  { key: 'ready',    label: 'Ready',     icon: 'gift', desc: 'Ready when you are.' },
  { key: 'collected',label: '[[Collected]]', icon: 'checkCircle', desc: 'Enjoy!' },
];

export default function OrderTracker({ orderRef, locationId, theme, onClose, tz = 'Europe/London', trackKey = null, counter = false }) {
  const [order, setOrder] = useState(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [courier, setCourier] = useState(null); // live Stuart courier status for delivery orders

  // v5.5.128: realtime channel + 5s polling fallback (was 20s — too slow if
  // the realtime channel fails RLS auth or the customer's network drops the
  // websocket). Polling is the workhorse; realtime is a snappy nice-to-have.
  // Polling interval 5s gives a perceptually-live feel without slamming the DB.
  useEffect(() => {
    let alive = true;

    // Database fence stage 1 (contract C3): the tracker row comes from order_track_row, keyed
    // to something the customer holds (the tracking token, the QR tab's card payment id, or
    // the last 4 phone digits of an old link). NULL means "not found or wrong key": the last
    // good state stays on screen. The realtime channel on order_queue is gone: it pushed every
    // order of the venue (customer blocks included) to any phone, and after file 2 a customer
    // receives nothing from it. The 5 s poll was already the workhorse.
    const fetchOnce = async () => {
      try {
        const { data, error, legacy } = await publicRead('order_track_row',
          { p_location_id: String(locationId), p_ref: String(orderRef), p_key: trackKey ? String(trackKey) : '' },
          // FENCE STAGE 1 FALLBACK: today's direct read, only while order_track_row does not exist.
          // v5.5.830 SECURITY: scoped by location AND only what we render.
          () => supabase
            .from('order_queue')
            .select('ref, status, total, items, collection_time, is_asap, type, customer')
            .eq('ref', orderRef).eq('location_id', locationId).maybeSingle());
        if (!alive) return;
        if (error) {
          console.warn('[OrderTracker] poll error:', error.message);
          if (legacy) setErr(error.message);
          return;
        }
        if (data) {
          // Only update state if status / total / items actually changed —
          // avoids re-rendering the whole tree every 5s.
          setOrder(prev => {
            if (!prev) return data;
            // An order marked collected LEAVES order_queue, so the server answers
            // from its mark instead, thin, with no items and no total (they went
            // with the row). Merge that over what is on screen: the customer
            // keeps their order summary and the last step finally lights up.
            // Before 21 Sep 2026 this replaced blindly and the page simply never
            // moved off "Ready" (OL-909CZ, live).
            const next = mergeTrackerRow(prev, data);
            // Fix round (C17): a change of payment state (checking to verified) is a change too.
            if (prev.status === next.status && prev.total === next.total
                && trackerPaymentChecking(prev) === trackerPaymentChecking(next)
                && JSON.stringify(prev.items) === JSON.stringify(next.items)) return prev;
            console.log('[OrderTracker]', orderRef, 'status:', prev?.status, '→', next.status);
            return next;
          });
        }
        setLoading(false);
      } catch (e) {
        if (alive) { setErr(e?.message || 'Could not load order.'); setLoading(false); }
      }
    };
    fetchOnce();

    const poll = setInterval(fetchOnce, 5_000);

    return () => {
      alive = false;
      clearInterval(poll);
    };
  }, [orderRef, locationId, trackKey]);

  // Live courier tracking for COURIER delivery orders (Stuart). Polls the anon-safe track_order
  // edge action for status + ETA + the live tracking-map URL.
  const orderType = order?.type || null;
  const deliveryMode = order?.customer?.delivery_mode || null;
  const isCourier = orderType === 'delivery' && deliveryMode === 'uber';
  useEffect(() => {
    if (!isCourier || !orderRef || !locationId) return;
    let live = true;
    const load = async () => {
      const r = await trackDelivery({ opsLocationId: locationId, orderRef });
      if (live && r?.ok) setCourier(r);
    };
    load();
    const id = setInterval(load, 15_000);
    return () => { live = false; clearInterval(id); };
  }, [isCourier, orderRef, locationId]);

  const status = order?.status || 'received';
  // v5.11.95 Counter collect (lib/counterOrder.js): opened from the counter link (the server's
  // tracker row does not pass customer.counter_collect back), so the page says it, and the
  // tracker tells the customer to collect at the counter.
  const counterCollect = counter === true || order?.customer?.counter_collect === true;
  // 30 Sep 2026: a void from the till marks the row cancelled before it goes (store.voidQueueOrder).
  // Without this the page kept the last step lit and the customer turned up for food that was voided.
  const cancelled = status === 'cancelled';
  const currentIdx = Math.max(0, STEPS.findIndex(s => s.key === status));
  const isDelivery = orderType === 'delivery' || deliveryMode != null;
  const fmtEta = (iso) => { if (!iso) return null; const d = new Date(iso); return isNaN(d.getTime()) ? null : localeTimeString(d, { hour: '2-digit', minute: '2-digit' }); };
  const COURIER_LABEL = {
    scheduled: ['Scheduled delivery', 'calendar'],
    dispatching: ['Finding a courier…', 'search'], pending: ['Finding a courier…', 'search'],
    pickup: ['Courier heading to the kitchen', 'scooter'], dropoff: ['On its way to you', 'scooter'],
    delivered: ['Delivered', 'checkCircle'], canceled: ['Delivery canceled', 'warn'],
    returned: ['Returned to venue', 'back'], failed: ['Arranging your courier', 'clock'],
  };
  const cardBdr = theme.isLight ? '#ececef' : '#2a2a30';
  const muted   = theme.isLight ? '#6b6b70' : '#a0a0a8';
  const inputBg = theme.isLight ? '#f5f5f7' : '#1f1f24';

  return (
    <div style={{
      position: 'fixed', inset: 0, zIndex: 50, background: theme.bg, color: theme.fg,
      overflowY: 'auto',
      fontFamily: '-apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif',
    }}>
      <div style={{ maxWidth: 600, margin: '0 auto', padding: '24px 22px 60px' }}>
        {/* Branded hero header — mirrors the storefront's Menu Appearance theme: hero photo (or a
            brand-colour gradient) with the logo on a plate shaped per logo_shape + the venue name. */}
        <div style={{
          position: 'relative', borderRadius: 18, overflow: 'hidden', marginBottom: 20, minHeight: 140,
          background: theme.hero ? `center/cover no-repeat url(${theme.hero})` : `linear-gradient(135deg, ${theme.accent}, ${theme.accent}bb)`,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        }}>
          {theme.hero && <div style={{ position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.34)' }} />}
          <div style={{ position: 'relative', textAlign: 'center', padding: '24px 16px' }}>
            {theme.logo
              ? <img src={theme.logo} alt={theme.name} style={{ height: 60, width: theme.logoShape === 'circle' ? 60 : 'auto', maxWidth: 200, objectFit: theme.logoShape === 'circle' ? 'cover' : 'contain', background: '#fff', padding: theme.logoShape === 'circle' ? 0 : 7, borderRadius: theme.logoShape === 'circle' ? '50%' : 12, boxShadow: '0 2px 12px rgba(0,0,0,.2)' }} />
              : <div style={{ fontSize: 26, fontWeight: 900, color: '#fff', textShadow: '0 1px 4px rgba(0,0,0,.4)' }}>{theme.name}</div>}
            {theme.logo && <div style={{ fontSize: 15, fontWeight: 800, color: '#fff', marginTop: 8, textShadow: '0 1px 4px rgba(0,0,0,.5)' }}>{theme.name}</div>}
          </div>
        </div>
        <div style={{ textAlign: 'center', marginBottom: 24 }}>
          <div style={{ marginBottom: 6, display: 'flex', justifyContent: 'center' }}><Icon name={cancelled ? 'warn' : 'checkCircle'} size={40} /></div>
          <div style={{ fontSize: 26, fontWeight: 900, letterSpacing: '-0.025em', color: theme.fg }}>{cancelled ? activeText('Order [[cancelled]]') : 'Order confirmed'}</div>
          <div style={{ fontSize: 13, color: muted, marginTop: 6 }}>
            ref <span style={{ fontFamily: 'monospace', fontWeight: 700, color: theme.fg }}>{orderRef}</span>
          </div>
        </div>

        {loading && <div style={{ padding: 40, textAlign: 'center', color: muted }}>Loading order…</div>}
        {err && <div style={{ padding: 16, background: '#ef444415', border: '1px solid #ef444455', borderRadius: 10, color: '#b91c1c', fontSize: 13 }}>{err}</div>}

        {cancelled && (
          <div role="status" style={{ padding: 16, marginBottom: 16, background: '#ef444415', border: '1px solid #ef444455', borderRadius: 12, color: '#b91c1c', fontSize: 14, fontWeight: 700, lineHeight: 1.5 }}>
            {activeText('The venue has [[cancelled]] this order.')} If you have already paid, the venue will refund you. Please contact them if you have any questions.
          </div>
        )}

        {/* Step indicator */}
        {!cancelled && <div style={{
          background: inputBg, border: `1px solid ${cardBdr}`, borderRadius: 16,
          padding: 20, marginBottom: 16,
        }}>
          {STEPS.map((step, i) => {
            const reached = i <= currentIdx;
            const isCurrent = i === currentIdx && status !== 'collected';
            return (
              <div key={step.key} style={{
                display: 'flex', alignItems: 'flex-start', gap: 14,
                paddingBottom: i === STEPS.length - 1 ? 0 : 16,
                position: 'relative',
              }}>
                {/* Connector line */}
                {i < STEPS.length - 1 && (
                  <div style={{
                    position: 'absolute', left: 21, top: 44, width: 2, height: 'calc(100% - 36px)',
                    background: i < currentIdx ? theme.accent : cardBdr,
                  }}/>
                )}
                {/* Icon bubble */}
                <div style={{
                  width: 44, height: 44, borderRadius: '50%',
                  background: reached ? theme.accent : 'transparent',
                  border: `2px solid ${reached ? theme.accent : cardBdr}`,
                  color: reached ? contrastFg(theme.accent) : muted,
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontSize: 20, flexShrink: 0, position: 'relative',
                  animation: isCurrent ? 'pulse 1.6s ease-in-out infinite' : undefined,
                }}>
                  <Icon name={step.icon} size={20} />
                </div>
                <div style={{ flex: 1, paddingTop: 8 }}>
                  <div style={{ fontSize: 15, fontWeight: 800, color: reached ? theme.fg : muted }}>
                    {activeText(step.label)}
                  </div>
                  <div style={{ fontSize: 12, color: muted, marginTop: 2 }}>
                    {isCurrent ? (counterCollect && step.key === 'ready' ? activeText('Ready. [[Collect]] it at the counter.') : step.desc) : (reached ? '✓ Done' : '')}
                  </div>
                </div>
              </div>
            );
          })}
        </div>}

        {/* Live courier card (Stuart) — status + ETA + live tracking map. Only for courier
            delivery orders, once the order exists. */}
        {isCourier && (() => {
          const phase = courierPhase(courier);
          const badStateEarly = phase === 'terminal_bad';
          // Title must match the hero — a 'failed'/canceled state reads as a problem, not "arranging".
          const [clabel, cicon] = badStateEarly ? ['Delivery problem', 'warn'] : (COURIER_LABEL[courier?.status] || ['Preparing your delivery', 'scooter']);
          const late = courierLateness(courier);
          const dropTxt = fmtEta(courier?.eta);
          const pickedTxt = fmtEta(courier?.pickedAt);
          const deliveredTxt = fmtEta(courier?.deliveredAt);
          const badState = phase === 'terminal_bad';
          // One honest "arrival promise" hero: window/assigning → firm ETA → running-behind → delivered.
          let hero;
          if (phase === 'done') hero = <>Delivered{deliveredTxt ? <> at <b style={{ color: theme.fg }}>{deliveredTxt}</b></> : ''} — enjoy!<Icon name="party" size={14} style={{ display: 'inline-block', verticalAlign: '-0.15em', marginLeft: 6 }} /></>;
          else if (badState) hero = <>There’s a problem with this delivery — please contact us and we’ll sort it.</>;
          else if (phase === 'scheduled') hero = <>Scheduled for later{dropTxt ? <> — arriving around <b style={{ color: theme.fg }}>{dropTxt}</b></> : ''}. Your courier is booked; we’ll confirm closer to the time.</>;
          else if (late.known && !late.onTime) hero = <span style={{ color: '#b45309', fontWeight: 700 }}>Running a little behind — your driver is on the way.</span>;
          else if (dropTxt) hero = <>Arriving by <b style={{ color: theme.fg }}>{dropTxt}</b>{courier?.courierFirstName ? ` · ${courier.courierFirstName} is your driver` : ''}</>;
          else hero = <>A courier is being assigned — we’ll text you a tracking link.</>;
          return (
            <div style={{ background: inputBg, border: `1px solid ${cardBdr}`, borderRadius: 16, padding: 18, marginBottom: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <Icon name={cicon} size={22} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 15, fontWeight: 800, color: theme.fg }}>{clabel}</div>
                  <div style={{ fontSize: 12, color: muted, marginTop: 2 }}>{hero}</div>
                </div>
              </div>
              {/* Mini timeline — collected / estimated / delivered, only what's known. */}
              {!badState && (pickedTxt || dropTxt || deliveredTxt) && (
                <div style={{ marginTop: 10, fontSize: 12, color: muted, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  {pickedTxt && <div style={{ color: '#16a34a', fontWeight: 700 }}>✓ {activeText('[[Collected]] from the kitchen')} · {pickedTxt}</div>}
                  {phase === 'done'
                    ? <div style={{ color: '#16a34a', fontWeight: 700 }}>✓ Delivered · {deliveredTxt}</div>
                    : (dropTxt && !(late.known && !late.onTime)) ? <div>~ Estimated to you · {dropTxt}</div> : null}
                </div>
              )}
              {/* Call the driver (real browser → tel: works). */}
              {courier?.courierPhone && !badState && phase !== 'done' && (
                <a href={`tel:${courier.courierPhone}`} style={{ display: 'inline-block', marginTop: 10, fontSize: 13, fontWeight: 800, color: theme.accent, textDecoration: 'none' }}><Icon name="phoneCall" size={14} style={{ display: 'inline-block', verticalAlign: '-0.15em', marginRight: 6 }} />Call your driver</a>
              )}
              {/* Live tracking map — Stuart's shareable tracking page embedded (browser only). */}
              {courier?.trackingUrl && !badState && (
                <div style={{ marginTop: 14, borderRadius: 12, overflow: 'hidden', border: `1px solid ${cardBdr}` }}>
                  <iframe title="Live delivery tracking" src={courier.trackingUrl} style={{ width: '100%', height: 280, border: 0, display: 'block' }} loading="lazy" />
                </div>
              )}
              {courier?.trackingUrl && !badState && (
                <a href={courier.trackingUrl} target="_blank" rel="noreferrer" style={{ display: 'inline-block', marginTop: 10, fontSize: 13, fontWeight: 800, color: theme.accent, textDecoration: 'none' }}>Open full tracking map ↗</a>
              )}
            </div>
          );
        })()}

        {/* Order summary */}
        {/* Shareable link — customers can bookmark this and come back any time. */}
        {order && <ShareLink order={order} trackKey={trackKey} theme={theme} cardBdr={cardBdr} muted={muted} inputBg={inputBg}/>}

        {order && (
          <div style={{
            background: inputBg, border: `1px solid ${cardBdr}`, borderRadius: 16,
            padding: '14px 18px', marginBottom: 16,
          }}>
            <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: muted, marginBottom: 10 }}>
              Order summary
            </div>
            {displayOrder(order.items || []).map((line, i) => {
              const qty = line.qty || 1;
              const unit = (Number(line.price) || 0) + (line.mods || []).reduce((m, x) => m + (Number(x.price) || 0), 0);
              const pick = isComboPick(line);
              return (
                <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: pick ? '1px 0 1px 14px' : '4px 0', fontSize: pick ? 12 : 13, color: pick ? muted : undefined }}>
                  <span style={{ flex: 1, minWidth: 0 }}>{pick ? line.name : `${qty} × ${line.name}`}</span>
                  <span style={{ fontWeight: 700 }}>{pick ? (unit > 0 ? `+${money(unit * qty)}` : '') : money((unit * qty))}</span>
                </div>
              );
            })}
            <div style={{ display: 'flex', justifyContent: 'space-between', padding: '10px 0 0', borderTop: `1px solid ${cardBdr}`, marginTop: 10 }}>
              <span style={{ fontSize: 14, fontWeight: 800 }}>Total paid</span>
              <span style={{ fontSize: 16, fontWeight: 900 }}>{money(Number(order.total || 0))}</span>
            </div>
            {/* Fix round (C17): the server has not proven the payment yet. The customer is told
                the venue is confirming it, and is never asked to pay again. */}
            {trackerPaymentChecking(order) && (
              <div role="status" style={{ marginTop: 10, padding: '10px 12px', borderRadius: 10, background: '#f59e0b1f', border: '1px solid #f59e0b66', fontSize: 12.5, fontWeight: 700, lineHeight: 1.5 }}>
                {UNVERIFIED_MESSAGE} You do not need to pay again.
              </div>
            )}
            {order.collection_time && (
              <div style={{ marginTop: 12, padding: '10px 12px', borderRadius: 10, background: `${theme.accent}15`, border: `1px solid ${cardBdr}`, fontSize: 12 }}>
                {/* The promised time is stored for ASAP orders too, with the
                    busy uplift already baked in. This branch used to hide it,
                    so the one page a customer keeps open while waiting was the
                    only place that would not tell them when to set off. For
                    delivery, collection_time is when the food LEAVES, not when
                    it lands, so it must not be labelled as an arrival. */}
                {(() => { const when = collectionLabel(order.customer?.collection_at || order.collection_time, tz, new Date(), getActiveCurrencyCode()); return order.is_asap
                  ? (isDelivery
                      ? <><Icon name="bolt" size={14} style={{ display: 'inline-block', verticalAlign: '-0.15em', marginRight: 6 }} /><b>ASAP</b> — leaving the kitchen around <b>{when}</b>. Your courier is arranged once it’s ready.</>
                      : counterCollect
                        ? <><Icon name="bolt" size={14} style={{ display: 'inline-block', verticalAlign: '-0.15em', marginRight: 6 }} /><b>ASAP</b> · {activeText('ready to [[collect]] at the counter around')} <b>{when}</b></>
                        : <><Icon name="bolt" size={14} style={{ display: 'inline-block', verticalAlign: '-0.15em', marginRight: 6 }} /><b>ASAP</b> — {activeText('ready for [[collection]] around')} <b>{when}</b></>)
                  : (isDelivery
                      ? <><Icon name="calendar" size={14} style={{ display: 'inline-block', verticalAlign: '-0.15em', marginRight: 6 }} />Leaving the kitchen <b>{when}</b></>
                      : <><Icon name="calendar" size={14} style={{ display: 'inline-block', verticalAlign: '-0.15em', marginRight: 6 }} />{activeWord('Collection')} <b>{when}</b></>); })()}
              </div>
            )}
          </div>
        )}

        <button onClick={onClose} className="op-btn" style={{
          width: '100%', padding: '14px 18px', borderRadius: 12,
          background: 'transparent', color: theme.fg, border: `1.5px solid ${cardBdr}`,
          fontSize: 14, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
        }}>Place another order</button>
      </div>
    </div>
  );
}

// Shareable link — combines the order ref with the last-4 digits of the
// phone used to place the order, so the URL is bookmarkable but mildly
// gated against random ref-guessing.
// Database fence stage 1 (contract C3): the link carries the tracking token (?t=) when there
// is one, and still the last 4 digits (?p=) so old style links keep working everywhere.
function ShareLink({ order, trackKey, theme, cardBdr, muted, inputBg }) {
  const [copied, setCopied] = useState(false);
  const phone = String(order?.customer?.phone || '').replace(/\D/g, '');
  const p4 = phone.slice(-4);
  const token = trackKey && !/^\d{4}$/.test(String(trackKey)) ? String(trackKey) : null;
  const url = useMemo(() => {
    if (!order?.ref || (!p4 && !token)) return null;
    const u = new URL(window.location.origin + window.location.pathname);
    // Preserve the slug-resolution query (?loc=…) if present.
    const loc = new URL(window.location.href).searchParams.get('loc');
    if (loc) u.searchParams.set('loc', loc);
    u.searchParams.set('track', order.ref);
    if (token) u.searchParams.set('t', token);
    if (p4) u.searchParams.set('p', p4);
    return u.toString();
  }, [order?.ref, p4, token]);
  if (!url) return null;

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {}
  };
  const share = async () => {
    if (navigator.share) {
      try { await navigator.share({ title: `Order ${order.ref}`, url }); }
      catch {}
    } else {
      copy();
    }
  };

  return (
    <div style={{
      background: inputBg, border: `1px solid ${cardBdr}`, borderRadius: 16,
      padding: '14px 18px', marginBottom: 16,
    }}>
      <div style={{ fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: muted, marginBottom: 8 }}>
        Track this order anytime
      </div>
      <div style={{ fontSize: 12, color: muted, lineHeight: 1.5, marginBottom: 10 }}>
        Bookmark or share this link — it'll always show the live status of your order.
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
        <div style={{
          flex: 1, minWidth: 0,
          padding: '10px 12px', borderRadius: 10,
          background: theme.isLight ? '#fff' : '#0e0e10',
          border: `1px solid ${cardBdr}`,
          fontSize: 11, fontFamily: 'monospace',
          overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
          display: 'flex', alignItems: 'center',
        }}>{url}</div>
        <button onClick={copy} className="op-btn" style={{
          padding: '0 14px', borderRadius: 10,
          background: copied ? '#22c55e' : theme.accent, color: '#fff',
          border: 'none', fontSize: 12, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
          flexShrink: 0,
        }}>{copied ? '✓ Copied' : 'Copy'}</button>
        {typeof navigator !== 'undefined' && navigator.share && (
          <button onClick={share} className="op-btn" style={{
            padding: '0 14px', borderRadius: 10,
            background: 'transparent', color: theme.fg,
            border: `1px solid ${cardBdr}`, fontSize: 12, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit',
            flexShrink: 0,
          }}>Share</button>
        )}
      </div>
    </div>
  );
}

function contrastFg(hex) {
  if (!hex) return '#fff';
  const c = hex.replace('#', '');
  const n = c.length === 3 ? c.split('').map(x => x + x).join('') : c;
  if (n.length !== 6) return '#fff';
  const r = parseInt(n.slice(0, 2), 16);
  const g = parseInt(n.slice(2, 4), 16);
  const b = parseInt(n.slice(4, 6), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) > 128 ? '#0b0c10' : '#ffffff';
}

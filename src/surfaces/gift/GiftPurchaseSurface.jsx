// v5.5.205 — Customer-facing gift card purchase page.
// URL: https://<slug>.serv-os.app/gift
//
// Flow:
//   1. Customer picks an amount (presets or custom)
//   2. Enters sender + recipient details + optional message
//   3. Clicks "Buy gift card" → calls gift-checkout-session edge function
//   4. Pays in page on Adyen (v5.11.115), the card and wallet form online and QR use
//   5. On the verified AUTHORISATION, adyen-webhook → gift-fulfill issues the card + emails it
//   6. Customer lands on /gift/success with purchase_id in the query string

import { useState, useEffect, useMemo } from 'react';
import { callGiftPublic, formatAmount, giftSymbol, giftCurrency, buildGiftTheme, fetchGiftBranding, fetchGiftLimits, fetchGiftExtras, giftPresetsFor, GIFT_DEFAULT_LIMITS, giftUrl } from './giftHelpers';
import AdyenPaymentForm from '../../components/AdyenPaymentForm';
import { supabase } from '../../lib/supabase';
import { activeCountry } from '../../lib/regionPack';   // 5.12.212: a US gift page shows a US example number

export default function GiftPurchaseSurface({ location }) {
  const [giftBranding, setGiftBranding] = useState(null);
  // v5.9.7: the card value limits set in Gift cards, Settings (the checkout enforces them),
  // so presets and the custom amount only offer what the payment will accept.
  const [limits, setLimits] = useState(GIFT_DEFAULT_LIMITS);
  useEffect(() => {
    fetchGiftBranding(location?.company_id).then(b => { if (b) setGiftBranding(b); });
    fetchGiftLimits(location?.company_id).then(l => { if (l) setLimits(l); });
  }, [location?.company_id]);

  const t = useMemo(() => buildGiftTheme(location, giftBranding), [location, giftBranding]);
  const presets = useMemo(() => giftPresetsFor(limits), [limits]);
  // Amount (minor units)
  const [selectedPreset, setSelectedPreset] = useState(null);
  const [customAmount, setCustomAmount] = useState('');
  const [isCustom, setIsCustom] = useState(false);

  // Sender
  const [senderName, setSenderName] = useState('');
  const [senderEmail, setSenderEmail] = useState('');
  const [senderPhone, setSenderPhone] = useState('');

  // Recipient
  const [deliveryType, setDeliveryType] = useState('email'); // 'email' | 'self'
  const [recipientName, setRecipientName] = useState('');
  const [recipientEmail, setRecipientEmail] = useState('');
  const [message, setMessage] = useState('');

  // State
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // 29 Oct 2026 (v5.11.115): the customer pays in page on Adyen, through the same card and wallet
  // form online and QR use. The server fixed the amount and the reference (`gift:<purchase id>`).
  const [adyenSession, setAdyenSession] = useState(null);

  // 5.12.229: promo codes (online only) and gift card terms. A code makes the amounts the
  // promo's own card values, each showing what the customer pays. The server prices it again.
  const [venueTerms, setVenueTerms] = useState(null);
  const [hasPromos, setHasPromos] = useState(false);
  const [promoInput, setPromoInput] = useState(() => {
    try { return (new URLSearchParams(window.location.search).get('promo') || '').toUpperCase(); } catch { return ''; }
  });
  const [promo, setPromo] = useState(null);          // { code, tiers: [{ value_minor, off_minor, charge_minor }], terms }
  const [promoTerms, setPromoTerms] = useState(null);
  const [promoError, setPromoError] = useState('');
  const [promoBusy, setPromoBusy] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const applyPromo = async (codeArg) => {
    const code = String(codeArg ?? promoInput).trim().toUpperCase();
    if (!code || promoBusy) return;
    setPromoBusy(true); setPromoError('');
    try {
      const r = await callGiftPublic('gift-checkout-session', { action: 'quote', company_id: location.company_id, location_id: location.id, promo_code: code });
      if (!r?.ok || !r.promo) throw new Error(r?.error || 'That promo code is not valid.');
      setPromo(r.promo); setPromoTerms(r.terms || null); setAgreed(false);
      setIsCustom(false); setCustomAmount('');
      setSelectedPreset(r.promo.tiers?.[0]?.value_minor || null);
    } catch (e) {
      setPromo(null); setPromoTerms(null); setPromoError(e.message || 'That promo code is not valid.');
    } finally { setPromoBusy(false); }
  };
  const removePromo = () => { setPromo(null); setPromoTerms(null); setPromoInput(''); setPromoError(''); setSelectedPreset(null); setAgreed(false); };
  useEffect(() => {
    fetchGiftExtras(location?.company_id).then(x => { setVenueTerms(x.terms); setHasPromos(x.hasPromos); });
  }, [location?.company_id]);
  // A link with ?promo=CODE fills the box and applies it once the page knows the venue.
  useEffect(() => {
    if (promoInput && location?.company_id && !promo) applyPromo(promoInput);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location?.company_id]);

  // Resolve the amount
  const amountMinor = useMemo(() => {
    if (isCustom) {
      const v = parseFloat(customAmount);
      const minor = Number.isFinite(v) ? Math.round(v * 100) : 0;
      return minor >= limits.minMinor && minor <= limits.maxMinor ? minor : 0;
    }
    return selectedPreset || 0;
  }, [isCustom, customAmount, selectedPreset, limits]);
  const customOutOfRange = isCustom && customAmount !== '' && amountMinor === 0;

  // v5.5.220: phone mandatory — links purchase to customer profile for loyalty
  const phoneClean = senderPhone.replace(/[^\d+]/g, '');
  const phoneValid = phoneClean.length >= 10;
  const promoTier = promo ? (promo.tiers || []).find(x => x.value_minor === amountMinor) || null : null;
  const payMinor = promoTier ? promoTier.charge_minor : amountMinor;
  const shownTerms = promo ? promoTerms : venueTerms;
  const canSubmit = amountMinor >= limits.minMinor && amountMinor <= limits.maxMinor && senderName.trim() && senderEmail.trim() && phoneValid
    && (deliveryType === 'self' || (recipientName.trim() && recipientEmail.trim()))
    && (!promo || !!promoTier) && (!shownTerms || agreed);

  const handleBuy = async () => {
    if (!canSubmit || loading) return;
    setLoading(true);
    setError('');
    try {
      const body = {
        company_id: location.company_id,
        location_id: location.id,
        amount_minor: amountMinor,
        promo_code: promo?.code || null,
        sender_name: senderName.trim(),
        sender_email: senderEmail.trim(),
        sender_phone: senderPhone.trim(),
        recipient_name: deliveryType === 'self' ? senderName.trim() : recipientName.trim(),
        recipient_email: deliveryType === 'self' ? senderEmail.trim() : recipientEmail.trim(),
        message: message.trim() || null,
        delivery_type: deliveryType,
        success_url: (() => {
          const loc = new URLSearchParams(window.location.search).get('loc');
          return `${window.location.origin}/gift/success${loc ? `?loc=${encodeURIComponent(loc)}` : ''}`;
        })(),
        cancel_url: giftUrl('/gift'),
      };
      const data = await callGiftPublic('gift-checkout-session', body);
      // The SERVER fixes the amount and the reference; the card is taken here on Adyen.
      if (data.processor === 'adyen' && data.reference) {
        // adyen-checkout answers an anonymous session (as online ordering), and this page has
        // none until now: sign in anonymously before the form mounts, as OnlineCheckout does.
        if (supabase) {
          const { data: s } = await supabase.auth.getSession();
          if (!s?.session) {
            const { error: anonErr } = await supabase.auth.signInAnonymously();
            if (anonErr) throw new Error('Could not start the payment, please try again');
          }
        }
        setAdyenSession(data);
        setLoading(false);
      } else {
        // The venue has no card account the gift page can take money on: a plain refusal.
        throw new Error(data?.error || 'This venue cannot take gift card payments right now');
      }
    } catch (err) {
      setError(err.message || 'Something went wrong');
      setLoading(false);
    }
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, overflowY: 'auto', overflowX: 'hidden',
      WebkitOverflowScrolling: 'touch',
      background: t.bg, color: t.text,
      fontFamily: 'system-ui, -apple-system, sans-serif',
      display: 'flex', flexDirection: 'column', alignItems: 'center',
      padding: '40px 20px 60px',
    }}>
      {/* Header — v5.5.208: larger logo, org name instead of location */}
      <div style={{ textAlign: 'center', marginBottom: 32 }}>
        {t.logo && (
          <img src={t.logo} alt={t.companyName || location.name} style={{
            height: 96, width: 'auto', maxWidth: 300, borderRadius: 18, objectFit: 'contain',
            background: '#fff', padding: '12px 18px', boxSizing: 'border-box',
            boxShadow: '0 6px 22px rgba(0,0,0,0.18)', marginBottom: 16,
          }}/>
        )}
        {!t.logo && <div style={{ fontSize: 26, fontWeight: 800 }}>{t.companyName || location.name}</div>}
        <div style={{ fontSize: 13, color: t.textMuted, marginTop: 4 }}>
          Send a gift card to someone special
        </div>
      </div>

      {/* v5.9.7: the gift card art uploaded in Back Office, Appearance, Gift cards.
          It was saved but this page never showed it. Card proportions (~1200x750). */}
      {t.cardArt && (
        <div style={{ width: '100%', maxWidth: 420, marginBottom: 24 }}>
          <img src={t.cardArt} alt={`${t.companyName || location.name} gift card`} style={{
            display: 'block', width: '100%', aspectRatio: '1.6 / 1', objectFit: 'cover',
            borderRadius: 16, border: `1px solid ${t.border}`, boxShadow: '0 10px 30px rgba(0,0,0,0.18)',
          }}/>
        </div>
      )}

      <div style={{ width: '100%', maxWidth: 420 }}>

        {/* ── Amount selection ───────────────────────────── */}
        <Section title="Choose an amount" t={t}>
          <div style={{
            display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10,
          }}>
            {promo ? promo.tiers.map(x => (
              <AmountChip
                key={x.value_minor}
                label={formatAmount(x.value_minor)}
                sub={`Pay ${formatAmount(x.charge_minor)}`}
                selected={selectedPreset === x.value_minor}
                onClick={() => { setSelectedPreset(x.value_minor); setIsCustom(false); }}
                t={t}
              />
            )) : presets.map(amt => (
              <AmountChip
                key={amt}
                label={formatAmount(amt)}
                selected={!isCustom && selectedPreset === amt}
                onClick={() => { setSelectedPreset(amt); setIsCustom(false); }}
                t={t}
              />
            ))}
          </div>

          {/* 5.12.229: promo code */}
          {(hasPromos || promo || promoInput) && (
            <div style={{ marginTop: 14 }}>
              {promo ? (
                <div style={{
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10,
                  padding: '10px 14px', borderRadius: 10, border: `1px solid ${t.accent}`, background: t.accent + '14',
                }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>Promo <b>{promo.code}</b> applied</span>
                  <button onClick={removePromo} style={{ background: 'none', border: 'none', color: t.textMuted, fontSize: 12, fontWeight: 700, cursor: 'pointer' }}>Remove</button>
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 8 }}>
                  <input
                    value={promoInput}
                    onChange={e => setPromoInput(e.target.value.toUpperCase().replace(/\s/g, ''))}
                    onKeyDown={e => { if (e.key === 'Enter') applyPromo(); }}
                    placeholder="Promo code"
                    autoCapitalize="characters"
                    style={{
                      flex: 1, minWidth: 0, padding: '12px 14px', borderRadius: 10,
                      border: `1px solid ${t.border}`, background: t.inputBg, color: t.text,
                      fontSize: 16, fontWeight: 700, letterSpacing: '0.06em', boxSizing: 'border-box', outline: 'none', fontFamily: 'inherit',
                    }}
                  />
                  <button onClick={() => applyPromo()} disabled={!promoInput.trim() || promoBusy}
                    style={{
                      padding: '0 18px', borderRadius: 10, border: `1px solid ${t.accent}`, background: 'transparent',
                      color: t.accent, fontWeight: 800, fontSize: 14, cursor: 'pointer', opacity: (!promoInput.trim() || promoBusy) ? 0.5 : 1,
                    }}>
                    {promoBusy ? '...' : 'Apply'}
                  </button>
                </div>
              )}
              {promoError && <div style={{ fontSize: 12, color: t.error, marginTop: 6 }}>{promoError}</div>}
            </div>
          )}

          {/* Custom amount (not with a promo: a promo works on its own card values only) */}
          {!promo && <div style={{ marginTop: 12 }}>
            <button
              onClick={() => { setIsCustom(true); setSelectedPreset(null); }}
              style={{
                width: '100%', padding: '12px 16px', borderRadius: 10,
                border: `1px solid ${isCustom ? t.accent : t.border}`,
                background: isCustom ? t.accent + '18' : 'transparent',
                color: isCustom ? t.accent : t.textMuted,
                fontSize: 13, fontWeight: 700, cursor: 'pointer',
                textAlign: 'left',
              }}
            >
              {isCustom ? 'Custom amount:' : 'Enter custom amount…'}
            </button>
            {isCustom && (
              <div style={{ position: 'relative', marginTop: 8 }}>
                <span style={{
                  position: 'absolute', left: 14, top: '50%', transform: 'translateY(-50%)',
                  color: t.textMuted, fontSize: 18, fontWeight: 700,
                }}>{giftSymbol()}</span>
                <input
                  type="number"
                  min={limits.minMinor / 100}
                  max={limits.maxMinor / 100}
                  step="0.01"
                  value={customAmount}
                  onChange={e => setCustomAmount(e.target.value)}
                  placeholder={(Math.min(Math.max(2500, limits.minMinor), limits.maxMinor) / 100).toFixed(2)}
                  autoFocus
                  style={{
                    width: '100%', padding: '14px 16px 14px 32px', borderRadius: 10,
                    border: `1px solid ${t.border}`, background: t.inputBg, color: t.text,
                    fontSize: 18, fontWeight: 700, boxSizing: 'border-box', outline: 'none',
                  }}
                  onFocus={e => e.target.style.borderColor = t.accent}
                  onBlur={e => e.target.style.borderColor = t.border}
                />
                {customOutOfRange && (
                  <div style={{ fontSize: 11, color: t.error, marginTop: 4 }}>
                    Choose between {formatAmount(limits.minMinor)} and {formatAmount(limits.maxMinor)}
                  </div>
                )}
              </div>
            )}
          </div>}
        </Section>

        {/* ── Your details ───────────────────────────────── */}
        <Section title="Your details" t={t}>
          <Input label="Your name" value={senderName} onChange={setSenderName} placeholder="Your name" t={t} />
          <Input label="Your email" type="email" value={senderEmail} onChange={setSenderEmail} placeholder="you@email.com" t={t} />
          <Input label="Your mobile number" type="tel" value={senderPhone} onChange={v => setSenderPhone(v.replace(/[^0-9 +]/g, ''))} placeholder={activeCountry() === 'US' ? '(801) 555-1234' : '07xxx xxx xxx'} t={t} inputMode="tel" />
        </Section>

        {/* ── Delivery ───────────────────────────────────── */}
        <Section title="Send to" t={t}>
          <div style={{ display: 'flex', gap: 8, marginBottom: 16 }}>
            <ToggleChip
              label="Someone else"
              selected={deliveryType === 'email'}
              onClick={() => setDeliveryType('email')}
              t={t}
            />
            <ToggleChip
              label="Myself"
              selected={deliveryType === 'self'}
              onClick={() => setDeliveryType('self')}
              t={t}
            />
          </div>

          {deliveryType === 'email' && (
            <>
              <Input label="Recipient name" value={recipientName} onChange={setRecipientName} placeholder="Their name" t={t} />
              <Input label="Recipient email" type="email" value={recipientEmail} onChange={setRecipientEmail} placeholder="them@email.com" t={t} />
              <div style={{ marginTop: 12 }}>
                <label style={{ fontSize: 12, fontWeight: 600, color: t.textMuted, display: 'block', marginBottom: 6 }}>
                  Personal message <span style={{ fontWeight: 400, color: t.textDim }}>(optional)</span>
                </label>
                <textarea
                  value={message}
                  onChange={e => setMessage(e.target.value)}
                  placeholder="Enjoy your meal!"
                  maxLength={200}
                  rows={3}
                  style={{
                    width: '100%', padding: '12px 14px', borderRadius: 10,
                    border: `1px solid ${t.border}`, background: t.inputBg, color: t.text,
                    fontSize: 14, resize: 'none', boxSizing: 'border-box',
                    fontFamily: 'inherit', outline: 'none',
                  }}
                  onFocus={e => e.target.style.borderColor = t.accent}
                  onBlur={e => e.target.style.borderColor = t.border}
                />
                <div style={{ fontSize: 11, color: t.textDim, textAlign: 'right', marginTop: 2 }}>
                  {message.length}/200
                </div>
              </div>
            </>
          )}
        </Section>

        {/* ── Adyen: pay in page (29 Oct 2026, v5.11.115) ──────────────
            onSuccess ONLY navigates. The card is issued by adyen-webhook on the verified
            AUTHORISATION for this reference, never from this callback. */}
        {adyenSession && (
          <div style={{
            background: t.card, border: `1px solid ${t.border}`, borderRadius: t.radius,
            padding: '20px 24px', marginBottom: 16,
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <span style={{ fontSize: 14, fontWeight: 600, color: t.textMuted }}>Paying</span>
              <span style={{ fontSize: 22, fontWeight: 800 }}>{formatAmount(adyenSession.amount_minor || amountMinor, adyenSession.currency)}</span>
            </div>
            <AdyenPaymentForm
              locationId={adyenSession.location_id || location?.id}
              amountMinor={adyenSession.amount_minor || amountMinor}
              currency={String(adyenSession.currency || giftCurrency()).toUpperCase()}
              reference={adyenSession.reference}
              merchantName={t.displayName || location?.name || ''}
              customerEmail={senderEmail.trim()}
              onSuccess={() => {
                const base = giftUrl('/gift/success');
                window.location.href =
                  `${base}${base.includes('?') ? '&' : '?'}purchase_id=${encodeURIComponent(adyenSession.purchase_id)}`;
              }}
              onError={(e) => setError(e?.message || 'Payment failed, please try again')}
            />
          </div>
        )}

        {/* ── Summary + buy button ───────────────────────── */}
        {!adyenSession && amountMinor > 0 && (
          <div style={{
            background: t.card, border: `1px solid ${t.border}`, borderRadius: t.radius,
            padding: '20px 24px', marginBottom: 16,
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span style={{ fontSize: 14, fontWeight: 600, color: t.textMuted }}>Gift card value</span>
              <span style={{ fontSize: promoTier ? 16 : 22, fontWeight: 800 }}>{formatAmount(amountMinor)}</span>
            </div>
            {promoTier && (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 6, color: t.accent }}>
                  <span style={{ fontSize: 13, fontWeight: 700 }}>Promo {promo.code}</span>
                  <span style={{ fontSize: 14, fontWeight: 800 }}>-{formatAmount(promoTier.off_minor)}</span>
                </div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8, paddingTop: 8, borderTop: `1px solid ${t.border}` }}>
                  <span style={{ fontSize: 14, fontWeight: 700 }}>You pay</span>
                  <span style={{ fontSize: 22, fontWeight: 800 }}>{formatAmount(payMinor)}</span>
                </div>
              </>
            )}
            {deliveryType === 'email' && recipientName && (
              <div style={{ fontSize: 12, color: t.textMuted, marginTop: 8 }}>
                Delivered by email to <b style={{ color: t.text }}>{recipientName}</b>
              </div>
            )}
            {deliveryType === 'self' && (
              <div style={{ fontSize: 12, color: t.textMuted, marginTop: 8 }}>
                Sent to your email
              </div>
            )}
          </div>
        )}

        {/* 5.12.229: terms and conditions, agreed before payment */}
        {!adyenSession && shownTerms && (
          <div style={{
            background: t.card, border: `1px solid ${t.border}`, borderRadius: t.radius,
            padding: '16px 20px', marginBottom: 16,
          }}>
            <div style={{ fontSize: 11, fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.08em', opacity: 0.7, marginBottom: 8 }}>Terms and conditions</div>
            <div style={{ fontSize: 12, lineHeight: 1.55, color: t.textMuted, whiteSpace: 'pre-wrap', maxHeight: 180, overflowY: 'auto' }}>{shownTerms}</div>
            <label style={{ display: 'flex', gap: 10, alignItems: 'center', marginTop: 12, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
              <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} style={{ width: 18, height: 18, accentColor: t.accent }} />
              I agree to the terms and conditions
            </label>
          </div>
        )}

        {error && (
          <div style={{
            padding: '12px 16px', borderRadius: 10, background: t.error + '18',
            border: `1px solid ${t.error}30`, color: t.error, fontSize: 13,
            marginBottom: 16, textAlign: 'center',
          }}>
            {error}
          </div>
        )}

        <button
          onClick={handleBuy}
          disabled={!canSubmit || loading}
          style={{
            width: '100%', padding: '16px 0', borderRadius: 99,
            background: (!canSubmit || loading) ? t.textDim : t.accent,
            color: t.accentText, border: 'none', fontWeight: 800, fontSize: 16,
            cursor: (!canSubmit || loading) ? 'not-allowed' : 'pointer',
            opacity: (!canSubmit || loading) ? 0.5 : 1,
            marginBottom: 16,
          }}
        >
          {loading ? 'Starting payment…' : promoTier
            ? `Pay ${formatAmount(payMinor)} for a ${formatAmount(amountMinor)} Gift Card`
            : `Buy ${amountMinor > 0 ? formatAmount(amountMinor) : ''} Gift Card`}
        </button>

        {/* Links */}
        <div style={{ textAlign: 'center', marginTop: 8 }}>
          <a
            href={giftUrl('/gift/balance')}
            style={{ color: t.accent, fontSize: 13, fontWeight: 600, textDecoration: 'none' }}
          >
            Check gift card balance →
          </a>
        </div>

        <div style={{ textAlign: 'center', marginTop: 32, fontSize: 11, color: t.textDim }}>
          Powered by Serv OS
        </div>
      </div>
    </div>
  );
}

// ── Sub-components ──────────────────────────────────────────────────────────

function Section({ title, children, t }) {
  return (
    <div style={{
      background: t.card, border: `1px solid ${t.border}`, borderRadius: t.radius,
      padding: '24px 24px 20px', marginBottom: 16,
    }}>
      <div style={{
        fontSize: 11, fontWeight: 800, color: t.text, textTransform: 'uppercase',
        letterSpacing: '0.08em', marginBottom: 14, opacity: 0.7,
      }}>{title}</div>
      {children}
    </div>
  );
}

function Input({ label, value, onChange, placeholder, type = 'text', t, inputMode }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <label style={{ fontSize: 12, fontWeight: 600, color: t.textMuted, display: 'block', marginBottom: 6 }}>
        {label}
      </label>
      <input
        type={type}
        inputMode={inputMode}
        value={value}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        style={{
          width: '100%', padding: '12px 14px', borderRadius: 10,
          border: `1px solid ${t.border}`, background: t.inputBg, color: t.text,
          fontSize: 14, boxSizing: 'border-box', outline: 'none',
          fontFamily: 'inherit',
        }}
        onFocus={e => e.target.style.borderColor = t.accent}
        onBlur={e => e.target.style.borderColor = t.border}
      />
    </div>
  );
}

function AmountChip({ label, sub, selected, onClick, t }) {
  return (
    <button
      onClick={onClick}
      style={{
        padding: '14px 8px', borderRadius: 10,
        border: `1px solid ${selected ? t.accent : t.border}`,
        background: selected ? t.accent : 'transparent',
        color: selected ? t.accentText : t.text, fontWeight: 800, fontSize: 16,
        cursor: 'pointer', textAlign: 'center',
      }}
    >
      {label}
      {sub && <div style={{ fontSize: 11, fontWeight: 700, marginTop: 3, opacity: 0.8 }}>{sub}</div>}
    </button>
  );
}

function ToggleChip({ label, selected, onClick, t }) {
  return (
    <button
      onClick={onClick}
      style={{
        flex: 1, padding: '10px 14px', borderRadius: 10,
        border: `1px solid ${selected ? t.accent : t.border}`,
        background: selected ? t.accent : 'transparent',
        color: selected ? t.accentText : t.textMuted,
        fontWeight: 700, fontSize: 13, cursor: 'pointer',
      }}
    >
      {label}
    </button>
  );
}

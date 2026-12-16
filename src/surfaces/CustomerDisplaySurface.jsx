// src/surfaces/CustomerDisplaySurface.jsx
//
// Dedicated customer-facing display (Sunmi D3 Pro rear screen / external monitor).
//   • idle      → full-screen ad slideshow (customer_display_images) / branding
//   • active    → SPLIT: LEFT = loyalty phone-capture keypad (if loyalty enabled),
//                 RIGHT = live order (items + mods + total)
//   • tip       → customer chooses a gratuity, then the POS charges bill+tip as ONE
//                 amount (a till with no on-reader tip prompt asks here).
//   • paying    → "follow the card reader" + amount
//   • approved/declined → full-screen ✓ / ✕
//
// Two-way over `display:<deviceId>` (lib/customerDisplay.js): POS broadcasts cart +
// payment + loyalty result; the display broadcasts the customer's phone number.
// No OTP (counter-side). New numbers get the enrolment SMS from the POS side.
//
// v5.5.368: theme-aware — follows the POS light/dark (broadcast in the display
// payload as `theme`, with a localStorage('rpos-theme') fallback for same-device).

import { useEffect, useRef, useState } from 'react';
import { supabase, ensureAuthToken } from '../lib/supabase';
import { money, setActiveCurrency, getActiveCurrencyCode } from '../lib/currency';
import { displayNumberAccepted, ukRuleApplies, usRuleApplies, keypadText, CHECK_NUMBER_TEXT } from '../lib/ukMobile';
import { subscribeDisplay, getDisplayTargetId, publishCustomerPhone, publishRedeemReward, publishCustomerTip, isLoyaltyEnabled } from '../lib/customerDisplay';
import { ServOSIcon } from '../components/ServOSBrand';
import { Icon, EmojiIcon } from '../components/ServOSIcons';
import { eligibleItemNames } from '../lib/loyaltyMenuMatch';
import { displayHoldMs, loyaltyResultHoldMs } from '../lib/customerDisplayIdle';
import { stampDots, showPoints } from '../lib/stampSummary';
import { displayAccent, inkOnAccent } from '../lib/customerDisplayAccent';
import { resolveDisplayBrand, DISPLAY_BRAND_COLUMN } from '../lib/customerDisplayBrand';
import { activeText, activeUsWords } from '../lib/venueWords';   // 5.12.310: UK and US words

// v5.9.79: how long a state holds with no word from the till (lib/customerDisplayIdle.js). An open
// order never times out on its own; the 45 s timer sent customers back to the ads mid order.
const SLIDE_MS = 7000;

// Theme palette for the customer display (mirrors the ServOS POS light/dark).
function palette(theme) {
  const dark = theme !== 'light';
  return {
    dark,
    bg:       dark ? '#0F1211' : '#F4F6F2',
    text:     dark ? '#E9ECEA' : '#16191C',
    dim:      dark ? 'rgba(233,236,234,.62)' : 'rgba(22,25,28,.6)',
    faint:    dark ? 'rgba(233,236,234,.4)'  : 'rgba(22,25,28,.42)',
    surface:  dark ? 'rgba(255,255,255,.06)' : 'rgba(22,25,28,.05)',
    sBorder:  dark ? 'rgba(255,255,255,.15)' : 'rgba(22,25,28,.14)',
    hair:     dark ? 'rgba(255,255,255,.08)' : 'rgba(22,25,28,.08)',
    footBg:   dark ? 'rgba(0,0,0,.25)' : 'rgba(22,25,28,.04)',
    okBg:     dark ? '#0b1f12' : '#E7F6EC',
    badBg:    dark ? '#27110f' : '#FBEAE7',
  };
}

export default function CustomerDisplaySurface() {
  const [payload, setPayload] = useState(null);
  const [profile, setProfile] = useState(null);
  const [slideIdx, setSlideIdx] = useState(0);
  const [loyaltyEnabled, setLoyaltyEnabled] = useState(false);
  const [phoneInput, setPhoneInput] = useState('');
  // 27 Sep 2026: true after Collect points with a number that is not a UK mobile (lib/ukMobile.js)
  const [phoneError, setPhoneError] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [loyaltyResult, setLoyaltyResult] = useState(null);
  // { total, cfg, nonce } while the POS is waiting on a gratuity choice
  const [tipReq, setTipReq] = useState(null);
  const [theme, setTheme] = useState(() => { try { return localStorage.getItem('rpos-theme') || 'dark'; } catch { return 'dark'; } });
  const idleTimer = useRef(null);
  const terminalUntil = useRef(0);
  const resultTimer = useRef(null);
  const submitTimer = useRef(null);
  const targetId = getDisplayTargetId();

  // Same-device live theme sync (POS toggles → localStorage 'storage' event).
  useEffect(() => {
    const onStorage = (e) => { if (e.key === 'rpos-theme' && e.newValue) setTheme(e.newValue); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Boot: auth → loyalty-enabled? + branding → subscribe (cart/state + loyalty result).
  useEffect(() => {
    let unsub = () => {};
    (async () => {
      try { await ensureAuthToken(); } catch { /* anon realtime ok */ }
      try {
        const v = await isLoyaltyEnabled();
        if (typeof v === 'boolean') setLoyaltyEnabled(v); // null = could not ask — stay off until the POS broadcast says
      } catch { /* default off */ }
      try {
        const dev = JSON.parse(localStorage.getItem('rpos-device') || 'null');
        if (dev?.profileId && supabase) {
          // 30 Sep 2026: the display's own branding is its own column (lib/customerDisplayBrand.js);
          // the kiosk_brand_* columns are its fallback while that is empty. Before the 20260930b
          // migration adds the column the first read fails, and the second reads what it always did.
          const cols = 'kiosk_brand_name,kiosk_brand_color,kiosk_brand_bg_color,kiosk_brand_logo_url,kiosk_banners,customer_display_images';
          const read = (select) => supabase.from('device_profiles').select(select).eq('id', dev.profileId).maybeSingle();
          let res = await read(`${cols},${DISPLAY_BRAND_COLUMN}`);
          if (res.error) res = await read(cols);
          if (res.data) setProfile(res.data);
        }
      } catch { /* branding optional */ }

      if (targetId) {
        unsub = subscribeDisplay(targetId,
          (p) => {  // cart / state
            if (p?.theme) setTheme(p.theme); // follow the POS light/dark
            if (typeof p?.loyaltyEnabled === 'boolean') setLoyaltyEnabled(p.loyaltyEnabled); // authoritative from POS
            if (p?.currency) { try { setActiveCurrency(p.currency); } catch { /* noop */ } }
            const st = p?.state || 'idle';
            if (st === 'idle' && Date.now() < terminalUntil.current) return;
            if (st === 'approved' || st === 'declined') terminalUntil.current = Date.now() + 6000;
            else if (st === 'active' || st === 'paying') terminalUntil.current = 0;
            if (st === 'idle') { setPhoneInput(''); setPhoneError(false); setSubmitting(false); setLoyaltyResult(null); }
            setPayload(p);
            if (idleTimer.current) clearTimeout(idleTimer.current);
            // 27 Sep 2026 (review): the abandoned order net below clears "Please check your number" too,
            // or the next customer's empty keypad would open with the last customer's warning under it.
            const ms = displayHoldMs(st);
            if (ms > 0) idleTimer.current = setTimeout(() => { setPayload({ state: 'idle', items: [], total: 0 }); setLoyaltyResult(null); setPhoneInput(''); setPhoneError(false); }, ms); // v5.9.91: an abandoned order drops the member's panel too
          },
          (r) => {  // loyalty lookup result
            setSubmitting(false);
            if (submitTimer.current) clearTimeout(submitTimer.current);
            setPhoneInput('');
            setLoyaltyResult(r || {});
            if (resultTimer.current) clearTimeout(resultTimer.current);
            // v5.9.91: held until the order ends (lib/customerDisplayIdle.js loyaltyResultHoldMs).
            const ms = loyaltyResultHoldMs(r);
            if (ms > 0) resultTimer.current = setTimeout(() => setLoyaltyResult(null), ms);
          },
          (tr) => {  // POS is asking the customer to choose a gratuity
            setTipReq(tr && typeof tr.total === 'number' ? tr : null);
          });
      }
    })();
    return () => {
      unsub();
      [idleTimer, resultTimer, submitTimer].forEach(t => t.current && clearTimeout(t.current));
    };
  }, [targetId]);

  // Slideshow images: dedicated set, else fall back to kiosk banners.
  const slideImages = (() => {
    const cdi = Array.isArray(profile?.customer_display_images) ? profile.customer_display_images : [];
    const urls = cdi.map(x => (typeof x === 'string' ? x : x?.url)).filter(Boolean);
    if (urls.length) return urls;
    const banners = Array.isArray(profile?.kiosk_banners) ? profile.kiosk_banners : [];
    return banners.map(b => b?.imageUrl).filter(Boolean);
  })();

  useEffect(() => {
    if (slideImages.length < 2) return;
    const t = setInterval(() => setSlideIdx(i => (i + 1) % slideImages.length), SLIDE_MS);
    return () => clearInterval(t);
  }, [slideImages.length]);

  // 30 Sep 2026 (Peter): the display has its own branding, set in Back Office on the device
  // profile. Once any of it is set the display uses only its own (empty fields are the standard
  // look), and a kiosk change no longer reaches it; while none is set it shows the kiosk branding,
  // as before. An own background picks the text palette by its lightness; without one the display
  // follows the till's light or dark look as before (lib/customerDisplayBrand.js).
  const look = resolveDisplayBrand(profile, {
    theme,
    placeName: (() => { try { return JSON.parse(localStorage.getItem('rpos-device') || 'null')?.locationName || ''; } catch { return ''; } })(),
  });
  const basePalette = palette(look.dark ? 'dark' : 'light');
  const C = look.bgColor ? { ...basePalette, bg: look.bgColor } : basePalette;
  // 30 Sep 2026 (Barnsley: the kiosk's black brand colour made every total vanish on this dark
  // display): the resolver says WHICH colour is the brand (the display's own, else the kiosk's);
  // it is used only when it reads on the background the display really has (its own background
  // when one is set), else the ServOS green, else the text colour (lib/customerDisplayAccent.js).
  const brand = displayAccent(look.color, { dark: look.dark, bg: C.bg, text: C.text });
  const logo = look.logoUrl;
  const venueName = look.name;

  const state = payload?.state || 'idle';
  const items = Array.isArray(payload?.items) ? payload.items : [];
  const total = Number(payload?.total || 0);

  const root = {
    position: 'fixed', inset: 0, background: C.bg, color: C.text,
    fontFamily: "'Space Grotesk',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif",
    display: 'flex', flexDirection: 'column', overflow: 'hidden', userSelect: 'none',
    transition: 'background .4s ease, color .4s ease',
  };
  const slides = <Slides images={slideImages} idx={slideIdx} C={C} brand={brand} logo={logo} venueName={venueName} />;

  const submitPhone = () => {
    if ((phoneInput || '').replace(/\D/g, '').length < 7) return;
    // 27 Sep 2026, Peter: a customer typed 0776295512 (ten digits) and the till made a loyalty
    // profile and texted the link to a number that is nobody's. A UK venue's display now sends only
    // a real UK mobile (lib/ukMobile.js); anything else says "Please check your number" and nothing
    // is sent, so nothing is created. The till checks again (captureLoyaltyByPhone).
    if (!displayNumberAccepted(phoneInput, getActiveCurrencyCode())) { setPhoneError(true); return; }
    setPhoneError(false);
    publishCustomerPhone(phoneInput);
    setSubmitting(true);
    if (submitTimer.current) clearTimeout(submitTimer.current);
    submitTimer.current = setTimeout(() => setSubmitting(false), 8000); // fallback if POS silent
  };

  // ── No target configured ─────────────────────────────────────────────────
  if (!targetId) {
    return (
      <div style={{ ...root, alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: 40 }}>
        <ServOSIcon size={72} />
        <div style={{ marginTop: 20, fontSize: 22, fontWeight: 700 }}>Customer display</div>
        <div style={{ marginTop: 10, fontSize: 15, color: C.dim, maxWidth: 520, lineHeight: 1.5 }}>
          Pair this device, or open with <code style={{ color: brand }}>?till=&lt;till id&gt;</code> to mirror a specific POS.
        </div>
      </div>
    );
  }

  // ── Gratuity (full screen) ───────────────────────────────────────────────
  // When the till asks, the customer chooses a tip here and the POS then charges
  // bill+tip as ONE amount. Shown ahead of every other state so a
  // late cart broadcast can't yank the screen away mid-decision.
  if (tipReq) {
    const bill = Number(tipReq.total) || 0;
    const cfg = tipReq.cfg || {};
    const pcts = (cfg.tip_percentages?.length ? cfg.tip_percentages : [15, 18, 20]);
    const smartMinor = cfg.smart_tip_threshold_minor ?? null;
    const useFixed = smartMinor != null && Math.round(bill * 100) < smartMinor;
    const opts = useFixed ? [1, 2, 3].map(a => ({ label: money(a), amt: a }))
                          : pcts.map(p => ({ label: `${p}%`, amt: bill * p / 100 }));
    const send = (amt) => { setTipReq(null); publishCustomerTip(Math.round(amt * 100) / 100, tipReq.nonce); };
    return (
      <div style={{ ...root, alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: 24 }}>
        <div style={{ fontSize: 26, color: C.dim, fontWeight: 700 }}>{activeText('Your [[bill]]')}</div>
        <div style={{ fontSize: 68, fontWeight: 900, color: brand, fontVariantNumeric: 'tabular-nums', marginTop: 4 }}>{money(bill)}</div>
        <div style={{ fontSize: 30, fontWeight: 800, marginTop: 26 }}>Would you like to add a tip?</div>
        <div style={{ display: 'flex', gap: 16, marginTop: 26, flexWrap: 'wrap', justifyContent: 'center' }}>
          {opts.map(o => (
            <button key={o.label} onClick={() => send(o.amt)} style={{
              minWidth: 168, padding: '26px 20px', borderRadius: 20, cursor: 'pointer', fontFamily: 'inherit',
              border: `3px solid ${brand}`, background: 'transparent', color: C.fg,
            }}>
              <div style={{ fontSize: 34, fontWeight: 900, color: brand }}>{o.label}</div>
              <div style={{ fontSize: 22, marginTop: 6, fontVariantNumeric: 'tabular-nums' }}>{money(o.amt)}</div>
            </button>
          ))}
        </div>
        <button onClick={() => send(0)} style={{
          marginTop: 26, padding: '18px 44px', borderRadius: 16, cursor: 'pointer', fontFamily: 'inherit',
          border: `2px solid ${C.dim}`, background: 'transparent', color: C.dim, fontSize: 22, fontWeight: 700,
        }}>No tip</button>
        <div style={{ marginTop: 22, fontSize: 18, color: C.dim }}>Choose an amount, then present your card</div>
      </div>
    );
  }

  // ── Payment result (full screen) ─────────────────────────────────────────
  if (state === 'approved' || state === 'declined') {
    const ok = state === 'approved';
    return (
      <div style={{ ...root, alignItems: 'center', justifyContent: 'center', textAlign: 'center', background: ok ? C.okBg : C.badBg }}>
        <div style={{ width: 160, height: 160, borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', background: ok ? '#16a34a' : '#dc2626', color: '#fff', fontSize: 96, lineHeight: 1, boxShadow: '0 10px 40px rgba(0,0,0,.25)' }}>{ok ? '✓' : '✕'}</div>
        <div style={{ marginTop: 32, fontSize: 40, fontWeight: 800 }}>{ok ? 'Payment approved' : 'Payment declined'}</div>
        {total > 0 && <div style={{ marginTop: 8, fontSize: 28, color: C.dim, fontVariantNumeric: 'tabular-nums' }}>{money(total)}</div>}
        {ok && <div style={{ marginTop: 28, fontSize: 22, color: C.dim }}>Thank you{venueName ? ` — ${venueName}` : ''}!</div>}
      </div>
    );
  }

  // ── Paying (full screen) ─────────────────────────────────────────────────
  if (state === 'paying') {
    return (
      <div style={{ ...root, alignItems: 'center', justifyContent: 'center', textAlign: 'center' }}>
        <div style={{ fontSize: 88, marginBottom: 8 }}><Icon name="card" size={80} style={{ margin: '0 auto' }} /></div>
        <div style={{ fontSize: 40, fontWeight: 800 }}>Please follow the card reader</div>
        <div style={{ marginTop: 20, fontSize: 64, fontWeight: 900, color: brand, fontVariantNumeric: 'tabular-nums' }}>{money(total)}</div>
        <div style={{ marginTop: 18, fontSize: 20, color: C.dim }}>Tap, insert or swipe your card</div>
      </div>
    );
  }

  // ── Active sale — SPLIT: loyalty keypad left, order right ──────────────────
  if (state === 'active' && items.length > 0) {
    let left;
    if (loyaltyResult) left = <LoyaltyResultPanel result={loyaltyResult} brand={brand} venueName={venueName} C={C} onRedeem={(r) => publishRedeemReward(r)} />;
    else if (submitting) left = <Centered><div style={{ fontSize: 24, color: C.dim }}>Checking…</div></Centered>;
    else if (loyaltyEnabled) left = <PhoneKeypad value={phoneInput} brand={brand} C={C}
      error={phoneError} ukNumber={ukRuleApplies(getActiveCurrencyCode())} currency={getActiveCurrencyCode()}
      onKey={d => { setPhoneError(false); setPhoneInput(p => (p + d).slice(0, 15)); }}
      onBackspace={() => { setPhoneError(false); setPhoneInput(p => p.slice(0, -1)); }}
      onSubmit={submitPhone} />;
    else left = slides;
    return (
      <div style={{ ...root, flexDirection: 'row' }}>
        <div style={{ position: 'relative', width: '42%', minWidth: 300 }}>{left}</div>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', borderLeft: `3px solid ${brand}` }}>
          <div style={{ padding: '18px 28px', display: 'flex', alignItems: 'center', gap: 12, borderBottom: `1px solid ${C.hair}` }}>
            {logo ? <img src={logo} alt="" style={{ height: 34 }} /> : <ServOSIcon size={34} />}
            <div style={{ fontSize: 20, fontWeight: 700 }}>{venueName}</div>
            <div style={{ marginLeft: 'auto', fontSize: 13, color: C.faint, textTransform: 'uppercase', letterSpacing: '.08em' }}>Your order</div>
          </div>
          <div style={{ flex: 1, overflowY: 'auto', padding: '8px 0' }}>
            {items.map((it, i) => {
              const qty = Number(it.qty || 1);
              const line = Number(it.lineTotal != null ? it.lineTotal : (Number(it.price || 0) * qty));
              const mods = Array.isArray(it.mods) ? it.mods : [];
              return (
                // 5.12.123: a product picked inside a Combo (it.pick, lib/displayLines.js) sits under the
                // Combo's line, set in and smaller, and shows an amount only when it adds one.
                <div key={it.uid || i} style={{ display: 'flex', alignItems: 'flex-start', gap: 14, padding: it.pick ? '8px 28px 8px 60px' : '12px 28px', borderBottom: `1px solid ${C.hair}` }}>
                  <div style={{ minWidth: it.pick ? 30 : 40, fontSize: it.pick ? 17 : 22, fontWeight: 800, color: brand, fontVariantNumeric: 'tabular-nums' }}>{qty}×</div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: it.pick ? 18 : 22, fontWeight: it.pick ? 500 : 600 }}>{it.name || it.displayName || 'Item'}</div>
                    {mods.length > 0 && (
                      <div style={{ marginTop: 4 }}>
                        {mods.map((m, mi) => {
                          const label = typeof m === 'string' ? m : m.label;
                          if (!label) return null;
                          const p = Number(m && m.price) || 0;
                          return (
                            <div key={mi} style={{ display: 'flex', justifyContent: 'space-between', gap: 14, fontSize: 15, color: C.dim, lineHeight: 1.55 }}>
                              <span>{label}</span>
                              {p > 0 && <span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>+{money(p)}</span>}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {it.notes && <div style={{ marginTop: 2, fontSize: 14, fontStyle: 'italic', color: C.faint }}>“{it.notes}”</div>}
                  </div>
                  <div style={{ fontSize: it.pick ? 18 : 22, fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{it.hideAmount ? '' : money(line)}</div>
                </div>
              );
            })}
          </div>
          <div style={{ padding: '20px 28px', display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', borderTop: `3px solid ${brand}`, background: C.footBg }}>
            <div style={{ fontSize: 24, fontWeight: 700, color: C.dim }}>Total</div>
            <div style={{ fontSize: 52, fontWeight: 900, color: brand, fontVariantNumeric: 'tabular-nums' }}>{money(total)}</div>
          </div>
        </div>
      </div>
    );
  }

  // ── Idle — full-screen slideshow ─────────────────────────────────────────
  return <div style={root}>{slides}</div>;
}

function Centered({ children }) {
  return <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', textAlign: 'center', padding: 24 }}>{children}</div>;
}

function PhoneKeypad({ value, brand, C, error, ukNumber, currency, onKey, onBackspace, onSubmit }) {
  const keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', '⌫'];
  const ready = (value || '').replace(/\D/g, '').length >= 7;
  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 20 }}>
      <div style={{ fontSize: 30, fontWeight: 800, textAlign: 'center', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 10 }}>Earn rewards <Icon name="gift" size={28} /></div>
      <div style={{ fontSize: 16, color: C.dim, textAlign: 'center', marginTop: 6, marginBottom: 18 }}>Enter your mobile to collect points</div>
      {/* 27 Sep 2026: the hint showed ten zeros, one short of a UK mobile (0776295512 came in with
          ten digits); a UK venue's hint now has the eleven of 07xxx xxxxxx. */}
      <div style={{ fontSize: 32, fontWeight: 800, letterSpacing: '2px', minHeight: 42, marginBottom: error ? 6 : 16, fontVariantNumeric: 'tabular-nums' }}>
        {/* 5.12.212: a US till shows a US number, (801) 555-1234, as it is typed. */}
        {value ? keypadText(value, currency) : <span style={{ color: C.faint }}>{ukNumber ? '07000 000000' : usRuleApplies(currency) ? '(000) 000-0000' : '0000000000'}</span>}
      </div>
      {error && <div role="alert" data-check-number style={{ fontSize: 18, fontWeight: 800, color: '#dc2626', marginBottom: 10, textAlign: 'center' }}>{CHECK_NUMBER_TEXT}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 80px)', gap: 10 }}>
        {keys.map((k, i) => k === '' ? <div key={i} /> : (
          <button key={i} onClick={() => (k === '⌫' ? onBackspace() : onKey(k))} style={{
            height: 66, borderRadius: 14, border: `1px solid ${C.sBorder}`, background: C.surface,
            color: C.text, fontSize: 26, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit',
          }}>{k}</button>
        ))}
      </div>
      {/* 2 Oct 2026: the accent is this button's background, so its label is picked to read on
          it (near black as before on the greens and bright accents, white on a dark accent). */}
      <button onClick={onSubmit} disabled={!ready} style={{
        marginTop: 18, width: 260, height: 60, borderRadius: 14, border: 'none',
        background: ready ? brand : C.surface, color: ready ? inkOnAccent(brand) : C.faint,
        fontSize: 21, fontWeight: 800, cursor: ready ? 'pointer' : 'not-allowed', fontFamily: 'inherit',
      }}>Collect points</button>
      <div style={{ marginTop: 12, fontSize: 12, color: C.faint, textAlign: 'center', maxWidth: 280 }}>New? We'll text you a link to finish joining.</div>
    </div>
  );
}

// What the reward actually gives — the customer-facing benefit line (v5.7.71).
// Mirrors the POS checkout's rendering (CheckoutModal) so both sides say the same thing.
function rewardBenefit(r) {
  const v = r?.value || {};
  if (r?.type === 'discount_fixed' && v.amount_minor) return `${money(v.amount_minor / 100)} off`;
  if (r?.type === 'discount_percent' && v.percent) return `${v.percent}% off`;
  if (r?.type === 'free_item') {
    // One name per item: a reward saved for every site of the company stores one id per site.
    const names = eligibleItemNames(v);
    return names.length ? `Free ${names.slice(0, 2).join(' or ')}` : 'Free item';
  }
  if (r?.type === 'free_delivery') return 'Free delivery';
  return '';
}

function LoyaltyResultPanel({ result, brand, venueName, C, onRedeem }) {
  // 27 Sep 2026: the till refused the number (not a UK mobile, lib/ukMobile.js). Plain words, and
  // nothing was created. Checked before `error`, which the till also sends for an older display.
  if (result?.badNumber) {
    return <Centered><div style={{ fontSize: 44 }}><Icon name="phone" size={40} style={{ margin: '0 auto' }} /></div><div style={{ fontSize: 24, fontWeight: 700, marginTop: 10 }}>{CHECK_NUMBER_TEXT}</div></Centered>;
  }
  if (result?.error) {
    return <Centered><div style={{ fontSize: 44 }}><Icon name="warn" size={40} style={{ margin: '0 auto' }} /></div><div style={{ fontSize: 24, fontWeight: 700, marginTop: 10 }}>Sorry — please try again</div></Centered>;
  }
  if (result?.rewardSelected) {
    return (
      <Centered>
        <div style={{ fontSize: 64 }}><Icon name="checkCircle" size={58} style={{ margin: '0 auto' }} /></div>
        <div style={{ fontSize: 26, fontWeight: 800, marginTop: 8 }}>{result.rewardSelected}</div>
        <div style={{ fontSize: 16, color: C.dim, marginTop: 10 }}>Added, applied at the POS</div>
      </Centered>
    );
  }
  if (result?.known) {
    const rewards = Array.isArray(result.rewards) ? result.rewards : [];
    return (
      <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', padding: '26px 20px', overflowY: 'auto' }}>
        <div style={{ textAlign: 'center', flexShrink: 0 }}>
          <div style={{ fontSize: 40 }}><Icon name="party" size={36} style={{ margin: '0 auto' }} /></div>
          <div style={{ fontSize: 26, fontWeight: 800, marginTop: 4 }}>Welcome back{result.name ? `, ${result.name}` : ''}!</div>
          {showPoints(result) && <div style={{ fontSize: 20, color: brand, fontWeight: 800, marginTop: 4 }}>{result.points} points</div>}
        </div>
        {/* v5.9.89 (Peter, 27 Sep 2026: "show how many stamps they currently have"): each stamp card
            with its filled dots, the count, and a free drink when one is ready. */}
        {Array.isArray(result.stamps) && result.stamps.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 16, flexShrink: 0 }}>
            {result.stamps.map((s) => (
              <div key={s.id} data-stamp-card style={{ padding: '14px 16px', borderRadius: 14, background: C.surface, border: `1.5px solid ${brand}44` }}>
                <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 10 }}>
                  <div style={{ fontSize: 18, fontWeight: 800, display: 'flex', alignItems: 'center', gap: 6 }}><EmojiIcon value={s.icon} fallback="cup" size={18} />{s.name}</div>
                  <div style={{ fontSize: 20, fontWeight: 900, color: brand, whiteSpace: 'nowrap' }}>{s.have} of {s.need}</div>
                </div>
                {s.need <= 20 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 10 }}>
                    {stampDots(s.have, s.need).map((on, i) => (
                      <span key={i} style={{ width: 22, height: 22, borderRadius: '50%', background: on ? brand : 'transparent', border: `2px solid ${on ? brand : C.dim}` }} />
                    ))}
                  </div>
                )}
                {s.ready > 0 && <div style={{ fontSize: 16, fontWeight: 800, color: brand, marginTop: 8 }}>{s.ready} free {s.reward || 'reward'} ready</div>}
              </div>
            ))}
          </div>
        )}
        {rewards.length > 0 ? (
          <>
            <div style={{ fontSize: 15, color: C.dim, textAlign: 'center', margin: '16px 0 10px' }}>Tap a reward to use it</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {rewards.map(r => (
                <button key={r.id} onClick={() => onRedeem && onRedeem(r)} style={{
                  textAlign: 'left', padding: '14px 16px', borderRadius: 14, cursor: 'pointer', fontFamily: 'inherit',
                  background: C.surface, border: `1.5px solid ${brand}66`, color: C.text,
                }}>
                  <div style={{ fontSize: 18, fontWeight: 700 }}>{r.label}</div>
                  {rewardBenefit(r) && <div style={{ fontSize: 16, color: brand, fontWeight: 800, marginTop: 2 }}>{rewardBenefit(r)}</div>}
                  {r.description && <div style={{ fontSize: 13, color: C.dim, marginTop: 2 }}>{r.description}</div>}
                  {r.pointsCost != null && (
                    <div style={{ fontSize: 13, color: brand, fontWeight: 700, marginTop: 4 }}>
                      {r.stamp ? 'Free with your stamp card' : `${r.pointsCost} pts`}
                    </div>
                  )}
                </button>
              ))}
            </div>
          </>
        ) : (
          <div style={{ fontSize: 16, color: C.dim, textAlign: 'center', marginTop: 16 }}>{result.pointsEnabled === false ? "You're earning stamps on this order" : "You're earning points on this order"}</div>
        )}
      </div>
    );
  }
  return (
    <Centered>
      <div style={{ fontSize: 64 }}><Icon name="phone" size={58} style={{ margin: '0 auto' }} /></div>
      <div style={{ fontSize: 28, fontWeight: 800, marginTop: 8 }}>You're in!</div>
      <div style={{ fontSize: 16, color: C.dim, marginTop: 10, maxWidth: 300 }}>{activeUsWords() ? `You're earning points with ${venueName} on this order.` : `We've texted you a link to finish setting up your ${venueName} rewards. Earning points on this order.`}</div>
    </Centered>
  );
}

// Crossfading image slideshow with a branded fallback when no images are set.
function Slides({ images, idx, C, brand, logo, venueName }) {
  if (!images || images.length === 0) {
    return (
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', background: C.bg }}>
        <div style={{ textAlign: 'center', padding: 24 }}>
          {logo ? <img src={logo} alt="" style={{ maxHeight: 120, marginBottom: 20 }} /> : <ServOSIcon size={96} style={{ marginBottom: 16 }} />}
          <div style={{ fontSize: 44, fontWeight: 800, color: C.text }}>{venueName}</div>
          <div style={{ marginTop: 12, fontSize: 20, color: C.dim }}>Welcome</div>
        </div>
      </div>
    );
  }
  const cur = idx % images.length;
  return (
    <div style={{ position: 'absolute', inset: 0, background: C.bg }}>
      {images.map((src, i) => (
        <img key={src + i} src={src} alt="" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'cover', opacity: i === cur ? 1 : 0, transition: 'opacity .8s ease' }} />
      ))}
    </div>
  );
}

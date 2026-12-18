// src/components/GiftBalanceModal.jsx (5.12.321)
//
// Peter, 18 Dec 2026: "can we add a balance check to the POS". A customer asks "how much is on my
// card?". Staff scan the card (or type the code) and the POS shows what is left on it. Read only:
// nothing is spent or changed (gift-lookup). Opened from the Gift card window on the POS, and by
// scanning a gift card on any POS screen with no gift box open (App.jsx).
import { useEffect, useRef, useState } from 'react';
import { ensureAuthToken, getActiveLocationSync } from '../lib/supabase';
import { moneyMinor } from '../lib/currency';
import { checkGiftBalanceAtTill, giftBalanceWords, giftFunctionsUrl } from '../lib/giftAtTill';
import { giftCodeFromScan, giftBoxValue } from '../lib/scanText';
import { useScanBurst } from '../lib/useScanBurst';
import { ymdText } from '../lib/aamva';
import { isUsVenue } from '../lib/foodLaw';

export default function GiftBalanceModal({ initialCode = '', location = null, onClose }) {
  const [code, setCode] = useState(() => giftBoxValue(initialCode));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [card, setCard] = useState(null);
  const [checkedAt, setCheckedAt] = useState(0);   // when the card was read: its expiry is judged then
  const inputRef = useRef(null);
  const fmt = (m) => moneyMinor(m, card?.currency || location?.currency);

  const check = async (raw) => {
    if (busy) return;
    const read = giftCodeFromScan(typeof raw === 'string' ? raw : code);
    if (!read) { setError('That is not a gift card code. A card code is 16 letters and digits.'); return; }
    setCode(read); setBusy(true); setError(''); setCard(null);
    const token = await ensureAuthToken().catch(() => null);
    const r = await checkGiftBalanceAtTill({ code: read, locationId: location?.id || getActiveLocationSync() }, { functionsUrl: giftFunctionsUrl(), token });
    setBusy(false);
    // The code stays selected, so the next card scanned or typed replaces it (never joins onto it).
    setTimeout(() => inputRef.current?.select(), 0);
    // A 404 is also "gift cards are not set up for this company": that reason is shown as it is.
    if (!r.ok) { setError(/card not found/i.test(r.error || '') ? 'No gift card has that code.' : r.error || 'Could not check the card'); return; }
    setCheckedAt(Date.now()); setCard(r);
  };

  // A card scanned with the window open: the box gets it, or this hears it if the box lost the cursor.
  useScanBurst((text) => { setCode(giftBoxValue(text)); check(text); }, { active: !busy });
  // Opened by a scan: look it up straight away.
  useEffect(() => {
    if (!(initialCode && giftCodeFromScan(initialCode))) { inputRef.current?.focus(); return undefined; }
    const t = setTimeout(() => check(initialCode), 0);
    return () => clearTimeout(t);
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps

  const words = card ? giftBalanceWords(card, fmt, checkedAt, (ymd) => ymdText(ymd, isUsVenue())) : null;

  // Drawn over every other POS window (they share z-index 200), never hidden behind one.
  return (
    <div className="modal-back" data-testid="gift-balance-modal" style={{ zIndex: 600 }}>
      <div className="modal-box" style={{ maxWidth: 400 }}>
        <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 12, color: 'var(--t1)' }}>Gift card balance</div>

        <label style={{ display: 'block', fontSize: 11, color: 'var(--t2)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 6 }}>Card code (scan or type)</label>
        <div style={{ display: 'flex', gap: 8 }}>
          <input ref={inputRef} className="input" data-testid="gift-balance-input" placeholder="XXXX-XXXX-XXXX-XXXX" value={code}
            autoComplete="off" spellCheck={false}
            style={{ flex: 1, fontFamily: 'var(--font-mono)', letterSpacing: '.06em' }}
            onChange={(e) => { setCode(giftBoxValue(e.target.value)); setCard(null); }}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); check(); } }} />
          <button className="btn btn-acc" disabled={busy || !giftCodeFromScan(code)} onClick={() => check()} style={{ minWidth: 96 }}>{busy ? 'Checking…' : 'Check'}</button>
        </div>

        {error && <div data-testid="gift-balance-error" style={{ color: 'var(--red)', fontSize: 13, fontWeight: 600, marginTop: 10 }}>{error}</div>}

        {words && (
          <div data-testid="gift-balance-result" style={{ marginTop: 16, padding: 16, borderRadius: 12, background: 'var(--bg2)', border: `1px solid ${words.usable ? 'var(--grn)' : 'var(--red)'}`, textAlign: 'center' }}>
            <div style={{ fontSize: 11, color: 'var(--t3)', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.06em' }}>Left on the card</div>
            <div data-testid="gift-balance-amount" style={{ fontSize: 34, fontWeight: 800, fontFamily: 'var(--font-mono)', color: words.usable ? 'var(--t1)' : 'var(--red)', margin: '4px 0 8px' }}>{words.amount}</div>
            {words.lines.map((l) => <div key={l} style={{ fontSize: 13, color: 'var(--t2)', marginTop: 2 }}>{l}</div>)}
            {words.usable && <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 10 }}>To pay with it, press Pay, then Gift card.</div>}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-ghost" onClick={() => onClose?.()} style={{ minWidth: 96 }}>Close</button>
        </div>
      </div>
    </div>
  );
}

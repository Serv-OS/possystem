import { useState, useMemo, useRef, useEffect } from 'react';
import { useStore } from '../store';
import { supabase } from '../lib/supabase';
import { getActiveLocationSync } from '../lib/supabase';
import { confirmLinkBeforeCard } from '../lib/deviceLink';
import { usePaymentBusy } from '../lib/usePaymentBusy';
import { getLocationProcessorInfo, takesCardsOnTerminal } from '../lib/payments/processor';
// v5.5.904: split legs dispatch a REAL terminal job, exactly like a full payment.
import { KICK_WAIT_MS } from '../lib/payments/kickRace';
import { findPaxTerminal, dispatchTerminalJob, buildCheckKey, toMinor, getPosDeviceId,
         pollTerminalJob, cancelTerminalJob } from '../lib/payments/terminalJobs';
import { money, currencySymbol, venueCurrency } from '../lib/currency';
import { isTrainingMode } from '../lib/trainingMode';
import { stageGiftCard } from '../lib/giftCommit';
import { giftCodeFromScan, giftBoxValue } from '../lib/scanText';   // 5.12.321: scanned gift cards
import { useScanBurst } from '../lib/useScanBurst';
import { Icon } from './ServOSIcons';
// 5.12.123 Combos: split by item moves a Combo as ONE piece (lib/combo.js splitUnits), never a pick on its own.
import { splitUnits } from '../lib/combo.js';
import { activeText } from '../lib/venueWords.js';   // 5.12.313: UK and US words

// ─── v5.5.291: Card terminal for split portions ─────────────────────────────
// Sends the portion amount to the paired Adyen terminal as a terminal job — same flow as
// CheckoutModal's PaxTerminal but scoped to a single split portion. The terminal collects
// the tip itself (terminal_devices.tip_config), so each split payer is asked on the terminal.
function SplitCardTerminal({ amount, portionLabel, onComplete, onBack }) {
  const [state, setState] = useState('resolving'); // resolving | starting | collecting | success | error | cancelling
  const [statusMsg, setStatusMsg] = useState('Connecting to reader…');
  const [errorMsg, setErrorMsg] = useState(null);
  const [readerLabel, setReaderLabel] = useState('');
  const [attempt, setAttempt] = useState(0);       // v5.5.808: bump to re-run the flow (Retry)
  const pollAbortRef = useRef(false);
  // v5.5.904 — PAX job path. legKey is minted ONCE per mount: SplitModal is given no check
  // or table id, and portion ids ('p0','s3'…) recycle on every split at the venue, so a
  // portion-derived key would collide two different tables' legs and trip the remembered-job
  // ALREADY_PAID guard in terminalJobs.js. A per-mount uuid cannot collide.
  const paxJobRef = useRef(null);
  const legKeyRef = useRef(null);
  if (legKeyRef.current == null) {
    legKeyRef.current = (typeof crypto !== 'undefined' && crypto.randomUUID)
      ? crypto.randomUUID() : `leg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  }
  const startedRef = useRef(false);
  const portionTipRef = useRef(0);   // gratuity for THIS portion, chosen on the terminal
  // v5.11.1: payment busy while this leg's card screen is up (lib/paymentBusy.js), taken before
  // the effect below starts the card.
  usePaymentBusy(true, 'split card leg');

  // ─── PAX terminal job branch (v5.5.904) ───────────────────────────────
  // THE FIX: a split card leg creates a terminal_jobs row, which is the ONLY thing the
  // terminal's poller reads. Before this, splits charged the terminal directly, so no job row
  // existed and the terminal never woke — a full payment landed on the PAX and a split leg
  // silently did not.
  //
  // NOTE: no tip prompt here. The PAX collects the tip itself (bands come from
  // terminal_devices.tip_config), so prompting on the customer display too would ask twice
  // and desync the amount.
  const runPaxJob = async (opsLocationId, terminal) => {
    setState('starting');
    setStatusMsg('Sending to the card terminal…');
    setErrorMsg(null);
    setReaderLabel(terminal.label || 'Card terminal');
    try {
      const dueMinor = toMinor(amount);
      const checkKey = buildCheckKey({ locationId: opsLocationId, tableId: null,
                                       sessionId: null, leg: legKeyRef.current });
      // v5.5.906: closed_check_id is REQUIRED by terminal-job-create (the server 400s without
      // it — that was the "job_id, check_key, target_terminal_id, closed_check_id and
      // check_draft are required" failure on the first hardware test). A split LEG has no
      // closed check of its own: the legs combine into ONE check only once every portion is
      // paid, which happens after this. So carry a synthetic per-leg id, exactly as the kiosk
      // does for its own no-check-yet charges. Safe because source='pos_split_leg' is a source
      // TerminalJobReconciler deliberately ignores — nothing will try to close a check by it.
      const closedCheckId = `chk-split-${legKeyRef.current}`;
      const { job } = await dispatchTerminalJob({
        checkKey,
        targetTerminalId: terminal.id,
        posDeviceId: getPosDeviceId(),
        tipBasisMinor: dueMinor,
        dueMinor,
        closedCheckId,
        currency: venueCurrency(),
        // 'pos_split_leg' is deliberately NOT 'pax_table_pay': TerminalJobReconciler filters
        // on that source to auto-close a WHOLE check, which must never happen for one leg.
        checkDraft: { source: 'pos_split_leg', portionLabel, totalMinor: dueMinor },
        // 30 Sep 2026: do not wait for the whole tender on the Adyen 'start' kick (it answers when
        // the customer has finished paying). Wait 3 s for an outright refusal, then let the poll
        // below be the truth (lib/payments/kickRace.js).
        kickWaitMs: KICK_WAIT_MS,
      });
      paxJobRef.current = job?.id || job?.jobId || null;
      setState('collecting');
      setStatusMsg('Ask the customer to present their card');
      const finished = await pollTerminalJob(paxJobRef.current, {
        onUpdate: (j) => {
          if (j.status === 'tipping') setStatusMsg('Customer is choosing a tip…');
          else if (j.status === 'claimed') setStatusMsg('Ask the customer to present their card');
        },
      });
      // v5.5.908 — APPROVED MEANS THE MONEY MOVED. `needs_human` is ADVISORY: the settle
      // RPC only sets it on an amount/session mismatch AFTER it has already resolved the
      // job to 'approved' (the terminal settle RPC) — the card was
      // captured for due + tip either way. Treating it as a failure dead-ended the leg into
      // "Terminal did not complete", so the portion never marked paid and the gratuity the
      // customer typed on the PAX was discarded. Retrying then throws ALREADY_PAID, so the
      // only way to finish the bill was to re-tender that portion by another method — which
      // books tip 0. Whole-bill PAX payments never hit this because they have a second,
      // server-driven writer (TerminalJobReconciler → store/index.js:4483); a split leg is
      // excluded from it (terminalJobs.js:466 RECONCILABLE_SOURCES) and has no backstop.
      if (finished?.status === 'approved') {
        const tipGbp = (finished.tip_minor ?? 0) / 100;
        portionTipRef.current = tipGbp;
        setState('success');
        setStatusMsg(finished.needs_human
          ? 'Approved — flagged for review (Back Office → Unresolved payments)'
          : 'Payment approved');
        // transaction_id, NOT payment_session_id: terminal-job-status does not return
        // payment_session_id (its COLS list, index.ts:38-43), so this was ALWAYS undefined
        // — every PAX split leg recorded a null card reference, dropped out of the
        // refundable-legs filter (CheckoutModal.jsx:2231) and could never be refunded to
        // its own card. Matches what the whole-bill path stores (store/index.js:4484).
        setTimeout(() => onComplete('card', finished.transaction_id || null, tipGbp, {
          jobId:       finished.id,
          tipMinor:    finished.tip_minor ?? 0,
          chargeMinor: finished.charge_minor ?? null,
          needsHuman:  !!finished.needs_human,
        }), 800);
        return;
      }
      setState('error');
      setErrorMsg(finished?.status === 'declined'
        ? (finished.decline_reason ? `Declined — ${finished.decline_reason}` : 'Card declined — try another card')
        : `Terminal did not complete (${finished?.status || 'no response'}) — check the terminal screen.`);
    } catch (e) {
      setState('error');
      setErrorMsg(e?.training ? 'Training mode — no card payment sent' : (e?.message || 'Could not send to the terminal'));
    }
  };

  // Resolve processor + reader, then start payment. Re-runs on Retry (attempt).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        // TRAINING MODE: never charge a real card for a split portion. Simulate an
        // instant approval so the split flow completes in-memory (the closed_check
        // is separately gated in db.js).
        if (isTrainingMode()) {
          setState('success');
          setStatusMsg('TRAINING — no card charged');
          setTimeout(() => onComplete('card', 'pi_training_split', 0), 600);
          return;
        }
        const opsLocationId = getActiveLocationSync();
        if (!opsLocationId) { setState('error'); setErrorMsg('Location not resolved'); return; }
        // Database fence stage 1, fix round 2: no card leg starts on a till that is not linked
        // to its venue (lib/deviceLink.js confirmLinkBeforeCard). Nothing has been charged.
        const linkGate = await confirmLinkBeforeCard();
        if (cancelled) return;
        if (!linkGate.ok) { setState('error'); setErrorMsg(linkGate.message); return; }
        // v5.5.808: the venue's payment account ('adyen'; a non-definitive answer is a lookup blip).
        let procInfo = { processor: 'adyen', definitive: false };
        try { procInfo = await getLocationProcessorInfo(opsLocationId); } catch { /* stays non-definitive */ }
        if (cancelled) return;
        if (takesCardsOnTerminal(procInfo.processor)) {
          if (!startedRef.current) {
            startedRef.current = true;
            // v5.5.904: the terminal-job path (same as a full payment). With no PAX bound to
            // this till there is nothing to charge: say so.
            let target = null, why = null;
            try { const r = await findPaxTerminal({ posDeviceId: getPosDeviceId() }); target = r?.terminal || null; why = r?.reason || null; }
            catch { /* no terminal found */ }
            if (cancelled) return;
            if (target) runPaxJob(opsLocationId, target);
            else {
              setState('error');
              setErrorMsg(why || 'No card reader is linked to this venue — register one in Back Office → Card readers.');
            }
          }
          return;
        }
      } catch (e) {
        if (!cancelled) { setState('error'); setErrorMsg(e?.message || 'Reader setup failed'); }
      }
    })();
    return () => {
      cancelled = true;
      pollAbortRef.current = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const cancelReader = async () => {
    pollAbortRef.current = true;
    setState('cancelling');
    // v5.5.904: a dispatched PAX job is cancelled server-side (which voids the live action
    // at the processor); never just walk away from a terminal that may still be collecting.
    if (paxJobRef.current) {
      try {
        const r = await cancelTerminalJob(paxJobRef.current);
        if (r && r.ok === false) {
          setState('error');
          setErrorMsg(r.error === 'already_captured'
            ? activeText('That card already paid — refund it instead of [[cancelling]].')
            : `Could not cancel on the terminal (${r.error || 'unknown'}) — check the terminal screen.`);
          return;
        }
      } catch (e) {
        setState('error');
        setErrorMsg('Could not confirm the terminal cancel — check the terminal screen before retrying.');
        return;
      }
      paxJobRef.current = null;
      onBack();
      return;
    }
    onBack();
  };

  // ─── Render ─────────────────────────────────────────────────
  if (state === 'success') {
    return (
      <div style={{ textAlign: 'center', padding: '20px 0' }}>
        <div style={{ fontSize: 48, marginBottom: 8, display: 'flex', justifyContent: 'center', color: 'var(--grn)' }}><Icon name="checkCircle" size={48} /></div>
        <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--grn)' }}>{money(amount)} paid</div>
        <div style={{ fontSize: 13, color: 'var(--t3)', marginTop: 4 }}>{portionLabel}</div>
      </div>
    );
  }

  if (state === 'error') {
    return (
      <div style={{ textAlign: 'center', padding: '16px 0' }}>
        <div style={{ fontSize: 48, marginBottom: 8, display: 'flex', justifyContent: 'center', color: 'var(--red)' }}><Icon name="warn" size={48} /></div>
        <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--red)', marginBottom: 6 }}>Payment failed</div>
        <div style={{ fontSize: 13, color: 'var(--t2)', marginBottom: 16, maxWidth: 340, margin: '0 auto 16px' }}>{errorMsg}</div>
        <div style={{ display: 'flex', gap: 8, justifyContent: 'center' }}>
          <button className="btn btn-ghost" style={{ height: 42 }} onClick={onBack}>← Back</button>
          <button className="btn btn-grn" style={{ height: 42, padding: '0 22px' }}
            onClick={() => { startedRef.current = false; pollAbortRef.current = false; setState('resolving'); setErrorMsg(null); setAttempt(a => a + 1); }}>
            Retry
          </button>
        </div>
      </div>
    );
  }

  // resolving | starting | collecting | cancelling
  return (
    <div style={{ textAlign: 'center', padding: '16px 0' }}>
      <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.07em', marginBottom: 8 }}>
        {portionLabel} — Card payment
      </div>
      <div style={{ padding: '16px 14px', borderRadius: 14, background: 'var(--bg3)', border: '1px solid var(--bdr)', marginBottom: 14 }}>
        <div style={{ fontSize: 36, marginBottom: 6, color: 'var(--t2)' }}><Icon name="phone" size={36} /></div>
        <div style={{ fontSize: 24, fontWeight: 800, color: 'var(--t1)', marginBottom: 4, fontFamily: 'DM Mono,monospace' }}>
          {money(amount)}
        </div>
        {readerLabel && <div style={{ fontSize: 12, color: 'var(--t3)', marginBottom: 4 }}>on {readerLabel}</div>}
        <div style={{ fontSize: 13, color: 'var(--t3)' }}>{statusMsg}</div>
      </div>
      <button className="btn btn-ghost" style={{ width: '100%', height: 42 }} disabled={state === 'cancelling'} onClick={cancelReader}>
        {state === 'cancelling' ? activeText('[[Cancelling]]…') : '✕ Cancel payment'}
      </button>
    </div>
  );
}

// ─── Cash tender for a split portion ─────────────────────────────────────────
function SplitCashTender({ amount, onComplete, onBack }) {
  const [entered, setEntered] = useState('');
  const tendered = parseFloat(entered) || 0;
  const change   = Math.max(0, tendered - amount);
  const isValid  = tendered >= amount;

  const press = d => {
    if (d === '⌫') { setEntered(p => p.slice(0, -1)); return; }
    if (d === '.' && entered.includes('.')) return;
    if (entered.includes('.') && entered.split('.')[1]?.length >= 2) return;
    setEntered(p => p + d);
  };

  const quickAmounts = [...new Set([
    ...[5,10,20,50].filter(n => n >= amount),
    Math.ceil(amount),
    Math.ceil(amount / 5) * 5,
  ])].sort((a,b)=>a-b).slice(0,5);

  return (
    <div>
      <div style={{ textAlign:'center', marginBottom:14 }}>
        <div style={{ fontSize:11, color:'var(--t3)', fontWeight:600, textTransform:'uppercase', letterSpacing:'.06em', marginBottom:3 }}>Amount due</div>
        <div style={{ fontSize:34, fontWeight:800, color:'var(--t1)', fontFamily:'DM Mono,monospace' }}>{money(amount)}</div>
      </div>

      <div style={{ height:60, borderRadius:12, marginBottom:12, display:'flex', alignItems:'center', justifyContent:'space-between', padding:'0 16px',
        background: isValid?'var(--grn-d)':entered?'var(--red-d)':'var(--bg3)',
        border:`1.5px solid ${isValid?'var(--grn-b)':entered?'var(--red-b)':'var(--bdr)'}`,
      }}>
        <div>
          <div style={{ fontSize:10, fontWeight:700, textTransform:'uppercase', letterSpacing:'.06em', color:isValid?'var(--grn)':entered?'var(--red)':'var(--t3)' }}>
            {isValid?'Change due':entered?'Short by':'Cash tendered'}
          </div>
          {entered&&<div style={{ fontSize:10, color:'var(--t4)', marginTop:1 }}>{money(tendered)} tendered</div>}
        </div>
        <div style={{ fontSize:26, fontWeight:800, fontFamily:'DM Mono,monospace', color:isValid?'var(--grn)':entered?'var(--red)':'var(--t4)' }}>
          {isValid?`${money(change)}`:entered?`${money((amount-tendered))}`:'—'}
        </div>
      </div>

      <div style={{ display:'flex', gap:5, marginBottom:10, flexWrap:'wrap' }}>
        {quickAmounts.map(a=>(
          <button key={a} onClick={()=>setEntered(String(a))} style={{ flex:1, minWidth:44, padding:'6px 4px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:entered===String(a)?'var(--acc-d)':'var(--bg3)', border:`1px solid ${entered===String(a)?'var(--acc)':'var(--bdr2)'}`, color:entered===String(a)?'var(--acc)':'var(--t2)', fontSize:11, fontWeight:700 }}>{currencySymbol()}{a}</button>
        ))}
        <button onClick={()=>setEntered(amount.toFixed(2))} style={{ flex:1, minWidth:44, padding:'6px 4px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:entered===amount.toFixed(2)?'var(--acc-d)':'var(--bg3)', border:`1px solid ${entered===amount.toFixed(2)?'var(--acc)':'var(--bdr2)'}`, color:entered===amount.toFixed(2)?'var(--acc)':'var(--t2)', fontSize:11, fontWeight:700 }}>Exact</button>
      </div>

      <div style={{ display:'grid', gridTemplateColumns:'repeat(3,1fr)', gap:5, marginBottom:12 }}>
        {[7,8,9,4,5,6,1,2,3,'.',0,'⌫'].map((d,i)=>(
          <button key={i} onClick={()=>press(String(d))} style={{ height:46, borderRadius:9, cursor:'pointer', fontFamily:'inherit', background:d==='⌫'?'var(--red-d)':'var(--bg3)', border:`1px solid ${d==='⌫'?'var(--red-b)':'var(--bdr2)'}`, color:d==='⌫'?'var(--red)':'var(--t1)', fontSize:d==='⌫'?16:18, fontWeight:700 }}>{d}</button>
        ))}
      </div>

      <div style={{ display:'flex', gap:8 }}>
        <button className="btn btn-ghost" style={{ flex:1 }} onClick={onBack}>← Back</button>
        <button className="btn btn-grn" style={{ flex:2, height:42 }} disabled={!isValid} onClick={()=>onComplete(tendered, change)}>
          {isValid?`Paid · change ${money(change)}`:'Enter amount'}
        </button>
      </div>
    </div>
  );
}

// ─── Gift card tender for a split portion (v5.5.199) ─────────────────────────
const GIFT_FN_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;

function SplitGiftCardTender({ amount, onComplete, onBack }) {
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [cardInfo, setCardInfo] = useState(null);
  const codeRef = useRef(null);

  useEffect(() => { codeRef.current?.focus(); }, []);

  // 5.12.321: the code comes out of whatever the scanner sent (the code, "gift:CODE" or a web link).
  const handleLookup = async (scanned) => {
    const read = giftCodeFromScan(typeof scanned === 'string' ? scanned : code);
    if (!read) { setError('Enter the full 16 character code'); return; }
    setCode(read);
    const cleaned = read.replace(/[\s-]/g, '');
    setError(null); setLoading(true); setCardInfo(null);
    try {
      const { data: session } = await supabase.auth.getSession();
      const token = session?.session?.access_token;
      if (!token) throw new Error('Not authenticated');
      const res = await fetch(`${GIFT_FN_URL}/gift-lookup`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify({ code: cleaned, location_id: getActiveLocationSync() }),
      });
      const j = await res.json();
      if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`);
      if (j.status !== 'active') throw new Error(`Card is ${j.status}`);
      if (j.balance <= 0) throw new Error('Card has zero balance');
      setCardInfo(j);
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  };

  // v5.5.902: STAGE only — nothing is debited here. This used to call gift-redeem the
  // moment staff tendered the portion, with `order_id: portionId` (a positional `p0` /
  // `s3` shared by every split at the venue). Back out of a half-tendered split and the
  // customer's balance was gone with no check to show for it. The real debit now fires
  // when the whole split closes, keyed to `<check>:<portion>` — see CheckoutModal's
  // SplitModal onComplete.
  useScanBurst((text) => { setCode(giftBoxValue(text)); handleLookup(text); }, { active: !cardInfo && !loading });

  const handleApply = () => {
    if (!cardInfo) return;
    setError(null);
    const staged = stageGiftCard({
      cardId: cardInfo.card_id,
      code: code.replace(/[\s-]/g, ''),
      codeLast4: cardInfo.code_last4,
      balanceMinor: cardInfo.balance,
      amountDueMinor: Math.round(amount * 100),
    });
    if (staged.applied <= 0) { setError('Nothing to redeem'); return; }
    // tendered=0, change=0 — unchanged: a gift card takes no cash and gives no change.
    // NOTE (pre-existing, untouched): a card that only PART-covers the portion still
    // marks it paid, so the remainder is never collected. Staging doesn't introduce
    // that — it is the v5.5.199 behaviour — but it is now visible on the check as
    // `uncollected` rather than silently lost.
    onComplete(0, 0, staged);
  };

  const amountMinor = Math.round(amount * 100);
  const canCover = cardInfo ? Math.min(cardInfo.balance, amountMinor) : 0;

  return (
    <div>
      <div style={{ textAlign:'center', marginBottom:14 }}>
        <div style={{ fontSize:11, color:'var(--t3)', fontWeight:600, textTransform:'uppercase', letterSpacing:'.06em', marginBottom:3 }}>Amount due</div>
        <div style={{ fontSize:34, fontWeight:800, color:'var(--t1)', fontFamily:'DM Mono,monospace' }}>{money(amount)}</div>
      </div>

      {!cardInfo ? (
        <>
          <div style={{ marginBottom:10 }}>
            <div style={{ fontSize:11, fontWeight:700, color:'var(--t3)', marginBottom:4, textTransform:'uppercase', letterSpacing:'.06em' }}>Gift card code</div>
            <input
              ref={codeRef}
              type="text"
              value={code}
              onChange={e => setCode(giftBoxValue(e.target.value))}
              placeholder="XXXX XXXX XXXX XXXX"
              autoComplete="off" spellCheck={false}
              onKeyDown={e => e.key === 'Enter' && handleLookup()}
              style={{ width:'100%', padding:'10px 12px', borderRadius:10, border:'1px solid var(--bdr2)', background:'var(--bg3)', color:'var(--t1)', fontSize:16, fontFamily:'DM Mono,monospace', letterSpacing:'0.12em', textAlign:'center', outline:'none', boxSizing:'border-box' }}
            />
          </div>
          {error && <div style={{ padding:8, background:'var(--red-d)', borderRadius:8, border:'1px solid var(--red-b)', color:'var(--red)', fontSize:12, marginBottom:10 }}>{error}</div>}
          <div style={{ display:'flex', gap:8 }}>
            <button className="btn btn-ghost" style={{ flex:1 }} onClick={onBack}>← Back</button>
            <button className="btn btn-acc" style={{ flex:2, height:42 }} disabled={loading || !giftCodeFromScan(code)} onClick={() => handleLookup()}>
              {loading ? 'Checking...' : 'Look up card'}
            </button>
          </div>
        </>
      ) : (
        <>
          <div style={{ background:'var(--grn-d)', borderRadius:10, border:'1px solid var(--grn-b)', padding:'12px 14px', marginBottom:12 }}>
            <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:4 }}>
              <span style={{ fontSize:12, fontWeight:700, color:'var(--grn)' }}>Card found — ...{cardInfo.code_last4}</span>
              <span style={{ fontSize:14, fontWeight:800, color:'var(--grn)', fontFamily:'DM Mono,monospace' }}>{money((cardInfo.balance / 100))}</span>
            </div>
            <div style={{ fontSize:11, color:'var(--grn)' }}>
              Will apply {money((canCover / 100))} to this portion
              {canCover < amountMinor && ` (${money(((amountMinor - canCover) / 100))} remaining — pay by other method)`}
            </div>
          </div>
          {error && <div style={{ padding:8, background:'var(--red-d)', borderRadius:8, border:'1px solid var(--red-b)', color:'var(--red)', fontSize:12, marginBottom:10 }}>{error}</div>}
          <div style={{ display:'flex', gap:8 }}>
            <button className="btn btn-ghost" style={{ flex:1 }} onClick={() => { setCardInfo(null); setCode(''); setError(null); }}>← Different card</button>
            <button className="btn btn-grn" style={{ flex:2, height:42 }} disabled={loading} onClick={handleApply}>
              {`Apply ${money((canCover / 100))} from gift card`}
            </button>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Portion tender screen ────────────────────────────────────────────────────
function PortionTender({ portion, portionNum, total, canTakeCash = true, onComplete, onBack }) {
  const [screen, setScreen] = useState('method'); // method | cash | gift_card | card

  return (
    <div>
      {screen === 'method' && (
        <>
          <div style={{ textAlign:'center', marginBottom:20 }}>
            <div style={{ fontSize:12, color:'var(--t3)', marginBottom:4 }}>Portion {portionNum} — {portion.label}</div>
            <div style={{ fontSize:36, fontWeight:800, color:'var(--acc)', fontFamily:'DM Mono,monospace' }}>{money(portion.total)}</div>
          </div>
          <div style={{ display:'flex', gap:10, marginBottom:10 }}>
            <button onClick={()=>setScreen('card')} style={{ flex:1, padding:'18px 12px', borderRadius:14, cursor:'pointer', fontFamily:'inherit', background:'linear-gradient(135deg,#1a2744,#0f1a35)', border:'1px solid rgba(100,140,255,.3)', display:'flex', flexDirection:'column', alignItems:'center', gap:6 }}>
              <span style={{ fontSize:28, color:'#e8f0ff' }}><Icon name="card" size={28} /></span>
              <span style={{ fontSize:14, fontWeight:800, color:'#e8f0ff' }}>Card</span>
              <span style={{ fontSize:10, color:'rgba(200,210,255,.5)' }}>Tap or chip</span>
            </button>
            {/* v5.5.180: only show Cash when this POS has a bound drawer */}
            {canTakeCash && (
              <button onClick={()=>setScreen('cash')} style={{ flex:1, padding:'18px 12px', borderRadius:14, cursor:'pointer', fontFamily:'inherit', background:'linear-gradient(135deg,#162a1a,#0d1f10)', border:'1px solid rgba(60,180,80,.3)', display:'flex', flexDirection:'column', alignItems:'center', gap:6 }}>
                <span style={{ fontSize:28, color:'#d4f0d8' }}><Icon name="money" size={28} /></span>
                <span style={{ fontSize:14, fontWeight:800, color:'#d4f0d8' }}>Cash</span>
                <span style={{ fontSize:10, color:'rgba(160,210,170,.5)' }}>With change</span>
              </button>
            )}
            {/* v5.5.199: Gift card payment for split checks */}
            <button onClick={()=>setScreen('gift_card')} style={{ flex:1, padding:'18px 12px', borderRadius:14, cursor:'pointer', fontFamily:'inherit', background:'linear-gradient(135deg,#2a1a2e,#1a0f24)', border:'1px solid rgba(180,100,255,.3)', display:'flex', flexDirection:'column', alignItems:'center', gap:6 }}>
              <span style={{ fontSize:28, color:'#f0e8ff' }}><Icon name="gift" size={28} /></span>
              <span style={{ fontSize:14, fontWeight:800, color:'#f0e8ff' }}>Gift Card</span>
              <span style={{ fontSize:10, color:'rgba(210,180,255,.5)' }}>Enter code</span>
            </button>
          </div>
          <button className="btn btn-ghost btn-full" onClick={onBack}>← Back to split</button>
        </>
      )}
      {screen === 'cash' && (
        <SplitCashTender
          amount={portion.total}
          onComplete={(tendered, change) => onComplete('cash', tendered, change)}
          onBack={() => setScreen('method')}
        />
      )}
      {screen === 'gift_card' && (
        <SplitGiftCardTender
          amount={portion.total}
          // v5.5.902: `staged` rides up to the portion; the debit fires at close.
          onComplete={(tendered, change, staged) => onComplete('gift_card', tendered, change, null, 0, staged)}
          onBack={() => setScreen('method')}
        />
      )}
      {screen === 'card' && (
        <SplitCardTerminal
          amount={portion.total}
          portionLabel={`Portion ${portionNum} — ${portion.label}`}
          onComplete={(method, piId, tip, leg) => onComplete(method, null, null, piId, tip, null, leg)}
          onBack={() => setScreen('method')}
        />
      )}
    </div>
  );
}

// ─── Main Split Modal ─────────────────────────────────────────────────────────
export default function SplitModal({ items, total, covers, canTakeCash = true, onComplete, onClose }) {
  const [mode, setMode]         = useState(null);     // null|even|seat|item|amount
  const [portions, setPortions] = useState([]);       // built split portions
  const [numWays, setNumWays]   = useState(Math.max(2, covers));
  const [tenderingIdx, setTenderingIdx] = useState(null); // which portion we're tendering
  // v5.11.1: payment busy while the split is open (lib/paymentBusy.js): a reload part way through
  // loses which legs are already paid.
  usePaymentBusy(true, 'split bill');

  const nonVoided = items.filter(i => !i.voided);
  const seats = [...new Set(nonVoided.map(i => i.seat).filter(Boolean))].sort();
  const hasSeatData = seats.length > 1 || (seats.length === 1 && seats[0] !== 'shared');

  // ─ Build portions from mode ─────────────────────────────────────────────────
  const buildEven = (n) => {
    const each = total / n;
    return Array.from({ length: n }, (_, i) => ({
      id: `p${i}`, label: `Guest ${i+1}`, total: each,
      items: nonVoided.map(item => ({ ...item, portionQty: item.qty / n })),
      paid: false, method: null,
    }));
  };

  const buildBySeat = () => {
    const seatMap = {};
    nonVoided.forEach(item => {
      const s = item.seat || 'shared';
      if (!seatMap[s]) seatMap[s] = [];
      seatMap[s].push(item);
    });

    // Distribute shared items evenly across seats
    const realSeats = Object.keys(seatMap).filter(s => s !== 'shared');
    if (realSeats.length === 0) return buildEven(numWays);

    const sharedItems = seatMap['shared'] || [];
    const portions = realSeats.map(seat => {
      const seatItems = seatMap[seat] || [];
      const sharedPortions = sharedItems.map(i => ({ ...i, qty: i.qty / realSeats.length, portionQty: i.qty / realSeats.length }));
      const allItems = [...seatItems, ...sharedPortions];
      const seatTotal = allItems.reduce((s, i) => s + i.price * (i.portionQty || i.qty), 0);
      return { id: `s${seat}`, label: seat === 'shared' ? 'Table' : `Seat ${seat}`, total: seatTotal, items: allItems, paid: false, method: null };
    });
    return portions;
  };

  const [itemPortions, setItemPortions] = useState(null);
  const [dragTarget, setDragTarget] = useState(null);
  const [numItemPortions, setNumItemPortions] = useState(2);

  const buildItemMode = (n) => {
    const ps = Array.from({ length: n }, (_, i) => ({
      id: `ip${i}`, label: `Check ${i+1}`, items: [], total: 0, paid: false, method: null,
    }));
    // Unassigned pool starts with all items
    return ps;
  };

  const [unassigned, setUnassigned] = useState([]);
  const [itemPortionList, setItemPortionList] = useState([]);
  const [customAmounts, setCustomAmounts] = useState([]);

  const initItemSplit = (n) => {
    setNumItemPortions(n);
    setItemPortionList(Array.from({ length: n }, (_, i) => ({ id: `ip${i}`, label: `Check ${i+1}`, items: [], total: 0, paid: false, method: null })));
    setUnassigned(splitUnits(nonVoided));
  };

  const moveItemToCheck = (item, fromPool, targetCheckIdx) => {
    if (fromPool) {
      setUnassigned(u => u.filter(i => i.uid !== item.uid));
    } else {
      setItemPortionList(p => p.map((check, ci) => {
        if (check.items.some(i => i.uid === item.uid)) {
          const items = check.items.filter(i => i.uid !== item.uid);
          return { ...check, items, total: items.reduce((s,i)=>s+i.price*i.qty,0) };
        }
        return check;
      }));
    }
    setItemPortionList(p => p.map((check, ci) => {
      if (ci !== targetCheckIdx) return check;
      const items = [...check.items, item];
      return { ...check, items, total: items.reduce((s,i)=>s+i.price*i.qty,0) };
    }));
  };

  const moveItemToPool = (item) => {
    setItemPortionList(p => p.map(check => {
      if (!check.items.some(i => i.uid === item.uid)) return check;
      const items = check.items.filter(i => i.uid !== item.uid);
      return { ...check, items, total: items.reduce((s,i)=>s+i.price*i.qty,0) };
    }));
    setUnassigned(u => [...u, item]);
  };

  // ─ Confirm split and go to tender ──────────────────────────────────────────
  const confirmSplit = () => {
    let ps;
    if (mode === 'even')   ps = buildEven(numWays);
    else if (mode === 'seat') ps = buildBySeat();
    else if (mode === 'item') {
      ps = itemPortionList.filter(p => p.items.length > 0).map(p => ({ ...p, total: p.items.reduce((s,i)=>s+i.price*i.qty,0) }));
      if (unassigned.length > 0) {
        // Put unassigned into last check
        const last = ps[ps.length-1] || { id:'extra', label:`Check ${ps.length+1}`, items:[], total:0, paid:false, method:null };
        const items = [...last.items, ...unassigned];
        ps = [...ps.slice(0,-1), { ...last, items, total: items.reduce((s,i)=>s+i.price*i.qty,0) }];
      }
    } else if (mode === 'amount') {
      ps = customAmounts.map((a,i) => ({ id:`ca${i}`, label:`Guest ${i+1}`, total: parseFloat(a)||0, items:[], paid:false, method:null }));
    }
    setPortions(ps);
    setMode('tender');
  };

  // ─ Handle tender completion ─────────────────────────────────────────────────
  // v5.5.323: capture the card PaymentIntent id (if this portion was paid by
  // card) so the closed check can auto-refund each card leg to its own card.
  // v5.5.902: `giftCard` is the STAGED card for a gift-tendered portion (nothing debited
  // yet). CheckoutModal commits every staged leg when the split closes.
  // v5.5.908: `terminalJob` is the settled PAX job behind a card leg ({ jobId, tipMinor,
  // chargeMinor, needsHuman }). Carried so the close can re-read the tip from the SERVER
  // row rather than trusting this browser copy — a split leg has no reconciler behind it.
  const handlePortionPaid = (idx, method, tendered, change, paymentIntentId = null, tip = 0, giftCard = null, terminalJob = null) => {
    // v5.5.943: if this is the FINAL leg and it's cash with change, the whole modal
    // closes 500ms later and the change figure dies with it — earlier legs keep their
    // change visible in the paid list, so only the closing leg needs the overlay.
    const isFinalLeg = portions.every((p, i) => i === idx || p.paid);
    if (isFinalLeg && method === 'cash' && change > 0) {
      useStore.getState().showChangeDue?.(change);
    }
    setPortions(p => p.map((portion, i) => i===idx ? { ...portion, paid:true, method, tendered, change, paymentIntentId: paymentIntentId || null, tip: tip || 0, giftCard: giftCard || null, terminalJob: terminalJob || null } : portion));
    setTenderingIdx(null);
  };

  const allPaid = portions.length > 0 && portions.every(p => p.paid);
  const paidCount = portions.filter(p => p.paid).length;
  const paidAmount = portions.filter(p => p.paid).reduce((s,p) => s+p.total, 0);
  const remaining = total - paidAmount;

  // v5.5.902: fire ONCE. This runs during render, so every re-render between the last
  // portion being paid and the 500ms handoff used to queue another onComplete — each one
  // recording the check again. Now that the close also commits the staged gift-card legs,
  // a repeat is money, not just a duplicate row.
  const completedRef = useRef(false);
  if (allPaid && !completedRef.current) {
    completedRef.current = true;
    setTimeout(() => onComplete(portions), 500);
  }

  // ─ Render ───────────────────────────────────────────────────────────────────
  return (
    <div className="modal-back" onClick={e => e.target===e.currentTarget && onClose()}>
      <div style={{ background:'var(--bg2)', border:'1px solid var(--bdr2)', borderRadius:24, width:'100%', maxWidth:560, maxHeight:'94vh', display:'flex', flexDirection:'column', boxShadow:'var(--sh3)', overflow:'hidden' }}>

        {/* Header */}
        <div style={{ padding:'16px 22px 12px', borderBottom:'1px solid var(--bdr)', display:'flex', alignItems:'center', justifyContent:'space-between', flexShrink:0 }}>
          <div>
            <div style={{ fontSize:17, fontWeight:700, color:'var(--t1)' }}>Split check</div>
            <div style={{ fontSize:12, color:'var(--t3)', marginTop:2 }}>
              {mode==='tender' ? `${paidCount} of ${portions.length} paid · ${money(remaining)} remaining`
               : `Total ${money(total)}`}
            </div>
          </div>
          <div style={{ display:'flex', gap:6 }}>
            {mode && mode!=='tender' && <button className="btn btn-ghost btn-sm" onClick={()=>setMode(null)}>← Back</button>}
            {mode==='tender' && paidCount===0 && <button className="btn btn-ghost btn-sm" onClick={()=>setMode(null)}>← Redo split</button>}
            <button className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button>
          </div>
        </div>

        {/* Progress bar when tendering */}
        {mode==='tender' && (
          <div style={{ height:4, background:'var(--bg3)', flexShrink:0 }}>
            <div style={{ height:'100%', background:'var(--grn)', width:`${(paidCount/portions.length)*100}%`, transition:'width .3s ease' }}/>
          </div>
        )}

        <div style={{ flex:1, overflowY:'auto', padding:'18px 22px' }}>

          {/* ══ MODE PICKER ══════════════════════════════════════════ */}
          {!mode && (
            <>
              <div style={{ fontSize:13, color:'var(--t3)', marginBottom:16 }}>How would you like to split {money(total)}?</div>
              <div style={{ display:'flex', flexDirection:'column', gap:10 }}>

                {/* Even split */}
                <button onClick={()=>setMode('even')} style={{ padding:'16px 18px', borderRadius:14, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr)', display:'flex', alignItems:'center', gap:14, textAlign:'left' }}>
                  <span style={{ fontSize:28, color:'var(--t2)' }}><Icon name="scale" size={28} /></span>
                  <div>
                    <div style={{ fontSize:14, fontWeight:700, color:'var(--t1)' }}>Split evenly</div>
                    <div style={{ fontSize:12, color:'var(--t3)', marginTop:2 }}>Divide the total equally between guests</div>
                  </div>
                </button>

                {/* By seat */}
                <button onClick={()=>setMode('seat')} disabled={!hasSeatData} style={{ padding:'16px 18px', borderRadius:14, cursor:hasSeatData?'pointer':'not-allowed', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr)', display:'flex', alignItems:'center', gap:14, textAlign:'left', opacity:hasSeatData?1:.4 }}>
                  <span style={{ fontSize:28, color:'var(--t2)' }}><Icon name="seat" size={28} /></span>
                  <div>
                    <div style={{ fontSize:14, fontWeight:700, color:'var(--t1)' }}>By seat</div>
                    <div style={{ fontSize:12, color:'var(--t3)', marginTop:2 }}>
                      {hasSeatData ? `Auto-split based on ${seats.length} seat assignments` : 'No seat data — assign items to seats first'}
                    </div>
                  </div>
                </button>

                {/* By item */}
                <button onClick={()=>{ setMode('item'); initItemSplit(2); }} style={{ padding:'16px 18px', borderRadius:14, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr)', display:'flex', alignItems:'center', gap:14, textAlign:'left' }}>
                  <span style={{ fontSize:28, color:'var(--t2)' }}><Icon name="utensils" size={28} /></span>
                  <div>
                    <div style={{ fontSize:14, fontWeight:700, color:'var(--t1)' }}>By item</div>
                    <div style={{ fontSize:12, color:'var(--t3)', marginTop:2 }}>Drag and drop items onto separate checks</div>
                  </div>
                </button>

                {/* Custom amount. 5.12.57: the venue's own symbol here and in the amount boxes, never a typed pound. */}
                <button onClick={()=>{ setMode('amount'); setCustomAmounts(Array(2).fill('')); }} style={{ padding:'16px 18px', borderRadius:14, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr)', display:'flex', alignItems:'center', gap:14, textAlign:'left' }}>
                  <span style={{ fontSize:28 }}>{currencySymbol()}</span>
                  <div>
                    <div style={{ fontSize:14, fontWeight:700, color:'var(--t1)' }}>Custom amounts</div>
                    <div style={{ fontSize:12, color:'var(--t3)', marginTop:2 }}>Each guest enters how much they're paying</div>
                  </div>
                </button>
              </div>
            </>
          )}

          {/* ══ EVEN SPLIT ══════════════════════════════════════════ */}
          {mode==='even' && (
            <>
              <div style={{ fontSize:13, color:'var(--t3)', marginBottom:14 }}>Split {money(total)} between:</div>
              <div style={{ display:'flex', gap:6, marginBottom:20, flexWrap:'wrap' }}>
                {[2,3,4,5,6,7,8,9,10].map(n=>(
                  <button key={n} onClick={()=>setNumWays(n)} style={{ width:52, height:52, borderRadius:10, cursor:'pointer', textAlign:'center', fontFamily:'inherit', border:`1.5px solid ${numWays===n?'var(--acc)':'var(--bdr)'}`, background:numWays===n?'var(--acc-d)':'var(--bg3)', display:'flex', flexDirection:'column', alignItems:'center', justifyContent:'center' }}>
                    <div style={{ fontSize:18, fontWeight:800, color:numWays===n?'var(--acc)':'var(--t1)' }}>{n}</div>
                  </button>
                ))}
              </div>
              <div style={{ background:'var(--bg3)', borderRadius:14, padding:'14px 18px', marginBottom:20 }}>
                <div style={{ display:'flex', justifyContent:'space-between', fontSize:13, color:'var(--t3)', marginBottom:4 }}><span>Total</span><span style={{ fontFamily:'DM Mono,monospace' }}>{money(total)}</span></div>
                <div style={{ display:'flex', justifyContent:'space-between' }}>
                  <span style={{ fontSize:14, fontWeight:500 }}>Each guest pays</span>
                  <span style={{ fontSize:28, fontWeight:800, color:'var(--acc)', fontFamily:'DM Mono,monospace' }}>{money((total/numWays))}</span>
                </div>
              </div>
              <button className="btn btn-acc btn-full" style={{ height:46 }} onClick={confirmSplit}>Split into {numWays} checks →</button>
            </>
          )}

          {/* ══ BY SEAT ═════════════════════════════════════════════ */}
          {mode==='seat' && (
            <>
              <div style={{ fontSize:13, color:'var(--t3)', marginBottom:14 }}>Items will be split based on seat assignments. Shared items are divided evenly.</div>
              {(() => {
                const preview = buildBySeat();
                return (
                  <>
                    {preview.map((p,i) => (
                      <div key={i} style={{ background:'var(--bg3)', borderRadius:12, padding:'12px 14px', marginBottom:8, display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                        <div>
                          <div style={{ fontSize:13, fontWeight:700, color:'var(--t1)' }}>{p.label}</div>
                          <div style={{ fontSize:11, color:'var(--t3)', marginTop:2 }}>
                            {p.items.map(item => `${item.portionQty||item.qty}× ${item.name.split(' ')[0]}`).slice(0,3).join(', ')}
                            {p.items.length>3?` +${p.items.length-3} more`:''}
                          </div>
                        </div>
                        <span style={{ fontSize:18, fontWeight:800, color:'var(--acc)', fontFamily:'DM Mono,monospace' }}>{money(p.total)}</span>
                      </div>
                    ))}
                    <button className="btn btn-acc btn-full" style={{ height:46, marginTop:10 }} onClick={confirmSplit}>Confirm split →</button>
                  </>
                );
              })()}
            </>
          )}

          {/* ══ BY ITEM ═════════════════════════════════════════════ */}
          {mode==='item' && (
            <>
              <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:12 }}>
                <div style={{ fontSize:13, color:'var(--t3)' }}>Tap items to move them between checks</div>
                <div style={{ display:'flex', gap:4 }}>
                  {[2,3,4].map(n=>(
                    <button key={n} onClick={()=>initItemSplit(n)} style={{ padding:'4px 10px', borderRadius:6, cursor:'pointer', fontFamily:'inherit', background:numItemPortions===n?'var(--acc-d)':'var(--bg3)', border:`1px solid ${numItemPortions===n?'var(--acc-b)':'var(--bdr)'}`, color:numItemPortions===n?'var(--acc)':'var(--t3)', fontSize:11, fontWeight:600 }}>{n} checks</button>
                  ))}
                </div>
              </div>

              {/* Unassigned pool */}
              {unassigned.length > 0 && (
                <div style={{ background:'rgba(232,160,32,.06)', border:'1px solid var(--acc-b)', borderRadius:12, padding:'10px 12px', marginBottom:12 }}>
                  <div style={{ fontSize:10, fontWeight:700, color:'var(--acc)', textTransform:'uppercase', letterSpacing:'.06em', marginBottom:8 }}>Unassigned items — tap to move</div>
                  {unassigned.map(item => (
                    <div key={item.uid} style={{ display:'flex', gap:6, marginBottom:6 }}>
                      <div style={{ flex:1, fontSize:12, color:'var(--t2)', padding:'6px 8px', background:'var(--bg3)', borderRadius:6 }}>
                        {item.qty>1?`${item.qty}× `:''}{item.name}
                        {item.comboPicks>0&&<span data-testid="split-combo-unit" style={{ color:'var(--t4)', marginLeft:6, fontSize:10 }}>Combo, {item.comboPicks} pick{item.comboPicks===1?'':'s'}, moves as one</span>}
                        <span style={{ color:'var(--t3)', marginLeft:8, fontFamily:'DM Mono,monospace' }}>{money((item.price*item.qty))}</span>
                      </div>
                      {itemPortionList.map((check,ci) => (
                        <button key={ci} onClick={()=>moveItemToCheck(item, true, ci)} style={{ padding:'4px 10px', borderRadius:6, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px solid var(--bdr2)', color:'var(--t3)', fontSize:11, fontWeight:600 }}>{ci+1}</button>
                      ))}
                    </div>
                  ))}
                </div>
              )}

              {/* Check columns */}
              <div style={{ display:'flex', gap:10, marginBottom:14 }}>
                {itemPortionList.map((check, ci) => (
                  <div key={ci} style={{ flex:1, background:'var(--bg3)', border:'1px solid var(--bdr)', borderRadius:12, overflow:'hidden' }}>
                    <div style={{ padding:'8px 10px', borderBottom:'1px solid var(--bdr)', display:'flex', justifyContent:'space-between', alignItems:'center' }}>
                      <span style={{ fontSize:11, fontWeight:700, color:'var(--t2)' }}>Check {ci+1}</span>
                      <span style={{ fontSize:12, fontWeight:700, color:'var(--acc)', fontFamily:'DM Mono,monospace' }}>{money(check.total)}</span>
                    </div>
                    <div style={{ padding:'8px 8px', minHeight:60 }}>
                      {check.items.length === 0 && <div style={{ fontSize:11, color:'var(--t4)', textAlign:'center', padding:'12px 0' }}>Empty</div>}
                      {check.items.map(item => (
                        <div key={item.uid} onClick={()=>moveItemToPool(item)} style={{ fontSize:11, color:'var(--t2)', padding:'5px 8px', background:'var(--bg2)', borderRadius:6, marginBottom:4, cursor:'pointer', display:'flex', justifyContent:'space-between' }}>
                          <span>{item.qty>1?`${item.qty}× `:''}{item.name.split(' ').slice(0,2).join(' ')}</span>
                          <span style={{ color:'var(--t3)', fontFamily:'DM Mono,monospace' }}>{money((item.price*item.qty))}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <button className="btn btn-acc btn-full" style={{ height:46 }}
                disabled={unassigned.length > 0 && itemPortionList.every(p=>p.items.length===0)}
                onClick={confirmSplit}>
                Confirm split →
              </button>
            </>
          )}

          {/* ══ CUSTOM AMOUNTS ══════════════════════════════════════ */}
          {mode==='amount' && (
            <>
              <div style={{ fontSize:13, color:'var(--t3)', marginBottom:14 }}>Total to cover: {money(total)}</div>
              {customAmounts.map((amt, i) => {
                const covered = customAmounts.slice(0,i).reduce((s,a)=>s+(parseFloat(a)||0),0);
                return (
                  <div key={i} style={{ display:'flex', alignItems:'center', gap:10, marginBottom:10 }}>
                    <div style={{ width:28, height:28, borderRadius:'50%', background:'var(--acc-d)', border:'1px solid var(--acc-b)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:12, fontWeight:700, color:'var(--acc)', flexShrink:0 }}>{i+1}</div>
                    <div style={{ position:'relative', flex:1 }}>
                      <span style={{ position:'absolute', left:10, top:'50%', transform:'translateY(-50%)', color:'var(--t3)', fontWeight:600 }}>{currencySymbol()}</span>
                      <input type="number" value={amt} onChange={e=>setCustomAmounts(a=>a.map((x,j)=>j===i?e.target.value:x))} placeholder="0.00" className="input" style={{ paddingLeft:24 }}/>
                    </div>
                    {customAmounts.length>2&&<button onClick={()=>setCustomAmounts(a=>a.filter((_,j)=>j!==i))} style={{ color:'var(--red)', background:'none', border:'none', cursor:'pointer', fontSize:18, fontFamily:'inherit' }}>×</button>}
                  </div>
                );
              })}

              {(() => {
                const covered = customAmounts.reduce((s,a)=>s+(parseFloat(a)||0),0);
                const diff = total - covered;
                return (
                  <div style={{ display:'flex', justifyContent:'space-between', fontSize:12, padding:'8px 12px', borderRadius:8, marginBottom:14, background:Math.abs(diff)<0.01?'var(--grn-d)':diff>0?'var(--red-d)':'var(--bg3)', border:`1px solid ${Math.abs(diff)<0.01?'var(--grn-b)':diff>0?'var(--red-b)':'var(--bdr)'}` }}>
                    <span style={{ color:Math.abs(diff)<0.01?'var(--grn)':diff>0?'var(--red)':'var(--t3)' }}>{Math.abs(diff)<0.01?'Fully covered':diff>0?`Short by ${money(diff)}`:`Over by ${money(Math.abs(diff))}`}</span>
                    <span style={{ color:'var(--t2)', fontFamily:'DM Mono,monospace' }}>{money(covered)} / {money(total)}</span>
                  </div>
                );
              })()}

              <div style={{ display:'flex', gap:8, marginBottom:14 }}>
                <button onClick={()=>setCustomAmounts(a=>[...a,''])} style={{ flex:1, padding:'8px', borderRadius:8, cursor:'pointer', fontFamily:'inherit', background:'var(--bg3)', border:'1px dashed var(--bdr2)', color:'var(--t3)', fontSize:12 }}>+ Add guest</button>
              </div>
              <button className="btn btn-acc btn-full" style={{ height:46 }}
                disabled={Math.abs(customAmounts.reduce((s,a)=>s+(parseFloat(a)||0),0)-total)>0.01}
                onClick={confirmSplit}>Confirm split →</button>
            </>
          )}

          {/* ══ TENDER MODE ════════════════════════════════════════ */}
          {mode==='tender' && tenderingIdx === null && (
            <>
              {allPaid && (
                <div style={{ textAlign:'center', padding:'20px 0' }}>
                  <div style={{ fontSize:52, marginBottom:12, display:'flex', justifyContent:'center', color:'var(--grn)' }}><Icon name="checkCircle" size={52} /></div>
                  <div style={{ fontSize:22, fontWeight:800, color:'var(--grn)', marginBottom:6 }}>All paid</div>
                  <div style={{ fontSize:14, color:'var(--t3)' }}>Closing check…</div>
                </div>
              )}
              {!allPaid && (
                <>
                  <div style={{ fontSize:11, fontWeight:700, color:'var(--t2)', textTransform:'uppercase', letterSpacing:'.06em', marginBottom:12 }}>
                    Tap a check to take payment
                  </div>
                  {portions.map((p, i) => (
                    <div key={p.id} onClick={()=>!p.paid&&setTenderingIdx(i)} style={{
                      display:'flex', alignItems:'center', justifyContent:'space-between',
                      padding:'14px 16px', borderRadius:14, marginBottom:8, cursor:p.paid?'default':'pointer',
                      background: p.paid?'var(--grn-d)':'var(--bg3)',
                      border:`1.5px solid ${p.paid?'var(--grn-b)':'var(--bdr)'}`,
                      transition:'all .15s',
                    }}>
                      <div style={{ display:'flex', alignItems:'center', gap:12 }}>
                        <div style={{ width:32, height:32, borderRadius:'50%', display:'flex', alignItems:'center', justifyContent:'center', background:p.paid?'var(--grn)':'var(--bg4)', fontSize:p.paid?18:14, fontWeight:700, color:p.paid?'#fff':'var(--t2)' }}>
                          {p.paid ? '✓' : i+1}
                        </div>
                        <div>
                          <div style={{ fontSize:14, fontWeight:600, color:p.paid?'var(--grn)':'var(--t1)' }}>{p.label}</div>
                          {p.paid && <div style={{ fontSize:11, color:'var(--grn)', marginTop:1, display:'flex', alignItems:'center', gap:4 }}>
                            {p.method==='card'?<><Icon name="card" size={12} />Card</>:p.method==='cash'?<><Icon name="money" size={12} />{`Cash · change ${money((p.change||0))}`}</>:p.method==='gift_card'?<><Icon name="gift" size={12} />Gift Card</>:'Paid'}
                          </div>}
                        </div>
                      </div>
                      <div style={{ textAlign:'right' }}>
                        <div style={{ fontSize:18, fontWeight:800, color:p.paid?'var(--grn)':'var(--acc)', fontFamily:'DM Mono,monospace' }}>{money(p.total)}</div>
                        {!p.paid && <div style={{ fontSize:10, color:'var(--t4)', marginTop:1 }}>tap to pay →</div>}
                      </div>
                    </div>
                  ))}
                  <div style={{ marginTop:16, display:'flex', justifyContent:'space-between', padding:'10px 16px', background:'var(--bg3)', borderRadius:10, fontSize:13, color:'var(--t3)' }}>
                    <span>Remaining</span>
                    <span style={{ fontFamily:'DM Mono,monospace', fontWeight:700, color:'var(--t1)' }}>{money(remaining)}</span>
                  </div>
                </>
              )}
            </>
          )}

          {/* ══ PORTION TENDER ════════════════════════════════════= */}
          {mode==='tender' && tenderingIdx !== null && (
            <PortionTender
              portion={portions[tenderingIdx]}
              portionNum={tenderingIdx+1}
              total={total}
              canTakeCash={canTakeCash}
              onComplete={(method, tendered, change, piId, tip, staged, leg) => handlePortionPaid(tenderingIdx, method, tendered, change, piId, tip, staged, leg)}
              onBack={() => setTenderingIdx(null)}
            />
          )}
        </div>
      </div>
    </div>
  );
}

// src/components/AgeIdScanModal.jsx
//
// 5.12.197 (Peter, 2 Dec 2026): the ID check on every alcohol sale. The POS shows this the first
// time an alcohol product goes on an order. Staff scan the barcode on the back of the driver's
// licence or state ID with the 2D scanner (it types the AAMVA text like a keyboard). The card is
// read (lib/aamva.js), the age and expiry checked against the venue's legal age and date, and the
// check saved to the Challenge ID report (first name, last initial, last 4 of the ID number, age,
// expiry, state, result). No camera. A card that will not scan can be typed in.

import { useEffect, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import { reportSave } from '../lib/saveHealth';
import { useStore } from '../store';
import { Icon } from './ServOSIcons';
import { parseAamva, looksLikeAamva, idVerdict } from '../lib/aamva';
import { checkRow, withoutNewColumns } from '../lib/ageIdGate';
import { legalDrinkingAge, isUsVenue } from '../lib/foodLaw';
import { partsToYmd, ymdText } from '../lib/aamva';
import { venueToday } from '../lib/venueDates';
import { activeWord } from '../lib/venueWords.js';   // 5.12.313: UK and US words

async function saveCheck(row) {
  let { error } = await supabase.from('challenge_21_checks').insert(row);
  // Before 20261202c has run the new columns are not there: keep the check, without them.
  if (error && /column|schema cache/i.test(error.message || '')) ({ error } = await supabase.from('challenge_21_checks').insert(withoutNewColumns(row)));
  reportSave('ID check', error || null);
  return !error;
}

export default function AgeIdScanModal({ open, itemName, opsLocationId, onPass, onRefuse }) {
  const staff = useStore((s) => s.staff);
  const [phase, setPhase] = useState('scan');          // scan | result | type
  const [card, setCard] = useState(null);
  const [verdict, setVerdict] = useState(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [typed, setTyped] = useState({ firstName: '', lastName: '', dob: '', expiry: '', licence: '' });
  const buf = useRef('');
  const timer = useRef(null);
  const legalAge = legalDrinkingAge();

  // The POS mounts this fresh for each check, so it always starts on the scan.

  const decide = async (c, method) => {
    const v = idVerdict(c, venueToday(), legalAge);
    setCard(c); setVerdict(v); setPhase('result'); setSaving(true);
    const ok = await saveCheck(checkRow({ opsLocationId, staff, card: c, verdict: v, method }));
    setSaving(false);
    if (!ok) setError('The check was NOT saved to the report. Tell a manager.');
  };

  // The 2D scanner types the barcode like a keyboard: gather the keys, and read them once it stops.
  useEffect(() => {
    if (!open || phase !== 'scan') return undefined;
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === 'Enter') buf.current += '\n';
      else if (e.key === 'Tab') buf.current += '\n';
      else if (e.key && e.key.length === 1) buf.current += e.key;
      else return;
      e.preventDefault(); e.stopPropagation();
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        const text = buf.current; buf.current = '';
        if (text.trim().length < 8) return;
        if (!looksLikeAamva(text)) { setError('That was not the ID barcode. Scan the large barcode on the back of the card.'); return; }
        const c = parseAamva(text);
        if (!c.ok) { setError(c.why); return; }
        setError('');
        decide(c, 'scanned');
      }, 250);
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); clearTimeout(timer.current); };
  }, [open, phase]);   // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const refuse = async (reason) => {
    if (phase !== 'result') {
      await saveCheck(checkRow({ opsLocationId, staff, card: null, verdict: null, method: 'none', cancelled: true, cancelReason: reason }));
    }
    onRefuse?.();
  };
  const submitTyped = () => {
    if (!typed.firstName.trim() || !typed.lastName.trim()) { setError('Type the first and last name.'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(typed.dob)) { setError('Type the date of birth.'); return; }
    setError('');
    decide({ firstName: typed.firstName.trim(), lastName: typed.lastName.trim(), dob: typed.dob, expiry: typed.expiry || null, state: null, licence: typed.licence }, 'typed');
  };

  const pass = phase === 'result' && verdict?.pass;
  const head = phase === 'result' ? (pass ? '#16a34a' : '#dc2626') : '#f59e0b';
  const inputStyle = { width: '100%', padding: '11px 12px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 15, fontFamily: 'inherit', boxSizing: 'border-box' };
  const btn = (kind) => ({ flex: 1, padding: '14px 12px', borderRadius: 10, border: kind === 'ghost' ? '1px solid var(--bdr2)' : 'none', background: kind === 'go' ? '#16a34a' : kind === 'stop' ? '#dc2626' : 'transparent', color: kind === 'ghost' ? 'var(--t1)' : '#fff', fontSize: 15, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' });

  return (
    <div role="dialog" aria-modal="true" aria-label="ID check" style={{ position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div style={{ width: '100%', maxWidth: 460, background: 'var(--bg1)', borderRadius: 16, overflow: 'hidden', boxShadow: '0 20px 60px rgba(0,0,0,.4)' }}>
        <div style={{ padding: '18px 22px', background: head, color: '#fff' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <Icon name="idCard" size={30} />
            <div>
              <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.1em', textTransform: 'uppercase' }}>ID check · Legal age {legalAge}</div>
              <div style={{ fontSize: 20, fontWeight: 900 }}>{phase === 'result' ? (pass ? 'OK to serve' : 'Do not serve') : 'Scan the ID'}</div>
            </div>
          </div>
          {itemName && <div style={{ fontSize: 13, marginTop: 8 }}>For {itemName}</div>}
        </div>

        <div style={{ padding: 22, display: 'grid', gap: 14 }}>
          {phase === 'scan' && (
            <>
              <div style={{ fontSize: 15, lineHeight: 1.5, color: 'var(--t1)' }}>Scan the barcode on the <b>back</b> of the driver's {activeWord('licence')} or ID with the scanner.</div>
              <div style={{ padding: 16, borderRadius: 10, border: '2px dashed var(--bdr2)', textAlign: 'center', color: 'var(--t3)', fontSize: 13 }} data-testid="age-id-waiting">Waiting for the scan…</div>
              {error && <div style={{ color: 'var(--red)', fontSize: 13, fontWeight: 600 }}>{error}</div>}
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" style={btn('ghost')} onClick={() => { setError(''); setPhase('type'); }}>Type it in</button>
                <button type="button" style={btn('stop')} onClick={() => refuse('No ID shown')}>No ID: refuse</button>
              </div>
            </>
          )}

          {phase === 'type' && (
            <>
              <div style={{ display: 'flex', gap: 10 }}>
                <input aria-label="First name" placeholder="First name" style={inputStyle} value={typed.firstName} onChange={(e) => setTyped({ ...typed, firstName: e.target.value })} autoFocus />
                <input aria-label="Last name" placeholder="Last name" style={inputStyle} value={typed.lastName} onChange={(e) => setTyped({ ...typed, lastName: e.target.value })} />
              </div>
              {/* 5.12.199 (Peter): a calendar went back one month a tap, so a date of birth is typed. */}
              <DateBoxes label="Date of birth" value={typed.dob} onChange={(v) => setTyped({ ...typed, dob: v })} inputStyle={inputStyle} />
              <DateBoxes label="Expiry date" value={typed.expiry} onChange={(v) => setTyped({ ...typed, expiry: v })} inputStyle={inputStyle} />
              <input aria-label="ID number" placeholder="ID number (only the last 4 are kept)" style={{ ...inputStyle, textTransform: 'uppercase' }} value={typed.licence} onChange={(e) => setTyped({ ...typed, licence: e.target.value })} />
              {error && <div style={{ color: 'var(--red)', fontSize: 13, fontWeight: 600 }}>{error}</div>}
              <div style={{ display: 'flex', gap: 10 }}>
                <button type="button" style={btn('ghost')} onClick={() => { setError(''); setPhase('scan'); }}>Back to scan</button>
                <button type="button" style={btn('go')} onClick={submitTyped}>Check</button>
              </div>
            </>
          )}

          {phase === 'result' && (
            <>
              <div style={{ fontSize: 18, fontWeight: 800, color: 'var(--t1)' }}>{card?.firstName} {card?.lastName}</div>
              <div style={{ fontSize: 15, color: pass ? 'var(--green, #16a34a)' : 'var(--red)', fontWeight: 700 }} data-testid="age-id-verdict">{verdict?.words}</div>
              <div style={{ fontSize: 13, color: 'var(--t3)' }}>Born {ymdText(card?.dob, isUsVenue())}{card?.expiry ? ` · Expires ${ymdText(card.expiry, isUsVenue())}` : ''}{card?.state ? ` · ${card.state}` : ''}</div>
              {saving && <div style={{ fontSize: 12, color: 'var(--t3)' }}>Saving to the report…</div>}
              {error && <div style={{ color: 'var(--red)', fontSize: 13, fontWeight: 600 }}>{error}</div>}
              <div style={{ display: 'flex', gap: 10 }}>
                {pass
                  ? <button type="button" style={btn('go')} onClick={() => onPass?.()}>Continue</button>
                  : <>
                      <button type="button" style={btn('ghost')} onClick={() => { setError(''); setPhase('scan'); }}>Scan another ID</button>
                      <button type="button" style={btn('stop')} onClick={() => refuse(verdict?.result || 'refused')}>Refuse sale</button>
                    </>}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// 5.12.199: a date typed in three boxes, month / day / year at a US venue and day / month / year
// elsewhere. Each box moves on by itself when full. `value` and onChange use 'YYYY-MM-DD' ('' while
// it is not a whole real date).
function DateBoxes({ label, value, onChange, inputStyle }) {
  const us = isUsVenue();
  const [parts, setParts] = useState(() => {
    const [y = '', m = '', d = ''] = String(value || '').split('-');
    return { d, m, y };
  });
  const refs = { d: useRef(null), m: useRef(null), y: useRef(null) };
  const order = us ? ['m', 'd', 'y'] : ['d', 'm', 'y'];
  const size = { d: 2, m: 2, y: 4 };
  const hint = { d: 'DD', m: 'MM', y: 'YYYY' };
  const set = (k, raw) => {
    const v = String(raw).replace(/\D/g, '').slice(0, size[k]);
    const next = { ...parts, [k]: v };
    setParts(next);
    onChange(partsToYmd(next.y, next.m, next.d) || '');
    if (v.length === size[k]) { const i = order.indexOf(k); if (i < order.length - 1) refs[order[i + 1]].current?.focus(); }
  };
  return (
    <div style={{ fontSize: 12, color: 'var(--t3)' }}>
      {label}
      <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
        {order.map((k) => (
          <input key={k} ref={refs[k]} aria-label={`${label} ${hint[k]}`} inputMode="numeric" placeholder={hint[k]}
            value={parts[k]} onChange={(e) => set(k, e.target.value)}
            style={{ ...inputStyle, width: k === 'y' ? 110 : 72, textAlign: 'center', fontSize: 18, fontWeight: 700 }} />
        ))}
      </div>
    </div>
  );
}

// The work texts box in the staff app, US venues only (Peter, 16 Dec 2026). Never checked for anyone and never
// needed: the app works the same without it. The words are in supabase/functions/_shared/staffTexts.js, which
// the Twilio campaign and www.serv-os.app/sms quote. The server decides who sees it (staff-portal/textConsent.ts).
import { useState } from 'react';
import { STAFF_TEXT_TICK, STAFF_TEXT_PRIVACY_URL, STAFF_TEXT_TERMS_URL } from '../../supabase/functions/_shared/staffTexts.js';

const glass = { padding: '14px 16px', borderRadius: 16 };
const link = { color: 'inherit', textDecoration: 'underline' };

/** The box, the number and the words. Used as it is on the set up step, the card and Me. */
export function TextsBox({ on, onChange, words, number, busy = false }) {
  return (
    <div data-staff-texts>
      <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', cursor: 'pointer' }}>
        <input type="checkbox" checked={on} disabled={busy} onChange={(e) => onChange(e.target.checked)} style={{ width: 20, height: 20, margin: 0, flexShrink: 0, accentColor: 'var(--acc)' }} />
        <span style={{ fontSize: 14.5, fontWeight: 700, lineHeight: 1.4 }}>{STAFF_TEXT_TICK} <span style={{ fontWeight: 500, color: 'var(--t3)' }}>(optional)</span></span>
      </label>
      <div style={{ fontSize: 12.5, color: 'var(--t2)', marginTop: 6, marginLeft: 30 }}>{number}</div>
      <div style={{ fontSize: 12.5, color: 'var(--t2)', lineHeight: 1.5, marginTop: 6, marginLeft: 30 }}>
        {words}{' '}
        <a href={STAFF_TEXT_PRIVACY_URL} target="_blank" rel="noreferrer" style={link}>Privacy</a>{' and '}
        <a href={STAFF_TEXT_TERMS_URL} target="_blank" rel="noreferrer" style={link}>Terms</a>.
      </div>
    </div>
  );
}

const NOT_LIVE = 'We are not sending texts yet. If you turn this on, they start when we are.';
const Err = ({ children }) => (children ? <div style={{ color: 'var(--red)', fontSize: 12, fontWeight: 600, marginTop: 8 }}>{children}</div> : null);

function useChoice(texts, call, onSaved) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const save = async (on) => {
    setBusy(true); setErr('');
    try { await call({ action: 'texts_set', on, words: texts.words, phone_end: texts.phoneEnd }); await onSaved(); return true; }
    catch (e) { setErr(e.message); try { await onSaved(); } catch { /* the words above still say why */ } return false; }   // show what is on file now, and ask again
    finally { setBusy(false); }
  };
  return { busy, err, save };
}

/** Shown once on the first screen, until they choose. */
export function TextsCard({ texts, call, onSaved }) {
  const [tick, setTick] = useState(false);
  const { busy, err, save } = useChoice(texts, call, onSaved);
  if (!texts || texts.choice !== null) return null;
  return (
    <div className="sv-glass" style={{ ...glass, marginBottom: 10 }}>
      <TextsBox on={tick} onChange={setTick} busy={busy} words={texts.words} number={`Texts would go to ${texts.phone}`} />
      {!texts.live && <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 8, marginLeft: 30 }}>{NOT_LIVE}</div>}
      <Err>{err}</Err>
      <button onClick={async () => { if (!(await save(tick))) setTick(false); }} disabled={busy} style={{ width: '100%', minHeight: 44, marginTop: 12, borderRadius: 12, border: tick ? 'none' : '1px solid var(--bdr)', background: tick ? 'var(--acc)' : 'transparent', color: tick ? '#fff' : 'var(--t2)', fontSize: 14, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit', opacity: busy ? 0.6 : 1 }}>
        {busy ? 'Saving…' : tick ? 'Turn on texts' : 'No thanks'}
      </button>
    </div>
  );
}

/** Always in Me, so they can turn it on or off. */
export function TextsSetting({ texts, call, onSaved }) {
  const { busy, err, save } = useChoice(texts, call, onSaved);
  if (!texts) return null;
  return (
    <div className="sv-glass" style={glass}>
      <TextsBox on={texts.choice === 'on'} onChange={save} busy={busy} words={texts.words} number={texts.choice === 'on' ? `Texts go to ${texts.phone}` : `Texts would go to ${texts.phone}`} />
      {!texts.live && <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 8, marginLeft: 30 }}>{texts.choice === 'on' ? 'We are not sending texts yet. They start when we are.' : NOT_LIVE}</div>}
      {texts.startTo && <div style={{ fontSize: 12.5, color: 'var(--t2)', lineHeight: 1.5, marginTop: 8, marginLeft: 30 }}>You replied STOP, so texts are off. To start again, text START to {texts.startTo} from this mobile, then check the box.</div>}
      <Err>{err}</Err>
    </div>
  );
}

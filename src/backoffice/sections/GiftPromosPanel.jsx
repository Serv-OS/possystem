// src/backoffice/sections/GiftPromosPanel.jsx (5.12.229)
//
// Back Office, Gift cards, "Promo codes and terms". Peter, 7 Dec 2026: promo codes on gift cards
// bought ONLINE (buy a $50 card, pay $40), and those cards carry their own terms.
//   * Terms: the venue's gift card terms, printed on every online card and shown before payment.
//   * Promo codes: a code, the card values it works on and the amount off each, its own terms,
//     an optional expiry for cards bought with it, and optional start and end dates.
// The rules (and the server check) are supabase/functions/_shared/giftPromo.js. Promos are never
// deleted: Remove archives one, so a purchase already paid under it can still be issued.

import { useState, useEffect } from 'react';
import { currencySymbol, getActiveCurrencyCode } from '../../lib/currency';

const S = {
  card:    { background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 12, padding: 18, marginBottom: 14, boxShadow: 'var(--sh)' },
  h:       { fontSize: 15, fontWeight: 800, color: 'var(--t1)', marginBottom: 4 },
  sub:     { fontSize: 12, color: 'var(--t4)', marginBottom: 14, lineHeight: 1.5 },
  label:   { fontSize: 11, fontWeight: 700, color: 'var(--t3)', marginBottom: 6, display: 'block', textTransform: 'uppercase', letterSpacing: '.06em' },
  input:   { width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' },
  btn:     { padding: '8px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' },
  btnPrim: { background: 'var(--acc)', color: '#0b0c10' },
  btnGhost:{ background: 'transparent', color: 'var(--t2)', border: '1px solid var(--bdr2)' },
  btnDan:  { background: 'transparent', color: 'var(--red)', border: '1px solid var(--red-b)' },
  errorBox:{ padding: 12, background: 'var(--red-d)', color: 'var(--red)', borderRadius: 8, marginBottom: 14, fontSize: 13, border: '1px solid var(--red-b)' },
  okBox:   { padding: 12, background: 'var(--grn-d)', color: 'var(--grn)', borderRadius: 8, marginBottom: 14, fontSize: 13 },
};

const toMajor = (minor) => (minor == null || minor === '' ? '' : String(Math.round(Number(minor)) / 100));
const toMinor = (major) => Math.round(parseFloat(major) * 100);

function blankPromo() {
  return { code: '', active: true, tiers: [{ value: '', off: '' }], terms: '', expiry_months: '', starts_on: '', ends_on: '' };
}

/** Config promo (minor units) to form promo (major units, strings). */
function toForm(p) {
  return {
    code: p.code || '',
    active: p.active !== false,
    tiers: (p.tiers || []).map((t) => ({ value: toMajor(t.value_minor), off: toMajor(t.off_minor) })),
    terms: p.terms || '',
    expiry_months: p.expiry_months ? String(p.expiry_months) : '',
    starts_on: p.starts_on || '',
    ends_on: p.ends_on || '',
  };
}

function fromForm(f) {
  return {
    code: f.code,
    active: f.active,
    tiers: f.tiers.filter((t) => t.value !== '' || t.off !== '').map((t) => ({ value_minor: toMinor(t.value), off_minor: toMinor(t.off) })),
    terms: f.terms,
    expiry_months: f.expiry_months === '' ? null : Number(f.expiry_months),
    starts_on: f.starts_on || null,
    ends_on: f.ends_on || null,
  };
}

export default function GiftPromosPanel({ brandConfig, onConfigUpdate, callGift }) {
  const sym = currencySymbol(brandConfig?.currency || getActiveCurrencyCode());
  const [terms, setTerms] = useState('');
  const [promos, setPromos] = useState([]);
  const [saving, setSaving] = useState('');
  const [msg, setMsg] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!brandConfig) return;
    setTerms(brandConfig.terms || '');
    setPromos((Array.isArray(brandConfig.promos) ? brandConfig.promos : []).filter((p) => !p.archived).map(toForm));
  }, [brandConfig]);

  if (!brandConfig) {
    return <div style={S.card}><div style={S.sub}>Turn gift cards on first using the switch above.</div></div>;
  }

  const done = (text, config) => {
    if (config) onConfigUpdate(config);
    setMsg(text); setError(null);
    setTimeout(() => setMsg(null), 3000);
  };

  const saveTerms = async () => {
    setSaving('terms'); setError(null);
    try { const r = await callGift('gift-config', { action: 'terms', terms }); done('Terms saved.', r.config); }
    catch (e) { setError(e.message); }
    finally { setSaving(''); }
  };

  const savePromos = async (list = promos) => {
    setSaving('promos'); setError(null);
    try {
      for (const f of list) {
        for (const t of f.tiers) {
          if ((t.value === '') !== (t.off === '')) throw new Error(`${f.code || 'A promo'}: fill in both the card value and the amount off.`);
        }
      }
      const r = await callGift('gift-config', { action: 'promos', promos: list.map(fromForm) });
      done('Promo codes saved.', r.config);
    } catch (e) { setError(e.message); }
    finally { setSaving(''); }
  };

  const set = (i, patch) => setPromos((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const setTier = (i, k, patch) => setPromos((ps) => ps.map((p, j) => (j === i ? { ...p, tiers: p.tiers.map((t, n) => (n === k ? { ...t, ...patch } : t)) } : p)));

  const giftUrlHint = 'Customers type the code on your online gift card page. You can also share a link that fills it in: add ?promo=CODE to your gift card page address.';

  return (
    <div>
      {error && <div style={S.errorBox}>{error}</div>}
      {msg && <div style={S.okBox}>{msg}</div>}

      {/* ── Terms ─────────────────────────────────────────────── */}
      <div style={S.card}>
        <div style={S.h}>Gift card terms and conditions</div>
        <div style={S.sub}>
          Shown on your online gift card page before payment, and printed on the gift card email.
          A promo code's own terms are shown above these.
        </div>
        <textarea value={terms} onChange={(e) => setTerms(e.target.value)} rows={6} maxLength={4000}
          placeholder="e.g. Gift cards can be used at any of our venues. No cash alternative. Lost cards cannot be replaced."
          style={{ ...S.input, resize: 'vertical', lineHeight: 1.5 }} />
        <div style={{ marginTop: 10 }}>
          <button onClick={saveTerms} disabled={saving === 'terms'} style={{ ...S.btn, ...S.btnPrim }}>
            {saving === 'terms' ? 'Saving...' : 'Save terms'}
          </button>
        </div>
      </div>

      {/* ── Promo codes ───────────────────────────────────────── */}
      <div style={S.card}>
        <div style={S.h}>Promo codes (online only)</div>
        <div style={S.sub}>
          A code lowers what the customer pays. The card is still worth its full value.
          Each code works on the card values you list below only. {giftUrlHint}
        </div>

        {promos.length === 0 && (
          <div style={{ padding: 16, textAlign: 'center', color: 'var(--t3)', fontSize: 13, background: 'var(--bg2)', borderRadius: 8, border: '1px dashed var(--bdr)', marginBottom: 12 }}>
            No promo codes yet.
          </div>
        )}

        {promos.map((p, i) => (
          <div key={i} style={{ border: '1px solid var(--bdr)', borderRadius: 10, padding: 14, marginBottom: 12, background: 'var(--bg2)' }}>
            <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
              <div style={{ flex: '1 1 180px' }}>
                <label style={S.label}>Code</label>
                <input value={p.code} onChange={(e) => set(i, { code: e.target.value.toUpperCase().replace(/\s/g, '') })}
                  placeholder="XMAS" maxLength={32} style={{ ...S.input, fontFamily: 'var(--font-mono, monospace)', letterSpacing: '.08em' }} />
              </div>
              <div>
                <label style={S.label}>Status</label>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button onClick={() => set(i, { active: true })} style={{ ...S.btn, fontSize: 12, ...(p.active ? S.btnPrim : S.btnGhost) }}>On</button>
                  <button onClick={() => set(i, { active: false })} style={{ ...S.btn, fontSize: 12, ...(!p.active ? S.btnPrim : S.btnGhost) }}>Off</button>
                </div>
              </div>
            </div>

            <label style={S.label}>Card values and amount off</label>
            <table style={{ borderCollapse: 'collapse', marginBottom: 8, fontSize: 13 }}>
              <thead>
                <tr>
                  {['Card value', 'Amount off', 'Customer pays', 'Discount', ''].map((h) => (
                    <th key={h} style={{ textAlign: 'left', padding: '4px 8px 4px 0', fontSize: 10, fontWeight: 700, color: 'var(--t4)', textTransform: 'uppercase', letterSpacing: '.06em' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {p.tiers.map((t, k) => {
                  const v = parseFloat(t.value); const o = parseFloat(t.off);
                  const ok = v > 0 && o > 0 && o < v;
                  return (
                    <tr key={k}>
                      <td style={{ padding: '3px 8px 3px 0' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>{sym}
                          <input type="number" min="0" step="0.01" value={t.value} onChange={(e) => setTier(i, k, { value: e.target.value })} style={{ ...S.input, width: 90 }} />
                        </div>
                      </td>
                      <td style={{ padding: '3px 8px 3px 0' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>{sym}
                          <input type="number" min="0" step="0.01" value={t.off} onChange={(e) => setTier(i, k, { off: e.target.value })} style={{ ...S.input, width: 90 }} />
                        </div>
                      </td>
                      <td style={{ padding: '3px 8px 3px 0', fontWeight: 700, color: 'var(--t1)', fontVariantNumeric: 'tabular-nums' }}>{ok ? `${sym}${(v - o).toFixed(2)}` : ''}</td>
                      <td style={{ padding: '3px 8px 3px 0', color: 'var(--t3)', fontVariantNumeric: 'tabular-nums' }}>{ok ? `${Math.round((o / v) * 100)}%` : ''}</td>
                      <td>
                        {p.tiers.length > 1 && (
                          <button onClick={() => set(i, { tiers: p.tiers.filter((_, n) => n !== k) })} style={{ ...S.btn, ...S.btnGhost, fontSize: 11, padding: '4px 8px' }}>Remove</button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <button onClick={() => set(i, { tiers: [...p.tiers, { value: '', off: '' }] })} style={{ ...S.btn, ...S.btnGhost, fontSize: 12, marginBottom: 14 }}>
              + Add a card value
            </button>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 12, marginBottom: 12 }}>
              <div>
                <label style={S.label}>Starts (optional)</label>
                <input type="date" value={p.starts_on} onChange={(e) => set(i, { starts_on: e.target.value })} style={S.input} />
              </div>
              <div>
                <label style={S.label}>Ends (optional)</label>
                <input type="date" value={p.ends_on} onChange={(e) => set(i, { ends_on: e.target.value })} style={S.input} />
              </div>
              <div>
                <label style={S.label}>Cards expire after</label>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                  <input type="number" min="1" max="120" value={p.expiry_months} onChange={(e) => set(i, { expiry_months: e.target.value })}
                    placeholder="Default" style={{ ...S.input, width: 90 }} />
                  <span style={{ fontSize: 12, color: 'var(--t3)' }}>months</span>
                </div>
              </div>
            </div>

            <label style={S.label}>Terms for cards bought with this code</label>
            <textarea value={p.terms} onChange={(e) => set(i, { terms: e.target.value })} rows={4} maxLength={4000}
              placeholder="e.g. Promotional gift card. Not valid with any other offer. Cannot be exchanged for cash."
              style={{ ...S.input, resize: 'vertical', lineHeight: 1.5, marginBottom: 10 }} />

            <button onClick={() => { if (window.confirm(`Remove ${p.code || 'this promo'}? Cards already bought with it keep working.`)) { const next = promos.filter((_, j) => j !== i); setPromos(next); savePromos(next); } }}
              style={{ ...S.btn, ...S.btnDan, fontSize: 12 }}>
              Remove code
            </button>
          </div>
        ))}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button onClick={() => setPromos((ps) => [...ps, blankPromo()])} style={{ ...S.btn, ...S.btnGhost }}>+ Add promo code</button>
          <button onClick={() => savePromos()} disabled={saving === 'promos'} style={{ ...S.btn, ...S.btnPrim }}>
            {saving === 'promos' ? 'Saving...' : 'Save promo codes'}
          </button>
        </div>
      </div>
    </div>
  );
}

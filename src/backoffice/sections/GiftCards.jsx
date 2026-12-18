// src/backoffice/sections/GiftCards.jsx
// v5.5.206 — Back office gift card management.
// Full management surface: enable toggle, branding editor, customer URLs,
// issue, lookup, void, bulk create, import, purchase history, settings.

import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { supabase, platformSupabase, getLocationId, getActiveLocationSync } from '../../lib/supabase';

const FUNCTIONS_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;
import { CUSTOMER_ROOT, customerUrl } from '../../lib/env';
import { currencySymbol, getActiveCurrencyCode } from '../../lib/currency';
import { activeCountry } from '../../lib/regionPack';
import GiftPromosPanel from './GiftPromosPanel';
import { qrSvg } from '../../lib/qrSvg';   // 5.12.321: the voucher's QR code
import { activeText, activeWord } from '../../lib/venueWords.js';   // 5.12.314: UK and US words
const ASSET_BUCKET = 'receipt-assets';

const BLANK_BRANDING = {
  logo_url: '',
  hero_url: '',
  accent_color: '#E8743C',
  background:   '#0e0e10',
  foreground:   '#ffffff',
};

const S = {
  page:    { padding: '32px 40px', maxWidth: 1080 },
  h1:      { fontSize: 22, fontWeight: 800, color: 'var(--t1)', margin: 0, marginBottom: 4, letterSpacing: '-.01em' },
  sub:     { fontSize: 13, color: 'var(--t3)', marginBottom: 28, maxWidth: 720, lineHeight: 1.5 },
  card:    { background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 12, padding: 18, marginBottom: 14, boxShadow: 'var(--sh)' },
  label:   { fontSize: 11, fontWeight: 700, color: 'var(--t3)', marginBottom: 6, display: 'block', textTransform: 'uppercase', letterSpacing: '.06em' },
  input:   { width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' },
  inputMono: { fontFamily: 'var(--font-mono, monospace)', letterSpacing: '0.12em' },
  btn:     { padding: '8px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' },
  btnPrim: { background: 'var(--acc)', color: '#0b0c10' },
  btnGhost:{ background: 'transparent', color: 'var(--t2)', border: '1px solid var(--bdr2)' },
  btnDan:  { background: 'transparent', color: 'var(--red)', border: '1px solid var(--red-b)' },
  errorBox:{ padding: 12, background: 'var(--red-d)', color: 'var(--red)', borderRadius: 8, marginBottom: 14, fontSize: 13, border: '1px solid var(--red-b)' },
  successBox:{ padding: 12, background: 'var(--grn-d)', color: 'var(--grn)', borderRadius: 8, marginBottom: 14, fontSize: 13, border: '1px solid var(--grn-b, var(--grn))' },
  pill:    { fontSize: 11, padding: '2px 8px', borderRadius: 99, fontWeight: 700, border: '1px solid var(--bdr)', textTransform: 'uppercase', letterSpacing: '.05em' },
  link:    { background: 'none', border: 'none', cursor: 'pointer', color: 'var(--acc)', fontWeight: 700, fontSize: 13, padding: 0, textDecoration: 'underline' },
};

// ── Helper: call edge function ──────────────────────────────────────────
// v5.5.207: automatically injects location_id into every request body so
// edge functions can reliably resolve the correct company via location,
// avoiding the cross-DB UUID mismatch in user_company_roles.
async function callGift(endpoint, body) {
  const { data: session } = await supabase.auth.getSession();
  const token = session?.session?.access_token;
  if (!token) throw new Error('Not authenticated');
  const locationId = getActiveLocationSync();
  const res = await fetch(`${FUNCTIONS_URL}/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...body, location_id: body?.location_id || locationId }),
  });
  const j = await res.json();
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

// ── Asset upload ────────────────────────────────────────────────────────
async function uploadGiftAsset(file, locationId, kind) {
  const ext = (file.name.split('.').pop() || 'png').toLowerCase();
  const path = `locations/${locationId}/gift/${kind}.${ext}`;
  const { error: upErr } = await supabase.storage
    .from(ASSET_BUCKET)
    .upload(path, file, { upsert: true, contentType: file.type });
  if (upErr) throw upErr;
  const { data: urlData } = supabase.storage.from(ASSET_BUCKET).getPublicUrl(path);
  return `${urlData.publicUrl}?t=${Date.now()}`;
}

// ── Currency formatter ──────────────────────────────────────────────────
// 5.12.57: the card's own currency's symbol (euro cards read as pounds before); no currency = the venue's.
function fmtMoney(minor, currency) {
  const amt = (minor || 0) / 100;
  return `${currencySymbol(currency || getActiveCurrencyCode())}${amt.toFixed(2)}`;
}

// ── Voucher PDF generator ──────────────────────────────────────────────
// Opens a styled print-ready voucher in a new window. User can print or
// save as PDF via the browser's native print dialog.
// v5.5.208: accepts branding colours (accentColor, bgColor, fgColor) and
// uses them in the gradient, amount colour, and code styling.
function openVoucher({ code, amount, currency, recipientName, businessName, expiresAt, note, logoUrl, accentColor, bgColor, fgColor }) {
  const formattedCode = code.replace(/\s/g, '').match(/.{1,4}/g)?.join(' ') || code;
  // 5.12.321: the voucher carries a QR code of the card, so the POS scanner reads it.
  const qrCodeOnly = String(code || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const amtDisplay = fmtMoney(amount, currency);
  const expiryLine = expiresAt ? `Valid until ${new Date(expiresAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}` : 'No expiry date';
  const recipientLine = recipientName ? `<div style="font-size:16px;color:#666;margin-top:12px;">For: <strong style="color:#333">${recipientName}</strong></div>` : '';
  const noteLine = note ? `<div style="font-size:13px;color:#888;margin-top:10px;font-style:italic;">"${note}"</div>` : '';
  const logoLine = logoUrl ? `<img src="${logoUrl}" alt="" style="width:56px;height:56px;border-radius:12px;object-fit:cover;margin-bottom:10px;" crossorigin="anonymous"/>` : '';
  // Branding: derive gradient from bgColor, or fall back to dark navy
  const topBg = bgColor || '#1a1a2e';
  const topFg = fgColor || '#ffffff';
  const accent = accentColor || '#E8743C';
  // Darken the bg slightly for gradient end
  const gradEnd = darkenHex(topBg, 0.15);
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Gift Card Voucher</title>
<style>
@media print { body { -webkit-print-color-adjust: exact; print-color-adjust: exact; } @page { margin: 0; size: A5 landscape; } }
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font-family: system-ui, -apple-system, 'Segoe UI', sans-serif; background: #f0f0f0; display: flex; justify-content: center; align-items: center; min-height: 100vh; padding: 20px; }
.voucher { width: 600px; background: #fff; border-radius: 20px; overflow: hidden; box-shadow: 0 4px 30px rgba(0,0,0,0.12); }
.top { background: linear-gradient(135deg, ${topBg} 0%, ${gradEnd} 100%); color: ${topFg}; padding: 28px 40px 24px; text-align: center; }
.top h1 { font-size: 20px; font-weight: 800; letter-spacing: -0.01em; margin-bottom: 4px; }
.top .gift-label { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.12em; opacity: 0.5; }
.amount { font-size: 46px; font-weight: 900; color: ${accent}; margin: 10px 0 0; letter-spacing: -0.02em; }
.bottom { padding: 24px 40px 28px; text-align: center; }
.code-label { font-size: 10px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.15em; color: #999; margin-bottom: 8px; }
.code { font-size: 26px; font-weight: 800; font-family: 'SF Mono', 'Fira Code', 'Consolas', monospace; letter-spacing: 0.18em; color: ${topBg}; background: #f5f5f5; border: 2px dashed ${accent}40; border-radius: 12px; padding: 14px 18px; display: inline-block; }
.expiry { font-size: 11px; color: #999; margin-top: 14px; }
.footer { font-size: 10px; color: #bbb; margin-top: 12px; padding-top: 12px; border-top: 1px solid #eee; }
</style></head><body>
<div class="voucher">
  <div class="top">
    ${logoLine}
    <div class="gift-label">Gift Card</div>
    <h1>${businessName || 'Gift Card'}</h1>
    <div class="amount">${amtDisplay}</div>
  </div>
  <div class="bottom">
    <div class="code-label">Your gift card code</div>
    <div class="code">${formattedCode}</div>
    ${qrCodeOnly.length === 16 ? `<div style="margin-top:12px;">${qrSvg(qrCodeOnly, 110)}</div>` : ''}
    ${recipientLine}
    ${noteLine}
    <div class="expiry">${expiryLine}</div>
    <div class="footer">Present this code at the POS or enter it online to redeem. This card cannot be exchanged for cash.</div>
  </div>
</div>
<script>window.onafterprint=()=>window.close();setTimeout(()=>window.print(),400);</script>
</body></html>`;
  const w = window.open('', '_blank', 'width=700,height=600');
  if (w) { w.document.write(html); w.document.close(); }
}

/** Darken a hex colour by a factor (0-1). Used by voucher gradient. */
function darkenHex(hex, amount) {
  try {
    const h = hex.replace('#', '');
    const r = Math.round(parseInt(h.slice(0,2),16) * (1 - amount));
    const g = Math.round(parseInt(h.slice(2,4),16) * (1 - amount));
    const b = Math.round(parseInt(h.slice(4,6),16) * (1 - amount));
    return `#${r.toString(16).padStart(2,'0')}${g.toString(16).padStart(2,'0')}${b.toString(16).padStart(2,'0')}`;
  } catch { return hex; }
}

export default function GiftCards() {
  const [tab, setTab] = useState('overview'); // overview | issue | bulk | import | lookup | history | purchases | settings
  const [loading, setLoading] = useState(true);
  const [locationRow, setLocationRow] = useState(null);
  const [opsLocId, setOpsLocId] = useState(null);
  const [brandConfig, setBrandConfig] = useState(null);
  const [enabling, setEnabling] = useState(false);
  const [enableError, setEnableError] = useState('');

  // Load location + gift_brand_config on mount
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        if (!platformSupabase) { setLoading(false); return; }
        const locId = await getLocationId().catch(() => null);
        if (alive) setOpsLocId(locId);
        let loc = null;
        if (locId) {
          const { data } = await platformSupabase.from('locations')
            .select('id, name, online_slug, online_enabled, company_id, online_branding')
            .eq('ops_location_id', locId).maybeSingle();
          loc = data;
          if (!loc) {
            const { data: r2 } = await platformSupabase.from('locations')
              .select('id, name, online_slug, online_enabled, company_id, online_branding')
              .eq('id', locId).maybeSingle();
            loc = r2;
          }
        }
        // v5.5.210: Fetch company name for voucher — gift cards are org-level
        if (loc?.company_id) {
          try {
            const { data: co } = await platformSupabase
              .from('companies').select('name')
              .eq('id', loc.company_id).maybeSingle();
            if (co?.name) loc.company_name = co.name;
          } catch { /* not critical */ }
        }
        if (alive) setLocationRow(loc);

        // Load gift brand config via edge function (bypasses Platform DB RLS)
        if (loc?.company_id) {
          try {
            const cfgRes = await callGift('gift-config', { action: 'get' });
            if (alive) setBrandConfig(cfgRes.config || null);
          } catch {
            // Fallback to direct query for backwards compat
            const { data: cfg } = await platformSupabase.from('gift_brand_config')
              .select('*').eq('company_id', loc.company_id).maybeSingle();
            if (alive) setBrandConfig(cfg);
          }
        }
      } catch (e) {
        console.error('[GiftCards] load:', e);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  // Toggle enabled — via edge function to bypass Platform DB RLS
  const toggleEnabled = async () => {
    if (!locationRow?.company_id) return;
    setEnabling(true);
    setEnableError('');
    try {
      const newVal = !brandConfig?.enabled;
      const res = await callGift('gift-config', { action: newVal ? 'enable' : 'disable' });
      setBrandConfig(res.config);
    } catch (e) {
      setEnableError(e?.message || 'Failed to toggle');
    } finally {
      setEnabling(false);
    }
  };

  const slug = locationRow?.online_slug;
  const giftEnabled = !!brandConfig?.enabled;

  // Customer-facing URLs
  const previewPurchase = customerUrl(slug, '/gift') || null;
  const previewBalance  = customerUrl(slug, '/gift/balance') || null;
  const prodPurchase    = previewPurchase;
  const prodBalance     = previewBalance;

  if (loading) return <div style={{ padding: 40, color: 'var(--t4)', fontSize: 13 }}>Loading...</div>;

  return (
    <div style={S.page}>
      <h1 style={S.h1}>{String.fromCodePoint(0x1F381)} Gift Cards</h1>
      <div style={S.sub}>
        Issue, look up, and manage gift cards. Customers can purchase gift cards online through the customer-facing page.
      </div>

      {/* ── Status + Customer URLs card ──────────────────────────────── */}
      <div style={S.card}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <div>
            <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--t1)', marginBottom: 2 }}>
              Gift card purchasing
            </div>
            <div style={{ fontSize: 12, color: 'var(--t4)' }}>
              {giftEnabled
                ? 'Customers can buy gift cards online'
                : 'Disabled — toggle on to let customers purchase gift cards online'}
            </div>
          </div>
          <button
            onClick={toggleEnabled}
            disabled={enabling || !locationRow}
            style={{
              width: 48, height: 26, borderRadius: 13, border: 'none', cursor: 'pointer',
              background: giftEnabled ? 'var(--grn)' : 'var(--bdr2)',
              position: 'relative', transition: 'background .2s', flexShrink: 0,
            }}
          >
            <div style={{
              width: 20, height: 20, borderRadius: 10, background: '#fff',
              position: 'absolute', top: 3,
              left: giftEnabled ? 25 : 3,
              transition: 'left .2s',
            }}/>
          </button>
        </div>

        {enableError && <div style={{ ...S.errorBox, marginBottom: 10 }}>{enableError}</div>}

        {/* Customer-facing URLs */}
        {slug ? (
          <div style={{ padding: '14px 16px', background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--bdr)' }}>
            <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 10 }}>
              Customer links
            </div>
            <UrlRow label="Purchase page" liveUrl={prodPurchase} previewUrl={previewPurchase} enabled={giftEnabled}/>
            <UrlRow label="Balance check" liveUrl={prodBalance} previewUrl={previewBalance} enabled={true}/>
          </div>
        ) : (
          <div style={{ padding: '12px 14px', borderRadius: 10, background: 'var(--acc-d)', border: '1px solid var(--acc-b)', color: 'var(--acc)', fontSize: 12, lineHeight: 1.6 }}>
            {String.fromCodePoint(0x2139)} No slug set yet. Set one in Location Settings to enable customer-facing gift card URLs.
          </div>
        )}

        {/* Config summary */}
        {brandConfig && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 10, marginTop: 14, fontSize: 12 }}>
            <ConfigStat label="Min value" value={fmtMoney(brandConfig.min_card_value_minor)} />
            <ConfigStat label="Max value" value={fmtMoney(brandConfig.max_card_value_minor)} />
            <ConfigStat label="Expiry" value={brandConfig.default_expiry_months ? `${brandConfig.default_expiry_months} months` : 'Never'} />
            <ConfigStat label="Currency" value={(brandConfig.currency || 'gbp').toUpperCase()} />
          </div>
        )}
      </div>

      {/* Tab bar */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 20, borderBottom: '2px solid var(--bdr)', paddingBottom: 0, flexWrap: 'wrap' }}>
        {[
          { id: 'issue', label: 'Issue card' },
          { id: 'bulk', label: 'Bulk create' },
          { id: 'import', label: 'Import' },
          { id: 'lookup', label: 'Look up' },
          { id: 'history', label: 'All cards' },
          { id: 'purchases', label: 'Online purchases' },
          { id: 'balances', label: 'Balances for your accountant' },
          { id: 'branding', label: 'Branding' },
          { id: 'promos', label: 'Promo codes and terms' },
          { id: 'settings', label: 'Settings' },
        ].map(t => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            style={{
              ...S.btn,
              background: tab === t.id ? 'var(--acc)' : 'transparent',
              color: tab === t.id ? '#0b0c10' : 'var(--t3)',
              borderRadius: '8px 8px 0 0',
              padding: '8px 14px',
              borderBottom: tab === t.id ? '2px solid var(--acc)' : '2px solid transparent',
              marginBottom: -2, fontSize: 12,
            }}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'issue' && <IssuePanel businessName={locationRow?.company_name || locationRow?.name} brandConfig={brandConfig} />}
      {tab === 'bulk' && <BulkCreatePanel config={brandConfig} />}
      {tab === 'import' && <ImportPanel />}
      {tab === 'lookup' && <LookupPanel />}
      {tab === 'history' && <RecentCardsPanel businessName={locationRow?.company_name || locationRow?.name} brandConfig={brandConfig} />}
      {tab === 'balances' && <BalancesPanel />}
      {tab === 'purchases' && <PurchasesPanel companyId={locationRow?.company_id} businessName={locationRow?.company_name || locationRow?.name} brandConfig={brandConfig} />}
      {tab === 'branding' && <BrandingPanel locationRow={locationRow} opsLocId={opsLocId} brandConfig={brandConfig} onConfigUpdate={setBrandConfig} />}
      {tab === 'settings' && <SettingsPanel brandConfig={brandConfig} companyId={locationRow?.company_id} onConfigUpdate={setBrandConfig} />}
      {tab === 'promos' && <GiftPromosPanel brandConfig={brandConfig} onConfigUpdate={setBrandConfig} callGift={callGift} />}
    </div>
  );
}

// ── Config stat cell ──────────────────────────────────────────────────
function ConfigStat({ label, value }) {
  return (
    <div style={{ padding: '8px 10px', background: 'var(--bg2)', borderRadius: 8, border: '1px solid var(--bdr)' }}>
      <div style={{ fontSize: 10, fontWeight: 700, color: 'var(--t4)', textTransform: 'uppercase', marginBottom: 2 }}>{label}</div>
      <div style={{ fontWeight: 700, color: 'var(--t1)', fontSize: 12 }}>{value}</div>
    </div>
  );
}

// ── URL row component ──────────────────────────────────────────────────
function UrlRow({ label, liveUrl, previewUrl, enabled }) {
  const [copied, setCopied] = useState(false);
  const copy = (url) => {
    navigator.clipboard?.writeText(url);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
      <div style={{ width: 8, height: 8, borderRadius: 4, flexShrink: 0, background: enabled ? 'var(--grn)' : 'var(--t4)' }}/>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--t2)' }}>{label}</div>
        <div style={{ fontSize: 11, color: 'var(--t4)', fontFamily: 'var(--font-mono)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{liveUrl}</div>
      </div>
      {previewUrl && (
        <a href={previewUrl} target="_blank" rel="noopener" style={{
          padding: '4px 10px', borderRadius: 6, fontSize: 11, fontWeight: 700,
          background: 'var(--acc-d)', border: '1px solid var(--acc-b)', color: 'var(--acc)',
          textDecoration: 'none', whiteSpace: 'nowrap',
        }}>
          Preview {String.fromCodePoint(0x2197)}
        </a>
      )}
      {liveUrl && (
        <button onClick={() => copy(liveUrl)} style={{ ...S.btn, padding: '4px 10px', fontSize: 11, ...S.btnGhost, whiteSpace: 'nowrap' }}>
          {copied ? String.fromCodePoint(0x2713) + ' Copied' : 'Copy'}
        </button>
      )}
    </div>
  );
}

// ─── Issue Panel ────────────────────────────────────────────────────────
function IssuePanel({ businessName, brandConfig }) {
  const [amount, setAmount] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [recipientEmail, setRecipientEmail] = useState('');
  const [recipientPhone, setRecipientPhone] = useState('');
  const [note, setNote] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [issuing, setIssuing] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  const handleIssue = async () => {
    setError(null); setResult(null); setIssuing(true);
    try {
      const amountMinor = Math.round(parseFloat(amount) * 100);
      if (!Number.isFinite(amountMinor) || amountMinor <= 0) throw new Error('Enter a valid amount');
      const res = await callGift('gift-issue', {
        amount: amountMinor,
        recipient_name: recipientName || undefined,
        recipient_email: recipientEmail || undefined,
        recipient_phone: recipientPhone || undefined,
        note: note || undefined,
        expires_at: expiresAt || undefined,
      });
      // Stash recipient info on result before clearing form
      res._recipientName = recipientName;
      res._note = note;
      setResult(res);
      setAmount(''); setRecipientName(''); setRecipientEmail(''); setRecipientPhone(''); setNote(''); setExpiresAt('');
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setIssuing(false);
    }
  };

  return (
    <div style={S.card}>
      <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--t1)', marginBottom: 14 }}>Issue a new gift card</div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
        <div>
          <label style={S.label}>Amount (e.g. 25.00)</label>
          <input type="number" value={amount} onChange={e => setAmount(e.target.value)} placeholder="25.00" step="0.01" min="0" style={S.input}/>
        </div>
        <div>
          <label style={S.label}>Recipient name (optional)</label>
          <input type="text" value={recipientName} onChange={e => setRecipientName(e.target.value)} placeholder="Jane Smith" style={S.input}/>
        </div>
        <div>
          <label style={S.label}>Recipient email (optional)</label>
          <input type="email" value={recipientEmail} onChange={e => setRecipientEmail(e.target.value)} placeholder="jane@example.com" style={S.input}/>
        </div>
        <div>
          <label style={S.label}>Recipient phone (optional)</label>
          <input type="tel" value={recipientPhone} onChange={e => setRecipientPhone(e.target.value)} placeholder={activeCountry() === 'US' ? '+1 801 555 1234' : '+44 7700 900000'} style={S.input}/>
        </div>
        <div>
          <label style={S.label}>Expiry date (optional)</label>
          <input type="date" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} style={S.input}/>
          <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 4 }}>Leave blank to use default from settings</div>
        </div>
        <div>
          <label style={S.label}>Note (optional)</label>
          <input type="text" value={note} onChange={e => setNote(e.target.value)} placeholder="Happy birthday, etc." style={S.input}/>
        </div>
      </div>

      {error && <div style={{ ...S.errorBox, marginTop: 14 }}>{error}</div>}

      {result && (
        <div style={{ ...S.successBox, marginTop: 14 }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>Card issued successfully</div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8, fontSize: 13 }}>
            <div><strong>Code:</strong> <span style={{ fontFamily: 'var(--font-mono)', letterSpacing: '0.1em', fontSize: 15, fontWeight: 800 }}>{result.code}</span></div>
            <div><strong>Balance:</strong> {fmtMoney(result.balance, result.currency)}</div>
            <div><strong>Last 4:</strong> {result.code_last4}</div>
            <div><strong>Expires:</strong> {result.expires_at ? new Date(result.expires_at).toLocaleDateString() : 'Never'}</div>
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button onClick={() => openVoucher({
              code: result.code,
              amount: result.balance,
              currency: result.currency,
              recipientName: result._recipientName,
              businessName,
              expiresAt: result.expires_at,
              note: result._note,
              logoUrl: brandConfig?.branding?.logo_url,
              accentColor: brandConfig?.branding?.accent_color,
              bgColor: brandConfig?.branding?.background,
              fgColor: brandConfig?.branding?.foreground,
            })} style={{ ...S.btn, ...S.btnPrim }}>
              {String.fromCodePoint(0x1F4E4)} Download voucher
            </button>
            <button onClick={() => { navigator.clipboard?.writeText(result.code); }} style={{ ...S.btn, ...S.btnGhost }}>
              {String.fromCodePoint(0x1F4CB)} Copy code
            </button>
          </div>
          <div style={{ marginTop: 10, padding: 10, background: 'rgba(0,0,0,0.1)', borderRadius: 6, fontSize: 12, lineHeight: 1.5, color: 'var(--t1)' }}>
            {String.fromCodePoint(0x26A0)} Write down or copy this code now. It cannot be displayed again after leaving this screen.
          </div>
        </div>
      )}

      <div style={{ marginTop: 16 }}>
        <button onClick={handleIssue} disabled={issuing || !amount} style={{ ...S.btn, ...S.btnPrim }}>
          {issuing ? 'Issuing...' : 'Issue gift card'}
        </button>
      </div>
    </div>
  );
}

// ─── Bulk Create Panel ─────────────────────────────────────────────────
function BulkCreatePanel({ config }) {
  const [amount, setAmount] = useState('');
  const [quantity, setQuantity] = useState('10');
  const [batchName, setBatchName] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  // 29 Oct 2026 (Drop C): blank cards for the till. £0 and inactive until a sale at the till loads them.
  const [blank, setBlank] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  const handleCreate = async () => {
    setError(null); setResult(null); setCreating(true);
    try {
      const amountMinor = blank ? 0 : Math.round(parseFloat(amount) * 100);
      if (!blank && (!Number.isFinite(amountMinor) || amountMinor <= 0)) throw new Error('Enter a valid amount');
      const qty = parseInt(quantity, 10);
      if (!qty || qty < 1 || qty > 500) throw new Error('Quantity must be 1-500');
      if (!batchName.trim()) throw new Error('Enter a batch name');

      // v5.11.120: the function makes at most 20 cards a call (each code is slow hashed on purpose);
      // keep calling with the same batch id until nothing remains, then show the whole batch.
      let left = qty, batchId = null, res = null; const cards = []; const errs = [];
      while (left > 0) {
        res = await callGift('gift-bulk-create', {
          amount: amountMinor,
          quantity: left,
          batch_name: batchName.trim(),
          expires_at: blank ? undefined : (expiresAt || undefined),
          ...(blank ? { blank: true } : {}),
          ...(batchId ? { batch_id: batchId } : {}),
        });
        batchId = res.batch_id;
        cards.push(...(res.cards || []));
        if (res.errors) errs.push(...res.errors);
        const next = Number(res.remaining ?? 0);
        if (!(next < left)) break;   // the function made no progress: stop rather than loop for ever
        left = next;
        setResult(null); setError(`Creating… ${cards.length} of ${qty}`);
      }
      setError(null);
      setResult({ ...res, cards, quantity: cards.length, errors: errs.length ? errs : undefined });
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setCreating(false);
    }
  };

  const downloadCSV = () => {
    if (!result?.cards) return;
    const rows = [['Code', 'Last 4', 'Amount', 'Currency', 'Batch', 'Expires']];
    result.cards.forEach(c => {
      rows.push([c.code, c.code_last4, result.blank ? 'Blank (loaded at the POS)' : fmtMoney(result.amount, result.currency), result.currency, result.batch_name, result.expires_at || 'Never']);
    });
    const csv = rows.map(r => r.map(v => `"${v}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `gift-cards-${result.batch_name.replace(/\s+/g, '-')}.csv`;
    a.click(); URL.revokeObjectURL(url);
  };

  return (
    <div style={S.card}>
      <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--t1)', marginBottom: 4 }}>Bulk create gift cards</div>
      <div style={{ fontSize: 12, color: 'var(--t4)', marginBottom: 14 }}>
        Create multiple cards at once with the same value. No recipient details needed — cards are anonymous until used.
      </div>

      {!result ? (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr 1fr', gap: 14 }}>
            <div>
              <label style={S.label}>Amount per card</label>
              <input type="number" value={blank ? '' : amount} onChange={e => setAmount(e.target.value)} placeholder={blank ? 'Loaded at the POS' : '25.00'} step="0.01" min="0" disabled={blank} style={S.input}/>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--t2)', marginTop: 6, cursor: 'pointer' }}>
                <input type="checkbox" checked={blank} onChange={e => setBlank(e.target.checked)}/>
                Blank cards for the POS
              </label>
              {blank && <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 4 }}>Printed with their codes, worth nothing until a sale at the POS loads them.</div>}
            </div>
            <div>
              <label style={S.label}>Quantity (1-500)</label>
              <input type="number" value={quantity} onChange={e => setQuantity(e.target.value)} placeholder="10" min="1" max="500" style={S.input}/>
            </div>
            <div>
              <label style={S.label}>Batch name</label>
              <input type="text" value={batchName} onChange={e => setBatchName(e.target.value)} placeholder="e.g. Christmas 2026 promo" style={S.input}/>
            </div>
            <div>
              <label style={S.label}>Expiry date (optional)</label>
              <input type="date" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} style={S.input}/>
              <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 4 }}>Leave blank for default</div>
            </div>
          </div>

          {error && <div style={{ ...S.errorBox, marginTop: 14 }}>{error}</div>}

          <div style={{ marginTop: 16 }}>
            <button onClick={handleCreate} disabled={creating || (!blank && !amount) || !batchName.trim()} style={{ ...S.btn, ...S.btnPrim }}>
              {creating ? 'Creating...' : `Create ${quantity || '?'} ${blank ? 'blank ' : ''}cards`}
            </button>
          </div>
        </>
      ) : (
        <>
          <div style={{ ...S.successBox }}>
            <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>
              {result.quantity} cards created — batch "{result.batch_name}"
            </div>
            <div style={{ fontSize: 12 }}>
              {result.blank ? 'Blank cards: worth nothing until a sale at the POS loads them' : `Each card: ${fmtMoney(result.amount, result.currency)}`} | Expires: {result.expires_at ? new Date(result.expires_at).toLocaleDateString() : 'Never'}
            </div>
            {result.errors && (
              <div style={{ marginTop: 8, fontSize: 12, color: 'var(--red)' }}>
                {result.errors.length} error(s): {result.errors.slice(0, 3).join('; ')}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
            <button onClick={downloadCSV} style={{ ...S.btn, ...S.btnPrim }}>
              {String.fromCodePoint(0x2B07)} Download CSV
            </button>
            <button onClick={() => { setResult(null); setAmount(''); setBatchName(''); }} style={{ ...S.btn, ...S.btnGhost }}>
              Create another batch
            </button>
          </div>

          <div style={{ marginTop: 10, padding: 10, background: 'rgba(0,0,0,0.1)', borderRadius: 6, fontSize: 12, lineHeight: 1.5, color: 'var(--t1)' }}>
            {String.fromCodePoint(0x26A0)} Download the CSV now. These codes cannot be recovered after leaving this screen.
          </div>

          {/* Codes table */}
          <div style={{ maxHeight: 400, overflowY: 'auto', marginTop: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--bdr)' }}>
                  {['#', 'Code', 'Last 4'].map(h => (
                    <th key={h} style={{ textAlign: 'left', padding: '6px 8px', fontSize: 10, fontWeight: 700, color: 'var(--t4)', textTransform: 'uppercase' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.cards.map((c, i) => (
                  <tr key={c.card_id} style={{ borderBottom: '1px solid var(--bdr)' }}>
                    <td style={{ padding: '6px 8px', color: 'var(--t4)' }}>{i + 1}</td>
                    <td style={{ padding: '6px 8px', fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--t1)', letterSpacing: '0.08em' }}>{c.code}</td>
                    <td style={{ padding: '6px 8px', fontFamily: 'var(--font-mono)', color: 'var(--t3)' }}>{c.code_last4}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Import Panel ──────────────────────────────────────────────────────
function ImportPanel() {
  const [batchName, setBatchName] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [rows, setRows] = useState([{ balance: '', recipient_name: '', recipient_email: '', recipient_phone: '', note: '', original_code: '' }]);
  const [csvText, setCsvText] = useState('');
  const [mode, setMode] = useState('manual'); // manual | csv
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState(null);
  const [result, setResult] = useState(null);

  const addRow = () => setRows(r => [...r, { balance: '', recipient_name: '', recipient_email: '', note: '', original_code: '' }]);
  const removeRow = (i) => setRows(r => r.filter((_, idx) => idx !== i));
  const updateRow = (i, field, val) => setRows(r => r.map((row, idx) => idx === i ? { ...row, [field]: val } : row));

  const parseCSV = () => {
    try {
      const lines = csvText.trim().split('\n').filter(l => l.trim());
      if (lines.length === 0) throw new Error('No data');
      // Auto-detect header
      const first = lines[0].toLowerCase();
      const hasHeader = first.includes('balance') || first.includes('amount') || first.includes('value');
      const dataLines = hasHeader ? lines.slice(1) : lines;

      const parsed = dataLines.map(line => {
        const cols = line.split(',').map(c => c.trim().replace(/^["']|["']$/g, ''));
        return {
          balance: cols[0] || '',
          recipient_name: cols[1] || '',
          recipient_email: cols[2] || '',
          recipient_phone: cols[3] || '',
          note: cols[4] || '',
          original_code: cols[5] || '',
        };
      }).filter(r => r.balance);
      if (parsed.length === 0) throw new Error('No valid rows found');
      setRows(parsed);
      setMode('manual'); // switch to manual view with parsed data
      setError(null);
    } catch (e) {
      setError(`CSV parse error: ${e.message}`);
    }
  };

  const handleImport = async () => {
    setError(null); setResult(null); setImporting(true);
    try {
      if (!batchName.trim()) throw new Error('Enter a batch name');
      const cards = rows.filter(r => r.balance).map(r => ({
        balance: Math.round(parseFloat(r.balance) * 100),
        recipient_name: r.recipient_name || undefined,
        recipient_email: r.recipient_email || undefined,
        recipient_phone: r.recipient_phone || undefined,
        note: r.note || undefined,
        original_code: r.original_code || undefined,
      }));
      if (cards.length === 0) throw new Error('Add at least one card with a balance');
      if (cards.some(c => !Number.isFinite(c.balance) || c.balance <= 0)) throw new Error('All balances must be positive numbers');

      const payload = { batch_name: batchName.trim(), cards };
      if (expiresAt) payload.expires_at = new Date(expiresAt).toISOString();
      const res = await callGift('gift-import', payload);
      setResult(res);
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setImporting(false);
    }
  };

  const downloadCSV = () => {
    if (!result?.cards) return;
    const csvRows = [['New Code', 'Last 4', 'Balance', 'Currency']];
    result.cards.forEach(c => {
      csvRows.push([c.code, c.code_last4, fmtMoney(c.balance, result.currency), result.currency]);
    });
    const csv = csvRows.map(r => r.map(v => `"${v}"`).join(',')).join('\n');
    const blob = new Blob([csv], { type: 'text/csv' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `imported-gift-cards-${result.batch_name.replace(/\s+/g, '-')}.csv`;
    a.click(); URL.revokeObjectURL(url);
  };

  if (result) {
    return (
      <div style={S.card}>
        <div style={{ ...S.successBox }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>
            {result.imported} of {result.total} cards imported — "{result.batch_name}"
          </div>
          {result.errors && (
            <div style={{ marginTop: 6, fontSize: 12, color: 'var(--red)' }}>
              {result.errors.length} error(s): {result.errors.slice(0, 5).join('; ')}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
          <button onClick={downloadCSV} style={{ ...S.btn, ...S.btnPrim }}>
            {String.fromCodePoint(0x2B07)} Download new codes CSV
          </button>
          <button onClick={() => { setResult(null); setRows([{ balance: '', recipient_name: '', recipient_email: '', recipient_phone: '', note: '', original_code: '' }]); setBatchName(''); setExpiresAt(''); }} style={{ ...S.btn, ...S.btnGhost }}>
            Import more
          </button>
        </div>

        <div style={{ marginTop: 6, padding: 10, background: 'rgba(0,0,0,0.1)', borderRadius: 6, fontSize: 12, lineHeight: 1.5, color: 'var(--t1)' }}>
          {String.fromCodePoint(0x26A0)} Each imported card gets a NEW code. Download the CSV to see them. Old codes from the previous system will not work.
        </div>

        <div style={{ maxHeight: 300, overflowY: 'auto', marginTop: 12 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--bdr)' }}>
                {['New Code', 'Last 4', 'Balance'].map(h => (
                  <th key={h} style={{ textAlign: 'left', padding: '6px 8px', fontSize: 10, fontWeight: 700, color: 'var(--t4)', textTransform: 'uppercase' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {result.cards.map((c) => (
                <tr key={c.card_id} style={{ borderBottom: '1px solid var(--bdr)' }}>
                  <td style={{ padding: '6px 8px', fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--t1)', letterSpacing: '0.08em' }}>{c.code}</td>
                  <td style={{ padding: '6px 8px', fontFamily: 'var(--font-mono)', color: 'var(--t3)' }}>{c.code_last4}</td>
                  <td style={{ padding: '6px 8px', fontWeight: 700, color: 'var(--t1)' }}>{fmtMoney(c.balance, result.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  return (
    <div style={S.card}>
      <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--t1)', marginBottom: 4 }}>Import gift cards</div>
      <div style={{ fontSize: 12, color: 'var(--t4)', marginBottom: 14 }}>
        Import cards from another system. Each card gets a new code — the old code is stored in the notes for reference.
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 14, maxWidth: 600 }}>
        <div>
          <label style={S.label}>Batch name</label>
          <input type="text" value={batchName} onChange={e => setBatchName(e.target.value)} placeholder="e.g. Migration from Square, Dec 2026" style={S.input}/>
        </div>
        <div>
          <label style={S.label}>Expiry date (optional)</label>
          <input type="date" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} min={new Date().toISOString().split('T')[0]} style={S.input}/>
          <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 4 }}>Applies to all imported cards</div>
        </div>
      </div>

      {/* Mode tabs */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        <button onClick={() => setMode('manual')} style={{ ...S.btn, ...(mode === 'manual' ? S.btnPrim : S.btnGhost), fontSize: 12 }}>Manual entry</button>
        <button onClick={() => setMode('csv')} style={{ ...S.btn, ...(mode === 'csv' ? S.btnPrim : S.btnGhost), fontSize: 12 }}>Paste CSV</button>
      </div>

      {mode === 'csv' && (
        <div style={{ marginBottom: 14 }}>
          <label style={S.label}>Paste CSV (balance, name, email, phone, note, old code)</label>
          <textarea
            value={csvText}
            onChange={e => setCsvText(e.target.value)}
            placeholder={`25.00, Jane Smith, jane@email.com, ${activeCountry() === 'US' ? '8015551234' : '07700900123'}, VIP customer, OLD-CODE-123\n50.00, Bob Jones, , , , OLD-456`}
            rows={6}
            style={{ ...S.input, resize: 'vertical', fontFamily: 'var(--font-mono)', fontSize: 11 }}
          />
          <button onClick={parseCSV} style={{ ...S.btn, ...S.btnPrim, marginTop: 8 }}>Parse CSV</button>
        </div>
      )}

      {mode === 'manual' && (
        <>
          <div style={{ maxHeight: 350, overflowY: 'auto', border: '1px solid var(--bdr)', borderRadius: 8, marginBottom: 12 }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
              <thead>
                <tr style={{ borderBottom: '2px solid var(--bdr)', position: 'sticky', top: 0, background: 'var(--bg1)', zIndex: 1 }}>
                  {['Balance', 'Name', 'Email', 'Phone', 'Note', 'Old code', ''].map(h => (
                    <th key={h} style={{ textAlign: 'left', padding: '6px 8px', fontSize: 10, fontWeight: 700, color: 'var(--t4)', textTransform: 'uppercase' }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, i) => (
                  <tr key={i} style={{ borderBottom: '1px solid var(--bdr)' }}>
                    <td style={{ padding: '4px 6px' }}>
                      <input type="number" value={r.balance} onChange={e => updateRow(i, 'balance', e.target.value)} placeholder="25.00" step="0.01" style={{ ...S.input, width: 80, padding: '4px 6px', fontSize: 12 }}/>
                    </td>
                    <td style={{ padding: '4px 6px' }}>
                      <input type="text" value={r.recipient_name} onChange={e => updateRow(i, 'recipient_name', e.target.value)} placeholder="Optional" style={{ ...S.input, width: 110, padding: '4px 6px', fontSize: 12 }}/>
                    </td>
                    <td style={{ padding: '4px 6px' }}>
                      <input type="text" value={r.recipient_email} onChange={e => updateRow(i, 'recipient_email', e.target.value)} placeholder="Optional" style={{ ...S.input, width: 130, padding: '4px 6px', fontSize: 12 }}/>
                    </td>
                    <td style={{ padding: '4px 6px' }}>
                      <input type="tel" value={r.recipient_phone} onChange={e => updateRow(i, 'recipient_phone', e.target.value)} placeholder="Optional" style={{ ...S.input, width: 110, padding: '4px 6px', fontSize: 12 }}/>
                    </td>
                    <td style={{ padding: '4px 6px' }}>
                      <input type="text" value={r.note} onChange={e => updateRow(i, 'note', e.target.value)} placeholder="Optional" style={{ ...S.input, width: 100, padding: '4px 6px', fontSize: 12 }}/>
                    </td>
                    <td style={{ padding: '4px 6px' }}>
                      <input type="text" value={r.original_code} onChange={e => updateRow(i, 'original_code', e.target.value)} placeholder="Old system code" style={{ ...S.input, width: 110, padding: '4px 6px', fontSize: 12 }}/>
                    </td>
                    <td style={{ padding: '4px 6px' }}>
                      {rows.length > 1 && (
                        <button onClick={() => removeRow(i)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--red)', fontSize: 16, padding: 2 }}>{String.fromCodePoint(0x2715)}</button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <button onClick={addRow} style={{ ...S.btn, ...S.btnGhost, fontSize: 12, marginBottom: 12 }}>+ Add row</button>
        </>
      )}

      {error && <div style={S.errorBox}>{error}</div>}

      <div>
        <button onClick={handleImport} disabled={importing || !batchName.trim() || rows.filter(r => r.balance).length === 0} style={{ ...S.btn, ...S.btnPrim }}>
          {importing ? 'Importing...' : `Import ${rows.filter(r => r.balance).length} card(s)`}
        </button>
      </div>
    </div>
  );
}

// ─── Lookup Panel ───────────────────────────────────────────────────────
function LookupPanel() {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [card, setCard] = useState(null);
  const [multiCards, setMultiCards] = useState(null);
  const [voidConfirm, setVoidConfirm] = useState(false);
  const [voidReason, setVoidReason] = useState('');
  const [voiding, setVoiding] = useState(false);
  const [resending, setResending] = useState(false);
  const [resendOk, setResendOk] = useState(false);

  const handleSearch = async () => {
    const q = query.trim();
    if (!q) { setError('Enter a code, email, or name'); return; }
    setError(null); setCard(null); setMultiCards(null); setLoading(true); setVoidConfirm(false); setResendOk(false);
    try {
      const cleaned = q.replace(/[\s-]/g, '').toUpperCase();
      let body;
      if (/^[A-Z0-9]{16}$/.test(cleaned)) { // 16 Oct 2026: letters and digits, imported codes included
        body = { code: cleaned };
      } else {
        body = { search: q };
      }
      const res = await callGift('gift-lookup', body);
      if (res.multiple) {
        setMultiCards(res.cards);
      } else {
        setCard(res);
      }
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  };

  const selectCard = async (c) => {
    setError(null); setMultiCards(null); setLoading(true);
    try {
      const body = c.recipient_email
        ? { code_last4: c.code_last4, email: c.recipient_email }
        : { search: c.code_last4 };
      const res = await callGift('gift-lookup', body);
      if (res.multiple) {
        setCard(res.cards?.[0] || null);
      } else {
        setCard(res);
      }
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  };

  const handleVoid = async () => {
    if (!voidReason.trim()) { setError('Enter a reason for voiding'); return; }
    setError(null); setVoiding(true);
    try {
      await callGift('gift-void', { card_id: card.card_id, reason: voidReason.trim() });
      setCard({ ...card, status: 'voided', balance: 0 });
      setVoidConfirm(false); setVoidReason('');
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setVoiding(false);
    }
  };

  const handleResend = async () => {
    if (!card?.recipient_email || !card?.card_id) return;
    setResending(true); setError(null); setResendOk(false);
    try {
      await callGift('gift-resend', { card_id: card.card_id });
      setResendOk(true);
      setTimeout(() => setResendOk(false), 5000);
    } catch (e) {
      setError(`Resend failed: ${e?.message ?? e}`);
    } finally {
      setResending(false);
    }
  };

  const statusColor = (s) => {
    if (s === 'active') return { background: 'var(--grn-d)', color: 'var(--grn)', borderColor: 'var(--grn)' };
    if (s === 'redeemed') return { background: 'var(--bg3)', color: 'var(--t3)', borderColor: 'var(--bdr)' };
    if (s === 'voided') return { background: 'var(--red-d)', color: 'var(--red)', borderColor: 'var(--red)' };
    if (s === 'expired') return { background: 'var(--red-d)', color: 'var(--red)', borderColor: 'var(--red)' };
    return {};
  };

  return (
    <div style={S.card}>
      <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--t1)', marginBottom: 4 }}>Look up a gift card</div>
      <div style={{ fontSize: 12, color: 'var(--t4)', marginBottom: 14 }}>
        Search by full code, last 4 digits, recipient email, or recipient name.
      </div>

      <div style={{ display: 'flex', gap: 8 }}>
        <input
          type="text" value={query} onChange={e => setQuery(e.target.value)}
          placeholder="Code, last 4, email, or name..."
          style={{ ...S.input, flex: 1, fontSize: 14 }}
          onKeyDown={e => e.key === 'Enter' && handleSearch()}
          autoFocus
        />
        <button onClick={handleSearch} disabled={loading} style={{ ...S.btn, ...S.btnPrim, whiteSpace: 'nowrap' }}>
          {loading ? 'Searching...' : 'Search'}
        </button>
      </div>

      {error && <div style={{ ...S.errorBox, marginTop: 14 }}>{error}</div>}

      {/* Multiple matches */}
      {multiCards && (
        <div style={{ marginTop: 14 }}>
          <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--t2)', marginBottom: 8 }}>{multiCards.length} cards found — select one:</div>
          {multiCards.map(c => (
            <button key={c.card_id} onClick={() => selectCard(c)} style={{
              display: 'flex', alignItems: 'center', gap: 10, width: '100%',
              padding: '10px 12px', background: 'var(--bg2)', border: '1px solid var(--bdr)',
              borderRadius: 8, marginBottom: 6, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit',
            }}>
              <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--t1)' }}>...{c.code_last4}</span>
              <span style={{ ...S.pill, ...statusColor(c.status), fontSize: 10 }}>{c.status}</span>
              <span style={{ fontWeight: 700, color: 'var(--t1)' }}>{fmtMoney(c.balance, c.currency)}</span>
              <span style={{ color: 'var(--t3)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }}>
                {c.recipient_name || c.recipient_email || ''}
              </span>
              <span style={{ fontSize: 11, color: 'var(--t4)' }}>{c.issued_at ? new Date(c.issued_at).toLocaleDateString() : ''}</span>
            </button>
          ))}
        </div>
      )}

      {/* Single card result */}
      {card && (
        <div style={{ marginTop: 18, padding: 16, background: 'var(--bg2)', borderRadius: 10, border: '1px solid var(--bdr)' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
            <span style={{ fontSize: 18, fontWeight: 800, color: 'var(--t1)' }}>{fmtMoney(card.balance, card.currency)}</span>
            <span style={{ ...S.pill, ...statusColor(card.status) }}>{card.status}</span>
            <span style={{ fontSize: 12, color: 'var(--t4)', fontFamily: 'var(--font-mono)', marginLeft: 'auto' }}>...{card.code_last4}</span>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 10, fontSize: 12, color: 'var(--t2)', marginBottom: 14 }}>
            <div><strong style={{ color: 'var(--t3)' }}>Initial value:</strong><br/>{fmtMoney(card.initial_amount, card.currency)}</div>
            <div><strong style={{ color: 'var(--t3)' }}>Issued:</strong><br/>{card.issued_at ? new Date(card.issued_at).toLocaleDateString() : 'N/A'}</div>
            <div><strong style={{ color: 'var(--t3)' }}>Expires:</strong><br/>{card.expires_at ? new Date(card.expires_at).toLocaleDateString() : 'Never'}</div>
            {card.recipient_name && <div><strong style={{ color: 'var(--t3)' }}>Recipient:</strong><br/>{card.recipient_name}</div>}
            {card.recipient_email && <div><strong style={{ color: 'var(--t3)' }}>Email:</strong><br/>{card.recipient_email}</div>}
            {card.note && <div><strong style={{ color: 'var(--t3)' }}>Note:</strong><br/>{card.note}</div>}
          </div>

          {/* Action buttons */}
          <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap' }}>
            {card.recipient_email && (
              <button onClick={handleResend} disabled={resending} style={{ ...S.btn, ...S.btnGhost, fontSize: 12 }}>
                {resending ? 'Sending...' : resendOk ? String.fromCodePoint(0x2713) + ' Sent!' : String.fromCodePoint(0x2709) + ' Resend email to recipient'}
              </button>
            )}
          </div>

          {/* Transaction history */}
          {card.recent_transactions?.length > 0 && (
            <div style={{ marginTop: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 700, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 6 }}>Transaction history</div>
              <div style={{ maxHeight: 200, overflowY: 'auto' }}>
                {card.recent_transactions.map(tx => (
                  <div key={tx.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 8px', borderBottom: '1px solid var(--bdr)', fontSize: 12 }}>
                    <span style={{
                      ...S.pill, fontSize: 10, padding: '1px 6px',
                      background: tx.type === 'issue' || tx.type === 'refund' ? 'var(--grn-d)' : 'var(--red-d)',
                      color: tx.type === 'issue' || tx.type === 'refund' ? 'var(--grn)' : 'var(--red)',
                    }}>{tx.type}</span>
                    <span style={{ fontWeight: 700, color: tx.amount_minor >= 0 ? 'var(--grn)' : 'var(--red)', fontFamily: 'var(--font-mono)', minWidth: 70 }}>
                      {tx.amount_minor >= 0 ? '+' : ''}{fmtMoney(Math.abs(tx.amount_minor), card.currency)}
                    </span>
                    <span style={{ color: 'var(--t3)', fontFamily: 'var(--font-mono)', fontSize: 11 }}>bal {fmtMoney(tx.balance_after_minor, card.currency)}</span>
                    {tx.channel && <span style={{ color: 'var(--t4)' }}>{tx.channel}</span>}
                    <span style={{ color: 'var(--t4)', marginLeft: 'auto', fontSize: 11 }}>{new Date(tx.created_at).toLocaleString()}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Void button */}
          {card.status === 'active' && (
            <div style={{ marginTop: 14 }}>
              {!voidConfirm ? (
                <button onClick={() => setVoidConfirm(true)} style={{ ...S.btn, ...S.btnDan, fontSize: 12 }}>Void this card</button>
              ) : (
                <div style={{ padding: 12, background: 'var(--red-d)', borderRadius: 8, border: '1px solid var(--red-b)' }}>
                  <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--red)', marginBottom: 8 }}>
                    Are you sure? This will zero the balance and permanently deactivate the card.
                  </div>
                  <label style={S.label}>Reason for voiding</label>
                  <input type="text" value={voidReason} onChange={e => setVoidReason(e.target.value)}
                    placeholder="e.g. Fraud, customer request, duplicate issue" style={S.input} autoFocus/>
                  <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                    <button onClick={handleVoid} disabled={voiding || !voidReason.trim()} style={{ ...S.btn, background: 'var(--red)', color: '#fff' }}>
                      {voiding ? 'Voiding...' : 'Confirm void'}
                    </button>
                    <button onClick={() => { setVoidConfirm(false); setVoidReason(''); }} style={{ ...S.btn, ...S.btnGhost }}>Cancel</button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── All Cards Panel (was Recent Cards) ─────────────────────────────────
function RecentCardsPanel({ businessName, brandConfig }) {
  const [cards, setCards] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [statusFilter, setStatusFilter] = useState('');
  const [sourceFilter, setSourceFilter] = useState('');
  const [batchFilter, setBatchFilter] = useState('');
  const [searchText, setSearchText] = useState('');

  const fetchCards = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const body = {};
      if (statusFilter) body.status = statusFilter;
      if (sourceFilter) body.source = sourceFilter;
      if (batchFilter.trim()) body.batch_name = batchFilter.trim();
      if (searchText.trim()) body.search = searchText.trim();
      const res = await callGift('gift-list', body);
      setCards(res.cards ?? []);
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, sourceFilter, batchFilter, searchText]);

  useEffect(() => { fetchCards(); }, [fetchCards]);

  const statusColor = (s) => {
    if (s === 'active') return { background: 'var(--grn-d)', color: 'var(--grn)', borderColor: 'var(--grn)' };
    if (s === 'redeemed') return { background: 'var(--bg3)', color: 'var(--t3)', borderColor: 'var(--bdr)' };
    if (s === 'voided') return { background: 'var(--red-d)', color: 'var(--red)', borderColor: 'var(--red)' };
    if (s === 'expired') return { background: 'var(--red-d)', color: 'var(--red)', borderColor: 'var(--red)' };
    return {};
  };

  const filSel = { ...S.input, width: 'auto', minWidth: 100, padding: '6px 8px', fontSize: 12 };

  return (
    <div style={S.card}>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
        <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--t1)' }}>All gift cards</div>
        <div style={{ fontSize: 12, color: 'var(--t3)' }}>{cards.length} card{cards.length !== 1 ? 's' : ''}</div>
      </div>

      {/* Filters */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap', alignItems: 'end' }}>
        <div>
          <label style={{ ...S.label, marginBottom: 3 }}>Status</label>
          <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} style={filSel}>
            <option value="">All</option>
            <option value="active">Active</option>
            <option value="redeemed">Redeemed</option>
            <option value="voided">Voided</option>
            <option value="expired">Expired</option>
          </select>
        </div>
        <div>
          <label style={{ ...S.label, marginBottom: 3 }}>Source</label>
          <select value={sourceFilter} onChange={e => setSourceFilter(e.target.value)} style={filSel}>
            <option value="">All</option>
            <option value="manual">Manual</option>
            <option value="online">Online</option>
            <option value="bulk">Bulk</option>
            <option value="import">Import</option>
          </select>
        </div>
        <div>
          <label style={{ ...S.label, marginBottom: 3 }}>Batch name</label>
          <input type="text" value={batchFilter} onChange={e => setBatchFilter(e.target.value)} placeholder="Search batch..." style={{ ...filSel, minWidth: 150 }}/>
        </div>
        <div>
          <label style={{ ...S.label, marginBottom: 3 }}>Search</label>
          <input type="text" value={searchText} onChange={e => setSearchText(e.target.value)} placeholder="Code, name, email, phone..." style={{ ...filSel, minWidth: 180 }}/>
        </div>
        {(statusFilter || sourceFilter || batchFilter || searchText) && (
          <button onClick={() => { setStatusFilter(''); setSourceFilter(''); setBatchFilter(''); setSearchText(''); }}
            style={{ ...S.btn, ...S.btnGhost, fontSize: 11, padding: '6px 10px', alignSelf: 'end' }}>
            Clear filters
          </button>
        )}
      </div>

      {error && <div style={S.errorBox}>{error}</div>}
      {loading ? (
        <div style={{ padding: 20, textAlign: 'center', color: 'var(--t3)', fontSize: 13 }}>Loading...</div>
      ) : cards.length === 0 ? (
        <div style={{ padding: 20, textAlign: 'center', color: 'var(--t3)', fontSize: 13, background: 'var(--bg2)', borderRadius: 8, border: '1px dashed var(--bdr)' }}>
          {(statusFilter || sourceFilter || batchFilter || searchText)
            ? 'No cards match the current filters.'
            : 'No gift cards issued yet.'}
        </div>
      ) : (
        <div style={{ overflowX: 'auto', maxHeight: 600, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--bdr)', position: 'sticky', top: 0, background: 'var(--bg1)', zIndex: 1 }}>
                {['Code', 'Status', 'Initial', 'Balance', 'Recipient', 'Source', 'Batch', 'Issued', 'Expires', ''].map(h => (
                  <th key={h || '_actions'} style={{ textAlign: 'left', padding: '6px 8px', fontSize: 10, fontWeight: 700, color: 'var(--t4)', textTransform: 'uppercase', letterSpacing: '.06em' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cards.map(c => {
                const fullCode = c.code_plain || '';
                const displayCode = fullCode
                  ? fullCode.match(/.{1,4}/g)?.join(' ') || fullCode
                  : `...${c.code_last4}`;
                return (
                  <tr key={c.id} style={{ borderBottom: '1px solid var(--bdr)' }}>
                    <td style={{ padding: '8px', fontFamily: 'var(--font-mono)', color: 'var(--t1)', fontWeight: 600, whiteSpace: 'nowrap', cursor: fullCode ? 'pointer' : 'default' }}
                      title={fullCode ? 'Click to copy' : ''}
                      onClick={() => { if (fullCode) { navigator.clipboard.writeText(fullCode); } }}
                    >{displayCode}</td>
                    <td style={{ padding: '8px' }}><span style={{ ...S.pill, ...statusColor(c.status), fontSize: 10, padding: '1px 6px' }}>{c.status}</span></td>
                    <td style={{ padding: '8px', color: 'var(--t2)' }}>{fmtMoney(c.initial_amount_minor)}</td>
                    <td style={{ padding: '8px', fontWeight: 700, color: c.balance_minor > 0 ? 'var(--t1)' : 'var(--t4)' }}>{fmtMoney(c.balance_minor)}</td>
                    <td style={{ padding: '8px', color: 'var(--t2)', maxWidth: 150, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {c.recipient_name || c.recipient_email || c.recipient_phone || String.fromCodePoint(0x2014)}
                    </td>
                    <td style={{ padding: '8px', color: 'var(--t3)', fontSize: 11 }}>{c.source || 'manual'}</td>
                    <td style={{ padding: '8px', color: 'var(--t3)', fontSize: 11, maxWidth: 120, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.batch_name || String.fromCodePoint(0x2014)}</td>
                    <td style={{ padding: '8px', color: 'var(--t3)', fontSize: 11 }}>{c.issued_at ? new Date(c.issued_at).toLocaleDateString() : ''}</td>
                    <td style={{ padding: '8px', color: 'var(--t3)', fontSize: 11 }}>{c.expires_at ? new Date(c.expires_at).toLocaleDateString() : 'Never'}</td>
                    <td style={{ padding: '8px', whiteSpace: 'nowrap' }}>
                      {fullCode && (
                        <button onClick={() => openVoucher({
                          code: fullCode,
                          amount: c.initial_amount_minor,
                          recipientName: c.recipient_name,
                          businessName,
                          expiresAt: c.expires_at,
                          note: c.note,
                          logoUrl: brandConfig?.branding?.logo_url,
                          accentColor: brandConfig?.branding?.accent_color,
                          bgColor: brandConfig?.branding?.background,
                          fgColor: brandConfig?.branding?.foreground,
                        })} style={{ ...S.btn, ...S.btnGhost, fontSize: 10, padding: '3px 8px' }}>Voucher</button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ─── Code Cell (shows full code with copy) ─────────────────────────────
function CodeCell({ code }) {
  const [copied, setCopied] = useState(false);
  const formatted = code.replace(/\s/g, '').toUpperCase().match(/.{1,4}/g)?.join(' ') || code;
  const copy = () => {
    navigator.clipboard?.writeText(formatted);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };
  return (
    <span onClick={copy} title="Click to copy code"
      style={{ cursor: 'pointer', fontSize: 11, letterSpacing: '0.06em', fontWeight: 600, color: copied ? 'var(--grn)' : 'var(--t1)' }}>
      {copied ? String.fromCodePoint(0x2713) + ' Copied' : formatted}
    </span>
  );
}

// ─── Online Purchases Panel ─────────────────────────────────────────────
// 5.12.143 (QuickBooks D6): the gift card balances report for the accountant, from the gift card
// ledger. Gift cards belong to the company: a card sold at one site can be spent at another, so it
// shows the company's money owed and each site's sales and redemptions. Money totals only.
const monthStart = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
function BalancesPanel() {
  const today = new Date();
  const last = new Date(today.getFullYear(), today.getMonth() - 1, 1);
  const [from, setFrom] = useState(monthStart(last));
  const [to, setTo] = useState(monthStart(today));
  const [r, setR] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const run = async () => {
    setBusy(true); setError(null); setR(null);
    try { setR(await callGift('gift-list', { action: 'balances', from: new Date(`${from}T00:00:00`).toISOString(), to: new Date(`${to}T00:00:00`).toISOString() })); }
    catch (e) { setError(e.message || 'Could not read the gift cards.'); } finally { setBusy(false); }
  };
  const s = r?.summary;
  const money = (v) => fmtMoney(v, r?.currency);
  const name = (id) => (id ? r?.siteNames?.[id] || 'Another site' : 'Back office / online');
  const csv = async () => {
    const { giftLedgerCsv } = await import('../../../supabase/functions/_shared/giftLedger.js');
    const { onlineGiftCsv } = await import('../../../supabase/functions/_shared/giftPromo.js');
    const extra = r?.online?.count ? `\n${onlineGiftCsv(r.online, { siteName: name, currency: r?.currency || '' })}` : '';
    const blob = new Blob([giftLedgerCsv(s, { siteName: name, currency: r?.currency || '' }) + extra], { type: 'text/csv' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `gift-card-balances-${from}-to-${to}.csv`; a.click();
  };
  const row = (label, v, strong) => (
    <div style={{ display: 'flex', justifyContent: 'space-between', padding: '6px 0', borderTop: '1px solid var(--bdr)', fontWeight: strong ? 800 : 500, color: 'var(--t1)', fontSize: 13.5 }}>
      <span>{label}</span><span style={{ fontVariantNumeric: 'tabular-nums' }}>{money(v)}</span>
    </div>
  );
  return (
    <div style={S.card}>
      <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--t1)', marginBottom: 4 }}>Gift card balances</div>
      <div style={{ fontSize: 12.5, color: 'var(--t3)', marginBottom: 14, lineHeight: 1.5, maxWidth: 680 }}>
        For your accountant: what the business owed on gift cards at the start and end of a period, and what was sold, loaded,
        redeemed and voided, by site. Gift cards belong to the business, so a card sold at one site can be spent at another.
      </div>
      <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 14 }}>
        <div><span style={S.label}>From</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ ...S.input, width: 160 }} /></div>
        <div><span style={S.label}>Up to (not including)</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ ...S.input, width: 160 }} /></div>
        <button style={{ ...S.btn, ...S.btnPrim }} disabled={busy || !from || !to} onClick={run}>{busy ? 'Reading...' : 'Show'}</button>
        {s && <button style={{ ...S.btn, ...S.btnGhost }} onClick={csv}>Download for the accountant (CSV)</button>}
      </div>
      {error && <div style={S.errorBox}>{error}</div>}
      {s && (
        <>
          <div style={{ maxWidth: 520 }}>
            {row('Owed at the start', s.opening, true)}
            {row('Sold', s.sold)}
            {s.loaded ? row('Loaded onto cards', s.loaded) : null}
            {row('Redeemed', -s.redeemed)}
            {s.voided ? row('Voided', -s.voided) : null}
            {s.other ? row('Other', s.other) : null}
            {row('Owed at the end', s.closing, true)}
          </div>
          {s.sites.length > 0 && (
            <table style={{ width: '100%', maxWidth: 680, borderCollapse: 'collapse', fontSize: 13, marginTop: 16 }}>
              <thead><tr style={{ textAlign: 'left', color: 'var(--t3)', fontSize: 12 }}><th style={{ padding: 6 }}>Site</th><th style={{ padding: 6, textAlign: 'right' }}>Sold</th><th style={{ padding: 6, textAlign: 'right' }}>Loaded</th><th style={{ padding: 6, textAlign: 'right' }}>Redeemed</th><th style={{ padding: 6, textAlign: 'right' }}>Voided</th></tr></thead>
              <tbody>{s.sites.map((x) => (
                <tr key={x.locationId || 'none'} style={{ borderTop: '1px solid var(--bdr)' }}>
                  <td style={{ padding: 6, color: 'var(--t1)' }}>{name(x.locationId)}</td>
                  {[x.sold, x.loaded, x.redeemed, x.voided].map((v, i) => <td key={i} style={{ padding: 6, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(v)}</td>)}
                </tr>
              ))}</tbody>
            </table>
          )}
          {/* 5.12.230: gift cards sold online, the figures the accountant enters by hand */}
          {r?.online?.count > 0 && (
            <div style={{ marginTop: 20, maxWidth: 680 }}>
              <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--t1)', marginBottom: 4 }}>Sold online: {r.online.count} card{r.online.count === 1 ? '' : 's'}</div>
              <div style={{ fontSize: 12.5, color: 'var(--t3)', marginBottom: 8, lineHeight: 1.5 }}>
                From 7 Dec 2026 gift cards sold on your website go into the daily QuickBooks entry or Xero invoice, to your Gift cards account. Before that date, enter these figures by hand.
                The promo discount is what customers saved with a promo code: a marketing cost.
              </div>
              <div style={{ maxWidth: 520 }}>
                {row('Money taken (card payments)', r.online.paid)}
                {row('Promo discount (marketing cost)', r.online.promo_discount)}
                {row('Gift card value owed (gift card liability)', r.online.card_value, true)}
              </div>
              {r.online.by_code.some((x) => x.code) && (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, marginTop: 12 }}>
                  <thead><tr style={{ textAlign: 'left', color: 'var(--t3)', fontSize: 12 }}><th style={{ padding: 6 }}>Promo code</th><th style={{ padding: 6, textAlign: 'right' }}>Cards</th><th style={{ padding: 6, textAlign: 'right' }}>Card value</th><th style={{ padding: 6, textAlign: 'right' }}>Paid</th><th style={{ padding: 6, textAlign: 'right' }}>Discount</th></tr></thead>
                  <tbody>{r.online.by_code.map((x) => (
                    <tr key={x.code || 'none'} style={{ borderTop: '1px solid var(--bdr)' }}>
                      <td style={{ padding: 6, color: 'var(--t1)' }}>{x.code || 'No code'}</td>
                      <td style={{ padding: 6, textAlign: 'right' }}>{x.count}</td>
                      {[x.card_value, x.paid, x.promo_discount].map((v, i) => <td key={i} style={{ padding: 6, textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{money(v)}</td>)}
                    </tr>
                  ))}</tbody>
                </table>
              )}
            </div>
          )}
          <div style={{ fontSize: 12.5, color: 'var(--t2)', marginTop: 14, lineHeight: 1.7 }}>
            <div>Expired with money left: <b>{s.expired.count}</b> card{s.expired.count === 1 ? '' : 's'}, {money(s.expired.amount)}.</div>
            <div>Not used for 12 months: <b>{s.dormant.count}</b> card{s.dormant.count === 1 ? '' : 's'}, {money(s.dormant.amount)}.</div>
            <div style={{ color: 'var(--t3)' }}>Your accountant decides what happens to money left on old cards (each US state has its own rule). ServOS keeps it owed.</div>
            {s.check && <div style={{ color: s.check.ok ? 'var(--grn)' : 'var(--red)', fontWeight: 700 }}>{s.check.ok ? 'Checked: the history of every card adds up to the cards\' balances today.' : `The card history (${money(s.check.ledger)}) does not match the cards' balances (${money(s.check.cards)}). Tell ServOS.`}</div>}
          </div>
        </>
      )}
    </div>
  );
}

function PurchasesPanel({ companyId, businessName, brandConfig }) {
  const [purchases, setPurchases] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [fulfillingId, setFulfillingId] = useState(null);

  const loadPurchases = useCallback(async () => {
    if (!companyId || !platformSupabase) { setLoading(false); return; }
    try {
      // Database fence stage 1 (contract P3): the list comes from gift-list (action
      // 'purchases'), for staff of this company only, without fulfilled_code (a spendable
      // code; the card's own code stays in gift_cards). FENCE STAGE 1 FALLBACK: a gift-list
      // deployed before this release ignores the action and answers { cards }, so the old
      // direct read runs until it is deployed. After 20260919d only the function path works.
      const j = await callGift('gift-list', { action: 'purchases', limit: 50 });
      if (Array.isArray(j?.purchases)) {
        setPurchases(j.purchases);
        return;
      }
      const { data, error: qErr } = await platformSupabase
        .from('gift_card_purchases')
        .select('id, amount_minor, currency, sender_name, sender_email, recipient_name, recipient_email, delivery_type, status, code_last4, fulfilled_code, created_at, fulfilled_at')
        .eq('company_id', companyId)
        .order('created_at', { ascending: false })
        .limit(50);
      if (qErr) throw qErr;
      setPurchases(data || []);
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  }, [companyId]);

  useEffect(() => { loadPurchases(); }, [loadPurchases]);

  const handleManualFulfill = async (purchaseId) => {
    if (fulfillingId) return;
    setFulfillingId(purchaseId);
    setError(null);
    try {
      const result = await callGift('gift-fulfill', { purchase_id: purchaseId });
      if (result.already_fulfilled) {
        setError(null);
      }
      // Reload purchases to show updated status
      await loadPurchases();
    } catch (e) {
      setError(`Fulfill failed: ${e?.message || 'Unknown error'}`);
    } finally {
      setFulfillingId(null);
    }
  };

  const statusColor = (s) => {
    if (s === 'fulfilled') return { background: 'var(--grn-d)', color: 'var(--grn)', borderColor: 'var(--grn)' };
    if (s === 'paid') return { background: 'var(--acc-d)', color: 'var(--acc)', borderColor: 'var(--acc)' };
    if (s === 'pending') return { background: 'var(--bg3)', color: 'var(--t3)', borderColor: 'var(--bdr)' };
    return {};
  };

  return (
    <div style={S.card}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
        <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--t1)' }}>Online purchases</div>
        <button onClick={() => { setLoading(true); loadPurchases(); }}
          style={{ ...S.btn, ...S.btnGhost, fontSize: 10, padding: '3px 8px' }}>Refresh</button>
      </div>
      <div style={{ fontSize: 12, color: 'var(--t4)', marginBottom: 14 }}>Gift cards bought by customers on the online gift card page.</div>
      {error && <div style={S.errorBox}>{error}</div>}
      {loading ? (
        <div style={{ padding: 20, textAlign: 'center', color: 'var(--t3)', fontSize: 13 }}>Loading...</div>
      ) : purchases.length === 0 ? (
        <div style={{ padding: 20, textAlign: 'center', color: 'var(--t3)', fontSize: 13, background: 'var(--bg2)', borderRadius: 8, border: '1px dashed var(--bdr)' }}>
          No online purchases yet. Share the purchase link with customers to get started.
        </div>
      ) : (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
            <thead>
              <tr style={{ borderBottom: '2px solid var(--bdr)' }}>
                {['Amount', 'Status', 'Code', 'From', 'To', 'Type', 'Date', ''].map(h => (
                  <th key={h} style={{ textAlign: 'left', padding: '6px 8px', fontSize: 10, fontWeight: 700, color: 'var(--t4)', textTransform: 'uppercase', letterSpacing: '.06em' }}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {purchases.map(p => (
                <tr key={p.id} style={{ borderBottom: '1px solid var(--bdr)' }}>
                  <td style={{ padding: '8px', fontWeight: 700, color: 'var(--t1)' }}>
                    {fmtMoney(p.amount_minor, p.currency)}
                    {p.promo_code && (
                      <div style={{ fontSize: 10, fontWeight: 600, color: 'var(--t3)' }}>
                        Paid {fmtMoney(p.charge_minor ?? p.amount_minor, p.currency)} with {p.promo_code}
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '8px' }}><span style={{ ...S.pill, ...statusColor(p.status), fontSize: 10, padding: '1px 6px' }}>{p.status}</span></td>
                  <td style={{ padding: '8px', fontFamily: 'var(--font-mono)', color: 'var(--t2)' }}>
                    {p.fulfilled_code ? <CodeCell code={p.fulfilled_code} /> : p.code_last4 ? `...${p.code_last4}` : String.fromCodePoint(0x2014)}
                  </td>
                  <td style={{ padding: '8px', color: 'var(--t2)', maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.sender_name || p.sender_email}</td>
                  <td style={{ padding: '8px', color: 'var(--t2)', maxWidth: 130, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.recipient_name || p.recipient_email}</td>
                  <td style={{ padding: '8px', color: 'var(--t3)' }}>{p.delivery_type === 'self' ? 'Self' : 'Email'}</td>
                  <td style={{ padding: '8px', color: 'var(--t3)', fontSize: 11 }}>{new Date(p.created_at).toLocaleDateString()}</td>
                  <td style={{ padding: '8px', whiteSpace: 'nowrap' }}>
                    {p.status !== 'fulfilled' && (
                      <button
                        onClick={() => handleManualFulfill(p.id)}
                        disabled={fulfillingId === p.id}
                        style={{ ...S.btn, ...S.btnPrim, fontSize: 10, padding: '3px 8px', marginRight: 4, opacity: fulfillingId === p.id ? 0.5 : 1 }}
                      >
                        {fulfillingId === p.id ? 'Fulfilling...' : 'Fulfill'}
                      </button>
                    )}
                    {p.fulfilled_code && (
                      <button onClick={() => openVoucher({
                        code: p.fulfilled_code,
                        amount: p.amount_minor,
                        currency: p.currency,
                        recipientName: p.recipient_name,
                        businessName,
                        logoUrl: brandConfig?.branding?.logo_url,
                        accentColor: brandConfig?.branding?.accent_color,
                        bgColor: brandConfig?.branding?.background,
                        fgColor: brandConfig?.branding?.foreground,
                      })} style={{ ...S.btn, ...S.btnGhost, fontSize: 10, padding: '3px 8px' }}>
                        Voucher
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// ─── Branding Panel ─────────────────────────────────────────────────────
// Per-feature branding editor, same pattern as Online Ordering.
function BrandingPanel({ locationRow, opsLocId, brandConfig, onConfigUpdate }) {
  const [branding, setBranding] = useState({ ...BLANK_BRANDING });
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(null);
  const [uploading, setUploading] = useState({});
  const logoRef = useRef(null);
  const heroRef = useRef(null);

  // Load branding from gift_brand_config.branding, fall back to location.online_branding
  useEffect(() => {
    const giftBranding = brandConfig?.branding;
    const onlineBranding = locationRow?.online_branding;
    const source = giftBranding || onlineBranding || {};
    setBranding({ ...BLANK_BRANDING, ...source });
  }, [brandConfig, locationRow]);

  const handleUpload = async (file, kind) => {
    if (!opsLocId) return;
    setUploading(u => ({ ...u, [kind]: true }));
    try {
      const url = await uploadGiftAsset(file, opsLocId, kind);
      setBranding(b => ({ ...b, [kind === 'logo' ? 'logo_url' : 'hero_url']: url }));
    } catch (e) {
      setError(`Upload failed: ${e.message}`);
    } finally {
      setUploading(u => ({ ...u, [kind]: false }));
    }
  };

  const handleSave = async () => {
    if (!locationRow?.company_id) return;
    setSaving(true); setError(null); setSaved(false);
    try {
      const cleanBranding = {
        logo_url:     branding.logo_url?.trim() || null,
        hero_url:     branding.hero_url?.trim() || null,
        accent_color: branding.accent_color || BLANK_BRANDING.accent_color,
        background:   branding.background || BLANK_BRANDING.background,
        foreground:   branding.foreground || BLANK_BRANDING.foreground,
      };
      const res = await callGift('gift-config', { action: 'branding', branding: cleanBranding });
      if (res.error) throw new Error(res.error);
      onConfigUpdate(c => ({ ...c, branding: cleanBranding }));
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (e) {
      setError(e?.message || 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div style={S.card}>
      <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--t1)', marginBottom: 4 }}>Gift card page branding</div>
      <div style={{ fontSize: 12.5, color: 'var(--t2)', background: 'var(--acc-d)', border: '1px solid var(--acc-b)', borderRadius: 10, padding: '10px 12px', marginBottom: 14, lineHeight: 1.5 }}>
        <b>Now managed in Menu appearance.</b> Your loyalty, gift-card and registration pages use the same
        branding as your online menu (logo, {activeWord('colour')}, background) — set it all in one place at
        <b> Back office → Menu appearance</b>. The settings below are a legacy fallback and no longer affect
        those pages while Menu appearance branding is set.
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }}>
        {/* Left: upload + colors */}
        <div>
          {/* Logo */}
          <div style={{ marginBottom: 16 }}>
            <div style={S.label}>Logo</div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: 10, background: 'var(--bg2)', borderRadius: 8, border: '1px dashed var(--bdr)' }}>
              {branding.logo_url ? (
                <img src={branding.logo_url} alt="Logo" style={{ width: 56, height: 56, borderRadius: 8, objectFit: 'cover', flexShrink: 0 }}/>
              ) : (
                <div style={{ width: 56, height: 56, borderRadius: 8, background: 'var(--bg3)', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--t4)', fontSize: 11, flexShrink: 0 }}>No logo</div>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <input ref={logoRef} type="file" accept="image/*" style={{ display: 'none' }}
                  onChange={e => { const f = e.target.files?.[0]; if (f) handleUpload(f, 'logo'); if (logoRef.current) logoRef.current.value = ''; }}/>
                <button onClick={() => logoRef.current?.click()} disabled={uploading.logo}
                  style={{ ...S.btn, ...S.btnGhost, fontSize: 11, padding: '5px 10px' }}>
                  {uploading.logo ? 'Uploading...' : branding.logo_url ? 'Replace logo' : 'Upload logo'}
                </button>
                {branding.logo_url && (
                  <button onClick={() => setBranding(b => ({ ...b, logo_url: '' }))}
                    style={{ background: 'transparent', border: 'none', color: 'var(--t4)', cursor: 'pointer', fontSize: 11, padding: 0, textAlign: 'left', fontFamily: 'inherit' }}>Remove</button>
                )}
              </div>
            </div>
          </div>

          {/* Colors */}
          <ColorField label={activeText('Accent [[colour]]')} value={branding.accent_color} onChange={v => setBranding(b => ({ ...b, accent_color: v }))} />
          <ColorField label="Background" value={branding.background} onChange={v => setBranding(b => ({ ...b, background: v }))} />
          <ColorField label="Foreground" value={branding.foreground} onChange={v => setBranding(b => ({ ...b, foreground: v }))} />
        </div>

        {/* Right: preview */}
        <div>
          <div style={S.label}>Preview</div>
          <div style={{
            borderRadius: 12, overflow: 'hidden', border: '1px solid var(--bdr)',
            background: branding.background, color: branding.foreground,
            padding: 20, textAlign: 'center', minHeight: 200,
          }}>
            {branding.logo_url
              ? <img src={branding.logo_url} alt="logo" style={{ width: 50, height: 50, borderRadius: 10, objectFit: 'cover', marginBottom: 10 }}/>
              : <div style={{ width: 50, height: 50, borderRadius: 10, background: branding.accent_color, color: '#0b0c10', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 22, fontWeight: 800, margin: '0 auto 10px' }}>{String.fromCodePoint(0x1F381)}</div>
            }
            <div style={{ fontSize: 16, fontWeight: 800, marginBottom: 4 }}>Gift Card</div>
            <div style={{ fontSize: 12, opacity: 0.6, marginBottom: 12 }}>Your venue name</div>
            <div style={{ fontSize: 28, fontWeight: 800, marginBottom: 12 }}>{String.fromCodePoint(0x00A3)}25.00</div>
            <div style={{
              display: 'inline-block', padding: '10px 24px', borderRadius: 99,
              background: branding.accent_color, color: '#0b0c10',
              fontWeight: 800, fontSize: 13,
            }}>
              Purchase
            </div>
          </div>
        </div>
      </div>

      {error && <div style={{ ...S.errorBox, marginTop: 14 }}>{error}</div>}
      {saved && <div style={{ ...S.successBox, marginTop: 14 }}>Branding saved!</div>}

      <div style={{ marginTop: 16, display: 'flex', gap: 8 }}>
        <button onClick={handleSave} disabled={saving} style={{ ...S.btn, ...S.btnPrim }}>
          {saving ? 'Saving...' : 'Save branding'}
        </button>
        <button onClick={() => setBranding({ ...BLANK_BRANDING })} style={{ ...S.btn, ...S.btnGhost }}>
          Reset to defaults
        </button>
      </div>
    </div>
  );
}

// ─── Settings Panel ─────────────────────────────────────────────────────
// Edit gift_brand_config: min/max values, expiry, currency
function SettingsPanel({ brandConfig, companyId, onConfigUpdate }) {
  const [minValue, setMinValue] = useState('');
  const [maxValue, setMaxValue] = useState('');
  const [expiryMode, setExpiryMode] = useState('never'); // never | months | date
  const [expiryMonths, setExpiryMonths] = useState('');
  // 5.12.57: gift cards are sold in the venue's own currency (gift-checkout-session charges in it), so it
  // is shown, not picked. It was a picker that started on GBP.
  const currency = getActiveCurrencyCode().toLowerCase();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState(null);

  useEffect(() => {
    if (!brandConfig) return;
    setMinValue(((brandConfig.min_card_value_minor || 500) / 100).toFixed(2));
    setMaxValue(((brandConfig.max_card_value_minor || 50000) / 100).toFixed(2));
    if (brandConfig.default_expiry_months) {
      setExpiryMode('months');
      setExpiryMonths(String(brandConfig.default_expiry_months));
    } else {
      setExpiryMode('never');
    }
  }, [brandConfig]);

  const handleSave = async () => {
    if (!companyId) return;
    setSaving(true); setError(null); setSaved(false);
    try {
      const minMinor = Math.round(parseFloat(minValue) * 100);
      const maxMinor = Math.round(parseFloat(maxValue) * 100);
      if (!Number.isFinite(minMinor) || minMinor <= 0) throw new Error('Min value must be positive');
      if (!Number.isFinite(maxMinor) || maxMinor <= 0) throw new Error('Max value must be positive');
      if (minMinor > maxMinor) throw new Error('Min value cannot exceed max value');

      let defaultExpiryMonths = null;
      if (expiryMode === 'months') {
        const m = parseInt(expiryMonths, 10);
        if (!Number.isFinite(m) || m < 1 || m > 120) throw new Error('Expiry months must be 1-120');
        defaultExpiryMonths = m;
      }

      const res = await callGift('gift-config', {
        action: 'settings',
        min_card_value_minor: minMinor,
        max_card_value_minor: maxMinor,
        default_expiry_months: defaultExpiryMonths,
        currency: currency.toLowerCase(),
      });
      if (res.error) throw new Error(res.error);
      onConfigUpdate(c => ({
        ...c,
        min_card_value_minor: minMinor,
        max_card_value_minor: maxMinor,
        default_expiry_months: defaultExpiryMonths,
        currency: currency.toLowerCase(),
      }));
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch (e) {
      setError(e?.message || 'Failed to save');
    } finally {
      setSaving(false);
    }
  };

  if (!brandConfig) {
    return (
      <div style={S.card}>
        <div style={{ padding: 20, textAlign: 'center', color: 'var(--t3)', fontSize: 13, background: 'var(--bg2)', borderRadius: 8, border: '1px dashed var(--bdr)' }}>
          Enable gift cards first using the toggle above.
        </div>
      </div>
    );
  }

  return (
    <div style={S.card}>
      <div style={{ fontSize: 15, fontWeight: 800, color: 'var(--t1)', marginBottom: 4 }}>Gift card settings</div>
      <div style={{ fontSize: 12, color: 'var(--t4)', marginBottom: 16 }}>
        Configure card values, expiry rules, and currency for online purchases and manual issuance.
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 14, marginBottom: 20 }}>
        <div>
          <label style={S.label}>Minimum card value</label>
          <input type="number" value={minValue} onChange={e => setMinValue(e.target.value)} placeholder="5.00" step="0.01" min="0" style={S.input}/>
          <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 4 }}>Lowest amount a customer can purchase</div>
        </div>
        <div>
          <label style={S.label}>Maximum card value</label>
          <input type="number" value={maxValue} onChange={e => setMaxValue(e.target.value)} placeholder="500.00" step="0.01" min="0" style={S.input}/>
          <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 4 }}>Highest amount a customer can purchase</div>
        </div>
        <div>
          <label style={S.label}>Currency</label>
          <div style={{ ...S.input, display: 'flex', alignItems: 'center', color: 'var(--t2)' }}>{currency.toUpperCase()} ({currencySymbol(currency)})</div>
          <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 4 }}>Follows your venue (Location settings). Each card is charged in the venue's own money.</div>
        </div>
      </div>

      {/* Expiry settings */}
      <div style={{ marginBottom: 20 }}>
        <label style={S.label}>Card expiry</label>
        <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
          {[
            { id: 'never', label: 'Never expires' },
            { id: 'months', label: 'Expires after X months' },
          ].map(opt => (
            <button key={opt.id} onClick={() => setExpiryMode(opt.id)}
              style={{
                ...S.btn, fontSize: 12,
                ...(expiryMode === opt.id ? S.btnPrim : S.btnGhost),
              }}>
              {opt.label}
            </button>
          ))}
        </div>
        {expiryMode === 'months' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="number" value={expiryMonths} onChange={e => setExpiryMonths(e.target.value)}
              placeholder="12" min="1" max="120" style={{ ...S.input, width: 80 }}/>
            <span style={{ fontSize: 13, color: 'var(--t2)' }}>months from date of issue</span>
          </div>
        )}
        <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 6 }}>
          Applies to newly issued and purchased cards. Existing cards keep their current expiry.
        </div>
      </div>

      {error && <div style={S.errorBox}>{error}</div>}
      {saved && <div style={S.successBox}>Settings saved!</div>}

      <button onClick={handleSave} disabled={saving} style={{ ...S.btn, ...S.btnPrim }}>
        {saving ? 'Saving...' : 'Save settings'}
      </button>
    </div>
  );
}

// ─── Color Field ────────────────────────────────────────────────────────
function ColorField({ label, value, onChange }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={S.label}>{label}</div>
      <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input type="color" value={value || '#000000'} onChange={e => onChange(e.target.value)}
          style={{ width: 42, height: 32, padding: 0, borderRadius: 6, border: '1px solid var(--bdr)', background: 'transparent', cursor: 'pointer' }}/>
        <input type="text" value={value || ''} onChange={e => onChange(e.target.value)}
          style={{ ...S.input, flex: 1, fontFamily: 'var(--font-mono, monospace)' }}/>
      </div>
    </div>
  );
}

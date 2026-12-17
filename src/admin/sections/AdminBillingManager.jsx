// src/admin/sections/AdminBillingManager.jsx
// Admin-only "Processing" section: each venue's Adyen merchant account link
// and the negotiated pricing: the TIERED RATE CARD every competitor uses (card-present credit
// and debit / card-not-present online / American Express and business cards
// / manually keyed, each % + pence), set as a platform default and
// overridable per venue. The v5.7.0 flat rate stays on file as the legacy
// card-present fallback until a rate card is saved, so nothing already
// negotiated stops working.
//
// Writes go through the service-role `payments-admin` edge function
// (super_admin only): the Adyen rate card (adyen_pricing v2) and, since 8 Sep
// 2026, the bulk
// adyen_accounts read the compact list is built from. The account/pricing
// tables are RLS select-only (or service-role-only) for the anon platform
// client, so client-side writes silently no-op: reads stay direct where
// allowed, writes go through the edge fn.
//
// OWNER RULES (8 Sep 2026, reordered 10 Sep 2026: "the admin processing is
// a complete mess"):
//   0. No Start onboarding, New onboarding link, Configure splits or Set up
//      daily payout buttons anywhere here, and no "create store" wording
//      outside the flow. The flow owns every Adyen write, one step at a time.
//   1. Onboarding is seamless: Adyen already holds the venue's store,
//      balance account and account holder under the venue code (SV-1007),
//      so the admin PULLS the ids from Adyen by reference and never types
//      them. That is a GUIDED FLOW of six numbered steps, one open at a
//      time, one primary button each (AdyenGoLiveFlow, driven by the fn's
//      golive_state). The manual link survives under a collapsed Advanced
//      section, reduced to a merchant account select and a store select.
//   2. The Processing list scales to many customers: one compact row per
//      venue (name, venue code, region chip, environment chip, then Linked /
//      Holder / KYC / Payouts chips), a search box (name, code or slug), the
//      detail only on expand. The open row and the search survive a reload
//      through sessionStorage.
//   3. Inside an expanded venue, in this order: (a) the go live flow, (b)
//      Card rates (the venue rate card editor, RateCardRows, the same editor
//      the flow's Edit rates opens), (c) Plan (the SaaS plan), (d) Advanced,
//      collapsed: environment and region, the Adyen connection, the ids
//      Adyen gave us as grey rows with Copy, and the manual link.
//   4. The platform defaults panel is collapsed by default and shows the
//      Adyen balance platform known per environment and region.
//   The per venue Adyen ENVIRONMENT switch and the region are ServOS
//   internal actions too (AdyenEnvironmentControls; the adyen-terminal-admin
//   fn refuses them for anyone but a super_admin). Going LIVE is the flow's
//   fourth step, so the environment line only switches a live venue back to
//   test: one way to do each thing.
//
// Themed with the same CSS variables as the customer back office.

import { useEffect, useState, useCallback, useMemo } from 'react';
import { supabase, platformSupabase } from '../../lib/supabase';
import AdyenEnvironmentControls from '../components/AdyenEnvironmentControls';
import AdyenGoLiveFlow from '../components/AdyenGoLiveFlow';
import RateCardRows from '../components/RateCardRows';
import AdyenRatesPanel from '../components/AdyenRatesPanel';
import { adyenVenueStatus, matchesVenueSearch, kycRecheckLine } from '../../lib/payments/adyenAdminRows';
import { RATE_CARD_TIERS, emptyCard, cardToState, stateToCard, cardsEqual, fmtRate, rowView, serverKnowsDebit } from '../../lib/payments/rateCard';
import { rateCardProblems } from '../../lib/payments/adyenLink';

const FUNCTIONS_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;

// Call the admin payments edge fn with the signed-in (Ops) super_admin token.
async function callPaymentsAdmin(action, payload) {
  const { data: session } = await supabase.auth.getSession();
  const token = session?.session?.access_token;
  if (!token) throw new Error('not authenticated');
  const res = await fetch(`${FUNCTIONS_URL}/payments-admin`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...payload }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j.error) {
    // The answer rides on the error (10 Sep 2026), so a caller can act on a
    // structured refusal (over_limit, changed, invalid, migration_file)
    // instead of gluing the raw text into a sentence.
    const err = new Error(j.error ?? `HTTP ${res.status}`);
    err.status = res.status;
    err.data = j;
    throw err;
  }
  return j;
}

// Call the payout-onboarding edge fn (adyen-onboard, super_admin fenced).
// Unlike callPaymentsAdmin this RETURNS non-ok payloads instead of throwing:
// the fn classifies every failure (awaiting_enablement / missing_prerequisite
// / error) and the panel renders each kind differently. Since 10 Sep 2026
// the portal only calls list_merchants, list_stores and save_manual, from
// the manual link under Advanced (OWNER RULE 0: the onboarding actions have
// no buttons here).
async function callAdyenOnboard(action, payload) {
  const { data: session } = await supabase.auth.getSession();
  const token = session?.session?.access_token;
  if (!token) throw new Error('not authenticated');
  const res = await fetch(`${FUNCTIONS_URL}/adyen-onboard`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, ...payload }),
  });
  const j = await res.json().catch(() => ({}));
  if (j.error && j.ok === undefined) throw new Error(j.error);
  return j;
}

// Call adyen-terminal-admin for ONE venue with the signed-in (Ops) super_admin
// token, the same session callAdyenOnboard uses. The fn fences on
// user_locations membership OR super_admin, so the admin needs no
// user_locations row at the venue. It resolves the venue from either id: the
// ops id is sent when the platform row knows it, else the platform id, which
// the fn maps onto the ops id itself. Non-2xx answers THROW with .status and
// .data so AdyenEnvironmentControls and AdyenGoLiveFlow can act on structured
// refusals (set_environment answers 409 + needs_reprovision, adyen_link 409 +
// needs_relink).
function terminalAdminFor(location) {
  return async (action, payload = {}) => {
    const { data: session } = await supabase.auth.getSession();
    const token = session?.session?.access_token;
    if (!token) throw new Error('not authenticated');
    const res = await fetch(`${FUNCTIONS_URL}/adyen-terminal-admin`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({ action, ops_location_id: location.ops_location_id || location.id, location_id: location.id, ...payload }),
    });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(j?.error || `HTTP ${res.status}`);
      err.status = res.status;
      err.data = j;
      throw err;
    }
    return j;
  };
}

// The four pricing tiers and the editor helpers live in
// src/lib/payments/rateCard.js (10 Sep 2026), shared with the go live flow.
const TIERS = RATE_CARD_TIERS;

// The search box and the open row survive a reload (per tab). Every access
// is guarded: private mode, blocked storage and a quota error all just mean
// the page starts clean.
const SS_SEARCH = 'admin.processing.search';
const SS_EXPANDED = 'admin.processing.expanded';
const ssGet = (key) => { try { return sessionStorage.getItem(key) ?? ''; } catch { return ''; } };
const ssSet = (key, value) => {
  try { if (value) sessionStorage.setItem(key, value); else sessionStorage.removeItem(key); }
  catch { /* storage blocked: the page still works, it just forgets on reload */ }
};

// ─── Reusable styles (BO theme tokens) ─────────────────────────────────────
const S = {
  page:    { padding: 0 },
  h1:      { fontSize: 22, fontWeight: 800, color: 'var(--t1)', margin: 0, marginBottom: 4, letterSpacing: '-.01em' },
  sub:     { fontSize: 13, color: 'var(--t3)', marginBottom: 24 },
  card:    { background: 'var(--bg1)', border: '1px solid var(--bdr)', borderRadius: 12, padding: 18, marginBottom: 14, boxShadow: 'var(--sh)' },
  label:   { fontSize: 11, fontWeight: 700, color: 'var(--t3)', marginBottom: 5, display: 'block', textTransform: 'uppercase', letterSpacing: '.06em' },
  input:   { width: '100%', padding: '8px 10px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 13, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' },
  inputMono: { fontFamily: 'var(--font-mono, monospace)' },
  btn:     { padding: '8px 14px', borderRadius: 8, border: 'none', cursor: 'pointer', fontSize: 13, fontWeight: 700, fontFamily: 'inherit' },
  btnPrim: { background: 'var(--acc)', color: '#0b0c10' },
  btnGhost:{ background: 'transparent', color: 'var(--t2)', border: '1px solid var(--bdr2)' },
  btnDan:  { background: 'transparent', color: 'var(--red)', border: '1px solid var(--red-b)' },
  pill:    { fontSize: 11, padding: '2px 8px', borderRadius: 99, background: 'var(--bg3)', color: 'var(--t2)', textTransform: 'uppercase', letterSpacing: '.05em', fontWeight: 700, border: '1px solid var(--bdr)' },
  errorBox:{ padding: 12, background: 'var(--red-d)', color: 'var(--red)', borderRadius: 8, marginBottom: 14, fontSize: 13, border: '1px solid var(--red-b)' },
  okBox:   { padding: 10, background: 'var(--grn-d)', color: 'var(--grn)', borderRadius: 8, marginBottom: 0, fontSize: 12, border: '1px solid var(--grn-b)' },
  warnBox: { padding: 10, background: 'var(--orn-d, rgba(230,160,60,.12))', color: 'var(--orn, #e8a020)', borderRadius: 8, marginBottom: 14, fontSize: 12, border: '1px solid var(--orn-b, var(--bdr2))', lineHeight: 1.5 },
};

// Row chips. The owner's palette: live red, test grey, ok green, missing
// amber; bad (red) is a rejected KYC, muted says nothing is known.
const CHIP_TONES = {
  live:    { background: 'var(--red)', color: '#fff', borderColor: 'var(--red)' },
  test:    { background: 'var(--bg3)', color: 'var(--t2)', borderColor: 'var(--bdr2)' },
  ok:      { background: 'var(--grn-d, rgba(21,194,106,.12))', color: 'var(--grn)', borderColor: 'var(--grn-b, var(--grn))' },
  missing: { background: 'var(--orn-d, rgba(230,160,60,.12))', color: 'var(--orn, #e8a020)', borderColor: 'var(--orn-b, var(--bdr2))' },
  bad:     { background: 'var(--red-d, rgba(255,90,74,.1))', color: 'var(--red)', borderColor: 'var(--red-b, var(--red))' },
  muted:   { background: 'transparent', color: 'var(--t3)', borderColor: 'var(--bdr2)' },
};
function Chip({ tone = 'muted', title, children }) {
  return <span title={title} style={{ ...S.pill, ...CHIP_TONES[tone], whiteSpace: 'nowrap' }}>{children}</span>;
}

export default function AdminBillingManager() {
  const [companies, setCompanies] = useState([]);
  const [locations, setLocations] = useState([]);
  // merchant_adyen_accounts rows (whitelisted fields) by platform location
  // id, from the bulk adyen_accounts read. null = the read failed (an older
  // payments-admin build): the rows then say "status unknown" rather than
  // painting every venue amber.
  const [adyenByLoc, setAdyenByLoc] = useState(null);
  // ops locations.venue_code by platform location id (the Adyen store
  // reference; rides on the same bulk read, or is read from the ops
  // locations directly when that read failed).
  const [venueCodes, setVenueCodes] = useState({});
  const [rowsNote, setRowsNote] = useState(null);
  const [platformDefaults, setPlatformDefaults] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [filterCompanyId, setFilterCompanyId] = useState('');
  const [search, setSearch] = useState(() => ssGet(SS_SEARCH));
  const [expandedId, setExpandedId] = useState(() => ssGet(SS_EXPANDED));

  // The bulk Adyen read on its own, so a link or a flip refreshes the chips
  // without reloading the whole page.
  const loadAdyenRows = useCallback(async (locs) => {
    const list = locs ?? [];
    const ids = list.map((l) => l.id);
    if (!ids.length) { setAdyenByLoc({}); setVenueCodes({}); setRowsNote(null); return; }
    try {
      const r = await callPaymentsAdmin('adyen_accounts', { location_ids: ids });
      const m = {};
      (r.accounts ?? []).forEach((row) => { if (row?.location_id) m[row.location_id] = row; });
      setAdyenByLoc(m);
      setVenueCodes(r.venue_codes ?? {});
      setRowsNote(Array.isArray(r.notes) && r.notes.length ? r.notes.join(' ') : null);
    } catch (e) {
      setAdyenByLoc(null);
      setRowsNote(`The row status could not be read (${e.message}). Redeploy payments-admin for the Linked, Holder, KYC and Payouts chips; a venue's detail still loads when expanded.`);
      // The venue codes straight from the ops locations, with the signed in
      // super_admin token (the Companies section reads them the same way).
      try {
        const opsIds = Array.from(new Set(list.map((l) => l.ops_location_id || l.id)));
        const { data } = await supabase.from('locations').select('id, venue_code').in('id', opsIds);
        const byOps = {};
        (data ?? []).forEach((o) => { if (o.venue_code) byOps[o.id] = o.venue_code; });
        const codes = {};
        list.forEach((l) => { const c = byOps[l.ops_location_id || l.id]; if (c) codes[l.id] = c; });
        setVenueCodes(codes);
      } catch { setVenueCodes({}); }
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!platformSupabase) {
      setError('Platform Supabase not configured (VITE_PLATFORM_SUPABASE_URL / _ANON_KEY missing).');
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [{ data: cos, error: coErr }, adyenDef] = await Promise.all([
        platformSupabase.from('companies').select('id, name').order('name'),
        // platform_settings can be unreadable to the anon platform client, so
        // the Adyen defaults come through the service-role payments-admin fn.
        callPaymentsAdmin('adyen_pricing', {}).catch(e => { console.warn('[billing] adyen defaults failed', e?.message); return null; }),
      ]);
      if (coErr) throw coErr;
      setCompanies(cos ?? []);
      const merged = {};
      if (adyenDef?.defaults) {
        merged.default_adyen_markup_percent = adyenDef.defaults.default_markup_percent;
        merged.default_adyen_markup_fixed_pence = adyenDef.defaults.default_markup_fixed_pence;
        merged.default_adyen_rate_card = adyenDef.defaults.rate_card ?? null;
        merged.adyen_rate_card_ready = adyenDef.rate_card_ready !== false;
        // Can the server keep a debit rate (17 Sep 2026)? An older deploy
        // would drop the two debit rows in silence, so they stay read only.
        merged.adyen_debit_ready = serverKnowsDebit(adyenDef);
      }
      if (Object.keys(merged).length) setPlatformDefaults(prev => ({ ...prev, ...merged }));

      // No `country` here: platform locations has no such column, and a bad
      // column fails the whole query (no venue rows at all). online_slug is
      // real (migration 20260508) and feeds the search box.
      let q = platformSupabase.from('locations').select('id, name, company_id, timezone, payment_processor, ops_location_id, address, currency, online_slug').order('name');
      if (filterCompanyId) q = q.eq('company_id', filterCompanyId);
      const { data: locs, error: locErr } = await q;
      if (locErr) throw locErr;
      setLocations(locs ?? []);
      await loadAdyenRows(locs ?? []);
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setLoading(false);
    }
  }, [filterCompanyId, loadAdyenRows]);

  useEffect(() => { refresh(); }, [refresh]);

  const companyName = (id) => companies.find(c => c.id === id)?.name ?? '(unknown)';
  const toggleRow = (id) => setExpandedId((cur) => { const next = cur === id ? '' : id; ssSet(SS_EXPANDED, next); return next; });
  const onSearch = (value) => { setSearch(value); ssSet(SS_SEARCH, value); };

  const shown = locations.filter((loc) => matchesVenueSearch({
    name: loc.name, venue_code: venueCodes[loc.id], online_slug: loc.online_slug, company: companyName(loc.company_id), id: loc.id,
  }, search));

  return (
    <div style={S.page}>
      <h1 style={S.h1}>Processing: accounts and pricing</h1>
      <div style={S.sub}>The Adyen link found by venue code, and the card rates each venue pays.</div>

      {/* Platform-wide defaults */}
      <PlatformDefaultsPanel
        defaults={platformDefaults}
        onSave={(next) => { setPlatformDefaults(next); }}
        onError={setError}
      />

      <div style={{ display: 'flex', gap: 10, marginBottom: 14, alignItems: 'center', flexWrap: 'wrap' }}>
        <select
          value={filterCompanyId}
          onChange={e => setFilterCompanyId(e.target.value)}
          style={{ ...S.input, width: 260 }}
        >
          <option value="">All companies ({companies.length})</option>
          {companies.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <input
          type="search"
          value={search}
          onChange={(e) => onSearch(e.target.value)}
          placeholder="Search name, venue code or slug"
          aria-label="Search venues"
          style={{ ...S.input, width: 280 }}
        />
        <button onClick={refresh} disabled={loading} style={{ ...S.btn, ...S.btnGhost }}>
          {loading ? 'Loading…' : '↻ Refresh'}
        </button>
        <div style={{ marginLeft: 'auto', fontSize: 12, color: 'var(--t3)' }}>
          {search ? `${shown.length} of ${locations.length}` : locations.length} venue{locations.length === 1 ? '' : 's'}
        </div>
      </div>

      {error && (typeof error === 'string'
        ? <div style={S.errorBox}>{error}</div>
        : <div style={S.errorBox}><ErrorNote text={error.text} detail={error.detail} /></div>)}
      {rowsNote && !error && <div style={S.warnBox}>{rowsNote}</div>}

      {!error && locations.length === 0 && !loading && (
        <div style={{ ...S.card, color: 'var(--t3)', textAlign: 'center', padding: 40 }}>No locations found.</div>
      )}
      {!error && locations.length > 0 && shown.length === 0 && (
        <div style={{ ...S.card, color: 'var(--t3)', textAlign: 'center', padding: 30 }}>No venue matches &ldquo;{search}&rdquo;.</div>
      )}

      {shown.length > 0 && (
        <div style={{ ...S.card, padding: 0, overflow: 'hidden' }}>
          {shown.map(loc => (
            <VenueRow
              key={loc.id}
              location={loc}
              companyName={companyName(loc.company_id)}
              venueCode={venueCodes[loc.id] || null}
              adyenRow={adyenByLoc ? (adyenByLoc[loc.id] ?? null) : null}
              adyenKnown={adyenByLoc !== null}
              expanded={expandedId === loc.id}
              onToggle={() => toggleRow(loc.id)}
            >
              <VenueDetail
                location={loc}
                venueCode={venueCodes[loc.id] || null}
                adyenRow={adyenByLoc ? (adyenByLoc[loc.id] ?? null) : null}
                defaults={platformDefaults}
                onError={setError}
                onAdyenChanged={() => loadAdyenRows(locations)}
              />
            </VenueRow>
          ))}
        </div>
      )}
    </div>
  );
}

// ─── Platform-wide defaults panel ─────────────────────────────────────────
// ServOS Payments (Adyen): the DEFAULT TIERED RATE CARD (four payment types, each % + pence) used wherever a
// venue has no override. The old flat default stays on file as the legacy
// card-present fallback until this card is saved.
function PlatformDefaultsPanel({ defaults, onSave, onError }) {
  // Collapsed by default (10 Sep 2026): the venues are the page.
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  // What we know about OUR Adyen accounts: the balance platform id per
  // environment and region (payments-admin platform_settings), read on open.
  const [known, setKnown] = useState(null);   // null = not read, { rows, available, warning } or { error }
  useEffect(() => {
    if (!open || known !== null) return;
    let live = true;
    callPaymentsAdmin('platform_settings', {})
      .then((r) => { if (live) setKnown(r); })
      .catch((e) => { if (live) setKnown({ error: e.message }); });
    return () => { live = false; };
  }, [open, known]);
  const [drc, setDrc] = useState(cardToState(defaults.default_adyen_rate_card));
  const [busy, setBusy] = useState(false);
  // A rate above the usual limit asked once: the sentences, and Save again sends it.
  const [overLimit, setOverLimit] = useState(null);

  useEffect(() => {
    setDrc(cardToState(defaults.default_adyen_rate_card));
    setOverLimit(null);
  }, [defaults]);

  const legacyPct = defaults.default_adyen_markup_percent;
  const legacyFix = defaults.default_adyen_markup_fixed_pence;
  const hasLegacy = legacyPct != null || legacyFix != null;
  // The old rate only applies while the default card leaves in person blank.
  const defaultInPerson = defaults.default_adyen_rate_card?.card_present;
  const inPersonBlank = !defaultInPerson || (defaultInPerson.percent == null && defaultInPerson.fixed_pence == null);

  // Blank default field → the old platform rate, in person only.
  const fallbackFor = (tierId, field) => {
    if (tierId === 'card_present' && hasLegacy) {
      const v = field === 'percent' ? legacyPct : legacyFix;
      return { value: v == null ? null : Number(v), label: 'old platform rate' };
    }
    return { value: null, label: null };
  };

  const drcCheck = rateCardProblems(stateToCard(drc));

  const save = async () => {
    const card = stateToCard(drc);
    const check = rateCardProblems(card);
    if (check.errors.length) return;
    const confirmOver = Array.isArray(overLimit) && overLimit.length > 0;
    if (check.overLimit.length && !confirmOver) { setOverLimit(check.overLimit.map((x) => x.text)); return; }
    setBusy(true);
    try {
      // The Adyen rate card goes through the service role fn (platform_settings
      // is not reliably writable from the anon platform client). The card this
      // editor opened rides as expected_rate_card.
      await callPaymentsAdmin('adyen_pricing', {
        set: true, rate_card: card, expected_rate_card: stateToCard(cardToState(defaults.default_adyen_rate_card)),
        ...(confirmOver ? { over_limit: true } : {}),
      });
      onSave({ ...defaults, default_adyen_rate_card: card });
      setOverLimit(null);
      setEditing(false);
    } catch (e) {
      const d = e?.data || {};
      if (d.over_limit) setOverLimit(Array.isArray(d.lines) && d.lines.length ? d.lines : [d.error]);
      else if (d.changed) onError({ text: 'The default rates changed since you opened them. Open them again.', detail: null });
      else if (d.invalid) onError({ text: d.error || 'The default rates could not be saved.', detail: Array.isArray(d.lines) ? d.lines.join(' ') : null });
      else onError({ text: 'The platform defaults could not be saved.', detail: e?.message || null });
    } finally {
      setBusy(false);
    }
  };

  // What the SAVED default card resolves to per row, the same walk the editor
  // and the server do (a blank debit row reads its credit row's rate).
  const savedDefaultState = cardToState(defaults.default_adyen_rate_card);
  const resolvedDefault = (tierId) => {
    const view = rowView(savedDefaultState, tierId, fallbackFor);
    return { pct: view.effPct, fix: view.effFix, typed: view.typed };
  };

  const bpRows = Array.isArray(known?.rows) ? known.rows : [];
  const bpLine = (r) => `${r.environment === 'live' ? 'Live' : 'Test'} ${r.region}`;

  return (
    <div style={{ ...S.card, borderColor: 'var(--acc-b)', background: 'var(--acc-d)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 16, flexWrap: 'wrap' }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <div style={{ ...TITLE, color: 'var(--acc)', marginBottom: 4 }}>
            Platform defaults
          </div>
          <div style={{ ...PLAIN, color: 'var(--t1)', marginBottom: 8 }}>
            The standard card rates a venue pays when it has no rates of its own, and the Adyen accounts we know.
          </div>
          {open && (
            <div style={{ marginBottom: 12 }}>
              <div style={{ ...TITLE, marginBottom: 4 }}>Adyen platform name <span style={BRACK}>(balance platform)</span></div>
              {known === null && <div style={QUIET}>Reading what is known.</div>}
              {known?.error && <ErrorNote text="What ServOS knows about Adyen could not be read." detail={known.error} />}
              {known && !known.error && known.available === false && <div style={{ ...PLAIN, color: 'var(--orn, #e8a020)' }}>One database step is waiting on ServOS, so nothing is known yet.</div>}
              {known && !known.error && known.available !== false && bpRows.length === 0 && <div style={QUIET}>No Adyen platform name is known yet. The first venue read on each account teaches it.</div>}
              {bpRows.map((r) => (
                <div key={`${r.environment}-${r.region}`} style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 15, margin: '3px 0', flexWrap: 'wrap' }}>
                  <span style={{ color: 'var(--t3)', minWidth: 80 }}>{bpLine(r)}</span>
                  <code style={{ fontFamily: 'var(--font-mono, monospace)', fontSize: 13, color: r.balance_platform_id ? 'var(--t1)' : 'var(--t4)' }}>{r.balance_platform_id || 'not known'}</code>
                  {r.merchant_accounts > 0 && <span style={{ color: 'var(--t3)' }}>{r.merchant_accounts} Adyen account{r.merchant_accounts === 1 ? '' : 's'} seen</span>}
                </div>
              ))}
            </div>
          )}
          {open && !editing && (
            <div style={{ display: 'grid', gap: 10 }}>
              <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
                {TIERS.map(t => {
                  const r = resolvedDefault(t.id);
                  return <Stat key={t.id} label={t.label} value={fmtRate(r.pct, r.fix)} accent={r.pct != null || r.fix != null} />;
                })}
              </div>
              {hasLegacy && inPersonBlank && (
                <div style={QUIET}>
                  An old rate is on file for in person payments: {fmtRate(legacyPct, legacyFix)}. It applies until you type an in person rate here.
                </div>
              )}
              {defaults.adyen_rate_card_ready === false && (
                <div>
                  <div style={{ ...PLAIN, color: 'var(--orn, #e8a020)' }}>Rates cannot be saved yet. One database update is waiting on ServOS.</div>
                  <IdRow label="Database update" value="20260821b_adyen_rate_card.sql" />
                </div>
              )}
            </div>
          )}
          {open && editing && (
            <div style={{ display: 'grid', gap: 14, maxWidth: 640 }}>
              <div>
                <div style={TITLE}>Standard card rates: what a venue pays per payment type</div>
                <RateCardRows big value={drc} onChange={(v) => { setDrc(v); setOverLimit(null); }} fallbackFor={fallbackFor} debitReady={defaults.adyen_debit_ready === true} />
                {drcCheck.errors.map((e) => <div key={e.text} style={{ ...PLAIN, color: 'var(--red)', marginTop: 6 }}>{e.text}</div>)}
                {Array.isArray(overLimit) && overLimit.length > 0 && (
                  <div style={{ marginTop: 8 }}>
                    {overLimit.map((l) => <div key={l} style={{ ...PLAIN, color: 'var(--orn, #e8a020)' }}>{l}</div>)}
                    <div style={QUIET}>Press Save defaults again to keep it.</div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          {!open && <button onClick={() => setOpen(true)} style={{ ...S.btn, ...S.btnGhost }} aria-expanded={false}>Show</button>}
          {open && !editing && <>
            <button onClick={() => setEditing(true)} style={{ ...S.btn, ...S.btnGhost }}>Edit defaults</button>
            <button onClick={() => setOpen(false)} style={{ ...S.btn, ...S.btnGhost }} aria-expanded>Hide</button>
          </>}
          {open && editing && <>
            <button onClick={() => setEditing(false)} disabled={busy} style={{ ...S.btn, ...S.btnGhost }}>Cancel</button>
            <button onClick={save} disabled={busy || drcCheck.errors.length > 0} style={{ ...S.btn, ...S.btnPrim }}>{busy ? 'Saving' : 'Save defaults'}</button>
          </>}
        </div>
      </div>
    </div>
  );
}

// ─── SaaS plans panel (v5.7.4) ─────────────────────────────────────────────
// One row per venue: plan dropdown, additional devices, Delivery apps add on, and a
// live monthly total. All pricing comes from the SERVER catalog returned by
// the saas_pricing get action (no client-side pricing constants), so the
// preview here always matches what the edge fn writes to monthly_fee.
// Peter invoices SaaS manually through the CRM; this only records the plan and
// reports the money. Volume bands and device allowances are advisory: the
// server sends a recommended plan and a devices-over flag, shown quietly under
// each row, never enforced.
// 27 Oct 2026: one catalog per currency (GBP, USD). The server names each
// venue's currency and sends catalogs[currency]; every price on this row is
// shown in that currency (fmt below), never a hard coded pound sign.
// planPrice: a whole plan price for the dropdown ("Starter £99", "Full $399").
const planPrice = (n, cur) => {
  const code = String(cur || 'GBP').toUpperCase();
  try {
    return new Intl.NumberFormat(code === 'GBP' ? 'en-GB' : 'en-US', { style: 'currency', currency: code, maximumFractionDigits: 0 }).format(Number(n) || 0);
  } catch { return `${Number(n) || 0} ${code}`; }
};

// SaasPlansPanel (one list of every venue) was replaced on 10 Sep 2026 by
// VenuePlanPanel inside each expanded venue (Plan), below AdyenBlock.

// The Delivery apps add on (Deliveroo, Uber Eats, Just Eat, DoorDash, Grubhub through
// UrbanPiper) was the HubRise add on. The server names it delivery_apps now; the old
// names are read too while a server from before is still deployed.
const appsPrice = (catalog) => (catalog?.delivery_apps_monthly !== undefined ? catalog.delivery_apps_monthly : catalog?.hubrise_monthly);
const appsOnFor = (venue) => !!(venue.delivery_apps ?? venue.hubrise);
const appsDetectedFor = (venue) => (venue.delivery_apps_detected ?? venue.hubrise_detected) === true;

function SaasVenueRow({ venue, catalog, deviceNote, onSaved, onError }) {
  const cur = String(catalog?.currency || venue.currency || 'GBP').toUpperCase();
  // A catalog with no Delivery apps price does not offer it, and the
  // server refuses it on for that venue.
  const appsOffered = appsPrice(catalog) != null;
  // A stored plan outside the catalog (legacy or hand-set) is kept as-is, not
  // silently coerced to Free: the row would be born dirty and one Save click
  // would rewrite the venue's fee with no warning. Saving requires picking a
  // real plan; the dropdown shows the stored value until then.
  const planKnown = venue.plan in (catalog?.plans ?? {});
  const [plan, setPlan] = useState(venue.plan);
  const [extra, setExtra] = useState(String(venue.extra_devices ?? 0));
  const [apps, setApps] = useState(appsOnFor(venue));
  const [state, setState] = useState('idle');   // idle | saving | saved | error
  const [errMsg, setErrMsg] = useState(null);

  // Keep the inputs in step with the server when the panel refreshes.
  // Deriving state from a changed prop DURING render is the React-sanctioned
  // pattern (not an effect). After a save this is a visual no-op because the
  // reloaded values equal what was just typed.
  const [seen, setSeen] = useState({ plan: venue.plan, extra: venue.extra_devices ?? 0, apps: appsOnFor(venue) });
  if (seen.plan !== venue.plan || seen.extra !== (venue.extra_devices ?? 0) || seen.apps !== appsOnFor(venue)) {
    setSeen({ plan: venue.plan, extra: venue.extra_devices ?? 0, apps: appsOnFor(venue) });
    setPlan(venue.plan);
    setExtra(String(venue.extra_devices ?? 0));
    setApps(appsOnFor(venue));
  }

  const planDef = catalog?.plans?.[plan];
  const extraNum = extra === '' ? 0 : Math.max(0, Math.round(Number(extra) || 0));
  // Live preview from the SERVER catalog, the same sum the edge fn writes.
  const appsOn = appsOffered && apps;
  const total = (planDef?.monthly ?? 0) + extraNum * (catalog?.extra_device_monthly ?? 0) + (appsOn ? (appsPrice(catalog) ?? 0) : 0);
  const dirty = plan !== venue.plan || extraNum !== (venue.extra_devices ?? 0) || appsOn !== appsOnFor(venue);
  const planSelectable = plan in (catalog?.plans ?? {});

  const allowance = (planDef?.devices ?? 0) + extraNum;
  const devCount = venue.devices?.count ?? 0;
  const byType = venue.devices?.by_type ?? {};
  const typeSummary = Object.entries(byType).map(([t, n]) => `${n} ${t}`).join(', ');

  const save = async () => {
    setState('saving'); setErrMsg(null);
    try {
      await callPaymentsAdmin('saas_pricing', { set: true, location_id: venue.location_id, plan, extra_devices: extraNum, delivery_apps: appsOn });
      setState('saved');
      setTimeout(() => setState(s => (s === 'saved' ? 'idle' : s)), 2500);
      onSaved?.();
    } catch (e) {
      setState('error'); setErrMsg(e.message);
      onError?.(`SaaS plan save failed for ${venue.name}: ${e.message}`);
    }
  };

  return (
    <div style={{ padding: '12px 0', borderTop: '1px solid var(--bdr)', marginTop: 10 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 160px', minWidth: 160 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--t1)' }}>{venue.name}</div>
          <div style={{ fontSize: 10.5, color: 'var(--t4)', fontFamily: 'var(--font-mono, monospace)' }}>{venue.location_id}</div>
        </div>
        <div>
          <label style={S.label}>Plan</label>
          <select value={plan} onChange={e => setPlan(e.target.value)} style={{ ...S.input, width: 170 }}>
            {!planKnown && <option value={venue.plan}>{venue.plan} (not in catalog)</option>}
            {Object.entries(catalog?.plans ?? {}).filter(([key, p]) => !p.legacy || key === venue.plan).map(([key, p]) => (
              <option key={key} value={key}>{p.monthly > 0 ? `${p.label} ${planPrice(p.monthly, cur)}` : p.label}</option>
            ))}
          </select>
          {!planSelectable && (
            <div style={{ fontSize: 10.5, color: 'var(--orn, #e8a020)', marginTop: 3 }}>
              Stored plan is not in the catalog. Pick a plan to update this venue.
            </div>
          )}
        </div>
        <div>
          <label style={S.label}>Additional devices</label>
          <input type="number" step="1" min="0" max="500" value={extra}
            onChange={e => setExtra(e.target.value)} style={{ ...S.input, ...S.inputMono, width: 110 }} />
          <div style={{ fontSize: 10.5, color: 'var(--t4)', marginTop: 3 }}>
            {planPrice(catalog?.extra_device_monthly ?? 39, cur)} each
            {catalog?.extra_device_price_to_confirm && <span style={{ color: 'var(--orn, #e8a020)', fontWeight: 700 }}> (price to confirm)</span>}
          </div>
        </div>
        {appsOffered && (
          <div>
            <label style={S.label}>Delivery apps add on</label>
            <label style={{ display: 'flex', gap: 7, alignItems: 'center', fontSize: 13, color: 'var(--t1)', cursor: 'pointer', padding: '8px 0' }}>
              <input type="checkbox" checked={apps} onChange={e => setApps(e.target.checked)} />
              Delivery apps
            </label>
            <div style={{ fontSize: 10.5, color: 'var(--t4)' }}>{planPrice(appsPrice(catalog), cur)} per month</div>
          </div>
        )}
        <div style={{ minWidth: 110 }}>
          <label style={S.label}>Monthly total</label>
          {/* Unchanged: the fee on file, which the CRM sync sets to what the venue is really billed (v5.12.183).
              While editing: the catalog preview of what Save would write. */}
          <div style={{ fontSize: 17, fontWeight: 800, color: 'var(--acc)', padding: '6px 0' }}>{fmt(dirty && planSelectable ? total : (venue.monthly_fee ?? total ?? 0), cur)}</div>
          {!dirty && venue.monthly_fee != null && Number(venue.monthly_fee) === 0 && (
            <div style={{ fontSize: 10.5, color: 'var(--orn, #e8a020)' }}>Not billed in the CRM yet</div>
          )}
          {!dirty && Number(venue.monthly_fee) > 0 && planSelectable && Math.abs(Number(venue.monthly_fee) - total) > 0.005 && (
            <div style={{ fontSize: 10.5, color: 'var(--t4)' }}>Billed in the CRM (list price {fmt(total, cur)})</div>
          )}
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', paddingBottom: 4 }}>
          <button onClick={save} disabled={state === 'saving' || !dirty || !planSelectable} style={{ ...S.btn, ...(dirty && planSelectable ? S.btnPrim : S.btnGhost) }}>
            {state === 'saving' ? 'Saving…' : 'Save'}
          </button>
          {state === 'saved' && <span style={{ fontSize: 12, color: 'var(--grn)', fontWeight: 700 }}>✓ Saved</span>}
          {state === 'error' && <span style={{ fontSize: 12, color: 'var(--red)' }} title={errMsg || undefined}>Save failed</span>}
        </div>
      </div>

      {/* Context: devices, this month's volume, advisories. Quiet, not alarms. */}
      <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center', marginTop: 7, fontSize: 11.5, color: 'var(--t3)' }}>
        <span title={deviceNote || undefined}>
          {devCount} paired device{devCount === 1 ? '' : 's'}{typeSummary ? ` (${typeSummary})` : ''} · plan covers {allowance}
        </span>
        <span>Card volume this month: {fmt((venue.volume_minor ?? 0) / 100, cur)}</span>
        {venue.recommended_plan && (
          <span style={{ padding: '2px 8px', borderRadius: 99, background: 'var(--orn-d, rgba(230,160,60,.12))', color: 'var(--orn, #e8a020)', border: '1px solid var(--orn-b, var(--bdr2))', fontWeight: 700 }}>
            Volume suggests {catalog?.plans?.[venue.recommended_plan]?.label ?? venue.recommended_plan}
          </span>
        )}
        {venue.devices_over && (
          <span style={{ padding: '2px 8px', borderRadius: 99, background: 'var(--orn-d, rgba(230,160,60,.12))', color: 'var(--orn, #e8a020)', border: '1px solid var(--orn-b, var(--bdr2))', fontWeight: 700 }}>
            {venue.devices_over.count} devices paired, plan covers {venue.devices_over.allowance}
          </span>
        )}
        {appsOffered && appsDetectedFor(venue) && !apps && (
          <span title="This venue is connected to the delivery apps but the add on is not ticked.">Delivery apps connected</span>
        )}
      </div>
    </div>
  );
}


// ─── Compact venue row (OWNER RULE 2) ──────────────────────────────────────
// One line per venue: name and company, the venue code, then the chips. The
// chips are derived from the bulk adyen_accounts row (adyenAdminRows.js), so
// the list makes no Adyen call at all; the detail below loads on expand.
function VenueRow({ location, companyName, venueCode, adyenRow, adyenKnown, expanded, onToggle, children }) {
  let chips;
  if (adyenKnown) {
    const s = adyenVenueStatus(adyenRow, location);
    const c = s.chips;
    chips = (
      <>
        <Chip tone="muted" title={c.region.title}>{c.region.label}</Chip>
        <Chip tone={c.environment.tone} title={c.environment.title}>{c.environment.label}</Chip>
        <Chip tone={c.linked.tone} title={c.linked.title}>{c.linked.label}</Chip>
        <Chip tone={c.holder.tone} title={c.holder.title}>{c.holder.label}</Chip>
        <Chip tone={c.kyc.tone} title={c.kyc.title}>{c.kyc.label}</Chip>
        <Chip tone={c.payouts.tone} title={c.payouts.title}>{c.payouts.label}</Chip>
      </>
    );
  } else {
    chips = <Chip tone="muted" title="The bulk row read failed; expand the venue for its live detail">Adyen · status unknown</Chip>;
  }
  const onKey = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onToggle(); } };
  return (
    <div style={{ borderBottom: '1px solid var(--bdr)' }}>
      <div
        role="button" tabIndex={0} aria-expanded={expanded} onClick={onToggle} onKeyDown={onKey}
        style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '9px 14px', cursor: 'pointer', background: expanded ? 'var(--bg2)' : 'transparent', minHeight: 44, boxSizing: 'border-box' }}>
        <span style={{ width: 12, color: 'var(--t3)', fontSize: 12, flexShrink: 0 }}>{expanded ? '▾' : '▸'}</span>
        <div style={{ flex: '1 1 220px', minWidth: 0 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: 'var(--t1)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{location.name}</div>
          <div style={{ fontSize: 11, color: 'var(--t3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
            {companyName}{location.online_slug ? ` · ${location.online_slug}` : ''}
          </div>
        </div>
        <code style={{ fontSize: 11.5, color: venueCode ? 'var(--t2)' : 'var(--t4)', fontFamily: 'var(--font-mono, monospace)', letterSpacing: '.04em', flexShrink: 0 }}
          title={venueCode ? 'Venue code, the Adyen store reference' : 'This venue has no code yet'}>
          {venueCode || 'no code'}
        </code>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end', flex: '0 1 auto' }}>{chips}</div>
      </div>
      {expanded && <div style={{ padding: '0 14px 16px' }}>{children}</div>}
    </div>
  );
}

// ─── Expanded venue detail ────────────────────────────────────────────────
function VenueDetail({ location, venueCode, adyenRow, defaults, onError, onAdyenChanged }) {
  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 16, margin: '6px 0 12px', flexWrap: 'wrap' }}>
        <div style={{ fontSize: 11, color: 'var(--t4)', fontFamily: 'var(--font-mono, monospace)' }}>{location.id}</div>
      </div>

      <AdyenBlock location={location} venueCode={venueCode} adyenRow={adyenRow} defaults={defaults} onError={onError} onRowChanged={onAdyenChanged} />
    </div>
  );
}

// ─── Adyen block: LIVE status, asked of the server, never hardcoded ─────────
const AdyenRow = ({ ok, children }) => (
  <div style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
    <span style={{ color: ok ? 'var(--grn, #15C26A)' : 'var(--t4)', fontWeight: 700 }}>{ok ? '✓' : '·'}</span>
    <span style={{ color: ok ? 'var(--t1)' : 'var(--t3)' }}>{children}</span>
  </div>
);

// ─── Adyen block (owner, 10 Sep 2026) ──────────────────────────────────────
// Inside an expanded Adyen venue, in this order:
//   (a) the go live flow (AdyenGoLiveFlow, driven by golive_state)
//   (b) Card rates: the venue's rate card editor with Save (RateCardRows,
//       the same editor the flow's Edit rates opens)
//   (c) Plan: the SaaS plan (unchanged, now inside the venue)
//   (d) Advanced, collapsed: the environment and region controls, the Adyen
//       connection, the ids Adyen gave us as grey rows with Copy, and the
//       manual link reduced to a merchant account select and a store select
// Nothing here makes a store, starts onboarding, configures splits or sets up
// a payout: the flow owns all of that, one step at a time.
const BOX = { marginTop: 14, padding: '14px 16px', borderRadius: 12, background: 'var(--bg2)', border: '1px solid var(--bdr2)' };
// Body text 15px or more (owner rule); section titles in plain case, never
// 11px capitals; the Adyen word in small grey brackets.
const PLAIN = { fontSize: 15, color: 'var(--t2)', lineHeight: 1.5 };
const QUIET = { fontSize: 15, color: 'var(--t3)', lineHeight: 1.5 };
const TITLE = { fontSize: 16, fontWeight: 700, color: 'var(--t1)', marginBottom: 6, display: 'block' };
const BRACK = { fontSize: 13, fontWeight: 400, color: 'var(--t3)' };

// A grey monospace id with a Copy button. Never inside a sentence.
function IdRow({ label, value }) {
  const [copied, setCopied] = useState(false);
  if (!value) return null;
  const copy = async () => {
    try { await navigator.clipboard.writeText(String(value)); setCopied(true); setTimeout(() => setCopied(false), 1400); }
    catch { /* clipboard blocked: the id is on screen to read */ }
  };
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '4px 0', flexWrap: 'wrap' }}>
      <span style={{ fontSize: 15, color: 'var(--t3)', minWidth: 170 }}>{label}</span>
      <code style={{ fontSize: 13, color: 'var(--t3)', fontFamily: 'var(--font-mono, monospace)', wordBreak: 'break-all' }}>{value}</code>
      <button type="button" onClick={copy} style={{ background: 'transparent', border: '1px solid var(--bdr2)', borderRadius: 6, color: 'var(--t3)', fontSize: 12, padding: '2px 8px', cursor: 'pointer', fontFamily: 'inherit' }}>{copied ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

// One plain sentence, with the raw answer behind a small Show detail
// (10 Sep 2026): a database or HTTP message is never glued into the sentence.
function ErrorNote({ text, detail, tone = 'bad', style }) {
  const [open, setOpen] = useState(false);
  if (!text) return null;
  const color = tone === 'warn' ? 'var(--orn, #e8a020)' : tone === 'ok' ? 'var(--grn)' : 'var(--red)';
  return (
    <div style={{ fontSize: 15, lineHeight: 1.5, color, ...style }}>
      <div>{text}</div>
      {detail && (
        <>
          <button type="button" onClick={() => setOpen((v) => !v)}
            style={{ background: 'none', border: 0, padding: 0, color: 'inherit', textDecoration: 'underline', cursor: 'pointer', fontSize: 15, fontFamily: 'inherit' }}>
            {open ? 'Hide detail' : 'Show detail'}
          </button>
          {open && <div style={{ fontSize: 13, fontFamily: 'var(--font-mono, monospace)', wordBreak: 'break-word', marginTop: 4 }}>{detail}</div>}
        </>
      )}
    </div>
  );
}

// The ids Adyen gave us, from the bulk adyen_accounts row, in plain words.
const ADYEN_ID_ROWS = [
  ['store_id', 'Payments location'],
  ['merchant_account', 'Adyen account'],
  ['account_holder_id', 'Adyen business account'],
  ['balance_account_id', 'Where the money lands'],
  ['legal_entity_id', 'Registered company'],
  ['split_profile_id', 'Rates on Adyen'],
  ['transfer_instrument_id', 'Bank account'],
  ['business_line_id', 'Business line'],
  ['payout_sweep_id', 'Daily payout'],
];

function AdyenBlock({ location, venueCode, adyenRow, defaults, onError, onRowChanged }) {
  const [st, setSt] = useState(null);   // null=loading, {error} or the adyen-checkout status payload
  // envRev: bumped by ANY change, so the connection line and the rates
  // re-read the venue. linkRev and flowRev point the OTHER way round, so
  // nothing reads itself twice: the flow reloads itself after its own actions
  // and bumps linkRev (the environment line re-reads); the environment line
  // reloads itself after its own flips and bumps flowRev (the flow re-reads).
  const [envRev, setEnvRev] = useState(0);
  const [linkRev, setLinkRev] = useState(0);
  const [flowRev, setFlowRev] = useState(0);
  const callTerminalAdmin = useMemo(() => terminalAdminFor(location), [location.id, location.ops_location_id]);   // eslint-disable-line react-hooks/exhaustive-deps
  const envChanged = () => { setEnvRev((n) => n + 1); setFlowRev((n) => n + 1); onRowChanged?.(); };
  const linkChanged = () => { setEnvRev((n) => n + 1); setLinkRev((n) => n + 1); onRowChanged?.(); };

  // ── Recheck KYC with Adyen ────────────────────────────────────────────────
  // Peter, 22 Sep 2026, on Coffee Boy Preston: "KYC invalid I have fixed and it
  // hasnt rechecked". He was right twice over. Nothing rechecks: the portal
  // stopped calling this action on 10 Sep, and Adyen's balance platform webhook
  // has never delivered for any of the six new Coffee Boy accounts
  // (last_webhook_at null on every one). The panel was showing a snapshot taken
  // when the onboarding link was opened, and it would have shown it for ever.
  //
  // This respects OWNER RULE 0: 'status' READS Adyen and re-stamps our copy. It
  // creates nothing, links nothing and enables nothing, so it is not one of the
  // onboarding actions that rule keeps off this screen.
  const [kyc, setKyc] = useState({ busy: false, line: null });
  const recheckKyc = async () => {
    setKyc({ busy: true, line: null });
    try {
      const answer = await callAdyenOnboard('status', { location_id: location.id });
      setKyc({ busy: false, line: kycRecheckLine(answer) });
      onRowChanged?.();          // the KYC chip on the row re-reads
      setEnvRev((n) => n + 1);   // and so does this panel
    } catch (e) {
      setKyc({ busy: false, line: 'Could not reach Adyen: ' + (e?.message || e) });
    }
  };
  const currency = String(location.currency || 'GBP').toUpperCase();
  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const { data: session } = await supabase.auth.getSession();
        // location_id (platform id) makes the fn answer for THIS venue: its
        // environment ('test' | 'live', per venue since 7 Sep 2026), its keys,
        // its store. wallets:true asks for one extra /paymentMethods probe, so
        // the go live flow can say whether Adyen OFFERS Apple Pay and Google
        // Pay on this venue. Admin only: the checkout never asks.
        const res = await fetch(`${FUNCTIONS_URL}/adyen-checkout`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${session?.session?.access_token || ''}` },
          body: JSON.stringify({ action: 'status', location_id: location.id, wallets: true }),
        });
        const j = await res.json();
        if (live) setSt(j.error ? { error: j.error } : j);
      } catch (e) { if (live) setSt({ error: e.message }); }
    })();
    return () => { live = false; };
  }, [location.id, envRev]);

  // (b) The venue's rate card. merchant_adyen_accounts is service-role-only,
  // so reads AND writes go through payments-admin adyen_pricing. Re-read
  // after any change (the flow's Edit rates saves through the same action).
  const [acct, setAcct] = useState(null);      // adyen_pricing get result (null = loading)
  const [rc, setRc] = useState(emptyCard());
  const [savedCard, setSavedCard] = useState(emptyCard());
  const [busy, setBusy] = useState(false);
  const [savedAt, setSavedAt] = useState(null);

  useEffect(() => {
    let live = true;
    (async () => {
      try {
        const r = await callPaymentsAdmin('adyen_pricing', { location_id: location.id });
        if (!live) return;
        setAcct(r);
        const st0 = cardToState(r?.account?.rate_card);
        setRc(st0);
        setSavedCard(st0);
      } catch (e) { if (live) { setAcct({ error: e.message }); } }
    })();
    return () => { live = false; };
  }, [location.id, envRev]);

  // Blank venue field: the platform default card, then (in person only) the
  // legacy flat markup, the same chain the server resolves with.
  const fallbackFor = (tierId, field) => {
    const defRow = acct?.defaults?.rate_card?.[tierId] ?? defaults?.default_adyen_rate_card?.[tierId];
    const defVal = defRow?.[field];
    if (defVal != null) return { value: Number(defVal), label: 'platform default' };
    if (tierId === 'card_present') {
      const legacyVenue = field === 'percent' ? acct?.account?.markup_percent : acct?.account?.markup_fixed_pence;
      if (legacyVenue != null) return { value: Number(legacyVenue), label: 'old venue rate' };
      const legacyDef = field === 'percent'
        ? (acct?.defaults?.default_markup_percent ?? defaults?.default_adyen_markup_percent)
        : (acct?.defaults?.default_markup_fixed_pence ?? defaults?.default_adyen_markup_fixed_pence);
      if (legacyDef != null) return { value: Number(legacyDef), label: 'old platform rate' };
    }
    return { value: null, label: null };
  };

  const dirty = acct && !acct.error && !cardsEqual(rc, savedCard);
  const legacyVenuePct = acct?.account?.markup_percent;
  const legacyVenueFix = acct?.account?.markup_fixed_pence;
  const hasVenueLegacy = (legacyVenuePct != null || legacyVenueFix != null) && rc.card_present?.percent === '' && rc.card_present?.fixed_pence === '';
  // What this box says about the card: a refusal or a stale save, one plain
  // sentence with the raw answer behind Show detail; and a rate above the
  // usual limit asked once (Save again keeps it).
  const [rateProblem, setRateProblem] = useState(null);   // { text, detail, file }
  const [rateOver, setRateOver] = useState(null);         // [sentence]
  const rcCheck = rateCardProblems(stateToCard(rc));

  const savePricing = async () => {
    const card = stateToCard(rc);
    const check = rateCardProblems(card);
    setRateProblem(null);
    if (check.errors.length) return;
    const confirmOver = Array.isArray(rateOver) && rateOver.length > 0;
    if (check.overLimit.length && !confirmOver) { setRateOver(check.overLimit.map((x) => x.text)); return; }
    setBusy(true);
    try {
      // The card this box OPENED rides as expected_rate_card: a card changed
      // meanwhile (the flow's Edit rates, another admin) is never overwritten.
      await callPaymentsAdmin('adyen_pricing', {
        set: true, location_id: location.id, rate_card: card, expected_rate_card: stateToCard(savedCard),
        ...(confirmOver ? { over_limit: true } : {}),
      });
      setSavedCard(rc);
      setRateOver(null);
      setAcct(prev => ({ ...prev, account: { ...(prev?.account ?? {}), exists: true, rate_card: card } }));
      setSavedAt(Date.now()); setTimeout(() => setSavedAt(null), 2500);
      // The flow's step 5 reads the resolved card, so it reads again (and an
      // open Edit rates there closes, it held the old card).
      setFlowRev((n) => n + 1);
    } catch (e) {
      const d = e?.data || {};
      if (d.over_limit) setRateOver(Array.isArray(d.lines) && d.lines.length ? d.lines : [d.error]);
      else if (d.changed) {
        setRateProblem({ text: 'The rates changed since you opened them. They are shown again, so check them and save.', detail: null });
        setEnvRev((n) => n + 1);
      } else if (d.invalid) setRateProblem({ text: d.error || 'The rates could not be saved.', detail: Array.isArray(d.lines) ? d.lines.join(' ') : null });
      else if (d.migration_file) setRateProblem({ text: d.error || 'Rates cannot be saved yet. One database update is waiting on ServOS.', detail: null, file: d.migration_file });
      else setRateProblem({ text: 'The rates could not be saved. Try again in a moment.', detail: e?.message || null });
    }
    finally { setBusy(false); }
  };

  return (
    <>
      {/* (a) The guided flow: six steps, one open at a time, one primary
          button each. It owns the pull by reference, the store create, the
          merchant picker, going live, the card rates on Adyen, the payouts
          and the web addresses. */}
      {/* (0) Ask Adyen what it thinks RIGHT NOW. Everything else on this screen
          reads our stored copy, which only changes when somebody opens an
          onboarding link or a webhook arrives, and for the newest venues no
          webhook ever has. */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', margin: '0 0 12px' }}>
        <button onClick={recheckKyc} disabled={kyc.busy}
          style={{ ...S.btn, ...S.btnGhost, ...(kyc.busy ? { opacity: 0.6, cursor: 'default' } : {}) }}>
          {kyc.busy ? 'Asking Adyen…' : '↻ Recheck KYC with Adyen'}
        </button>
        {kyc.line ? (
          <span style={{ fontSize: 12, color: 'var(--t2)', lineHeight: 1.5, flex: 1, minWidth: 240 }}>{kyc.line}</span>
        ) : (
          <span style={{ fontSize: 11, color: 'var(--t4)' }}>
            Reads Adyen and updates what this screen shows. It changes nothing at Adyen.
          </span>
        )}
      </div>

      <AdyenGoLiveFlow
        location={location}
        venueCode={venueCode}
        callAdmin={callTerminalAdmin}
        callPayments={callPaymentsAdmin}
        wallets={st && !st.error ? (st.wallets || null) : null}
        onChanged={linkChanged}
        refreshKey={flowRev}
      />

      {/* (b) Card rates: what the venue pays per payment type. Blank means the
          platform default applies. The same resolved card drives what the
          ledger stamps and what the flow applies on Adyen. */}
      <div style={BOX}>
        <div style={TITLE}>Card rates</div>
        <div style={{ ...PLAIN, marginBottom: 12 }}>What the venue pays per payment type. Blank means the platform default applies.</div>
        {acct == null && <div style={QUIET}>Loading the rates.</div>}
        {acct?.error && <ErrorNote text="The rates could not be read. Try again in a moment." detail={acct.error} />}
        {acct && !acct.error && (
          <>
            <RateCardRows big value={rc} onChange={(v) => { setRc(v); setRateOver(null); }} fallbackFor={fallbackFor} currency={currency} debitReady={serverKnowsDebit(acct)} />
            {rcCheck.errors.map((e) => <div key={e.text} style={{ ...PLAIN, color: 'var(--red)', marginTop: 6 }}>{e.text}</div>)}
            {Array.isArray(rateOver) && rateOver.length > 0 && (
              <div style={{ marginTop: 8 }}>
                {rateOver.map((l) => <div key={l} style={{ ...PLAIN, color: 'var(--orn, #e8a020)' }}>{l}</div>)}
                <div style={QUIET}>Press Save the rates again to keep it.</div>
              </div>
            )}
            {hasVenueLegacy && (
              <div style={{ ...QUIET, marginTop: 8 }}>
                An old rate is on file for this venue’s in person payments: {fmtRate(legacyVenuePct, legacyVenueFix, currency)}. It applies until you type an in person rate above.
              </div>
            )}
            {acct.rate_card_ready === false && (
              <div style={{ marginTop: 8 }}>
                <div style={{ ...PLAIN, color: 'var(--orn, #e8a020)' }}>Rates cannot be saved yet. One database update is waiting on ServOS.</div>
                <IdRow label="Database update" value="20260821b_adyen_rate_card.sql" />
              </div>
            )}
            {rateProblem && (
              <div style={{ marginTop: 8 }}>
                <ErrorNote text={rateProblem.text} detail={rateProblem.detail} />
                {rateProblem.file && <IdRow label="Database update" value={rateProblem.file} />}
              </div>
            )}
            <div style={{ ...QUIET, margin: '10px 0 12px' }}>
              The venue sees these rates read only in Back Office, under Card payments. Saving does not change what Adyen takes. Write these rates to Adyen below, or from step 5 of the flow.
            </div>
            <SaveRow busy={busy} dirty={dirty && rcCheck.errors.length === 0} savedAt={savedAt}
              label="Save the rates" busyLabel="Saving"
              onSave={savePricing}
              onReset={() => { setRc(savedCard); setRateOver(null); setRateProblem(null); }}
            />
            {/* 15 Oct 2026: what Adyen charges now, writing the rates to Adyen,
                and card type data on the webhook. All actions on
                adyen-terminal-admin; nothing here changes the card above. */}
            <AdyenRatesPanel
              callAdmin={callTerminalAdmin}
              rates={acct.rates ?? null}
              live={st && !st.error ? st.environment === 'live' : String(adyenRow?.environment || '') === 'live'}
              onWritten={() => { setEnvRev((n) => n + 1); setFlowRev((n) => n + 1); }}
            />
          </>
        )}
      </div>

      {/* (c) Plan: the SaaS plan, unchanged, inside the venue. */}
      <VenuePlanPanel location={location} onError={onError} />

      {/* (d) Advanced, collapsed. */}
      <AdvancedPanel
        location={location}
        adyenRow={adyenRow}
        st={st}
        callTerminalAdmin={callTerminalAdmin}
        onEnvChanged={envChanged}
        linkRev={linkRev}
        onManualSaved={() => { linkChanged(); setFlowRev((n) => n + 1); }}
      />
    </>
  );
}

// ─── Plan (SaaS), one venue (10 Sep 2026) ──────────────────────────────────
// The saas_pricing read answers every venue at once (the catalog, the plan,
// the devices, the volume), so it is read ONCE per page and shared between
// the expanded venues; a save reads it again. subscriptions is an OPS table,
// so the venue is matched on its ops id.
let saasShared = null;
const loadSaas = (force = false) => {
  if (force || !saasShared) {
    saasShared = callPaymentsAdmin('saas_pricing', {}).catch((e) => { saasShared = null; throw e; });
  }
  return saasShared;
};

function VenuePlanPanel({ location, onError }) {
  const [data, setData] = useState(null);   // null = loading, {error} or the saas_pricing get payload
  // rev: bumped after a save so the shared read runs again.
  const [rev, setRev] = useState(0);
  useEffect(() => {
    let live = true;
    (async () => {
      let next;
      try { next = await loadSaas(rev > 0); }
      catch (e) { next = { error: e.message }; }
      if (live) setData(next);
    })();
    return () => { live = false; };
  }, [rev]);
  const opsId = location.ops_location_id || location.id;
  const venue = (data?.venues ?? []).find((v) => v.location_id === opsId || v.location_id === location.id) || null;
  return (
    <div style={BOX}>
      <div style={TITLE}>Plan</div>
      <div style={{ ...QUIET, marginBottom: 6 }}>Set automatically from the CRM, matched by its ServOS ID: the venue's monthly invoice, or its signed quote before the first invoice. A venue the CRM does not bill shows 0. A change made here is replaced at the next daily sync.</div>
      {data == null && <div style={QUIET}>Loading the plan.</div>}
      {data?.error && <ErrorNote text="The plan could not be read. Try again in a moment." detail={data.error} />}
      {data && !data.error && data.typed === false && (
        <div style={{ ...QUIET, padding: 10, borderRadius: 8, background: 'var(--orn-d, rgba(230,160,60,.12))', color: 'var(--orn, #e8a020)', border: '1px solid var(--orn-b, var(--bdr2))' }}>
          <div>{data.migration_note || 'Plans cannot be saved yet. One database update is waiting on ServOS.'}</div>
          <IdRow label="Database update" value={data.migration_file || '20260822_saas_plans.sql'} />
        </div>
      )}
      {data && !data.error && data.typed !== false && !venue && <div style={QUIET}>This venue has no plan row yet.</div>}
      {data && !data.error && data.typed !== false && venue && (
        <SaasVenueRow venue={venue} catalog={data.catalogs?.[venue.currency] ?? data.catalog} deviceNote={data.device_count_note} onSaved={() => setRev((n) => n + 1)} onError={onError} />
      )}
    </div>
  );
}

// ─── Advanced (10 Sep 2026), collapsed ─────────────────────────────────────
function AdvancedPanel({ location, adyenRow, st, callTerminalAdmin, onEnvChanged, linkRev, onManualSaved }) {
  const [open, setOpen] = useState(false);
  const row = adyenRow || {};
  const idRows = ADYEN_ID_ROWS.filter(([key]) => !!row[key]);
  const liveVenue = st && !st.error ? st.environment === 'live' : String(row.environment || '') === 'live';
  return (
    <div style={BOX}>
      <button
        type="button"
        style={{ ...S.btn, ...S.btnGhost, padding: '6px 12px', fontSize: 15 }}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}>
        {open ? '▾' : '▸'} Advanced
      </button>
      {open && (
        <div style={{ marginTop: 12 }}>
          <div style={{ ...QUIET, marginBottom: 4 }}>The environment and region, the Adyen connection, the ids Adyen gave us, and a manual link.</div>

          {/* The region select and the environment switch. ServOS internal:
              going live is the flow's fourth step, so this only brings a
              live venue back to test. */}
          <AdyenEnvironmentControls
            opsLocationId={location.ops_location_id || null}
            platformLocationId={location.id}
            venueName={location.name}
            callAdmin={callTerminalAdmin}
            onChanged={onEnvChanged}
            refreshKey={linkRev}
          />

          {/* The Adyen connection, as adyen-checkout status answers it. */}
          <div style={{ ...BOX, background: 'var(--bg1)' }}>
            <div style={TITLE}>Adyen connection</div>
            {!st && <div style={QUIET}>Checking the Adyen connection.</div>}
            {st && (st.error || !st.configured) && (
              <ErrorNote tone="warn" text="Adyen is not reachable on this environment, so card payments refuse safely here." detail={st.error || null} />
            )}
            {st && !st.error && st.configured && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <span style={{ ...PLAIN, color: 'var(--t1)', fontWeight: 700 }}>Adyen is connected.</span>
                  <span
                    title={liveVenue ? 'Live, real money at this venue' : 'Test cards only at this venue'}
                    style={{ ...S.pill, ...(liveVenue ? { background: 'var(--red)', color: '#fff', borderColor: 'var(--red)' } : {}) }}>
                    {liveVenue ? 'LIVE' : 'TEST'}
                  </span>
                </div>
                <AdyenRow ok={st.online}>{st.online ? 'Online shop payments go through Adyen.' : 'Online shop payments are not set up yet.'}</AdyenRow>
                <AdyenRow ok={st.inPerson}>{st.inPerson ? 'A card reader is paired for the POS.' : 'No card reader is paired for the POS yet.'}</AdyenRow>
                <IdRow label="Adyen account" value={st.merchantAccount} />
              </div>
            )}
          </div>

          {/* The ids Adyen gave us, grey and monospace, with Copy. */}
          <div style={{ ...BOX, background: 'var(--bg1)' }}>
            <div style={TITLE}>The ids Adyen gave us</div>
            {idRows.length === 0 && <div style={QUIET}>Adyen has given us no ids for this venue yet. The flow above finds them.</div>}
            {idRows.map(([key, label]) => <IdRow key={key} label={label} value={row[key]} />)}
          </div>

          <ManualLink location={location} adyenRow={adyenRow} onSaved={onManualSaved} />
        </div>
      )}
    </div>
  );
}

// ─── The manual link (10 Sep 2026): a merchant account and a store, picked ──
// from Adyen's own lists, for a venue the flow cannot find by its code. No
// typed ids: the business account, where the money lands, the registered
// company and the rates on Adyen are pulled by the flow, never pasted.
function ManualLink({ location, adyenRow, onSaved }) {
  const [form, setForm] = useState(null);       // null = closed
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);         // { kind, text }
  const [merchants, setMerchants] = useState(null);   // null = not read, [] = could not
  const [stores, setStores] = useState(null);         // stores of the chosen merchant
  const openForm = () => {
    if (merchants === null) {
      callAdyenOnboard('list_merchants', { location_id: location.id })
        .then((r) => setMerchants(r?.merchants || []))
        .catch(() => setMerchants([]));
    }
    setMsg(null);
    setForm({ merchant_account: adyenRow?.merchant_account || '', store_id: adyenRow?.store_id || '', region: null });
  };
  const kindStyle = (kind) => kind === 'ok'
    ? { background: 'var(--grn-d)', color: 'var(--grn)', border: '1px solid var(--grn-b)' }
    : kind === 'warning'
    ? { background: 'var(--orn-d, rgba(230,160,60,.12))', color: 'var(--orn)', border: '1px solid var(--orn-b, var(--bdr2))' }
    : { background: 'var(--red-d)', color: 'var(--red)', border: '1px solid var(--red-b)' };
  const save = async () => {
    setBusy(true); setMsg(null);
    try {
      const fields = { merchant_account: form.merchant_account, store_id: form.store_id };
      // The region rides only when the merchant pick decided it, or the venue
      // has no row yet: sending it on every save was refused until the region
      // migration ran, even when only the store changed (8 Sep 2026).
      if (form.region && (!adyenRow || form.region !== adyenRow.region)) fields.region = form.region;
      const r = await callAdyenOnboard('save_manual', { location_id: location.id, ...fields });
      if (r.ok) {
        setForm(null);
        setMsg(r.warning
          ? { kind: 'warning', text: 'The Adyen details are saved. The server said something else as well.', detail: r.warning }
          : { kind: 'ok', text: 'The Adyen details are saved for this venue.' });
        onSaved?.();
      } else {
        setMsg(r.kind === 'warning'
          ? { kind: 'warning', text: 'The Adyen details are saved. The server said something else as well.', detail: r.message || r.error || null }
          : { kind: 'error', text: 'The Adyen details could not be saved.', detail: r.message || r.error || null });
      }
    } catch (e) { setMsg({ kind: 'error', text: 'The Adyen details could not be saved.', detail: e.message }); }
    finally { setBusy(false); }
  };
  return (
    <div style={{ ...BOX, background: 'var(--bg1)' }}>
      <div style={TITLE}>Manual link</div>
      <div style={{ ...QUIET, marginBottom: 10 }}>The flow finds the venue by its code. Use this only when the venue has a different code on Adyen.</div>
      {msg && (
        <div style={{ padding: 10, borderRadius: 8, marginBottom: 10, ...kindStyle(msg.kind) }}>
          <ErrorNote text={msg.text} detail={msg.detail} tone={msg.kind === 'ok' ? 'ok' : msg.kind === 'warning' ? 'warn' : 'bad'} />
        </div>
      )}
      {!form && <button style={{ ...S.btn, ...S.btnGhost, fontSize: 15 }} disabled={busy} onClick={openForm}>Pick the Adyen account and payments location</button>}
      {form && (
        <div>
          <div style={{ marginBottom: 10 }}>
            <div style={{ ...TITLE, fontSize: 15 }}>Adyen account</div>
            {merchants === null ? (
              <div style={QUIET}>Reading the list from Adyen.</div>
            ) : merchants.length ? (
              <select style={{ ...S.input, fontSize: 15 }} value={form.merchant_account || ''}
                onChange={(e) => {
                  const pick = merchants.find((m) => m.id === e.target.value);
                  // The merchant's own country decides the endpoint, so the
                  // region follows the choice instead of being guessed again.
                  setForm((f) => ({ ...f, merchant_account: e.target.value, store_id: '', region: pick ? (pick.country === 'US' ? 'US' : 'UK') : null }));
                  setStores(null);
                  if (e.target.value) {
                    callAdyenOnboard('list_stores', { location_id: location.id, merchant_account: e.target.value })
                      .then((r) => {
                        const list = r?.stores || [];
                        setStores(list);
                        // The store whose reference is this venue's code is picked for you.
                        const hit = list.find((st) => st.suggested);
                        if (hit) setForm((f) => ({ ...f, store_id: hit.id }));
                      })
                      .catch(() => setStores([]));
                  }
                }}>
                <option value="">Pick one</option>
                {merchants.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}{m.country ? ` (${m.country})` : ''}{m.status && m.status !== 'active' ? ` (${m.status})` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <div style={{ ...PLAIN, color: 'var(--orn, #e8a020)' }}>The Adyen accounts could not be read.</div>
            )}
          </div>
          <div style={{ marginBottom: 12 }}>
            <div style={{ ...TITLE, fontSize: 15 }}>Payments location</div>
            {!form.merchant_account ? (
              <div style={QUIET}>Pick an Adyen account first.</div>
            ) : stores === null ? (
              <div style={QUIET}>Reading the payments locations on that account.</div>
            ) : stores.length ? (
              <select style={{ ...S.input, fontSize: 15 }} value={form.store_id || ''}
                onChange={(e) => setForm((f) => ({ ...f, store_id: e.target.value }))}>
                <option value="">Pick one</option>
                {stores.map((st) => (
                  <option key={st.id} value={st.id}>
                    {st.reference || st.id}{st.description ? `: ${st.description}` : ''}
                    {st.suggested ? '   (matches this venue)' : ''}
                    {st.status && st.status !== 'active' ? `  (${st.status})` : ''}
                  </option>
                ))}
              </select>
            ) : (
              <div style={{ ...PLAIN, color: 'var(--orn, #e8a020)' }}>No payments locations were found on that account.</div>
            )}
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button style={{ ...S.btn, ...S.btnPrim, opacity: busy ? 0.6 : 1 }} disabled={busy || !form.merchant_account} onClick={save}>
              {busy ? 'Saving' : 'Save the Adyen details'}
            </button>
            <button style={{ ...S.btn, ...S.btnGhost }} disabled={busy} onClick={() => setForm(null)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Small shared pieces ───────────────────────────────────────────────────
// label and busyLabel: the Card rates box says "Save the rates", the same
// words as the flow's editor.
function SaveRow({ busy, dirty, savedAt, onSave, onReset, label = 'Save pricing', busyLabel = 'Saving…' }) {
  return (
    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
      <button onClick={onSave} disabled={busy || !dirty} style={{ ...S.btn, ...(dirty ? S.btnPrim : S.btnGhost) }}>
        {busy ? busyLabel : label}
      </button>
      <button onClick={onReset} disabled={busy || !dirty} style={{ ...S.btn, ...S.btnGhost }}>Reset</button>
      {savedAt && <span style={{ fontSize: 12, color: 'var(--grn)', fontWeight: 700 }}>✓ Saved</span>}
    </div>
  );
}

function Stat({ label, value, accent }) {
  return (
    <div>
      <div style={{ fontSize: 10, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.06em', marginBottom: 2, fontWeight: 700 }}>{label}</div>
      <div style={{ fontSize: 14, fontWeight: 700, color: accent ? 'var(--acc)' : 'var(--t1)' }}>{value}</div>
    </div>
  );
}

function fmt(n, c = 'GBP') {
  const code = (c || 'GBP').toUpperCase();
  try {
    return new Intl.NumberFormat(code === 'GBP' ? 'en-GB' : 'en-US', {
      style: 'currency', currency: code, minimumFractionDigits: 2,
    }).format(Number(n ?? 0));
  } catch { return `${code} ${Number(n ?? 0).toFixed(2)}`; }
}

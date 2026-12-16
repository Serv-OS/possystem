// v5.5.109 — BO → Online Ordering config page.
// Dedicated page for configuring everything customer-facing about online +
// QR ordering: which menu to expose, branding (logo / colors / hero), per-
// location operational settings (collection lead time, delivery on/off),
// plus the live customer URLs.
//
// Slug + enable toggles still live in Location Settings (they sit alongside
// timezone / business day / opening hours which are also operator-side
// config). This page is the "front-of-house" view of the online product.

import { useEffect, useRef, useState } from 'react';
import { platformSupabase, supabase, getLocationId } from '../../lib/supabase';
import { saveLocation } from '../../lib/locationAdmin';
import { CUSTOMER_ROOT, customerUrl, groupOrderUrl } from '../../lib/env';
import { pickBrandVenue } from '../../lib/groupBrand';
import { getVenueUberConfig } from '../../lib/delivery/deliveryConfig';
import { renderTableQrJpeg, qrFileName, saveHref, buildQrPdf, savePdf } from '../../lib/tableQr';
import { prepMinutes } from '../../lib/prepTime';
import { TIP_DEFAULTS, normaliseTipRule, parsePctList } from '../../lib/tipping';
import MenuTranslations from './MenuTranslations';
import { patchBranding } from '../../lib/locationAdmin';
import { COUNTER_PATH, COUNTER_DEFAULT_LABEL, COUNTER_LABEL_MAX, counterCollect, counterCollectPatch } from '../../lib/counterOrder';
import { callGiftPublic } from '../../surfaces/gift/giftHelpers';
import { Icon } from '../../components/ServOSIcons';
// 5.12.57: the tab money labels use the venue's own symbol, never a typed pound.
import { currencySymbol } from '../../lib/currency';
import { activeRegionPack } from '../../lib/regionPack';
import { activeText, activeWord } from '../../lib/venueWords.js';   // 5.12.313: UK and US words

// Icon sitting inline before button or line text.
const IC_INLINE = { display:'inline-block', verticalAlign:'-2px', marginRight:6 };

// Reuses the existing receipt-assets bucket with an online/ prefix so logo
// + hero uploads don't collide with the receipt branding's logo/QR assets.
const ASSET_BUCKET = 'receipt-assets';

async function uploadOnlineAsset(file, locationId, kind) {
  const ext = (file.name.split('.').pop() || 'png').toLowerCase();
  const path = `locations/${locationId}/online/${kind}.${ext}`;
  const { error: upErr } = await supabase.storage
    .from(ASSET_BUCKET)
    .upload(path, file, { upsert: true, contentType: file.type });
  if (upErr) throw upErr;
  const { data: urlData } = supabase.storage.from(ASSET_BUCKET).getPublicUrl(path);
  // Cache-bust on replace so the customer surface picks up the new image
  return `${urlData.publicUrl}?t=${Date.now()}`;
}

const BLANK_BRANDING = {
  logo_url: '',
  hero_url: '',
  accent_color: '#E8743C',
  background:   '#0e0e10',
  foreground:   '#ffffff',
};

const ROOT = CUSTOMER_ROOT;

// 8 Oct 2026: canOpen is the Back Office section access rule (lib/boSections.js). A link to
// Location settings or the Menu manager becomes plain words for a login not shown that part.
export default function OnlineOrdering({ setSection, canOpen = () => true }) {
  const can = (s) => !!setSection && canOpen(s);
  // Decision 9.5 (4 Nov 2026): a US venue has no courier; its delivery words do not name one.
  const usVenue = activeRegionPack().country === 'US';
  const [loading, setLoading] = useState(true);
  const [saving, setSaving]   = useState(false);
  const [saved, setSaved]     = useState(false);
  const [error, setError]     = useState('');

  const [row,    setRow]      = useState(null);
  // Multi-site group ordering link — set when this venue's company has
  // more than one location ({ slug, name, count }); read-only, shown for copying.
  const [group,  setGroup]    = useState(null);
  const [menus,  setMenus]    = useState([]);
  const [branding, setBranding] = useState(BLANK_BRANDING);
  const [menuId, setMenuId]   = useState('');
  const [leadMin, setLeadMin] = useState(30);
  // v5.8.18: '' = 7 days (legacy), 0 = today only
  const [advanceDays, setAdvanceDays] = useState('');
  // v5.8.8: tipping, set on the module. Online and QR each own a rule.
  const [tipOnline, setTipOnline] = useState({ ...TIP_DEFAULTS.online });
  const [tipQr, setTipQr]         = useState({ ...TIP_DEFAULTS.qr });
  // v5.8.1: the busy prep rule. Blank means no rule, which is the default and
  // leaves the flat lead time behaving exactly as it always has.
  const [busyStepOrders, setBusyStepOrders]   = useState('');
  const [busyStepMinutes, setBusyStepMinutes] = useState('');
  const [busyMaxMinutes, setBusyMaxMinutes]   = useState('');
  const [deliveryModuleOn, setDeliveryModuleOn] = useState(null);  // null = not yet known
  const [deliveryOn, setDeliveryOn] = useState(false);
  // v5.5.959: the Gift cards / Loyalty pills were hardcoded enabled={true} — a fresh
  // venue with both OFF showed both ON. Read the REAL company-level flags; absent
  // config = OFF (the honest default for an unconfigured venue).
  const [giftOn, setGiftOn]       = useState(false);
  const [loyaltyOn, setLoyaltyOn] = useState(false);
  useEffect(() => {
    if (!row?.company_id || !platformSupabase) return;
    let alive = true;
    (async () => {
      try {
        // 29 Oct 2026 (v5.11.114): the gift pill said OFF at a venue whose gift cards were ON.
        // The direct Platform read is fenced by gift_brand_config's row policy (a company role row
        // the Back Office login does not hold), so it came back empty and the pill stayed OFF while
        // the public page, which reads through gift-branding-public, was selling. The pill now asks
        // the same question the public page asks, so the two can never disagree.
        const [g, l] = await Promise.all([
          callGiftPublic('gift-branding-public', { company_id: row.company_id }).catch(() => null),
          platformSupabase.from('loyalty_config').select('enabled').eq('company_id', row.company_id).maybeSingle(),
        ]);
        if (!alive) return;
        setGiftOn(!!g?.enabled);
        setLoyaltyOn(!!l?.data?.enabled);
      } catch { /* pills stay OFF — never claim a feature is live on a read failure */ }
    })();
    return () => { alive = false; };
  }, [row?.company_id]);
  // v5.5.147: QR ordering settings + table list for QR-code generator
  const [qrPaymentMode, setQrPaymentMode] = useState('pay_now');   // 'pay_now' | 'open_tab' | 'both'
  const [qrTableMode,   setQrTableMode]   = useState('confirm');    // 'fixed' | 'confirm' | 'free'
  const [qrServicePct,  setQrServicePct]  = useState(0);
  // v5.5.149: open-tab guardrails. Shown to customer + enforced on close.
  const [qrTabPreAuth,        setQrTabPreAuth]        = useState(100);   // £ held on the card when tab opens
  const [qrTabWarning,        setQrTabWarning]        = useState('Note: tabs left open at close-time may incur a surcharge.');
  const [qrTabSurchargePct,   setQrTabSurchargePct]   = useState(0);
  const [qrTabSurchargeFixed, setQrTabSurchargeFixed] = useState(0);
  const [qrTabForceCloseMin,  setQrTabForceCloseMin]  = useState(0);     // 0 = manual only
  // v5.11.97 Counter collect QR (lib/counterOrder.js): part of QR ordering, saved by this page's
  // Save (online_branding.collection through location-admin patch_branding). The kiosk's own
  // switch lives in Kiosk settings.
  const [counterQr,      setCounterQr]      = useState(false);
  const [counterQrLabel, setCounterQrLabel] = useState('');
  const counterQrSavedRef = useRef({ qr: false, label: '' });
  const [tables, setTables] = useState([]);
  const [downloading, setDownloading] = useState(false);
  const [uploadingLogo, setUploadingLogo] = useState(false);
  const [uploadingHero, setUploadingHero] = useState(false);
  const [opsLocId, setOpsLocId] = useState(null);
  const [showTranslations, setShowTranslations] = useState(false);   // v5.11.81 menu languages
  const logoInputRef = useRef(null);
  const heroInputRef = useRef(null);

  // ── Load ──────────────────────────────────────────────────────────────────
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const _opsLocId = await getLocationId().catch(() => null);
        if (alive) setOpsLocId(_opsLocId);
        const opsLocId = _opsLocId;

        // Menus — from OPS DB. They're per-location and BO is authenticated to ops.
        if (opsLocId && supabase) {
          const { data: m } = await supabase.from('menus')
            .select('id, name, is_default, is_active').eq('location_id', opsLocId)
            .order('is_default', { ascending: false }).order('name');
          if (alive) setMenus(m || []);
        }

        // Platform location row — the home of online_branding / online_menu_id / etc
        if (platformSupabase) {
          const select = 'id, name, company_id, online_slug, online_enabled, qr_enabled, online_menu_id, online_branding, online_collection_lead_min, online_delivery_enabled';
          // v5.8.1: read SEPARATELY. Adding these to the select above would make
          // the whole row come back empty on any venue whose migration has not
          // run, and this screen would look broken rather than just missing a
          // setting.
          let r = null;
          if (opsLocId) {
            const r1 = await platformSupabase.from('locations').select(select).eq('ops_location_id', opsLocId).maybeSingle();
            r = r1.data;
            if (!r) {
              const r2 = await platformSupabase.from('locations').select(select).eq('id', opsLocId).maybeSingle();
              r = r2.data;
            }
          }
          if (!alive) return;
          setRow(r);
          if (r) {
            const cc = counterCollect(r);
            const ccLabel = r.online_branding?.collection?.label || '';
            setCounterQr(cc.qr); setCounterQrLabel(ccLabel);
            counterQrSavedRef.current = { qr: cc.qr, label: ccLabel };
            setBranding({
              ...BLANK_BRANDING,
              ...(r.online_branding || {}),
            });
            setMenuId(r.online_menu_id || '');
            setLeadMin(typeof r.online_collection_lead_min === 'number' ? r.online_collection_lead_min : 30);
            // v5.8.6: the busy rule has to be read HERE, in its own defensive
            // select. The select above never asked for these three columns, so
            // r.online_busy_* was always undefined and the boxes rendered blank
            // on every reload. The operator then saved the page and the blanks
            // were written back as null, silently deleting a rule they had set.
            // That is why every venue read null. Same separate-read pattern as
            // the qr_* block below, so a venue whose migration has not run
            // still gets the rest of the page.
            try {
              const { data: busy } = await platformSupabase
                .from('locations')
                .select('online_busy_step_orders, online_busy_step_minutes, online_busy_max_minutes')
                .eq('id', r.id).maybeSingle();
              if (busy) {
                setBusyStepOrders(busy.online_busy_step_orders ?? '');
                setBusyStepMinutes(busy.online_busy_step_minutes ?? '');
                setBusyMaxMinutes(busy.online_busy_max_minutes ?? '');
              }
            } catch { /* columns not migrated yet — blank means "no rule" */ }
            // v5.8.18: advance-order limit, own defensive read for the same reason.
            try {
              const { data: adv } = await platformSupabase
                .from('locations').select('online_advance_days').eq('id', r.id).maybeSingle();
              if (adv) setAdvanceDays(adv.online_advance_days == null ? '' : String(adv.online_advance_days));
            } catch { /* not migrated — legacy 7 days */ }
            // v5.8.8: tipping_config, its own read for the same reason.
            try {
              const { data: t } = await platformSupabase
                .from('locations').select('tipping_config').eq('id', r.id).maybeSingle();
              const cfg = t?.tipping_config && typeof t.tipping_config === 'object' ? t.tipping_config : {};
              setTipOnline(normaliseTipRule(cfg.online, TIP_DEFAULTS.online));
              setTipQr(normaliseTipRule(cfg.qr, TIP_DEFAULTS.qr));
            } catch { /* not migrated — defaults stand */ }
            setDeliveryOn(!!r.online_delivery_enabled);
            // v5.7.98: delivery on the storefront is meaningless without the
            // delivery module, which owns the radius, the pricing and the
            // courier. Read it so the toggle can tell the truth rather than
            // letting a venue advertise a service it cannot perform.
            getVenueUberConfig(await getLocationId())
              .then((d) => setDeliveryModuleOn(!!d?.config?.enabled))
              .catch(() => setDeliveryModuleOn(null));
            // v5.5.147: probe QR settings separately so a missing-column error
            // (migration not run yet) doesn't break the rest of this page.
            try {
              const { data: qr } = await platformSupabase
                .from('locations')
                .select('qr_payment_mode, qr_table_mode, qr_service_charge_pct')
                .eq('id', r.id).maybeSingle();
              if (qr) {
                setQrPaymentMode(qr.qr_payment_mode || 'pay_now');
                setQrTableMode(qr.qr_table_mode || 'confirm');
                setQrServicePct(Number(qr.qr_service_charge_pct) || 0);
              }
            } catch { /* columns not migrated yet — defaults stand */ }
            // v5.5.149: open-tab guardrail settings — separate defensive
            // SELECT so missing columns from a partial migration don't
            // poison the rest of the page load.
            try {
              const { data: tab } = await platformSupabase
                .from('locations')
                .select('qr_tab_pre_auth_amount, qr_tab_warning_message, qr_tab_left_open_surcharge_pct, qr_tab_left_open_surcharge_fixed, qr_tab_force_close_after_minutes')
                .eq('id', r.id).maybeSingle();
              if (tab) {
                if (tab.qr_tab_pre_auth_amount != null) setQrTabPreAuth(Number(tab.qr_tab_pre_auth_amount));
                if (tab.qr_tab_warning_message)         setQrTabWarning(tab.qr_tab_warning_message);
                if (tab.qr_tab_left_open_surcharge_pct != null)   setQrTabSurchargePct(Number(tab.qr_tab_left_open_surcharge_pct));
                if (tab.qr_tab_left_open_surcharge_fixed != null) setQrTabSurchargeFixed(Number(tab.qr_tab_left_open_surcharge_fixed));
                if (tab.qr_tab_force_close_after_minutes != null) setQrTabForceCloseMin(Number(tab.qr_tab_force_close_after_minutes));
              }
            } catch { /* columns not migrated — defaults stand */ }
            // Multi-site group ordering link — when this venue's company has more
            // than one location, surface the one-link-for-the-group landing page
            // (/order/<companies.slug>) for copying. Defensive: any failure just
            // hides the card.
            try {
              if (r.company_id) {
                const [{ data: co }, { data: locs }] = await Promise.all([
                  platformSupabase.from('companies').select('id, name, slug').eq('id', r.company_id).maybeSingle(),
                  platformSupabase.from('locations').select('id, name, online_enabled, online_slug, online_branding').eq('company_id', r.company_id).order('name'),
                ]);
                const count = (locs || []).length;
                if (alive && co?.slug && count > 1) {
                  // The same rule the group page uses, so the card names the venue
                  // whose Menu appearance the page actually wears.
                  const brandVenue = pickBrandVenue(locs, (locs || []).filter(v => v.online_enabled && v.online_slug).map(v => v.id));
                  setGroup({ slug: co.slug, name: co.name, count, brandVenue: brandVenue?.name || null, brandHasHero: !!brandVenue?.online_branding?.hero_url });
                }
              }
            } catch { /* group link is optional */ }
          }
        }
        // v5.5.147/148/152: load floor-plan tables. floor_tables schema is
        // (id, location_id, label, x, y, w, h, shape, max_covers, section,
        // sort_order) — there is NO parent_id column, so v5.5.148 silently
        // failed the SELECT and left the QR table list empty. Now selecting
        // only columns we know exist.
        if (opsLocId && supabase) {
          const { data: rows, error: tErr } = await supabase
            .from('floor_tables')
            .select('id, label, sort_order')
            .eq('location_id', opsLocId)
            .order('sort_order');
          if (tErr) {
            console.warn('[OnlineOrdering] floor_tables load:', tErr.message);
          } else if (alive && rows?.length) {
            // v5.5.161: keep `label` nullable so we can DETECT auto-named
            // tables (no friendly label set in Floor Plan) and warn the
            // operator. The auto-generated `id` looks like `t-1776905944421`
            // which makes for a horrid QR URL like `/?t=t-1776905944421`
            // and an even worse "Table t-1776905944421" header on the QR
            // confirm screen. Customers expect to see "Table T4" or "Table 5".
            setTables(rows.map(t => {
              const rawLabel = t.label || '';
              const looksAutoNamed = !rawLabel || rawLabel === t.id || /^t-\d+$/i.test(rawLabel);
              return { id: t.id, label: looksAutoNamed ? null : rawLabel, isUnlabeled: looksAutoNamed };
            }));
          }
        }
      } catch (e) {
        console.error('[OnlineOrdering] load failed:', e);
        setError(e?.message || 'Load failed');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  // ── Upload handlers ──────────────────────────────────────────────────────
  // File picker → Supabase Storage upload → URL written back into branding
  // state. The user still needs to hit Save to persist the URL onto the
  // platform.locations row, but the image is uploaded immediately so the
  // preview updates and they don't lose their work if the page reloads.
  const handleUpload = async (file, kind, setUploading) => {
    if (!file) return;
    if (!opsLocId) { setError('No location resolved — set up Location Settings first.'); return; }
    if (file.size > 4 * 1024 * 1024) { setError(`${kind} must be under 4 MB.`); return; }
    setUploading(true); setError('');
    try {
      const url = await uploadOnlineAsset(file, opsLocId, kind);
      setBranding(b => ({ ...b, [kind === 'logo' ? 'logo_url' : 'hero_url']: url }));
    } catch (e) {
      console.error('[OnlineOrdering] upload failed:', e);
      setError(`${kind} upload failed: ${e?.message || e}`);
    } finally {
      setUploading(false);
    }
  };

  const save = async () => {
    if (!platformSupabase || !row || !opsLocId) {
      setError('No platform location loaded — open Location Settings first.');
      return;
    }
    setSaving(true); setError(''); setSaved(false);

    // v5.5.744: branding (logo / colours / header / background) is now edited ONLY in Menu appearance,
    // so the two screens can no longer clobber each other's online_branding. This screen keeps the
    // operational settings and deliberately does NOT write online_branding.
    // All three writes below go through the location-admin edge fn (service_role);
    // the browser no longer holds UPDATE on platform.locations. The fn resolves the
    // platform row from the ops id, so we pass opsLocId, not row.id.
    const { data, error: err } = await saveLocation(opsLocId, {
      online_menu_id:             menuId || null,
      online_collection_lead_min: Math.max(0, parseInt(leadMin, 10) || 0),
      online_advance_days: advanceDays === '' ? null : Math.max(0, Math.min(60, parseInt(advanceDays, 10) || 0)),
      online_busy_step_orders:  busyStepOrders  === '' ? null : Math.max(0, parseInt(busyStepOrders, 10) || 0),
      online_busy_step_minutes: busyStepMinutes === '' ? null : Math.max(0, parseInt(busyStepMinutes, 10) || 0),
      online_busy_max_minutes:  busyMaxMinutes  === '' ? null : Math.max(0, parseInt(busyMaxMinutes, 10) || 0),
      online_delivery_enabled:    !!deliveryOn,
      tipping_config: {
        online: normaliseTipRule(tipOnline, TIP_DEFAULTS.online),
        qr:     normaliseTipRule(tipQr, TIP_DEFAULTS.qr),
      },
    });
    // v5.11.97: stop at the first failed write, so the page never says "Save failed" after the
    // QR and Counter collect settings below did save.
    if (err || !data) {
      setSaving(false);
      setError(err ? (err.message || 'Save failed') : 'Update returned 0 rows — reload this page, the venue record may have moved.');
      return;
    }

    // v5.5.153: QR settings save now SURFACES errors to the BO UI instead
    // of silently swallowing them. Most common cause was the column
    // migration not having been run — settings appeared to save but the
    // customer surface kept reading defaults. Operator now sees a clear
    // "Run this SQL" message instead of a silent no-op.
    const qrCoreUpd = await saveLocation(opsLocId, {
      qr_payment_mode: qrPaymentMode,
      qr_table_mode: qrTableMode,
      qr_service_charge_pct: Math.max(0, Math.min(50, Number(qrServicePct) || 0)),
    });
    if (qrCoreUpd.error || !qrCoreUpd.data) {
      const msg = qrCoreUpd.error?.message || 'the platform DB returned no row';
      if (msg.includes('column') && msg.includes('schema')) {
        setError('QR settings can\'t save — DB migration missing. Run the SQL from the v5.5.151 changelog (qr_payment_mode / qr_table_mode / qr_service_charge_pct columns).');
      } else {
        setError('QR settings save failed: ' + msg);
      }
      setSaving(false);
      return;
    }
    const qrTabUpd = await saveLocation(opsLocId, {
      qr_tab_pre_auth_amount:           Math.max(0, Number(qrTabPreAuth) || 0),
      qr_tab_warning_message:           (qrTabWarning || '').trim() || null,
      qr_tab_left_open_surcharge_pct:   Math.max(0, Math.min(50, Number(qrTabSurchargePct) || 0)),
      qr_tab_left_open_surcharge_fixed: Math.max(0, Number(qrTabSurchargeFixed) || 0),
      qr_tab_force_close_after_minutes: Math.max(0, parseInt(qrTabForceCloseMin, 10) || 0),
    });
    if (qrTabUpd.error || !qrTabUpd.data) {
      const msg = qrTabUpd.error?.message || 'the platform DB returned no row';
      if (msg.includes('column') && msg.includes('schema')) {
        setError('Open-tab settings can\'t save — DB migration missing. Run the SQL from the v5.5.151 changelog (qr_tab_* columns).');
      } else {
        setError('Open-tab settings save failed: ' + msg);
      }
      setSaving(false);
      return;
    }

    // v5.11.97 Counter collect QR: sent only when it changed, through patch_branding (merged
    // server side, so nothing else on online_branding moves).
    const ccNow = { qr: counterQr === true, label: (counterQrLabel || '').replace(/\s+/g, ' ').trim() };
    const ccWas = counterQrSavedRef.current;
    if (ccNow.qr !== ccWas.qr || ccNow.label !== (ccWas.label || '').replace(/\s+/g, ' ').trim()) {
      const { data: b, error: be } = await patchBranding(opsLocId, counterCollectPatch(ccNow));
      if (be || !b) {
        setError(activeText('[[Counter collect]] QR could not save: ') + (be?.message || 'no answer') + '. Try again.');
        setSaving(false);
        return;
      }
      counterQrSavedRef.current = { qr: ccNow.qr, label: b.collection?.label || '' };
      setRow((r0) => (r0 ? { ...r0, online_branding: b } : r0));
    }

    setSaving(false);
    if (err) { setError(err.message || 'Save failed'); return; }
    if (!data) { setError('Update returned 0 rows — reload this page, the venue record may have moved.'); return; }

    // Sync local state to what was actually persisted. Branding is only re-synced
    // when the echo carries it — this screen never writes it, and blanking the
    // local copy would wipe the preview.
    if (data.online_branding) setBranding({ ...BLANK_BRANDING, ...data.online_branding });
    setMenuId(data.online_menu_id || '');
    setLeadMin(typeof data.online_collection_lead_min === 'number' ? data.online_collection_lead_min : 30);
    setBusyStepOrders(data.online_busy_step_orders ?? '');
    setBusyStepMinutes(data.online_busy_step_minutes ?? '');
    setBusyMaxMinutes(data.online_busy_max_minutes ?? '');
    setDeliveryOn(!!data.online_delivery_enabled);
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
  };

  if (loading) return <div style={{ padding:40, color:'var(--t4)', fontSize:13 }}>Loading…</div>;
  if (!row) return (
    <div style={S.page}>
      <div style={{ ...S.h1, display:'flex', alignItems:'center', gap:8 }}><Icon name="globe" size={20} />Online ordering</div>
      <div style={{ marginTop:16, padding:'12px 14px', background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:12, color:'var(--t3)', fontSize:13 }}>
        Couldn't load this location's online settings. {can('location') ? <>Open <button onClick={() => setSection('location')} style={S.link}>Location settings</button> to set up.</> : 'Ask the owner to check Location settings.'}
      </div>
    </div>
  );

  const slug = row.online_slug;
  const onlineUrl = slug ? `https://${slug}.${ROOT}` : null;
  const qrUrl     = slug ? `https://${slug}.${ROOT}/t/<table-id>` : null;
  const giftUrl   = slug ? `https://${slug}.${ROOT}/gift` : null;
  const portalUrl = slug ? `https://${slug}.${ROOT}/account` : null;
  const previewOnline = customerUrl(slug, '') || null;
  const previewQr     = customerUrl(slug, '/t/t1') || null;
  const previewGift   = customerUrl(slug, '/gift') || null;
  const previewPortal = customerUrl(slug, '/account') || null;

  return (
    <div style={S.page}>
      <div style={{ ...S.h1, display:'flex', alignItems:'center', gap:8 }}><Icon name="globe" size={20} />Online ordering</div>
      <div style={S.sub}>
        Customer-facing settings for online + QR table-side ordering at <b>{row.name}</b>.
        {!slug && can('location') && <> · <button onClick={() => setSection('location')} style={S.link}>Set a slug in Location Settings</button> to enable customer URLs.</>}
        {!slug && !can('location') && <> · Ask the owner to set a slug in Location settings to enable customer URLs.</>}
      </div>

      {/* Status strip */}
      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(280px, 1fr))', gap:12, marginBottom:24 }}>
        <StatusPill icon="globe" title="Online" enabled={row.online_enabled} url={onlineUrl} preview={previewOnline}/>
        <StatusPill icon="phone" title="QR table-side" enabled={row.qr_enabled} url={qrUrl} preview={previewQr}/>
        <StatusPill icon="gift" title="Gift cards" enabled={giftOn} url={giftUrl} preview={previewGift}/>
        <StatusPill icon="star" title="Loyalty portal" enabled={loyaltyOn} url={portalUrl} preview={previewPortal}/>
      </div>

      {/* Multi-site group ordering link — one link for the whole group */}
      {group && <GroupLinkCard group={group} />}

      {/* Menu picker */}
      <div style={S.card}>
        <div style={{ ...S.h2, display:'flex', alignItems:'center', gap:6 }}><Icon name="utensils" size={15} />Which menu shows online?</div>
        <div style={S.desc}>
          Choose which of your menus to expose on the customer-facing surfaces. If unset, the active menu (the one running in your POS / kiosk right now) is used as a fallback.
          A chosen menu follows its own times, as on a POS: outside them, your default menu shows.
        </div>
        {menus.length === 0 ? (
          <div style={{ fontSize:12, color:'var(--t4)', fontStyle:'italic' }}>
            No menus found. {can('menu') ? <>Define menus in <button onClick={() => setSection('menu')} style={S.link}>Menu manager</button> first.</> : 'Ask the owner to define menus first.'}
          </div>
        ) : (
          <select value={menuId} onChange={e => setMenuId(e.target.value)} style={{ ...S.select, maxWidth:360 }}>
            <option value="">Automatic: follow timed menus (schedule, then priority, then default)</option>
            {menus.map(m => (
              <option key={m.id} value={m.id}>
                {m.name}{m.is_default ? ' · default' : ''}{m.is_active === false ? ' (inactive)' : ''}
              </option>
            ))}
          </select>
        )}
      </div>

      {/* v5.11.81: menu languages reach the online page, QR and catering too (as the kiosk). */}
      <div style={S.card}>
        <div style={{ ...S.h2, display:'flex', alignItems:'center', gap:6 }}><Icon name="globe" size={15} />Menu languages</div>
        <div style={S.desc}>
          Guests whose phone is set to Spanish, French or Chinese see your menu in their language on the online page,
          QR and catering, with a switch back to English. Orders, tickets and receipts stay in English.
          Your menu is translated for you and you can fix any line.
        </div>
        {opsLocId ? (
          <button type="button" onClick={() => setShowTranslations(true)} style={S.link}>Menu translations</button>
        ) : null}
      </div>
      {showTranslations && opsLocId ? <MenuTranslations locationId={opsLocId} onClose={() => setShowTranslations(false)} /> : null}

      {/* Branding — consolidated into Menu appearance (v5.5.744) */}
      <div style={S.card}>
        <div style={{ ...S.h2, display:'flex', alignItems:'center', gap:6 }}><Icon name="palette" size={15} />Branding</div>
        <div style={S.desc}>
          Your logo, {activeWord('colours')}, header style, header photo and page background for the online ordering &amp;
          catering pages are all set in <b>one place now — Back office → Menu appearance</b>, with a live
          preview. This screen no longer edits branding, so the two can’t overwrite each other. (The kiosk
          is still branded separately in Kiosk settings.)
        </div>
      </div>

      {/* Operational */}
      <div style={S.card}>
        <div style={{ ...S.h2, display:'flex', alignItems:'center', gap:6 }}><Icon name="settings" size={15} />Operational</div>
        <div style={S.desc}>
          Per-location settings that affect the customer-facing flow.
        </div>

        <Field
          label={activeText('[[Collection]] wait quoted to customers (minutes)')}
          type="number" min="0"
          value={leadMin}
          onChange={v => setLeadMin(parseInt(v, 10) || 0)}
          help={activeText(`The wait shown online, at the kiosk, on a QR menu and to staff taking a phone order. Nothing can be [[collected]] sooner than ${leadMin} minute${leadMin === 1 ? '' : 's'} from now. Separate from "Fire to kitchen N minutes before [[collection]]" in Location Settings, which is when the kitchen STARTS a pre-order.`)}/>

        {/* v5.8.18: some venues only take orders for the day. */}
        <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--bdr)' }}>
          <div style={{ ...S.label, marginBottom: 2 }}>Orders in advance</div>
          <div style={{ fontSize: 11.5, color: 'var(--t4)', lineHeight: 1.55, marginBottom: 10 }}>
            How far ahead a customer can schedule a {activeWord('collection')} or delivery. <b>0</b> means today only: the
            Schedule option only offers times later today. Leave blank for 7 days.
          </div>
          <Field label="Days ahead customers can order (0 = today only)" type="number" min="0"
            value={advanceDays} onChange={v => setAdvanceDays(v)} placeholder="7" />
        </div>

        {/* v5.8.1: the flat lead time above is right when the kitchen is quiet
            and wrong the moment it is not. This makes it rise with the queue. */}
        <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--bdr)' }}>
          <div style={{ ...S.label, marginBottom: 2 }}>Add time when the kitchen is busy</div>
          <div style={{ fontSize: 11.5, color: 'var(--t4)', lineHeight: 1.55, marginBottom: 10 }}>
            Optional. Leave blank and the {activeWord('collection')} time above is used all day, however busy you are.
            Only orders still being cooked count. Orders already made and waiting on the shelf do not.
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 150px', minWidth: 0 }}>
              <Field label="For every this many live orders" type="number" min="1"
                value={busyStepOrders} onChange={v => setBusyStepOrders(v)} placeholder="10" />
            </div>
            <div style={{ flex: '1 1 150px', minWidth: 0 }}>
              <Field label="Add this many minutes" type="number" min="1"
                value={busyStepMinutes} onChange={v => setBusyStepMinutes(v)} placeholder="5" />
            </div>
            <div style={{ flex: '1 1 150px', minWidth: 0 }}>
              <Field label="Never quote more than (total minutes)" type="number" min="0"
                value={busyMaxMinutes} onChange={v => setBusyMaxMinutes(v)} placeholder="60" />
            </div>
          </div>
          {/* Ask the ENGINE, never restate the sum. The old preview added a step
              per example and applied the cap only to the second one, so a cap
              set below the step advertised a rise the engine would never make.
              It also lit up green on a 0, which prepMinutes reads as "rule off",
              so an operator could be told a rule was protecting them when it
              was not. Both numbers now come from the same call the storefront
              makes, cap and floor included. */}
          {Number(busyStepOrders) > 0 && Number(busyStepMinutes) > 0 ? (() => {
            const rule = { stepOrders: busyStepOrders, stepMinutes: busyStepMinutes, maxMinutes: busyMaxMinutes };
            const one  = prepMinutes(Number(leadMin), Number(busyStepOrders), rule).minutes;
            const four = prepMinutes(Number(leadMin), Number(busyStepOrders) * 4, rule).minutes;
            return (
              <div style={{ fontSize: 11.5, color: 'var(--grn)', marginTop: 8, lineHeight: 1.6 }}>
                With {busyStepOrders} orders on, you would quote <b>{one} minutes</b>.
                With {Number(busyStepOrders) * 4} on, <b>{four} minutes</b>.
                Quiet times stay at {leadMin}.
              </div>
            );
          })() : null}
        </div>

        <div style={{ marginTop:14, display:'flex', alignItems:'center', justifyContent:'space-between', gap:10, padding:'10px 0' }}>
          <div style={{ flex:1 }}>
            <div style={{ fontSize:13, fontWeight:700, color:'var(--t1)' }}>Allow delivery</div>
            {usVenue
              ? <div style={{ fontSize:11, color:'var(--t4)', marginTop:2 }}>Show Delivery alongside Pickup at checkout. The delivery fee is set in <b>Channels → Delivery</b> and is added to the customer's total automatically.</div>
              : <div style={{ fontSize:11, color:'var(--t4)', marginTop:2 }}>Show Delivery alongside Collection at checkout. The delivery fee + fulfilment (self-delivery, or a courier) are set in <b>Channels → Delivery</b> — the fee is added to the customer's total automatically.</div>}
          </div>
          <Toggle on={deliveryOn && deliveryModuleOn !== false}
            onChange={(v) => { if (deliveryModuleOn !== false) setDeliveryOn(v); }}/>
        </div>
        {deliveryModuleOn === false && (
          <div style={{ fontSize:11.5, lineHeight:1.55, color:'var(--orn, #b4740a)', background:'var(--orn-d, rgba(232,160,32,.10))',
                        border:'1px solid var(--orn-b, rgba(232,160,32,.35))', borderRadius:10, padding:'9px 11px', marginTop:2 }}>
            <b>Delivery is switched off for this venue.</b> Turn it on in <b>Channels → Delivery</b>,
            where the radius{usVenue ? ' and the pricing live' : ', the pricing and the courier live'}. It will appear here by itself once it is on.
          </div>
        )}
      </div>

      {/* v5.5.147/149: QR ordering settings + per-table QR-code generator */}
      <QrSettingsBlock
        slug={row?.online_slug}
        paymentMode={qrPaymentMode} setPaymentMode={setQrPaymentMode}
        tableMode={qrTableMode} setTableMode={setQrTableMode}
        servicePct={qrServicePct} setServicePct={setQrServicePct}
        tabPreAuth={qrTabPreAuth} setTabPreAuth={setQrTabPreAuth}
        tabWarning={qrTabWarning} setTabWarning={setQrTabWarning}
        tabSurchargePct={qrTabSurchargePct} setTabSurchargePct={setQrTabSurchargePct}
        tabSurchargeFixed={qrTabSurchargeFixed} setTabSurchargeFixed={setQrTabSurchargeFixed}
        tabForceCloseMin={qrTabForceCloseMin} setTabForceCloseMin={setQrTabForceCloseMin}
        tables={tables}
        downloading={downloading} setDownloading={setDownloading}
        tipOnline={tipOnline} setTipOnline={setTipOnline}
        tipQr={tipQr} setTipQr={setTipQr}
        counterQr={counterQr} setCounterQr={setCounterQr}
        counterQrLabel={counterQrLabel} setCounterQrLabel={setCounterQrLabel}/>

      {/* Save */}
      <div style={{ display:'flex', alignItems:'center', gap:12 }}>
        <button onClick={save} disabled={saving}
          style={{ ...S.btn, background:'var(--acc)', color:'#0b0c10', opacity:saving?.6:1 }}>
          {saving ? 'Saving…' : 'Save settings'}
        </button>
        {saved && <span style={{ fontSize:13, color:'var(--grn)', fontWeight:600 }}>✓ Saved</span>}
        {error && <span style={{ fontSize:12, color:'var(--red)' }}>{error}</span>}
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// v5.5.147: QR settings + per-table QR-code generator. JPEG output is composed
// in a canvas: QR code on top, big "TABLE T5" label below, venue name footer.
// Each click downloads a single labelled JPEG; "Download all" loops through
// every table sequentially (browser handles each download as separate file).
function QrSettingsBlock({
  slug,
  paymentMode, setPaymentMode,
  tableMode, setTableMode,
  servicePct, setServicePct,
  tabPreAuth, setTabPreAuth,
  tabWarning, setTabWarning,
  tabSurchargePct, setTabSurchargePct,
  tabSurchargeFixed, setTabSurchargeFixed,
  tabForceCloseMin, setTabForceCloseMin,
  tables, downloading, setDownloading,
  // v5.8.10: the two tip editors render inside this block but their state
  // lives in OnlineOrdering. They were referenced here without being passed,
  // which threw "tipOnline is not defined" the moment the page opened.
  tipOnline, setTipOnline, tipQr, setTipQr,
  counterQr, setCounterQr, counterQrLabel, setCounterQrLabel,
}) {
  const showsTabSettings = paymentMode === 'open_tab' || paymentMode === 'both';
  const buildQrUrl = (table) => {
    // v5.5.753: delegate to customerUrl so the printed table QR uses the pretty
    // subdomain form when the app is on the customer domain, and a working
    // same-origin ?loc= link on any other host (e.g. a Vercel preview) — never a
    // dead <slug>.serv-os.app link that only resolves once wildcard DNS is wired.
    if (tableMode === 'free') return customerUrl(slug, '/t/free');
    const t = table || {};
    const tParam = t.label || t.id || '';
    return customerUrl(slug, `/t/${encodeURIComponent(tParam)}`);
  };

  // v5.9.5: the JPEGs are drawn as soon as this section opens, so a click only
  // saves a finished file, synchronously, inside the click (Safari drops a
  // download started after an await). "Download all" is one PDF, not a burst of
  // downloads every browser blocks. See lib/tableQr.js.
  const footer = slug ? `${slug}.${CUSTOMER_ROOT}` : CUSTOMER_ROOT;
  const qrTargets = tableMode === 'free'
    ? [{ key: '__generic', label: 'Generic', url: buildQrUrl(null) }]
    : tables.map((t) => ({ key: t.id, label: t.label || t.id || '?', url: buildQrUrl(t) }));
  const qrSignature = JSON.stringify([footer, qrTargets.map((q) => [q.key, q.label, q.url])]);
  const [qrImages, setQrImages] = useState({});
  const [qrError, setQrError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setQrError('');
    (async () => {
      const next = {};
      for (const q of qrTargets) {
        try {
          // eslint-disable-next-line no-await-in-loop
          next[q.key] = { dataUrl: await renderTableQrJpeg({ url: q.url, label: q.label, footer }), label: q.label };
        } catch (e) {
          if (!cancelled) setQrError(`Could not draw the QR for table ${q.label}: ${e?.message || e}`);
        }
        if (cancelled) return;
      }
      if (!cancelled) setQrImages(next);
    })();
    return () => { cancelled = true; };
    // qrSignature captures every input that changes the artwork.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qrSignature]);
  const qrReady = qrTargets.length > 0 && qrTargets.every((q) => qrImages[q.key]);

  const downloadOne = (table) => {
    const key = table && table.id ? table.id : '__generic';
    const img = qrImages[key];
    if (!img) return;
    saveHref(img.dataUrl, qrFileName(img.label));
  };

  const downloadAll = () => {
    if (!qrReady) return;
    setDownloading(true);
    try {
      const items = qrTargets.map((q) => qrImages[q.key]);
      const doc = buildQrPdf(items);
      savePdf(doc, `qr-codes-${(slug || 'venue').replace(/[^a-z0-9-]+/gi, '_')}.pdf`);
    } catch (e) {
      setQrError(`Could not make the PDF: ${e?.message || e}`);
    } finally { setDownloading(false); }
  };

  const radioStyle = (active) => ({
    flex: 1, padding: '8px 10px', borderRadius: 8, fontFamily: 'inherit',
    background: active ? 'var(--acc-d)' : 'var(--bg2)',
    color: active ? 'var(--acc)' : 'var(--t2)',
    border: `1px solid ${active ? 'var(--acc-b)' : 'var(--bdr2)'}`,
    fontSize: 12, fontWeight: 700, cursor: 'pointer', textAlign: 'center',
  });

  return (
    <div style={{ ...S.card, boxSizing: 'border-box', maxWidth: '100%', overflow: 'hidden' }}>
      <TipRuleEditor
        title="Tipping on online orders"
        intro="Asked on the checkout, on the discounted subtotal, never VAT-rated. Off means no tip section is shown at all."
        rule={tipOnline} onChange={setTipOnline} />

      <h3 style={S.h2}>QR ordering</h3>
      <div style={{ fontSize: 12, color: 'var(--t4)', marginBottom: 14, lineHeight: 1.5 }}>
        Settings + downloadable QR codes for table-side ordering. Print one per table or stick on table tents.
      </div>

      {/* Payment mode — flex-wrap so long labels don't push the card wider
          than its container (which would push the hero banner upload
          button off-screen on narrow viewports). */}
      <div style={{ marginBottom: 14 }}>
        <div style={S.label}>Payment</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button onClick={() => setPaymentMode('pay_now')}  style={radioStyle(paymentMode === 'pay_now')}><Icon name="card" size={14} style={IC_INLINE} />Pay now</button>
          <button onClick={() => setPaymentMode('open_tab')} style={radioStyle(paymentMode === 'open_tab')}><Icon name="clipboard" size={14} style={IC_INLINE} />Open tab</button>
          <button onClick={() => setPaymentMode('both')}     style={radioStyle(paymentMode === 'both')}>Both</button>
        </div>
        <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 6, lineHeight: 1.5 }}>
          Pay-now charges immediately. Open-tab {activeWord('pre-authorises')} the card and bills at end (lands in commit 3).
        </div>
      </div>

      {/* Table mode */}
      <div style={{ marginBottom: 14 }}>
        <div style={S.label}>Table identification</div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button onClick={() => setTableMode('fixed')}   style={radioStyle(tableMode === 'fixed')}><Icon name="lock" size={14} style={IC_INLINE} />Fixed</button>
          <button onClick={() => setTableMode('confirm')} style={radioStyle(tableMode === 'confirm')}><Icon name="checkCircle" size={14} style={IC_INLINE} />Confirm</button>
          <button onClick={() => setTableMode('free')}    style={radioStyle(tableMode === 'free')}><Icon name="pencil" size={14} style={IC_INLINE} />Free-type</button>
        </div>
        <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 6, lineHeight: 1.5 }}>
          {tableMode === 'fixed' && 'QR locks the table — customer can\'t change it.'}
          {tableMode === 'confirm' && '"You\'re at Table 5? Yes / Change" before menu loads — recommended.'}
          {tableMode === 'free' && 'QR encodes no table — customer types their number on first screen.'}
        </div>
      </div>

      {/* Service charge */}
      <Field
        label="Service charge %"
        type="number" min="0"
        value={servicePct}
        onChange={v => setServicePct(parseFloat(v) || 0)}
        help="Used only until the database update 20261020a runs. From v5.11.81 QR charges the venue's table service charge, set on the device profiles (Back Office, Device profiles, Service charge), the same as the tables."/>

      <TipRuleEditor
        title="Tipping at the table (QR)"
        intro="Until now QR pre-selected 10% at every venue and could not be switched off. Nothing is pre-selected unless you choose it here."
        rule={tipQr} onChange={setTipQr}
        warn={Number(servicePct) > 0 ? `A ${servicePct}% service charge is already added to every QR order. Asking for a tip on top is legal but is the pattern that draws complaints.` : null} />

      {/* v5.5.149: open-tab guardrails — only relevant when tabs are allowed */}
      {showsTabSettings && (
        <div style={{ marginTop: 18, padding: 14, background: 'var(--bg2)', border: '1px dashed var(--bdr)', borderRadius: 10 }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--t1)', marginBottom: 8 }}>Open-tab guardrails</div>
          <div style={{ fontSize: 11, color: 'var(--t4)', lineHeight: 1.5, marginBottom: 12 }}>
            How tabs behave when a customer opens one and walks away. The customer sees the warning message + your surcharge policy on the QR checkout before they commit.
          </div>

          <Field
            label={activeText(`[[Pre-authorisation]] hold (${currencySymbol()})`)}
            type="number" min="0"
            value={tabPreAuth}
            onChange={v => setTabPreAuth(parseFloat(v) || 0)}
            help={`Amount held on the card when the tab opens. Higher = covers more. Released or captured at close. Default ${currencySymbol()}100.`}/>

          <div style={{ marginTop: 12 }}>
            <div style={S.label}>Customer warning message</div>
            <textarea value={tabWarning} onChange={e => setTabWarning(e.target.value)}
              rows={2} placeholder="e.g. Tabs left open at close incur a 10% surcharge."
              style={{ ...S.input, resize: 'vertical', minHeight: 56, fontFamily: 'inherit' }}/>
            <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 4 }}>
              Shown next to the "Open tab" option on the QR checkout. Plain text — no HTML.
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 12 }}>
            <Field
              label="Left-open surcharge %"
              type="number" min="0"
              value={tabSurchargePct}
              onChange={v => setTabSurchargePct(parseFloat(v) || 0)}
              help={activeText('0 = none. Applied on top of the [[bill]] if force-closed.')}/>
            <Field
              label={`Left-open surcharge (${currencySymbol()} flat)`}
              type="number" min="0"
              value={tabSurchargeFixed}
              onChange={v => setTabSurchargeFixed(parseFloat(v) || 0)}
              help={`Fixed-${currencySymbol()} alternative or in addition to %.`}/>
          </div>

          <div style={{ marginTop: 12 }}>
            <Field
              label="Auto force-close after (minutes)"
              type="number" min="0"
              value={tabForceCloseMin}
              onChange={v => setTabForceCloseMin(parseInt(v, 10) || 0)}
              help="0 = manual only. If set, master device captures any tab past this age + applies the surcharge."/>
          </div>
        </div>
      )}

      {/* v5.11.97 Counter collect QR: one code for the counter, no table. */}
      <CounterQrBox slug={slug} on={counterQr} setOn={setCounterQr} label={counterQrLabel} setLabel={setCounterQrLabel} />

      {/* QR codes */}
      <div style={{ marginTop: 18 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 8 }}>
          <div style={{ ...S.label, marginBottom: 0 }}>QR codes ({tables.length} table{tables.length === 1 ? '' : 's'})</div>
          <button onClick={downloadAll} disabled={!tables.length || downloading || tableMode === 'free' || !qrReady}
            title="One PDF with every table's QR code, one per page, ready to print"
            style={{ ...S.btn, background: 'var(--bg3)', color: 'var(--t1)', fontSize: 12, padding: '8px 14px',
              opacity: (!tables.length || downloading || tableMode === 'free' || !qrReady) ? 0.4 : 1 }}>
            {downloading ? 'Making PDF…' : (!qrReady && tables.length && tableMode !== 'free' ? 'Preparing…' : '⬇ Download all (PDF)')}
          </button>
        </div>
        {qrError && (
          <div role="alert" style={{ fontSize: 12, color: '#fca5a5', padding: '8px 12px', marginBottom: 8, background: '#7f1d1d33', borderRadius: 8, border: '1px solid #b91c1c' }}>{qrError}</div>
        )}
        {tableMode === 'free' && (
          <div style={{ fontSize: 12, color: 'var(--t4)', padding: 12, background: 'var(--bg2)', borderRadius: 8, border: '1px solid var(--bdr2)' }}>
            Free-type mode: a single generic QR is enough — customers type their table number on arrival. <button onClick={() => downloadOne({ id: '', label: 'Generic' })} style={{ background: 'none', border: 'none', color: 'var(--acc)', cursor: 'pointer', textDecoration: 'underline', fontFamily: 'inherit', padding: 0, fontSize: 12 }}>Download generic QR</button>
          </div>
        )}
        {tableMode !== 'free' && tables.length === 0 && (
          <div style={{ fontSize: 12, color: 'var(--t4)', padding: 16, background: 'var(--bg2)', borderRadius: 8, border: '1px dashed var(--bdr2)', textAlign: 'center' }}>
            No tables yet. Set them up in Floor Plan first.
          </div>
        )}
        {tableMode !== 'free' && tables.length > 0 && tables.some(t => t.isUnlabeled) && (
          <div style={{
            marginBottom:10, padding:'12px 14px', borderRadius:8,
            background:'#7c2d1220', border:'1px solid #f59e0b', color:'var(--t1)',
            fontSize:12, lineHeight:1.5,
          }}>
            <strong><Icon name="warn" size={14} style={IC_INLINE} />{tables.filter(t => t.isUnlabeled).length} of {tables.length} tables have no label set.</strong>
            {' '}Their QR URLs will use the auto-generated id (e.g. <code>?t=t-1776905944421</code>) and customers will see "Table t-1776905944421" on the confirm screen.
            {' '}Open <strong>Floor Plan → click each table → set Label</strong> to "T4", "5", etc., then come back and re-download the QRs.
          </div>
        )}
        {tableMode !== 'free' && tables.length > 0 && (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 10 }}>
            {tables.map(t => {
              const url = buildQrUrl(t);
              return (
                <div key={t.id} style={{
                  padding: '12px 10px', borderRadius: 8,
                  background: 'var(--bg2)', border: t.isUnlabeled ? '1px solid #f59e0b' : '1px solid var(--bdr2)',
                  display: 'flex', flexDirection: 'column', gap: 6,
                }}>
                  <div style={{ display:'flex', alignItems:'center', gap:8 }}>
                    <span style={{ display: 'inline-flex', color: 'var(--t2)' }}><Icon name="phone" size={20} /></span>
                    <span style={{ fontSize: 14, fontWeight: 700, color:'var(--t1)' }}>Table {t.label || '(no label)'}</span>
                    {t.isUnlabeled && <span style={{ fontSize:9, fontWeight:800, color:'#92400e', background:'#fde68a', padding:'2px 6px', borderRadius:6 }}>UNLABELED</span>}
                    <span style={{ marginLeft:'auto', fontSize:10, color:'var(--t4)', fontFamily:'var(--font-mono)' }}>id: {t.id.length > 12 ? t.id.slice(0,12)+'…' : t.id}</span>
                  </div>
                  <a href={url} target="_blank" rel="noopener" style={{
                    fontSize: 10, color:'var(--acc)', wordBreak:'break-all', textDecoration:'none',
                    fontFamily:'var(--font-mono)', lineHeight:1.4,
                  }}>{url}</a>
                  <div style={{ display:'flex', gap:6 }}>
                    <button onClick={() => downloadOne(t)} disabled={!qrImages[t.id]} style={{
                      flex:1, padding:'6px 8px', borderRadius:6, fontSize:11, fontWeight:700,
                      background:'var(--acc)', color:'#0b0c10', border:'none', cursor: qrImages[t.id] ? 'pointer' : 'wait',
                      opacity: qrImages[t.id] ? 1 : 0.5,
                    }}>{qrImages[t.id] ? '⬇ JPEG' : 'Preparing…'}</button>
                    <button onClick={() => { navigator.clipboard?.writeText(url); }} style={{
                      flex:1, padding:'6px 8px', borderRadius:6, fontSize:11, fontWeight:700,
                      background:'var(--bg3)', color:'var(--t2)', border:'1px solid var(--bdr2)', cursor:'pointer',
                    }}><Icon name="clipboard" size={13} style={IC_INLINE} />Copy URL</button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

// Multi-site group ordering link — read-only copy field. One link for the whole
// group: customers land on a branded venue picker (/order/<companies.slug>) and are
// handed to the chosen venue's existing ONLINE ordering URL. Catering is a separate
// face of the business with its own group link (see Channels → Catering ordering).
// A single online-enabled venue skips the picker and redirects straight in.
function GroupLinkCard({ group }) {
  const [copied, setCopied] = useState(false);
  const url = groupOrderUrl(group.slug);
  if (!url) return null;
  return (
    <div style={S.card}>
      <div style={{ ...S.h2, display:'flex', alignItems:'center', gap:6 }}><Icon name="building" size={15} />Group ordering link</div>
      <div style={S.desc}>
        <b>{group.name}</b> has {group.count} locations. Put this ONE link on the group's website —
        customers pick their venue, then order online there (if only one venue has online ordering,
        they go straight in). Per-venue links above keep working as normal. The group <b>catering</b> link
        lives in Channels → Catering ordering.
      </div>
      <div style={S.desc}>
        {group.brandVenue
          ? <>The page wears <b>{group.brandVenue}</b>'s Menu appearance (header image, logo, {activeWord('colour')} and background): the venue with the most complete look.{group.brandHasHero ? '' : ' Add a header image to any venue and the page uses it.'}</>
          : <>No venue has a Menu appearance yet, so the page shows the default look. Set one in Menu appearance.</>}
      </div>
      <div style={{ display:'flex', gap:8, alignItems:'center', flexWrap:'wrap' }}>
        <input readOnly value={url} onFocus={e => e.target.select()}
          style={{ ...S.input, flex:'1 1 260px', width:'auto', fontFamily:'var(--font-mono, monospace)', fontSize:12, color:'var(--t2)' }}/>
        <button onClick={() => { navigator.clipboard?.writeText(url); setCopied(true); setTimeout(() => setCopied(false), 2000); }}
          style={{ ...S.btn, background:'var(--bg3)', color:'var(--t1)', border:'1px solid var(--bdr)' }}>
          {copied ? '✓ Copied' : <><Icon name="clipboard" size={14} style={IC_INLINE} />Copy</>}
        </button>
        <a href={url} target="_blank" rel="noopener"
          style={{ ...S.btn, background:'transparent', color:'var(--acc)', border:'1px solid var(--bdr)', textDecoration:'none', display:'inline-block' }}>
          Open ↗
        </a>
      </div>
    </div>
  );
}

function StatusPill({ icon, title, enabled, url, preview }) {
  return (
    <div style={{ padding:'14px 16px', background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:12 }}>
      <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', marginBottom:6 }}>
        <div style={{ fontSize:13, fontWeight:700, color:'var(--t1)', display:'flex', alignItems:'center', gap:6 }}>{icon && <Icon name={icon} size={14} />}{title}</div>
        <span style={{
          padding:'2px 8px', borderRadius:99, fontSize:9, fontWeight:800, letterSpacing:'.05em', textTransform:'uppercase',
          background: enabled ? 'var(--grn-d)' : 'var(--bg3)',
          color: enabled ? 'var(--grn)' : 'var(--t4)',
          border: `1px solid ${enabled ? 'var(--grn-b)' : 'var(--bdr)'}`,
        }}>{enabled ? 'On' : 'Off'}</span>
      </div>
      <code style={{ fontSize:11, color:url ? 'var(--acc)' : 'var(--t4)', fontFamily:'var(--font-mono, monospace)', overflowWrap:'anywhere' }}>
        {url || '(no slug set)'}
      </code>
      {preview && (
        <a href={preview} target="_blank" rel="noopener" style={{ display:'inline-block', marginTop:8, fontSize:11, color:'var(--t3)', textDecoration:'underline' }}>
          Preview ↗
        </a>
      )}
    </div>
  );
}

function ImageUpload({ label, url, kind, uploading, inputRef, onPick, onClear, help, previewBg, previewWidth, previewHeight }) {
  return (
    <div>
      <div style={S.label}>{label}</div>
      <div style={{
        background: 'var(--bg2)', borderRadius: 10, border:'1px solid var(--bdr2)',
        padding: 8, display:'flex', alignItems:'center', gap:12,
      }}>
        {url ? (
          <img src={url} alt={label}
            style={{ width: previewWidth, height: previewHeight, objectFit:'cover', borderRadius:6, flexShrink:0, background: previewBg, border:'1px solid var(--bdr)' }}/>
        ) : (
          <div style={{
            width: previewWidth, height: previewHeight, borderRadius:6,
            background: 'var(--bg3)', border:'1px dashed var(--bdr)', display:'flex', alignItems:'center', justifyContent:'center',
            color:'var(--t4)', fontSize:11, flexShrink:0,
          }}>
            No {kind}
          </div>
        )}
        <div style={{ flex:1, minWidth:0, display:'flex', flexDirection:'column', gap:6 }}>
          <input ref={inputRef} type="file" accept="image/*" style={{ display:'none' }}
            onChange={e => {
              const f = e.target.files?.[0]; if (f) onPick(f);
              if (inputRef.current) inputRef.current.value = '';
            }}/>
          <button onClick={() => inputRef.current?.click()} disabled={uploading}
            style={{
              padding:'7px 14px', borderRadius:8, border:'1px solid var(--bdr)',
              background:'var(--bg3)', color:'var(--t1)', cursor: uploading ? 'wait' : 'pointer',
              fontSize:12, fontWeight:700, fontFamily:'inherit',
            }}>
            {uploading ? 'Uploading…' : url ? `Replace ${kind}` : `Upload ${kind}`}
          </button>
          {url && (
            <button onClick={onClear}
              style={{ background:'transparent', border:'none', color:'var(--t4)', cursor:'pointer', fontSize:11, fontFamily:'inherit', padding:0, textAlign:'left' }}>
              Remove
            </button>
          )}
        </div>
      </div>
      {help && <div style={{ fontSize:11, color:'var(--t4)', marginTop:4 }}>{help}</div>}
    </div>
  );
}

function Field({ label, value, onChange, placeholder, type = 'text', min, help, onBlur }) {
  return (
    <div>
      <div style={S.label}>{label}</div>
      <input type={type} min={min}
        value={value || ''}
        onChange={e => onChange(e.target.value)}
        placeholder={placeholder}
        style={S.input} onBlur={onBlur} />
      {help && <div style={{ fontSize:11, color:'var(--t4)', marginTop:4 }}>{help}</div>}
    </div>
  );
}

function ColorField({ label, value, onChange }) {
  return (
    <div>
      <div style={S.label}>{label}</div>
      <div style={{ display:'flex', gap:6, alignItems:'center' }}>
        <input type="color"
          value={value || '#000000'}
          onChange={e => onChange(e.target.value)}
          style={{ width:42, height:32, padding:0, borderRadius:6, border:'1px solid var(--bdr)', background:'transparent', cursor:'pointer' }}/>
        <input type="text"
          value={value || ''}
          onChange={e => onChange(e.target.value)}
          style={{ ...S.input, flex:1, fontFamily:'var(--font-mono, monospace)' }}/>
      </div>
    </div>
  );
}

function Toggle({ on, onChange }) {
  return (
    <button onClick={() => onChange(!on)} style={{
      width:44, height:24, borderRadius:12, border:'none', cursor:'pointer',
      background: on ? 'var(--acc)' : 'var(--bdr2)',
      position:'relative', transition:'background .2s', flexShrink:0,
    }}>
      <div style={{
        position:'absolute', top:3, left: on ? 23 : 3,
        width:18, height:18, borderRadius:'50%', background:'#fff',
        transition:'left .2s', boxShadow:'0 1px 3px rgba(0,0,0,.2)',
      }}/>
    </button>
  );
}

const S = {
  page: { padding:'32px 40px', maxWidth:880, overflowY:'auto' },
  h1:   { fontSize:22, fontWeight:800, marginBottom:4, color:'var(--t1)' },
  sub:  { fontSize:13, color:'var(--t3)', marginBottom:24, lineHeight:1.6 },
  card: { background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:14, padding:24, marginBottom:18 },
  h2:   { fontSize:14, fontWeight:700, color:'var(--t1)', marginBottom:4 },
  desc: { fontSize:12, color:'var(--t4)', marginBottom:14, lineHeight:1.6 },
  label:{ fontSize:11, fontWeight:600, color:'var(--t3)', marginBottom:5, display:'block', textTransform:'uppercase', letterSpacing:'.04em' },
  select:{ width:'100%', padding:'9px 12px', borderRadius:8, border:'1px solid var(--bdr)', background:'var(--bg)', color:'var(--t1)', fontSize:13, fontFamily:'inherit', outline:'none' },
  input:{ width:'100%', padding:'9px 12px', borderRadius:8, border:'1px solid var(--bdr)', background:'var(--bg)', color:'var(--t1)', fontSize:13, fontFamily:'inherit', outline:'none', boxSizing:'border-box' },
  btn:  { padding:'10px 20px', borderRadius:8, border:'none', cursor:'pointer', fontSize:13, fontWeight:700, fontFamily:'inherit' },
  link: { background:'transparent', border:'none', color:'var(--acc)', textDecoration:'underline', cursor:'pointer', fontFamily:'inherit', padding:0, fontSize:'inherit' },
};


// v5.11.97 Counter collect QR (lib/counterOrder.js), inside QR ordering. The customer scans it at
// the counter, orders and pays, and collects at the counter: eat in, no table, dine in tax, the
// QR tipping rule, open hours only. The card prints exactly the words typed here.
function CounterQrBox({ slug, on, setOn, label, setLabel }) {
  const name = (label || '').replace(/\s+/g, ' ').trim() || COUNTER_DEFAULT_LABEL;
  const url = slug ? customerUrl(slug, COUNTER_PATH) : '';
  const qrKey = on && url ? `${url}|${name}` : '';
  const [drawn, setDrawn] = useState({ key: '', img: null });
  useEffect(() => {
    let cancelled = false;
    if (!qrKey) return undefined;
    renderTableQrJpeg({ url, title: name, footer: `${slug}.${CUSTOMER_ROOT}` })
      .then((d) => { if (!cancelled) setDrawn({ key: qrKey, img: d }); })
      .catch(() => { if (!cancelled) setDrawn({ key: qrKey, img: null }); });
    return () => { cancelled = true; };
  }, [qrKey, url, name, slug]);
  const img = drawn.key === qrKey ? drawn.img : null;
  const fileName = `qr-${name.replace(/[^a-z0-9-]+/gi, '_').replace(/^_+|_+$/g, '').toLowerCase() || 'counter'}.jpg`;

  return (
    <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid var(--bdr)' }}>
      <div style={{ ...S.label, marginBottom: 2 }}>{activeWord('Counter collect')} QR</div>
      <div style={{ fontSize: 11.5, color: 'var(--t4)', lineHeight: 1.55, marginBottom: 10 }}>
        One QR code for the counter, the wall or the tables, with no table number. The customer orders, pays,
        and {activeWord('collects')} at the counter. Taxed as {activeWord('eat in')}. If they give their mobile, the text says their order is
        ready to {activeWord('collect')} at the counter. The kiosk has its own {activeWord('Counter collect')} switch in Kiosk settings.
      </div>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', marginBottom: 10 }}>
        <input type="checkbox" checked={!!on} onChange={(e) => setOn(e.target.checked)} />
        Turn on the {activeWord('Counter collect')} QR
      </label>
      {on && (
        <>
          <Field label="Words customers see" value={label} onChange={(v) => setLabel(String(v).slice(0, COUNTER_LABEL_MAX))}
            placeholder={COUNTER_DEFAULT_LABEL}
            help={`Shown on the menu, the checkout and the printed QR card, exactly as typed. Blank shows ${COUNTER_DEFAULT_LABEL}.`}/>
          {url ? (
            <div style={{ display: 'flex', gap: 14, alignItems: 'center', flexWrap: 'wrap', padding: 12, marginTop: 10, background: 'var(--bg2)', border: '1px solid var(--bdr2)', borderRadius: 10 }}>
              {img ? <img src={img} alt={`QR card: ${name}`} style={{ width: 88, height: 110, objectFit: 'contain', borderRadius: 6, background: '#fff' }} /> : null}
              <div style={{ minWidth: 0, flex: '1 1 200px' }}>
                <div style={{ fontSize: 12, color: 'var(--t3)', wordBreak: 'break-all', marginBottom: 8 }}>{url}</div>
                <button type="button" disabled={!img} onClick={() => img && saveHref(img, fileName)}
                  style={{ ...S.btn, background: 'var(--bg3)', color: 'var(--t1)', fontSize: 12, padding: '8px 14px', opacity: img ? 1 : 0.4 }}>
                  {img ? '⬇ Download QR card' : 'Preparing…'}
                </button>
                <div style={{ fontSize: 11, color: 'var(--t4)', marginTop: 6 }}>Press Save settings below before customers scan it.</div>
              </div>
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--t4)', marginTop: 8 }}>Set a web address (slug) in Location settings to get the QR code.</div>
          )}
        </>
      )}
    </div>
  );
}

// v5.8.8: one editor for a module's tipping rule. Percentages are typed as a
// list; the pre-selected chip must be one of them or it is cleared.
function TipRuleEditor({ title, intro, rule, onChange, warn }) {
  const [pctText, setPctText] = useState((rule.pct || []).join(', '));
  useEffect(() => { setPctText((rule.pct || []).join(', ')); }, [rule.pct]);
  const set = (patch) => onChange(normaliseTipRule({ ...rule, ...patch }, rule));
  return (
    <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid var(--bdr)' }}>
      <div style={{ ...S.label, marginBottom: 2 }}>{title}</div>
      <div style={{ fontSize: 11.5, color: 'var(--t4)', lineHeight: 1.55, marginBottom: 10 }}>{intro}</div>
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', marginBottom: 10 }}>
        <input type="checkbox" checked={!!rule.on} onChange={e => set({ on: e.target.checked })} />
        Ask for a tip
      </label>
      {rule.on && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: '1 1 220px', minWidth: 0 }}>
            <Field label="Percentages offered" value={pctText}
              onChange={v => setPctText(v)}
              onBlur={() => set({ pct: parsePctList(pctText) })}
              placeholder="5, 10, 12.5, 15"
              help="Comma separated. 'No tip' is always the first option." />
          </div>
          <div style={{ flex: '1 1 160px', minWidth: 0 }}>
            <div style={S.label}>Pre-selected</div>
            <select style={S.select} value={rule.default === null ? '' : String(rule.default)}
              onChange={e => set({ default: e.target.value === '' ? null : Number(e.target.value) })}>
              <option value="">No tip</option>
              {(rule.pct || []).map(p => <option key={p} value={p}>{p}%</option>)}
            </select>
          </div>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer', paddingBottom: 8 }}>
            <input type="checkbox" checked={rule.custom !== false} onChange={e => set({ custom: e.target.checked })} />
            Allow a custom amount
          </label>
        </div>
      )}
      {rule.on && warn ? <div style={{ fontSize: 11.5, color: 'var(--amber, #b45309)', marginTop: 8, lineHeight: 1.5 }}><Icon name="warn" size={13} style={IC_INLINE} />{warn}</div> : null}
    </div>
  );
}

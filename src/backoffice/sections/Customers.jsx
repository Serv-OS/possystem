// v5.5.223: Back-office Customers section.
//
// Tier-1 features:
//   - List of every customer at this org (across locations)
//   - Search by name, phone, email
//   - Filters: location, last visit window, marketing opt-in
//   - Sortable columns
//   - Click row → detail panel: profile + per-location stats grid + order history + gift cards
//   - CSV export of current filter

import { useEffect, useMemo, useState, useRef } from 'react';
import { supabase, platformSupabase, isMock, getLocationId, getActiveLocationSync } from '../../lib/supabase';
import { customerSearchOr, mergeCustomerRows, enrichCustomer, CUSTOMER_PAGE_SIZE, customerListCaption, idChunks } from '../../lib/customersQuery';
import { reportSave } from '../../lib/saveHealth';
import { money } from '../../lib/currency';
import { Icon, EmojiIcon } from '../../components/ServOSIcons';
import { uniqueClashOf, canStaffMerge, mergeRequestBody, clashText, exactIlike, clashHolder, movesText, stampLine, CUSTOMER_MERGE_FN } from '../../lib/customerMerge';
import {
  stampAdjustBody, STAMP_ADJUST_FN, STAMP_ADJUST_MAX, newAdjustRequestId, mergeAdjustedCard, rewardsAvailable, redeemedByProgram,
  rewardsAvailableText, canAdjustStamps, adjustErrorText,
} from '../../lib/stampAdjust';   // 30 Sep 2026: adjust a registered customer's stamps by hand
import { stampCardWords } from '../../lib/stampSummary';   // 21 Oct 2026: the same words as the loyalty app

const FUNCTIONS_URL = `${import.meta.env.VITE_SUPABASE_URL}/functions/v1`;
import { showPhone } from '../../lib/regionPack';   // 5.12.212: (801) 555-1234 at a US venue

async function callGift(endpoint, body) {
  const { data: session } = await supabase.auth.getSession();
  const token = session?.session?.access_token;
  if (!token) throw new Error('Not authenticated');
  // 18 Sep 2026: gift-list is staff only and checks the caller's access to the venue, so send
  // the active venue (as GiftCards.jsx callGift always has).
  const res = await fetch(`${FUNCTIONS_URL}/${endpoint}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ ...body, location_id: body?.location_id || getActiveLocationSync() || undefined }),
  });
  const j = await res.json();
  if (!res.ok || j.error) throw new Error(j.error ?? `HTTP ${res.status}`);
  return j;
}

// 26 Sep 2026: customer-merge folds two profiles of one person into one (Ela Stettner: imported
// with her email and stamps, then a blank profile from her phone). Answers the function's JSON
// whatever the status: a refusal (409) carries the reasons the preview shows.
async function callMerge({ action, targetId, sourceId, phoneChoice }) {
  const { data: session } = await supabase.auth.getSession();
  const token = session?.session?.access_token;
  if (!token) throw new Error('Sign in first.');
  const res = await fetch(`${FUNCTIONS_URL}/${CUSTOMER_MERGE_FN}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(mergeRequestBody({ action, targetId, sourceId, phoneChoice, locationId: getActiveLocationSync() || await getLocationId() })),
  });
  const j = await res.json().catch(() => ({}));
  if (!j || typeof j !== 'object') return { ok: false, error: `The merge service answered ${res.status}.` };
  if (!res.ok && !j.error) j.error = `The merge service answered ${res.status}.`;
  return j;
}

// 30 Sep 2026 (Peter, Coffee Boy: "adjust stamps on the back office for a customer that is
// registered"): a hand change to one stamp card goes through loyalty-earn (action adjust_stamps),
// never a direct write, so it lands in the same ledger as every earn and redeem. Answers the
// function's JSON; a refusal (400/403/409) carries the card as it is so the screen can repaint.
// A 400 with no `code` is a loyalty-earn that has not been redeployed yet (adjustErrorText).
async function callStampAdjust(body) {
  const { data: session } = await supabase.auth.getSession();
  const token = session?.session?.access_token;
  if (!token) throw new Error('Sign in first.');
  const res = await fetch(`${FUNCTIONS_URL}/${STAMP_ADJUST_FN}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || j?.error) {
    const err = new Error(adjustErrorText(res.status, j));
    err.card = j?.card || null;
    throw err;
  }
  return j;
}

const fmtMoney = (n) => money(n);

const fmtRel = (iso) => {
  if (!iso) return '—';
  const ms = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(ms / 60000);
  if (mins < 1)   return 'just now';
  if (mins < 60)  return mins + 'm ago';
  const hrs = Math.floor(mins / 60);
  if (hrs < 24)   return hrs + 'h ago';
  const days = Math.floor(hrs / 24);
  if (days < 7)   return days + 'd ago';
  if (days < 30)  return Math.floor(days / 7) + 'w ago';
  if (days < 365) return Math.floor(days / 30) + 'mo ago';
  return Math.floor(days / 365) + 'y ago';
};

const fmtDate = (iso) => iso ? new Date(iso).toLocaleDateString('en-GB', { day:'2-digit', month:'short', year:'numeric' }) : '—';

const fmtTime = (iso) => iso ? new Date(iso).toLocaleString('en-GB', { day:'2-digit', month:'short', hour:'2-digit', minute:'2-digit' }) : '—';

export default function Customers() {
  const [customers, setCustomers] = useState([]);
  const [totalCount, setTotalCount] = useState(null);  // 28 Sep 2026: the real total (the list holds the newest page only)
  const [allLocations, setAllLocations] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filterLoc, setFilterLoc] = useState('all');
  const [filterRange, setFilterRange] = useState('all');     // all | 7d | 30d | 90d | dormant (90d+)
  const [filterMarketing, setFilterMarketing] = useState('all'); // all | optIn | optOut
  const [filterLoyalty, setFilterLoyalty] = useState('all');     // all | member | notMember
  const [sortBy, setSortBy] = useState('lastVisit');         // lastVisit | spend | visits | name
  const [sortDir, setSortDir] = useState('desc');
  const [selectedId, setSelectedId] = useState(null);
  const [view, setView] = useState('list');           // v4.6.64: 'list' | 'insights'
  const [insightsTab, setInsightsTab] = useState('vips'); // vips | multi | crossSell | dormant
  const [loyaltyMap, setLoyaltyMap] = useState({});    // v5.5.223: customer_id → loyalty record
  const [tierMap, setTierMap] = useState({});           // v5.5.223: tier_id → tier record
  const [stampDataMap, setStampDataMap] = useState({}); // v5.5.257: customer_id → { programs, cards }
  const [stampPrograms, setStampPrograms] = useState([]); // v5.5.257: all active stamp programs
  // 21 Oct 2026: what the company runs (Platform loyalty_config), so the detail panel shows no
  // points rows at a stamps only company. null until read (then shown as before: points on).
  const [loyaltyFlags, setLoyaltyFlags] = useState(null);
  const [loadError, setLoadError] = useState('');       // v5.9.78: a failed read is not "no customers"
  const [searching, setSearching] = useState(false);     // v5.9.78: a server search is in flight
  const [orgId, setOrgId] = useState(null);               // 26 Sep 2026: for the merge search and the clash lookup
  const [canMerge, setCanMerge] = useState(false);        // 26 Sep 2026: owner, manager or super admin (customer-merge's own rule)
  const [canAdjust, setCanAdjust] = useState(false);      // 30 Sep 2026: the same rule gates adjusting stamps (stampAdjust.js)
  const orgRef = useRef({ orgId: null, locMap: {}, companyId: null, hasStampPrograms: false });

  // v5.9.80: loyalty memberships, tiers and stamp cards for THESE customers, read in slices of
  // 150 ids. A read by company stops at the API's 1,000 row cap, so at Coffee Boy (8,028 members,
  // 4,511 stamp cards) most customers showed no points and no stamps. Results merge into the maps,
  // so a search that finds more customers adds theirs.
  const loadLoyaltyFor = async (companyId, custIds, withStamps) => {
    if (!platformSupabase || !companyId || !custIds?.length) return;
    const chunks = idChunks(custIds);
    const loy = await Promise.all(chunks.map((slice) => platformSupabase
      .from('customer_loyalty')
      .select('customer_id, points_balance, points_earned_total, points_redeemed_total, visit_count, lifetime_spend_minor, member_code, tier_id, enrolled_at, last_earn_at')
      .eq('company_id', companyId).in('customer_id', slice)));
    const loyaltyRows = loy.flatMap((r) => r?.data || []);
    if (loyaltyRows.length) setLoyaltyMap((m) => { const n = { ...m }; loyaltyRows.forEach((r) => { n[r.customer_id] = r; }); return n; });
    const tierIds = [...new Set(loyaltyRows.filter((r) => r.tier_id).map((r) => r.tier_id))];
    if (tierIds.length) {
      const { data: tRows } = await platformSupabase.from('loyalty_tiers').select('id, name, color, icon').in('id', tierIds);
      if (tRows?.length) setTierMap((m) => { const n = { ...m }; tRows.forEach((t) => { n[t.id] = t; }); return n; });
    }
    if (!withStamps) return;
    const sc = await Promise.all(chunks.map((slice) => platformSupabase
      .from('customer_stamp_cards')
      .select('id, customer_id, program_id, stamps_collected, completed_count, last_stamp_at')
      .eq('company_id', companyId).in('customer_id', slice)));
    const cards = sc.flatMap((r) => r?.data || []);
    if (cards.length) setStampDataMap((m) => {
      const n = { ...m };
      const fresh = {};
      cards.forEach((c) => { (fresh[c.customer_id] = fresh[c.customer_id] || []).push(c); });
      Object.assign(n, fresh);
      return n;
    });
  };

  // Load all customers + their per-location stats (for the org)
  useEffect(() => {
    (async () => {
      if (isMock || !supabase) { setLoading(false); return; }
      try {
        setLoading(true);
        const locId = await getLocationId();
        if (!locId) return;
        // Fetch org_id once
        const { data: thisLoc } = await supabase.from('locations').select('org_id').eq('id', locId).single();
        const orgId = thisLoc?.org_id;
        if (!orgId) return;

        // All locations under the org (so we can show location names + populate filter dropdown)
        const { data: locs } = await supabase
          .from('locations').select('id, name')
          .eq('org_id', orgId).eq('status', 'active').order('name');
        setAllLocations(locs || []);
        const locMap = Object.fromEntries((locs || []).map(l => [l.id, l.name]));
        orgRef.current = { orgId, locMap };
        setOrgId(orgId);

        // 26 Sep 2026: the merge button is for an owner, a manager or a super admin, the same rule
        // customer-merge applies (canStaffMerge). A failed read only hides the button.
        // 27 Sep 2026: read beside the customer list, not in front of it (it held the first page
        // back by three round trips, and the list is what a venue opens this screen for).
        (async () => {
          try {
            const { data: { user: me } } = await supabase.auth.getUser();
            if (!me) return;
            const [{ data: prof }, { data: links }] = await Promise.all([
              supabase.from('user_profiles').select('role, org_id').eq('id', me.id).maybeSingle(),
              supabase.from('user_locations').select('role').eq('user_id', me.id).eq('location_id', locId).limit(5),
            ]);
            const linkRoles = (links || []).map((r) => r.role);
            setCanMerge(canStaffMerge({
              user: { id: me.id, is_anonymous: !!me.is_anonymous },
              profileRole: prof?.role ?? null,
              profileOrgId: prof?.org_id ?? null,
              linkRole: linkRoles.find((r) => r === 'owner' || r === 'manager') ?? linkRoles[0] ?? null,
              venueOrgId: orgId,
            }));
            // 30 Sep 2026: adjusting stamps is gated by the same facts (stampAdjust.js, the rule
            // loyalty-earn applies), so the button never shows to someone the function refuses.
            setCanAdjust(canAdjustStamps({
              user: { id: me.id, is_anonymous: !!me.is_anonymous },
              profileRole: prof?.role ?? null,
              profileOrgId: prof?.org_id ?? null,
              linkRole: linkRoles.find((r) => r === 'owner' || r === 'manager') ?? linkRoles[0] ?? null,
              venueOrgId: orgId,
            }));
          } catch (e) { console.warn('[Customers] role read failed:', e?.message); }
        })();

        // The first page of customers (v5.9.78, Peter: "the back office says no customers but
        // there is 8000"). In primary key order: the row security check on customers runs per
        // row, so "newest first" had to check all 8,028 rows (7.5 s as a venue owner, over the
        // API's 8 s limit) and the read failed. A key walk stops after the page. The list is
        // sorted on screen; a search asks the database, so every customer is findable.
        const { data: customerRows, error: custErr } = await supabase
          .from('customers')
          .select('id, name, phone, phone_raw, email, marketing_opt_in, marketing_opt_in_at, notes, allergens, created_at, updated_at')
          .eq('org_id', orgId).is('deleted_at', null)
          // v5.9.80: newest first again. Migration 20260926b (run 26 Sep) made the security rule
          // run once per read and added the (org_id, updated_at desc) index: 16 ms for 1,000.
          .order('updated_at', { ascending: false })
          .limit(CUSTOMER_PAGE_SIZE);
        if (custErr) { setLoadError(custErr.message || 'The customer list could not be read.'); return; }
        // 28 Sep 2026 (Peter: "1000 total" when there are 8,030): count every customer, not the page.
        supabase.from('customers').select('id', { count: 'exact', head: true }).eq('org_id', orgId).is('deleted_at', null)
          .then(({ count, error }) => { if (!error && typeof count === 'number') setTotalCount(count); }, () => {});
        const ids = (customerRows || []).map(c => c.id);

        // Per venue stats, by VENUE: the old read listed 1,000 customer ids in the URL (37 KB).
        const locIds = (locs || []).map(l => l.id);
        let clRows = [];
        if (locIds.length) {
          const { data } = await supabase
            .from('customer_locations')
            .select('*')
            .in('location_id', locIds);
          clRows = data || [];
        }
        // Group customer_locations by customer_id
        const byCust = {};
        clRows.forEach(cl => {
          if (!byCust[cl.customer_id]) byCust[cl.customer_id] = [];
          byCust[cl.customer_id].push({ ...cl, locationName: locMap[cl.location_id] || '—' });
        });

        // Roll up
        const enriched = (customerRows || []).map(c => enrichCustomer(c, byCust[c.id] || []));
        setCustomers(enriched);

        // v5.5.223: Fetch loyalty data from platform DB
        if (platformSupabase && ids.length) {
          try {
            // Resolve company_id via platform locations
            const activeLocId = getActiveLocationSync() || locId;
            const { data: platLoc } = await platformSupabase.from('locations')
              .select('company_id')
              .or(`ops_location_id.eq.${activeLocId},id.eq.${activeLocId}`)
              .limit(1).maybeSingle();

            if (platLoc?.company_id) {
              // 21 Oct 2026: points on or off for this company (the rule loyalty-balance uses).
              platformSupabase.from('loyalty_config').select('enabled, points_enabled, stamps_enabled')
                .eq('company_id', platLoc.company_id).maybeSingle()
                .then(({ data: cfg, error: cfgErr }) => {
                  if (cfgErr || !cfg) return;
                  const on = cfg.enabled !== false;
                  setLoyaltyFlags({ pointsOn: on && cfg.points_enabled !== false, stampsOn: on && cfg.stamps_enabled !== false });
                }, () => {});
              // v5.5.257: stamp card programs (a handful per company).
              let progs = [];
              try {
                const { data } = await platformSupabase
                  .from('stamp_card_programs')
                  .select('id, name, icon, stamps_required, reward_description, active')
                  .eq('company_id', platLoc.company_id)
                  .eq('active', true);
                progs = data || [];
                setStampPrograms(progs);
              } catch (e) { console.warn('[Customers] stamp programs fetch:', e?.message); }
              orgRef.current = { ...orgRef.current, companyId: platLoc.company_id, hasStampPrograms: progs.length > 0 };
              // Memberships, tiers and stamp cards for the customers on screen (v5.9.80).
              await loadLoyaltyFor(platLoc.company_id, ids, progs.length > 0);
            }
          } catch (loyaltyErr) {
            console.warn('[Customers] loyalty fetch failed:', loyaltyErr?.message);
          }
        }
      } catch (err) {
        console.warn('[Customers] load failed:', err?.message || err);
        setLoadError(err?.message || 'The customer list could not be read.');
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  // v5.9.78: a search of two or more characters asks the database (the list holds one page).
  // Debounced; a late answer for an older term is dropped; found rows join the list.
  const searchSeq = useRef(0);
  useEffect(() => {
    const orFilter = customerSearchOr(search);
    const { orgId, locMap } = orgRef.current;
    if (!orFilter || !orgId || isMock || !supabase) { setSearching(false); return undefined; }
    const seq = ++searchSeq.current;
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const { data: found } = await supabase
          .from('customers')
          .select('id, name, phone, phone_raw, email, marketing_opt_in, marketing_opt_in_at, notes, allergens, created_at, updated_at')
          .eq('org_id', orgId).is('deleted_at', null)
          .or(orFilter)
          .limit(100);
        if (seq !== searchSeq.current) return;
        const fresh = (found || []).filter((c) => !customers.some((k) => k.id === c.id));
        if (fresh.length) {
          let byCust = {};
          const { data: cl } = await supabase.from('customer_locations').select('*').in('customer_id', fresh.map((c) => c.id));
          (cl || []).forEach((row) => { (byCust[row.customer_id] = byCust[row.customer_id] || []).push({ ...row, locationName: locMap[row.location_id] || '—' }); });
          if (seq !== searchSeq.current) return;
          setCustomers((cs) => mergeCustomerRows(cs, fresh.map((c) => enrichCustomer(c, byCust[c.id] || []))));
          const { companyId, hasStampPrograms } = orgRef.current;
          loadLoyaltyFor(companyId, fresh.map((c) => c.id), hasStampPrograms).catch((e) => console.warn('[Customers] search loyalty:', e?.message));
        }
      } catch (e) { console.warn('[Customers] search failed:', e?.message || e); }
      finally { if (seq === searchSeq.current) setSearching(false); }
    }, 350);
    return () => clearTimeout(t);
  }, [search]);   // eslint-disable-line react-hooks/exhaustive-deps

  const filtered = useMemo(() => {
    const s = search.trim().toLowerCase();
    const sd = search.replace(/\s/g, '');
    const now = Date.now();
    const dayMs = 86400000;

    let rows = customers;
    if (s) {
      rows = rows.filter(c =>
        (c.name || '').toLowerCase().includes(s) ||
        (c.phone || '').replace(/\s/g, '').includes(sd) ||
        (c.phone_raw || '').replace(/\s/g, '').includes(sd) ||
        (c.email || '').toLowerCase().includes(s)
      );
    }
    if (filterLoc !== 'all') {
      rows = rows.filter(c => c.stats.some(x => x.location_id === filterLoc));
    }
    if (filterRange !== 'all') {
      rows = rows.filter(c => {
        if (!c.lastVisit) return filterRange === 'dormant';
        const ageDays = (now - new Date(c.lastVisit).getTime()) / dayMs;
        if (filterRange === '7d')  return ageDays <= 7;
        if (filterRange === '30d') return ageDays <= 30;
        if (filterRange === '90d') return ageDays <= 90;
        if (filterRange === 'dormant') return ageDays > 90;
        return true;
      });
    }
    if (filterMarketing === 'optIn')  rows = rows.filter(c => c.marketing_opt_in);
    if (filterMarketing === 'optOut') rows = rows.filter(c => !c.marketing_opt_in);
    if (filterLoyalty === 'member')    rows = rows.filter(c => !!loyaltyMap[c.id]);
    if (filterLoyalty === 'notMember') rows = rows.filter(c => !loyaltyMap[c.id]);

    // Sort
    rows = [...rows].sort((a, b) => {
      let av, bv;
      if (sortBy === 'lastVisit') { av = a.lastVisit ? new Date(a.lastVisit).getTime() : 0; bv = b.lastVisit ? new Date(b.lastVisit).getTime() : 0; }
      else if (sortBy === 'spend') { av = a.totalSpend; bv = b.totalSpend; }
      else if (sortBy === 'visits') { av = a.totalVisits; bv = b.totalVisits; }
      else if (sortBy === 'sites') { av = a.siteCount || 0; bv = b.siteCount || 0; }
      else if (sortBy === 'points') { av = loyaltyMap[a.id]?.points_balance || 0; bv = loyaltyMap[b.id]?.points_balance || 0; }
      else { av = (a.name || '').toLowerCase(); bv = (b.name || '').toLowerCase(); }
      if (av < bv) return sortDir === 'asc' ? -1 : 1;
      if (av > bv) return sortDir === 'asc' ? 1 : -1;
      return 0;
    });
    return rows;
  }, [customers, search, filterLoc, filterRange, filterMarketing, filterLoyalty, loyaltyMap, sortBy, sortDir]);

  const selected = useMemo(() => filtered.find(c => c.id === selectedId) || customers.find(c => c.id === selectedId) || null, [filtered, customers, selectedId]);

  // 26 Sep 2026: after a merge the folded in profile leaves the list and the survivor is shown,
  // with the visit records, points and stamps it now holds.
  const handleMerged = async (res) => {
    const goneId = res?.merged_source_id || null;
    const survivor = res?.survivor || null;
    if (goneId) {
      setCustomers((cs) => cs.filter((c) => c.id !== goneId));
      setLoyaltyMap((m) => { const n = { ...m }; delete n[goneId]; return n; });
      setStampDataMap((m) => { const n = { ...m }; delete n[goneId]; return n; });
    }
    if (!survivor?.id) { setSelectedId(null); return; }
    let stats = [];
    try {
      const { data } = await supabase.from('customer_locations').select('*').eq('customer_id', survivor.id);
      const { locMap } = orgRef.current;
      stats = (data || []).map((cl) => ({ ...cl, locationName: locMap[cl.location_id] || 'Other venue' }));
    } catch (e) { console.warn('[Customers] survivor stats:', e?.message); }
    const row = enrichCustomer(survivor, stats);
    setCustomers((cs) => mergeCustomerRows(cs.filter((c) => c.id !== goneId).map((c) => (c.id === row.id ? { ...c, ...row } : c)), [row]));
    setSelectedId(survivor.id);
    const { companyId, hasStampPrograms } = orgRef.current;
    loadLoyaltyFor(companyId, [survivor.id], hasStampPrograms).catch((e) => console.warn('[Customers] survivor loyalty:', e?.message));
  };

  const toggleSort = (col) => {
    if (sortBy === col) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortBy(col); setSortDir('desc'); }
  };

  const exportCSV = () => {
    const cols = [
      ['Name',         c => c.name],
      ['Phone',        c => c.phone_raw || c.phone || ''],
      ['Email',        c => c.email || ''],
      ['Loyalty member', c => loyaltyMap[c.id] ? 'yes' : 'no'],
      ['Points',       c => loyaltyMap[c.id]?.points_balance || 0],
      ['Total visits', c => c.totalVisits || 0],
      ['Lifetime spend', c => (c.totalSpend || 0).toFixed(2)],
      ['Last visit',   c => c.lastVisit ? new Date(c.lastVisit).toISOString() : ''],
      ['Locations',    c => c.stats.map(s => s.locationName).join('; ')],
      ['Marketing opt-in', c => c.marketing_opt_in ? 'yes' : 'no'],
      ['Notes',        c => (c.notes || '').replace(/[\r\n]+/g, ' ')],
    ];
    const esc = v => {
      let s = String(v ?? '');
      // Neutralise spreadsheet formula injection (=,+,-,@ leading chars).
      if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const header = cols.map(c => esc(c[0])).join(',');
    const rows = filtered.map(c => cols.map(col => esc(col[1](c))).join(','));
    const csv = [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'customers-' + new Date().toISOString().slice(0, 10) + '.csv';
    a.click();
    URL.revokeObjectURL(url);
  };

  // v4.6.64: insights view shown via the tab bar at the top.
  if (view === 'insights') {
    return (
      <div style={{ display:'flex', flexDirection:'column', height:'100%', overflow:'hidden' }}>
        <ViewTabs view={view} setView={setView} />
        <Insights customers={customers} locations={allLocations} insightsTab={insightsTab} setInsightsTab={setInsightsTab}/>
      </div>
    );
  }
  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', overflow:'hidden' }}>
      <ViewTabs view={view} setView={setView} />
      <div style={{ display:'flex', flex:1, overflow:'hidden' }}>
      {/* Left: list + filters */}
      <div style={{ width: selected ? 540 : '100%', borderRight: selected ? '1px solid var(--bdr)' : 'none', display:'flex', flexDirection:'column', flexShrink:0, overflow:'hidden' }}>
        {/* Header */}
        <div style={{ padding: '20px 24px 12px', borderBottom: '1px solid var(--bdr)' }}>
          <div style={{ display:'flex', alignItems:'baseline', justifyContent:'space-between' }}>
            <div>
              <div style={{ fontSize:22, fontWeight:800, color:'var(--t1)' }}>Customers</div>
              <div style={{ fontSize:13, color:'var(--t3)', marginTop:4 }}>{(totalCount ?? customers.length).toLocaleString('en-GB')} total · {filtered.length.toLocaleString('en-GB')} matching filter{totalCount != null && totalCount > customers.length ? ` (newest ${customers.length.toLocaleString('en-GB')} listed, search finds everyone)` : ''}</div>
            </div>
            <button onClick={exportCSV} disabled={!filtered.length}
              style={{ padding:'8px 14px', borderRadius:8, border:'1px solid var(--bdr2)', background: filtered.length ? 'var(--bg3)' : 'var(--bg2)', color: filtered.length ? 'var(--t1)' : 'var(--t4)', fontFamily:'inherit', fontWeight:700, fontSize:12, cursor: filtered.length ? 'pointer' : 'not-allowed' }}>
              Export CSV
            </button>
          </div>
          {/* Search */}
          <input type="text" placeholder="Search by name, phone, email…" value={search} onChange={e => setSearch(e.target.value)}
            style={{ width:'100%', marginTop:14, padding:'10px 14px', fontSize:14, borderRadius:8, border:'1.5px solid var(--bdr)', background:'var(--bg2)', color:'var(--t1)', fontFamily:'inherit' }}/>
          {customerListCaption(customers.length, searching) && (
            <div style={{ fontSize:11, color:'var(--t4)', marginTop:6 }}>{customerListCaption(customers.length, searching)}</div>
          )}
          {/* Filters */}
          <div style={{ display:'flex', gap:12, flexWrap:'wrap', marginTop:12 }}>
            <Filter label="Location" value={filterLoc} onChange={setFilterLoc} options={[['all','All locations'], ...allLocations.map(l => [l.id, l.name])]} />
            <Filter label="Last visit" value={filterRange} onChange={setFilterRange} options={[['all','All time'],['7d','Last 7 days'],['30d','Last 30 days'],['90d','Last 90 days'],['dormant','Dormant (90+)']]}/>
            <Filter label="Marketing" value={filterMarketing} onChange={setFilterMarketing} options={[['all','All'],['optIn','Opt-in only'],['optOut','Opt-out only']]}/>
            <Filter label="Loyalty" value={filterLoyalty} onChange={setFilterLoyalty} options={[['all','All'],['member','Members only'],['notMember','Not enrolled']]}/>
          </div>
        </div>

        {/* List */}
        <div style={{ flex:1, overflowY:'auto' }}>
          {loading ? (
            <div style={{ padding:'60px 20px', textAlign:'center', color:'var(--t4)' }}>Loading customers…</div>
          ) : loadError && customers.length === 0 ? (
            <div style={{ padding:'60px 20px', textAlign:'center', color:'var(--red)' }}>
              <div style={{ fontSize:14, fontWeight:700 }}>The customer list could not be read</div>
              <div style={{ fontSize:12, marginTop:4, color:'var(--t3)' }}>{loadError}. Reload the page; if it keeps happening, tell support.</div>
            </div>
          ) : filtered.length === 0 ? (
            <div style={{ padding:'60px 20px', textAlign:'center', color:'var(--t4)' }}>
              <div style={{ marginBottom:8, opacity:.35, display:'flex', justifyContent:'center' }}><Icon name="users" size={36} /></div>
              <div style={{ fontSize:14, fontWeight:700, color:'var(--t3)' }}>{customers.length === 0 ? 'No customers yet' : searching ? 'Searching…' : 'No matches'}</div>
              <div style={{ fontSize:12, marginTop:4 }}>{customers.length === 0 ? 'Take a takeaway order with a phone number to start the database.' : searching ? 'Asking the database for every customer.' : 'Try a different search or clear the filters.'}</div>
            </div>
          ) : (
            <div>
              {/* Header row */}
              <div style={{ display:'grid', gridTemplateColumns:'2.2fr 1.4fr 0.9fr 0.8fr 1fr 1fr', gap:4, padding:'10px 24px', fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em', background:'var(--bg2)', borderBottom:'1px solid var(--bdr)', position:'sticky', top:0, zIndex:1 }}>
                <SortHeader col="name" sortBy={sortBy} sortDir={sortDir} onClick={toggleSort}>Customer</SortHeader>
                <span>Phone</span>
                <span style={{ textAlign:'center' }}>Loyalty</span>
                <SortHeader col="points" sortBy={sortBy} sortDir={sortDir} onClick={toggleSort} align="right">Points</SortHeader>
                <SortHeader col="spend" sortBy={sortBy} sortDir={sortDir} onClick={toggleSort} align="right">Spend</SortHeader>
                <SortHeader col="lastVisit" sortBy={sortBy} sortDir={sortDir} onClick={toggleSort} align="right">Last visit</SortHeader>
              </div>
              {filtered.map(c => {
                const isSel = selectedId === c.id;
                const loyalty = loyaltyMap[c.id];
                const tier = loyalty?.tier_id ? tierMap[loyalty.tier_id] : null;
                return (
                  <div key={c.id} onClick={() => setSelectedId(isSel ? null : c.id)}
                    style={{ display:'grid', gridTemplateColumns:'2.2fr 1.4fr 0.9fr 0.8fr 1fr 1fr', gap:4, padding:'10px 24px', fontSize:13, alignItems:'center', borderBottom:'1px solid var(--bdr)', cursor:'pointer', background: isSel ? 'var(--acc-d)' : 'transparent' }}>
                    <div style={{ minWidth:0 }}>
                      <div style={{ fontWeight:700, color:'var(--t1)', overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{c.name}</div>
                      {c.email && <div style={{ fontSize:11, color:'var(--t4)', marginTop:2, overflow:'hidden', textOverflow:'ellipsis', whiteSpace:'nowrap' }}>{c.email}</div>}
                    </div>
                    <div style={{ color:'var(--t2)', fontFamily:'var(--font-mono)', fontSize:12 }}>{showPhone(c.phone_raw || c.phone) || '—'}</div>
                    <div style={{ textAlign:'center' }}>
                      {loyalty ? (
                        <span style={{ fontSize:10, fontWeight:800, padding:'2px 8px', borderRadius:10, background:'rgba(76,175,80,0.12)', color:'var(--grn,#4caf50)', border:'1px solid rgba(76,175,80,0.25)' }}>
                          {tier ? tier.name : 'Member'}
                        </span>
                      ) : (
                        <span style={{ fontSize:10, fontWeight:600, color:'var(--t4)' }}>—</span>
                      )}
                    </div>
                    <div style={{ textAlign:'right', color: loyalty ? 'var(--t1)' : 'var(--t4)', fontWeight:700, fontFamily:'var(--font-mono)', fontSize:12 }}>
                      {loyalty ? (loyalty.points_balance || 0) : '—'}
                    </div>
                    <div style={{ textAlign:'right', color:'var(--acc)', fontWeight:700, fontFamily:'var(--font-mono)' }}>{fmtMoney(c.totalSpend)}</div>
                    <div style={{ textAlign:'right', color:'var(--t3)', fontSize:12 }}>{fmtRel(c.lastVisit)}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Right: detail panel */}
      {selected && <DetailPanel customer={selected} loyalty={loyaltyMap[selected.id]} tier={loyaltyMap[selected.id]?.tier_id ? tierMap[loyaltyMap[selected.id].tier_id] : null} stampCards={stampDataMap[selected.id] || []} stampPrograms={stampPrograms} pointsOn={loyaltyFlags?.pointsOn !== false} orgId={orgId} canMerge={canMerge} canAdjust={canAdjust} onMerged={handleMerged} onStampCardChanged={(custId, card) => {
        // 30 Sep 2026: the balance the function answered with replaces the card on screen at once.
        setStampDataMap((m) => ({ ...m, [custId]: mergeAdjustedCard(m[custId], custId, orgRef.current.companyId, card) }));
      }} onClose={() => setSelectedId(null)} onChanged={(updated) => {
        setCustomers(cs => cs.map(c => c.id === updated.id ? { ...c, ...updated } : c));
      }} onDeleted={() => {
        setCustomers(cs => cs.filter(c => c.id !== selected.id));
        setSelectedId(null);
      }}/>}
      </div>
    </div>
  );
}

// ── Sub-components ───────────────────────────────────────────────

function Filter({ label, value, onChange, options }) {
  return (
    <div style={{ display:'flex', alignItems:'center', gap:6 }}>
      <span style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.07em' }}>{label}</span>
      <select value={value} onChange={e => onChange(e.target.value)}
        style={{ padding:'5px 8px', fontSize:12, borderRadius:6, border:'1px solid var(--bdr)', background:'var(--bg3)', color:'var(--t2)', fontFamily:'inherit', cursor:'pointer' }}>
        {options.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );
}

function SortHeader({ col, sortBy, sortDir, onClick, align = 'left', children }) {
  const active = sortBy === col;
  return (
    <span onClick={() => onClick(col)} style={{ cursor:'pointer', textAlign: align, color: active ? 'var(--acc)' : 'inherit', userSelect:'none' }}>
      {children}{active ? (sortDir === 'asc' ? ' ↑' : ' ↓') : ''}
    </span>
  );
}

function DetailPanel({ customer, loyalty, tier, stampCards = [], stampPrograms = [], pointsOn = true, orgId = null, canMerge = false, canAdjust = false, onMerged, onStampCardChanged, onClose, onChanged, onDeleted }) {
  const [orders, setOrders] = useState([]);
  // 30 Sep 2026: rewards available = completed cards MINUS redeem rows (the same sum loyalty-balance
  // and the till make), so the card here reads the same as the checkout. { program_id: count }.
  const [redeemed, setRedeemed] = useState({});
  // 21 Oct 2026: until the redeem rows are read, "ready now" is not known. Showing completed cards
  // as ready in that moment (or after a failed read) is how a used free drink looks owed.
  const [redeemStatus, setRedeemStatus] = useState('loading');   // loading | ok | failed
  const redeemedLoaded = redeemStatus === 'ok';
  const [adjusting, setAdjusting] = useState(null);   // the programme whose adjust form is open
  useEffect(() => {
    let alive = true;
    setRedeemed({});
    setRedeemStatus('loading');
    if (isMock || !supabase || !stampPrograms.length) { setRedeemStatus('ok'); return undefined; }
    supabase.from('stamp_transactions').select('program_id, type').eq('customer_id', customer.id).eq('type', 'redeem').limit(1000)
      .then(({ data, error }) => {
        if (!alive) return;
        if (error) { console.warn('[DetailPanel] redeem rows:', error.message); setRedeemStatus('failed'); return; }
        setRedeemed(redeemedByProgram(data || []));
        setRedeemStatus('ok');
      }, () => { if (alive) setRedeemStatus('failed'); });
    return () => { alive = false; };
  }, [customer.id, stampPrograms.length]);
  // 21 Oct 2026: rewards ready on every stamp card (completed minus redeem rows), for a stamps only company's stat.
  const stampsReady = stampPrograms.reduce((n, prog) => n + rewardsAvailable(stampCards.find((sc) => sc.program_id === prog.id), redeemed[prog.id] || 0), 0);
  const [merge, setMerge] = useState(null);   // 26 Sep 2026: { other } while the merge panel is open
  const [clash, setClash] = useState(null);   // 26 Sep 2026: { field, holder } after a save hit a unique index
  const [reload, setReload] = useState(0);    // 26 Sep 2026: a merge into THIS customer brings in orders and gift cards
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [giftCards, setGiftCards] = useState([]);
  const [giftLoading, setGiftLoading] = useState(false);
  // 5.12.67: the links this customer clicked in campaign and automation emails (marketing_link_clicks,
  // read under the company's own row rule). [] until the SQL 20261126a has run.
  const [clicks, setClicks] = useState([]);
  const [form, setForm] = useState({
    name: customer.name || '',
    phone_raw: customer.phone_raw || customer.phone || '',
    email: customer.email || '',
    notes: customer.notes || '',
    marketing_opt_in: !!customer.marketing_opt_in,
    allergens: Array.isArray(customer.allergens) ? customer.allergens : [],  // v4.6.67
  });

  useEffect(() => {
    (async () => {
      if (isMock || !supabase) { setLoading(false); return; }
      try {
        setLoading(true);
        const { data } = await supabase
          .from('customer_orders')
          .select('id, ordered_at, total, channel, item_summary, location_id, closed_check_id')
          .eq('customer_id', customer.id)
          .order('ordered_at', { ascending: false })
          .limit(50);
        setOrders(data || []);
      } catch (err) {
        console.warn('[DetailPanel orders] failed:', err?.message || err);
      } finally {
        setLoading(false);
      }
    })();

    // v5.5.203: Fetch gift cards linked to this customer by email or phone
    (async () => {
      if (isMock || !supabase) return;
      const email = customer.email?.trim();
      const phone = customer.phone_raw?.trim() || customer.phone?.trim();
      if (!email && !phone) { setGiftCards([]); return; }
      setGiftLoading(true);
      try {
        const seen = new Set();
        const cards = [];
        // Search by email first
        if (email) {
          const res = await callGift('gift-list', { search: email, limit: 100 });
          (res.cards || []).forEach(c => {
            if ((c.recipient_email || '').toLowerCase() === email.toLowerCase()) {
              seen.add(c.id);
              cards.push(c);
            }
          });
        }
        // Search by phone (dedup)
        if (phone) {
          const res = await callGift('gift-list', { search: phone, limit: 100 });
          (res.cards || []).forEach(c => {
            if (!seen.has(c.id) && (c.recipient_phone || '') === phone) {
              seen.add(c.id);
              cards.push(c);
            }
          });
        }
        setGiftCards(cards);
      } catch (err) {
        console.warn('[DetailPanel giftCards] failed:', err?.message || err);
        setGiftCards([]);
      } finally {
        setGiftLoading(false);
      }
    })();

    (async () => {
      if (isMock || !supabase) { setClicks([]); return; }
      try {
        const { data } = await supabase.from('marketing_link_clicks').select('id, url, clicked_at, campaign_id, workflow_id').eq('customer_id', customer.id).order('clicked_at', { ascending: false }).limit(50);
        setClicks(Array.isArray(data) ? data : []);
      } catch { setClicks([]); }
    })();

    setForm({
      name: customer.name || '',
      phone_raw: customer.phone_raw || customer.phone || '',
      email: customer.email || '',
      notes: customer.notes || '',
      marketing_opt_in: !!customer.marketing_opt_in,
      allergens: Array.isArray(customer.allergens) ? customer.allergens : [],
    });
    setEditing(false);
    setClash(null);
    setMerge(null);
  }, [customer.id, reload]);

  const handleSave = async () => {
    if (isMock || !supabase) return;
    try {
      const patch = {
        name: form.name.trim() || customer.name,
        phone_raw: form.phone_raw.trim() || null,
        email: form.email.trim() || null,
        notes: form.notes.trim() || null,
        marketing_opt_in: !!form.marketing_opt_in,
        allergens: Array.isArray(form.allergens) ? form.allergens : [],  // v4.6.67
        updated_at: new Date().toISOString(),
      };
      if (form.marketing_opt_in && !customer.marketing_opt_in) {
        patch.marketing_opt_in_at = new Date().toISOString();
      }
      const { data, error } = await supabase.from('customers').update(patch).eq('id', customer.id).select().single();
      if (error) throw error;
      reportSave('customer', null);
      onChanged?.(data);
      setEditing(false);
      setClash(null);
    } catch (err) {
      reportSave('customer', err);
      // 26 Sep 2026: a phone or email another profile already holds is almost always the same
      // person twice (Ela Stettner: imported with her email, then a blank profile from her
      // phone). Say whose it is and offer the merge, never the raw unique index error.
      const field = uniqueClashOf(err);
      if (field) {
        const value = field === 'email' ? form.email.trim() : form.phone_raw.trim();
        let holder = null;
        try {
          let q = supabase.from('customers').select('id, name, phone, phone_raw, email, created_at')
            .eq('org_id', orgId).is('deleted_at', null).neq('id', customer.id).limit(10);
          q = field === 'email' ? q.ilike('email', exactIlike(value)) : q.eq('phone', value);
          const { data: rows } = await q;
          holder = clashHolder(field, value, rows || [], customer.id);
        } catch (e) { console.warn('[DetailPanel] clash lookup failed:', e?.message || e); }
        setClash({ field, holder });
        return;
      }
      alert('Save failed: ' + (err?.message || err));
    }
  };

  const handleDelete = async () => {
    if (!confirm('Soft-delete this customer? Their order history stays for audit, but they\'ll disappear from search and reports. (GDPR right-to-be-forgotten.)')) return;
    if (isMock || !supabase) { alert('Not connected to the database — this customer was NOT deleted.'); return; }
    try {
      // GDPR: closing the panel implies the record is gone. Only say that if the
      // row really was stamped — a rejected or 0-row update leaves the customer
      // fully searchable, which is a compliance failure, not a cosmetic one.
      const { data, error } = await supabase.from('customers')
        .update({ deleted_at: new Date().toISOString() }).eq('id', customer.id).select('id');
      if (error) throw error;
      if (!data || data.length === 0) throw new Error(`Update matched 0 rows for customer ${customer.id} — RLS may have blocked it`);
      reportSave('customer erasure', null);
      onDeleted?.();
    } catch (err) {
      reportSave('customer erasure', err);
      alert('NOT deleted — this customer is still in the database and still appears in search and reports.\n\n' + (err?.message || err));
    }
  };

  return (
    <div style={{ flex:1, overflowY:'auto' }}>
      {/* Header */}
      <div style={{ padding:'18px 22px 14px', borderBottom:'1px solid var(--bdr)', display:'flex', alignItems:'flex-start', justifyContent:'space-between', gap:12, position:'sticky', top:0, background:'var(--bg1)', zIndex:2 }}>
        <div style={{ minWidth:0, flex:1 }}>
          <div style={{ fontSize:18, fontWeight:800, color:'var(--t1)', overflow:'hidden', textOverflow:'ellipsis' }}>{customer.name}</div>
          <div style={{ fontSize:12, color:'var(--t3)', marginTop:4 }}>
            <span style={{ fontFamily:'var(--font-mono)' }}>{showPhone(customer.phone_raw || customer.phone || '')}</span>
            {customer.email && <span> · {customer.email}</span>}
          </div>
        </div>
        <button onClick={onClose} style={{ width:28, height:28, padding:0, border:'1px solid var(--bdr)', background:'var(--bg3)', color:'var(--t3)', borderRadius:6, cursor:'pointer', fontSize:16, fontFamily:'inherit', flexShrink:0 }}>×</button>
      </div>

      {/* Stats overview */}
      <div style={{ padding:'14px 22px', borderBottom:'1px solid var(--bdr)', display:'grid', gridTemplateColumns:'repeat(3, 1fr)', gap:10 }}>
        <Stat label="Lifetime spend" value={fmtMoney(customer.totalSpend)} color="var(--acc)"/>
        <Stat label="Total visits" value={customer.totalVisits || 0}/>
        <Stat label="Last visit" value={fmtRel(customer.lastVisit)}/>
      </div>

      {/* v5.5.223: Loyalty & gift card stats */}
      <div style={{ padding:'14px 22px', borderBottom:'1px solid var(--bdr)', display:'grid', gridTemplateColumns:'repeat(3, 1fr)', gap:10 }}>
        <div style={{ background:'var(--bg2)', borderRadius:8, padding:'8px 10px' }}>
          <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.07em' }}>Loyalty</div>
          <div style={{ marginTop:4 }}>
            {loyalty ? (
              <span style={{ fontSize:12, fontWeight:800, padding:'3px 10px', borderRadius:10, background:'rgba(76,175,80,0.12)', color:'var(--grn,#4caf50)', border:'1px solid rgba(76,175,80,0.25)' }}>
                {tier ? tier.name : 'Member'}
              </span>
            ) : (
              <span style={{ fontSize:12, fontWeight:600, color:'var(--t4)' }}>Not enrolled</span>
            )}
          </div>
        </div>
        {pointsOn ? (
          <Stat label="Points" value={loyalty ? (loyalty.points_balance || 0) : '—'} color={loyalty ? 'var(--acc)' : 'var(--t4)'}/>
        ) : (
          // 21 Oct 2026: a stamps only company has no points to show; rewards ready is what staff are asked.
          <Stat label="Rewards ready" value={redeemedLoaded ? stampsReady : '…'} color={redeemedLoaded && stampsReady > 0 ? 'var(--acc)' : 'var(--t4)'}/>
        )}
        <Stat label="Gift cards" value={giftCards.length} color={giftCards.length > 0 ? 'var(--grn,#4caf50)' : 'var(--t4)'}/>
      </div>

      {/* v5.5.223: Loyalty details (when enrolled) */}
      {loyalty && (
        <div style={{ padding:'14px 22px', borderBottom:'1px solid var(--bdr)' }}>
          <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em', marginBottom:8 }}>Loyalty details</div>
          <div style={{ display:'flex', flexDirection:'column', gap:6, fontSize:12 }}>
            <Row label="Member code" value={loyalty.member_code || '—'}/>
            {/* 21 Oct 2026: the points rows only when the company runs points. "Loyalty visits" was
                0 next to Total visits 6 at Coffee Boy: loyalty-earn counts a visit there only when
                the sale earns points, so at a stamps only company it never moves. Total visits
                (top) is every visit at every site. */}
            {!pointsOn && <Row label="Collects" value="Stamps only (points are off)"/>}
            {pointsOn && <Row label="Points balance" value={loyalty.points_balance || 0}/>}
            {pointsOn && <Row label="Total earned" value={loyalty.points_earned_total || 0}/>}
            {pointsOn && <Row label="Total redeemed" value={loyalty.points_redeemed_total || 0}/>}
            {pointsOn && <Row label="Visits that earned points" value={loyalty.visit_count || 0}/>}
            {pointsOn && loyalty.lifetime_spend_minor > 0 && <Row label="Spend that earned points" value={fmtMoney((loyalty.lifetime_spend_minor || 0) / 100)}/>}
            <Row label="Enrolled" value={fmtDate(loyalty.enrolled_at)}/>
            {pointsOn && loyalty.last_earn_at && <Row label="Last earned" value={fmtRel(loyalty.last_earn_at)}/>}
            {tier && <Row label="Tier" value={tier.name}/>}
          </div>
        </div>
      )}

      {/* v5.5.257: Stamp cards */}
      {stampPrograms.length > 0 && (
        <div style={{ padding:'14px 22px', borderBottom:'1px solid var(--bdr)' }}>
          <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em', marginBottom:8 }}>Stamp cards</div>
          <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
            {stampPrograms.map(prog => {
              const card = stampCards.find(sc => sc.program_id === prog.id);
              const collected = card?.stamps_collected || 0;
              const completed = card?.completed_count || 0;
              const available = rewardsAvailable(card, redeemed[prog.id] || 0);
              // 21 Oct 2026: plain words, the same as the loyalty app. "1x completed" next to "No
              // reward yet" read as a free drink still owed when it was already used.
              const words = stampCardWords({ finished: completed, ready: available });
              const pct = Math.min(100, Math.round((collected / prog.stamps_required) * 100));
              return (
                <div key={prog.id} style={{ padding:'10px 12px', background:'var(--bg2)', borderRadius:8, border:'1px solid var(--bdr)' }}>
                  <div style={{ display:'flex', alignItems:'center', gap:8, marginBottom:6 }}>
                    <span style={{ display:'inline-flex', color:'var(--t2)' }}><EmojiIcon value={prog.icon} fallback="cup" size={18} /></span>
                    <span style={{ fontSize:12, fontWeight:700, color:'var(--t1)', flex:1 }}>{prog.name}</span>
                    <span style={{ fontSize:10, fontWeight:700, color: redeemedLoaded && available > 0 ? 'var(--acc)' : 'var(--t4)', padding:'1px 6px', borderRadius:4, background: redeemedLoaded && available > 0 ? 'var(--acc-d, var(--bg3))' : 'var(--bg3)' }}>
                      {redeemedLoaded ? words.ready : (redeemStatus === 'failed' ? 'Rewards could not be checked' : 'Checking rewards…')}
                    </span>
                    {canAdjust && loyalty && adjusting !== prog.id && (
                      <button onClick={() => setAdjusting(prog.id)} style={btnSmall}>Adjust</button>
                    )}
                  </div>
                  <div style={{ height:6, borderRadius:3, background:'var(--bg3)', overflow:'hidden', marginBottom:4 }}>
                    <div style={{ width:`${pct}%`, height:'100%', borderRadius:3, background:'var(--acc)' }}/>
                  </div>
                  <div style={{ display:'flex', justifyContent:'space-between', fontSize:11, color:'var(--t3)' }}>
                    <span style={{ fontWeight:600 }}>{collected}/{prog.stamps_required} stamps</span>
                    {card?.last_stamp_at && <span>Last: {new Date(card.last_stamp_at).toLocaleDateString('en-GB', { day:'2-digit', month:'short' })}</span>}
                  </div>
                  {completed > 0 && redeemedLoaded && (
                    <div style={{ fontSize:11, color:'var(--t2)', marginTop:3, fontWeight:600 }}>{words.finished} · {words.used} · {words.ready}</div>
                  )}
                  {prog.reward_description && <div style={{ fontSize:10, color:'var(--t4)', marginTop:2 }}>Reward: {prog.reward_description}</div>}
                  {adjusting === prog.id && (
                    <StampAdjustForm customer={customer} program={prog} card={card} available={available}
                      onClose={() => setAdjusting(null)}
                      onDone={(next) => { setAdjusting(null); onStampCardChanged?.(customer.id, next); }}/>
                  )}
                </div>
              );
            })}
          </div>
          {stampPrograms.length > 0 && !loyalty && canAdjust && (
            <div style={{ fontSize:10, color:'var(--t4)', marginTop:8 }}>Stamps can be adjusted once the customer is a loyalty member (they join on their first order).</div>
          )}
        </div>
      )}

      {/* Per-location breakdown */}
      {customer.stats?.length > 0 && (
        <div style={{ padding:'14px 22px', borderBottom:'1px solid var(--bdr)' }}>
          <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em', marginBottom:8 }}>Per location</div>
          <div style={{ display:'flex', flexDirection:'column', gap:6 }}>
            {customer.stats.map(s => (
              <div key={s.location_id} style={{ display:'grid', gridTemplateColumns:'1.4fr 0.8fr 1fr 1fr', gap:10, padding:'8px 10px', fontSize:12, background:'var(--bg2)', borderRadius:6, alignItems:'center' }}>
                <div style={{ color:'var(--t1)', fontWeight:700 }}>{s.locationName}</div>
                <div style={{ textAlign:'right', color:'var(--t2)', fontFamily:'var(--font-mono)' }}>{s.visit_count} visits</div>
                <div style={{ textAlign:'right', color:'var(--acc)', fontFamily:'var(--font-mono)', fontWeight:700 }}>{fmtMoney(s.lifetime_revenue)}</div>
                <div style={{ textAlign:'right', color:'var(--t3)', fontSize:11 }}>{fmtRel(s.last_visit_at)}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Profile (edit / view) */}
      <div style={{ padding:'14px 22px', borderBottom:'1px solid var(--bdr)' }}>
        <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:10 }}>
          <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em' }}>Profile</div>
          {!editing ? (
            <button onClick={() => {
              // 26 Sep 2026: start from the profile as it is NOW (a merge may have just given it a
              // phone or an email), never from what the form held when the panel opened.
              setForm({
                name: customer.name || '',
                phone_raw: customer.phone_raw || customer.phone || '',
                email: customer.email || '',
                notes: customer.notes || '',
                marketing_opt_in: !!customer.marketing_opt_in,
                allergens: Array.isArray(customer.allergens) ? customer.allergens : [],
              });
              setEditing(true);
            }} style={btnSmall}>Edit</button>
          ) : (
            <div style={{ display:'flex', gap:6 }}>
              <button onClick={() => setEditing(false)} style={btnSmall}>Cancel</button>
              <button onClick={handleSave} style={{ ...btnSmall, background:'var(--acc)', color:'#fff', borderColor:'var(--acc)' }}>Save</button>
            </div>
          )}
        </div>
        {clash && (
          <div style={{ marginBottom:10, padding:'10px 12px', borderRadius:8, background:'rgba(245,158,11,.12)', border:'1px solid rgba(245,158,11,.4)', fontSize:12, color:'var(--t1)' }}>
            <div style={{ fontWeight:700 }}>{clashText(clash.field, clash.holder)}</div>
            <div style={{ display:'flex', gap:6, marginTop:8, flexWrap:'wrap' }}>
              {clash.holder && canMerge && (
                <button onClick={() => { setMerge({ other: clash.holder }); setClash(null); }} style={{ ...btnSmall, background:'var(--acc)', color:'#fff', borderColor:'var(--acc)' }}>Merge them</button>
              )}
              {clash.holder && !canMerge && (
                <span style={{ fontSize:11, color:'var(--t3)', alignSelf:'center' }}>Ask an owner or manager to merge them.</span>
              )}
              <button onClick={() => setClash(null)} style={btnSmall}>Dismiss</button>
            </div>
          </div>
        )}
        {editing ? (
          <div style={{ display:'flex', flexDirection:'column', gap:10 }}>
            <Field label="Name"><input type="text" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} style={inputStyle}/></Field>
            <Field label="Phone"><input type="text" value={form.phone_raw} onChange={e => setForm(f => ({ ...f, phone_raw: e.target.value }))} style={inputStyle}/></Field>
            <Field label="Email"><input type="email" value={form.email} onChange={e => setForm(f => ({ ...f, email: e.target.value }))} style={inputStyle}/></Field>
            <Field label="Notes"><textarea value={form.notes} onChange={e => setForm(f => ({ ...f, notes: e.target.value }))} rows={3} style={{ ...inputStyle, resize:'vertical' }}/></Field>
            <Field label="Allergens">
              <div style={{ display:'flex', flexWrap:'wrap', gap:6 }}>
                {["gluten","dairy","milk","eggs","nuts","peanuts","soy","fish","shellfish","sesame","sulphites","celery","mustard","lupin","molluscs"].map(a => {
                  const on = form.allergens.includes(a);
                  return (
                    <button key={a} type="button" onClick={() => setForm(f => ({ ...f, allergens: on ? f.allergens.filter(x => x !== a) : [...f.allergens, a] }))} style={{
                      padding:'4px 10px', fontSize:11, borderRadius:6,
                      border: on ? '1px solid var(--red,#cc5959)' : '1px solid var(--bdr)',
                      background: on ? 'rgba(235,97,97,.12)' : 'var(--bg2)',
                      color: on ? 'var(--red,#cc5959)' : 'var(--t3)',
                      fontFamily:'inherit', fontWeight:600, cursor:'pointer',
                    }}>{a}</button>
                  );
                })}
              </div>
            </Field>
            <label style={{ display:'flex', alignItems:'center', gap:8, fontSize:12, color:'var(--t2)', cursor:'pointer' }}>
              <input type="checkbox" checked={form.marketing_opt_in} onChange={e => setForm(f => ({ ...f, marketing_opt_in: e.target.checked }))}/>
              Marketing opt-in
            </label>
          </div>
        ) : (
          <div style={{ display:'flex', flexDirection:'column', gap:6, fontSize:13 }}>
            {customer.notes && <Row label="Notes" value={customer.notes}/>}
            {Array.isArray(customer.allergens) && customer.allergens.length > 0 && (
              <Row label="Allergens" value={customer.allergens.join(', ')}/>
            )}
            <Row label="Marketing" value={customer.marketing_opt_in ? '✓ Opted in' : '✗ Not opted in'}/>
            <Row label="Customer since" value={fmtDate(customer.created_at)}/>
          </div>
        )}
      </div>

      {/* Gift cards — v5.5.203 */}
      {(giftLoading || giftCards.length > 0) && (
        <div style={{ padding:'14px 22px', borderBottom:'1px solid var(--bdr)' }}>
          <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em', marginBottom:10 }}>Gift cards</div>
          {giftLoading ? (
            <div style={{ fontSize:12, color:'var(--t4)' }}>Loading…</div>
          ) : (
            <div style={{ display:'flex', flexDirection:'column', gap:6 }}>
              {giftCards.map(c => {
                const statusColors = { active:'var(--grn,#4caf50)', redeemed:'var(--t4)', voided:'var(--red,#cc5959)', expired:'var(--red,#cc5959)' };
                const sColor = statusColors[c.status] || 'var(--t4)';
                return (
                  <div key={c.id} style={{ display:'grid', gridTemplateColumns:'auto 1fr auto auto', gap:10, padding:'8px 10px', fontSize:12, background:'var(--bg2)', borderRadius:6, alignItems:'center' }}>
                    <div style={{ fontFamily:'var(--font-mono)', color:'var(--t2)', fontWeight:700 }}>····{c.code_last4}</div>
                    <div style={{ color:'var(--t3)' }}>
                      {fmtMoney((c.balance_minor || 0) / 100)} / {fmtMoney((c.initial_amount_minor || 0) / 100)}
                    </div>
                    <div style={{ fontSize:11, color:sColor, fontWeight:700, textTransform:'capitalize' }}>{c.status}</div>
                    <div style={{ fontSize:11, color:'var(--t4)' }}>{fmtDate(c.issued_at || c.created_at)}</div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* 5.12.67: links clicked in marketing emails */}
      {clicks.length > 0 && (
        <div style={{ padding:'14px 22px', borderBottom:'1px solid var(--bdr)' }}>
          <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em', marginBottom:8 }}>Links clicked in emails</div>
          <div style={{ display:'flex', flexDirection:'column', gap:6, fontSize:12 }}>
            {clicks.map((c) => (
              <div key={c.id} style={{ display:'flex', justifyContent:'space-between', gap:10 }}>
                <a href={c.url} target="_blank" rel="noreferrer" style={{ color:'var(--t2)', wordBreak:'break-all', minWidth:0 }}>{c.url}</a>
                <span style={{ color:'var(--t3)', flexShrink:0 }}>{fmtTime(c.clicked_at)}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Order history */}
      <div>
        <div style={{ padding:'14px 22px 8px' }}>
          <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em' }}>Order history</div>
        </div>
        {loading ? (
          <div style={{ padding:'30px 22px', textAlign:'center', color:'var(--t4)', fontSize:12 }}>Loading…</div>
        ) : orders.length === 0 ? (
          <div style={{ padding:'30px 22px', textAlign:'center', color:'var(--t4)', fontSize:12 }}>No orders recorded yet.</div>
        ) : (
          <div style={{ display:'flex', flexDirection:'column' }}>
            {orders.map(o => (
              <div key={o.id} style={{ padding:'10px 22px', borderBottom:'1px solid var(--bdr)' }}>
                <div style={{ display:'flex', justifyContent:'space-between', alignItems:'baseline', marginBottom:4 }}>
                  <div style={{ fontSize:12, color:'var(--t3)' }}>
                    {fmtTime(o.ordered_at)} <span style={{ color:'var(--t4)' }}>· {o.channel || 'order'}</span>
                  </div>
                  <div style={{ fontSize:14, fontWeight:700, color:'var(--acc)', fontFamily:'var(--font-mono)' }}>{fmtMoney(o.total)}</div>
                </div>
                {Array.isArray(o.item_summary) && o.item_summary.length > 0 && (
                  <div style={{ fontSize:11, color:'var(--t3)', lineHeight:1.5 }}>
                    {o.item_summary.map((i, k) => (
                      <span key={k}>
                        {k > 0 ? ', ' : ''}{i.qty || 1} × {i.name}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Footer: merge (26 Sep 2026) and soft-delete */}
      <div style={{ padding:'12px 22px', borderTop:'1px solid var(--bdr)', display:'flex', justifyContent: canMerge ? 'space-between' : 'flex-end', gap:8 }}>
        {canMerge && (
          <button onClick={() => setMerge({ other: null })} style={btnSmall}>Merge with another customer…</button>
        )}
        <button onClick={handleDelete} style={{ ...btnSmall, color:'var(--red, #cc5959)', borderColor:'var(--red-b, #cc5959)' }}>Delete customer</button>
      </div>

      {merge && (
        <MergePanel current={customer} orgId={orgId} initialOther={merge.other}
          onClose={() => setMerge(null)}
          onMerged={(res) => { setMerge(null); setEditing(false); setReload((n) => n + 1); onMerged?.(res); }}/>
      )}
    </div>
  );
}



// ── 30 Sep 2026: adjust a customer's stamps by hand ──────────────
//
// Peter, Coffee Boy: "need to be able to adjust stamps on the back office for a customer that is
// registered". Owners and managers add or remove stamps, and whole completed cards (rewards
// available), with a reason. The change goes through loyalty-earn (action adjust_stamps), which
// writes the ledger row first and then moves the card; the figures it answers with replace the
// card on screen at once. The rules (what a change does, who may ask) are lib/stampAdjust.js,
// the same file the function runs.
function StampAdjustForm({ customer, program, card, available, onClose, onDone }) {
  const [stampsDelta, setStampsDelta] = useState(0);
  const [rewardsDelta, setRewardsDelta] = useState(0);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const requestId = useRef(newAdjustRequestId());   // one id per open form: a retry never applies twice
  const collected = card?.stamps_collected || 0;
  const need = program.stamps_required || 0;
  const step = (setter, cur, by, min, max) => setter(Math.max(min, Math.min(max, cur + by)));
  const preview = [];
  if (stampsDelta) preview.push(`${stampsDelta > 0 ? '+' : ''}${stampsDelta} stamp${Math.abs(stampsDelta) === 1 ? '' : 's'}`);
  if (rewardsDelta) preview.push(`${rewardsDelta > 0 ? '+' : ''}${rewardsDelta} reward${Math.abs(rewardsDelta) === 1 ? '' : 's'}`);
  const nothing = !stampsDelta && !rewardsDelta;

  const save = async () => {
    if (busy) return;
    setError('');
    if (nothing) { setError('Add or remove at least one stamp or reward.'); return; }
    if (reason.trim().length < 3) { setError('Give a reason (at least 3 characters).'); return; }
    setBusy(true);
    try {
      const j = await callStampAdjust(stampAdjustBody({
        customerId: customer.id,
        locationId: getActiveLocationSync() || await getLocationId(),
        programId: program.id,
        stampsDelta, rewardsDelta, reason, requestId: requestId.current,
      }));
      onDone?.(j.card || null);
    } catch (e) {
      setError(e?.message || 'The adjustment could not be saved.');
      if (e?.card) onDone?.(e.card);   // a refusal still carries the live card: repaint, keep the form
      requestId.current = newAdjustRequestId();   // the next Save is a new request
    } finally {
      setBusy(false);
    }
  };

  const stepBtn = { ...btnSmall, width:28, padding:'4px 0', textAlign:'center', fontSize:13 };
  const numStyle = { minWidth:36, textAlign:'center', fontSize:13, fontWeight:800, color:'var(--t1)', fontFamily:'var(--font-mono)' };
  return (
    <div style={{ marginTop:8, padding:'10px 12px', background:'var(--bg3)', borderRadius:8, border:'1px solid var(--bdr)' }}>
      <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em', marginBottom:8 }}>Adjust {program.name}</div>
      <div style={{ display:'grid', gridTemplateColumns:'1fr auto', gap:8, alignItems:'center', fontSize:12 }}>
        <div>
          <div style={{ color:'var(--t2)', fontWeight:600 }}>Stamps</div>
          <div style={{ color:'var(--t4)', fontSize:10 }}>{collected} of {need} on the card now. {need} stamps complete a card.</div>
        </div>
        <div style={{ display:'flex', alignItems:'center', gap:4 }}>
          <button onClick={() => step(setStampsDelta, stampsDelta, -1, -Math.max(collected, 0), STAMP_ADJUST_MAX)} style={stepBtn} disabled={busy}>−</button>
          <span style={numStyle}>{stampsDelta > 0 ? `+${stampsDelta}` : stampsDelta}</span>
          <button onClick={() => step(setStampsDelta, stampsDelta, 1, -Math.max(collected, 0), STAMP_ADJUST_MAX)} style={stepBtn} disabled={busy}>+</button>
        </div>
        <div>
          <div style={{ color:'var(--t2)', fontWeight:600 }}>Rewards (completed cards)</div>
          <div style={{ color:'var(--t4)', fontSize:10 }}>{rewardsAvailableText(available)} now.</div>
        </div>
        <div style={{ display:'flex', alignItems:'center', gap:4 }}>
          <button onClick={() => step(setRewardsDelta, rewardsDelta, -1, -Math.max(available, 0), STAMP_ADJUST_MAX)} style={stepBtn} disabled={busy}>−</button>
          <span style={numStyle}>{rewardsDelta > 0 ? `+${rewardsDelta}` : rewardsDelta}</span>
          <button onClick={() => step(setRewardsDelta, rewardsDelta, 1, -Math.max(available, 0), STAMP_ADJUST_MAX)} style={stepBtn} disabled={busy}>+</button>
        </div>
      </div>
      <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason (required), for example: lost paper card" maxLength={200} disabled={busy}
        style={{ marginTop:10, width:'100%', boxSizing:'border-box', padding:'7px 10px', fontSize:12, borderRadius:6, border:'1px solid var(--bdr)', background:'var(--bg2)', color:'var(--t1)', fontFamily:'inherit' }}/>
      {error && <div style={{ marginTop:8, fontSize:12, color:'var(--red, #cc5959)' }}>{error}</div>}
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', gap:8, marginTop:10 }}>
        <span style={{ fontSize:11, color: nothing ? 'var(--t4)' : 'var(--t2)' }}>{nothing ? 'No change yet' : preview.join(', ')}</span>
        <div style={{ display:'flex', gap:6 }}>
          <button onClick={onClose} style={btnSmall} disabled={busy}>Cancel</button>
          <button onClick={save} disabled={busy || nothing} style={{ ...btnSmall, background:'var(--acc)', color:'#0b0c10', borderColor:'var(--acc)', opacity: (busy || nothing) ? 0.6 : 1 }}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}

// ── 26 Sep 2026: merge two profiles of one person ────────────────
//
// Peter, Coffee Boy Leeds: "it should have matched the profile together". Ela Stettner was
// imported with her email and 2 stamps; the portal then made a blank profile from her phone.
// Pick the other profile, see what happens (customer-merge preview: which is kept, what moves,
// anything that stops it), then merge. The function decides which profile is kept (the one with
// history) and refuses anything unsafe; this panel only shows it.

function MergePanel({ current, orgId, initialOther = null, onClose, onMerged }) {
  const [q, setQ] = useState('');
  const [found, setFound] = useState([]);
  const [finding, setFinding] = useState(false);
  const [other, setOther] = useState(initialOther);
  const [preview, setPreview] = useState(null);
  const [phoneChoice, setPhoneChoice] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // The other profile, found by the database (the list on screen holds one page).
  useEffect(() => {
    const orFilter = customerSearchOr(q);
    if (other || !orFilter || !orgId || isMock || !supabase) { setFound([]); setFinding(false); return undefined; }
    let live = true;
    setFinding(true);
    const t = setTimeout(async () => {
      try {
        const { data } = await supabase.from('customers')
          .select('id, name, phone, phone_raw, email, created_at')
          .eq('org_id', orgId).is('deleted_at', null).or(orFilter).limit(20);
        if (live) setFound((data || []).filter((c) => c.id !== current.id).slice(0, 8));
      } catch (e) {
        console.warn('[MergePanel] search failed:', e?.message || e);
        if (live) setFound([]);
      } finally { if (live) setFinding(false); }
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [q, other, orgId, current.id]);

  // The preview, again whenever the pair or the phone choice changes. Nothing is written.
  useEffect(() => {
    if (!other) { setPreview(null); return undefined; }
    let live = true;
    setBusy(true);
    setError('');
    callMerge({ action: 'preview', targetId: current.id, sourceId: other.id, phoneChoice })
      .then((j) => {
        if (!live) return;
        if (j?.ok) setPreview(j);
        else { setPreview(null); setError(j?.error || 'The preview could not be made.'); }
      })
      .catch((e) => { if (live) { setPreview(null); setError(e?.message || 'The preview could not be made.'); } })
      .finally(() => { if (live) setBusy(false); });
    return () => { live = false; };
  }, [other, phoneChoice, current.id]);

  const doMerge = async () => {
    if (!other || !preview?.can_merge) return;
    setBusy(true);
    setError('');
    try {
      const j = await callMerge({ action: 'merge', targetId: current.id, sourceId: other.id, phoneChoice });
      if (!j?.ok) {
        reportSave('customer merge', new Error(j?.error || 'merge refused'));
        setError(j?.error || 'The merge did not go through.');
        if (Array.isArray(j?.refusals) && j.refusals.length) setPreview((p) => (p ? { ...p, refusals: j.refusals, can_merge: false } : p));
        return;
      }
      reportSave('customer merge', null);
      onMerged?.(j);
    } catch (e) {
      reportSave('customer merge', e);
      setError(e?.message || 'The merge did not go through.');
    } finally { setBusy(false); }
  };

  const pickAgain = () => { setOther(null); setPreview(null); setPhoneChoice(null); setError(''); };
  const phonesDiffer = !!preview && ((preview.refusals || []).some((r) => r.code === 'different_phones') || !!phoneChoice);
  const keptName = preview?.target?.name || 'the kept profile';
  const moves = movesText(preview?.moves);

  return (
    <div onClick={onClose} style={{ position:'fixed', inset:0, background:'rgba(0,0,0,.45)', zIndex:60, display:'flex', alignItems:'center', justifyContent:'center', padding:16 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ width:'min(760px, 100%)', maxHeight:'88vh', overflowY:'auto', background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:12, boxShadow:'0 20px 60px rgba(0,0,0,.35)' }}>
        <div style={{ padding:'16px 20px', borderBottom:'1px solid var(--bdr)', display:'flex', alignItems:'center', justifyContent:'space-between', gap:12 }}>
          <div>
            <div style={{ fontSize:16, fontWeight:800, color:'var(--t1)' }}>Merge customers</div>
            <div style={{ fontSize:12, color:'var(--t3)', marginTop:3 }}>For one person with two profiles. The profile with stamps, points or orders is kept and the other is folded into it.</div>
          </div>
          <button onClick={onClose} style={{ width:28, height:28, padding:0, border:'1px solid var(--bdr)', background:'var(--bg3)', color:'var(--t3)', borderRadius:6, cursor:'pointer', fontSize:16, fontFamily:'inherit', flexShrink:0 }}>×</button>
        </div>

        {!other ? (
          <div style={{ padding:'16px 20px' }}>
            <Field label="Find the other profile">
              <input type="text" autoFocus placeholder="Name, phone or email" value={q} onChange={(e) => setQ(e.target.value)} style={inputStyle}/>
            </Field>
            <div style={{ marginTop:10, display:'flex', flexDirection:'column', gap:6 }}>
              {finding && <div style={{ fontSize:12, color:'var(--t4)' }}>Searching…</div>}
              {!finding && q.trim().length >= 2 && found.length === 0 && (
                <div style={{ fontSize:12, color:'var(--t4)' }}>No other customer matches that.</div>
              )}
              {found.map((c) => (
                <button key={c.id} onClick={() => setOther(c)} style={{ textAlign:'left', padding:'9px 12px', borderRadius:8, border:'1px solid var(--bdr)', background:'var(--bg2)', color:'var(--t1)', fontFamily:'inherit', cursor:'pointer' }}>
                  <div style={{ fontSize:13, fontWeight:700 }}>{(c.name || '').trim() || 'No name'}</div>
                  <div style={{ fontSize:11, color:'var(--t3)', marginTop:2 }}>
                    {[c.phone_raw || c.phone, c.email].filter(Boolean).join(' · ') || 'No phone or email'} · since {fmtDate(c.created_at)}
                  </div>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div style={{ padding:'16px 20px', display:'flex', flexDirection:'column', gap:12 }}>
            {busy && !preview && <div style={{ fontSize:12, color:'var(--t4)' }}>Working out what would happen…</div>}
            {preview && (
              <>
                <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(240px, 1fr))', gap:10 }}>
                  <MergeProfileBox title="Kept" profile={preview.target} tone="keep"/>
                  <MergeProfileBox title="Folded in and removed from the list" profile={preview.source} tone="fold"/>
                </div>
                {(preview.summary || []).length > 0 && (
                  <div style={{ fontSize:12, color:'var(--t2)', display:'flex', flexDirection:'column', gap:4 }}>
                    {preview.summary.map((line, i) => <div key={i}>{line}</div>)}
                  </div>
                )}
                {moves && <div style={{ fontSize:12, color:'var(--t3)' }}>Moves across as well: {moves}.</div>}
                {(preview.refusals || []).map((r, i) => (
                  <div key={`r${i}`} style={{ padding:'9px 12px', borderRadius:8, background:'rgba(235,97,97,.10)', border:'1px solid rgba(235,97,97,.35)', color:'var(--red,#cc5959)', fontSize:12, fontWeight:600 }}>{r.message}</div>
                ))}
                {phonesDiffer && (
                  // 21 Oct 2026: a member signs in to the loyalty app with their phone. Keeping the
                  // other number split a member in two: their next sign in made a new,
                  // empty account and their next stamp went there.
                  <div style={{ fontSize:12, color:'var(--t2)', lineHeight:1.5 }}>
                    Keep the phone the customer signs in to the loyalty app with. Ask them if you are not sure. The other number can no longer sign in: if they use it, the app starts a new, empty account.
                  </div>
                )}
                {phonesDiffer && (
                  <div style={{ display:'flex', gap:8, flexWrap:'wrap', alignItems:'center', fontSize:12 }}>
                    <span style={{ color:'var(--t3)' }}>Keep the phone:</span>
                    {[['target', preview.target?.phone], ['source', preview.source?.phone]].map(([k, ph]) => (
                      <button key={k} onClick={() => setPhoneChoice(k)} style={{ ...btnSmall, background: phoneChoice === k ? 'var(--acc)' : 'var(--bg3)', color: phoneChoice === k ? '#fff' : 'var(--t2)', borderColor: phoneChoice === k ? 'var(--acc)' : 'var(--bdr)' }}>
                        {ph || 'none'} ({k === 'target' ? 'kept profile' : 'folded in profile'})
                      </button>
                    ))}
                  </div>
                )}
                {(preview.warnings || []).map((w, i) => (
                  <div key={`w${i}`} style={{ padding:'8px 12px', borderRadius:8, background:'rgba(245,158,11,.10)', border:'1px solid rgba(245,158,11,.35)', color:'var(--t2)', fontSize:12 }}>{w.message}</div>
                ))}
              </>
            )}
            {error && <div style={{ fontSize:12, color:'var(--red,#cc5959)', fontWeight:600 }}>{error}</div>}
            <div style={{ display:'flex', justifyContent:'space-between', gap:8, flexWrap:'wrap', marginTop:4 }}>
              <button onClick={pickAgain} disabled={busy} style={btnSmall}>Choose a different profile</button>
              <div style={{ display:'flex', gap:6 }}>
                <button onClick={onClose} disabled={busy} style={btnSmall}>Cancel</button>
                <button onClick={doMerge} disabled={busy || !preview?.can_merge}
                  style={{ ...btnSmall, background: preview?.can_merge ? 'var(--acc)' : 'var(--bg3)', color: preview?.can_merge ? '#fff' : 'var(--t4)', borderColor: preview?.can_merge ? 'var(--acc)' : 'var(--bdr)', cursor: preview?.can_merge && !busy ? 'pointer' : 'not-allowed' }}>
                  {busy && preview ? 'Merging…' : `Merge into ${keptName}`}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function MergeProfileBox({ title, profile, tone }) {
  if (!profile) return null;
  const keep = tone === 'keep';
  return (
    <div style={{ padding:'10px 12px', borderRadius:8, background:'var(--bg2)', border: `1px solid ${keep ? 'var(--acc)' : 'var(--bdr)'}` }}>
      <div style={{ fontSize:10, fontWeight:800, color: keep ? 'var(--acc)' : 'var(--t4)', textTransform:'uppercase', letterSpacing:'.07em', marginBottom:6 }}>{title}</div>
      <div style={{ fontSize:14, fontWeight:800, color:'var(--t1)' }}>
        {profile.name}
        {profile.imported && <span style={{ marginLeft:6, fontSize:10, fontWeight:700, padding:'1px 6px', borderRadius:4, background:'var(--bg3)', color:'var(--t3)' }}>Imported</span>}
      </div>
      <div style={{ display:'flex', flexDirection:'column', gap:4, marginTop:8 }}>
        <Row label="Phone" value={profile.phone || 'None'}/>
        <Row label="Email" value={profile.email || 'None'}/>
        <Row label="Customer since" value={fmtDate(profile.created_at)}/>
        <Row label="Points" value={profile.points || 0}/>
        {(profile.member_codes || []).length > 0 && <Row label="Member code" value={profile.member_codes.join(', ')}/>}
        <Row label="Stamps" value={(profile.stamps || []).length ? profile.stamps.map(stampLine).join('; ') : 'None'}/>
        <Row label="Orders" value={profile.orders || 0}/>
      </div>
    </div>
  );
}

// ── v4.6.64: View tabs ───────────────────────────────────────────

function ViewTabs({ view, setView }) {
  const tabs = [
    ['list',     'Customer list'],
    ['insights', 'Insights & cross-location'],
  ];
  return (
    <div style={{ display:'flex', gap:0, borderBottom:'1px solid var(--bdr)', background:'var(--bg1)', flexShrink:0 }}>
      {tabs.map(([id, label]) => (
        <button key={id} onClick={() => setView(id)}
          style={{
            padding:'12px 22px', border:'none', background:'transparent',
            color: view === id ? 'var(--t1)' : 'var(--t4)',
            borderBottom: view === id ? '2px solid var(--acc)' : '2px solid transparent',
            fontSize:13, fontWeight:700, cursor:'pointer', fontFamily:'inherit',
          }}>
          {label}
        </button>
      ))}
    </div>
  );
}

// ── v4.6.64: Insights panel ──────────────────────────────────────

function Insights({ customers, locations, insightsTab, setInsightsTab }) {
  const tabs = [
    ['vips',      'Brand VIPs'],
    ['perLoc',    'Top per location'],
    ['multi',     'Multi-location'],
    ['crossSell', 'Cross-sell'],
    ['dormant',   'Dormant'],
  ];

  return (
    <div style={{ flex:1, overflow:'hidden', display:'flex', flexDirection:'column' }}>
      <div style={{ padding:'14px 24px 10px', borderBottom:'1px solid var(--bdr)', display:'flex', gap:8, flexWrap:'wrap', background:'var(--bg2)' }}>
        {tabs.map(([id, label]) => (
          <button key={id} onClick={() => setInsightsTab(id)}
            style={{
              padding:'7px 14px', borderRadius:6, fontFamily:'inherit', cursor:'pointer', fontWeight:700,
              background: insightsTab === id ? 'var(--acc-d)' : 'var(--bg3)',
              border: `1px solid ${insightsTab === id ? 'var(--acc)' : 'var(--bdr)'}`,
              color: insightsTab === id ? 'var(--acc)' : 'var(--t3)',
              fontSize:12,
            }}>
            {label}
          </button>
        ))}
      </div>
      <div style={{ flex:1, overflowY:'auto', padding:'18px 24px' }}>
        {insightsTab === 'vips'      && <BrandVIPs customers={customers}/>}
        {insightsTab === 'perLoc'    && <TopPerLocation customers={customers} locations={locations}/>}
        {insightsTab === 'multi'     && <MultiLocation customers={customers} locations={locations}/>}
        {insightsTab === 'crossSell' && <CrossSell customers={customers} locations={locations}/>}
        {insightsTab === 'dormant'   && <Dormant customers={customers}/>}
      </div>
    </div>
  );
}

function BrandVIPs({ customers }) {
  const top = useMemo(() => {
    return [...customers].filter(c => c.totalSpend > 0).sort((a, b) => b.totalSpend - a.totalSpend).slice(0, 50);
  }, [customers]);

  if (top.length === 0) return <EmptyMsg label="No spending customers yet"/>;

  return (
    <div>
      <H label="Top 50 customers by lifetime spend" sub="Across every location in your brand. The leaderboard for VIP rewards, personal touches, and email campaigns."/>
      <Leaderboard rows={top} showLocations/>
    </div>
  );
}

function TopPerLocation({ customers, locations }) {
  if (locations.length === 0) return <EmptyMsg label="No locations configured"/>;

  return (
    <div>
      <H label="Top 10 customers per location" sub="Each location's biggest spenders. Useful for location-specific loyalty and reactivation."/>
      <div style={{ display:'flex', flexDirection:'column', gap:18 }}>
        {locations.map(loc => {
          const top = customers
            .map(c => {
              const stat = c.stats.find(s => s.location_id === loc.id);
              if (!stat || (stat.lifetime_revenue || 0) === 0) return null;
              return { ...c, locSpend: Number(stat.lifetime_revenue) || 0, locVisits: stat.visit_count || 0, locLastVisit: stat.last_visit_at };
            })
            .filter(Boolean)
            .sort((a, b) => b.locSpend - a.locSpend)
            .slice(0, 10);
          return (
            <div key={loc.id} style={{ background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:10, overflow:'hidden' }}>
              <div style={{ padding:'10px 14px', background:'var(--bg2)', borderBottom:'1px solid var(--bdr)', fontSize:13, fontWeight:800, color:'var(--t1)' }}>
                {loc.name} <span style={{ color:'var(--t4)', fontWeight:500, marginLeft:6 }}>· {top.length} customers</span>
              </div>
              {top.length === 0 ? (
                <div style={{ padding:'14px', fontSize:12, color:'var(--t4)' }}>No customers at this location yet.</div>
              ) : (
                <Leaderboard rows={top.map(r => ({ ...r, totalSpend: r.locSpend, totalVisits: r.locVisits, lastVisit: r.locLastVisit }))} compact/>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MultiLocation({ customers }) {
  const buckets = useMemo(() => {
    const counts = {};
    customers.forEach(c => {
      const n = c.stats.filter(s => (s.visit_count || 0) > 0).length;
      counts[n] = (counts[n] || 0) + 1;
    });
    return counts;
  }, [customers]);

  const multiOnly = useMemo(() =>
    customers.filter(c => c.stats.filter(s => (s.visit_count || 0) > 0).length >= 2)
             .sort((a, b) => b.totalSpend - a.totalSpend)
             .slice(0, 50),
    [customers]
  );

  return (
    <div>
      <H label="Multi-location customers" sub="Customers who've shopped at more than one location. These are your most loyal — extend that relationship."/>
      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(140px, 1fr))', gap:10, marginBottom:18 }}>
        <Tile label="Single location" value={buckets[1] || 0} color="var(--t3)"/>
        <Tile label="2 locations" value={buckets[2] || 0} color="var(--acc)"/>
        <Tile label="3 locations" value={buckets[3] || 0} color="var(--grn)"/>
        {Object.keys(buckets).filter(n => Number(n) >= 4).reduce((a, n) => a + buckets[n], 0) > 0 && (
          <Tile label="4+ locations" value={Object.keys(buckets).filter(n => Number(n) >= 4).reduce((a, n) => a + buckets[n], 0)} color="#a855f7"/>
        )}
      </div>
      {multiOnly.length === 0 ? (
        <EmptyMsg label="No multi-location customers yet"/>
      ) : (
        <>
          <div style={{ fontSize:13, fontWeight:700, color:'var(--t2)', marginBottom:10 }}>Top multi-location VIPs</div>
          <Leaderboard rows={multiOnly} showLocations/>
        </>
      )}
    </div>
  );
}

function CrossSell({ customers, locations }) {
  const [primaryLocId, setPrimaryLocId] = useState(locations[0]?.id || '');
  const [targetLocId, setTargetLocId] = useState(locations[1]?.id || '');

  const candidates = useMemo(() => {
    if (!primaryLocId || !targetLocId || primaryLocId === targetLocId) return [];
    return customers.filter(c => {
      const visitsAtPrimary = c.stats.find(s => s.location_id === primaryLocId)?.visit_count || 0;
      const visitsAtTarget  = c.stats.find(s => s.location_id === targetLocId)?.visit_count || 0;
      return visitsAtPrimary >= 2 && visitsAtTarget === 0;
    }).sort((a, b) => b.totalSpend - a.totalSpend).slice(0, 50);
  }, [customers, primaryLocId, targetLocId]);

  if (locations.length < 2) {
    return <EmptyMsg label="Cross-sell needs 2+ locations" sub="Add another location to your brand and customers will start showing up here."/>;
  }

  return (
    <div>
      <H label="Cross-sell candidates" sub={`Regulars at one location who haven't visited another yet. Perfect for "we'd love to see you at ${locations.find(l => l.id === targetLocId)?.name || 'our other site'}" outreach.`}/>
      <div style={{ display:'flex', gap:14, alignItems:'center', marginBottom:14, padding:'12px 14px', background:'var(--bg2)', borderRadius:8 }}>
        <span style={{ fontSize:12, color:'var(--t3)' }}>Show regulars at</span>
        <select value={primaryLocId} onChange={e => setPrimaryLocId(e.target.value)} style={selectStyle}>
          {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
        <span style={{ fontSize:12, color:'var(--t3)' }}>who've never visited</span>
        <select value={targetLocId} onChange={e => setTargetLocId(e.target.value)} style={selectStyle}>
          {locations.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </div>
      {candidates.length === 0 ? (
        <EmptyMsg label="No candidates match" sub="Either there aren't enough regulars at the primary location yet, or they've all already visited the target."/>
      ) : (
        <Leaderboard rows={candidates} showLocations/>
      )}
    </div>
  );
}

function Dormant({ customers }) {
  // The moment the tab opened (read once, so the list does not change on every render).
  const [openedAt] = useState(() => Date.now());
  const dormant = useMemo(() => {
    const cutoff = openedAt - 90 * 86400000;
    return customers
      .filter(c => c.lastVisit && new Date(c.lastVisit).getTime() < cutoff && c.totalSpend > 0)
      .sort((a, b) => b.totalSpend - a.totalSpend)
      .slice(0, 100);
  }, [customers, openedAt]);

  if (dormant.length === 0) return <EmptyMsg label="No dormant high-spenders" sub="No customers with lifetime spend who haven't visited in 90+ days. Healthy retention!"/>;

  return (
    <div>
      <H label="Dormant VIPs (90+ days)" sub={`${dormant.length} customers who used to spend with you but haven't been back in 3 months. Top win-back candidates.`}/>
      <Leaderboard rows={dormant} showLocations/>
    </div>
  );
}

// ── Insights helpers ─────────────────────────────────────────────

function Leaderboard({ rows, showLocations, compact }) {
  return (
    <div style={{ background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:10, overflow:'hidden' }}>
      <div style={{ display:'grid', gridTemplateColumns: compact ? '32px 2fr 0.8fr 1fr 1fr' : '32px 2fr 1fr 0.8fr 1fr 1fr', gap:10, padding:'10px 14px', fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.08em', background:'var(--bg2)', borderBottom:'1px solid var(--bdr)' }}>
        <span>#</span>
        <span>Customer</span>
        {!compact && <span>Phone</span>}
        <span style={{ textAlign:'right' }}>Visits</span>
        <span style={{ textAlign:'right' }}>Spend</span>
        <span style={{ textAlign:'right' }}>Last visit</span>
      </div>
      {rows.map((c, i) => (
        <div key={c.id} style={{ display:'grid', gridTemplateColumns: compact ? '32px 2fr 0.8fr 1fr 1fr' : '32px 2fr 1fr 0.8fr 1fr 1fr', gap:10, padding:'9px 14px', fontSize:12, alignItems:'center', borderBottom:'1px solid var(--bdr)' }}>
          <span style={{ color:'var(--t4)', fontFamily:'var(--font-mono)' }}>{i + 1}</span>
          <div style={{ minWidth:0 }}>
            <div style={{ fontWeight:700, color:'var(--t1)', overflow:'hidden', textOverflow:'ellipsis' }}>{c.name}</div>
            {showLocations && c.stats?.length > 0 && (
              <div style={{ display:'flex', gap:3, marginTop:3, flexWrap:'wrap' }}>
                {c.stats.filter(s => (s.visit_count || 0) > 0).slice(0, 4).map(s => (
                  <span key={s.location_id} style={{ fontSize:9, fontWeight:600, padding:'1px 6px', borderRadius:4, background:'var(--bg3)', color:'var(--t3)' }}>{s.locationName}</span>
                ))}
              </div>
            )}
          </div>
          {!compact && <div style={{ color:'var(--t3)', fontFamily:'var(--font-mono)', fontSize:11 }}>{showPhone(c.phone_raw || c.phone) || '—'}</div>}
          <div style={{ textAlign:'right', color:'var(--t1)', fontWeight:700, fontFamily:'var(--font-mono)' }}>{c.totalVisits || 0}</div>
          <div style={{ textAlign:'right', color:'var(--acc)', fontWeight:800, fontFamily:'var(--font-mono)' }}>{money((Number(c.totalSpend) || 0))}</div>
          <div style={{ textAlign:'right', color:'var(--t3)', fontSize:11 }}>{c.lastVisit ? fmtRel(c.lastVisit) : '—'}</div>
        </div>
      ))}
    </div>
  );
}

function H({ label, sub }) {
  return (
    <div style={{ marginBottom:14 }}>
      <div style={{ fontSize:18, fontWeight:800, color:'var(--t1)' }}>{label}</div>
      {sub && <div style={{ fontSize:12, color:'var(--t3)', marginTop:4, lineHeight:1.5 }}>{sub}</div>}
    </div>
  );
}

function Tile({ label, value, color = 'var(--t1)' }) {
  return (
    <div style={{ background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:8, padding:'10px 14px' }}>
      <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.07em' }}>{label}</div>
      <div style={{ fontSize:24, fontWeight:800, color, marginTop:4, fontFamily:'var(--font-mono)' }}>{value}</div>
    </div>
  );
}

function EmptyMsg({ label, sub }) {
  return (
    <div style={{ padding:'40px 20px', textAlign:'center', color:'var(--t4)', background:'var(--bg1)', border:'1px dashed var(--bdr2)', borderRadius:10 }}>
      <div style={{ marginBottom:8, opacity:.3, display:'flex', justifyContent:'center' }}><Icon name="chart" size={36} /></div>
      <div style={{ fontSize:14, fontWeight:700, color:'var(--t3)' }}>{label}</div>
      {sub && <div style={{ fontSize:12, marginTop:4, lineHeight:1.5 }}>{sub}</div>}
    </div>
  );
}

const selectStyle = {
  padding:'6px 10px', fontSize:13, borderRadius:6,
  border:'1px solid var(--bdr2)', background:'var(--bg3)', color:'var(--t1)',
  fontFamily:'inherit', fontWeight:700, cursor:'pointer',
};

// ── Tiny helpers ────────────────────────────────────────────────

const inputStyle = {
  width:'100%', padding:'7px 10px', fontSize:13, borderRadius:6,
  border:'1px solid var(--bdr)', background:'var(--bg2)', color:'var(--t1)', fontFamily:'inherit',
};

const btnSmall = {
  padding:'5px 10px', fontSize:11, fontWeight:700,
  borderRadius:6, border:'1px solid var(--bdr)',
  background:'var(--bg3)', color:'var(--t2)', cursor:'pointer', fontFamily:'inherit',
};

function Stat({ label, value, color = 'var(--t1)' }) {
  return (
    <div style={{ background:'var(--bg2)', borderRadius:8, padding:'8px 10px' }}>
      <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.07em' }}>{label}</div>
      <div style={{ fontSize:16, fontWeight:800, color, marginTop:3, fontFamily:'var(--font-mono)' }}>{value}</div>
    </div>
  );
}

function Field({ label, children }) {
  return (
    <div>
      <div style={{ fontSize:10, fontWeight:800, color:'var(--t4)', textTransform:'uppercase', letterSpacing:'.07em', marginBottom:4 }}>{label}</div>
      {children}
    </div>
  );
}

function Row({ label, value }) {
  return (
    <div style={{ display:'grid', gridTemplateColumns:'120px 1fr', gap:10, fontSize:12 }}>
      <span style={{ color:'var(--t4)' }}>{label}</span>
      <span style={{ color:'var(--t2)' }}>{value}</span>
    </div>
  );
}

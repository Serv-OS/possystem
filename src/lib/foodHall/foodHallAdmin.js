// src/lib/foodHall/foodHallAdmin.js
//
// FOOD HALL release 1 (19 Dec 2026): what the Company Admin card sends and shows. PURE (tested in
// foodHallAdmin.test.js). The database (20261220a_OPS_food_hall.sql) checks everything again:
// ServOS with the second step, sites of this company, the hall is not also a venue.

import { isNotInstalled } from '../../../supabase/functions/_shared/msmAccess.js';

/** What the card can do with this draft, and the words to show if it cannot. */
export function foodHallDraftCheck({ on, hallId, venueIds }) {
  const venues = Array.isArray(venueIds) ? venueIds.filter(Boolean) : [];
  if (hallId && venues.includes(hallId)) return { ok: false, words: 'The hall site cannot also be one of its venues.' };
  if (new Set(venues).size !== venues.length) return { ok: false, words: 'A venue is listed twice.' };
  if (on && (!hallId || venues.length < 1)) return { ok: false, words: 'Pick the hall site and at least one venue before switching it on.' };
  return { ok: true, words: '' };
}

/** The database answer as the card state. */
export function foodHallStatusFrom(res) {
  if (res?.error) {
    if (isNotInstalled(res.error)) return { state: 'missing' };
    return { state: 'error', words: String(res.error.message || 'Could not load the food hall settings.') };
  }
  const d = res?.data && typeof res.data === 'object' ? res.data : {};
  return {
    state: 'ready',
    enabled: d.enabled === true,
    hallId: d.hall_location_id || '',
    venueIds: Array.isArray(d.venues) ? d.venues.filter(Boolean) : [],
    sites: Array.isArray(d.sites) ? d.sites.filter((s) => s && s.id) : [],
    // 5.12.330: ways to order, closed kitchens, and each kitchen's tile words.
    tableService: d.table_service !== false,
    counterCollect: d.counter_collect !== false,
    showClosed: d.show_closed !== false,
    venueText: Object.fromEntries((Array.isArray(d.venue_text) ? d.venue_text : []).filter((v) => v && v.location_id)
      .map((v) => [v.location_id, { tagline: v.tagline || '', cuisine: v.cuisine || '', rent: rentText(v.rent_percent) }])),
    // 20 Dec 2026, basic rent report: false until 20261230b has run (the old function sends no
    // rent_report_sites, and would quietly ignore a rent typed in).
    rentReady: Array.isArray(d.rent_report_sites),
    // The sites whose Back Office shows the rent report (Peter: "show this report on this location
    // and not the others"). None to start.
    reportSites: Array.isArray(d.rent_report_sites) ? d.rent_report_sites.filter(Boolean).map(String) : [],
  };
}

/** A stored rent percent as the box shows it: '' when not set, else e.g. '15' or '12.5'. */
export function rentText(v) {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  return Number.isFinite(n) ? String(Math.round(n * 100) / 100) : '';
}

/** '' (not set) or a percent from 0 to 100 with at most 2 decimal places; else the words to show. */
export function rentProblem(text) {
  const t = String(text ?? '').trim();
  if (t === '') return '';
  if (!/^[0-9]{1,3}(\.[0-9]{1,2})?$/.test(t) || Number(t) > 100) return 'Rent must be a percent from 0 to 100, at most 2 decimal places.';
  return '';
}

/**
 * 5.12.355: the day each kitchen's rent % counts from (food_hall_rent_rates, dated). For each kitchen,
 * the rate in force on `today` (the latest from date on or before it), else its earliest one.
 * @param {Array<{ location_id: string, valid_from: string, rent_percent: number|null }>} rates
 * @returns {Record<string, { from: string, percent: number|null }>}
 */
export function rentFromDates(rates, today) {
  const by = {};
  const sorted = (Array.isArray(rates) ? rates : []).filter((r) => r?.location_id && r?.valid_from)
    .map((r) => ({ id: String(r.location_id), from: String(r.valid_from).slice(0, 10), percent: r.rent_percent == null ? null : Number(r.rent_percent) }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  for (const r of sorted) {
    if (!by[r.id] || r.from <= today) by[r.id] = { from: r.from, percent: r.percent };
  }
  return by;
}

/** '2026-12-31' as '31 Dec 2026' (the admin card's from date). */
export function rentFromWords(ymd) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(ymd || ''));
  if (!m) return '';
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}

export function createFoodHallAdmin(client) {
  const call = async (name, args) => {
    if (!client) return foodHallStatusFrom({ error: new Error('No database') });
    let res;
    try { res = await client.rpc(name, args); } catch (e) { res = { data: null, error: e }; }
    return foodHallStatusFrom(res);
  };
  return {
    status: (orgId) => call('food_hall_admin_status', { p_org: orgId }),
    // Part 3: the hall's gift account and the last 60 nights of gift money moved.
    giftStatus: async (orgId) => {
      if (!client) return { ok: false, error: 'No database' };
      try {
        const { data, error } = await client.rpc('food_hall_gift_status', { p_org: orgId });
        if (error) return { ok: false, missing: /food_hall_gift_status/.test(error.message || ''), error: error.message };
        return { ok: true, account: data?.gift_balance_account_id || null, transfers: Array.isArray(data?.transfers) ? data.transfers : [], toCheck: Array.isArray(data?.to_check) ? data.to_check : [] };
      } catch (e) { return { ok: false, error: e?.message || 'Could not load' }; }
    },
    // 5.12.330: ways to order (at least one on), closed kitchens, and each kitchen's tile words.
    saveSettings: (orgId, { tableService, counterCollect, showClosed, venueText }) => call('food_hall_admin_settings', {
      p_org: orgId, p_table: !!tableService, p_collect: !!counterCollect, p_show_closed: showClosed !== false,
      p_venue_text: Object.entries(venueText || {}).map(([id, t]) => ({
        location_id: id, tagline: String(t?.tagline || '').trim().slice(0, 120), cuisine: String(t?.cuisine || '').trim().slice(0, 30),
        // Sent only when the screen has the rent box (a row without the key keeps its rent).
        ...(t && Object.prototype.hasOwnProperty.call(t, 'rent') ? { rent_percent: String(t.rent ?? '').trim() } : {}),
      })),
    }),
    // 5.12.355: each kitchen's dated rent rates, for "from <date>". { ok, rates } or { ok: false, missing }.
    rentRates: async (orgId) => {
      if (!client) return { ok: false, error: 'No database' };
      try {
        const { data, error } = await client.rpc('food_hall_rent_rates_admin', { p_org: orgId });
        if (error) return { ok: false, missing: ['PGRST202', '42883'].includes(String(error.code || '')) || /food_hall_rent_rates_admin/.test(error.message || ''), error: error.message };
        return { ok: true, rates: Array.isArray(data) ? data : [] };
      } catch (e) { return { ok: false, error: e?.message || 'Could not load' }; }
    },
    saveReportSites: (orgId, siteIds) => call('food_hall_admin_rent_sites', {
      p_org: orgId, p_sites: [...new Set((siteIds || []).filter(Boolean).map(String))],
    }),
    save: (orgId, { on, hallId, venueIds }) => call('food_hall_admin_set', {
      p_org: orgId, p_on: !!on, p_hall: hallId || null, p_venues: venueIds || [],
    }),
  };
}

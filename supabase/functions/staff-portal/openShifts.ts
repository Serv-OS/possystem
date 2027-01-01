// supabase/functions/staff-portal/openShifts.ts
//
// v5.11.101: open shifts, swaps and availability in the staff app. The staff member is ALWAYS the
// one behind the portal login (index.ts staffFromJwt), never an id the phone sends. Every change
// goes through the database judge (20261031a: wf_shift_claim, wf_shift_drop, wf_swap_cancel,
// wf_swap_decline), which locks the shift and checks every rule again; this file lists what the
// person can take and why not (_shared/openShiftRules.js, the same rules), sends the texts and
// writes the audit row.

import { claimProblem, swapMode, problemText, eligibleStaff, shiftWords,
  textOpenShift, textOffered, textTaken, textAsked, textOfferDeclined } from '../_shared/openShiftRules.js';
import { linkedShiftsFor } from '../_shared/linkedShifts.js';
import { regionPack } from '../_shared/regionPack.js';
import { writeWfAudit } from '../_shared/wfAudit.js';
import { notifyStaff } from '../_shared/staffNotify.ts';
import { openOnboardingSteps } from '../_shared/onboardingOpen.js';
import { countHidden } from '../_shared/openShiftsHidden.js';
import { isHeadOffice, HEAD_OFFICE_SHIFT_WORDS } from '../_shared/headOffice.js';
// 5.12.61: availability is versioned by week_start; a staff app change applies from the next rota period.
import { availabilityChangesFrom, changesFromWords, availabilityInEffect, pendingAvailability } from '../_shared/availabilityWhen.js';
// 5.12.91 (HR feedback batch 2): Part of the day with the site's own options, and patterns for future weeks.
import { partDayOptions, cleanPerDay, weekChoices, weekProblem, upcomingPatterns } from '../_shared/availabilityChoices.js';
import { workweekStartDow } from '../_shared/venueDates.js';
// 5.12.177 (Mozz feedback, 30 Nov 2026): several people can ask for one open shift; a manager picks.
import { placeWords } from '../_shared/openShiftApplicants.js';
import { venueText } from '../_shared/venueWords.js';

type Admin = any;
type Venue = { id: string; name: string; currency: string; timezone: string; country: string; todayIso: string; nowMin: number };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hm = (t: unknown) => String(t || '').slice(0, 5);
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** The venue's row and its clock now. */
export async function venueFacts(admin: Admin, locationId: string): Promise<Venue> {
  const { data } = await admin.from('locations').select('id, name, currency, timezone').eq('id', locationId).maybeSingle();
  const tz = data?.timezone || 'Europe/London';
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  const pack = regionPack({ currency: data?.currency || 'GBP' });
  return {
    id: locationId, name: data?.name || '', currency: data?.currency || 'GBP', timezone: tz, country: pack.country,
    todayIso: `${parts.year}-${parts.month}-${parts.day}`, nowMin: Number(parts.hour) * 60 + Number(parts.minute),
  };
}

/** What the staff app shows about the venue's region (money, dates, which payroll fields). */
export function regionForApp(v: Venue) {
  const p = regionPack({ currency: v.currency });
  return { country: p.country, currency: p.currency, currencySymbol: p.currencySymbol, locale: p.locale, dateFormat: p.dateFormat,
    bankDetails: p.bankDetails, workDocLabel: p.workDocLabel, holidayRules: p.holidayRules,
    // 5.12.85: which ID number the Me tab asks for: 'ni' (UK), 'ssn4' (US) or null (Ireland).
    idNumberKind: p.payrollFields.includes('niNumber') ? 'ni' : p.payrollFields.includes('ssnLast4') ? 'ssn4' : null };
}

const mapShift = (s: any) => s && ({
  id: s.id, locationId: s.location_id, staffId: s.staff_id, roleKey: s.role_key, date: s.shift_date,
  start: hm(s.start_time), finish: hm(s.finish_time), breakMins: s.break_mins || 0, status: s.status,
  section: s.section || null, computedHours: s.computed_hours != null ? Number(s.computed_hours) : null,
});
const mapReq = (r: any) => r && ({ id: r.id, shiftId: r.shift_id, kind: r.kind, status: r.status, fromStaffId: r.from_staff_id, toStaffId: r.to_staff_id, note: r.note || null,
  claimedAt: r.claimed_at || null, createdAt: r.created_at || null });
const mapStaff = (s: any) => ({ id: s.id, name: s.name, roleKey: s.role_key, status: s.status, locationId: s.location_id, mobile: s.mobile || null,
  bank_account_masked: s.bank_account_masked || null, pos_user_id: s.pos_user_id || null });
const SHIFT_COLS = 'id, location_id, staff_id, role_key, shift_date, start_time, finish_time, break_mins, status, section, computed_hours';
// Reasons that mean the shift is simply not for this person: it is left out of their list.
const HIDDEN = new Set(['not_published', 'past', 'not_on_team', 'own', 'role', 'not_offered', 'offered_elsewhere']);

/** The swaps part of the snapshot: what I can take, offers to me, my requests, my colleagues. */
export async function swapsSnapshot(admin: Admin, staff: any, v: Venue) {
  const loc = staff.location_id;
  const horizon = addDays(v.todayIso, 21);
  const since = new Date(Date.now() - 14 * 86400000).toISOString();
  const [{ data: live }, { data: mineRows }, { data: openRows }, { data: myShifts }, { data: team }, { data: roles }, { data: vs }, { data: av }, { data: leave }, { data: onb }] = await Promise.all([
    admin.from('wf_swap_requests').select('id, shift_id, kind, status, from_staff_id, to_staff_id, note, claimed_at, created_at').eq('location_id', loc).in('status', ['open', 'pending']).limit(500),
    admin.from('wf_swap_requests').select('id, shift_id, kind, status, from_staff_id, to_staff_id, note, decided_how, decided_at, created_at, updated_at, shift_snapshot')
      .eq('location_id', loc).or(`from_staff_id.eq.${staff.id},to_staff_id.eq.${staff.id}`).gte('updated_at', since).order('updated_at', { ascending: false }).limit(40),
    admin.from('wf_shifts').select(SHIFT_COLS).eq('location_id', loc).is('staff_id', null).eq('status', 'published')
      .gte('shift_date', v.todayIso).lte('shift_date', horizon).order('shift_date').limit(200),
    admin.from('wf_shifts').select(SHIFT_COLS).eq('staff_id', staff.id).in('status', ['draft', 'published'])
      .gte('shift_date', addDays(v.todayIso, -7)).lte('shift_date', addDays(horizon, 7)).limit(300),
    admin.from('wf_staff').select('id, name, role_key, status, location_id').eq('location_id', loc).eq('status', 'active').limit(1000),
    admin.from('wf_roles').select('key, label').eq('location_id', loc),
    admin.from('wf_venue_settings').select('settings').eq('location_id', loc).maybeSingle(),
    admin.from('wf_availability').select('per_day, week_start, updated_at, created_at').eq('staff_id', staff.id).limit(200),
    admin.from('wf_time_off').select('status, start_date, end_date').eq('staff_id', staff.id).eq('status', 'approved'),
    admin.from('wf_onboarding').select('meta, steps').eq('staff_id', staff.id).order('created_at', { ascending: false }).limit(1),
  ]);
  // Onboarding not finished: the rota will not schedule them, so nothing is claimable (the same rule).
  const onboardingOpen = openOnboardingSteps(onb?.[0] ?? null, staff, regionPack({ currency: v.currency }).bankDetails);
  const liveReqs = (live ?? []).map(mapReq);
  const settings = vs?.settings ?? {};
  const mode = swapMode(settings);
  // 5.12.177 (20261227a): where a manager approves, an open shift keeps a list of everyone who asked,
  // so another person's ask never blocks mine (the judge is given no request for an open shift). My
  // own waiting ask shows on the shift as "Waiting for the manager", with Withdraw. With the venue
  // setting 'instant' a waiting ask still means "taken" (first come, first served, as before).
  const myAsk: Record<string, any> = {};
  const reqByShift: Record<string, any> = {};
  for (const r of liveReqs) {
    if (!r.shiftId) continue;
    if (r.kind === 'claim') {
      if (r.status === 'pending' && r.toStaffId === staff.id) myAsk[r.shiftId] = r;
      if (mode === 'manager') continue;
      if (reqByShift[r.shiftId]) continue;
    }
    reqByShift[r.shiftId] = r;
  }
  // Shifts someone has put up (dropped or offered), at this venue.
  const upIds = liveReqs.filter((r: any) => r.shiftId && (r.kind === 'drop' || r.kind === 'offer')).map((r: any) => r.shiftId);
  const mineShiftIds = (mineRows ?? []).map((r: any) => r.shift_id).filter(Boolean);
  const wantIds = [...new Set([...upIds, ...mineShiftIds])];
  const { data: upRows } = wantIds.length
    ? await admin.from('wf_shifts').select(SHIFT_COLS).in('id', wantIds).eq('location_id', loc)
    : { data: [] };
  const shiftById: Record<string, any> = {};
  for (const s of [...(openRows ?? []), ...(upRows ?? [])]) shiftById[s.id] = mapShift(s);
  const nameOf: Record<string, string> = {};
  for (const t of team ?? []) nameOf[t.id] = t.name;
  const roleLabel: Record<string, string> = {};
  for (const r of roles ?? []) roleLabel[r.key] = r.label || r.key;
  const me = { id: staff.id, locationId: loc, status: staff.status, roleKey: staff.role_key };
  // 5.12.38: their shifts at every site they work at, so the list says what the claim will say
  // (_wf_claim_problem counts every linked site since 20261112a).
  const theirShifts = [...(myShifts ?? []).map(mapShift), ...(await linkedShiftsFor(admin, staff, addDays(v.todayIso, -7), addDays(horizon, 7)))];
  // 5.12.61: the pattern in effect on the shift's date (a change filed for the next rota period
  // does not touch the weeks already on the rota).
  const avRows = av ?? [];
  const availability = availabilityInEffect(avRows, v.todayIso);
  const leaveRows = (leave ?? []).map((l: any) => ({ status: l.status, startDate: l.start_date, endDate: l.end_date }));

  const judge = (sh: any, rq: any) => claimProblem({ shift: sh, claimer: me, request: rq || null, theirShifts, leave: leaveRows, availability: availabilityInEffect(avRows, sh.date),
    settings, todayIso: v.todayIso, nowMin: v.nowMin, roleLabel: roleLabel[sh.roleKey], country: v.country, onboardingOpen });
  const card = (sh: any, rq: any, why: any) => ({
    shiftId: sh.id, requestId: rq?.id || null, kind: rq?.kind === 'offer' ? 'offer' : sh.staffId ? 'drop' : 'open',
    date: sh.date, start: sh.start, finish: sh.finish, breakMins: sh.breakMins, section: sh.section,
    role: roleLabel[sh.roleKey] || sh.roleKey || null, fromName: rq?.fromStaffId ? (nameOf[rq.fromStaffId] || 'A colleague') : null,
    note: rq?.note || null, why: why ? why.text : null, whyCode: why ? why.code : null,
    // 5.12.177: I asked for this open shift and wait for the manager to pick (Withdraw closes my ask).
    asked: false,
  });

  const open: any[] = [], offers: any[] = [];
  // 5.11.122: open (unassigned) shifts hidden by reason, so the app can say "2 open shifts need a
  // bartender" instead of "Nothing up for grabs" (Peter's Provo test, 28 Oct 2026).
  const hiddenOpen: any[] = [];
  // 5.12.56: head office staff are salaried and never on the rota, so nothing is up for grabs for them.
  const headOffice = isHeadOffice(staff, settings);
  for (const sh of Object.values(shiftById)) {
    if (headOffice) break;
    if (sh.date < v.todayIso || sh.date > horizon) continue;
    const rq = reqByShift[sh.id] || null;
    if (sh.staffId && !(rq && (rq.kind === 'drop' || rq.kind === 'offer'))) continue;
    const myOwn = !sh.staffId ? myAsk[sh.id] : null;
    if (myOwn) { open.push({ ...card(sh, null, null), requestId: myOwn.id, asked: true }); continue; }
    const why = judge(sh, rq);
    if (why && HIDDEN.has(why.code)) {
      if (!sh.staffId && !rq) hiddenOpen.push({ code: why.code, role: roleLabel[sh.roleKey] || sh.roleKey || '' });
      continue;
    }
    if (rq?.kind === 'offer') offers.push(card(sh, rq, why)); else open.push(card(sh, rq, why));
  }
  const byWhen = (a: any, b: any) => (a.date + a.start).localeCompare(b.date + b.start);
  open.sort(byWhen); offers.sort(byWhen);

  const askedIds = new Set(open.filter((o: any) => o.asked).map((o: any) => o.requestId));
  const mine = (mineRows ?? []).filter((r: any) => !(r.kind === 'offer' && r.status === 'open' && r.to_staff_id === staff.id) && !askedIds.has(r.id)).map((r: any) => {
    const sh = shiftById[r.shift_id];
    const snap = r.shift_snapshot || {};
    const giving = r.from_staff_id === staff.id;
    const other = giving ? r.to_staff_id : r.from_staff_id;
    return {
      requestId: r.id, kind: r.kind, status: r.status, side: giving ? 'giving' : 'taking',
      date: sh?.date || snap.date || null, start: sh?.start || snap.start || null, finish: sh?.finish || snap.finish || null,
      otherName: other ? (nameOf[other] || 'A colleague') : null, decidedHow: r.decided_how || null, at: r.updated_at,
    };
  }).filter((m: any) => m.date);

  return {
    swaps: {
      mode,
      open, offers, mine,
      hidden: countHidden(hiddenOpen),
      colleagues: (team ?? []).filter((t: any) => t.id !== staff.id).map((t: any) => ({ id: t.id, name: t.name, roleKey: t.role_key })),
      upShiftIds: liveReqs.filter((r: any) => r.fromStaffId === staff.id && r.shiftId).map((r: any) => r.shiftId),
    },
    availability: await availabilityForApp(admin, staff, v, settings, avRows),
  };
}

/**
 * 5.12.61: what the staff app shows and may change. perDay = the pattern in effect today; changesFrom =
 * the first week a change may touch (the week after the later of this week and the last published week
 * at any site they work at); pending = a change already filed for then.
 */
async function availabilityChangeDate(admin: Admin, staff: any, v: Venue, settings: any): Promise<string> {
  let locIds = [staff.location_id];
  if (staff.person_id) {
    const { data: lr } = await admin.from('wf_staff').select('location_id').eq('org_id', staff.org_id).eq('person_id', staff.person_id);
    locIds = [...new Set([staff.location_id, ...(lr ?? []).map((r: any) => r.location_id)])];
  }
  const { data: pub } = await admin.from('wf_shifts').select('shift_date').in('location_id', locIds).eq('status', 'published')
    .gte('shift_date', v.todayIso).order('shift_date', { ascending: false }).limit(1);
  return availabilityChangesFrom({ todayYmd: v.todayIso, lastPublishedYmd: pub?.[0]?.shift_date ?? null, workweekStart: workweekStartDow(settings) });
}
async function availabilityForApp(admin: Admin, staff: any, v: Venue, settings: any, rows: any[]) {
  const now = availabilityInEffect(rows, v.todayIso);
  const changesFrom = await availabilityChangeDate(admin, staff, v, settings);
  // The one change an older app shows: the first week that can still be changed (a week already on the
  // rota is locked, and since 5.12.91 earlier filed weeks are kept, so the soonest row may be one).
  const next = pendingAvailability(rows, v.todayIso).find((r: any) => String(r.week_start ?? r.weekStart) >= changesFrom) ?? null;
  return {
    perDay: now?.perDay ?? [],
    changesFrom,
    words: changesFromWords(changesFrom, v.currency),
    pending: next ? { from: String(next.week_start ?? next.weekStart), perDay: next.perDay } : null,
    // 5.12.91: every pattern filed for a later week (soonest first; locked = that week is already on
    // the rota), the weeks one can be filed for, and the site's Part of the day options. An older
    // app reads `pending` as before.
    upcoming: upcomingPatterns(rows, v.todayIso, changesFrom),
    weeks: weekChoices(changesFrom),
    options: partDayOptions(settings),
  };
}

const err = (status: number, error: string, code?: string) => ({ status, body: { error, ...(code ? { code } : {}) } });

async function auditSwap(admin: Admin, staff: any, action: string, entityId: string, after: unknown) {
  const { error } = await writeWfAudit(admin, staff.location_id, staff.org_id, action, {
    actorId: null, actorName: `${staff.name} (staff app)`, entity: 'wf_swap_requests', entityId: String(entityId || ''), after,
  });
  if (error) console.error(`[staff-portal] audit ${action}: ${error}`);
}

/** Who could take this shift now (the same rules), with their mobiles, for the "open shift" text. */
async function whoCouldTake(admin: Admin, shift: any, ownerId: string | null, request: any, v: Venue) {
  const { data: team } = await admin.from('wf_staff').select('id, name, role_key, status, location_id, mobile, bank_account_masked, pos_user_id, person_id, org_id').eq('location_id', shift.locationId).eq('status', 'active').limit(1000);
  const people = eligibleStaff(shift, (team ?? []).map(mapStaff), ownerId);
  if (!people.length) return [];
  const ids = people.map((p: any) => p.id);
  const mon = addDays(shift.date, -7), sun = addDays(shift.date, 7);
  const [{ data: sh }, { data: lv }, { data: av }, { data: vs }, { data: onb }] = await Promise.all([
    admin.from('wf_shifts').select(SHIFT_COLS).in('staff_id', ids).in('status', ['draft', 'published']).gte('shift_date', mon).lte('shift_date', sun).limit(5000),
    admin.from('wf_time_off').select('staff_id, status, start_date, end_date').in('staff_id', ids).eq('status', 'approved').lte('start_date', shift.date).gte('end_date', shift.date),
    // 5.12.91: only patterns that can be in effect on the shift's day (people may now hold a pattern for
    // each of 26 future weeks, and a read is capped at 1,000 rows), newest week first.
    admin.from('wf_availability').select('staff_id, per_day, week_start, updated_at, created_at').in('staff_id', ids)
      .or(`week_start.is.null,week_start.lte.${shift.date}`).order('week_start', { ascending: false, nullsFirst: false }).limit(5000),
    admin.from('wf_venue_settings').select('settings').eq('location_id', shift.locationId).maybeSingle(),
    admin.from('wf_onboarding').select('staff_id, meta, steps, created_at').in('staff_id', ids).order('created_at', { ascending: false }),
  ]);
  const onbOf: Record<string, any> = {};
  for (const o of onb ?? []) if (!onbOf[o.staff_id]) onbOf[o.staff_id] = o;
  const bankDetails = regionPack({ currency: v.currency }).bankDetails;
  const shiftsOf: Record<string, any[]> = {};
  for (const s of sh ?? []) (shiftsOf[s.staff_id] ||= []).push(mapShift(s));
  // 5.12.38: someone who also works at another site is only texted when the claim would pass there too.
  const rawOf: Record<string, any> = {};
  for (const t of team ?? []) rawOf[t.id] = t;
  await Promise.all(people.filter((p: any) => rawOf[p.id]?.person_id).map(async (p: any) => {
    const away = await linkedShiftsFor(admin, rawOf[p.id], mon, sun);
    if (away.length) (shiftsOf[p.id] ||= []).push(...away);
  }));
  // 5.12.61: every row per person; the one in effect on the shift's date decides.
  const availOf: Record<string, any[]> = {};
  for (const a of av ?? []) (availOf[a.staff_id] ||= []).push(a);
  return people.filter((p: any) => !claimProblem({
    shift, claimer: p, request, theirShifts: shiftsOf[p.id] || [],
    leave: (lv ?? []).filter((l: any) => l.staff_id === p.id).map((l: any) => ({ status: l.status, startDate: l.start_date, endDate: l.end_date })),
    availability: availabilityInEffect(availOf[p.id] || [], shift.date), settings: vs?.settings ?? {}, todayIso: v.todayIso, nowMin: v.nowMin, country: v.country,
    onboardingOpen: openOnboardingSteps(onbOf[p.id] ?? null, p, bankDetails),
  }));
}


/** The staff app's swap and availability actions. null when the action is not one of these. */
export async function handleSwapAction(admin: Admin, staff: any, action: string, body: any): Promise<{ status: number; body: any } | null> {
  if (!['shift_claim', 'shift_drop', 'swap_cancel', 'swap_decline', 'availability_set', 'availability_clear'].includes(action)) return null;

  if (action === 'availability_set' || action === 'availability_clear') {
    // 5.12.61: a change never lands on a week already on the rota: the first week that can be
    // touched is the next rota period (changesFrom).
    // 5.12.91 (HR feedback batch 2, 24 Nov 2026): a pattern can be filed for ANY week from then up to
    // 26 weeks ahead (students know their timetable months ahead), so earlier filed weeks are no
    // longer thrown away when another is saved. Each pattern applies from its week until the next
    // week that has one. A day can also be Part of the day, with one of the site's own options.
    const v0 = await venueFacts(admin, staff.location_id);
    const { data: vs0 } = await admin.from('wf_venue_settings').select('settings').eq('location_id', staff.location_id).maybeSingle();
    const settings0 = (vs0 as any)?.settings ?? {};
    const changesFrom = await availabilityChangeDate(admin, staff, v0, settings0);
    if (!changesFrom) return err(500, venueText('Could not work out the next [[rota]] period', v0.currency));
    const week = body.week_start ? String(body.week_start).slice(0, 10) : changesFrom;
    const weekBad = weekProblem(week, changesFrom, v0.currency);
    if (weekBad) return err(400, weekBad);
    const { data: rows } = await admin.from('wf_availability').select('id, week_start').eq('staff_id', staff.id).limit(200);
    const same = (rows ?? []).find((r: any) => r.week_start === week);

    if (action === 'availability_clear') {
      if (!same) return { status: 200, body: { ok: true, cleared: false, week } };
      const del = await admin.from('wf_availability').delete().eq('id', same.id).eq('staff_id', staff.id);
      if (del.error) return err(500, del.error.message);
      const { error } = await writeWfAudit(admin, staff.location_id, staff.org_id, 'availability.cleared', {
        actorId: null, actorName: `${staff.name} (staff app)`, entity: 'wf_availability', entityId: String(staff.id), after: { week_start: week },
      });
      if (error) console.error(`[staff-portal] audit availability.cleared: ${error}`);
      return { status: 200, body: { ok: true, cleared: true, week } };
    }

    const checked = cleanPerDay(body.per_day, partDayOptions(settings0));
    if (checked.error) return err(400, checked.error);
    const perDay = checked.perDay;
    const w = same
      ? await admin.from('wf_availability').update({ per_day: perDay, recurring: true, updated_at: new Date().toISOString() }).eq('id', same.id).eq('staff_id', staff.id)
      : await admin.from('wf_availability').insert({ location_id: staff.location_id, org_id: staff.org_id, staff_id: staff.id, recurring: true, week_start: week, per_day: perDay });
    if (w.error) return err(500, w.error.message);
    // Tidy: a dated pattern that a later one has already replaced (both started before today) can never
    // be in effect again. Removing them keeps a person to one base pattern, the one in effect and the
    // future weeks, however long they have worked here.
    const past = (rows ?? []).filter((r: any) => r.week_start && r.week_start <= v0.todayIso).map((r: any) => String(r.week_start)).sort();
    const inEffect = past.length ? past[past.length - 1] : null;
    const dead = inEffect ? (rows ?? []).filter((r: any) => r.week_start && r.week_start < inEffect).map((r: any) => r.id) : [];
    if (dead.length) await admin.from('wf_availability').delete().in('id', dead).eq('staff_id', staff.id);
    const { error } = await writeWfAudit(admin, staff.location_id, staff.org_id, 'availability.set', {
      actorId: null, actorName: `${staff.name} (staff app)`, entity: 'wf_availability', entityId: String(staff.id), after: { per_day: perDay, week_start: week },
    });
    if (error) console.error(`[staff-portal] audit availability.set: ${error}`);
    return { status: 200, body: { ok: true, perDay, changesFrom: week, words: changesFromWords(week, v0.currency) } };
  }

  const v = await venueFacts(admin, staff.location_id);

  if (action === 'shift_claim') {
    const shiftId = String(body.shift_id || '');
    if (!UUID.test(shiftId)) return err(400, 'Pick a shift');
    // 5.12.56: head office staff do not take shifts (no clock in, not on the rota).
    if (staff?.head_office === true) {
      const { data: hoVs } = await admin.from('wf_venue_settings').select('settings').eq('location_id', staff.location_id).maybeSingle();
      if (isHeadOffice(staff, (hoVs as any)?.settings ?? null)) return err(409, HEAD_OFFICE_SHIFT_WORDS, 'head_office');
    }
    const { data: r, error } = await admin.rpc('wf_shift_claim', { p_staff_id: staff.id, p_shift_id: shiftId });
    if (error) return err(500, error.message);
    if (!r?.ok) return err(409, problemText(r?.code, 'staff', v.country), r?.code);
    const { data: shRow } = await admin.from('wf_shifts').select(SHIFT_COLS).eq('id', shiftId).maybeSingle();
    const sh = mapShift(shRow);
    await auditSwap(admin, staff, r.outcome === 'assigned' ? 'swap.claimed' : 'swap.claim_requested', r.request_id, { shift_id: shiftId, outcome: r.outcome, from_staff_id: r.from_staff_id || null });
    if (sh && r.outcome === 'assigned' && r.from_staff_id) {
      const { data: owner } = await admin.from('wf_staff').select('id, name, mobile').eq('id', r.from_staff_id).maybeSingle();
      if (owner) await notifyStaff(v, [owner], textTaken(v.name, staff.name, sh, v.country), { ref: r.request_id, shift: sh, topic: r.request_id });
    }
    if (sh && r.outcome === 'pending') {
      // 5.12.177: on an open shift the answer says where they are on its list (1st, 2nd ...).
      const place = Number(r.place) || 0;
      try {
        await admin.from('activity_events').insert({
          location_id: staff.location_id, kind: 'staff', severity: 'info',
          title: `${staff.name} asked for the shift ${shiftWords(sh, v.country)}${place > 1 ? ` (${placeWords(place)} to ask)` : ''}`,
          body: venueText(place ? 'Pick who gets it in Back Office (Workforce, [[Rota]]) or the Manager app (Team).' : 'Approve or decline it in Back Office (Workforce, [[Rota]]) or the Manager app (Team).', v.currency),
          ref_type: 'wf_swap_requests', ref_id: String(r.request_id), actor_name: `${staff.name} (staff app)`,
        });
      } catch { /* best effort */ }
      await notifyStaff(v, [staff], textAsked(v.name, sh, v.country), { ref: r.request_id, shift: sh, topic: r.request_id });
    }
    return { status: 200, body: { ok: true, outcome: r.outcome, ...(r.place ? { place: Number(r.place) } : {}) } };
  }

  if (action === 'shift_drop') {
    const shiftId = String(body.shift_id || '');
    const to = body.to_staff_id ? String(body.to_staff_id) : null;
    if (!UUID.test(shiftId) || (to && !UUID.test(to))) return err(400, 'Pick a shift');
    const { data: r, error } = await admin.rpc('wf_shift_drop', { p_staff_id: staff.id, p_shift_id: shiftId, p_to_staff_id: to, p_note: String(body.note || '').slice(0, 300) || null });
    if (error) return err(500, error.message);
    if (!r?.ok) return err(409, problemText(r?.code, 'staff', v.country), r?.code);
    const { data: shRow } = await admin.from('wf_shifts').select(SHIFT_COLS).eq('id', shiftId).maybeSingle();
    const sh = mapShift(shRow);
    await auditSwap(admin, staff, r.kind === 'offer' ? 'swap.offered' : 'swap.dropped', r.request_id, { shift_id: shiftId, to_staff_id: to });
    // 5.12.357: texted is now everyone TOLD (app alert, a text now, or the 6pm text); the name is kept for older apps.
    let texted = 0;
    if (sh && r.kind === 'offer' && to) {
      const { data: co } = await admin.from('wf_staff').select('id, name, mobile').eq('id', to).maybeSingle();
      if (co) { const n = await notifyStaff(v, [co], textOffered(v.name, staff.name, sh, v.country), { ref: r.request_id, shift: sh, kind: 'open', topic: r.request_id, requestId: r.request_id }); texted = n.told ?? n.sent; }
    } else if (sh) {
      const people = await whoCouldTake(admin, sh, staff.id, { id: r.request_id, kind: 'drop', status: 'open', fromStaffId: staff.id, toStaffId: null }, v);
      const n = await notifyStaff(v, people, textOpenShift(v.name, sh, v.country), { ref: r.request_id, shift: sh, kind: 'open', topic: `open:${shiftId}`, requestId: r.request_id, shiftId });
      texted = n.told ?? n.sent;
    }
    return { status: 200, body: { ok: true, kind: r.kind, texted } };
  }

  const requestId = String(body.request_id || '');
  if (!UUID.test(requestId)) return err(400, 'Pick a request');
  if (action === 'swap_cancel') {
    const { data: r, error } = await admin.rpc('wf_swap_cancel', { p_staff_id: staff.id, p_request_id: requestId });
    if (error) return err(500, error.message);
    if (!r?.ok) return err(409, problemText(r?.code, 'staff', v.country), r?.code);
    await auditSwap(admin, staff, 'swap.cancelled', requestId, { outcome: r.outcome });
    return { status: 200, body: { ok: true, outcome: r.outcome } };
  }
  // swap_decline
  const { data: r, error } = await admin.rpc('wf_swap_decline', { p_staff_id: staff.id, p_request_id: requestId });
  if (error) return err(500, error.message);
  if (!r?.ok) return err(409, problemText(r?.code, 'staff', v.country), r?.code);
  await auditSwap(admin, staff, 'swap.offer_declined', requestId, { from_staff_id: r.from_staff_id });
  if (r.from_staff_id && r.shift_id) {
    const [{ data: owner }, { data: shRow }] = await Promise.all([
      admin.from('wf_staff').select('id, name, mobile').eq('id', r.from_staff_id).maybeSingle(),
      admin.from('wf_shifts').select(SHIFT_COLS).eq('id', r.shift_id).maybeSingle(),
    ]);
    const sh = mapShift(shRow);
    if (owner && sh) {
      await notifyStaff(v, [owner], textOfferDeclined(v.name, staff.name, sh, v.country), { ref: requestId, shift: sh, topic: requestId });
    }
  }
  return { status: 200, body: { ok: true, outcome: 'declined' } };
}

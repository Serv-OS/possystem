// ManagerTeam — live (who's on, no-shows, breaks due, live labour £) + Approvals (timesheets, shift swaps (v5.11.101) + time
// off). Approvals are management WRITES: they go through the double-fenced manager-approve edge fn
// (device authorised for the venue + the PIN'd operator is approval-capable) and append to wf_audit.
// Pure flags come from timesheets.js; the approvals inbox comes from the shared snapshot.
import { useState } from 'react';
import { onShiftNow, noShows, breaksDue, liveLabourMinor, liveLabourFromSnapshot, canClockOut } from '../../lib/manager/team';
import { venueBreakPolicy } from '../../staff/breaks.js';
import { timesheetWorkedMins, timesheetBreakShortfall } from '../../lib/manager/timesheets';
import { managerApprove } from '../../lib/manager/data';
import { money } from '../../lib/currency';
import { localeString, hhmmText } from '../../../supabase/functions/_shared/venueDates.js';
import { Header, Stat, SectionTitle, mono } from './ui';
import { Icon } from '../../components/ServOSIcons';
import { useLayout } from './useLayout';
// 5.12.177 (Mozz feedback, 30 Nov 2026): several people can ask for one open shift; pick one.
import { placeWords, cheapestApplicant } from '../../../supabase/functions/_shared/openShiftApplicants.js';
import { cols } from './layout';
import { venueText, venueWordsIn } from '../../lib/venueWords.js';

const hm = (mins) => `${Math.floor(mins / 60)}h${String(mins % 60).padStart(2, '0')}m`;
// All times render + rebuild in the VENUE timezone (snap.tz), not the viewer's browser tz — a manager
// may be off-site in a different tz. Display via Intl; rebuild via the offset trick (wall time → UTC).
// 5.12.57 (batch 8): the words are the venue's (snap.currency: a US venue reads 'Tue, Nov 03' and
// '2:05 PM'; a UK one exactly as before), and with no venue zone yet a time reads '', never London's.
const fmtTz = (ms, tz, opts, cur) => (ms && tz ? localeString(new Date(ms), { timeZone: tz, ...opts }, cur) : '');
const toHM = (ms, tz) => (ms && tz ? new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms)) : '');   // "17:00" for <input type=time>; batch 8 ok: a machine value
const timeLbl = (ms, tz, cur) => (ms ? fmtTz(ms, tz, { hour: '2-digit', minute: '2-digit', hour12: false }, cur) || '—' : '—'); // batch 8 ok: localeString drops hour12 at a US venue
const dateLbl = (ms, tz, cur) => fmtTz(ms, tz, { weekday: 'short', day: '2-digit', month: 'short' }, cur);
const dayLbl = (s, tz, cur) => {
  if (!s) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return localeString(new Date(s + 'T12:00:00Z'), { timeZone: 'UTC', day: '2-digit', month: 'short' }, cur); // date-only: no tz shift
  const d = new Date(s); return Number.isFinite(d.getTime()) ? fmtTz(d.getTime(), tz, { day: '2-digit', month: 'short' }, cur) : s;
};
const ymdParts = (ms, tz) => {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const g = (t) => Number(p.find((x) => x.type === t)?.value);
  return { y: g('year'), mo: g('month'), d: g('day') };
};
const tzOffsetMs = (instant, tz) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).formatToParts(new Date(instant)); // batch 8 ok: machine parts for the offset
  const g = (t) => p.find((x) => x.type === t)?.value;
  let hh = g('hour'); if (hh === '24') hh = '00';
  return Date.UTC(+g('year'), +g('month') - 1, +g('day'), +hh, +g('minute'), +g('second')) - instant;
};
// venue-local wall time (date of baseMs + HH:MM, in tz) → UTC milliseconds
const wallToUtcMs = (baseMs, hmStr, tz) => {
  if (!hmStr || !tz) return null;
  const { y, mo, d } = ymdParts(baseMs || Date.now(), tz);
  const [h, mi] = hmStr.split(':').map(Number);
  const guess = Date.UTC(y, mo - 1, d, h, mi, 0);
  return guess - tzOffsetMs(guess, tz);
};
const fieldStyle = { width: '100%', marginTop: 4, padding: '9px 10px', borderRadius: 10, border: '1px solid var(--bdr)', background: 'var(--glass-bg, var(--bg2))', color: 'var(--t1)', fontSize: 14, fontFamily: 'inherit', outline: 'none', boxSizing: 'border-box' };

export default function ManagerTeam({ ctx }) {
  const { flags, snap, snapErr: err, loc, refreshSnap } = ctx;
  // Layout feeds style values only (manager/layout.js). Two panes need the approvals inbox.
  const L = useLayout();
  const two = L.panes === 2 && flags.team_approvals;
  const [acting, setActing] = useState(null);   // target key being acted on (disables its buttons)
  const [done, setDone] = useState({});         // optimistic hide after a successful decision
  const [actErr, setActErr] = useState('');
  const [pin, setPin] = useState('');           // manager PIN, validated server-side per action, cached for the session
  const [entry, setEntry] = useState('');       // PIN being typed in the lock
  const [pinErr, setPinErr] = useState('');
  const [editId, setEditId] = useState(null);   // timesheet id open in the inline editor
  const [eform, setEform] = useState({ start: '', end: '', breakMins: '' });
  // v5.10.2: Clock out has its own PIN step and answer on the row. The approvals PIN box and its
  // errors only render when something is pending, so without these a tap with no cached PIN
  // came back "PIN required" and showed nothing.
  const [outFor, setOutFor] = useState(null);   // timesheet id waiting for a manager PIN
  const [outEntry, setOutEntry] = useState('');
  const [outErr, setOutErr] = useState({ id: null, msg: '' });

  const team = snap?.team;
  const tz = snap?.tz || null;   // render + rebuild timesheet times in the VENUE tz, not the viewer's (5.12.57: never London by default)
  const cur = snap?.currency || snap?.money?.currency;   // 5.12.57: the venue's words
  const on = team ? onShiftNow(team.punches) : [];
  const noshow = team ? noShows(team.shifts, team.punches) : [];
  // Same venue policy the Back Office uses, shipped by manager-snapshot.
  // 5.12.52: a US venue checks its state's meal break rule (snapshot currency says the country).
  const breakOpts = { policy: team?.breakPolicy ? venueBreakPolicy(team.breakPolicy, snap?.currency === 'USD' ? 'US' : null) : null };
  const breaks = team ? breaksDue(team.punches, breakOpts) : [];
  // 5.12.57: the server's total (no rates sent); an older server's per person rates still work.
  const labourMinor = team ? (team.labourLive ? liveLabourFromSnapshot(team.labourLive) : liveLabourMinor(team.punches, team.ratesMinor)) : 0;
  const nameOf = {}; (team?.punches || []).forEach((p) => { nameOf[p.staffId] = p.name; }); (team?.shifts || []).forEach((s) => { nameOf[s.staffId] = s.name; });

  const pendingTs = (team?.pendingTimesheets || []).filter((t) => !done[t.id]);
  const pendingTo = (team?.pendingTimeOff || []).filter((l) => !done[l.id]);
  // v5.11.101: shift claims and swaps waiting for a manager (venue setting: need manager approval).
  const pendingSw = (team?.pendingSwaps || []).filter((w) => !done[w.id]);
  // 5.12.177: asks on an open shift (the server sends their place) are grouped by shift, in the order
  // asked, with each one's pay rate and the shift's cost. The rest stay one card each, as before.
  const askGroups = [];
  { const at = {}; for (const w of pendingSw) {
    if (w.kind !== 'claim' || !w.place || !w.shiftId) continue;
    if (!at[w.shiftId]) { at[w.shiftId] = { shiftId: w.shiftId, date: w.date, start: w.start, finish: w.finish, role: w.role, list: [] }; askGroups.push(at[w.shiftId]); }
    at[w.shiftId].list.push(w);
  } for (const g of askGroups) g.list.sort((a, b) => a.place - b.place); }
  const singleSw = pendingSw.filter((w) => !(w.kind === 'claim' && w.place && w.shiftId));
  const pendingCount = pendingTs.length + pendingTo.length + pendingSw.length;

  // A rejected PIN re-locks the section (the cached PIN was wrong / the person isn't allowed).
  const onResult = (r) => {
    if (r?.ok) return true;
    if (/pin|not allowed|approve/i.test(r?.error || '')) { setPin(''); setEntry(''); setPinErr(venueWordsIn(r?.error || 'PIN not recognised', ['recognised'], cur)); return false; }
    setActErr(r?.error || 'Could not save'); return false;
  };
  const approveTs = async (id, edit) => {
    setActing(`ts-${id}`); setActErr('');
    const r = await managerApprove(loc, pin, 'timesheet.approve', id, edit ? { edit } : {});
    setActing(null);
    if (onResult(r)) { setDone((d) => ({ ...d, [id]: true })); setEditId(null); refreshSnap?.(); }
  };
  const openEdit = (t) => { setEditId(t.id); setActErr(''); setEform({ start: toHM(t.inMs, tz), end: toHM(t.outMs, tz), breakMins: String(t.breakMins || 0) }); };
  // Build the edit payload from the form, rebuilding ISO timestamps on the timesheet's own day(s) in
  // the VENUE tz (so a manager editing from another tz still writes the correct instant).
  const editTimes = (t) => {
    const startMs = wallToUtcMs(t.inMs, eform.start, tz);
    let endMs = wallToUtcMs(t.outMs || t.inMs, eform.end, tz);
    if (startMs != null && endMs != null && endMs <= startMs) endMs += 86400000; // crossed midnight
    return { startMs, endMs };
  };
  const buildEdit = (t) => {
    const { startMs, endMs } = editTimes(t);
    return { clockIn: startMs != null ? new Date(startMs).toISOString() : null, clockOut: endMs != null ? new Date(endMs).toISOString() : null, breakMins: Math.max(0, Math.round(Number(eform.breakMins) || 0)) };
  };
  // Live preview of worked minutes + pay from the form (mirrors the server: gross − break; pay = rate × hrs).
  const previewFor = (t) => {
    const { startMs, endMs } = editTimes(t);
    if (startMs == null || endMs == null) return null;
    const worked = Math.max(0, Math.round((endMs - startMs) / 60000) - (Number(eform.breakMins) || 0));
    const rateMinor = team?.ratesMinor?.[t.staffId];
    return { worked, pay: rateMinor ? (worked / 60) * (rateMinor / 100) : null };
  };
  // v5.11.101: approve or decline a claim or swap. The server checks every rule again under a lock and
  // texts both people; a refusal (an overlap since, the shift started) shows its words here.
  const decideSw = async (id, decision) => {
    setActing(`sw-${id}-${decision}`); setActErr('');
    const r = await managerApprove(loc, pin, 'swap.decide', id, { decision });
    setActing(null);
    if (onResult(r)) { setDone((d) => ({ ...d, [id]: true })); refreshSnap?.(); }
  };
  // 5.12.177: picking one person for an open shift declines the others on the server; they leave the list.
  const pickSw = async (group, id) => {
    setActing(`sw-${id}-approved`); setActErr('');
    const r = await managerApprove(loc, pin, 'swap.decide', id, { decision: 'approved' });
    setActing(null);
    if (onResult(r)) { setDone((d) => ({ ...d, ...Object.fromEntries(group.list.map((w) => [w.id, true])) })); refreshSnap?.(); }
  };
  const decideTo = async (id, decision) => {
    setActing(`to-${id}-${decision}`); setActErr('');
    const r = await managerApprove(loc, pin, 'timeoff.decide', id, { decision });
    setActing(null);
    if (onResult(r)) { setDone((d) => ({ ...d, [id]: true })); refreshSnap?.(); }
  };
  // v5.8.21: a manager ends this person's shift. Server-side clock-out (same maths as the Time
  // Clock, via workforce-clock), recorded against the manager's PIN. A PIN typed here is cached
  // for the session only once the server has accepted it.
  const clockOut = async (p, usePin) => {
    setActing(p.id); setOutErr({ id: null, msg: '' });
    const r = await managerApprove(loc, usePin, 'timesheet.clock_out', p.id);
    setActing(null);
    if (r?.ok) { setOutFor(null); setOutEntry(''); if (usePin !== pin) setPin(usePin); refreshSnap?.(); return; }
    if (/pin|not allowed|approve/i.test(r?.error || '')) {
      setPin(''); setEntry(''); setOutEntry(''); setOutFor(p.id);
      setOutErr({ id: p.id, msg: venueWordsIn(r?.error || 'PIN not recognised', ['recognised'], cur) });
      return;
    }
    setOutFor(null);
    setOutErr({ id: p.id, msg: r?.error || 'Could not clock out' });
  };
  // 5.12.24 (Peter, 2 Nov 2026: "on the manager app on iOS the clock out button doesn't do anything"):
  // this used to ask with the browser's confirm() box. None of the iOS shells shows one, so it
  // answered no at once and the tap did nothing. The question now sits in the row itself, with the
  // PIN box when no manager PIN is cached yet.
  const askClockOut = (p) => {
    setOutErr({ id: null, msg: '' });
    setOutEntry('');
    setOutFor(p.id);
  };

  return (
    <div style={two ? L.s.teamPage2 : undefined}>
      <Header title="Team" sub={flags.team_approvals ? 'Live + approvals' : 'Live floor'} />
      {!snap && !err && <div style={{ color: 'var(--t3)', padding: 16, ...mono, ...L.s.span }}>Loading…</div>}
      {err && <div className="sv-glass" style={{ padding: 16, marginTop: 12, color: 'var(--t3)', fontSize: 13, ...L.s.span }}>Couldn’t load the team ({err}).</div>}

      {team && (
        <>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 12, ...(two ? L.s.statGridSpan : L.phone ? null : { gridTemplateColumns: cols(L.statCols) }) }}>
            <Stat label="On shift now" value={on.length} tone="var(--grn)" />
            <Stat label={venueText('Live [[labour]]', cur)} value={money(labourMinor / 100, snap.money?.currency)} />
            <Stat label="No-shows" value={noshow.length} tone={noshow.length ? 'var(--red)' : 'var(--grn)'} />
            <Stat label="Breaks due" value={breaks.length} tone={breaks.length ? 'var(--orn)' : 'var(--grn)'} />
          </div>

          {/* ── Approvals (gated by the team_approvals flag) ── */}
          {flags.team_approvals && (
            <div style={L.s.paneB}>
              <SectionTitle right={pendingCount ? `${pendingCount} pending` : undefined}>Approvals</SectionTitle>
              {pendingCount === 0 ? (
                <div className="sv-glass" style={{ padding: 14, color: 'var(--t3)', fontSize: 13 }}>Nothing to approve — all caught up.</div>
              ) : !pin ? (
                <div className="sv-glass" style={{ padding: 16, ...L.s.lockCard }}>
                  <div style={{ fontSize: 13, fontWeight: 800 }}>Manager PIN required</div>
                  <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 4, lineHeight: 1.5 }}>Approvals write to payroll and the audit trail — confirm it’s you.</div>
                  <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                    <input type="password" inputMode="numeric" autoComplete="off" value={entry}
                      onChange={(e) => { setPinErr(''); setEntry(e.target.value.replace(/\D/g, '').slice(0, 6)); }}
                      onKeyDown={(e) => { if (e.key === 'Enter' && entry.length >= 4) setPin(entry); }}
                      placeholder="PIN"
                      style={{ flex: 1, padding: '11px 14px', borderRadius: 12, border: '1px solid var(--bdr)', background: 'var(--glass-bg)', color: 'var(--t1)', fontFamily: 'var(--font-mono)', fontSize: 16, letterSpacing: '.3em', outline: 'none', ...L.s.pinInput }} />
                    <button onClick={() => { if (entry.length >= 4) setPin(entry); }} disabled={entry.length < 4} className="sv-glass"
                      style={{ padding: '0 18px', borderRadius: 12, border: '1px solid var(--grn-b)', cursor: entry.length >= 4 ? 'pointer' : 'default', color: 'var(--grn)', fontWeight: 800, fontSize: 13, fontFamily: 'inherit', opacity: entry.length >= 4 ? 1 : 0.5 }}>Unlock</button>
                  </div>
                  {pinErr && <div style={{ color: 'var(--red)', fontSize: 12.5, marginTop: 8 }}>{pinErr}</div>}
                </div>
              ) : (
                <>
                  {actErr && <div className="sv-glass" style={{ padding: '10px 14px', marginBottom: 8, color: 'var(--red)', fontSize: 12.5, border: '1px solid var(--red-b)' }}>{actErr}</div>}
                  {pendingTs.map((t) => {
                    const worked = timesheetWorkedMins(t);
                    const bsf = timesheetBreakShortfall(t, breakOpts);
                    const busy = acting === `ts-${t.id}`;
                    const isEd = editId === t.id;
                    const pv = isEd ? previewFor(t) : null;
                    return (
                      <div key={t.id} className="sv-glass" style={{ padding: '12px 14px', borderRadius: 14, marginBottom: 8, border: isEd ? '1px solid var(--grn-b)' : undefined }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                              <span style={{ fontSize: 14, fontWeight: 700 }}>{t.name}</span>
                              <span style={{ fontSize: 10.5, color: 'var(--t3)', ...mono }}>{dateLbl(t.inMs, tz, cur)}</span>
                            </div>
                            <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>
                              {timeLbl(t.inMs, tz, cur)} → {timeLbl(t.outMs, tz, cur)} · {hm(worked)}{t.breakMins ? ` · ${t.breakMins}m break` : ''}
                            </div>
                            {bsf.level !== 'none' && !isEd && (
                              <div style={{ fontSize: 10.5, fontWeight: 700, marginTop: 3, ...mono, color: bsf.level === 'statutory' ? 'var(--red)' : 'var(--orn)' }}>
                                {bsf.level === 'statutory'
                                  ? `\u26a0 ${bsf.shortStatutory}m under the ${bsf.statutory}m break due`
                                  : `\u26a0 ${bsf.shortExpected}m short of the ${bsf.expected}m expected`}
                              </div>
                            )}
                          </div>
                          {!isEd && (
                            <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                              <button onClick={() => openEdit(t)} disabled={busy} className="sv-glass"
                                style={{ display: 'inline-flex', alignItems: 'center', gap: 5, padding: '8px 12px', borderRadius: 999, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t1)', fontWeight: 700, fontSize: 12.5, fontFamily: 'inherit' }}>
                                <Icon name="edit" size={13} /> Edit
                              </button>
                              <button onClick={() => approveTs(t.id)} disabled={busy} className="sv-glass"
                                style={{ padding: '8px 14px', borderRadius: 999, border: '1px solid var(--grn-b)', cursor: busy ? 'default' : 'pointer', color: 'var(--grn)', fontWeight: 800, fontSize: 12.5, fontFamily: 'inherit' }}>
                                {busy ? '…' : 'Approve'}
                              </button>
                            </div>
                          )}
                        </div>

                        {isEd && (
                          <div style={{ marginTop: 12, borderTop: '1px solid var(--bdr)', paddingTop: 12 }}>
                            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8, ...L.s.editGrid }}>
                              <label style={{ display: 'block' }}>
                                <span style={{ fontSize: 10, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.06em', ...mono }}>Start</span>
                                <input type="time" value={eform.start} onChange={(e) => setEform((f) => ({ ...f, start: e.target.value }))} style={fieldStyle} />
                              </label>
                              <label style={{ display: 'block' }}>
                                <span style={{ fontSize: 10, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.06em', ...mono }}>End</span>
                                <input type="time" value={eform.end} onChange={(e) => setEform((f) => ({ ...f, end: e.target.value }))} style={fieldStyle} />
                              </label>
                              <label style={{ display: 'block' }}>
                                <span style={{ fontSize: 10, color: 'var(--t3)', textTransform: 'uppercase', letterSpacing: '.06em', ...mono }}>Break (min)</span>
                                <input type="number" inputMode="numeric" min="0" value={eform.breakMins} onChange={(e) => setEform((f) => ({ ...f, breakMins: e.target.value.replace(/[^0-9]/g, '') }))} style={fieldStyle} />
                              </label>
                            </div>
                            {pv && (
                              <div style={{ fontSize: 11.5, color: 'var(--t3)', marginTop: 8, ...mono }}>
                                Worked <b style={{ color: 'var(--t1)' }}>{hm(pv.worked)}</b>{pv.pay != null ? <> · pay <b style={{ color: 'var(--t1)' }}>{money(pv.pay, snap.money?.currency)}</b></> : null}
                              </div>
                            )}
                            <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
                              <button onClick={() => setEditId(null)} disabled={busy} className="sv-glass"
                                style={{ flex: '0 0 auto', padding: '10px 16px', borderRadius: 12, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t2)', fontWeight: 700, fontSize: 13, fontFamily: 'inherit' }}>Cancel</button>
                              <button onClick={() => approveTs(t.id, buildEdit(t))} disabled={busy} className="sv-glass"
                                style={{ flex: 1, padding: '10px 16px', borderRadius: 12, border: '1px solid var(--grn-b)', background: 'var(--grn-d)', cursor: busy ? 'default' : 'pointer', color: 'var(--grn)', fontWeight: 800, fontSize: 13.5, fontFamily: 'inherit', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 6, ...L.s.saveBtn }}>
                                <Icon name="check" size={15} /> {busy ? 'Saving…' : 'Save & approve'}
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}

              {askGroups.map((g) => {
                const cheapest = cheapestApplicant(g.list);
                const anyBusy = g.list.some((w) => acting === `sw-${w.id}-approved` || acting === `sw-${w.id}-declined`);
                return (
                  <div key={g.shiftId} className="sv-glass" style={{ padding: '12px 14px', borderRadius: 14, marginBottom: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                      <Icon name="team" size={15} style={{ color: 'var(--uv, var(--acc))' }} />
                      <span style={{ fontSize: 14, fontWeight: 700 }}>Open shift</span>
                      <span style={{ fontSize: 11, color: 'var(--t3)' }}>{g.list.length} {g.list.length === 1 ? 'person has' : 'people have'} asked</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 2, ...mono }}>
                      {dayLbl(g.date, tz, cur)} · {hhmmText(g.start, cur)} to {hhmmText(g.finish, cur)}{g.role ? ` · ${g.role}` : ''}
                    </div>
                    {g.list.map((w) => (
                      <div key={w.id} style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid var(--bdr)' }}>
                        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 12, fontWeight: 800, color: 'var(--t3)', ...mono }}>{placeWords(w.place)}</span>
                          <span style={{ fontSize: 14, fontWeight: 700 }}>{w.toName}</span>
                          {w.id === cheapest && <span style={{ fontSize: 10.5, fontWeight: 800, color: 'var(--grn)' }}>Lowest cost</span>}
                        </div>
                        <div style={{ fontSize: 11.5, color: 'var(--t3)', marginTop: 2, ...mono }}>
                          Asked {w.claimedAt ? `${dateLbl(Date.parse(w.claimedAt), tz, cur)} ${timeLbl(Date.parse(w.claimedAt), tz, cur)}` : ''}
                          {' · '}{w.rate != null ? `${money(w.rate, snap.money?.currency)}/h` : 'Rate not set'}
                          {w.cost != null ? <> · shift <b style={{ color: 'var(--t1)' }}>{money(w.cost, snap.money?.currency)}</b></> : null}
                        </div>
                        <div style={{ display: 'flex', gap: 8, marginTop: 8, ...L.s.decideRow }}>
                          <button onClick={() => decideSw(w.id, 'declined')} disabled={anyBusy} className="sv-glass"
                            style={{ flex: 1, padding: '9px', borderRadius: 12, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t2)', fontWeight: 700, fontSize: 12.5, fontFamily: 'inherit', ...L.s.decideBtn }}>
                            {acting === `sw-${w.id}-declined` ? '…' : 'Decline'}
                          </button>
                          <button onClick={() => pickSw(g, w.id)} disabled={anyBusy} className="sv-glass"
                            style={{ flex: 1, padding: '9px', borderRadius: 12, border: '1px solid var(--grn-b)', cursor: 'pointer', color: 'var(--grn)', fontWeight: 800, fontSize: 12.5, fontFamily: 'inherit', ...L.s.decideBtn }}>
                            {acting === `sw-${w.id}-approved` ? '…' : 'Pick'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                );
              })}
              {singleSw.map((w) => {
                const busyOk = acting === `sw-${w.id}-approved`, busyNo = acting === `sw-${w.id}-declined`;
                return (
                  <div key={w.id} className="sv-glass" style={{ padding: '12px 14px', borderRadius: 14, marginBottom: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                      <Icon name="team" size={15} style={{ color: 'var(--uv, var(--acc))' }} />
                      <span style={{ fontSize: 14, fontWeight: 700 }}>{w.toName}</span>
                      <span style={{ fontSize: 11, color: 'var(--t3)' }}>{w.kind === 'claim' ? 'wants an open shift' : `takes over from ${w.fromName || 'a colleague'}`}</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 2, ...mono }}>
                      {dayLbl(w.date, tz, cur)} · {hhmmText(w.start, cur)} to {hhmmText(w.finish, cur)}{w.role ? ` · ${w.role}` : ''}
                    </div>
                    {w.note && <div style={{ fontSize: 12, color: 'var(--t2)', marginTop: 4 }}>{w.note}</div>}
                    <div style={{ display: 'flex', gap: 8, marginTop: 10, ...L.s.decideRow }}>
                      <button onClick={() => decideSw(w.id, 'declined')} disabled={busyOk || busyNo} className="sv-glass"
                        style={{ flex: 1, padding: '9px', borderRadius: 12, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t2)', fontWeight: 700, fontSize: 12.5, fontFamily: 'inherit', ...L.s.decideBtn }}>
                        {busyNo ? '…' : 'Decline'}
                      </button>
                      <button onClick={() => decideSw(w.id, 'approved')} disabled={busyOk || busyNo} className="sv-glass"
                        style={{ flex: 1, padding: '9px', borderRadius: 12, border: '1px solid var(--grn-b)', cursor: 'pointer', color: 'var(--grn)', fontWeight: 800, fontSize: 12.5, fontFamily: 'inherit', ...L.s.decideBtn }}>
                        {busyOk ? '…' : 'Approve'}
                      </button>
                    </div>
                  </div>
                );
              })}
              {pendingTo.map((l) => {
                const busyOk = acting === `to-${l.id}-approved`, busyNo = acting === `to-${l.id}-denied`;
                return (
                  <div key={l.id} className="sv-glass" style={{ padding: '12px 14px', borderRadius: 14, marginBottom: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: 8 }}>
                      <Icon name="clock" size={15} style={{ color: 'var(--uv, var(--acc))' }} />
                      <span style={{ fontSize: 14, fontWeight: 700 }}>{l.name}</span>
                      <span style={{ fontSize: 11, color: 'var(--t3)', textTransform: 'capitalize' }}>{l.type || 'time off'}</span>
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--t3)', marginTop: 2, ...mono }}>
                      {dayLbl(l.startDate, tz, cur)}{l.endDate && l.endDate !== l.startDate ? ` → ${dayLbl(l.endDate, tz, cur)}` : ''}{l.days ? ` · ${l.days} day${l.days > 1 ? 's' : ''}` : ''}
                    </div>
                    {l.note && <div style={{ fontSize: 12, color: 'var(--t2)', marginTop: 4 }}>{l.note}</div>}
                    <div style={{ display: 'flex', gap: 8, marginTop: 10, ...L.s.decideRow }}>
                      <button onClick={() => decideTo(l.id, 'denied')} disabled={busyOk || busyNo} className="sv-glass"
                        style={{ flex: 1, padding: '9px', borderRadius: 12, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t2)', fontWeight: 700, fontSize: 12.5, fontFamily: 'inherit', ...L.s.decideBtn }}>
                        {busyNo ? '…' : 'Decline'}
                      </button>
                      <button onClick={() => decideTo(l.id, 'approved')} disabled={busyOk || busyNo} className="sv-glass"
                        style={{ flex: 1, padding: '9px', borderRadius: 12, border: '1px solid var(--grn-b)', cursor: 'pointer', color: 'var(--grn)', fontWeight: 800, fontSize: 12.5, fontFamily: 'inherit', ...L.s.decideBtn }}>
                        {busyOk ? '…' : 'Approve'}
                      </button>
                    </div>
                  </div>
                );
              })}
                </>
              )}
            </div>
          )}

          <div style={L.s.paneA}>
          {noshow.length > 0 && <>
            <SectionTitle>No-shows</SectionTitle>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...(two ? null : L.s.rows) }}>
              {noshow.map((n) => (
                <div key={n.staffId} className="sv-glass" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14, border: '1px solid var(--red-b)' }}>
                  <Icon name="warn" size={18} style={{ color: 'var(--red)' }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 700 }}>{n.name}</div>
                    <div style={{ fontSize: 11, color: 'var(--red)', ...mono }}>{n.role ? `${n.role} · ` : ''}{n.lateMins}m late, no clock-in</div>
                  </div>
                </div>
              ))}
            </div>
          </>}

          {breaks.length > 0 && <>
            <SectionTitle>Breaks due</SectionTitle>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...(two ? null : L.s.rows) }}>
              {breaks.map((b) => (
                <div key={b.staffId} className="sv-glass" style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 14px', borderRadius: 14 }}>
                  <Icon name="clock" size={18} style={{ color: 'var(--orn)' }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 700 }}>{nameOf[b.staffId] || 'Staff'}</div>
                    <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>worked {Math.floor(b.workedMins / 60)}h{b.workedMins % 60}m, no break</div>
                  </div>
                </div>
              ))}
            </div>
          </>}

          <SectionTitle>On shift now</SectionTitle>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8, ...(flags.team_approvals ? null : L.s.rows) }}>
            {on.length === 0 && <div className="sv-glass" style={{ padding: 14, color: 'var(--t3)', fontSize: 13 }}>Nobody clocked in.</div>}
            {on.map((p) => (
              <div key={p.id || p.staffId} className="sv-glass" style={{ padding: '12px 14px', borderRadius: 14 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                  <Icon name="user" size={18} style={{ color: 'var(--acc)' }} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 700 }}>{nameOf[p.staffId] || 'Staff'}</div>
                    <div style={{ fontSize: 11, color: 'var(--t3)', ...mono }}>on {Math.floor(p.onForMins / 60)}h{p.onForMins % 60}m{p.onBreak ? ' · on break' : ''}</div>
                  </div>
                  {p.onBreak && <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--orn)', ...mono }}>BREAK</span>}
                  {canClockOut(p, flags) && outFor !== p.id && (
                    <button className="sv-glass" disabled={acting === p.id} onClick={() => askClockOut(p)}
                      style={{ flexShrink: 0, padding: '8px 12px', borderRadius: 999, border: '1px solid var(--bdr)', cursor: acting === p.id ? 'default' : 'pointer', color: 'var(--t1)', fontWeight: 700, fontSize: 12.5, fontFamily: 'inherit' }}>
                      {acting === p.id ? '…' : 'Clock out'}
                    </button>
                  )}
                </div>
                {canClockOut(p, flags) && outFor === p.id && (
                  <div style={{ marginTop: 10, borderTop: '1px solid var(--bdr)', paddingTop: 10 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--t2)', marginBottom: 6 }}>Clock {nameOf[p.staffId] || 'this person'} out now?{pin ? '' : ' Manager PIN:'}</div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      {!pin && <input type="password" inputMode="numeric" autoComplete="off" autoFocus value={outEntry} placeholder="PIN"
                        onChange={(e) => { setOutErr({ id: null, msg: '' }); setOutEntry(e.target.value.replace(/\D/g, '').slice(0, 6)); }}
                        onKeyDown={(e) => { if (e.key === 'Enter' && outEntry.length >= 4 && acting !== p.id) clockOut(p, outEntry); }}
                        style={{ flex: 1, minWidth: 0, padding: '10px 12px', borderRadius: 11, border: '1px solid var(--bdr)', background: 'var(--glass-bg)', color: 'var(--t1)', fontFamily: 'var(--font-mono)', fontSize: 16, letterSpacing: '.3em', outline: 'none', ...L.s.pinInput }} />}
                      {pin && <div style={{ flex: 1 }} />}
                      <button onClick={() => { setOutFor(null); setOutEntry(''); setOutErr({ id: null, msg: '' }); }} disabled={acting === p.id} className="sv-glass"
                        style={{ padding: '0 12px', borderRadius: 11, border: '1px solid var(--bdr)', cursor: 'pointer', color: 'var(--t2)', fontWeight: 700, fontSize: 12.5, fontFamily: 'inherit' }}>Cancel</button>
                      <button onClick={() => clockOut(p, pin || outEntry)} disabled={(!pin && outEntry.length < 4) || acting === p.id} className="sv-glass"
                        style={{ padding: '0 14px', borderRadius: 11, border: '1px solid var(--grn-b)', cursor: (pin || outEntry.length >= 4) ? 'pointer' : 'default', color: 'var(--grn)', fontWeight: 800, fontSize: 12.5, fontFamily: 'inherit', opacity: (pin || outEntry.length >= 4) ? 1 : 0.5 }}>
                        {acting === p.id ? '…' : 'Clock out'}
                      </button>
                    </div>
                  </div>
                )}
                {outErr.id === p.id && outErr.msg && <div style={{ color: 'var(--red)', fontSize: 12.5, marginTop: 8 }}>{outErr.msg}</div>}
              </div>
            ))}
          </div>
          </div>
        </>
      )}
    </div>
  );
}

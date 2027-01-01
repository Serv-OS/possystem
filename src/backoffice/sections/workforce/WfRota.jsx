// src/backoffice/sections/workforce/WfRota.jsx
//
// THE ROTA — the spine of Workforce. A weekly grid of staff (grouped by their
// role's section) × the 7 days of the week. Cells hold shifts; footer rows hold
// forecast / actual sales / wage cost / labour %. Publish pushes draft shifts
// live. A "By section" view checks coverage against minCoverage.
//
// 5.12.322 (20270205a, one forecast): the AI figure and the actual sales come from forecast_days, the same
// net sales (no VAT) on the venue's business day as the Forecast page, the Owner app and the reports.
// Before, both were worked out here from check totals WITH VAT, so the rota's AI said 1,360 where the
// Forecast page said 1,210 for the same day. Before that SQL runs, the old reads stand in.

import { useState, useEffect, useMemo, useCallback } from 'react';
import { Icon } from '../../../components/ServOSIcons';
import { Card, EmptyState, Badge, RoleChip, money, th, td, inputStyle, labelStyle, cellTint, initials, LoadingCard } from '../../../staff/wfUi';
import { staffBySection } from '../../../staff/roleSections';
import * as wf from '../../../staff/wfData';
import { buildWeek, addWeeks, alignWeek, weekRangeLabel, ymd } from '../../../staff/wfWeek';
import { zoneOr, workweekStartDow, venueSpan, venueHhmm, active12h } from '../../../lib/venueDates';
import { bucketShiftsBySection, UNASSIGNED } from '../../../staff/rotaSections.js';
import { caseDone, missingSteps, normalizeCase } from './WfOnboarding';
import { hoursOf, resolveRate, resolveRateOn, labourPct, venueBreakPolicy } from '../../../staff/labour';
import { checkProposed, fillCoverage, suggestForecast, openWindowsOn, DEFAULT_RULES } from '../../../staff/rotaRules';
import { forecastReasonWords } from '../../../lib/stock/purchasingWords';
import { getLocationConfig } from '../../../lib/locationTime';
// Clash logic (shift overlap = hard block; approved leave / unavailable day =
// soft warning, place anyway) is pure + unit-tested in wfClash.js.
import { findClash, clashWarnings } from '../../../staff/wfClash';
// v5.11.101: open shifts and swaps (the card, the editor, the rules and the texts) and the pay
// premiums in the planned cost (one rule with payroll).
import { OpenShiftModal, OpenShiftsCard } from './WfOpenShifts';
import { claimProblem, eligibleStaff, swapMode, textOpenShift, shiftWords } from '../../../../supabase/functions/_shared/openShiftRules.js';
import { availabilityInEffect, availabilityRowsOf } from '../../../../supabase/functions/_shared/availabilityWhen.js';
import { notTextedWords } from '../../../../supabase/functions/_shared/usTexts.js';   // US staff who have not turned texts on
import { plannedPremium } from '../../../../supabase/functions/_shared/payPremiums.js';
import { activeCountry, activeRegionPack } from '../../../lib/regionPack';
import { mapLinkedShifts, otherSiteClash, otherSiteClashWords, weekHoursLine, asRuleShifts } from '../../../staff/crossSiteRota';
import { dayTotals, weekTotals, personWeek, hoursWords } from '../../../staff/rotaTotals';
import { activeText, activeWord, activeWordsIn, venueText } from '../../../lib/venueWords.js';   // 5.12.311: UK and US words
import { getActiveCurrencyCode } from '../../../lib/currency';
import { stockApi } from '../../../lib/stock/stockApi';
import { aiSuggestions, actualByDay } from '../../../../supabase/functions/_shared/oneForecast.js';
import { historyFromRows } from '../../../../supabase/functions/_shared/salesForecast.js';


// 5.12.57 batch 8 (Peter 8.2, 4 Nov 2026): every place the rota shows a shift's times reads them the
// venue's way: "17:00\u201323:00" at a UK venue, exactly the bytes it showed before, and
// "5:00 PM to 11:00 PM" at a US one (lib/venueDates venueSpan). The <input type="time"> boxes keep
// their 24 hour value; the browser shows those its own way.
const span = (start, finish, sep) => venueSpan(start, finish, undefined, sep);
// A grid cell is too narrow for a US span on one line: each time keeps its AM or PM beside it and the
// cell may break at " to " (two lines). A UK cell keeps its one line and its bytes.
const cellSpan = (start, finish, sep) => (active12h() ? span(start, finish).replace(/ (AM|PM)/g, '\u00a0$1') : span(start, finish, sep));
const cellWrap = (style) => (active12h() ? { ...style, whiteSpace: 'normal', lineHeight: 1.25 } : style);
const TPL_COLOURS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#64748b'];

// ── small shared bits ───────────────────────────────────────────────────────
/** Amber "place anyway" warning box (approved leave / unavailable day). */
function WarnBox({ warnings }) {
  if (!warnings?.length) return null;
  return (
    <div style={{ marginTop: 12, padding: '10px 12px', background: 'rgba(245,166,35,.10)', border: '1px solid rgba(245,166,35,.30)', borderRadius: 10, fontSize:16, color: 'var(--amber)', lineHeight: 1.6 }}>
      {warnings.map((w, i) => <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}><Icon name="warn" size={14} style={{ marginTop: 3 }}/><span>{w}</span></div>)}
    </div>
  );
}

// ── Shift editor modal ──────────────────────────────────────────────────────
// `staff` is the person when you opened this from their row. Opening from the
// SECTION grid instead means the day + section are known but the person is not,
// so pass `staffOptions` and the modal picks them here (v5.5.990).
function ShiftModal({ staff, staffOptions, presetSectionId, day, shift, sections, templates, warningsFor, onSave, onDelete, onDuplicate, onNoShow, onClose, saving, defaultBreakMins = 30 }) {
  const picking = !staff;
  const [pickedId, setPickedId] = useState(staff?.id || staffOptions?.[0]?.id || '');
  const person = staff || (staffOptions || []).find(p => p.id === pickedId) || null;
  const [start, setStart] = useState(shift?.start || '09:00');
  const [finish, setFinish] = useState(shift?.finish || '17:00');
  // v5.5.969: new shifts default to the VENUE break policy (was hardcoded 30)
  const [breakMins, setBreakMins] = useState(shift?.breakMins ?? defaultBreakMins);
  const [sectionId, setSectionId] = useState(shift?.sectionId || presetSectionId || sections[0]?.id || '');
  const hrs = useMemo(() => Math.max(0, hoursOf(start, finish) - (Number(breakMins) || 0) / 60), [start, finish, breakMins]);
  // Clash / time-off / availability warnings follow whoever is currently picked.
  const warnings = useMemo(() => (person && warningsFor ? warningsFor(person, day) : []), [person, day, warningsFor]);

  // One tap fills the times from a standard shift (Morning / Evening / …).
  const applyTpl = (t) => {
    setStart(t.start); setFinish(t.finish);
    if (t.breakMins != null) setBreakMins(t.breakMins);
    if (t.sectionId && sections.some(s => s.id === t.sectionId)) setSectionId(t.sectionId);
  };

  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 420 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>{shift ? 'Edit shift' : 'Add shift'}</div>
            <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 2 }}>
              {picking
                ? <>{sections.find(s => s.id === presetSectionId)?.name || activeWord('Rota')} · {day.label} {day.dom}</>
                : <>{staff.name} · {day.label} {day.dom}</>}
            </div>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><Icon name="close" size={14} /></button>
        </div>
        {picking && (
          <div style={{ marginTop: 12 }}>
            <label style={labelStyle}>Who is working</label>
            <select style={inputStyle} value={pickedId} onChange={e => setPickedId(e.target.value)}>
              {(staffOptions || []).length === 0 && <option value="">— everyone is already on this day —</option>}
              {(staffOptions || []).map(p => <option key={p.id} value={p.id}>{p.name}{p.gated ? ' (onboarding not finished)' : p.busy ? ' (already on today)' : ''}</option>)}
            </select>
          </div>
        )}
        {!!templates?.length && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
            {templates.map(t => (
              <button key={t.id} className="btn btn-ghost btn-xs" onClick={() => applyTpl(t)}
                title={span(t.start, t.finish)}
                style={{ borderRadius: 999, border: '1px solid var(--inset-border)', background: 'var(--inset)' }}>
                <span style={{ width: 7, height: 7, borderRadius: '50%', background: t.color || 'var(--t3)', flexShrink: 0 }} />
                {t.name} <span className="mono" style={{ color: 'var(--t4)', fontSize:15 }}>{span(t.start, t.finish)}</span>
              </button>
            ))}
          </div>
        )}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 14 }}>
          <div><label style={labelStyle}>Start</label><input type="time" style={inputStyle} value={start} onChange={e => setStart(e.target.value)} /></div>
          <div><label style={labelStyle}>Finish</label><input type="time" style={inputStyle} value={finish} onChange={e => setFinish(e.target.value)} /></div>
          <div><label style={labelStyle}>Break (mins)</label><input type="number" min="0" style={inputStyle} value={breakMins} onChange={e => setBreakMins(e.target.value)} /></div>
          <div><label style={labelStyle}>Section</label>
            <select style={inputStyle} value={sectionId} onChange={e => setSectionId(e.target.value)}>
              {sections.length === 0 && <option value="">— none —</option>}
              {sections.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
        </div>
        <div style={{ marginTop: 14, padding: '10px 12px', background: 'var(--inset)', border: '1px solid var(--inset-border)', borderRadius: 10, fontSize:15, color: 'var(--t2)' }}>
          <Icon name="clock" size={13} /> &nbsp;Paid hours: <b className="mono" style={{ color: 'var(--t1)' }}>{hrs.toFixed(2)}h</b>
        </div>
        <WarnBox warnings={warnings} />
        <div style={{ display: 'flex', gap: 8, marginTop: 18, justifyContent: shift ? 'space-between' : 'flex-end' }}>
          {shift && (
            <div style={{ display: 'flex', gap: 6 }}>
              <button className="btn btn-ghost btn-sm" disabled={saving} onClick={() => onDelete(shift)} style={{ color: 'var(--red)' }}><Icon name="close" size={13} /> Delete</button>
              <button className="btn btn-ghost btn-sm" disabled={saving} onClick={() => onDuplicate(shift)} title="Copy this shift to another day or person"><Icon name="clipboard" size={13} /> Copy</button>
              {/* Only a shift that was actually on the rota (published) and whose
                  day has arrived can be a no-show — future shifts get cancelled
                  or deleted, not no-showed. */}
              {(shift.status === 'published' || shift.status === 'no_show') && day?.iso <= new Date().toISOString().slice(0, 10) && (
                <button className="btn btn-ghost btn-sm" disabled={saving} onClick={() => onNoShow(shift)}
                  style={{ color: shift.status === 'no_show' ? 'var(--t2)' : 'var(--amber)' }}>
                  <Icon name={shift.status === 'no_show' ? 'check' : 'close'} size={13} /> {shift.status === 'no_show' ? 'Showed up after all' : 'No show'}
                </button>
              )}
            </div>
          )}
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-ghost btn-sm" onClick={onClose} disabled={saving}>Cancel</button>
            <button className="btn btn-acc btn-sm" disabled={saving || !person} onClick={() => onSave({ staffId: person?.id, start, finish, breakMins: Number(breakMins) || 0, sectionId, section: sections.find(s => s.id === sectionId)?.name || null })}>
              <Icon name="check" size={13} /> {saving ? 'Saving…' : warnings?.length ? 'Save anyway' : 'Save shift'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Standard shifts (templates) manager ─────────────────────────────────────
// Presets live on wf_venue_settings.settings.shiftTemplates — no new table.
function TemplatesModal({ templates, sections, onSave, onClose, saving, defaultBreakMins = 30 }) {
  const [list, setList] = useState(templates || []);
  const [form, setForm] = useState(null); // { id?, name, start, finish, breakMins, sectionId, color }
  const blank = { name: '', start: '09:00', finish: '17:00', breakMins: defaultBreakMins, sectionId: '', color: TPL_COLOURS[0] };

  const upsert = () => {
    if (!form.name.trim()) return;
    const t = { ...form, name: form.name.trim(), breakMins: Number(form.breakMins) || 0, id: form.id || 'tpl-' + Date.now() };
    setList(prev => form.id ? prev.map(x => x.id === form.id ? t : x) : [...prev, t]);
    setForm(null);
  };

  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 460 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>Standard shifts</div>
            <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 2 }}>Presets you can drop onto the {activeWord('rota')} in one tap.</div>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><Icon name="close" size={14} /></button>
        </div>

        {list.length === 0 && !form && (
          <div style={{ margin: '14px 0', padding: '14px 16px', background: 'var(--inset)', border: '1px solid var(--inset-border)', borderRadius: 12, fontSize:16, color: 'var(--t3)', lineHeight: 1.6 }}>
            No standard shifts yet. Create presets like <b>Morning {span('09:00', '17:00')}</b> or <b>Evening {span('17:00', '23:00')}</b> {'\u2014'} they appear as one-tap chips when you add a shift.
          </div>
        )}

        {list.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 14 }}>
            {list.map(t => (
              <div key={t.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', background: 'var(--inset)', border: '1px solid var(--inset-border)', borderRadius: 10 }}>
                <span style={{ width: 9, height: 9, borderRadius: '50%', background: t.color || 'var(--t3)', flexShrink: 0 }} />
                <span style={{ fontWeight: 600, fontSize:17, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.name}</span>
                <span className="mono" style={{ fontSize:15, color: 'var(--t3)' }}>{span(t.start, t.finish)}</span>
                {t.sectionId && <span style={{ fontSize:15, color: 'var(--t4)' }}>{sections.find(s => s.id === t.sectionId)?.name || ''}</span>}
                <button className="btn btn-ghost btn-xs" onClick={() => setForm({ ...blank, ...t })}><Icon name="edit" size={12} /></button>
                <button className="btn btn-ghost btn-xs" style={{ color: 'var(--red)' }} onClick={() => setList(prev => prev.filter(x => x.id !== t.id))}><Icon name="close" size={12} /></button>
              </div>
            ))}
          </div>
        )}

        {form ? (
          <div style={{ marginTop: 14, padding: 14, border: '1px solid var(--bdr2)', borderRadius: 12 }}>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
              <div style={{ gridColumn: '1 / -1' }}><label style={labelStyle}>Name</label><input style={inputStyle} value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="e.g. Morning" autoFocus /></div>
              <div><label style={labelStyle}>Start</label><input type="time" style={inputStyle} value={form.start} onChange={e => setForm(f => ({ ...f, start: e.target.value }))} /></div>
              <div><label style={labelStyle}>Finish</label><input type="time" style={inputStyle} value={form.finish} onChange={e => setForm(f => ({ ...f, finish: e.target.value }))} /></div>
              <div><label style={labelStyle}>Break (mins)</label><input type="number" min="0" style={inputStyle} value={form.breakMins} onChange={e => setForm(f => ({ ...f, breakMins: e.target.value }))} /></div>
              <div><label style={labelStyle}>Section (optional)</label>
                <select style={inputStyle} value={form.sectionId} onChange={e => setForm(f => ({ ...f, sectionId: e.target.value }))}>
                  <option value="">— none —</option>
                  {sections.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                </select>
              </div>
              <div style={{ gridColumn: '1 / -1' }}><label style={labelStyle}>{activeWord('Colour')}</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  {TPL_COLOURS.map(c => (
                    <button key={c} onClick={() => setForm(f => ({ ...f, color: c }))}
                      style={{ width: 24, height: 24, borderRadius: '50%', background: c, border: form.color === c ? '2px solid var(--t1)' : '2px solid transparent', cursor: 'pointer' }} />
                  ))}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
              <button className="btn btn-ghost btn-sm" onClick={() => setForm(null)}>Cancel</button>
              <button className="btn btn-acc btn-sm" disabled={!form.name.trim()} onClick={upsert}><Icon name="check" size={13} /> {form.id ? 'Update' : 'Add'}</button>
            </div>
          </div>
        ) : (
          <button className="btn btn-ghost btn-sm" style={{ marginTop: 12 }} onClick={() => setForm({ ...blank })}><Icon name="plus" size={13} /> Add standard shift</button>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <button className="btn btn-ghost btn-sm" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="btn btn-acc btn-sm" disabled={saving || !!form} onClick={() => onSave(list)}>
            <Icon name="check" size={13} /> {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Copy shift modal ────────────────────────────────────────────────────────
// Duplicate an existing shift to another day and/or person. The copy lands as
// a DRAFT. Overlaps block; leave/availability warn but never block.
function CopyShiftModal({ source, staff, wk, shifts, otherShifts = [], timeOff, avail, onCopy, onClose, saving }) {
  const [staffId, setStaffId] = useState(source.staffId);
  const [dateIso, setDateIso] = useState(source.date);
  const target = staff.find(s => s.id === staffId);
  // 5.12.38: a shift at one of their other sites blocks the copy the same way.
  const clash = findClash(shifts, staffId, dateIso, source.start, source.finish) || otherSiteClash(otherShifts, staffId, dateIso, source.start, source.finish);
  const warnings = useMemo(() => clashWarnings({ staffName: target?.name, staffId, dateIso, timeOff, availability: avail, venue: getActiveCurrencyCode() }), [target, staffId, dateIso, timeOff, avail]);

  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 420 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>Copy shift</div>
            <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 2 }} className="mono">{span(source.start, source.finish)}{source.section ? ` · ${source.section}` : ''}</div>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><Icon name="close" size={14} /></button>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 14 }}>
          <div><label style={labelStyle}>To person</label>
            <select style={inputStyle} value={staffId} onChange={e => setStaffId(e.target.value)}>
              {staff.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div><label style={labelStyle}>To day</label>
            <select style={inputStyle} value={dateIso} onChange={e => setDateIso(e.target.value)}>
              {wk.days.map(d => <option key={d.iso} value={d.iso}>{d.label} {d.dom}</option>)}
            </select>
          </div>
        </div>
        {clash && (
          <div style={{ marginTop: 12, padding: '10px 12px', background: 'var(--red-d)', border: '1px solid var(--red-b)', borderRadius: 10, fontSize:16, color: 'var(--red)' }}>
            Clashes with their {span(clash.start, clash.finish)} shift that day {'\u2014'} pick another day or person.
          </div>
        )}
        <WarnBox warnings={warnings} />
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <button className="btn btn-ghost btn-sm" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="btn btn-acc btn-sm" disabled={saving || !!clash || !target} onClick={() => onCopy(target, dateIso)}>
            <Icon name="check" size={13} /> {saving ? 'Copying…' : warnings.length ? 'Copy anyway' : 'Copy shift'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Copy week modal ─────────────────────────────────────────────────────────
function CopyWeekModal({ wk, shiftCount, onCopy, onClose, saving }) {
  const [target, setTarget] = useState(addWeeks(wk.startIso, 1));
  const same = target.startIso === wk.startIso;
  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 420 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
          <div>
            <div style={{ fontSize: 16, fontWeight: 700 }}>Copy week</div>
            <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 2 }}>Copy all of <b>{weekRangeLabel(wk, activeCountry())}</b> to another week.</div>
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}><Icon name="close" size={14} /></button>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, marginTop: 16 }}>
          <button className="btn btn-ghost btn-sm" onClick={() => setTarget(addWeeks(target.startIso, -1))}><Icon name="chevron" size={14} style={{ transform: 'rotate(180deg)' }} /></button>
          <div style={{ minWidth: 150, textAlign: 'center', fontSize: 15, fontWeight: 700 }}>{weekRangeLabel(target, activeCountry())}</div>
          <button className="btn btn-ghost btn-sm" onClick={() => setTarget(addWeeks(target.startIso, 1))}><Icon name="chevron" size={14} /></button>
        </div>
        <div style={{ marginTop: 14, padding: '10px 12px', background: 'var(--inset)', border: '1px solid var(--inset-border)', borderRadius: 10, fontSize:15, color: 'var(--t2)', lineHeight: 1.6 }}>
          Copies <b>{shiftCount}</b> shift{shiftCount === 1 ? '' : 's'} as <b>drafts</b> — publish when ready. Shifts that would overlap an existing shift, or belong to someone who has left, are skipped. {activeWord('Holiday')} or availability clashes are flagged, not blocked.
        </div>
        {same && <div style={{ marginTop: 10, fontSize:15, color: 'var(--amber)' }}>Pick a different week.</div>}
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 18 }}>
          <button className="btn btn-ghost btn-sm" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="btn btn-acc btn-sm" disabled={saving || same || !shiftCount} onClick={() => onCopy(target)}>
            <Icon name="check" size={13} /> {saving ? 'Copying…' : 'Copy week'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── Main section ─────────────────────────────────────────────────────────────
// 5.12.355: add a food hall office site's rent (iso -> amount) onto a day map of actual sales.
function addRentDays(map, rentDays) {
  const out = { ...(map || {}) };
  for (const [iso, amount] of Object.entries(rentDays || {})) out[iso] = Math.round(((Number(out[iso]) || 0) + amount) * 100) / 100;
  return out;
}

export default function WfRota({ ctx, staff, roles, sections, settings, week, showToast, onSettingsSaved }) {
  const [wk, setWk] = useState(week);
  // 5.12.57: the rota week starts on the venue's work week day (Workforce settings, Work week starts),
  // Monday when it is not set, so a US venue whose week runs Sunday to Saturday sees that week.
  const startDow = workweekStartDow(settings?.settings);
  useEffect(() => { setWk(w => alignWeek(w, startDow)); }, [startDow]);
  const [shifts, setShifts] = useState([]);
  const [rotaChanges, setRotaChanges] = useState([]);   // 5.12.168: published rota changes not yet sent
  const [forecast, setForecast] = useState({});   // { iso: amount }
  const [forecastReasons, setForecastReasons] = useState({}); // v5.11.96 (Drop 3): { iso: { reason, editedByName } } from the Forecast screen
  const [actual, setActual] = useState({});        // { iso: amount }
  const [rentError, setRentError] = useState(null); // 5.12.355: the food hall rent could not be read
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);    // { staff, day, shift }
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);     // AI rota generation in progress
  const [aiReport, setAiReport] = useState(null);   // what the last build did: accepted, filled, rejected reasons, gaps
  const [openingHours, setOpeningHours] = useState(null);   // locations.opening_hours (rota rules)
  const [venueTz, setVenueTz] = useState(() => zoneOr(null)); // v5.11.101: the venue clock (has an open shift started yet); 5.12.57: never London for a venue elsewhere
  const [fdays, setFdays] = useState(undefined);    // 5.12.322: forecast_days for the week; null when it did not answer (before the SQL runs)
  const [history, setHistory] = useState({});       // { iso: net sales }: the AI forecast's history before 20270205a runs
  const [view, setView] = useState('staff');       // 'staff' | 'section'
  const [secs, setSecs] = useState(sections || []); // sections loaded fresh (Settings may have changed them)
  const [timesheets, setTimesheets] = useState([]); // for actual wage cost
  const [timeOff, setTimeOff] = useState([]);       // wf_time_off — approved leave drives warnings
  const [avail, setAvail] = useState([]);           // wf_availability — weekly pattern drives warnings
  const [tplOpen, setTplOpen] = useState(false);    // Standard shifts manager
  const [copying, setCopying] = useState(null);     // shift being duplicated
  // v5.5.970: scheduled future-dated rate changes — shifts on/after a change's
  // effective date stamp the NEW rate at publish (resolveRateOn).
  const [rateChanges, setRateChanges] = useState([]);
  const [copyWeekOpen, setCopyWeekOpen] = useState(false);
  const [swaps, setSwaps] = useState([]);              // v5.11.101: live claim and swap requests
  const [otherShifts, setOtherShifts] = useState([]);  // 5.12.38: their shifts at their other linked sites
  const [openEditing, setOpenEditing] = useState(null); // { shift } | { day } for the open shift editor
  const [deciding, setDeciding] = useState(null);       // request id being approved or declined

  const targetPct = settings?.labourTargetPct ?? 0.3;
  // Standard shifts (venue presets) live on wf_venue_settings.settings jsonb.
  const templates = settings?.settings?.shiftTemplates || [];

  // Opening hours feed the rota rules (a shift outside them is rejected).
  useEffect(() => {
    let alive = true;
    getLocationConfig(ctx.locationId).then(c => { if (alive) { setOpeningHours(c?.opening_hours || null); setVenueTz(c?.timezone || zoneOr(null)); } }).catch(() => {});
    return () => { alive = false; };
  }, [ctx.locationId]);
  // The AI forecast before 20270205a runs: worked out here from the same net sales the Forecast page uses
  // (5.12.322: never again from check totals with VAT, the figure that disagreed with the Forecast page).
  // Read only when forecast_days did not answer.
  useEffect(() => {
    if (!wk?.startIso || fdays !== null) return undefined;   // only when forecast_days did not answer
    let alive = true;
    stockApi.salesHistory(ctx.locationId, 84).then(h => { if (alive) setHistory(h?.error ? {} : historyFromRows(h?.data?.rows)); }).catch(() => { if (alive) setHistory({}); });
    return () => { alive = false; };
  }, [ctx.locationId, wk?.startIso, fdays]);
  const suggested = useMemo(() => (fdays ? aiSuggestions(fdays) : suggestForecast(history, (wk?.days || []).map(d => d.iso))), [fdays, history, wk]);
  // 5.12.322: the forecast of a day is the saved one (a saved 0 is a closed day), else the AI one, as every screen
  const fcOf = (iso) => (forecast[iso] != null && forecast[iso] !== '' ? Number(forecast[iso]) || 0 : suggested[iso]?.amount || 0);

  async function reload(w) {
    setLoading(true);
    try {
      const [sh, fc, ac, sc, ts, lv, av, rc, ob, sw, ls, fd, hallRent] = await Promise.all([
        wf.loadShifts(ctx.locationId, w.startIso, w.endIso),
        wf.loadForecast(ctx.locationId, w.startIso, w.endIso),
        wf.loadActualSales(ctx.locationId, w.startIso, w.endIso),
        wf.loadSections(ctx.locationId),
        wf.loadTimesheets(ctx.locationId, w.startIso, w.endIso),
        wf.loadTimeOff(ctx.locationId),
        wf.loadAvailability(ctx.locationId),
        wf.loadRateChanges(ctx.locationId),
        wf.loadOnboarding(ctx.locationId),
        wf.loadSwapRequests(ctx.locationId),
        wf.loadLinkedShifts(ctx.locationId, ctx.orgId, staff, w.startIso, w.endIso).catch(() => null),
        stockApi.forecastDays(ctx.locationId, w.startIso, w.endIso).catch(() => ({ error: true })),
        // 5.12.355: a food hall office site's takings are the kitchens' rent (its labour % is against it).
        wf.loadOfficeRentDays(ctx.locationId, w.startIso, w.endIso),
      ]);
      wf.loadRotaChanges(ctx.locationId, w.startIso).then(setRotaChanges).catch(() => setRotaChanges([]));
      setShifts(sh || []);
      setOtherShifts(ls ? mapLinkedShifts({ ...ls, hereStaff: staff }) : []);
      setForecast(fc || {});
      setForecastReasons(fc?.reasons || {});
      setFdays(fd && !fd.error ? fd.data : null);
      // The forecast days' actuals carry no rent (loadActualSales does): add it on that path only.
      setActual(fd && !fd.error ? addRentDays(actualByDay(fd.data), hallRent?.days) : (ac || {}));
      setRentError(hallRent?.error || ac?.rentError || null);
      if (sc) setSecs(sc);
      setTimesheets(ts || []);
      setTimeOff(lv || []);
      setAvail(av || []);
      setRateChanges(rc || []);
      // 5.12.168: a request whose shift was deleted before this existed (its shift_id emptied) is
      // closed and its people told, once, then it leaves the list.
      const orphans = (sw || []).filter(r => !r.shiftId);
      setSwaps((sw || []).filter(r => r.shiftId));
      if (orphans.length) wf.shiftRemoved(ctx.locationId, 'orphans').catch(e => console.warn('[rota] orphan requests:', e?.message));
      // Heal legacy label-keyed steps from meta evidence FIRST — the Onboarding
      // screen does this on load, and the gate must agree with what that screen
      // shows or a person displayed as "Completed" gets blocked here.
      setOnbCases((ob || []).map(c => normalizeCase(c, (staff || []).find(m => m.id === c.staffId))));
    } catch (e) {
      showToast(activeText('Could not load the [[rota]]: ') + e.message, 'error');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { reload(wk); /* eslint-disable-next-line */ }, [ctx.locationId, wk.startIso]);
  // 5.12.38: the staff list can arrive after the rota; their other site shifts follow it.
  const personKey = useMemo(() => (staff || []).map(x => x.personId || '').join(','), [staff]);
  useEffect(() => {
    let alive = true;
    wf.loadLinkedShifts(ctx.locationId, ctx.orgId, staff, wk.startIso, wk.endIso)
      .then(ls => { if (alive) setOtherShifts(ls ? mapLinkedShifts({ ...ls, hereStaff: staff }) : []); })
      .catch(() => {});
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.locationId, ctx.orgId, wk.startIso, personKey]);

  // staff grouped by their position's section (5.12.342: the site's own Sections, not fixed groups)
  const groups = useMemo(() => staffBySection(staff, roles.map || {}), [staff, roles]);

  // ALL shifts for a staff/day — a person can work multiple (split shifts),
  // and rendering only the first used to HIDE duplicates (e.g. repeated AI
  // builder runs) that still counted in wages and showed up in Timesheets.
  const shiftsFor = (staffId, iso) => shifts.filter(s => s.staffId === staffId && s.date === iso).sort((a, b) => (a.start || '').localeCompare(b.start || ''));

  // per-day SCHEDULED wage from shift computedCost
  const wageByIso = useMemo(() => {
    const m = {};
    wk.days.forEach(d => { m[d.iso] = 0; });
    shifts.forEach(s => { if (m[s.date] != null) m[s.date] += Number(s.computedCost || 0); });
    return m;
  }, [shifts, wk]);

  // 5.12.219 (HR feedback): headcount and hours per day, and the week, from the same shifts as the wage row.
  const isoDays = useMemo(() => wk.days.map(d => d.iso), [wk]);
  const totalsByIso = useMemo(() => dayTotals(shifts, isoDays), [shifts, isoDays]);
  const weekTot = useMemo(() => weekTotals(shifts, isoDays), [shifts, isoDays]);
  const personWeekFor = useCallback((staffId) => personWeek(shifts, staffId, isoDays), [shifts, isoDays]);

  // per-day ACTUAL wage from timesheets (pay_amount, else actual_hours × rate), by clock-in date
  const actualWageByIso = useMemo(() => {
    const m = {}; wk.days.forEach(d => { m[d.iso] = 0; });
    (timesheets || []).forEach(t => {
      // LOCAL date of the clock-in — toISOString() is UTC and shifts evening
      // clock-ins across midnight depending on the device timezone.
      const iso = t.clockIn ? ymd(new Date(t.clockIn)) : null;
      if (iso == null || m[iso] == null) return;
      const pay = t.payAmount != null ? Number(t.payAmount) : Number(t.actualHours || 0) * Number(t.effectiveRate || 0);
      m[iso] += pay + (Number(t.overtimePremium) || 0);   // 5.12.38: + the US overtime premium, as every report
    });
    return m;
  }, [timesheets, wk]);

  // no_show is NOT a draft: without this filter, "Publish all" would quietly
  // resurrect every no-show back into a published shift.
  const draftIds = useMemo(() => shifts.filter(s => s.status !== 'published' && s.status !== 'no_show').map(s => s.id), [shifts]);
  const staffById = useMemo(() => Object.fromEntries((staff || []).map(s => [s.id, s])), [staff]);
  const [onbCases, setOnbCases] = useState([]);

  // ── The onboarding gate (Peter, 6 Aug): someone whose onboarding is OPEN
  // cannot be put on a shift. People with NO case at all (added before
  // onboarding existed) stay schedulable — otherwise the existing roster
  // would lock up. Returns null when clear, or the human reason when gated.
  const onboardingBlock = useCallback((staffId) => {
    const member = staffById[staffId];
    const c = (onbCases || []).filter(x => x.staffId === staffId)
      .sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')))[0];
    if (!c || caseDone(c, member)) return null;
    const missing = missingSteps(c, member);
    return `${member?.name || 'They'} can't be scheduled yet — onboarding isn't finished (${missing.join(', ') || 'steps outstanding'}). Complete it in Workforce → Onboarding.`;
  }, [onbCases, staffById]);
  // Same resolved venue break policy the Timesheets screen uses, so a new rota
  // shift and a new manual timesheet can no longer disagree about the default.
  const breakPolicy = useMemo(() => venueBreakPolicy(settings?.settings, activeCountry()), [settings?.settings]);

  // Time-off / availability warnings for a given person on a given day. Passed
  // to ShiftModal as a callback so it re-runs when the modal's own person picker
  // changes (the section grid opens the modal before anyone is chosen).
  // 5.12.38: plus their hours at their other sites this week, and the overtime that makes (US, over 40).
  const overtimeWeekly = activeRegionPack()?.overtimeWeeklyHours || null;
  const weekLineFor = useCallback(
    (person) => weekHoursLine({ name: person.name, staffId: person.id, hereShifts: shifts, otherShifts, weekly: overtimeWeekly, fromIso: wk?.startIso, toIso: wk?.endIso }),
    [shifts, otherShifts, overtimeWeekly, wk?.startIso, wk?.endIso],
  );
  const warningsFor = useCallback(
    (person, day) => {
      const out = clashWarnings({ staffName: person.name, staffId: person.id, dateIso: day.iso, timeOff, availability: avail, venue: getActiveCurrencyCode() });
      const line = weekLineFor(person);
      return line ? [...out, line] : out;
    },
    [timeOff, avail, weekLineFor],
  );

  // ── Section view: every shift MUST land in a row ──────────────────────────
  // v5.5.992 — the section grid filtered on `shift.sectionId === section.id`, so
  // any shift with no section assigned (which is most of them) was silently
  // dropped. A week showing 12 shifts under "By staff" showed 3 under
  // "By section". The two views also group by different things entirely: By
  // staff groups by the person's POSITION's section (5.12.342), By section groups by the shift's own section.
  //
  // Resolution order for a shift: its explicit section → a section whose NAME
  // matches the person's position's section → Unassigned.
  // The Unassigned row is what makes the drop impossible rather than unlikely.
  // The person's role-group display name ('Kitchen', 'Floor'), which is what the
  // By-staff view groups on. Bridging the two models is the whole fix.
  const groupNameOf = useCallback((sh) => {
    return roles?.map?.[sh.roleKey || staffById[sh.staffId]?.role]?.sectionName || null;
  }, [roles, staffById]);

  // Bucketed once, so the cells and the footer total read the SAME map and can
  // never disagree. Logic + the "nothing is dropped" invariant are unit-tested
  // in src/staff/rotaSections.test.js.
  // The person's OWN sections (wf_staff.section_ids). "Jane works Runner", so
  // her shifts with no section of their own belong under Runner.
  const staffSectionsOf = useCallback(
    (sh) => staffById[sh.staffId]?.sectionIds || [],
    [staffById],
  );
  const { map: sectionGrid, unassigned: unassignedCount } = useMemo(
    () => bucketShiftsBySection(shifts, secs, groupNameOf, staffSectionsOf),
    [shifts, secs, groupNameOf, staffSectionsOf],
  );

  // Who can be added to a section on a given day, already-scheduled people last
  // and marked, so you can still add a split shift but won't pick them by accident.
  const staffOptionsFor = useCallback((dayIso) => {
    const onDay = new Set(shifts.filter(s => s.date === dayIso).map(s => s.staffId));
    return (staff || [])
      .map(p => ({ ...p, busy: onDay.has(p.id), gated: !!onboardingBlock(p.id) }))
      .sort((a, b) => (a.busy === b.busy ? a.name.localeCompare(b.name) : a.busy ? 1 : -1));
  }, [staff, shifts, onboardingBlock]);

  // v5.11.101: the planned cost carries the venue's pay premiums (weekend, public holiday, night),
  // by the same rule payroll pays them. With no premiums set (every venue today) it adds 0.
  const premiumOn = (shiftLike, rate, source, role) => plannedPremium(shiftLike, rate, settings?.premiums || {},
    { country: activeCountry(), eligible: role ? role.premiumEligible !== false : true, hourly: source !== 'salaried' }).pay;

  // ── open shifts and swaps (v5.11.101) ───────────────────────────────────
  const openShifts = useMemo(() => shifts.filter(s => !s.staffId).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)), [shifts]);
  const shiftsById = useMemo(() => { const m = {}; shifts.forEach(s => { m[s.id] = s; }); return m; }, [shifts]);

  async function saveOpenShift(payload) {
    const existing = openEditing?.shift || null;
    const role = roles.map[payload.roleKey];
    const { rate, source } = resolveRate(null, role);
    const hours = Math.max(0, hoursOf(payload.start, payload.finish) - payload.breakMins / 60);
    const shiftLike = { date: payload.date, start: payload.start, finish: payload.finish, breakMins: payload.breakMins };
    const next = {
      ...(existing || {}),
      id: existing?.id || 'tmp-' + Date.now(),
      staffId: null, roleKey: payload.roleKey, date: payload.date,
      start: payload.start, finish: payload.finish, breakMins: payload.breakMins,
      sectionId: payload.sectionId || null, section: payload.section,
      status: existing?.status || 'draft', note: existing?.note || '',
      effectiveRate: rate, rateSource: source,
      computedHours: Math.round(hours * 100) / 100,
      computedCost: Math.round((hours * rate + premiumOn(shiftLike, rate, source, role)) * 100) / 100,
    };
    setSaving(true);
    try {
      const saved = await wf.saveShift(next, ctx.locationId, ctx.orgId);
      setShifts(prev => [...prev.filter(x => x.id !== next.id), saved]);
      setOpenEditing(null);
      showToast(existing ? 'Open shift saved' : activeText('Open shift added as a draft. Publish the [[rota]] to put it up for grabs'), 'success');
    } catch (e) {
      showToast('Save failed: ' + e.message, 'error');
      reload(wk);
    } finally { setSaving(false); }
  }

  // 5.12.177 (Mozz feedback, 30 Nov 2026): what each person who asked for an open shift would cost on
  // it, by the rota's own rule (their rate on the shift's date, the shift's position, pay premiums).
  const priceOf = (staffId, sh) => {
    const s = staffById[staffId];
    if (!s || !sh) return null;
    const role = roles.map[sh.roleKey || s.role];
    const { rate, source } = resolveRateOn(s, role, sh.date, rateChanges);
    const hours = Math.max(0, hoursOf(sh.start, sh.finish) - (Number(sh.breakMins) || 0) / 60);
    const shiftLike = { date: sh.date, start: sh.start, finish: sh.finish, breakMins: sh.breakMins };
    return { rate: Number(rate) || 0, cost: Math.round((hours * (Number(rate) || 0) + premiumOn(shiftLike, rate, source, role)) * 100) / 100 };
  };

  async function decide(req, decision) {
    setDeciding(req.id);
    try {
      const res = await wf.decideSwap(ctx.locationId, req.id, decision);
      const others = Number(res?.notPicked) || 0;
      showToast(decision !== 'approved' ? activeText('Declined. Nothing changed on the [[rota]]')
        : others ? `Picked. ${staffById[req.toStaffId]?.name || 'Your pick'} is on the shift. ${others === 1 ? 'The other person was' : `The other ${others} people were`} told they did not get it`
        : activeText('Approved. The [[rota]] is updated and both people are told'), 'success');
    } catch (e) {
      showToast(e.message || 'Could not save that decision', 'error');
    } finally {
      setDeciding(null);
      reload(wk);
    }
  }

  /** Tell everyone who could take each newly published open shift (the same rules as the claim). */
  async function textOpenShifts(ids, country = activeCountry()) {
    const fresh = shifts.filter(s => ids.includes(s.id) && !s.staffId);
    if (!fresh.length) return { told: 0, queued: 0, refused: [] };
    // The VENUE's clock, never the browser's: a manager in California publishing a Leeds rota.
    // 5.12.57: the zone read now if it had not loaded yet; with none at all, nobody is texted a wrong start.
    const venueTzNow = venueTz || (await getLocationConfig(ctx.locationId).catch(() => null))?.timezone;
    if (!venueTzNow) return { told: 0, queued: 0, refused: [] };
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: venueTzNow, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date()).map(x => [x.type, x.value]));
    const todayIso = `${parts.year}-${parts.month}-${parts.day}`, nowMin = Number(parts.hour) * 60 + Number(parts.minute);
    const people = (staff || []).map(p => ({ id: p.id, name: p.name, mobile: p.mobile, status: p.status || 'active', roleKey: p.role, locationId: ctx.locationId }));
    // 5.12.357: through the server's one rule (app alert first, a text now when the shift is within 24
    // hours, else the 6pm text); it was a text to each person straight from here.
    const items = [];
    for (const sh of fresh) {
      const shift = { ...sh, staffId: null, locationId: ctx.locationId, status: 'published' };
      const msg = textOpenShift(ctx.locName || '', shift, country);
      const can = eligibleStaff(shift, people).filter(p => !claimProblem({
        shift, claimer: p, request: null, theirShifts: shifts.filter(x => x.staffId === p.id), leave: timeOff.filter(l => l.staffId === p.id),
        availability: availabilityInEffect(availabilityRowsOf(avail, p.id), shift.date), settings: settings?.settings || {}, todayIso, nowMin, country,
        // The rota's own onboarding gate: someone it will not schedule is not texted an open shift.
        onboardingOpen: onboardingBlock(p.id) ? 1 : 0,
      }));
      for (const p of can) items.push({ staffId: p.id, message: msg, shift: { date: sh.date, start: sh.start }, kind: 'open', topic: `open:${sh.id}`, shiftId: sh.id });
    }
    if (!items.length) return { told: 0, queued: 0, refused: [] };
    return wf.notifyStaffShifts(ctx.locationId, items);
  }

  // ── handlers ────────────────────────────────────────────────────────────
  async function saveShift(payload) {
    const { day, shift } = editing;
    // The person comes from the row you clicked, or from the modal's picker when
    // you started from a SECTION cell and only the day + section were known.
    const s = editing.staff || staff.find(x => x.id === payload.staffId);
    if (!s) { showToast('Pick who is working this shift', 'error'); return; }
    const gate = onboardingBlock(s.id);
    if (gate) { showToast(gate, 'error'); return; }
    // No clashing shifts: a person can work split shifts, but the times must
    // not overlap an existing shift that day (editing a shift ignores itself).
    const clash = findClash(shifts, s.id, day.iso, payload.start, payload.finish, shift?.id);
    if (clash) {
      showToast(`Clashes with their ${span(clash.start, clash.finish)} shift on ${day.label} \u2014 change the times, or edit that shift instead`, 'error');
      return;
    }
    // 5.12.38: nor a shift at one of their other sites.
    const away = otherSiteClash(otherShifts, s.id, day.iso, payload.start, payload.finish);
    if (away) { showToast(otherSiteClashWords(away, day.label, activeCountry()), 'error'); return; }
    const role = roles.map[s.role];
    const { rate, source } = resolveRateOn(s, role, day.iso, rateChanges);
    const hours = Math.max(0, hoursOf(payload.start, payload.finish) - payload.breakMins / 60);
    const next = {
      ...(shift || {}),
      id: shift?.id || 'tmp-' + Date.now(),
      staffId: s.id, roleKey: s.role, date: day.iso,
      start: payload.start, finish: payload.finish, breakMins: payload.breakMins,
      sectionId: payload.sectionId, section: payload.section,
      status: shift?.status || 'draft', note: shift?.note || '',
      effectiveRate: rate, rateSource: source,
      computedHours: Math.round(hours * 100) / 100,
      computedCost: Math.round((hours * rate + premiumOn({ date: day.iso, start: payload.start, finish: payload.finish, breakMins: payload.breakMins }, rate, source, role)) * 100) / 100,
    };
    setShifts(prev => { const o = prev.filter(x => x.id !== next.id); return [...o, next]; });
    setSaving(true);
    try {
      const saved = await wf.saveShift(next, ctx.locationId, ctx.orgId);
      setShifts(prev => prev.map(x => x.id === next.id ? saved : x));
      setEditing(null);
      // 5.12.168: a change to a PUBLISHED shift is kept until the next publish, which tells the
      // people on it (Mozz feedback: a shift changed after the rota went out told nobody).
      const live = shift && shift.status === 'published' && !String(shift.id).startsWith('tmp-');
      const moved = live && ['staffId', 'date', 'start', 'finish', 'breakMins', 'section'].some(k => (shift[k] ?? null) !== (next[k] ?? null));
      if (moved) await noteRotaChange({ kind: 'edited', shiftId: shift.id, staffId: next.staffId || null, prevStaffId: shift.staffId || null,
        before: { date: shift.date, start: shift.start, finish: shift.finish, section: shift.section || null },
        now: { date: next.date, start: next.start, finish: next.finish, section: next.section || null } });
      showToast(moved ? 'Shift saved. Press Publish to tell the team about the change.' : 'Shift saved', 'success');
    } catch (e) {
      showToast('Save failed: ' + e.message, 'error');
      reload(wk);
    } finally { setSaving(false); }
  }

  async function markNoShow(shift) {
    const on = shift.status !== 'no_show';
    if (on && !confirm(`Mark this shift as a NO SHOW?\n\nIt drops out of tip allocation and the staff portal, and is reported under no-shows. You can undo it from the same place.`)) return;
    try {
      await wf.setShiftStatus(shift.id, on ? 'no_show' : 'published');
      setShifts(prev => prev.map(x => x.id === shift.id ? { ...x, status: on ? 'no_show' : 'published' } : x));
      setEditing(null);
      showToast(on ? 'Marked as no-show' : 'Shift restored to published', 'success');
    } catch (e) { showToast(e.message || 'Could not update the shift', 'error'); }
  }

  // 5.12.168: one change to the published rota, kept (wf_audit) until the next publish sends it.
  async function noteRotaChange(change) {
    await wf.logAudit({ action: 'rota.change', entity: 'wf_shifts', entityId: wk.startIso, reason: `Rota changed after publishing (${change.kind})`, after: change }, ctx.locationId, ctx.orgId);
    setRotaChanges(prev => [...prev, change]);
  }

  async function removeShift(shift) {
    setShifts(prev => prev.filter(x => x.id !== shift.id));
    setEditing(null);
    try {
      // 5.12.168 (Mozz feedback): someone who asked for this shift is told it is gone and their
      // request is closed, BEFORE the delete (the delete empties the request's link to the shift).
      if ((swaps || []).some(r => r.shiftId === shift.id)) {
        try { await wf.shiftRemoved(ctx.locationId, shift.id, { date: shift.date, start: shift.start, finish: shift.finish }); }
        catch (e) { console.warn('[rota] shift.removed:', e?.message); }
      }
      await wf.deleteShift(shift.id);
      if (shift.status === 'published' && shift.staffId) {
        await noteRotaChange({ kind: 'removed', shiftId: shift.id, staffId: shift.staffId, prevStaffId: shift.staffId,
          before: { date: shift.date, start: shift.start, finish: shift.finish, section: shift.section || null }, now: null });
        showToast('Shift removed. Press Publish to tell them.', 'info');
        return;
      }
      showToast('Shift removed', 'info');
    } catch (e) {
      showToast('Delete failed: ' + e.message, 'error');
      reload(wk);
    }
  }

  // Persist the standard-shift presets onto wf_venue_settings.settings jsonb
  // (whole settings row is upserted — pass the full current settings through).
  async function saveTemplates(list) {
    setSaving(true);
    try {
      const saved = await wf.saveSettings({ ...settings, settings: { ...(settings?.settings || {}), shiftTemplates: list } }, ctx.locationId, ctx.orgId);
      onSettingsSaved?.(saved);
      setTplOpen(false);
      showToast('Standard shifts saved', 'success');
    } catch (e) {
      showToast('Could not save standard shifts: ' + e.message, 'error');
    } finally { setSaving(false); }
  }

  // Duplicate one shift to another day and/or person — lands as a DRAFT with
  // the rate re-snapshotted for the target person (never carried across).
  async function copyShift(target, dateIso) {
    const gate = onboardingBlock(target.id);
    if (gate) { showToast(gate, 'error'); return; }
    const away = otherSiteClash(otherShifts, target.id, dateIso, copying.start, copying.finish);
    if (away) { showToast(otherSiteClashWords(away, undefined, activeCountry()), 'error'); return; }
    const src = copying;
    const role = roles.map[target.role];
    const { rate, source } = resolveRateOn(target, role, dateIso, rateChanges);
    const hours = Math.max(0, hoursOf(src.start, src.finish) - (src.breakMins || 0) / 60);
    const next = {
      id: 'tmp-' + Date.now(),
      staffId: target.id, roleKey: target.role, date: dateIso,
      start: src.start, finish: src.finish, breakMins: src.breakMins || 0,
      sectionId: src.sectionId || null, section: src.section || null,
      status: 'draft', note: '',
      effectiveRate: rate, rateSource: source,
      computedHours: Math.round(hours * 100) / 100,
      computedCost: Math.round((hours * rate + premiumOn({ date: dateIso, start: src.start, finish: src.finish, breakMins: src.breakMins || 0 }, rate, source, role)) * 100) / 100,
    };
    setSaving(true);
    try {
      const saved = await wf.saveShift(next, ctx.locationId, ctx.orgId);
      setShifts(prev => [...prev, saved]);
      setCopying(null);
      showToast('Shift copied — drafted, publish when ready', 'success');
    } catch (e) {
      showToast('Copy failed: ' + e.message, 'error');
    } finally { setSaving(false); }
  }

  // Copy the whole week's shifts to another week as DRAFTS. Skips leavers
  // (no longer in the staff list) and shifts that would overlap; leave/
  // availability clashes are placed but counted in the results toast.
  async function copyWeek(target) {
    setSaving(true);
    try {
      const [existing, linked] = await Promise.all([
        wf.loadShifts(ctx.locationId, target.startIso, target.endIso),
        wf.loadLinkedShifts(ctx.locationId, ctx.orgId, staff, target.startIso, target.endIso).catch(() => null),
      ]);
      // 5.12.38: their shifts at their other sites that week block a copy that overlaps one.
      const working = [...(existing || []), ...(linked ? mapLinkedShifts({ ...linked, hereStaff: staff }) : [])];
      const staffById = Object.fromEntries(staff.map(s => [s.id, s]));
      const toInsert = [];
      let skipped = 0, warned = 0;
      for (const s of shifts) {
        const idx = wk.days.findIndex(d => d.iso === s.date);
        // v5.11.101: an open shift copies as an open draft (nobody on it, same position and cost).
        if (idx >= 0 && !s.staffId) {
          const oRole = roles.map[s.roleKey];
          const { rate: oRate, source: oSource } = resolveRate(null, oRole);
          const oHours = Math.max(0, hoursOf(s.start, s.finish) - (s.breakMins || 0) / 60);
          const oDate = target.days[idx].iso;
          const copy = { staffId: null, roleKey: s.roleKey || null, date: oDate, start: s.start, finish: s.finish, breakMins: s.breakMins || 0,
            sectionId: s.sectionId || null, section: s.section || null, status: 'draft', effectiveRate: oRate, rateSource: oSource,
            computedHours: Math.round(oHours * 100) / 100,
            computedCost: Math.round((oHours * oRate + premiumOn({ date: oDate, start: s.start, finish: s.finish, breakMins: s.breakMins || 0 }, oRate, oSource, oRole)) * 100) / 100 };
          working.push(copy); toInsert.push(copy);
          continue;
        }
        const person = staffById[s.staffId];
        if (idx < 0 || !person) { skipped++; continue; }             // leaver / out of week
        if (onboardingBlock(s.staffId)) { skipped++; continue; }     // onboarding gate
        const dateIso = target.days[idx].iso;
        if (findClash(working, s.staffId, dateIso, s.start, s.finish)) { skipped++; continue; }
        if (clashWarnings({ staffName: person.name, staffId: s.staffId, dateIso, timeOff, availability: avail, venue: getActiveCurrencyCode() }).length) warned++;
        const role = roles.map[person.role];
        const { rate, source } = resolveRateOn(person, role, dateIso, rateChanges);
        const hours = Math.max(0, hoursOf(s.start, s.finish) - (s.breakMins || 0) / 60);
        const copy = {
          staffId: s.staffId, roleKey: person.role, date: dateIso,
          start: s.start, finish: s.finish, breakMins: s.breakMins || 0,
          sectionId: s.sectionId || null, section: s.section || null, status: 'draft',
          effectiveRate: rate, rateSource: source,
          computedHours: Math.round(hours * 100) / 100,
          computedCost: Math.round((hours * rate + premiumOn({ date: dateIso, start: s.start, finish: s.finish, breakMins: s.breakMins || 0 }, rate, source, role)) * 100) / 100,
        };
        working.push(copy);
        toInsert.push(copy);
      }
      let added = 0;
      if (toInsert.length) {
        const saved = await wf.saveShiftsBulk(toInsert, ctx.locationId, ctx.orgId);
        added = saved.length;
        await wf.logAudit({ action: 'rota.copy_week', entity: 'wf_shifts', entityId: target.startIso, reason: `Copied ${added} shift(s) from ${weekRangeLabel(wk)} to ${weekRangeLabel(target)}`, after: { from: wk.startIso, to: target.startIso, count: added } }, ctx.locationId, ctx.orgId);
      }
      setCopyWeekOpen(false);
      const bits = [`${added} shift${added === 1 ? '' : 's'} copied as drafts`];
      if (warned) bits.push(`${warned} with warnings`);
      if (skipped) bits.push(`${skipped} skipped`);
      showToast(bits.join(' · '), added ? 'success' : 'info');
      if (added) setWk(target); // jump to the target week to review the drafts
    } catch (e) {
      showToast('Copy week failed: ' + e.message, 'error');
    } finally { setSaving(false); }
  }

  async function saveForecastCell(iso, raw) {
    const amt = Number(raw);
    if (!Number.isFinite(amt)) return;
    const prevAmt = forecast[iso];
    setForecast(prev => ({ ...prev, [iso]: amt }));
    try {
      await wf.saveForecast(iso, amt, ctx.locationId, ctx.orgId);
    } catch (e) {
      // Put the old figure back immediately — the labour % rows read off this
      // map, so a rejected forecast would keep showing a (reassuring) wrong %.
      setForecast(prev => ({ ...prev, [iso]: prevAmt }));
      showToast('Forecast not saved: ' + e.message, 'error');
      reload(wk);
    }
  }

  async function publish() {
    if (!draftIds.length && !rotaChanges.length) { showToast('No draft shifts or changes to publish', 'info'); return; }
    const country = activeCountry();   // read once, before anything is sent: every text and email below is this site's
    setPublishing(true);
    if (draftIds.length) {
    // PHASE 1 — the server-side publish, on its own, and it THROWS now.
    // Everything below it (audit row, local "published" flags, staff SMS AND
    // email) is downstream of the write actually landing: publishShifts used to
    // only console.warn, so staff were told about a rota the database had
    // rejected and the audit trail claimed it was live.
    try {
      await wf.publishShifts(draftIds);
    } catch (e) {
      showToast('Publish failed — nothing was published and no-one was notified: ' + e.message, 'error');
      reload(wk);          // back to server truth; the shifts stay drafts
      setPublishing(false);
      return;
    }
    }
    // PHASE 2 — the rota IS live from here on.
    const changes = rotaChanges;
    try {
      setShifts(prev => prev.map(s => draftIds.includes(s.id) ? { ...s, status: 'published' } : s));
      if (draftIds.length) await wf.logAudit({ action: 'rota.publish', entity: 'wf_shifts', entityId: wk.startIso, reason: `Published ${draftIds.length} shift(s) for ${weekRangeLabel(wk)}`, after: { ids: draftIds, week: wk.startIso } }, ctx.locationId, ctx.orgId);

      // Notify each affected staff member of their week's shifts — by SMS AND
      // email (whichever contact details are on file), so no-one is missed.
      // Open shifts (nobody on them) are texted to who could take them, below.
      const affected = new Set(shifts.filter(s => draftIds.includes(s.id) && s.staffId).map(s => s.staffId));
      // 5.12.168: and everyone a change since the last publish touched (a moved, changed or removed shift).
      const changedFor = new Set();
      for (const c of changes) for (const id of [c.staffId, c.prevStaffId]) if (id) { affected.add(id); changedFor.add(id); }
      const published = shifts.map(s => draftIds.includes(s.id) ? { ...s, status: 'published' } : s).filter(s => s.status === 'published');
      const dayLabel = iso => new Date(iso + 'T00:00:00').toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }); // batch 8 ok: the UK words; a US venue reads shiftWords(x, 'US') below
      // 5.12.57: a US venue's rota reads its own way: "Tue Nov 3, 5:00pm to 11:00pm" and "the week of Nov 3 to 9"
      const us = country === 'US';
      const weekWords = us ? `the week of ${weekRangeLabel(wk, country)}` : `w/c ${weekRangeLabel(wk)}`;
      const nameOf = id => (staff.find(s => s.id === id) || {});
      // Notify everyone IN PARALLEL — this used to await one SMS/email at a
      // time, so a 20-person publish took 20× a single send's latency.
      let notified = 0, noContact = 0, failed = 0;
      // 5.12.357: the texts go through the server's one rule (app alert first, a text now when their
      // next shift is within 24 hours, else one text at 6pm with everything); emails go from here as before.
      const smsItems = [];
      const emailed = new Set(), reachable = new Set();
      // The site's today, never the browser's (a manager in California publishing a Leeds rota).
      const todayIso = venueTz ? new Intl.DateTimeFormat('en-CA', { timeZone: venueTz }).format(new Date()) : new Date().toISOString().slice(0, 10);
      await Promise.all([...affected].map(async (sid) => {
        const member = nameOf(sid);
        // 5.12.168: never a person on hold (only leavers were left out before).
        if (member.status === 'onHold') return;
        const mine = published.filter(x => x.staffId === sid).sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
        const lineOf = x => `${us ? shiftWords(x, country) : `${dayLabel(x.date)} ${span(x.start, x.finish)}`}${x.section ? ` (${x.section})` : ''}`;
        // Shifts taken off this person since the last publish (removed, or given to someone else).
        const gone = changes.filter(c => c.before && ((c.kind === 'removed' && c.staffId === sid) || (c.kind === 'edited' && c.prevStaffId === sid && c.staffId !== sid))).map(c => lineOf(c.before));
        if (!mine.length && !gone.length) return;
        const first = (member.name || 'there').split(' ')[0];
        const lines = mine.map(lineOf);
        const changed = changedFor.has(sid);
        const head = changed ? venueText(`Hi ${first}, your [[rota]] for ${weekWords} has changed:`, { country }) : venueText(`Hi ${first}, your [[rota]] for ${weekWords}:`, { country });
        const body = lines.length ? lines.join('\n') : 'You have no shifts this week.';
        const smsMsg = `${head}\n${body}${gone.length ? `\nNo longer working:\n${gone.join('\n')}` : ''}`;
        const emailHtml = `<div style="font-family:system-ui,sans-serif;max-width:560px"><p>Hi ${first},</p><p>${changed ? venueText('Your [[rota]] has changed. Your', { country }) : 'Your'} shifts for the ${us ? 'week of' : 'week commencing'} <strong>${weekRangeLabel(wk, country)}</strong>${ctx.locName ? ` at ${ctx.locName}` : ''}:</p>${lines.length ? `<ul>${lines.map(l => `<li>${l}</li>`).join('')}</ul>` : '<p>You have no shifts this week.</p>'}${gone.length ? `<p>No longer working:</p><ul>${gone.map(l => `<li>${l}</li>`).join('')}</ul>` : ''}<p>See you then!</p></div>`;
        // The one that counts for "now or 6pm": their soonest shift still to come in this list (else the first).
        const when = [...mine, ...changes.filter(c => c.before && ((c.kind === 'removed' && c.staffId === sid) || (c.kind === 'edited' && c.prevStaffId === sid && c.staffId !== sid))).map(c => c.before)]
          .filter(x => x?.date).sort((a, b) => (a.date + (a.start || '')).localeCompare(b.date + (b.start || '')));
        const soonest = when.find(x => x.date >= todayIso) || when[0] || { date: wk.startIso, start: '00:00' };
        smsItems.push({ staffId: sid, message: smsMsg, shift: { date: soonest.date, start: soonest.start || '00:00' }, topic: `week:${wk.startIso}`, ref: wk.startIso });
        reachable.add(sid);
        if (member.email) {
          try { await wf.sendEmail(member.email, us ? venueText(`Your [[rota]] for ${weekWords}`, { country }) : `Your rota — w/c ${weekRangeLabel(wk)}`, emailHtml, ctx.locationId); emailed.add(sid); } catch { /* counted below */ }
        }
      }));
      let told = { toldIds: [], queued: 0, refused: [] };
      try { told = await wf.notifyStaffShifts(ctx.locationId, smsItems); } catch (e) { console.warn('[rota] staff texts:', e?.message); }
      const toldSet = new Set(told.toldIds || []);
      for (const sid of reachable) {
        const member = nameOf(sid);
        if (toldSet.has(sid) || emailed.has(sid)) notified++;
        else if (!member.mobile && !member.email) noContact++;
        else failed++;
      }
      // US staff not texted (texts not turned on, or they replied STOP): named with why, and still emailed.
      const refused = (told.refused || []).filter(x => x && x.name);
      // v5.11.101: newly published open shifts go to everyone who could take them.
      let openTexts = 0, openLater = 0;
      try { const o = await textOpenShifts(draftIds, country); openTexts = Number(o?.told) || 0; openLater = Number(o?.queued) || 0; } catch (e) { console.warn('[rota] open shift texts:', e?.message); }
      // 5.12.168: the changes are sent: start the next list.
      if (changes.length) {
        await wf.logAudit({ action: 'rota.changes_sent', entity: 'wf_shifts', entityId: wk.startIso, reason: `Sent ${changes.length} rota change(s) for ${weekRangeLabel(wk)}`, after: { count: changes.length } }, ctx.locationId, ctx.orgId);
        setRotaChanges([]);
      }
      const bits = [];
      if (notified) bits.push(`notified ${notified}`);
      if (openTexts) bits.push(`open shifts shared with ${openTexts}`);
      // Already counted above (notified, shared with): this says how many of those texts go at 6pm.
      const later = (Number(told.queued) || 0) + openLater;
      if (later) bits.push(`${later} of these by text at 6pm`);
      if (failed) bits.push(`${failed} failed`);
      if (noContact) bits.push(`${noContact} no contact details`);
      const tail = bits.length ? ` · ${bits.join(', ')}` : '';
      const notTexted = notTextedWords(refused);
      const what = [draftIds.length ? `${draftIds.length} shift${draftIds.length === 1 ? '' : 's'}` : '', changes.length ? `${changes.length} change${changes.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
      showToast(`Published ${what}${tail}` + (notTexted ? `. ${notTexted}` : ''), 'success');
    } catch (e) {
      // The shifts ARE published (phase 1 succeeded) — only the notifications
      // fell over, so don't tell the operator the publish failed.
      showToast(activeText('[[Rota]] published, but notifying the team failed: ') + e.message, 'error');
      reload(wk);
    } finally { setPublishing(false); }
  }

  // ── AI rota builder: availability + forecast + target % → draft shifts ──────
  async function buildWithAI() {
    if (!staff.length) return;
    setAiBusy(true);
    try {
      const rules = { ...DEFAULT_RULES, ...(settings?.settings?.rotaRules || {}) };
      const dates = wk.days.map(d => d.iso);
      const secName = (id) => (secs || []).find(x => x.id === id)?.name || null;
      const staffInfo = staff.filter(s => !onboardingBlock(s.id)).map(s => {
        const role = roles.map[s.role] || {};
        // AI generation plans the VISIBLE week, so cost with that week's rates
        const { rate } = resolveRateOn(s, role, wk?.days?.[0]?.iso, rateChanges);
        // 5.12.61: the pattern in effect for the week being built.
        const av = availabilityInEffect(availabilityRowsOf(avail, s.id), wk?.days?.[0]?.iso);
        return {
          staffId: s.id, name: s.name, position: role.lbl || s.role, section: role.sectionName || null,
          rate: Math.round((rate || 0) * 100) / 100, maxWeeklyHours: s.weeklyHoursTarget || s.contractedWeek || null,
          availability: av?.perDay?.length ? av.perDay : 'flexible',
          approvedLeave: (timeOff || []).filter(l => l.staffId === s.id && l.status === 'approved' && l.endDate >= wk.startIso && l.startDate <= wk.endIso).map(l => ({ from: l.startDate, to: l.endDate })),
        };
      });
      const tpls = templates.map(t => ({ name: t.name, start: t.start, finish: t.finish, breakMins: Number(t.breakMins) || 0, section: secName(t.sectionId) }));
      // 5.12.38: their shifts at their other sites count for overlap, rest, days in a row and weekly
      // hours, never as cover here (their section is "(at Daybreak)", which no section here is called).
      const existing = [...shifts.map(x => ({ staffId: x.staffId, date: x.date, start: x.start, finish: x.finish, breakMins: x.breakMins || 0, section: x.section || secName(x.sectionId) })), ...asRuleShifts(otherShifts)];
      const sectionReq = (secs || []).map(sec => ({ name: sec.name, minCoverage: sec.minCoverage }));
      const hhmm = (m) => `${String(Math.floor((m % 1440) / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      const days = wk.days.map(d => {
        const w = openWindowsOn(openingHours, d.iso);
        return {
          date: d.iso, day: d.label,
          forecastSales: Math.round(fcOf(d.iso)),   // 5.12.322: a saved 0 is a closed day, never the AI figure
          open: w === null ? 'not set' : (w.length ? w.map(x => `${hhmm(x[0])} to ${hhmm(x[1])}`).join(', ') : 'CLOSED'),
        };
      });
      const targetPctNum = Math.round((settings?.labourTargetPct ?? 0.28) * 100);
      const userMsg =
        `Build a one-week rota.\n` +
        `Week: ${weekRangeLabel(wk)} (use these exact dates).\n` +
        `Days, opening hours and sales forecast: ${JSON.stringify(days)}\n` +
        `Standard shifts (use only these times when any are listed): ${JSON.stringify(tpls)}\n` +
        `Staff (use staffId verbatim): ${JSON.stringify(staffInfo)}\n` +
        `Section minimum coverage: ${JSON.stringify(sectionReq)}\n` +
        `Shifts already on the rota: ${JSON.stringify(existing)}\n` +
        `maxDaysInRow: ${rules.maxDaysInRow}. minRestHours: ${rules.minRestHours}.\n` +
        `Target labour cost: ${targetPctNum}% of each day's forecast sales.\n` +
        `Return ONLY the JSON array of shifts.`;

      // The model PROPOSES. If it is down or returns rubbish the rota is still built below.
      let proposed = [];
      let aiNote = '';
      try {
        const resp = await wf.callAI([{ role: 'user', content: userMsg }], 'rota');
        const text = (resp?.content || []).filter(b => b.type === 'text').map(b => b.text).join('\n');
        const m = text.match(/\[[\s\S]*\]/);
        if (m) { const j = JSON.parse(m[0]); if (Array.isArray(j)) proposed = j; }
        if (!proposed.length) aiNote = activeText('The AI returned nothing usable, so the [[rota]] was built from your standard shifts and minimum cover.');
      } catch (e) {
        aiNote = activeText('The AI was unavailable, so the [[rota]] was built from your standard shifts and minimum cover.');
      }

      // The RULES decide (staff/rotaRules.js): opening hours, standard shifts, leave, availability,
      // overlap, rest, days in a row, weekly hours. Then minimum cover is topped up.
      const ruleCtx = { dates, staff: staffInfo, openingHours, templates: tpls, availability: avail, timeOff, rules };
      const checked = checkProposed({ ...ruleCtx, proposed, existing });
      const filled = fillCoverage({ ...ruleCtx, existing, accepted: checked.accepted, sections: sectionReq });
      const finalShifts = [...checked.accepted, ...filled.added];

      const toInsert = finalShifts.map(p => {
        const s = staff.find(x => x.id === p.staffId);
        const role = roles.map[s.role];
        const { rate, source } = resolveRateOn(s, role, p.date, rateChanges);
        const breakMins = Number(p.breakMins) || 0;
        const hours = Math.max(0, hoursOf(p.start, p.finish) - breakMins / 60);
        const section = p.section || role?.sectionName || null;
        return {
          staffId: s.id, roleKey: s.role, date: p.date, start: p.start, finish: p.finish, breakMins,
          section, sectionId: (secs || []).find(x => String(x.name || '').toLowerCase() === String(section || '').toLowerCase())?.id || null, status: 'draft',
          effectiveRate: rate, rateSource: source,
          computedHours: Math.round(hours * 100) / 100,
          computedCost: Math.round((hours * rate + premiumOn({ date: p.date, start: p.start, finish: p.finish, breakMins }, rate, source, role)) * 100) / 100,
        };
      });
      // ONE bulk insert instead of N sequential saves.
      let added = 0;
      if (toInsert.length) {
        const saved = await wf.saveShiftsBulk(toInsert, ctx.locationId, ctx.orgId);
        added = saved.length;
      }
      await reload(wk);
      const reasons = {};
      checked.rejected.forEach(r => { reasons[r.reason] = (reasons[r.reason] || 0) + 1; });
      setAiReport({
        added, fromAi: checked.accepted.length, filled: filled.added.length, note: aiNote,
        rejected: Object.entries(reasons).map(([reason, n]) => ({ reason, n })),
        gaps: filled.gaps, rules,
      });
      showToast(added ? `Built ${added} draft shift${added === 1 ? '' : 's'}. Review, tweak, then publish` : activeText('No new shifts could be placed. See the note above the [[rota]]'), added ? 'success' : 'info');
    } catch (e) {
      showToast(activeText('AI [[rota]]: ') + (e.message || 'failed'), 'error');
    } finally { setAiBusy(false); }
  }

  // ── empty / loading ───────────────────────────────────────────────────────
  if (staff.length === 0) {
    return <EmptyState icon="team" title="Add your team first" body={activeText("The [[rota]] is built from your staff. Once you have people on the books, you'll be able to drop shifts onto a weekly grid, forecast sales, and watch your [[labour]] % live.")} />;
  }
  if (loading) return <LoadingCard label={activeText('Loading the [[rota]]…')} />;

  // ── week switcher + view toggle + publish (shared header) ──────────────────
  // ── Labour target strip (v5.8.93): the target, the budget it gives this week, and how the
  // plan and the actuals sit against it. It was only ever two grey footer rows before.
  const _sum = (m) => wk.days.reduce((a, d) => a + (Number(m[d.iso]) || 0), 0);
  const weekForecast = wk.days.reduce((a, d) => a + fcOf(d.iso), 0);
  const weekAi = wk.days.some((d) => !(forecast[d.iso] != null && forecast[d.iso] !== '') && suggested[d.iso]);
  const weekActualSales = _sum(actual);
  const weekPlanWage = _sum(wageByIso);
  const weekActualWage = _sum(actualWageByIso);
  const weekBudget = weekForecast * targetPct;
  const weekPlanPct = labourPct(weekPlanWage, weekForecast || weekActualSales);
  const weekActualPct = labourPct(weekActualWage, weekActualSales);
  const tile = { flex: '1 1 170px', border: '1px solid var(--bdr)', borderRadius: 12, background: 'var(--bg1)', padding: '10px 14px' };
  const tLab = { fontSize:15, fontWeight: 700, color: 'var(--t3)' };
  const tVal = { fontSize: 20, fontWeight: 800, color: 'var(--t1)', marginTop: 2 };
  const tSub = { fontSize:15, fontWeight: 700, marginTop: 2 };
  const AiReport = aiReport ? (
    <div style={{ border: '1px solid var(--bdr)', borderRadius: 12, background: 'var(--bg1)', padding: '10px 14px', margin: '0 0 14px', fontSize:16, color: 'var(--t2)', lineHeight: 1.55 }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10 }}>
        <b style={{ color: 'var(--t1)' }}>Last AI build: {aiReport.added} draft shift{aiReport.added === 1 ? '' : 's'} ({aiReport.fromAi} from the AI, {aiReport.filled} added to reach minimum cover)</b>
        <button className="btn btn-ghost btn-xs" onClick={() => setAiReport(null)}>Dismiss</button>
      </div>
      {aiReport.note && <div>{aiReport.note}</div>}
      <div>Rules applied: inside opening hours, standard shifts, availability, {activeWord('approved leave')}, no more than {aiReport.rules.maxDaysInRow} days in a row, at least {aiReport.rules.minRestHours} hours rest, weekly hours.</div>
      {!!aiReport.rejected.length && <div>AI suggestions discarded: {aiReport.rejected.map(r => `${r.n} ${activeWordsIn(r.reason, ['approved leave'])}`).join(' · ')}.</div>}
      {!!aiReport.gaps.length && <div style={{ color: 'var(--red)', fontWeight: 700 }}>Still short of minimum cover: {aiReport.gaps.slice(0, 8).map(g => `${g.section} ${g.date.slice(5)} (${g.short})`).join(' · ')}{aiReport.gaps.length > 8 ? ` and ${aiReport.gaps.length - 8} more` : ''}. Nobody eligible was free.</div>}
    </div>
  ) : null;

  const LabourStrip = (
    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', margin: '4px 0 14px' }}>
      <div style={tile}>
        <div style={tLab}>{activeWord('Labour')} target</div>
        <div style={tVal}>{(targetPct * 100).toFixed(0)}%</div>
        <div style={{ ...tSub, color: 'var(--t3)' }}>Change it in Workforce settings</div>
      </div>
      <div style={tile}>
        <div style={tLab}>{activeWord('Labour')} budget this week</div>
        <div style={tVal}>{weekForecast > 0 ? money(weekBudget) : 'No forecast yet'}</div>
        <div style={{ ...tSub, color: 'var(--t3)' }}>{weekForecast > 0 ? `${(targetPct * 100).toFixed(0)}% of ${money(weekForecast)} forecast${weekAi ? ' (AI where none is set)' : ''}` : 'Type a sales forecast per day below'}</div>
      </div>
      <div style={tile}>
        <div style={tLab}>Planned ({activeWord('rota')})</div>
        <div style={tVal}>{money(weekPlanWage)}{(weekForecast || weekActualSales) > 0 && weekPlanWage > 0 ? ` · ${(weekPlanPct * 100).toFixed(0)}%` : ''}</div>
        <div style={{ ...tSub, color: weekForecast > 0 ? (weekPlanWage > weekBudget ? 'var(--red)' : 'var(--grn, #22c55e)') : 'var(--t3)' }}>
          {weekForecast > 0 ? (weekPlanWage > weekBudget ? `${money(weekPlanWage - weekBudget)} over budget` : `${money(weekBudget - weekPlanWage)} under budget`) : 'Needs a forecast to compare'}
        </div>
      </div>
      <div style={tile}>
        <div style={tLab}>Actual (timesheets)</div>
        <div style={tVal}>{money(weekActualWage)}{weekActualSales > 0 && weekActualWage > 0 ? ` · ${(weekActualPct * 100).toFixed(0)}%` : ''}</div>
        <div style={{ ...tSub, color: weekActualSales > 0 && weekActualWage > 0 ? (weekActualPct > targetPct ? 'var(--red)' : 'var(--grn, #22c55e)') : 'var(--t3)' }}>
          {rentError ? `${rentError}.` : weekActualSales > 0 && weekActualWage > 0 ? (weekActualPct > targetPct ? 'Over target' : 'On target') + ` on ${money(weekActualSales)} sales` : 'No actuals yet'}
        </div>
      </div>
    </div>
  );

  const Header = (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <button className="btn btn-ghost btn-sm" onClick={() => setWk(addWeeks(wk.startIso, -1))}><Icon name="chevron" size={14} style={{ transform: 'rotate(180deg)' }} /></button>
        <div style={{ minWidth: 150, textAlign: 'center' }}>
          <div style={{ fontSize: 15, fontWeight: 700 }}>{weekRangeLabel(wk, activeCountry())}</div>
          <button className="btn btn-ghost btn-xs" style={{ marginTop: 2 }} onClick={() => setWk(buildWeek(null, startDow))}>This week</button>
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => setWk(addWeeks(wk.startIso, 1))}><Icon name="chevron" size={14} /></button>
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <div style={{ display: 'inline-flex', background: 'var(--inset)', border: '1px solid var(--inset-border)', borderRadius: 999, padding: 3 }}>
          {[['staff', 'By staff'], ['section', 'By section']].map(([k, lbl]) => (
            <button key={k} className={view === k ? 'btn btn-acc btn-xs' : 'btn btn-ghost btn-xs'} style={{ borderRadius: 999 }} onClick={() => setView(k)}>{lbl}</button>
          ))}
        </div>
        <button className="btn btn-ghost btn-sm" onClick={() => setTplOpen(true)} title={activeText('Set up standard shifts (Morning, Evening…) to drop onto the [[rota]] in one tap')}>
          <Icon name="clock" size={14} /> Standard shifts
        </button>
        <button className="btn btn-ghost btn-sm" disabled={saving || !shifts.length} onClick={() => setCopyWeekOpen(true)} title="Copy this week's shifts to another week as drafts">
          <Icon name="clipboard" size={14} /> Copy week
        </button>
        <button className="btn btn-ghost btn-sm" disabled={!Object.keys(suggested).length}
          onClick={async () => { for (const d of wk.days) { if ((forecast[d.iso] == null || forecast[d.iso] === '') && suggested[d.iso]) await saveForecastCell(d.iso, String(suggested[d.iso].amount)); } }}
          title="Keep the AI forecast on every day with none set: worked out from this site's sales before tax, the same weekday over the last 12 weeks. You can type over any day.">
          <Icon name="sparkle" size={14} /> AI forecast
        </button>
        <button className="btn btn-ghost btn-sm" disabled={aiBusy || publishing} onClick={buildWithAI} title={activeText('Builds a draft [[rota]] inside your opening hours, from your standard shifts, respecting availability, [[approved leave]], rest and days in a row, to your [[labour]] target')}>
          <Icon name="sparkle" size={14} /> {aiBusy ? 'Building…' : 'Build with AI'}
        </button>
        <button className="btn btn-acc btn-sm" disabled={publishing || (!draftIds.length && !rotaChanges.length)} onClick={publish} title={rotaChanges.length ? activeText(`${rotaChanges.length} change${rotaChanges.length === 1 ? '' : 's'} to the published [[rota]] not sent yet`) : undefined}>
          {publishing ? 'Publishing…' : <>Publish {activeWord('rota')} <Icon name="arrow" size={13} /></>}
          {!!(draftIds.length + rotaChanges.length) && <Badge tone="amber">{draftIds.length + rotaChanges.length}</Badge>}
        </button>
      </div>
    </div>
  );

  const dayCols = wk.days.map(d => (
    <th key={d.iso} style={{ ...th, textAlign: 'center', color: d.isToday ? 'var(--acc)' : 'var(--t3)', ...(active12h() ? { minWidth: 96 } : {}) }}>
      {d.label}<br /><span className="mono" style={{ fontSize:15 }}>{d.dom}</span>
    </th>
  ));

  // Modals shared by both views (templates / copy shift / copy week / editor).
  const Modals = (
    <>
      {editing && (
        <ShiftModal
          staff={editing.staff} day={editing.day} shift={editing.shift}
          staffOptions={editing.staffOptions} presetSectionId={editing.sectionId}
          sections={secs} templates={templates} saving={saving}
          defaultBreakMins={breakPolicy.defaultMins}
          warningsFor={warningsFor}
          onSave={saveShift} onDelete={removeShift} onNoShow={markNoShow} onClose={() => setEditing(null)}
          onDuplicate={(sh) => { setEditing(null); setCopying(sh); }}
        />
      )}
      {openEditing && (
        <OpenShiftModal
          days={wk.days} day={openEditing.day} shift={openEditing.shift} roles={roles} sections={secs}
          templates={templates} saving={saving} defaultBreakMins={breakPolicy.defaultMins}
          onSave={saveOpenShift} onDelete={(sh) => { setOpenEditing(null); removeShift(sh); }} onClose={() => setOpenEditing(null)}
        />
      )}
      {tplOpen && (
        <TemplatesModal templates={templates} sections={secs} saving={saving} defaultBreakMins={breakPolicy.defaultMins} onSave={saveTemplates} onClose={() => setTplOpen(false)} />
      )}
      {copying && (
        <CopyShiftModal source={copying} staff={staff} wk={wk} shifts={shifts} otherShifts={otherShifts} timeOff={timeOff} avail={avail} saving={saving} onCopy={copyShift} onClose={() => setCopying(null)} />
      )}
      {copyWeekOpen && (
        <CopyWeekModal wk={wk} shiftCount={shifts.length} saving={saving} onCopy={copyWeek} onClose={() => setCopyWeekOpen(false)} />
      )}
    </>
  );

  // ── By section view ────────────────────────────────────────────────────────
  if (view === 'section') {
    return (
      <Card>
        {Header}
        {Modals}
        {LabourStrip}
        <OpenShiftsCard openShifts={openShifts} requests={swaps} shiftsById={shiftsById} staffById={staffById} roles={roles}
          mode={swapMode(settings?.settings)} deciding={deciding}
          onAdd={() => setOpenEditing({ day: wk.days.find(d => d.isToday) || wk.days[0], shift: null })}
          onEdit={(sh) => setOpenEditing({ shift: sh, day: null })} onDecide={decide} priceOf={priceOf} venueTz={venueTz} />
        {AiReport}
        {secs.length === 0 && !unassignedCount
          ? <EmptyState icon="floor" title="No sections yet" body="Create sections (Bar, Floor, Kitchen…) in Settings to track coverage per area. Then assign each shift to a section and we'll flag any day that's understaffed." />
          : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 640 }}>
                <thead><tr><th style={th}>Section</th>{dayCols}</tr></thead>
                <tbody>
                  {[...secs, ...(unassignedCount ? [{ id: UNASSIGNED, name: 'No section assigned', color: 'var(--t4)', minCoverage: 0, ghost: true }] : [])].map(sec => (
                    <tr key={sec.id}>
                      <td style={{ ...td, verticalAlign: 'top' }}>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 600, color: sec.ghost ? 'var(--t3)' : undefined }}>
                          <span style={{ width: 8, height: 8, borderRadius: '50%', background: sec.color || 'var(--t3)', opacity: sec.ghost ? 0.6 : 1 }} />{sec.name}
                        </span>
                        {sec.ghost && (
                          <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 3, lineHeight: 1.4, maxWidth: 190 }}>
                            These shifts exist on the {activeWord('rota')} but aren’t in any section. Open one to assign it.
                          </div>
                        )}
                      </td>
                      {wk.days.map(d => {
                        const on = sectionGrid.get(`${sec.id}|${d.iso}`) || [];
                        const under = sec.minCoverage > 0 && on.length < sec.minCoverage;
                        return (
                          <td key={d.iso} style={{ ...td, verticalAlign: 'top', padding: '7px 8px', background: under ? cellTint('var(--red)', 9) : 'transparent' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                              <span className="mono" style={{ fontWeight: 700, fontSize:15, color: under ? 'var(--red)' : 'var(--t2)' }}>
                                {on.length}{sec.minCoverage > 0 && <span style={{ fontSize:15, color: 'var(--t4)' }}>/{sec.minCoverage}</span>}
                              </span>
                              {!sec.ghost && (
                                <button
                                  className="btn btn-ghost btn-xs"
                                  title={`Add someone to ${sec.name} on ${d.label} ${d.dom}`}
                                  onClick={() => setEditing({ staff: null, day: d, shift: null, sectionId: sec.id, staffOptions: staffOptionsFor(d.iso) })}
                                  style={{ padding: '0 5px', minWidth: 0, lineHeight: 1.5, fontSize:16, opacity: 0.6 }}
                                >+</button>
                              )}
                            </div>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 3, marginTop: on.length ? 5 : 0 }}>
                              {on.map(s => {
                                const p = staffById[s.staffId];
                                const draft = s.status !== 'published';
                                return (
                                  <button
                                    key={s.id}
                                    onClick={() => (p ? setEditing({ staff: p, day: d, shift: s }) : !s.staffId && setOpenEditing({ shift: s, day: null }))}
                                    title={`${p?.name || (s.staffId ? 'Unknown' : 'Open shift')} · ${span(s.start, s.finish)}${draft ? ' · draft' : ''}${sec.ghost ? ' · no section assigned' : ''}`}
                                    style={{
                                      display: 'flex', alignItems: 'center', gap: 5, width: '100%', textAlign: 'left',
                                      padding: '3px 5px', borderRadius: 7, cursor: p || !s.staffId ? 'pointer' : 'default',
                                      border: `1px ${draft ? 'dashed' : 'solid'} var(--inset-border)`,
                                      background: 'var(--inset)', color: 'var(--t1)', font: 'inherit', fontSize:15,
                                    }}
                                  >
                                    <span style={{
                                      width: 16, height: 16, borderRadius: '50%', flexShrink: 0,
                                      background: sec.color || 'var(--t3)', color: '#fff',
                                      fontSize:15, fontWeight: 700, display: 'grid', placeItems: 'center',
                                    }}>{initials(p?.name)}</span>
                                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 600 }}>
                                      {(p?.name || (s.staffId ? 'Unknown' : 'Open')).split(' ')[0]}
                                    </span>
                                    <span className="mono" style={{ fontSize:15, color: 'var(--t3)', flexShrink: 0 }}>{venueHhmm(s.start)}</span>
                                  </button>
                                );
                              })}
                            </div>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
                {/* The invariant made visible: this total must equal the number of
                    shifts the By-staff view shows. Before v5.5.992 a week with 12
                    shifts rendered 3 here and nothing said so. */}
                <tfoot>
                  <tr>
                    <td style={{ ...td, fontSize:15, color: 'var(--t3)' }}>
                      {shifts.length} shift{shifts.length === 1 ? '' : 's'} this week
                      {unassignedCount > 0 && <>, <b style={{ color: 'var(--amber)' }}>{unassignedCount} unassigned</b></>}
                    </td>
                    <td colSpan={wk.days.length} style={{ ...td, fontSize:15, color: 'var(--t4)' }}>
                      Same shifts as “By staff”, arranged by section.
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}
      </Card>
    );
  }

  // ── By staff view (the grid) ───────────────────────────────────────────────
  return (
    <>
      <Card>
        {Header}
        {LabourStrip}
        <OpenShiftsCard openShifts={openShifts} requests={swaps} shiftsById={shiftsById} staffById={staffById} roles={roles}
          mode={swapMode(settings?.settings)} deciding={deciding}
          onAdd={() => setOpenEditing({ day: wk.days.find(d => d.isToday) || wk.days[0], shift: null })}
          onEdit={(sh) => setOpenEditing({ shift: sh, day: null })} onDecide={decide} priceOf={priceOf} venueTz={venueTz} />
        {AiReport}
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 850 }}>
            <thead><tr><th style={{ ...th, minWidth: 160 }}>Team</th>{dayCols}<th style={{ ...th, textAlign: 'center', minWidth: 92, borderLeft: '1px solid var(--glass-border)' }} title={activeText('Shifts, hours and projected gross wages for the week, from the shifts on this [[rota]]')}>Week</th></tr></thead>
            <tbody>
              {groups.map(g => (
                <RotaGroup key={g.grp} g={g} wk={wk} roles={roles} shiftsFor={shiftsFor}
                  otherFor={(staffId, iso) => otherShifts.filter(x => x.staffId === staffId && x.date === iso)}
                  weekLineFor={weekLineFor} personWeekFor={personWeekFor}
                  warnFor={(s, iso) => clashWarnings({ staffName: s.name, staffId: s.id, dateIso: iso, timeOff, availability: avail, venue: getActiveCurrencyCode() })}
                  onCell={(s, d, shift) => setEditing({ staff: s, day: d, shift })} />
              ))}

              {/* ── footer metric rows ── */}
              <tr><td colSpan={9} style={{ padding: '6px 0' }} /></tr>

              <FooterRow label="Headcount" tint="grey" week={weekTot.headcount ? `${weekTot.headcount} ${weekTot.headcount === 1 ? 'person' : 'people'}` : ''}>
                {wk.days.map(d => (
                  <td key={d.iso} style={{ ...td, textAlign: 'center', borderTop: '1px solid var(--glass-border)' }}>
                    <span className="mono" style={{ fontSize:15, color: totalsByIso[d.iso]?.headcount ? 'var(--t1)' : 'var(--t4)' }}>{totalsByIso[d.iso]?.headcount || '–'}</span>
                  </td>
                ))}
              </FooterRow>

              <FooterRow label="Scheduled hours" tint="grey" week={weekTot.hours ? hoursWords(weekTot.hours) : ''}>
                {wk.days.map(d => (
                  <td key={d.iso} style={{ ...td, textAlign: 'center' }}>
                    <span className="mono" style={{ fontSize:15, color: totalsByIso[d.iso]?.hours ? 'var(--t1)' : 'var(--t4)' }}>{totalsByIso[d.iso]?.hours ? hoursWords(totalsByIso[d.iso].hours) : '–'}</span>
                  </td>
                ))}
              </FooterRow>

              <FooterRow label="Forecast" tint="blu">
                {wk.days.map(d => (
                  <td key={d.iso} style={{ ...td, textAlign: 'center', borderTop: '1px solid var(--glass-border)' }}>
                    <input
                      key={`${d.iso}:${forecast[d.iso] ?? ''}`}
                      defaultValue={forecast[d.iso] != null ? forecast[d.iso] : ''}
                      placeholder="–" inputMode="numeric"
                      onBlur={e => { const v = e.target.value.trim(); if (v !== '' && Number(v) !== forecast[d.iso]) saveForecastCell(d.iso, v); }}
                      className="mono"
                      style={{ width: 64, textAlign: 'center', background: 'transparent', border: '1px solid var(--bdr)', borderRadius: 8, padding: '4px 6px', fontSize:15, color: 'var(--t1)', outline: 'none' }}
                    />
                    {forecastReasons[d.iso]?.reason && <div title={forecastReasons[d.iso].editedByName ? `Edited by ${forecastReasons[d.iso].editedByName}` : undefined} style={{ marginTop: 3, fontSize:15, color: 'var(--t4)' }}>{forecastReasonWords(forecastReasons[d.iso].reason)}</div>}
                    {suggested[d.iso] && Number(forecast[d.iso] || 0) !== suggested[d.iso].amount && (
                      <div title={`Worked out from this site's net sales on the last ${suggested[d.iso].samples} ${d.label}s. ${forecast[d.iso] == null ? 'No forecast is set, so this is used for the day. Click to keep it' : 'Click to use it'}; type over it any time.`}
                        onClick={() => saveForecastCell(d.iso, String(suggested[d.iso].amount))}
                        style={{ marginTop: 3, fontSize:15, fontWeight: 700, color: 'var(--acc)', cursor: 'pointer' }}>
                        {forecast[d.iso] == null ? 'In use: ' : ''}AI {money(suggested[d.iso].amount)}
                      </div>
                    )}
                  </td>
                ))}
              </FooterRow>

              <FooterRow label="Actual sales" tint="grey">
                {wk.days.map(d => (
                  <td key={d.iso} style={{ ...td, textAlign: 'center' }}>
                    <span className="mono" style={{ fontSize:15, color: actual[d.iso] != null ? 'var(--t2)' : 'var(--t4)' }}>{actual[d.iso] != null ? money(actual[d.iso]) : '–'}</span>
                  </td>
                ))}
              </FooterRow>

              <FooterRow label="Scheduled wage" tint="amber" week={weekTot.wage > 0 ? money(weekTot.wage) : ''}>
                {wk.days.map(d => (
                  <td key={d.iso} style={{ ...td, textAlign: 'center' }}>
                    <span className="mono" style={{ fontSize:15, color: wageByIso[d.iso] > 0 ? 'var(--t1)' : 'var(--t4)' }}>{wageByIso[d.iso] > 0 ? money(wageByIso[d.iso]) : '–'}</span>
                  </td>
                ))}
              </FooterRow>

              <FooterRow label="Actual wage" tint="amber" week={Object.values(actualWageByIso).reduce((t, v) => t + (Number(v) || 0), 0) > 0 ? money(Object.values(actualWageByIso).reduce((t, v) => t + (Number(v) || 0), 0)) : ''}>
                {wk.days.map(d => (
                  <td key={d.iso} style={{ ...td, textAlign: 'center' }}>
                    <span className="mono" style={{ fontSize:15, color: actualWageByIso[d.iso] > 0 ? 'var(--t1)' : 'var(--t4)' }}>{actualWageByIso[d.iso] > 0 ? money(actualWageByIso[d.iso]) : '–'}</span>
                  </td>
                ))}
              </FooterRow>

              <FooterRow label={activeText('[[Labour]] budget (target)')} tint="grey">
                {wk.days.map(d => {
                  const budget = fcOf(d.iso) * targetPct;
                  const wage = wageByIso[d.iso] || 0;
                  return (
                    <td key={d.iso} style={{ ...td, textAlign: 'center' }}>
                      {budget > 0 ? <span className="mono" style={{ fontSize:15, color: wage > budget ? 'var(--red)' : 'var(--t1)' }}>{money(budget)}</span> : <span style={{ fontSize:15, color: 'var(--t4)' }}>–</span>}
                    </td>
                  );
                })}
              </FooterRow>

              <FooterRow label={activeText('[[Labour]] % (plan)')} tint="grey">
                {wk.days.map(d => {
                  const sales = fcOf(d.iso) || actual[d.iso] || 0;
                  const wage = wageByIso[d.iso] || 0;
                  const pct = labourPct(wage, sales); const over = pct > targetPct;
                  return (
                    <td key={d.iso} style={{ ...td, textAlign: 'center' }}>
                      {sales > 0 && wage > 0 ? <Badge tone={over ? 'red' : 'green'}>{(pct * 100).toFixed(0)}%</Badge> : <span style={{ fontSize:15, color: 'var(--t4)' }}>–</span>}
                    </td>
                  );
                })}
              </FooterRow>

              <FooterRow label={activeText('[[Labour]] % (actual)')} tint="grey">
                {wk.days.map(d => {
                  const sales = actual[d.iso] || 0;
                  const wage = actualWageByIso[d.iso] || 0;
                  const pct = labourPct(wage, sales); const over = pct > targetPct;
                  return (
                    <td key={d.iso} style={{ ...td, textAlign: 'center' }}>
                      {sales > 0 && wage > 0 ? <Badge tone={over ? 'red' : 'green'}>{(pct * 100).toFixed(0)}%</Badge>
                        : wage > 0 ? <span title="There is a wage cost for this day but no sales yet, so there is nothing to work a % from." style={{ fontSize:15, fontWeight: 700, color: 'var(--red)' }}>no sales</span>
                        : <span style={{ fontSize:15, color: 'var(--t4)' }}>–</span>}
                    </td>
                  );
                })}
              </FooterRow>
            </tbody>
          </table>
        </div>
        <div style={{ marginTop: 10, fontSize:15, color: 'var(--t4)' }}>
          {activeWord('Labour')} target {(targetPct * 100).toFixed(0)}% · <b>Plan</b> = scheduled wage ÷ forecast (or actual) sales · <b>Actual</b> = timesheet wage ÷ actual net sales (before tax).
        </div>
      </Card>

      {Modals}
    </>
  );
}

// ── group of staff rows under a section heading ───────────────────────────────
function RotaGroup({ g, wk, roles, shiftsFor, otherFor, weekLineFor, personWeekFor, warnFor, onCell }) {
  const col = g.color;
  return (
    <>
      <tr>
        <td colSpan={9} style={{ padding: '10px 10px 4px', borderBottom: '1px solid var(--bdr)' }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontFamily: 'var(--font-mono)', fontSize:15, fontWeight: 700, color: col }}>
            <span style={{ width: 8, height: 8, borderRadius: '50%', background: col }} />{g.label}
          </span>
        </td>
      </tr>
      {g.rows.map(s => (
        <tr key={s.id}>
          <td style={{ ...td, background: cellTint(col, 4) }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
              <span style={{ minWidth:36, minHeight:36, borderRadius: '50%', flexShrink: 0, background: cellTint(col, 18), color: col, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize:15, fontWeight: 700 }}>{initials(s.name)}</span>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize:17, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{s.name}</div>
                <RoleChip role={s.role} roles={roles.map} />
                {(() => { const line = weekLineFor?.(s); return line ? <div style={{ fontSize:15, color: /overtime/.test(line) ? 'var(--amber)' : 'var(--t3)', marginTop: 3, whiteSpace: 'normal', lineHeight: 1.3 }}>{line}</div> : null; })()}
              </div>
            </div>
          </td>
          {wk.days.map(d => {
            const list = shiftsFor(s.id, d.iso);
            const warns = list.length ? (warnFor?.(s, d.iso) || []) : [];
            return (
              <td key={d.iso} style={{ ...td, textAlign: 'center', padding: 4, background: d.isToday ? cellTint('var(--acc)', 5) : 'transparent', verticalAlign: 'top' }}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {/* 5.12.38: their shift at another of their sites that day, read only. */}
                  {(otherFor?.(s.id, d.iso) || []).map(o => (
                    <div key={o.id} title={activeText(`At ${o.site}. Change it on that site's [[rota]].`)}
                      style={{ borderRadius: 9, padding: '4px 4px', border: '1px dashed var(--bdr2)', color: 'var(--t3)', fontSize:15, lineHeight: 1.25 }}>
                      <div className="mono" style={{ fontWeight: 700 }}>{cellSpan(o.start, o.finish, '-')}</div>
                      <div>at {o.site}</div>
                    </div>
                  ))}
                  {list.map(sh => (
                    <button
                      key={sh.id}
                      onClick={() => onCell(s, d, sh)}
                      title={`${span(sh.start, sh.finish)} · ${money(sh.computedCost)}${warns.length ? `\n• ${warns.join('\n• ')}` : ''}`}
                      style={{ width: '100%', cursor: 'pointer', textAlign: 'center', borderRadius: 9, padding: '6px 4px', fontFamily: 'inherit', opacity: sh.status === 'no_show' ? 0.75 : 1, background: sh.status === 'published' ? cellTint(col, 16) : sh.status === 'no_show' ? 'rgba(255,90,74,.10)' : 'var(--inset)', border: `1px solid ${sh.status === 'no_show' ? 'rgba(255,90,74,.45)' : warns.length ? 'rgba(245,166,35,.45)' : sh.status === 'published' ? cellTint(col, 32) : 'var(--inset-border)'}` }}
                    >
                      <div className="mono" style={cellWrap({ fontSize:15, fontWeight: 700, color: 'var(--t1)', textDecoration: sh.status === 'no_show' ? 'line-through' : 'none' })}>{warns.length ? <Icon name="warn" size={11} style={{ display: 'inline-block', verticalAlign: '-1px', marginRight: 3, color: 'var(--amber)' }}/> : ''}{cellSpan(sh.start, sh.finish)}</div>
                      <div style={{ fontSize:15, color: sh.status === 'no_show' ? 'var(--red)' : 'var(--t3)', marginTop: 1, fontWeight: sh.status === 'no_show' ? 700 : 400 }}>{sh.status === 'no_show' ? 'NO SHOW' : `${Number(sh.computedHours || 0).toFixed(1)}h${sh.status !== 'published' ? ' · draft' : ''}`}</div>
                    </button>
                  ))}
                  {/* add (another) shift — multiple per day = split shifts */}
                  <button onClick={() => onCell(s, d, null)} className="btn btn-ghost btn-xs"
                    title={list.length ? 'Add another shift (split shift)' : 'Add shift'}
                    style={list.length
                      ? { width: '100%', minHeight:26, padding: 0, borderRadius: 6, color: 'var(--t4)', fontSize:15, lineHeight: 1 }
                      : { width: 30, height: 30, padding: 0, borderRadius: 8, color: 'var(--t4)', margin: '0 auto' }}>
                    <Icon name="plus" size={list.length ? 10 : 14} />
                  </button>
                </div>
              </td>
            );
          })}
          {(() => {
            // 5.12.219: this person's week (shifts on this rota, before or after publishing).
            const w = personWeekFor ? personWeekFor(s.id) : null;
            return (
              <td style={{ ...td, textAlign: 'center', verticalAlign: 'middle', borderLeft: '1px solid var(--glass-border)', whiteSpace: 'nowrap' }} data-testid="rota-person-week">
                {w && w.shifts > 0 ? (
                  <>
                    <div className="mono" style={{ fontSize:15, fontWeight: 700, color: 'var(--t1)' }}>{hoursWords(w.hours)}</div>
                    <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 1 }}>{w.shifts} shift{w.shifts === 1 ? '' : 's'}</div>
                    <div className="mono" style={{ fontSize:15, color: 'var(--t2)', marginTop: 1 }} title="Projected gross wages: hours times their rate, plus any pay premiums">{money(w.wage)}</div>
                  </>
                ) : <span style={{ fontSize:15, color: 'var(--t4)' }}>–</span>}
              </td>
            );
          })()}
        </tr>
      ))}
    </>
  );
}

// ── footer metric row shell ───────────────────────────────────────────────────
// 5.12.219: week = the figure for the Week column (blank when there is no week total for that row).
function FooterRow({ label, tint, week = '', children }) {
  return (
    <tr>
      <td style={{ ...td, fontFamily: 'var(--font-mono)', fontSize:15, fontWeight: 700, color: 'var(--t3)' }}>{label}</td>
      {children}
      <td style={{ ...td, textAlign: 'center', borderLeft: '1px solid var(--glass-border)' }}>
        {week ? <span className="mono" style={{ fontSize:15, fontWeight: 700, color: 'var(--t1)' }}>{week}</span> : null}
      </td>
    </tr>
  );
}

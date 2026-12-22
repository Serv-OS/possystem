// src/backoffice/sections/workforce/WfPay.jsx
//
// Workforce → PAY & RATES. Two parts:
//   (1) Editable RATE CARD — roles.list table with per-row Edit + Add role.
//   (2) PERIOD PAY — server-side compute of approved hours + pay per staff.
// Pay math is NEVER trusted client-side; the compute action runs on the server.

import { useState, useEffect, useMemo } from 'react';
import { Icon } from '../../../components/ServOSIcons';
import { Card, EmptyState, Badge, RoleChip, money, th, td, inputStyle, labelStyle, LoadingCard } from '../../../staff/wfUi';
import { roleColor, SECTION_COLOURS } from '../../../staff/roleSections';
import * as wf from '../../../staff/wfData';
import { activeRegionPack } from '../../../lib/regionPack';
// 5.12.57: at a US venue managers, supervisors and exempt positions cannot share the tip pool (FLSA).
import { tipPoolExclusion, tipPoolExclusionWords } from '../../../../supabase/functions/_shared/usTipPool.js';
import { tipWeightName } from '../../../staff/payLaw';
import { activeText, activeWordsIn } from '../../../lib/venueWords.js';   // 5.12.311: UK and US words
import { dateNumeric } from '../../../lib/venueDates';

const PAY_TYPES = [
  { v: 'hourly', lbl: 'Hourly' },
  { v: 'salaried', lbl: 'Salaried' },
  { v: 'ageBanded', lbl: 'Age-banded' },
];
// 5.12.57: age bands are the UK minimum wage bands: a US venue is not offered the type (a position
// that already has it keeps it in the list so its value still shows).
const payTypesFor = (pack, current) => PAY_TYPES.filter(p => p.v !== 'ageBanded' || pack.country !== 'US' || current === 'ageBanded');
// 5.12.57: BANDS ARE NOT BUILT YET. An age banded position used to disable the rate, and nothing read
// its bands, so it paid nothing (UK too). Until bands exist its base rate is everyone's rate.
export const AGE_BANDS_WORDS = 'Bands are not built yet: everyone in this position is paid this rate.';
// 5.12.58 (Peter, 4 Nov 2026): "cant add a zero hour staff member". Saving a position with Contracted
// week 0 was refused by the database (wf_roles_contracted_week_check). The week on a position only
// divides a salary into an hourly rate; hours are the person's (Contract: Zero hours, Part time ...).
export const ZERO_HOURS_WORDS = 'Hours are set per person: Add staff member, Contract (Zero hours, Part time, Full time).';
export const SALARY_WEEK_WORDS = 'Enter the hours a week the salary covers (above 0).';

const blankRole = () => ({
  key: '', lbl: '', grp: 'floor', sectionId: null, isManager: false, payType: 'hourly',
  rate: null, salary: null, contractedWeek: 40, troncWeight: 1, requiresSIA: false,
});

function rateLabel(r) {
  if (r.payType === 'salaried') return r.salary != null ? `${money(Math.round(r.salary / 1000))}k/yr` : '—';
  if (r.payType === 'ageBanded') return r.rate != null ? `${money(r.rate, 2)}/h` : 'No rate set';
  return r.rate != null ? `${money(r.rate, 2)}/h` : '—';
}

export default function WfPay({ ctx, staff, roles, sections, settings, week, showToast, onRolesChanged, onSectionsChanged }) {
  const pack = activeRegionPack();
  const us = pack.country === 'US';
  // 5.12.57: why a position shares no tips at this venue ('manager' | 'exempt'), or null (always null in the UK).
  const poolOut = (r) => tipPoolExclusion({ country: pack.country, grp: r.grp, isManager: r.isManager ?? null, roleKey: r.key || null, payType: r.payType, settings: settings?.settings || null });
  const [roleList, setRoleList] = useState(roles?.list || []);
  const [editing, setEditing] = useState(null);     // role object being edited (or new)
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  // v5.5.970 — future-dated rate changes (wf_rate_changes)
  const [rateChanges, setRateChanges] = useState([]);
  const [scheduling, setScheduling] = useState(false);

  // Seed local roles from props; refresh when the location's roles change.
  useEffect(() => { setRoleList(roles?.list || []); }, [roles]);

  // On open: apply any change that fell due since 03:05 (idempotent, server-side),
  // then load the schedule list. A same-day schedule lands without waiting for cron.
  useEffect(() => {
    let dead = false;
    (async () => {
      const applied = await wf.applyDueRateChanges();
      const list = await wf.loadRateChanges(ctx.locationId);
      if (dead) return;
      setRateChanges(list);
      if (applied > 0) { showToast(`${applied} ${us ? 'planned' : 'scheduled'} rate change${applied === 1 ? '' : 's'} applied`, 'success'); reloadRoles(); }
    })();
    return () => { dead = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx.locationId]);

  const reloadRoles = async () => {
    setLoading(true);
    try {
      const fresh = await wf.loadRoles(ctx.locationId, ctx.orgId);
      setRoleList(fresh.list || []);
      onRolesChanged?.(fresh.list || []);
    } catch (e) {
      showToast(e.message || 'Could not reload roles', 'error');
    } finally { setLoading(false); }
  };

  const roleMap = useMemo(() => {
    const m = {}; roleList.forEach(r => { m[r.key] = r; }); return m;
  }, [roleList]);

  const nameOf = id => (staff || []).find(s => s.id === id)?.name || id;

  async function saveRole(role) {
    setBusy(true);
    try {
      const saved = await wf.saveRole(role, ctx.locationId, ctx.orgId);
      // 5.12.341: build the new list here, not inside a state updater. React runs updaters later,
      // so the old code sent an empty list up to Workforce, which then wiped this list and a new
      // position only showed after a page refresh.
      const i = roleList.findIndex(r => r.id === saved.id || r.key === saved.key);
      const nextList = i >= 0 ? roleList.map((r, j) => j === i ? saved : r) : [...roleList, saved];
      setRoleList(nextList);
      onRolesChanged?.(nextList);
      setEditing(null);
      showToast('Rate card saved', 'success');
    } catch (e) {
      showToast(e.message || 'Save failed', 'error');
      reloadRoles();
    } finally { setBusy(false); }
  }

  // 5.12.342: a section made from the position editor joins the site's list (Workforce settings,
  // Sections) with no minimum cover, so the schedule gains no new warning.
  async function addSection(name) {
    const list = sections || [];
    const saved = await wf.saveSection({
      name, color: SECTION_COLOURS[list.length % SECTION_COLOURS.length], minCoverage: 0,
      sortOrder: list.reduce((m, x) => Math.max(m, x.sortOrder || 0), 0) + 1,
    }, ctx.locationId, ctx.orgId);
    onSectionsChanged?.([...list, saved]);
    return saved;
  }

  async function removeRole(role) {
    const used = (staff || []).filter(s => s.role === role.key).length;
    const msg = used
      ? `${used} staff member${used === 1 ? ' is' : 's are'} assigned to "${role.lbl}". Deleting may fail until they're moved. Try anyway?`
      : `Delete the "${role.lbl}" position?`;
    if (!window.confirm(msg)) return;
    setBusy(true);
    try {
      await wf.deleteRole(role.id);
      const nextList = roleList.filter(r => r.id !== role.id);
      setRoleList(nextList);
      onRolesChanged?.(nextList);
      setEditing(null);
      showToast('Position deleted', 'success');
    } catch (e) {
      showToast(e.message || 'Could not delete', 'error');
    } finally { setBusy(false); }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* ── (1) RATE CARD ────────────────────────────────────────────── */}
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>Rate card</div>
            <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 2 }}>{us ? 'Base pay and tip pool weighting per role. Managers, supervisors and exempt positions share no tips (FLSA).' : 'Base pay, tronc weighting and SIA flags per role.'}</div>
          </div>
          <button className="btn btn-acc btn-sm" onClick={() => setEditing(blankRole())}>
            <Icon name="plus" size={14} /> Add role
          </button>
        </div>

        {loading ? (
          <LoadingCard label="Loading roles…" />
        ) : roleList.length === 0 ? (
          <EmptyState
            icon="tag"
            title="No roles yet"
            body={us ? 'Add your first role to build the rate card. Roles set base pay and their tip pool weighting.' : 'Add your first role to build the rate card. Roles set base pay, tronc weighting and whether SIA cover is required.'}
            cta="Add role"
            onCta={() => setEditing(blankRole())}
          />
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr>
                  <th style={th}>Role</th>
                  <th style={th}>Section</th>
                  <th style={th}>Pay type</th>
                  <th style={{ ...th, textAlign: 'right' }}>Rate</th>
                  <th style={{ ...th, textAlign: 'right' }}>{tipWeightName(pack)}</th>
                  {!us && <th style={th}>SIA</th>}
                  <th style={{ ...th, textAlign: 'right' }} />
                </tr>
              </thead>
              <tbody>
                {roleList.map(r => (
                  <tr key={r.id || r.key}>
                    <td style={td}><RoleChip role={r.key} roles={roleMap} /></td>
                    <td style={{ ...td, color: 'var(--t3)' }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <span style={{ width: 7, height: 7, borderRadius: '50%', background: roleColor(r) }} />
                        {r.sectionName || 'No section'}
                      </span>
                      {us && r.isManager && <div style={{ fontSize: 15, color: 'var(--t4)' }}>Manager or supervisor</div>}
                    </td>
                    <td style={{ ...td, color: 'var(--t2)' }}>{(PAY_TYPES.find(p => p.v === r.payType) || {}).lbl || r.payType}{r.payType === 'ageBanded' && <div style={{ fontSize:15, color: 'var(--t4)' }}>Bands not built yet</div>}</td>
                    <td style={{ ...td, textAlign: 'right' }} className="mono">{rateLabel(r)}</td>
                    <td style={{ ...td, textAlign: 'right' }} className="mono" title={poolOut(r) ? tipPoolExclusionWords(poolOut(r)) : undefined}>{poolOut(r) ? <span style={{ color: 'var(--t4)' }}>No tips</span> : Number(r.troncWeight ?? 1).toFixed(2)}</td>
                    {!us && <td style={td}>{r.requiresSIA ? <Badge tone="amber">SIA</Badge> : <span style={{ color: 'var(--t4)' }}>—</span>}</td>}
                    <td style={{ ...td, textAlign: 'right' }}>
                      <button className="btn btn-ghost btn-xs" onClick={() => setEditing({ ...r })}>
                        <Icon name="edit" size={14} /> Edit
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* ── (1b) SCHEDULED RATE CHANGES — future-dated rises (v5.5.970) ── */}
      <Card>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
          <div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>{us ? 'Planned rate changes' : 'Scheduled rate changes'}</div>
            <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 2 }}>
              {us ? activeText('Plan minimum wage or pay raises in advance: the new rate applies automatically on the date you set. Future [[rota]] weeks already use it.') : 'Plan NMW or pay rises in advance — the new rate applies automatically on the date you set. Future rota weeks already use it.'}
            </div>
          </div>
          <button className="btn btn-acc btn-sm" onClick={() => setScheduling(true)} disabled={!roleList.length}>
            <Icon name="plus" size={14} /> {us ? 'Plan a rate change' : 'Schedule change'}
          </button>
        </div>
        {(() => {
          const staffName = (id) => (staff || []).find(s => s.id === id)?.name || 'staff member';
          const rows = rateChanges
            .filter(c => c.status !== 'cancelled')
            .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1))
            .slice(-20);
          if (!rows.length) return <div style={{ fontSize:16, color: 'var(--t4)' }}>{us ? 'Nothing planned. Example: set your state’s new minimum wage today with an effective date of January 1. It applies itself.' : 'Nothing scheduled. Example: set the new NMW rate today with an effective date of 1 April — it applies itself.'}</div>;
          return rows.map(c => {
            const role = roleMap[c.roleKey];
            const who = c.targetKind === 'role' ? (role?.lbl || c.roleKey) : staffName(c.staffId);
            const current = c.targetKind === 'role'
              ? (c.newSalaryAnnual != null ? (role?.salary != null ? `${money(role.salary)}/yr` : '—') : (role?.rate != null ? `${money(role.rate, 2)}/h` : '—'))
              : '—';
            const next = c.newSalaryAnnual != null ? `${money(c.newSalaryAnnual)}/yr` : `${money(c.newRate, 2)}/h`;
            return (
              <div key={c.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 0', borderBottom: '1px solid var(--bdr)', fontSize:16 }}>
                <Badge tone={c.status === 'applied' ? 'green' : 'amber'}>{c.status === 'applied' ? 'Applied' : us ? 'Planned' : 'Scheduled'}</Badge>
                <span style={{ fontWeight: 700, color: 'var(--t1)' }}>{who}</span>
                <span className="mono" style={{ color: 'var(--t3)' }}>{c.status === 'applied' ? '' : `${current} → `}{next}</span>
                <span style={{ color: 'var(--t3)' }}>from {us ? dateNumeric(c.effectiveFrom) : c.effectiveFrom}</span>
                {c.note && <span style={{ color: 'var(--t4)', fontSize:15 }}>· {c.note}</span>}
                <span style={{ flex: 1 }} />
                {c.status === 'scheduled' && (
                  <button className="btn btn-ghost btn-xs" onClick={async () => {
                    try { await wf.cancelRateChange(c.id); setRateChanges(list => list.map(x => x.id === c.id ? { ...x, status: 'cancelled' } : x)); showToast(us ? 'Planned change canceled' : 'Scheduled change cancelled', 'info'); }
                    catch (e) { showToast(e.message || 'Could not cancel', 'error'); }
                  }}>Cancel</button>
                )}
              </div>
            );
          });
        })()}
      </Card>

      {scheduling && (
        <ScheduleRateModal
          roles={roleList} staff={staff || []} busy={busy} us={us}
          onClose={() => setScheduling(false)}
          onSave={async (payload) => {
            setBusy(true);
            try {
              const row = await wf.scheduleRateChange(payload, ctx.locationId, ctx.orgId);
              setRateChanges(list => [...list, row]);
              setScheduling(false);
              showToast(us ? `Rate change planned for ${dateNumeric(payload.effectiveFrom)}` : `Rate change scheduled for ${payload.effectiveFrom}`, 'success');
            } catch (e) { showToast(e.message || (us ? 'Could not save the change' : 'Could not schedule'), 'error'); }
            finally { setBusy(false); }
          }}
        />
      )}

      {/* Payroll runs (wages + tips) live in Workforce → Payroll. */}

      {editing && (
        <RoleEditor
          role={editing}
          busy={busy}
          pack={pack}
          poolOut={poolOut}
          sections={sections || []}
          onAddSection={addSection}
          onClose={() => setEditing(null)}
          onSave={saveRole}
          onDelete={removeRole}
        />
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
function RoleEditor({ role, busy, pack = activeRegionPack(), poolOut = () => null, sections = [], onAddSection, onClose, onSave, onDelete }) {
  const [draft, setDraft] = useState(role);
  const [weekRefused, setWeekRefused] = useState(false);  // 5.12.58: a salaried position with no week
  const isNew = !role.id;
  const [newSec, setNewSec] = useState(null);     // 5.12.342: the name typed for a new section, or null
  const [secBusy, setSecBusy] = useState(false);
  const [secError, setSecError] = useState('');
  const set = patch => setDraft(d => ({ ...d, ...patch }));
  const us = pack.country === 'US';

  const num = v => (v === '' || v == null ? null : Number(v));
  // 5.12.57: the key the position will be saved with (the exempt list is keyed by it).
  const keyOf = (d) => (d.key || d.lbl || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  // 5.12.57 (US, FLSA): a manager, supervisor or exempt position may not have a tip pool weight above 0.
  const outReason = poolOut({ ...draft, key: keyOf(draft) });
  const weightRefused = !!outReason && (num(draft.troncWeight) ?? 1) > 0;

  function submit() {
    if (weightRefused) return;
    const next = {
      ...draft,
      lbl: (draft.lbl || '').trim(),
      key: keyOf(draft),
      // 5.12.57: an age banded position keeps its rate (it is everyone's rate until bands exist).
      rate: draft.payType === 'hourly' || draft.payType === 'ageBanded' ? num(draft.rate) : draft.rate,
      salary: draft.payType === 'salaried' ? num(draft.salary) : draft.salary,
      // 5.12.58: the position's week is only the hours a salary covers (salary / 52 / week). An hourly
      // position keeps 40 whatever the box held, so a 0 (zero hours is on the person, Add staff member,
      // Contract) can never trip the database's week > 0 check. A salaried position must say its week.
      contractedWeek: draft.payType === 'salaried' ? num(draft.contractedWeek) : 40,
      troncWeight: num(draft.troncWeight) ?? 1,
      // a section deleted since this page loaded is not sent (it would be refused by the database)
      sectionId: sections.some(x => x.id === draft.sectionId) ? draft.sectionId : null,
      isManager: !!draft.isManager,
    };
    if (next.contractedWeek == null || next.contractedWeek <= 0) { setWeekRefused(true); return; }
    onSave(next);
  }

  const valid = (draft.lbl || '').trim().length > 0;

  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 480 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16 }}>
          <div style={{ fontSize: 16, fontWeight: 700 }}>{isNew ? 'Add role' : 'Edit role'}</div>
          <button className="btn btn-ghost btn-xs" onClick={onClose}><Icon name="close" size={14} /></button>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div>
            <label style={labelStyle}>Role name</label>
            <input style={inputStyle} value={draft.lbl || ''} placeholder="e.g. Bartender" onChange={e => set({ lbl: e.target.value })} />
          </div>

          <div style={{ display: 'flex', gap: 12 }}>
            <div style={{ flex: 1 }}>
              <label style={labelStyle}>Section</label>
              <select style={inputStyle} value={newSec != null ? '__new' : (draft.sectionId || '')}
                onChange={e => {
                  setSecError('');
                  if (e.target.value === '__new') { setNewSec(''); return; }
                  setNewSec(null); set({ sectionId: e.target.value || null });
                }}>
                <option value="">No section</option>
                {sections.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}
                <option value="__new">+ New section</option>
              </select>
            </div>
            <div style={{ flex: 1 }}>
              <label style={labelStyle}>Pay type</label>
              <select style={inputStyle} value={draft.payType} onChange={e => set({ payType: e.target.value })}>
                {payTypesFor(pack, role.payType).map(p => <option key={p.v} value={p.v}>{p.lbl}</option>)}
              </select>
            </div>
          </div>

          {newSec != null && (
            <div>
              <label style={labelStyle}>New section name</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input style={inputStyle} autoFocus value={newSec} placeholder="e.g. Front, Kitchen, Bar" onChange={e => setNewSec(e.target.value)} />
                <button type="button" className="btn btn-acc" disabled={secBusy || !newSec.trim()}
                  onClick={async () => {
                    const name = newSec.trim();
                    const dupe = sections.find(x => String(x.name || '').trim().toLowerCase() === name.toLowerCase());
                    if (dupe) { set({ sectionId: dupe.id }); setNewSec(null); return; }
                    setSecBusy(true); setSecError('');
                    try { const saved = await onAddSection?.(name); if (saved?.id) set({ sectionId: saved.id }); setNewSec(null); }
                    catch (err) { setSecError(err?.message || 'The section was not saved. Try again.'); }
                    finally { setSecBusy(false); }
                  }}>{secBusy ? 'Adding…' : 'Add'}</button>
              </div>
              {secError && <div style={{ fontSize: 15, color: 'var(--red)', marginTop: 5 }}>{secError}</div>}
              <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 5 }}>Sections are shared by every position here, and you can rename them in Workforce settings.</div>
            </div>
          )}

          {us && (
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, cursor: 'pointer', color: 'var(--t1)', fontSize: 16 }}>
              <input type="checkbox" style={{ width: 20, height: 20, marginTop: 2, flexShrink: 0 }} checked={!!draft.isManager}
                onChange={e => set(e.target.checked ? { isManager: true, troncWeight: 0 } : { isManager: false })} />
              <span>
                <b>Manager or supervisor</b>
                <span style={{ display: 'block', fontSize: 15, color: 'var(--t3)', marginTop: 2 }}>US law (FLSA): managers and supervisors cannot take from the tip pool, so their tip pool weight stays 0.</span>
              </span>
            </label>
          )}

          <div style={{ display: 'flex', gap: 12 }}>
            {draft.payType === 'salaried' ? (
              <div style={{ flex: 1 }}>
                <label style={labelStyle}>Salary ({activeRegionPack().currencySymbol}/yr)</label>
                <input style={inputStyle} type="number" step="100" value={draft.salary ?? ''} placeholder="28000" onChange={e => set({ salary: e.target.value })} />
              </div>
            ) : (
              <div style={{ flex: 1 }}>
                <label style={labelStyle}>Base rate ({activeRegionPack().currencySymbol}/h)</label>
                <input style={inputStyle} type="number" step="0.01" value={draft.rate ?? ''} placeholder="12.50" onChange={e => set({ rate: e.target.value })} />
                {draft.payType === 'ageBanded' && <div style={{ fontSize:15, color: 'var(--amber)', marginTop: 5, lineHeight: 1.4 }}>{AGE_BANDS_WORDS}</div>}
              </div>
            )}
            {draft.payType === 'salaried' ? (
              <div style={{ flex: 1 }}>
                <label style={labelStyle}>Hours a week the salary covers</label>
                <input style={inputStyle} type="number" step="1" min="1" value={draft.contractedWeek ?? ''} placeholder="40" onChange={e => { setWeekRefused(false); set({ contractedWeek: e.target.value }); }} />
                {weekRefused && <div style={{ fontSize:15, color: 'var(--red)', marginTop: 5 }}>{SALARY_WEEK_WORDS}</div>}
              </div>
            ) : (
              <div style={{ flex: 1, fontSize:15, color: 'var(--t4)', alignSelf: 'flex-end', paddingBottom: 8 }}>{activeWordsIn(ZERO_HOURS_WORDS, ['Zero hours'])}</div>
            )}
          </div>

          <div style={{ display: 'flex', gap: 12, alignItems: 'flex-end' }}>
            <div style={{ flex: 1 }}>
              <label style={labelStyle}>{tipWeightName(pack)}</label>
              <input style={{ ...inputStyle, ...(weightRefused ? { borderColor: 'var(--red)' } : {}) }} type="number" step="0.25" value={draft.troncWeight ?? ''} placeholder={outReason ? '0' : '1'} onChange={e => set({ troncWeight: e.target.value })} />
            </div>
            {/* 5.12.57: the SIA licence is a UK door supervisor licence: a US venue is not asked. */}
            {!us && <label style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 8, height: 42, cursor: 'pointer', color: 'var(--t1)', fontSize:16 }}>
              <input type="checkbox" checked={!!draft.requiresSIA} onChange={e => set({ requiresSIA: e.target.checked })} />
              Requires SIA licence
            </label>}
          </div>
          {weightRefused && <div style={{ fontSize:15, color: 'var(--red)', lineHeight: 1.5 }}>{tipPoolExclusionWords(outReason)}</div>}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 20 }}>
          {!isNew && (
            <button className="btn btn-ghost" style={{ color: 'var(--red)' }} disabled={busy} onClick={() => onDelete?.(role)}>
              <Icon name="close" size={13} /> Delete
            </button>
          )}
          <div style={{ flex: 1 }} />
          <button className="btn btn-ghost" onClick={onClose}>Cancel</button>
          <button className="btn btn-acc" onClick={submit} disabled={busy || !valid || weightRefused}>
            <Icon name="check" size={14} /> {busy ? 'Saving…' : 'Save role'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ── v5.5.970 — Schedule a future-dated rate change ───────────────────────────
// Position-level (the customer ask: NMW/salary rises "at position level so they
// apply automatically") or a single staff member's override. On the effective
// date apply_due_wf_rate_changes() lands it on the live rate card; before then
// the rota already stamps the new rate for shifts on/after the date.
function ScheduleRateModal({ roles, staff, busy, us = false, onClose, onSave }) {
  const todayIso = new Date().toISOString().slice(0, 10);
  const [kind, setKind] = useState('role');
  const [roleKey, setRoleKey] = useState(roles[0]?.key || '');
  const [staffId, setStaffId] = useState('');
  const [rate, setRate] = useState('');
  const [salary, setSalary] = useState('');
  const [date, setDate] = useState('');
  const [note, setNote] = useState('');

  const role = roles.find(r => r.key === roleKey);
  const salaried = kind === 'role' && role?.payType === 'salaried';
  const valid = date >= todayIso
    && (kind === 'role' ? !!roleKey : !!staffId)
    && (salaried ? Number(salary) > 0 : Number(rate) > 0);

  function submit() {
    if (!valid) return;
    onSave({
      targetKind: kind,
      roleKey: kind === 'role' ? roleKey : null,
      staffId: kind === 'staff' ? staffId : null,
      newRate: salaried ? null : Number(rate),
      newSalaryAnnual: salaried ? Number(salary) : null,
      effectiveFrom: date,
      note: note.trim() || null,
    });
  }

  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div style={{ background: 'var(--bg1)', border: '1px solid var(--bdr2)', borderRadius: 16, width: '100%', maxWidth: 420, padding: 20, boxShadow: 'var(--sh3)' }}>
        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>{us ? 'Plan a rate change' : 'Schedule a rate change'}</div>
        <div style={{ fontSize:15, color: 'var(--t3)', marginBottom: 14 }}>
          The new amount applies automatically on the date you pick. History and past pay are never touched.
        </div>

        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
          <button className={`btn btn-sm ${kind === 'role' ? 'btn-acc' : 'btn-ghost'}`} onClick={() => setKind('role')}>Position</button>
          <button className={`btn btn-sm ${kind === 'staff' ? 'btn-acc' : 'btn-ghost'}`} onClick={() => setKind('staff')}>Individual</button>
        </div>

        {kind === 'role' ? (
          <label style={labelStyle}>Position
            <select style={inputStyle} value={roleKey} onChange={e => setRoleKey(e.target.value)}>
              {roles.map(r => <option key={r.key} value={r.key}>{r.lbl}</option>)}
            </select>
          </label>
        ) : (
          <label style={labelStyle}>Staff member
            <select style={inputStyle} value={staffId} onChange={e => setStaffId(e.target.value)}>
              <option value="">Choose…</option>
              {staff.filter(s => s.status !== 'leaver').map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        )}

        {salaried ? (
          <label style={labelStyle}>New salary (per year)
            <input style={inputStyle} type="number" min="0" step="100" value={salary} onChange={e => setSalary(e.target.value)}
              placeholder={role?.salary != null ? `currently ${role.salary}` : ''} />
          </label>
        ) : (
          <label style={labelStyle}>New hourly rate
            <input style={inputStyle} type="number" min="0" step="0.01" value={rate} onChange={e => setRate(e.target.value)}
              placeholder={kind === 'role' && role?.rate != null ? `currently ${role.rate}` : ''} />
          </label>
        )}

        <label style={labelStyle}>Starts on
          <input style={inputStyle} type="date" min={todayIso} value={date} onChange={e => setDate(e.target.value)} />
        </label>
        <label style={labelStyle}>Note (optional)
          <input style={inputStyle} value={note} onChange={e => setNote(e.target.value)} placeholder={us ? 'e.g. State minimum wage, January' : 'e.g. NMW April increase'} />
        </label>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 16 }}>
          <button className="btn btn-ghost" onClick={onClose} disabled={busy}>Cancel</button>
          <button className="btn btn-acc" onClick={submit} disabled={!valid || busy}>
            <Icon name={busy ? 'clock' : 'check'} size={14} /> {us ? (busy ? 'Saving…' : 'Save') : busy ? 'Scheduling…' : 'Schedule'}
          </button>
        </div>
      </div>
    </div>
  );
}

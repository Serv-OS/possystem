// src/backoffice/sections/workforce/WfPayAdjustments.jsx
//
// 5.12.221 (HR feedback, 5 Dec 2026): payroll adjustments. Opened from Payroll (Run payroll) and from
// Timesheets. Add an amount to, or take one off, a person's pay in this pay period, before or after
// tax, with a note; see and delete the ones not yet paid. A closed period shows what its run paid.
// Rules and words: supabase/functions/_shared/payAdjust.js (workforce-compute uses the same file).

import { useState, useEffect } from 'react';
import * as wf from '../../../staff/wfData';
import { activeCountry } from '../../../lib/regionPack';
import { adjTypeOptions, adjTypeLabel, cleanAdjustment, ADJ_TYPES, ADJ_NOTE_MAX } from '../../../../supabase/functions/_shared/payAdjust.js';

const todayIso = () => new Date().toISOString().slice(0, 10);

export function PayAdjustmentsModal({ ctx, staff, period, money, onClose, onChanged, showToast }) {
  const country = activeCountry();
  const types = adjTypeOptions(country);
  const people = (staff || []).filter((s) => s.status !== 'leaver').sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  const startDay = todayIso() < period.startIso ? period.startIso : todayIso() > period.endIso ? period.endIso : todayIso();
  const blank = { staff_id: people[0]?.id || '', type: 'correction', direction: 'add', amount: '', tax: 'before', apply_on: startDay, note: '' };
  const [form, setForm] = useState(blank);
  const [data, setData] = useState(undefined);   // undefined loading; { rows, closed, needsSql }
  const [busy, setBusy] = useState(false);
  const nameOf = (id) => (staff || []).find((s) => s.id === id)?.name || 'Former staff member';
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const pickType = (key) => {
    const t = ADJ_TYPES.find((x) => x.key === key);
    setForm((f) => ({ ...f, type: key, tax: t?.tax || f.tax, direction: t?.sign === 'deduct' ? 'deduct' : t?.sign === 'add' ? 'add' : f.direction }));
  };

  async function load() {
    try { setData(await wf.loadPayAdjustments(ctx.locationId, period.startIso, period.endIso)); }
    catch (e) { showToast?.(e.message || 'Could not load the adjustments', 'error'); setData({ rows: [], error: e.message }); }
  }
  useEffect(() => { load(); }, [period.startIso]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function add() {
    const c = cleanAdjustment(form);
    if (!c.ok) { showToast?.(c.error, 'error'); return; }
    setBusy(true);
    try {
      await wf.addPayAdjustment(ctx.locationId, { ...form, amount: String(form.amount) });
      setForm((f) => ({ ...f, amount: '', note: '' }));
      await load(); onChanged?.();
      showToast?.('Adjustment added to payroll', 'success');
    } catch (e) { showToast?.(e.message || 'Could not save the adjustment', 'error'); }
    finally { setBusy(false); }
  }
  async function remove(r) {
    const reason = window.prompt(`Delete ${money(Math.abs(r.amount))} ${r.amount < 0 ? 'taken off' : 'added for'} ${nameOf(r.staff_id)}?\n\nWhy? (kept in the audit log)`);
    if (reason === null) return;
    try { await wf.deletePayAdjustment(ctx.locationId, r.id, reason); await load(); onChanged?.(); showToast?.('Adjustment deleted', 'success'); }
    catch (e) { showToast?.(e.message || 'Could not delete', 'error'); }
  }

  const field = { width: '100%', padding: '7px 9px', borderRadius: 8, border: '1px solid var(--bdr2)', background: 'var(--bg)', color: 'var(--t1)', fontSize: 13, boxSizing: 'border-box' };
  const lab = { display: 'block', fontSize: 11.5, fontWeight: 600, color: 'var(--t3)', marginBottom: 4 };
  const seg = (on) => ({ flex: 1, padding: '7px 8px', fontSize: 12.5, borderRadius: 8, cursor: 'pointer', fontFamily: 'inherit', border: `1px solid ${on ? 'var(--acc)' : 'var(--bdr2)'}`, background: on ? 'var(--acc)' : 'var(--bg)', color: on ? '#fff' : 'var(--t1)', fontWeight: on ? 700 : 500 });
  const rows = data?.rows || [];
  const closed = !!data?.closed;

  return (
    <div className="modal-back" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 620 }}>
        <div style={{ fontSize: 16, fontWeight: 700, marginBottom: 4 }}>Payroll adjustments</div>
        <div style={{ fontSize: 12.5, color: 'var(--t3)', marginBottom: 14, lineHeight: 1.55 }}>
          {period.label}. Money added to or taken off someone's pay, for example a bonus, a correction, or an advance being paid back. It goes in the payroll file in its own columns, not in the total, so your payroll software works out the tax.
        </div>

        {data?.needsSql && <div style={{ fontSize: 13, color: 'var(--t3)', marginBottom: 12 }}>This needs the database update 20270107a. It works once that is run.</div>}
        {closed && <div style={{ fontSize: 12.5, color: 'var(--t2)', padding: '9px 12px', borderRadius: 10, background: 'var(--bg2)', border: '1px solid var(--bdr2)', marginBottom: 12 }}>This pay period is closed. These are the adjustments it paid. New ones go in the next period.</div>}

        {!closed && !data?.needsSql && data !== undefined && (
          <div style={{ display: 'grid', gap: 10, marginBottom: 16 }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
              <div>
                <label style={lab} htmlFor="adj-who">Who</label>
                <select id="adj-who" style={field} value={form.staff_id} onChange={(e) => set('staff_id', e.target.value)}>
                  {people.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                </select>
              </div>
              <div>
                <label style={lab} htmlFor="adj-type">Kind</label>
                <select id="adj-type" style={field} value={form.type} onChange={(e) => pickType(e.target.value)}>
                  {types.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                </select>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 }}>
              <div>
                <span style={lab}>Add or take off</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" style={seg(form.direction === 'add')} onClick={() => set('direction', 'add')}>Add to pay</button>
                  <button type="button" style={seg(form.direction === 'deduct')} onClick={() => set('direction', 'deduct')}>Take off pay</button>
                </div>
              </div>
              <div>
                <span style={lab}>Tax</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button type="button" style={seg(form.tax === 'before')} onClick={() => set('tax', 'before')} title="Changes gross pay: tax is worked out on it">Before tax</button>
                  <button type="button" style={seg(form.tax === 'after')} onClick={() => set('tax', 'after')} title="Added to or taken from net pay, after tax">After tax</button>
                </div>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
              <div>
                <label style={lab} htmlFor="adj-amt">Amount</label>
                <input id="adj-amt" inputMode="decimal" style={field} placeholder="0.00" value={form.amount} onChange={(e) => set('amount', e.target.value.replace(/[^\d.]/g, ''))} />
              </div>
              <div>
                <label style={lab} htmlFor="adj-day">Applies from</label>
                <input id="adj-day" type="date" style={field} value={form.apply_on} onChange={(e) => set('apply_on', e.target.value)} />
              </div>
            </div>
            <div>
              <label style={lab} htmlFor="adj-note">Why (goes in the payroll file and the audit log)</label>
              <input id="adj-note" style={field} maxLength={ADJ_NOTE_MAX} value={form.note} onChange={(e) => set('note', e.target.value)} placeholder="For example: 2 hours missed on 3 Dec" />
            </div>
            {form.apply_on > period.endIso && <div style={{ fontSize: 12, color: 'var(--t3)' }}>This date is after this pay period, so it will be paid in a later one.</div>}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button className="btn btn-acc btn-sm" disabled={busy || !people.length} onClick={add}>{busy ? 'Adding…' : 'Add adjustment'}</button>
            </div>
          </div>
        )}

        {data === undefined && <div style={{ fontSize: 13, color: 'var(--t3)' }}>Loading…</div>}
        {data !== undefined && !data?.needsSql && rows.length === 0 && <div style={{ fontSize: 13, color: 'var(--t3)' }}>No adjustments in this pay period.</div>}
        {rows.length > 0 && (
          <div style={{ maxHeight: 300, overflowY: 'auto', borderTop: '1px solid var(--bdr)' }}>
            {rows.map((r) => (
              <div key={r.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 0', borderBottom: '1px solid var(--bdr)', fontSize: 13 }}>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{nameOf(r.staff_id)} <span style={{ fontWeight: 400, color: 'var(--t3)' }}>· {adjTypeLabel(r.type, country)} · {r.tax === 'after' ? 'after tax' : 'before tax'}</span></div>
                  <div style={{ fontSize: 12, color: 'var(--t3)', overflowWrap: 'anywhere' }}>{r.note}{r.created_by_name ? ` (by ${r.created_by_name})` : ''}</div>
                </div>
                <span className="mono" style={{ color: 'var(--t3)', fontSize: 12 }}>{r.apply_on}</span>
                <span className="mono" style={{ fontWeight: 700, color: r.amount < 0 ? 'var(--red)' : 'var(--t1)' }}>{r.amount < 0 ? '-' : '+'}{money(Math.abs(r.amount))}</span>
                {!r.payroll_run_id && <button className="btn btn-ghost btn-xs" onClick={() => remove(r)} title="Delete">Delete</button>}
              </div>
            ))}
          </div>
        )}

        <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

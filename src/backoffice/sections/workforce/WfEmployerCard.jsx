// src/backoffice/sections/workforce/WfEmployerCard.jsx (5.12.148)
//
// Workforce, Settings, Employer for payroll. The legal company that pays this site's staff: one EIN
// in the US (one QuickBooks company), one PAYE scheme in the UK (one Xero organisation). Payroll to
// Xero and QuickBooks is built per employer, never per site. A site picks one of its
// organisation's employers with one tap; a new one is typed only when it is truly new.
// Payroll numbers are kept per person per employer (a person at two employers has two).
// Tables: SQL 20261224a. Rules: supabase/functions/_shared/payrollEmployers.js.

import { useEffect, useMemo, useState } from 'react';
import { Card, inputStyle, labelStyle } from '../../../staff/wfUi';
import * as wf from '../../../staff/wfData';
import {
  cleanEmployer, employerChecks, sitesWithoutEmployer, providersFor, taxRefWords, countryOfCurrency, personKey, PROVIDERS,
} from '../../../../supabase/functions/_shared/payrollEmployers.js';

const COUNTRY_WORDS = { US: 'United States', GB: 'United Kingdom', IE: 'Ireland' };

export default function WfEmployerCard({ ctx, staff, currency, showToast }) {
  const list = useMemo(() => (Array.isArray(staff) ? staff : (staff?.list || [])), [staff]);
  const [employers, setEmployers] = useState(undefined);   // undefined loading, null SQL not run
  const [sites, setSites] = useState([]);
  const [form, setForm] = useState(null);                  // the employer being added or changed
  const [ids, setIds] = useState(new Map());
  const [numbers, setNumbers] = useState({});
  const [busy, setBusy] = useState(false);
  const orgId = ctx?.orgId;

  async function reload() {
    try {
      const [emps, ss] = await Promise.all([wf.loadEmployers(orgId), wf.loadOrgPayrollSites(orgId)]);
      setEmployers(emps);
      setSites(ss || []);
    } catch (e) { showToast?.('Could not load employers: ' + e.message, 'error'); setEmployers([]); }
  }
  useEffect(() => { if (orgId) reload(); }, [orgId]);   // eslint-disable-line react-hooks/exhaustive-deps

  const here = sites.find((s) => s.id === ctx?.locationId) || null;
  const country = countryOfCurrency(here?.currency || currency);
  const current = (employers || []).find((e) => e.id === here?.employerId) || null;
  const checks = useMemo(() => employerChecks(current, sites), [current, sites]);
  const unassigned = sitesWithoutEmployer(sites).filter((s) => s.id !== ctx?.locationId);
  const sameCountry = (employers || []).filter((e) => e.country === country);

  // Payroll numbers for this site's people at the current employer.
  useEffect(() => {
    let live = true;
    if (!current) { setIds(new Map()); setNumbers({}); return undefined; }
    wf.loadPayrollIds(current.id).then((m) => {
      if (!live) return;
      setIds(m);
      const n = {};
      for (const s of list) { const k = personKey(s); if (k) n[k] = m.get(k)?.payrollNumber || ''; }
      setNumbers(n);
    }).catch(() => {});
    return () => { live = false; };
  }, [current?.id, list]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function pick(employerId) {
    setBusy(true);
    try {
      await wf.setSiteEmployer(ctx.locationId, orgId, employerId || null);
      showToast?.(employerId ? 'Employer saved for this site' : 'Employer cleared for this site', 'success');
      await reload();
    } catch (e) { showToast?.('Could not save: ' + e.message, 'error'); }
    finally { setBusy(false); }
  }

  async function saveForm() {
    const c = cleanEmployer({ ...form, country });
    if (c.error) { showToast?.(c.error, 'error'); return; }
    setBusy(true);
    try {
      const saved = await wf.saveEmployer({ ...c.employer, id: form.id || null }, orgId);
      if (!form.id) await wf.setSiteEmployer(ctx.locationId, orgId, saved.id);
      showToast?.(form.id ? 'Employer updated' : 'Employer added and set for this site', 'success');
      setForm(null);
      await reload();
    } catch (e) { showToast?.('Could not save: ' + e.message, 'error'); }
    finally { setBusy(false); }
  }

  async function saveNumbers() {
    setBusy(true);
    try {
      const rows = Object.entries(numbers)
        .filter(([k, v]) => (ids.get(k)?.payrollNumber || '') !== String(v || '').trim())
        .map(([personKeyValue, payrollNumber]) => ({ personKey: personKeyValue, payrollNumber }));
      await wf.savePayrollNumbers(current.id, orgId, rows);
      await wf.showPayrollNumbersOnPeople(rows.flatMap((r) => list.filter((x) => personKey(x) === r.personKey).map((x) => ({ staffId: x.id, payrollNumber: r.payrollNumber }))));
      showToast?.(rows.length ? `Saved ${rows.length} payroll number${rows.length === 1 ? '' : 's'}` : 'Nothing changed', 'success');
      setIds(await wf.loadPayrollIds(current.id));
    } catch (e) { showToast?.('Could not save: ' + e.message, 'error'); }
    finally { setBusy(false); }
  }

  const tax = taxRefWords(country);
  const people = list.filter((s) => s.status !== 'leaver' && personKey(s));

  return (
    <Card>
      <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>Employer for payroll</div>
      <div style={{ fontSize:16, color: 'var(--t3)', lineHeight: 1.6, maxWidth: 620, marginBottom: 14 }}>
        The company that pays this site&apos;s staff. Payroll is sent once per employer: {country === 'US' ? 'one EIN, one QuickBooks company' : 'one PAYE scheme, one Xero organisation'}.
        Sites run by the same company choose the same employer.
      </div>

      {employers === undefined && <div style={{ fontSize:16, color: 'var(--t3)' }}>Loading…</div>}
      {employers === null && <div style={{ fontSize:16, color: 'var(--t3)' }}>This needs the database update 20261224a. It shows here once that is run.</div>}

      {Array.isArray(employers) && !form && (
        <>
          <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap', marginBottom: 12 }}>
            <div style={{ minWidth: 280 }}>
              <label style={labelStyle}>This site&apos;s employer</label>
              <select style={inputStyle} disabled={busy} value={current?.id || ''} onChange={(e) => pick(e.target.value)}>
                <option value="">Not chosen yet</option>
                {sameCountry.map((e) => <option key={e.id} value={e.id}>{e.legalName}{e.taxRef ? ` (${e.taxRef})` : ''}</option>)}
              </select>
            </div>
            {current && <button className="btn btn-ghost btn-sm" onClick={() => setForm({ ...current })}>Change details</button>}
            <button className="btn btn-ghost btn-sm" onClick={() => setForm({ legalName: here?.name || '', taxRef: '', accountsOfficeRef: '', payrollProvider: 'none', providerName: '' })}>Add a new employer</button>
          </div>

          {current && (
            <div style={{ fontSize:16, color: 'var(--t2)', lineHeight: 1.7, marginBottom: 10 }}>
              <div>{tax.label}: <b className="mono">{current.taxRef || 'not added'}</b></div>
              {current.country === 'GB' && <div>Accounts Office reference: <b className="mono">{current.accountsOfficeRef || 'not added'}</b></div>}
              <div>Payroll run by: <b>{current.payrollProvider === 'other' ? (current.providerName || 'another provider') : (PROVIDERS.find((p) => p.key === current.payrollProvider)?.label || 'Not chosen yet')}</b></div>
              <div>Sites: {sites.filter((s) => s.employerId === current.id).map((s) => s.name).join(', ')}</div>
            </div>
          )}

          {checks.map((c, i) => (
            <div key={i} style={{ fontSize:16, marginBottom: 6, color: c.level === 'stop' ? 'var(--red)' : 'var(--amber)' }}>{c.text}</div>
          ))}
          {unassigned.length > 0 && (
            <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 4 }}>Sites with no employer yet: {unassigned.map((s) => s.name).join(', ')}.</div>
          )}

          {current && people.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div style={{ fontSize:17, fontWeight: 700, marginBottom: 4 }}>Payroll numbers at {current.legalName}</div>
              <div style={{ fontSize:15, color: 'var(--t3)', marginBottom: 8 }}>Given by themselves when a person is added. Change one only if this employer&apos;s payroll already uses a different number. Someone who also works for another employer has a different number there.</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 260px) 180px', gap: '6px 12px', alignItems: 'center' }}>
                {people.map((s) => { const k = personKey(s); return (
                  <FragmentRow key={k} name={s.name} value={numbers[k] ?? ''} onChange={(v) => setNumbers((n) => ({ ...n, [k]: v.slice(0, 40) }))} />
                ); })}
              </div>
              <button className="btn btn-acc btn-sm" style={{ marginTop: 10 }} disabled={busy} onClick={saveNumbers}>Save payroll numbers</button>
            </div>
          )}
        </>
      )}

      {Array.isArray(employers) && form && (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, maxWidth: 640 }}>
          <div style={{ gridColumn: '1 / -1' }}>
            <label style={labelStyle}>Legal name (as on the tax registration)</label>
            <input style={inputStyle} value={form.legalName || ''} maxLength={200} onChange={(e) => setForm((f) => ({ ...f, legalName: e.target.value }))} placeholder={country === 'US' ? 'e.g. Mozz Sandy LLC' : 'e.g. Coffee Boy Ltd'} />
          </div>
          <div><label style={labelStyle}>Country</label><input style={inputStyle} value={COUNTRY_WORDS[country]} disabled /></div>
          <div>
            <label style={labelStyle}>{tax.label}</label>
            <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} value={form.taxRef || ''} onChange={(e) => setForm((f) => ({ ...f, taxRef: e.target.value }))} placeholder={tax.example} />
          </div>
          {country === 'GB' && (
            <div><label style={labelStyle}>Accounts Office reference</label><input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} value={form.accountsOfficeRef || ''} onChange={(e) => setForm((f) => ({ ...f, accountsOfficeRef: e.target.value }))} placeholder="123PA00045678" /></div>
          )}
          <div>
            <label style={labelStyle}>Who runs the payroll</label>
            <select style={inputStyle} value={form.payrollProvider || 'none'} onChange={(e) => setForm((f) => ({ ...f, payrollProvider: e.target.value }))}>
              {providersFor(country).map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
            </select>
          </div>
          {form.payrollProvider === 'other' && (
            <div><label style={labelStyle}>Provider or bureau name</label><input style={inputStyle} value={form.providerName || ''} maxLength={80} onChange={(e) => setForm((f) => ({ ...f, providerName: e.target.value }))} /></div>
          )}
          <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button className="btn btn-ghost btn-sm" onClick={() => setForm(null)}>Cancel</button>
            <button className="btn btn-acc btn-sm" disabled={busy} onClick={saveForm}>{form.id ? 'Save changes' : 'Add employer'}</button>
          </div>
        </div>
      )}
    </Card>
  );
}

function FragmentRow({ name, value, onChange }) {
  return (
    <>
      <div style={{ fontSize:16 }}>{name}</div>
      <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)', padding: '5px 8px' }} value={value} onChange={(e) => onChange(e.target.value)} placeholder="Payroll number" />
    </>
  );
}

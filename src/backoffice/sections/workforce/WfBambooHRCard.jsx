// src/backoffice/sections/workforce/WfBambooHRCard.jsx  (5.12.338, the BambooHR link)
//
// Workforce, Settings, BambooHR. ServOS keeps BambooHR up to date, one way: main position, location
// and pay, other sites, approved time off and signed onboarding documents. One connection for the
// whole company. Spec: "BambooHR link: spec (22 Dec 2026)".
//   1 Connect   the BambooHR web address and an API key (kept on the server, never shown again)
//   2 Match     BambooHR's own lists in drop downs: time off types, file folder, locations, job titles
//   3 People    matched by email then name; anyone else is picked here or added to BambooHR
//   4 Log       what was sent, previewed, blocked or failed, with Send again
// A new connection starts in Preview: BambooHR is read, nothing is written, until On is chosen.
// Server: supabase/functions/bamboohr. Rules: supabase/functions/_shared/bamboohrPlan.js.

import { useEffect, useMemo, useState } from 'react';
import { Card, Badge, inputStyle, labelStyle, th, td } from '../../../staff/wfUi';
import { localeString } from '../../../lib/venueDates';
import { activeRegionPack } from '../../../lib/regionPack';
import { holidayWord } from '../../../staff/payLaw';
import {
  bambooStatus, bambooConnect, bambooLists, bambooSaveMapping, bambooSetMode, bambooPair,
  bambooCreateEmployee, bambooRun, bambooResend, bambooSendOne, bambooInBamboo, bambooDisconnect,
} from '../../../lib/bamboohr';

// The holiday word follows the venue: Holiday (UK) or PTO (US).
const leaveWords = () => ({ holiday: holidayWord(activeRegionPack()), sick: 'Sick', unpaid: 'Unpaid', parental: 'Parental' });
const MODE_WORDS = {
  off: 'Off: nothing is read or sent.',
  preview: 'Preview: ServOS reads BambooHR and lists below what it would send. Nothing is written to BambooHR, except a person you choose Send now for.',
  on: 'On: each change is sent to BambooHR as it is saved, and checked again each night.',
};
const STATUS = {
  ok: ['green', 'Up to date'], preview: ['blue', 'Preview'], blocked: ['amber', 'Needs a match'], failed: ['red', 'Failed'],
  unmatched: ['amber', 'Not matched'], confirm: ['amber', 'Confirm match'], new: ['blue', 'Waiting'], leaver: ['grey', 'Left'],
};
const LOG_TONE = { sent: 'green', preview: 'blue', blocked: 'amber', failed: 'red', info: 'grey' };
const norm = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();
const box = { border: '1px solid var(--bdr)', borderRadius: 12, padding: 14, marginBottom: 12 };
const head = { fontSize: 15, fontWeight: 700, marginBottom: 8 };
const help = { fontSize: 16, color: 'var(--t3)', lineHeight: 1.6, maxWidth: 760 };

export default function WfBambooHRCard({ ctx, showToast }) {
  const loc = ctx?.locationId;
  const [st, setSt] = useState(undefined);
  const [lists, setLists] = useState(null);
  const [listsErr, setListsErr] = useState(null);
  const [map, setMap] = useState(null);
  const [busy, setBusy] = useState(false);
  const [domain, setDomain] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [showAll, setShowAll] = useState(false);

  async function load() {
    try { setSt(await bambooStatus(loc)); }
    catch (e) { setSt({ error: e.message }); }
  }
  async function loadLists() {
    setListsErr(null);
    try { setLists(await bambooLists(loc)); }
    catch (e) { setListsErr(e.message); }
  }
  useEffect(() => { if (loc) load(); else setSt({ error: 'Choose a site first.' }); }, [loc]);   // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (st?.connected && !lists) loadLists(); }, [st?.connected]);   // eslint-disable-line react-hooks/exhaustive-deps

  // The matches on screen: what was saved, with same-name suggestions filled in.
  useEffect(() => {
    if (!st?.connected || !lists) return;
    const saved = st.connection.mapping || {};
    const byName = (name, options) => options.find((o) => norm(o) === norm(name)) || '';
    const sites = {}, jobs = {}, timeOff = {};
    for (const s of lists.servosSites) sites[s.id] = saved.sites?.[s.id] || byName(s.name, lists.locations);
    for (const j of lists.servosJobs) jobs[norm(j)] = saved.jobs?.[norm(j)] || byName(j, lists.jobTitles);
    for (const k of lists.leaveTypes) timeOff[k] = saved.timeOff?.[k]?.id || '';
    // 5.12.343: new starters and leavers (both On unless switched off); the leaver status defaults to Terminated.
    const ended = (lists.employmentStatuses || []).find((o) => /terminat/i.test(o)) || '';
    setMap({
      sites, jobs, timeOff, fileCategory: saved.fileCategory || '',
      autoAdd: saved.autoAdd !== false, endLeavers: saved.endLeavers !== false,
      leaverStatus: saved.leaverStatus || ended, terminationType: saved.terminationType?.id || '', terminationReason: saved.terminationReason?.id || '',
    });
  }, [lists, JSON.stringify(st?.connection?.mapping || null)]);   // eslint-disable-line react-hooks/exhaustive-deps

  async function act(fn, done) {
    setBusy(true);
    try { const r = await fn(); if (r?.connected !== undefined) setSt(r); if (done) showToast?.(done, 'success'); return r; }
    catch (e) { showToast?.(e.message, 'error'); return null; }
    finally { setBusy(false); }
  }

  async function connect() {
    const r = await act(() => bambooConnect(loc, domain, apiKey), 'BambooHR connected. Preview: nothing is sent yet.');
    if (r) { setApiKey(''); setLists(null); }
  }
  function saveMapping() {
    const timeOff = {};
    for (const [k, id] of Object.entries(map.timeOff)) {
      const t = lists.timeOffTypes.find((x) => x.id === id);
      if (t) timeOff[k] = { id: t.id, units: t.units, name: t.name };
    }
    const opt = (list, id) => { const o = (list || []).find((x) => x.id === id); return o ? { id: o.id, name: o.name } : null; };
    return act(() => bambooSaveMapping(loc, {
      timeOff, fileCategory: map.fileCategory || null, sites: map.sites, jobs: map.jobs,
      autoAdd: map.autoAdd, endLeavers: map.endLeavers, leaverStatus: map.leaverStatus || null,
      terminationType: opt(lists.terminationTypes, map.terminationType), terminationReason: opt(lists.terminationReasons, map.terminationReason),
    }), 'Matches saved. Everyone will be checked again.');
  }
  function setMode(mode) {
    if (mode === 'on' && !window.confirm('Switch sending On?\n\nFrom now on ServOS writes to your BambooHR: position, location and pay changes, other sites, time off approved from today, signed documents, new hires and people who leave.\n\nCheck the Preview lines below first.')) return;
    act(() => bambooSetMode(loc, mode), mode === 'on' ? 'Sending is On.' : mode === 'preview' ? 'Preview: nothing is sent.' : 'BambooHR link is Off.');
  }
  function disconnect() {
    if (!window.confirm('Disconnect BambooHR? The key is removed from ServOS. Nothing in BambooHR changes.')) return;
    act(() => bambooDisconnect(loc), 'Disconnected').then(() => { setLists(null); setMap(null); });
  }

  const empName = useMemo(() => {
    const m = new Map((lists?.employees || []).map((e) => [e.id, e.name]));
    return (id) => m.get(id) || `BambooHR #${id}`;
  }, [lists]);
  const people = useMemo(() => {
    const list = st?.people || [];
    const order = { failed: 0, confirm: 1, unmatched: 2, blocked: 3, new: 4, preview: 5, ok: 6 };
    return [...list].sort((a, b) => (order[a.status] ?? 9) - (order[b.status] ?? 9) || a.name.localeCompare(b.name));
  }, [st]);
  const attention = people.filter((p) => ['failed', 'confirm', 'unmatched', 'blocked'].includes(p.status));
  const shown = showAll ? people : people.slice(0, Math.max(12, attention.length));
  const taken = new Set(people.map((p) => p.bambooId).filter(Boolean));

  return (
    <Card>
      <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 4 }}>BambooHR</div>
      <div style={{ ...help, marginBottom: 12 }}>
        Keeps BambooHR up to date from ServOS: each person&apos;s position, location and pay, their other sites, approved time off, signed documents, new hires and people who leave.
        Make these changes in ServOS from now on, not in BambooHR. This is for the whole company, every site.
      </div>

      {st === undefined && <div style={help}>Loading…</div>}
      {st?.error && <div style={{ fontSize: 16, color: 'var(--red)' }}>{st.error}</div>}

      {st && !st.error && !st.connected && (
        <div style={box}>
          <div style={head}>1. Connect</div>
          <div style={{ ...help, marginBottom: 10 }}>
            In BambooHR, signed in as an admin: click your photo (top right), then API keys, then Add new key. Copy the key and paste it here.
            ServOS keeps it on the server and never shows it again.
          </div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div style={{ minWidth: 260, flex: 1 }}>
              <label style={labelStyle}>BambooHR web address</label>
              <input style={inputStyle} value={domain} onChange={(e) => setDomain(e.target.value)} placeholder="yourcompany.bamboohr.com" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
            </div>
            <div style={{ minWidth: 260, flex: 1 }}>
              <label style={labelStyle}>API key</label>
              <input style={inputStyle} type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} autoComplete="off" spellCheck={false} />
            </div>
            <button className="btn btn-acc" disabled={busy || !domain.trim() || !apiKey.trim()} onClick={connect}>Connect</button>
          </div>
        </div>
      )}

      {st?.connected && (
        <>
          <div style={box}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 8 }}>
              <div style={{ fontSize: 16, fontWeight: 600 }}>Connected to {st.connection.domain}.bamboohr.com</div>
              <div style={{ flex: 1 }} />
              <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => act(() => bambooRun(loc), 'Checked')}>Check now</button>
              <button className="btn btn-ghost btn-sm" disabled={busy} onClick={disconnect}>Disconnect</button>
            </div>
            <label style={labelStyle}>Sending</label>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
              {['off', 'preview', 'on'].map((m) => (
                <button key={m} className={`btn btn-sm ${st.connection.mode === m ? 'btn-acc' : 'btn-ghost'}`} disabled={busy || st.connection.mode === m} onClick={() => setMode(m)}>
                  {m === 'off' ? 'Off' : m === 'preview' ? 'Preview' : 'On'}
                </button>
              ))}
            </div>
            <div style={help}>{MODE_WORDS[st.connection.mode]}</div>
            {st.connection.goLiveDate && <div style={{ ...help, marginTop: 4 }}>Time off is sent when approved on or after {st.connection.goLiveDate}.</div>}
            {st.connection.lastError && <div style={{ fontSize: 16, color: 'var(--red)', marginTop: 8 }}>{st.connection.lastError}</div>}
          </div>

          <div style={box}>
            <div style={head}>2. Match to BambooHR</div>
            {listsErr && <div style={{ fontSize: 16, color: 'var(--red)', marginBottom: 8 }}>Could not read BambooHR: {listsErr} <button className="btn btn-ghost btn-sm" onClick={loadLists}>Try again</button></div>}
            {!lists && !listsErr && <div style={help}>Reading BambooHR…</div>}
            {lists && map && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 12, marginBottom: 14 }}>
                  {lists.leaveTypes.map((k) => (
                    <div key={k}>
                      <label style={labelStyle}>{leaveWords()[k] || k} time off goes to</label>
                      <select style={inputStyle} value={map.timeOff[k] || ''} onChange={(e) => setMap({ ...map, timeOff: { ...map.timeOff, [k]: e.target.value } })}>
                        <option value="">Not sent</option>
                        {lists.timeOffTypes.map((t) => <option key={t.id} value={t.id}>{t.name} ({t.units})</option>)}
                      </select>
                    </div>
                  ))}
                  <div>
                    <label style={labelStyle}>Signed documents go to the folder</label>
                    <select style={inputStyle} value={map.fileCategory || ''} onChange={(e) => setMap({ ...map, fileCategory: e.target.value })}>
                      <option value="">Not sent</option>
                      {lists.fileCategories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 12, marginBottom: 14 }}>
                  {lists.servosSites.map((s) => (
                    <div key={s.id}>
                      <label style={labelStyle}>Site {s.name} is the BambooHR location</label>
                      <select style={inputStyle} value={map.sites[s.id] || ''} onChange={(e) => setMap({ ...map, sites: { ...map.sites, [s.id]: e.target.value } })}>
                        <option value="">Choose…</option>
                        {lists.locations.map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    </div>
                  ))}
                  {lists.servosJobs.map((j) => (
                    <div key={j}>
                      <label style={labelStyle}>Position {j} is the BambooHR job title</label>
                      <select style={inputStyle} value={map.jobs[norm(j)] || ''} onChange={(e) => setMap({ ...map, jobs: { ...map.jobs, [norm(j)]: e.target.value } })}>
                        <option value="">Choose…</option>
                        {lists.jobTitles.map((o) => <option key={o} value={o}>{o}</option>)}
                      </select>
                    </div>
                  ))}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 12, marginBottom: 14 }}>
                  <div>
                    <label style={{ ...labelStyle, display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input type="checkbox" checked={!!map.autoAdd} onChange={(e) => setMap({ ...map, autoAdd: e.target.checked })} /> Add new hires to BambooHR
                    </label>
                    <div style={help}>Someone added in ServOS after sending is On, with no BambooHR match after 30 minutes, is added with their name, work email and hire date.</div>
                  </div>
                  <div>
                    <label style={{ ...labelStyle, display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input type="checkbox" checked={!!map.endLeavers} onChange={(e) => setMap({ ...map, endLeavers: e.target.checked })} /> End people who leave in BambooHR
                    </label>
                    <div style={help}>Someone who leaves in ServOS is ended in BambooHR, dated their last day. If they come back, their status before comes back.</div>
                  </div>
                  {map.endLeavers && (
                    <>
                      <div>
                        <label style={labelStyle}>People who leave get the employment status</label>
                        <select style={inputStyle} value={map.leaverStatus || ''} onChange={(e) => setMap({ ...map, leaverStatus: e.target.value })}>
                          <option value="">Choose…</option>
                          {(lists.employmentStatuses || []).map((o) => <option key={o} value={o}>{o}</option>)}
                        </select>
                      </div>
                      <div>
                        <label style={labelStyle}>Termination type</label>
                        <select style={inputStyle} value={map.terminationType || ''} onChange={(e) => setMap({ ...map, terminationType: e.target.value })}>
                          <option value="">Not set</option>
                          {(lists.terminationTypes || []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                        </select>
                      </div>
                      <div>
                        <label style={labelStyle}>Termination reason</label>
                        <select style={inputStyle} value={map.terminationReason || ''} onChange={(e) => setMap({ ...map, terminationReason: e.target.value })}>
                          <option value="">Not set</option>
                          {(lists.terminationReasons || []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
                        </select>
                      </div>
                    </>
                  )}
                </div>

                <div style={{ ...help, marginBottom: 12 }}>
                  {lists.positionsTable
                    ? <>Other sites go to your BambooHR table with Position and Site fields{lists.positionsTable.hasRate ? ', with the pay rate' : ''}{lists.positionsTable.hasEnd ? ', ended when a site is removed' : ''}.</>
                    : <span style={{ color: 'var(--amber)' }}>For people who work at more than one site: in BambooHR, Settings, add a table called ServOS positions with the fields Position, Site, Rate, Start date and End date. Until then, other sites are not sent.</span>}
                </div>
                <button className="btn btn-acc btn-sm" disabled={busy} onClick={saveMapping}>Save matches</button>
              </>
            )}
          </div>

          <div style={box}>
            <div style={head}>3. People</div>
            <div style={{ ...help, marginBottom: 10 }}>
              Matched by email, then by name. Pick the right BambooHR person for anyone not matched{st.connection.mode === 'on' ? ', or add them to BambooHR' : ''}.
              {attention.length ? ` ${attention.length} need${attention.length === 1 ? 's' : ''} a look.` : ''}
            </div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead><tr><th style={th}>Name</th><th style={th}>Sites</th><th style={th}>BambooHR person</th><th style={th}>State</th><th style={th} /></tr></thead>
                <tbody>
                  {shown.map((p) => {
                    const [tone, word] = STATUS[p.status] || ['grey', p.status];
                    return (
                      <tr key={p.key}>
                        <td style={td}><div style={{ fontWeight: 600 }}>{p.name}</div>{p.job && <div style={{ color: 'var(--t3)' }}>{p.job}</div>}</td>
                        <td style={td}>{p.left ? `Left${p.leaverDate ? ` ${p.leaverDate}` : ''}` : p.sites.join(', ')}</td>
                        <td style={td}>
                          {lists ? (
                            <select style={{ ...inputStyle, minWidth: 200 }} disabled={busy} value={p.bambooId || ''} onChange={(e) => { const v = e.target.value; if (st.connection.mode === 'on' && v && !window.confirm(`Match ${p.name} to ${empName(v)}?\n\nSending is On: their position, pay, time off and signed documents go to that BambooHR person now.`)) return; act(() => bambooPair(loc, p.key, v), 'Match saved'); }}>
                              <option value="">Not in BambooHR</option>
                              {lists.employees.filter((e) => e.id === p.bambooId || !taken.has(e.id)).map((e) => <option key={e.id} value={e.id}>{e.name}{e.email ? ` (${e.email})` : ''}</option>)}
                            </select>
                          ) : (p.bambooId ? empName(p.bambooId) : 'Not matched')}
                          {p.matchedBy === 'name' && <div style={{ color: 'var(--amber)', marginTop: 4 }}>Matched by name only: nothing is sent until you confirm</div>}
                        </td>
                        <td style={td}><Badge tone={tone}>{word}</Badge>{p.note && <div style={{ color: 'var(--t3)', marginTop: 4, maxWidth: 320 }}>{p.note}</div>}</td>
                        <td style={{ ...td, whiteSpace: 'nowrap' }}>
                          {p.bambooId && p.matchedBy === 'name' && <button className="btn btn-acc btn-sm" disabled={busy} onClick={() => window.confirm(`Is ${empName(p.bambooId)} in BambooHR the same person as ${p.name}?`) && act(() => bambooPair(loc, p.key, p.bambooId), 'Match confirmed')}>Confirm</button>}
                          {!p.bambooId && st.connection.mode === 'on' && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => window.confirm(`Add ${p.name} to BambooHR as a new employee?`) && act(() => bambooCreateEmployee(loc, p.key), 'Added to BambooHR')}>Add to BambooHR</button>}
                          {p.bambooId && st.connection.mode === 'preview' && p.status === 'preview' && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => window.confirm(`Send ${p.name}'s changes to BambooHR now?\n\nOnly this person is sent. Use it to try the link with one person before switching On.`) && act(() => bambooSendOne(loc, p.key), 'Sent')}>Send now</button>}
                          {(p.cutOff > 0 || (p.status === 'blocked' && /by hand|may already be in BambooHR/.test(p.note || ''))) && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => window.confirm(`Is everything flagged for ${p.name} done in BambooHR?\n\nOnly press OK when every item flagged for ${p.name} is right in BambooHR:\n- cut off sends are there\n- anything that should not be there is taken off\n- anything to change is changed\n\nServOS then marks all of them as done and will not send them again.`) && act(() => bambooInBamboo(loc, p.key), 'Marked as in BambooHR')}>It is in BambooHR</button>}
                          {p.bambooId && (['failed', 'blocked'].includes(p.status) || p.cutOff > 0) && <button className="btn btn-ghost btn-sm" disabled={busy} onClick={() => (!p.cutOff || window.confirm(`Only if you checked BambooHR and it is NOT there.\n\nA send for ${p.name} was cut off; Send again sends it again.`)) && act(() => bambooResend(loc, p.key), 'Checked again')}>Send again</button>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {people.length > shown.length && <button className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => setShowAll(true)}>Show all {people.length} people</button>}
          </div>

          <div style={box}>
            <div style={head}>4. Log</div>
            {!st.log.length && <div style={help}>Nothing yet. People are checked within 5 minutes, or press Check now.</div>}
            {st.log.map((l) => (
              <div key={l.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '6px 0', borderBottom: '1px solid var(--bdr)', fontSize: 16 }}>
                <div style={{ color: 'var(--t3)', whiteSpace: 'nowrap', minWidth: 150 }}>{localeString(new Date(l.created_at), { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</div>
                <Badge tone={LOG_TONE[l.status] || 'grey'}>{l.status === 'preview' ? 'Would send' : l.status === 'info' ? 'Note' : l.status === 'blocked' ? 'Needs a match' : l.status === 'sent' ? 'Sent' : 'Failed'}</Badge>
                <div style={{ flex: 1 }}>{l.summary}{l.detail?.date ? ` (from ${l.detail.date})` : ''}</div>
              </div>
            ))}
          </div>
        </>
      )}
    </Card>
  );
}

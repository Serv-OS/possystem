// src/backoffice/sections/workforce/WfTraining.jsx
//
// Workforce › Training (v5.5.999, TRAINING_MODULE_PLAN.md slice 1) — build
// training MODULES (an ordered task list + a deadline), assign them by
// POSITION or by person, and watch completion. Staff do the training in the
// STAFF APP (?mode=staff → Tasks); ticks are stamped server-side by the
// staff-portal fn, so the matrix here is read from the same rows.

import { useState, useEffect, useMemo } from 'react';
import { localeDateString } from '../../../lib/venueDates';
import { Icon } from '../../../components/ServOSIcons';
import { Card, EmptyState, Badge, th, td, inputStyle, labelStyle, initials, LoadingCard } from '../../../staff/wfUi';
import * as wf from '../../../staff/wfData';
import { activeText, activeWord } from '../../../lib/venueWords.js';   // 5.12.311: UK and US words

const todayIso = () => new Date().toISOString().slice(0, 10);
const fmtDate = iso => iso ? localeDateString(new Date(iso + 'T00:00:00'), { day: 'numeric', month: 'short' }) : '—';   // 5.12.57: the venue's way
const newTaskId = () => `t-${Date.now()}-${Math.floor(Math.random() * 1e4)}`;

function assignmentState(a) {
  if (a.status === 'complete') return ['Complete', 'green'];
  if (a.dueDate && a.dueDate < todayIso()) return ['Overdue', 'red'];
  if ((a.tasksDone || []).length > 0) return ['In progress', 'blue'];
  return ['Assigned', 'grey'];
}

export default function WfTraining({ ctx, staff, leavers = [], roles, showToast }) {
  const [mods, setMods] = useState([]);
  const [assigns, setAssigns] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null);     // module being built/edited (object), or 'new'
  const [assigning, setAssigning] = useState(null); // module being assigned
  const roleList = useMemo(() => roles?.list || [], [roles]);

  async function reload() {
    const [m, a] = await Promise.all([
      wf.loadTrainingModules(ctx.locationId),
      wf.loadTrainingAssignments(ctx.locationId),
    ]);
    setMods(m || []); setAssigns(a || []);
  }
  useEffect(() => {
    let live = true;
    setLoading(true);
    reload().finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ctx?.locationId]);

  const byModule = useMemo(() => {
    const m = new Map();
    assigns.forEach(a => { if (!m.has(a.moduleId)) m.set(a.moduleId, []); m.get(a.moduleId).push(a); });
    return m;
  }, [assigns]);
  const staffById = useMemo(() => Object.fromEntries((staff || []).map(s => [s.id, s])), [staff]);
  // 5.12.91 (HR feedback batch 2, 24 Nov 2026: former employees still showed as Assigned, one of them
  // as "Unknown"). Training given to someone who has since left is kept, but shown apart under
  // Leavers with their name, and it no longer counts in the module's complete and overdue numbers.
  const leaverById = useMemo(() => Object.fromEntries((leavers || []).map(s => [s.id, s])), [leavers]);
  const hasLeft = a => !staffById[a.staffId] && (!!leaverById[a.staffId] || (staff || []).length > 0);
  const [leftOpen, setLeftOpen] = useState({});   // module id: is its Leavers list open

  async function saveModule(mod) {
    try {
      await wf.saveTrainingModule(mod, ctx.locationId, ctx.orgId);
      setEditing(null);
      await reload();
      showToast('Training module saved', 'success');
    } catch (e) { showToast(e.message || 'Could not save the module', 'error'); }
  }

  async function doAssign(module, staffIds) {
    try {
      await wf.assignTraining(module, staffIds, ctx.locationId, ctx.orgId, ctx?.actor?.name);
      setAssigning(null);
      await reload();
      // Tell them: email + it is already in their app.
      const due = new Date(); due.setDate(due.getDate() + (module.dueDays || 14));
      const res = await Promise.allSettled(staffIds.map(id =>
        wf.notifyTrainingAssigned(id, module.name, due.toISOString().slice(0, 10))));
      const emailed = res.filter(r => r.status === 'fulfilled' && r.value?.sentTo).length;
      showToast(`Assigned to ${staffIds.length} ${staffIds.length === 1 ? 'person' : 'people'}${emailed ? ` · ${emailed} emailed` : ''} — it is in their staff app now`, 'success');
    } catch (e) { showToast(e.message || 'Could not assign', 'error'); }
  }

  if (loading) return <LoadingCard label="Loading training…" />;

  return (
    <>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
        <div>
          <div style={{ fontSize: 17, fontWeight: 700 }}>Training</div>
          <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 2 }}>Build modules, assign them by position or person. Staff complete them in the staff app.</div>
        </div>
        <button className="btn btn-acc" onClick={() => setEditing('new')}><Icon name="plus" size={14} /> New module</button>
      </div>

      {mods.length === 0 ? (
        <EmptyState icon="clipboard" title="No training modules yet" body={activeText('Create your first module — e.g. “[[New starter]] basics”: a short list of tasks with a deadline. Check “apply to [[new starters]]” and everyone you onboard gets it automatically.')} />
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          {mods.map(mod => {
            const every = byModule.get(mod.id) || [];
            const list = every.filter(a => !hasLeft(a));
            const left = every.filter(hasLeft);
            const complete = list.filter(a => a.status === 'complete').length;
            const overdue = list.filter(a => a.status !== 'complete' && a.dueDate && a.dueDate < todayIso()).length;
            return (
              <Card key={mod.id}>
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: 220 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span style={{ fontSize: 15, fontWeight: 700 }}>{mod.name}</span>
                      {mod.status === 'draft' && <Badge tone="amber">Draft</Badge>}
                      {mod.autoAssign && <Badge tone="blue">{activeWord('New starters')}{mod.autoAssignRoles.length ? `: ${mod.autoAssignRoles.map(k => roles?.map?.[k]?.lbl || k).join(', ')}` : ''}</Badge>}
                    </div>
                    {mod.description && <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 4, lineHeight: 1.5 }}>{mod.description}</div>}
                    <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 6 }}>
                      {(mod.attachments?.length || 0) > 0 && <>{mod.attachments.length} material{mod.attachments.length === 1 ? '' : 's'} · </>}{mod.content ? 'written content · ' : ''}{mod.tasks.length > 0 && <>{mod.tasks.length} checklist point{mod.tasks.length === 1 ? '' : 's'} · </>}due {mod.dueDays} days after assignment
                      {list.length > 0 && <> · <b style={{ color: 'var(--t2)' }}>{complete}/{list.length} complete</b>{overdue > 0 && <b style={{ color: 'var(--red)' }}> · {overdue} overdue</b>}</>}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button className="btn btn-acc btn-sm" onClick={() => setAssigning(mod)}><Icon name="team" size={13} /> Assign</button>
                    <button className="btn btn-ghost btn-sm" onClick={() => setEditing(mod)}><Icon name="edit" size={13} /> Edit</button>
                    <button className="btn btn-ghost btn-sm" style={{ color: 'var(--t4)' }} title="Archive this module (assignments are kept)"
                      onClick={async () => { if (window.confirm(`Archive “${mod.name}”?`)) { await wf.archiveTrainingModule(mod.id).catch(e => showToast(e.message, 'error')); reload(); } }}>
                      <Icon name="close" size={13} />
                    </button>
                  </div>
                </div>
                {list.length > 0 && (
                  <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 12 }}>
                    <thead><tr><th style={th}>Person</th><th style={th}>Progress</th><th style={th}>Due</th><th style={th}>Status</th></tr></thead>
                    <tbody>
                      {list.map(a => {
                        const p = staffById[a.staffId];
                        const [lbl, tone] = assignmentState(a);
                        return (
                          <tr key={a.id}>
                            <td style={td}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 600 }}><span style={{ minWidth:32, minHeight:32, borderRadius: 7, background: 'var(--inset)', border: '1px solid var(--inset-border)', display: 'grid', placeItems: 'center', fontSize:15, fontWeight: 700, color: 'var(--t2)' }}>{initials(p?.name)}</span>{p?.name || 'Unknown'}</span></td>
                            <td style={td} className="mono">{(a.tasksDone || []).length}/{mod.tasks.length}</td>
                            <td style={td} className="mono">{fmtDate(a.dueDate)}</td>
                            <td style={td}><Badge tone={tone}>{lbl}</Badge></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
                {left.length > 0 && (
                  <div style={{ marginTop: 10 }}>
                    <button className="btn btn-ghost btn-xs" onClick={() => setLeftOpen(o => ({ ...o, [mod.id]: !o[mod.id] }))}>
                      {leftOpen[mod.id] ? 'Hide' : 'Show'} {activeWord('leavers')} ({left.length})
                    </button>
                    {leftOpen[mod.id] && (
                      <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 8 }}>
                        <tbody>
                          {left.map(a => {
                            const p = leaverById[a.staffId];
                            const [lbl, tone] = a.status === 'complete' ? ['Complete', 'green'] : ['Not finished', 'grey'];
                            return (
                              <tr key={a.id}>
                                <td style={{ ...td, color: 'var(--t3)' }}><span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 600 }}><span style={{ minWidth:32, minHeight:32, borderRadius: 7, background: 'var(--inset)', border: '1px solid var(--inset-border)', display: 'grid', placeItems: 'center', fontSize:15, fontWeight: 700, color: 'var(--t4)' }}>{initials(p?.name || '')}</span>{p?.name || 'Former team member'}</span></td>
                                <td style={{ ...td, color: 'var(--t4)', fontSize:15 }}>{p?.leaverDate ? `Left ${fmtDate(String(p.leaverDate).slice(0, 10))}` : 'Left'}</td>
                                <td style={{ ...td, color: 'var(--t4)' }} className="mono">{(a.tasksDone || []).length}/{mod.tasks.length}</td>
                                <td style={td}><Badge tone={tone}>{lbl}</Badge></td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      )}

      {editing && (
        <ModuleModal
          module={editing === 'new' ? null : editing}
          roleList={roleList} roles={roles} ctx={ctx}
          onSave={saveModule} onClose={() => setEditing(null)}
        />
      )}
      {assigning && (
        <AssignModal
          module={assigning} staff={staff} roles={roles}
          already={new Set((byModule.get(assigning.id) || []).map(a => a.staffId))}
          onAssign={doAssign} onClose={() => setAssigning(null)}
        />
      )}
    </>
  );
}

// ── module builder ───────────────────────────────────────────────────────────
function ModuleModal({ module: mod, roleList, roles, ctx, onSave, onClose }) {
  const [name, setName] = useState(mod?.name || '');
  const [description, setDescription] = useState(mod?.description || '');
  const [dueDays, setDueDays] = useState(String(mod?.dueDays ?? 14));
  const [autoAssign, setAutoAssign] = useState(!!mod?.autoAssign);
  const [autoRoles, setAutoRoles] = useState(mod?.autoAssignRoles || []);
  const [tasks, setTasks] = useState(mod?.tasks?.length ? mod.tasks : []);
  const [content, setContent] = useState(mod?.content || '');
  const [files, setFiles] = useState(mod?.attachments || []);
  const [uploading, setUploading] = useState(false);
  const [upErr, setUpErr] = useState('');

  const setTask = (i, k, v) => setTasks(ts => ts.map((t, j) => j === i ? { ...t, [k]: v } : t));
  // Real training needs SOMETHING to learn from — written content or a
  // material. A bare checklist isn't training.
  const valid = name.trim().length > 1 && (content.trim() || files.length > 0);

  const addFiles = async (list) => {
    const picked = Array.from(list || []);
    if (!picked.length) return;
    setUploading(true); setUpErr('');
    try {
      for (const f of picked) {
        if (f.size > 25 * 1024 * 1024) { setUpErr(`${f.name} is over 25MB`); continue; }
        const { path, name: nm } = await wf.uploadTrainingFile(f, ctx.locationId);
        setFiles(cur => [...cur, { id: newTaskId(), name: nm, path }]);
      }
    } catch (e) { setUpErr(e.message || 'Upload failed'); }
    finally { setUploading(false); }
  };

  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 560, maxHeight: '86vh', overflowY: 'auto' }}>
        <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>{mod ? 'Edit module' : 'New training module'}</div>
        <div style={{ fontSize:16, color: 'var(--t3)', marginBottom: 16 }}>A module is a short course: tasks the person works through in the staff app, with a deadline.</div>

        <label style={labelStyle}>Module name</label>
        <input style={inputStyle} value={name} onChange={e => setName(e.target.value)} placeholder={activeText('e.g. [[New starter]] basics')} autoFocus />

        <label style={{ ...labelStyle, marginTop: 12 }}>Description (optional)</label>
        <textarea style={{ ...inputStyle, height: 'auto', minHeight: 56, padding: '9px 12px', resize: 'vertical' }} value={description} onChange={e => setDescription(e.target.value)} placeholder="What this training covers and why it matters." />

        <label style={{ ...labelStyle, marginTop: 12 }}>Training content</label>
        <textarea
          style={{ ...inputStyle, height: 'auto', minHeight: 150, padding: '10px 12px', resize: 'vertical', lineHeight: 1.6 }}
          value={content} onChange={e => setContent(e.target.value)}
          placeholder={'What they need to know. Write it out in full \u2014 this is what they read and then agree they have understood.\n\ne.g. The 14 allergens, how we handle a customer allergy request, who to ask if you are unsure, and what we never do.'}
        />

        <label style={{ ...labelStyle, marginTop: 12 }}>Materials</label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {files.map(f => (
            <div key={f.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '7px 10px', borderRadius: 9, background: 'var(--inset)', border: '1px solid var(--inset-border)' }}>
              <Icon name="tag" size={13} />
              <span style={{ flex: 1, fontSize:17, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
              <button className="btn btn-ghost btn-xs" style={{ color: 'var(--t4)' }} onClick={() => setFiles(cur => cur.filter(x => x.id !== f.id))}><Icon name="close" size={12} /></button>
            </div>
          ))}
        </div>
        <label className="btn btn-ghost btn-sm" style={{ marginTop: 8, display: 'inline-flex', cursor: uploading ? 'default' : 'pointer' }}>
          <Icon name="plus" size={13} /> {uploading ? 'Uploading…' : 'Add a document, slide deck or video'}
          <input type="file" multiple style={{ display: 'none' }} disabled={uploading} onChange={e => { addFiles(e.target.files); e.target.value = ''; }} />
        </label>
        {upErr && <div style={{ color: 'var(--red)', fontSize:15, fontWeight: 600, marginTop: 6 }}>{upErr}</div>}
        <div style={{ fontSize:15, color: 'var(--t4)', marginTop: 6, lineHeight: 1.5 }}>
          Staff must OPEN every material before they can confirm the training \u2014 the app tracks it.
        </div>

        <label style={{ ...labelStyle, marginTop: 14 }}>Checklist (optional)</label>
        <div style={{ fontSize:15, color: 'var(--t4)', marginBottom: 6, lineHeight: 1.5 }}>Extra points they check off as they go. The confirmation at the end is what completes the module.</div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          {tasks.map((t, i) => (
            <div key={t.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
              <span className="mono" style={{ fontSize:15, color: 'var(--t4)', marginTop: 12, width: 18, textAlign: 'right' }}>{i + 1}.</span>
              <div style={{ flex: 1 }}>
                <input style={inputStyle} value={t.title} onChange={e => setTask(i, 'title', e.target.value)} placeholder={`Task ${i + 1} — e.g. Read the allergen guide`} />
                <input style={{ ...inputStyle, marginTop: 5, fontSize:15 }} value={t.detail || ''} onChange={e => setTask(i, 'detail', e.target.value)} placeholder="Detail (optional) — where to find it, what good looks like" />
              </div>
              <button className="btn btn-ghost btn-xs" style={{ marginTop: 8, color: 'var(--t4)' }} onClick={() => setTasks(ts => ts.filter((_, j) => j !== i))}><Icon name="close" size={12} /></button>
            </div>
          ))}
        </div>
        <button className="btn btn-ghost btn-sm" style={{ marginTop: 8 }} onClick={() => setTasks(ts => [...ts, { id: newTaskId(), title: '', detail: '' }])}><Icon name="plus" size={13} /> Add checklist point</button>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12, marginTop: 14 }}>
          <div>
            <label style={labelStyle}>Due (days after assignment)</label>
            <input style={{ ...inputStyle, fontFamily: 'var(--font-mono)' }} type="number" min="1" max="365" value={dueDays} onChange={e => setDueDays(e.target.value)} />
          </div>
        </div>

        <label style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginTop: 14, cursor: 'pointer', fontSize:16 }}>
          <input type="checkbox" checked={autoAssign} onChange={e => setAutoAssign(e.target.checked)} style={{ marginTop: 3 }} />
          <span>
            <b>Apply to {activeWord('new starters')} automatically</b>
            <span style={{ display: 'block', fontSize:15, color: 'var(--t3)', marginTop: 2 }}>Assigned the moment onboarding starts. Leave all positions unchecked to apply to everyone.</span>
          </span>
        </label>
        {autoAssign && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 8 }}>
            {roleList.map(r => {
              const on = autoRoles.includes(r.key);
              return (
                <button key={r.key} type="button" className={on ? 'btn btn-acc btn-sm' : 'btn btn-ghost btn-sm'} style={{ borderRadius: 999 }}
                  onClick={() => setAutoRoles(cur => on ? cur.filter(k => k !== r.key) : [...cur, r.key])}>
                  {r.lbl || roles?.map?.[r.key]?.lbl || r.key}
                </button>
              );
            })}
          </div>
        )}

        <div style={{ display: 'flex', gap: 8, marginTop: 18, justifyContent: 'flex-end' }}>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button>
          <button className="btn btn-acc btn-sm" disabled={!valid}
            onClick={() => onSave({
              ...(mod || {}), name: name.trim(), description: description.trim(),
              content: content.trim(), attachments: files,
              dueDays, autoAssign, autoAssignRoles: autoAssign ? autoRoles : [],
              tasks: tasks.filter(t => t.title.trim()).map(t => ({ id: t.id, title: t.title.trim(), detail: (t.detail || '').trim() || null })),
              status: 'active',
            })}>
            <Icon name="check" size={13} /> Save module
          </button>
        </div>
      </div>
    </div>
  );
}

// ── assignment: by position, or hand-picked ─────────────────────────────────
function AssignModal({ module: mod, staff, roles, already, onAssign, onClose }) {
  const [selected, setSelected] = useState(new Set());
  const roleList = roles?.list || [];
  const toggle = id => setSelected(cur => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const pickRole = key => setSelected(cur => {
    const n = new Set(cur);
    (staff || []).filter(s => s.role === key && !already.has(s.id)).forEach(s => n.add(s.id));
    return n;
  });
  const eligible = (staff || []).filter(s => s.status !== 'leaver');
  return (
    <div className="modal-back" onClick={e => e.target === e.currentTarget && onClose()}>
      <div className="modal-box" style={{ maxWidth: 480, maxHeight: '86vh', overflowY: 'auto' }}>
        <div style={{ fontSize: 17, fontWeight: 700, marginBottom: 4 }}>Assign “{mod.name}”</div>
        <div style={{ fontSize:16, color: 'var(--t3)', marginBottom: 14 }}>Due {mod.dueDays} days from today. It appears in their staff app immediately.</div>

        <label style={labelStyle}>Add everyone in a position</label>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 14 }}>
          {roleList.map(r => (
            <button key={r.key} type="button" className="btn btn-ghost btn-sm" style={{ borderRadius: 999 }} onClick={() => pickRole(r.key)}>
              + {r.lbl || r.key}
            </button>
          ))}
        </div>

        <label style={labelStyle}>People</label>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
          {eligible.map(s => {
            const done = already.has(s.id);
            const on = selected.has(s.id);
            return (
              <label key={s.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '7px 10px', borderRadius: 10, background: on ? 'var(--inset)' : 'transparent', cursor: done ? 'default' : 'pointer', opacity: done ? 0.5 : 1 }}>
                <input type="checkbox" disabled={done} checked={on || done} onChange={() => toggle(s.id)} />
                <span style={{ flex: 1, fontSize:17, fontWeight: 600 }}>{s.name}</span>
                <span style={{ fontSize:15, color: 'var(--t4)' }}>{roles?.map?.[s.role]?.lbl || s.role}{done ? ' · already assigned' : ''}</span>
              </label>
            );
          })}
        </div>

        <div style={{ display: 'flex', gap: 8, marginTop: 18, justifyContent: 'flex-end' }}>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>Cancel</button>
          <button className="btn btn-acc btn-sm" disabled={!selected.size} onClick={() => onAssign(mod, [...selected])}>
            <Icon name="check" size={13} /> Assign to {selected.size || '—'}
          </button>
        </div>
      </div>
    </div>
  );
}

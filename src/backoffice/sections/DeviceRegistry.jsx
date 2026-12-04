import { useState, useEffect } from 'react';
import { useStore } from '../../store';
import { supabase, isMock, getLocationId } from '../../lib/supabase';
import { reportSave } from '../../lib/saveHealth';
import { issuePairingCodeWithFallback, formatPairingCode } from '../../lib/deviceFence';
import { pairingCodeState, canIssueNewCode, replaceCodeWarning } from '../../lib/pairingCodeState';
import { masterSetupReport } from '../../lib/masterTill';
import { Icon } from '../../components/ServOSIcons';
import { stripEmoji } from '../../lib/emojiIcons';

// 12 Oct 2026 (Preston, D9): the master till set up, said plainly above the device list. The
// master till is the one that sends QR, online and kiosk orders to the kitchen. A venue with
// none, or with a master that is off or running as a normal till, used to find out when an
// order did not arrive. Words only: nothing is enforced and there is no schema change.
const MASTER_LINE = {
  error: { background:'#fef2f2', color:'#dc2626', border:'1px solid #fecaca' },
  warn:  { background:'rgba(234,179,8,0.1)', color:'#ca8a04', border:'1px solid #ca8a04' },
  ok:    { background:'var(--bg3)', color:'var(--t2)', border:'1px solid var(--bdr)' },
};
// The two small reads the master till lines need: which profiles are master, and when each
// device was last seen. readAt is the moment of the read, so "last seen" is measured against
// it and does not drift while the screen stays open. A read that fails says nothing rather
// than warn wrongly (lib/masterTill.js masterSetupReport gives no lines for a null list).
async function readMasterFacts(locId) {
  try {
    const [profs, beats] = await Promise.all([
      supabase.from('device_profiles').select('id, is_master').eq('location_id', locId),
      supabase.from('device_heartbeats').select('device_id, role, last_seen').eq('location_id', locId),
    ]);
    return { profiles: profs.error ? null : (profs.data || []), heartbeats: beats.error ? null : (beats.data || []), readAt: Date.now() };
  } catch { return null; }
}

const DEFAULT_PRODUCTION_CENTRES = [
  { id:'pc1', name:'Hot kitchen',  icon:'🔥' },
  { id:'pc2', name:'Cold section', icon:'❄️'  },
  { id:'pc3', name:'Pizza oven',   icon:'🍕' },
  { id:'pc4', name:'Bar',          icon:'🍸' },
  { id:'pc5', name:'Expo / pass',  icon:'📋' },
];

function getProductionCentres() {
  try {
    const stored = JSON.parse(localStorage.getItem('rpos-print-routing') || 'null');
    // Use user-created centres if they exist, otherwise fall back to defaults
    return stored?.centres?.length ? stored.centres : DEFAULT_PRODUCTION_CENTRES;
  } catch { return DEFAULT_PRODUCTION_CENTRES; }
}

// Database fence stage 1 (contract A6): pairing codes come from the SERVER
// (issue_pairing_code: 12 symbols, about 60 bits, a year since 23 Sep 2026). This browser made code
// (Math.random, 90,000 values) is the FENCE STAGE 1 FALLBACK only, used while 20260919a1
// is not run. Delete ADJECTIVES and genCode once 20260919b has run.
const ADJECTIVES = ['APPLE','BAKER','CEDAR','DONUT','EMBER','FROST','GROVE','HONEY','IVORY','JAZZY'];
const genCode = () => `${ADJECTIVES[Math.floor(Math.random()*10)]}-${Math.floor(1000+Math.random()*9000)}`;

const DEVICE_TYPES = [
  { id:'pos',      label:'POS Terminal',     icon:'monitor' },
  { id:'kds',      label:'Kitchen Display',  icon:'tv' },
  { id:'kiosk',    label:'Self-service Kiosk',icon:'square' },
  { id:'handheld', label:'Handheld',         icon:'phone' },
  // v5.7.40: the Time Clock finally has its own type. Until now a clock only
  // worked by borrowing a browser's existing POS pairing (invisible, unfindable
  // in this screen), and the iPad Time Clock app had no way in at all. A clock
  // needs no profile, no prep centre and no printer: it is a PIN pad.
  { id:'clock',    label:'Time Clock',       icon:'clock' },
];

const DEFAULT_PROFILES = [
  { id:'prof-1', name:'Main counter' },
  { id:'prof-2', name:'Bar terminal' },
  { id:'prof-3', name:'Server handheld' },
];
// getProfiles reads from localStorage which is kept in sync with Supabase device_profiles by SyncBridge

const S = {
  page: { padding:'32px 40px', maxWidth:860 },
  h1: { fontSize:22, fontWeight:800, marginBottom:4, color:'var(--t1)' },
  sub: { fontSize:13, color:'var(--t3)', marginBottom:32 },
  card: { background:'var(--bg1)', border:'1px solid var(--bdr)', borderRadius:12, padding:24, marginBottom:20 },
  btn: { padding:'9px 18px', borderRadius:8, border:'none', cursor:'pointer', fontSize:13, fontWeight:700, fontFamily:'inherit' },
  btnPrimary: { background:'var(--acc)', color:'#fff' },
  btnGhost: { background:'var(--bg3)', color:'var(--t2)', border:'1px solid var(--bdr)' },
  btnDanger: { background:'#fef2f2', color:'#dc2626', border:'1px solid #fecaca' },
  input: { width:'100%', padding:'9px 12px', borderRadius:8, border:'1px solid var(--bdr)', background:'var(--bg)', color:'var(--t1)', fontSize:13, fontFamily:'inherit', outline:'none', boxSizing:'border-box' },
  label: { fontSize:12, fontWeight:600, color:'var(--t3)', marginBottom:4, display:'block' },
};

function getProfiles() {
  try { return JSON.parse(localStorage.getItem('rpos-device-profiles') || 'null') || DEFAULT_PROFILES; }
  catch { return DEFAULT_PROFILES; }
}

function getPrinters() {
  try { return JSON.parse(localStorage.getItem('rpos-printers') || '[]'); } catch { return []; }
}

function PrinterSelect({ value, onChange, placeholder = 'No receipt printer' }) {
  const [printers, setPrinters] = useState(getPrinters);
  useEffect(() => {
    const handler = () => setPrinters(getPrinters());
    window.addEventListener('rpos-printers-updated', handler);
    return () => window.removeEventListener('rpos-printers-updated', handler);
  }, []);
  return (
    <select style={S.input} value={value || ''} onChange={e => onChange(e.target.value)}>
      <option value="">{placeholder}</option>
      {printers.map(p => <option key={p.id} value={p.id}>{p.name}{p.location ? ` (${p.location})` : ''}</option>)}
    </select>
  );
}

function ProfileSelect({ value, onChange }) {
  const [profiles, setProfiles] = useState(() => {
    try {
      const stored = JSON.parse(localStorage.getItem('rpos-device-profiles') || 'null');
      return stored?.length ? stored : DEFAULT_PROFILES;
    } catch { return DEFAULT_PROFILES; }
  });

  // Re-read when localStorage is updated (e.g. after DeviceProfiles section saves)
  useEffect(() => {
    const refresh = () => {
      try {
        const stored = JSON.parse(localStorage.getItem('rpos-device-profiles') || 'null');
        if (stored?.length) setProfiles(stored);
      } catch {}
    };
    window.addEventListener('storage', refresh);
    // Also fetch fresh from Supabase
    (async () => {
      try {
        const locId = await getLocationId();
        if (!locId || !supabase) return;
        const { data } = await supabase
          .from('device_profiles')
          .select('id, name')
          .eq('location_id', locId)
          .order('sort_order');
        if (data?.length) {
          setProfiles(data);
          localStorage.setItem('rpos-device-profiles',
            JSON.stringify(data.map(p => ({ ...p }))));
        }
      } catch {}
    })();
    return () => window.removeEventListener('storage', refresh);
  }, []);

  return (
    <select style={S.input} value={value||''} onChange={e=>onChange(e.target.value)}>
      <option value="">No profile</option>
      {profiles.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  );
}

export default function DeviceRegistry() {
  const showToast = useStore(s => s.showToast);
  const [devices, setDevices] = useState([]);
  // Which profiles are master, and when each device was last seen (read beside the device list).
  const [masterFacts, setMasterFacts] = useState(null);
  const [locationId, setLocationId] = useState(null);
  // Devices on the plan (device lock, 3 Dec 2026): figures only, never a warning. Null = not shown.
  const [usage, setUsage] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showAdd, setShowAdd] = useState(false);
  const [pairStep, setPairStep] = useState(1);
  const [newDevice, setNewDevice] = useState({ name:'', type:'pos', profileId:'', centreId:'', receiptPrinterId:'' });
  const [pairingCode, setPairingCode] = useState('');
  // Ticks once a minute so a code's countdown and its expiry show without a reload.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => { const t = setInterval(() => setClock(Date.now()), 60_000); return () => clearInterval(t); }, []);
  // Codes this screen just issued (the server hands the code back once; the list read may lag).
  const [issued, setIssued] = useState({});
  const [pairedDeviceId, setPairedDeviceId] = useState(null);
  const [editId, setEditId] = useState(null);
  const [editForm, setEditForm] = useState({});
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [showCodeFor, setShowCodeFor] = useState(null); // device id to show code for

  useEffect(() => { init(); }, []);

  const init = async () => {
    setLoading(true);
    if (isMock) { setLoading(false); return; }
    const { data:{ user } } = await supabase.auth.getUser();
    if (!user) { setLoading(false); return; }
    const { data:profile } = await supabase.from('user_profiles').select('location_id').eq('id', user.id).single();
    if (profile?.location_id) {
      setLocationId(profile.location_id);
      await loadDevices(profile.location_id);
    }
    setLoading(false);
  };

  const loadDevices = async (locId) => {
    const { data } = await supabase.from('devices').select('*').eq('location_id', locId).order('created_at');
    setDevices(data || []);
    supabase.rpc('location_device_usage', { p_location: locId })
      .then(({ data: u, error: uErr }) => setUsage(!uErr && u && u.allowance != null && Number(u.used) <= Number(u.allowance) ? u : null), () => setUsage(null));
    // 12 Oct 2026 (D9): read again with every device list load, so adding, removing or
    // moving a till to another profile updates the master till lines too.
    setMasterFacts(await readMasterFacts(locId));
  };

  const startPairing = async () => {
    if (!newDevice.name.trim()) return setError('Terminal name required');
    setWorking(true); setError('');
    const { data, error:err } = await supabase.from('devices').insert({
      location_id: locationId,
      name: newDevice.name.trim(),
      type: newDevice.type,
      profile_id: !['kds','clock'].includes(newDevice.type) ? (newDevice.profileId || null) : null,
      centre_id: newDevice.type === 'kds' ? (newDevice.centreId || null) : null,
      // v5.5.835: receipts route to the printer set on the device — so a device created
      // without one cannot print at all. Set it here at creation rather than making the
      // operator go back into Edit afterwards.
      receipt_printer_id: !['kds','clock'].includes(newDevice.type) ? (newDevice.receiptPrinterId || null) : null,
      status: 'unpaired',
    }).select().single();
    reportSave('device', err);
    if (err) { setWorking(false); return setError(err.message); }
    setPairedDeviceId(data.id);
    const res = await issueCode(data.id, { force: false });
    setWorking(false);
    if (!res.ok) {
      await loadDevices(locationId);
      return setError(`The terminal was added but no pairing code was issued: ${res.message} Press Regenerate on it below.`);
    }
    setPairingCode(formatPairingCode(res.code));
    await loadDevices(locationId);
    setPairStep(2);
  };

  const cancelPairing = async () => {
    if (pairedDeviceId) {
      const { data, error } = await supabase.from('devices').delete().eq('id', pairedDeviceId).select('id');
      const failure = error || (!data || data.length === 0
        ? new Error(`Delete matched 0 rows for id=${pairedDeviceId} — RLS may have blocked it`)
        : null);
      reportSave('device delete', failure);
      // The half-created terminal is still registered (and still pairable) — the list
      // below reloads and shows it, so say so rather than implying it's gone.
      if (failure) showToast('Could not cancel — the terminal is still registered. Remove it from the list below.', 'error');
    }
    setShowAdd(false); setPairStep(1); setPairingCode(''); setPairedDeviceId(null);
    setNewDevice({ name:'', type:'pos', profileId:'', centreId:'', receiptPrinterId:'' });
    if (locationId) await loadDevices(locationId);
  };

  // One path for a new code (contract A6): the server issues it; a device that is paired right
  // now is only moved after "This till is in use" is confirmed.
  const issueCode = (deviceId, { force = false } = {}) => issuePairingCodeWithFallback({
    rpc: (name, args) => supabase.rpc(name, args),
    deviceId,
    force,
    confirmPaired: async () => window.confirm('This POS is in use. A new code disconnects it until it is paired again. Issue a new code?'),
    // FENCE STAGE 1 FALLBACK: today's browser made code, written directly.
    legacyIssue: async () => {
      const code = genCode();
      const { data, error } = await supabase.from('devices')
        .update({ pairing_code:code, status:'unpaired', paired_at:null })
        .eq('id', deviceId).select('id');
      const failure = error || (!data || data.length === 0
        ? new Error(`Pairing-code update matched 0 rows for id=${deviceId}: RLS may have blocked it`)
        : null);
      reportSave('device pairing code', failure);
      return failure ? null : code;
    },
  });

  const regenerateCode = async (deviceId) => {
    // v5.9.83: never throw away a working, unused code without asking (27 Sep: the App Review code went this way).
    const dev = (devices || []).find((x) => x.id === deviceId);
    const live = issued[deviceId] || (dev ? { code: dev.pairing_code, expiresAt: dev.pairing_expires_at } : null);
    const warn = live ? replaceCodeWarning({ code: live.code, expiresAt: live.expiresAt }) : null;
    if (warn && !window.confirm(warn)) return;
    const res = await issueCode(deviceId, { force: false });
    if (!res.ok) {
      // Never reveal a code the DB didn't accept: the OLD code is still the live one.
      if (res.reason !== 'cancelled') showToast(res.message || 'Could not issue a new code. The previous code is still the valid one', 'error');
      return;
    }
    setIssued(prev => ({ ...prev, [deviceId]: { code: res.code, expiresAt: res.expires_at } }));
    if (res.expires_at) showToast('New pairing code issued. It works until it is used.', 'success');
    setShowCodeFor(deviceId);
    if (locationId) await loadDevices(locationId);
  };

  const removeDevice = async (id) => {
    if (!confirm('Remove this device? The terminal will be locked out immediately.')) return;
    const { data, error } = await supabase.from('devices').delete().eq('id', id).select('id');
    const failure = error || (!data || data.length === 0
      ? new Error(`Delete matched 0 rows for id=${id} — RLS may have blocked it`)
      : null);
    reportSave('device delete', failure);
    if (failure) {
      showToast('Remove failed — this terminal is still paired and can still take orders', 'error');
      return;
    }
    if (locationId) await loadDevices(locationId);
  };

  const startEdit = (d) => {
    setEditId(d.id);
    setEditForm({ name: d.name, type: d.type, profileId: d.profile_id || '', centreId: d.centre_id || '', receiptPrinterId: d.receipt_printer_id || '' });
  };

  const saveEdit = async () => {
    if (!editForm.name?.trim()) return;
    setWorking(true);
    const { data, error } = await supabase.from('devices').update({
      name: editForm.name.trim(),
      type: editForm.type,
      profile_id: !['kds','clock'].includes(editForm.type) ? (editForm.profileId || null) : null,
      centre_id: editForm.type === 'kds' ? (editForm.centreId || null) : null,
      receipt_printer_id: editForm.receiptPrinterId || null,
    }).eq('id', editId).select('id');
    const failure = error || (!data || data.length === 0
      ? new Error(`Device update matched 0 rows for id=${editId} — RLS may have blocked it`)
      : null);
    reportSave('device', failure);
    setWorking(false);
    if (failure) {
      // Leave the edit row open so the operator keeps their changes and can retry.
      showToast(`"${editForm.name.trim()}" NOT saved — the server rejected the change`, 'error');
      return;
    }
    setEditId(null);
    if (locationId) await loadDevices(locationId);
  };

  const statusBadge = (s) => ({
    active:   { bg:'#dcfce7', color:'#166534', label:'Active' },
    unpaired: { bg:'#fef9c3', color:'#854d0e', label:'Waiting for pairing' },
    offline:  { bg:'#f1f5f9', color:'#64748b', label:'Offline' },
  }[s] || { bg:'#f1f5f9', color:'#64748b', label:s });

  // 12 Oct 2026 (D9): a master till is a till (type pos, active or online) on a master profile.
  // A kiosk or handheld on a master profile, and a removed or unpaired till, are not counted.
  const masterReport = masterSetupReport({ devices, profiles: masterFacts?.profiles, heartbeats: masterFacts?.heartbeats, now: masterFacts?.readAt });

  return (
    <div style={S.page}>
      <div style={{ ...S.h1, display:'flex', alignItems:'center', gap:8 }}><Icon name="phone" size={22} />Devices</div>
      <div style={S.sub}>Manage POS terminals, KDS screens and kiosks at this location</div>
      {usage && (
        <div style={{ fontSize:13, color:'var(--t2)', margin:'-8px 0 16px' }}>
          Devices on your plan: <b style={{ color:'var(--t1)', fontVariantNumeric:'tabular-nums' }}>{usage.used} of {usage.allowance}</b> used
          <span style={{ color:'var(--t3)' }}> (POS, handhelds, kiosks, kitchen screens, menu boards, and online, QR and catering ordering)</span>
        </div>
      )}

      {!showAdd && (
        <button onClick={()=>{ setShowAdd(true); setPairStep(1); setError(''); }}
          style={{ ...S.btn, ...S.btnPrimary, marginBottom:24 }}>
          + Add terminal
        </button>
      )}

      {/* ── Add terminal flow ── */}
      {showAdd && (
        <div style={{ ...S.card, borderColor:'var(--acc)', borderWidth:2, marginBottom:24 }}>
          {pairStep === 1 && (
            <>
              <div style={{ fontSize:15, fontWeight:700, color:'var(--t1)', marginBottom:20 }}>
                Step 1 — Configure the terminal
              </div>
              <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr', gap:12, marginBottom:16 }}>
                <div>
                  <label style={S.label}>Terminal name *</label>
                  <input style={S.input} placeholder="Counter 1, Bar terminal…" value={newDevice.name}
                    onChange={e=>setNewDevice(d=>({...d,name:e.target.value}))} />
                </div>
                <div>
                  <label style={S.label}>Device type</label>
                  <select style={S.input} value={newDevice.type} onChange={e=>setNewDevice(d=>({...d,type:e.target.value}))}>
                    {DEVICE_TYPES.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}
                  </select>
                </div>
                <div>
                  {newDevice.type === 'kds' ? (
                    <>
                      <label style={S.label}>Production center</label>
                      <select style={S.input} value={newDevice.centreId||''} onChange={e=>setNewDevice(d=>({...d,centreId:e.target.value}))}>
                        <option value="">Select production center…</option>
                        {getProductionCentres().map(pc=><option key={pc.id} value={pc.id}>{stripEmoji(`${pc.icon || ''} ${pc.name}`)}</option>)}
                      </select>
                    </>
                  ) : (
                    <>
                      <label style={S.label}>Device profile</label>
                      <ProfileSelect value={newDevice.profileId} onChange={v=>setNewDevice(d=>({...d,profileId:v}))} />
                    </>
                  )}
                </div>
              </div>
              {/* v5.5.835: receipt printer at creation time. KDS never prints receipts,
                  so the field is hidden for it — same rule as the edit form. */}
              {!['kds','clock'].includes(newDevice.type) && (
                <div style={{ marginBottom:16, maxWidth:360 }}>
                  <label style={S.label}>Receipt printer</label>
                  <PrinterSelect value={newDevice.receiptPrinterId} onChange={v=>setNewDevice(d=>({...d,receiptPrinterId:v}))} />
                  <div style={{ fontSize:11, color: newDevice.receiptPrinterId ? 'var(--t3)' : 'var(--red)', marginTop:5, lineHeight:1.5 }}>
                    {newDevice.receiptPrinterId
                      ? 'Customer receipts taken on this terminal print here.'
                      : 'Without a printer this terminal cannot print customer receipts. It will show "No printer set" instead of printing to another POS.'}
                  </div>
                </div>
              )}
              {error && <div style={{ padding:'8px 12px', borderRadius:8, background:'#fef2f2', color:'#dc2626', fontSize:13, marginBottom:12 }}>{error}</div>}
              <div style={{ display:'flex', gap:8 }}>
                <button onClick={startPairing} disabled={working} style={{ ...S.btn, ...S.btnPrimary }}>
                  {working ? 'Generating code…' : 'Generate pairing code →'}
                </button>
                <button onClick={()=>setShowAdd(false)} style={{ ...S.btn, ...S.btnGhost }}>Cancel</button>
              </div>
            </>
          )}

          {pairStep === 2 && (
            <>
              <div style={{ fontSize:15, fontWeight:700, color:'var(--t1)', marginBottom:8 }}>
                Step 2 — Enter this code on the device
              </div>
              <div style={{ fontSize:13, color:'var(--t3)', marginBottom:24 }}>
                Open the POS app on the device. On the pairing screen, enter this code:
              </div>
              <div style={{ background:'var(--bg)', border:'2px dashed var(--acc)', borderRadius:16, padding:'32px', textAlign:'center', marginBottom:24 }}>
                <div style={{ fontSize:11, fontWeight:700, color:'var(--t3)', letterSpacing:'.1em', textTransform:'uppercase', marginBottom:8 }}>Pairing code</div>
                <div style={{ fontSize:36, fontWeight:800, letterSpacing:'.15em', color:'var(--acc)', fontFamily:'monospace' }}>{pairingCode}</div>
                <div style={{ fontSize:12, color:'var(--t3)', marginTop:8 }}>
                  {newDevice.name} · {DEVICE_TYPES.find(t=>t.id===newDevice.type)?.label}
                </div>
              </div>
              <div style={{ display:'flex', gap:8 }}>
                <button onClick={()=>{ setShowAdd(false); setPairStep(1); setPairingCode(''); setNewDevice({name:'',type:'pos',profileId:'',centreId:'',receiptPrinterId:''}); }}
                  style={{ ...S.btn, ...S.btnPrimary }}>Done</button>
                <button onClick={cancelPairing} style={{ ...S.btn, ...S.btnGhost }}>Cancel pairing</button>
              </div>
            </>
          )}
        </div>
      )}

      {/* ── Master till set up (12 Oct 2026, D9): words only, nothing is enforced ── */}
      {masterReport.lines.map((l, i) => (
        <div key={i} style={{ ...MASTER_LINE[l.level], padding:'10px 14px', borderRadius:8, fontSize:13, fontWeight:600, marginBottom:10 }}>{l.text}</div>
      ))}

      {/* ── Device list ── */}
      <div style={S.card}>
        <div style={{ fontSize:13, fontWeight:700, color:'var(--t2)', marginBottom:16 }}>
          Registered devices ({devices.length})
        </div>

        {loading && <div style={{ color:'var(--t3)', fontSize:13 }}>Loading…</div>}

        {!loading && !locationId && !isMock && (
          <div style={{ textAlign:'center', padding:'40px 0', color:'var(--t3)', fontSize:13 }}>
            No location assigned — create one in Company Admin first
          </div>
        )}

        {!loading && devices.length === 0 && locationId && (
          <div style={{ textAlign:'center', padding:'40px 0', color:'var(--t3)', fontSize:13 }}>
            No terminals paired yet — click "Add terminal" above
          </div>
        )}

        {devices.map(d => {
          const dtype = DEVICE_TYPES.find(t=>t.id===d.type)||DEVICE_TYPES[0];
          const sb = statusBadge(d.status);
          const profileName = getProfiles().find(p=>p.id===d.profile_id)?.name || '—';
          const isEditing = editId === d.id;
          const showCode = showCodeFor === d.id;

          return (
            <div key={d.id} style={{ padding:'16px 0', borderBottom:'1px solid var(--bdr)' }}>
              {isEditing ? (
                /* Edit mode */
                <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr 1fr 1fr auto', gap:10, alignItems:'end' }}>
                  <div>
                    <label style={S.label}>Name</label>
                    <input style={S.input} value={editForm.name} onChange={e=>setEditForm(f=>({...f,name:e.target.value}))} />
                  </div>
                  <div>
                    <label style={S.label}>Type</label>
                    <select style={S.input} value={editForm.type} onChange={e=>setEditForm(f=>({...f,type:e.target.value}))}>
                      {DEVICE_TYPES.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}
                    </select>
                  </div>
                  <div>
                    {editForm.type === 'kds' ? (
                      <>
                        <label style={S.label}>Production center</label>
                        <select style={S.input} value={editForm.centreId||''} onChange={e=>setEditForm(f=>({...f,centreId:e.target.value}))}>
                          <option value="">Select center…</option>
                          {getProductionCentres().map(pc=><option key={pc.id} value={pc.id}>{stripEmoji(`${pc.icon || ''} ${pc.name}`)}</option>)}
                        </select>
                      </>
                    ) : (
                      <>
                        <label style={S.label}>Profile</label>
                        <ProfileSelect value={editForm.profileId} onChange={v=>setEditForm(f=>({...f,profileId:v}))} />
                      </>
                    )}
                  </div>
                  {editForm.type !== 'kds' && (
                    <div>
                      <label style={S.label}>Receipt printer</label>
                      <PrinterSelect value={editForm.receiptPrinterId} onChange={v=>setEditForm(f=>({...f,receiptPrinterId:v}))} />
                    </div>
                  )}
                  <div style={{ display:'flex', gap:6 }}>
                    <button onClick={saveEdit} disabled={working} style={{ ...S.btn, ...S.btnPrimary, padding:'9px 12px' }}>Save</button>
                    <button onClick={()=>setEditId(null)} style={{ ...S.btn, ...S.btnGhost, padding:'9px 12px' }}>✕</button>
                  </div>
                </div>
              ) : (
                /* View mode */
                <div style={{ display:'flex', alignItems:'center', gap:16 }}>
                  <div style={{ width:40, display:'flex', justifyContent:'center', color:'var(--t2)' }}><Icon name={dtype.icon} size={28} /></div>
                  <div style={{ flex:1 }}>
                    <div style={{ fontWeight:700, color:'var(--t1)', fontSize:14 }}>{d.name}</div>
                    <div style={{ fontSize:12, color:'var(--t3)' }}>
                      {dtype.label} · {d.type === 'kds' ? 'Center' : 'Profile'}: {profileName}
                      {d.receipt_printer_id && (() => { const p = getPrinters().find(x=>x.id===d.receipt_printer_id); return p ? <span> · <Icon name="print" size={12} style={{ display:'inline-block', verticalAlign:'-2px', marginRight:3 }} />{p.name}</span> : null; })()}
                      {d.last_seen && <span> · Last seen {new Date(d.last_seen).toLocaleTimeString('en-GB',{hour:'2-digit',minute:'2-digit'})}</span>}
                    </div>

                    {/* Show pairing code inline. 23 Sep 2026: an expired code is drawn as
                        expired, and an unpaired terminal can ALWAYS be given a new one. It
                        used to show "valid for 60 minutes" for ever and hide the button
                        once any code existed, so an expired code was a dead end. */}
                    {(() => {
                      const codeState = pairingCodeState({ code: issued[d.id]?.code || d.pairing_code, expiresAt: issued[d.id]?.expiresAt || d.pairing_expires_at, now: clock });
                      const expired = codeState.state === 'expired';
                      return (
                        <>
                          {(d.status==='unpaired'||showCode) && codeState.state !== 'none' && (
                            <div style={{ marginTop:8, display:'inline-flex', alignItems:'center', gap:10, background: expired ? 'var(--bg3)' : 'var(--acc-d)', border:`1px solid ${expired ? 'var(--bdr)' : 'var(--acc-b)'}`, borderRadius:8, padding:'6px 12px' }}>
                              <span style={{ fontSize:11, color:'var(--t3)', textTransform:'uppercase', letterSpacing:'.06em' }}>Pairing code:</span>
                              <span style={{ fontFamily:'monospace', fontSize:18, fontWeight:800, color: expired ? 'var(--t4)' : 'var(--acc)', letterSpacing:'.1em', textDecoration: expired ? 'line-through' : 'none' }}>{formatPairingCode(issued[d.id]?.code || d.pairing_code)}</span>
                              {codeState.label && <span style={{ fontSize:11, color: expired ? 'var(--red)' : 'var(--t3)', fontWeight: expired ? 700 : 400 }}>{codeState.label}</span>}
                            </div>
                          )}
                          {canIssueNewCode(d) && (
                            <div style={{ marginTop:8 }}>
                              <button onClick={()=>regenerateCode(d.id)} style={{ ...S.btn, ...(expired || codeState.state === 'none' ? S.btnPrimary : S.btnGhost), padding:'6px 12px', fontSize:12 }}>
                                New pairing code
                              </button>
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </div>

                  <span style={{ padding:'4px 10px', borderRadius:20, fontSize:11, fontWeight:700, background:sb.bg, color:sb.color }}>
                    {sb.label}
                  </span>

                  <div style={{ display:'flex', gap:6 }}>
                    <button onClick={()=>startEdit(d)} style={{ ...S.btn, ...S.btnGhost, padding:'6px 12px', fontSize:12 }}>Edit</button>
                    {d.status !== 'unpaired' && (
                      <>
                        <button onClick={()=>setShowCodeFor(showCode?null:d.id)}
                          style={{ ...S.btn, ...S.btnGhost, padding:'6px 12px', fontSize:12 }}>
                          {showCode?'Hide code':'Show code'}
                        </button>
                        {showCode && (
                          <button onClick={()=>regenerateCode(d.id)}
                            style={{ ...S.btn, ...S.btnDanger, padding:'6px 12px', fontSize:12 }}>
                            New code
                          </button>
                        )}
                      </>
                    )}
                    <button onClick={()=>removeDevice(d.id)} style={{ ...S.btn, ...S.btnDanger, padding:'6px 12px', fontSize:12 }}>Remove</button>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

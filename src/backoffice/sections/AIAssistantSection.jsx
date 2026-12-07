import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { getAgentSettings, setDoctorLevel, DOCTOR_LEVELS } from '../../lib/aiActions';
import AIChat from '../../components/AIChat';
import { Icon } from '../../components/ServOSIcons';
import AiUsagePanel, { AiUsageLine } from './AiUsagePanel';
import AiActionItems from '../../surfaces/shared/AiActionItems';
import AiImpactPanel from './AiImpactPanel';   // 5.12.228

// 5.12.225: Action items. The morning brief per venue, the AI's suggestions waiting for a Yes or No,
// and every answered one (the audit log: who decided, when, and what happened). The AI only
// suggests; nothing runs until a manager says Yes.
// 5.12.227: how far the Device doctor goes, for the company. Owners and admins change it; everyone
// else sees it. 'Fix by itself' (the default) fixes a moved printer by itself when it is sure.
function DoctorLevelSwitch() {
  const [s, setS] = useState({ loading: true, level: null, mayChange: false, error: '', needsUpdate: false });
  const [saving, setSaving] = useState(false);
  const invoke = supabase ? (name, opts) => supabase.functions.invoke(name, opts) : null;
  useEffect(() => {
    let live = true;
    getAgentSettings(invoke).then((r) => { if (live) setS(r.ok ? { loading: false, level: r.level, mayChange: r.mayChange, error: '', needsUpdate: r.needsUpdate } : { loading: false, level: null, mayChange: false, error: r.error, needsUpdate: false }); });
    return () => { live = false; };
  }, []);   // eslint-disable-line react-hooks/exhaustive-deps
  const choose = async (level) => {
    if (saving || !s.mayChange || level === s.level) return;
    setSaving(true);
    const r = await setDoctorLevel(invoke, level);
    setSaving(false);
    setS((p) => (r.ok ? { ...p, level: r.level, error: '' } : { ...p, error: r.error }));
  };
  if (s.loading || (!s.level && !s.error)) return null;
  const now = DOCTOR_LEVELS.find((l) => l.level === s.level);
  return (
    <div style={{ padding: 16, borderRadius: 12, border: '1px solid var(--bdr)', background: 'var(--bg2)', marginBottom: 14 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <Icon name="print" size={17} style={{ color: 'var(--acc)' }} />
        <div style={{ flex: 1, minWidth: 200 }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: 'var(--t1)' }}>Device doctor</div>
          <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 2 }}>{now ? now.words : ''}</div>
        </div>
        <div style={{ display: 'flex', gap: 6 }}>
          {DOCTOR_LEVELS.map((l) => (
            <button key={l.level} type="button" disabled={!s.mayChange || saving} onClick={() => choose(l.level)}
              className={`btn btn-sm ${l.level === s.level ? 'btn-primary' : 'btn-ghost'}`} style={{ opacity: !s.mayChange && l.level !== s.level ? 0.5 : 1 }}>{l.label}</button>
          ))}
        </div>
      </div>
      {!s.mayChange && <div style={{ fontSize: 11.5, color: 'var(--t3)', marginTop: 8 }}>An owner or admin can change this.</div>}
      {s.error && <div style={{ fontSize: 12, color: 'var(--red)', marginTop: 8 }}>{s.error}</div>}
    </div>
  );
}

function AiActionsPanel({ onClose }) {
  return (
    <div style={{ padding: '18px 24px', overflowY: 'auto', height: '100%', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', alignItems: 'center', marginBottom: 14 }}>
        <div>
          <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--t1)' }}>Action items</div>
          <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 2 }}>The AI suggests and you decide: say Yes and ServOS does it, as you, with your name on it. Say No and nothing happens. The one exception is the Device doctor at Fix by itself: it fixes a printer that moved address on its own, and every fix it makes is listed here.</div>
        </div>
        <button className="btn btn-ghost btn-sm" style={{ marginLeft: 'auto' }} onClick={onClose}>Back to the assistant</button>
      </div>
      <DoctorLevelSwitch />
      <AiActionItems variant="office" showVenue history />
    </div>
  );
}

export default function AIAssistantSection() {
  // 5.12.222: AI usage and key (the monthly allowance, by feature and site; the company's own key).
  const [usage, setUsage] = useState(false);
  const [actions, setActions] = useState(false);
  // 5.12.228: AI impact (what the AI did: actions, approval rate, hours and tickets saved, AI cost).
  const [impact, setImpact] = useState(false);
  if (usage) return <AiUsagePanel onClose={() => setUsage(false)} />;
  if (impact) return <AiImpactPanel onClose={() => setImpact(false)} />;
  if (actions) return <AiActionsPanel onClose={() => setActions(false)} />;
  return (
    <div style={{ display:'flex', flexDirection:'column', height:'100%', overflow:'hidden' }}>
      {/* Header */}
      <div style={{ padding:'16px 24px 14px', borderBottom:'1px solid var(--bdr)', flexShrink:0 }}>
        <div style={{ display:'flex', alignItems:'center', gap:10 }}>
          <div style={{ width:36, height:36, borderRadius:10, background:'var(--acc-d)', border:'1px solid var(--acc-b)', display:'flex', alignItems:'center', justifyContent:'center', fontSize:18 }}>✦</div>
          <div>
            <div style={{ fontSize:16, fontWeight:800, color:'var(--t1)' }}>AI Assistant</div>
            <div style={{ fontSize:11, color:'var(--t3)', marginTop:1 }}>Sales · Menu · Servers · Floor · Reporting</div>
          </div>
          <div style={{ marginLeft:'auto', display:'flex', gap:8, alignItems:'center' }}>
            <AiUsageLine onOpen={() => setUsage(true)} />
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setActions(true)}>Action items</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setImpact(true)}>AI impact</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setUsage(true)}>Usage and key</button>
          </div>
        </div>

        {/* Capabilities */}
        <div style={{ display:'flex', flexWrap:'wrap', gap:6, marginTop:12 }}>
          {[['chart', 'Sales & revenue'], ['beer', 'Item sales lookup'], ['clock', 'Hourly breakdown'], ['user', 'Server performance'], ['seat', 'Open tables'], ['card', 'Payment breakdown'], ['clipboard', 'Menu & allergens'], ['sparkles', 'Add/update items']].map(([ic, c]) => (
            <span key={c} style={{ fontSize:11, padding:'3px 8px', borderRadius:20, background:'var(--bg3)', border:'1px solid var(--bdr)', color:'var(--t3)', fontWeight:600, display:'inline-flex', alignItems:'center', gap:5 }}><Icon name={ic} size={12} />{c}</span>
          ))}
        </div>

        <div style={{ marginTop:10, padding:'8px 12px', borderRadius:8, background:'var(--bg3)', border:'1px solid var(--bdr)', fontSize:11, color:'var(--t4)', lineHeight:1.6 }}>
          <strong style={{ color:'var(--t3)' }}>Safe by design:</strong> The AI can only read data and propose changes. Writes require your explicit confirmation and cannot delete anything.
        </div>
      </div>

      {/* Chat */}
      <div style={{ flex:1, overflow:'hidden' }}>
        <AIChat
          mode="boh"
          placeholder="Try: 'How many lattes today?' · 'Who's sold the most?' · 'What's been my busiest hour?'"
        />
      </div>
    </div>
  );
}

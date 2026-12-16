// src/backoffice/sections/AiImpactPanel.jsx
//
// 5.12.228: AI impact, in Back Office, AI Assistant (next to Action items and Usage and key). What
// the AI did per venue and across every venue: actions done, the approval rate week by week, hours
// saved (an estimate, the minutes shown under How we count), tickets saved and what the AI cost.
// Every number comes from real rows on the server (ai-actions, action 'impact'). Icons, never emoji.

import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';
import { Icon } from '../../components/ServOSIcons';
import {
  loadAiImpact, IMPACT_PERIOD_CHOICES, rateText, hoursText, usdText, moneyListText, sparkPoints, sparkPath, isQuiet, cappedWords,
} from '../../lib/aiImpact';
import { activeWordsIn } from '../../lib/venueWords.js';

const invoke = () => (supabase ? (name, opts) => supabase.functions.invoke(name, opts) : null);
const card = { padding: 16, borderRadius: 12, border: '1px solid var(--bdr)', background: 'var(--bg2)', marginBottom: 14 };
const h = { fontSize: 13, fontWeight: 800, color: 'var(--t1)', marginBottom: 8 };
const small = { fontSize: 12, color: 'var(--t3)', lineHeight: 1.55 };
const sel = { padding: '6px 10px', borderRadius: 8, background: 'var(--bg3)', border: '1px solid var(--bdr)', color: 'var(--t1)', fontSize: 12, fontFamily: 'inherit' };
const th = { textAlign: 'left', fontSize: 10.5, fontWeight: 700, color: 'var(--t4)', textTransform: 'uppercase', letterSpacing: '.04em', padding: '6px 8px', borderBottom: '1px solid var(--bdr)', whiteSpace: 'nowrap' };
const td = { fontSize: 13, color: 'var(--t1)', padding: '7px 8px', borderBottom: '1px solid var(--bdr)', whiteSpace: 'nowrap' };
const num = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

function Tile({ icon, label, value, sub, estimate = false }) {
  return (
    <div style={{ flex: '1 1 150px', minWidth: 150, padding: '12px 14px', borderRadius: 12, border: '1px solid var(--bdr)', background: 'var(--bg2)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--t3)', fontSize: 11, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '.04em' }}>
        <Icon name={icon} size={14} style={{ color: 'var(--acc)' }} />{label}
        {estimate && <span style={{ marginLeft: 'auto', fontSize: 9.5, padding: '1px 6px', borderRadius: 99, border: '1px solid var(--bdr)', color: 'var(--t3)' }}>Estimate</span>}
      </div>
      <div style={{ fontSize: 24, fontWeight: 800, color: 'var(--t1)', marginTop: 6, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {sub && <div style={{ fontSize: 11.5, color: 'var(--t3)', marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

function Sparkline({ weeks }) {
  const pts = sparkPoints(weeks);
  const W = 260; const H = 48;
  const d = sparkPath(pts, W, H);
  const answered = pts.some((p) => p.y != null);
  return (
    <div>
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Approval rate by week" style={{ display: 'block', overflow: 'visible' }}>
        <line x1="0" x2={W} y1={H / 2} y2={H / 2} stroke="var(--bdr)" strokeDasharray="3 3" />
        {d && <path d={d} fill="none" stroke="var(--acc)" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />}
        {pts.map((p) => p.y != null && (
          <circle key={p.week} cx={3 + p.x * (W - 6)} cy={3 + (1 - p.y) * (H - 6)} r="3" fill="var(--acc)">
            <title>{`Week of ${p.week}: ${p.rate}% (${p.answered} answered)`}</title>
          </circle>
        ))}
      </svg>
      <div style={{ display: 'flex', justifyContent: 'space-between', width: W, fontSize: 10.5, color: 'var(--t4)', marginTop: 4 }}>
        <span>{pts[0]?.week ? `Week of ${pts[0].week}` : ''}</span>
        <span>{pts.length > 1 ? `Week of ${pts[pts.length - 1].week}` : ''}</span>
      </div>
      {!answered && <div style={{ ...small, marginTop: 6 }}>No suggestions answered yet in this period.</div>}
    </div>
  );
}

function HowWeCount({ data }) {
  return (
    <div style={card}>
      <div style={h}>How we count</div>
      <div style={small}>
        Every number comes from ServOS's own records: each AI suggestion and who answered it, each morning brief, each printed ticket and each AI request on the spend meter.
        Suggestions are counted in the period they were made. Days and weeks are on {data?.time_zone === 'UTC' ? 'UTC (your venues are on different clocks)' : `the venue clock (${data?.time_zone || 'Europe/London'})`}, weeks start on Monday.
      </div>
      <ul style={{ ...small, margin: '8px 0 0', paddingLeft: 18 }}>
        <li><b>Said Yes</b> and <b>Said No</b> are a person's answers. <b>Done by the AI itself</b> is the Device doctor fixing a moved printer on its own.</li>
        <li><b>Approval rate</b> is Yes divided by Yes plus No, for suggestions that change something (notes are left out). Unanswered and expired ones are not in it.</li>
        <li><b>Tickets saved</b> is the stuck tickets the AI reprinted, plus tickets that printed on a printer in the 4 hours after its address was fixed (until it failed again or was fixed again). Cash drawer kicks and test pages never count.</li>
        <li><b>AI cost</b> is the spend meter's figure in US dollars, as AI is charged. A request still running counts at its most it could cost.</li>
        <li><b>Supplier orders</b> show the value written on the suggestion (pack prices, before tax) when it was made.</li>
      </ul>
      <div style={{ ...h, marginTop: 12 }}>Hours saved is an estimate</div>
      <div style={small}>We count a fixed time for each thing the AI did, the time it would take a person by hand:</div>
      <table style={{ borderCollapse: 'collapse', marginTop: 6 }}>
        <tbody>
          {(data?.minutes || []).map((m) => (
            <tr key={m.kind}><td style={{ ...td, fontSize: 12 }}>{m.label}</td><td style={{ ...num, fontSize: 12 }}>{m.minutes} min each</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function AiImpactPanel({ onClose }) {
  const [period, setPeriod] = useState('this_month');
  const [venue, setVenue] = useState('all');
  const [venues, setVenues] = useState([]);
  const [s, setS] = useState({ loading: true, data: null, error: '' });

  useEffect(() => {
    let live = true;
    loadAiImpact(invoke(), { period, opsLocationId: venue }).then((r) => {
      if (!live) return;
      if (r.ok) {
        setS({ loading: false, data: r.data, error: '' });
        if (venue === 'all' && Array.isArray(r.data.venues)) setVenues(r.data.venues);
      } else setS((p) => ({ ...p, loading: false, error: r.error }));
    });
    return () => { live = false; };
  }, [period, venue]);

  // A new period or venue: the old figures fade while the new ones load.
  const pickPeriod = (v) => { setS((p) => ({ ...p, loading: true, error: '' })); setPeriod(v); };
  const pickVenue = (v) => { setS((p) => ({ ...p, loading: true, error: '' })); setVenue(v); };

  const d = s.data;
  const t = d?.totals;
  const money = d?.money_shown === true;
  const quiet = isQuiet(d);
  const capped = cappedWords(d?.capped);

  return (
    <div style={{ padding: '18px 24px', overflowY: 'auto', height: '100%', boxSizing: 'border-box' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
        <div style={{ flex: 1, minWidth: 220 }}>
          <div style={{ fontSize: 16, fontWeight: 800, color: 'var(--t1)' }}>AI impact</div>
          <div style={{ fontSize: 12, color: 'var(--t3)', marginTop: 2 }}>What the AI did for your venues, counted from real records. Hours saved is an estimate: see How we count.</div>
        </div>
        <select aria-label="Period" value={period} onChange={(e) => pickPeriod(e.target.value)} style={sel}>
          {IMPACT_PERIOD_CHOICES.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
        </select>
        {venues.length > 1 && (
          <select aria-label="Venue" value={venue} onChange={(e) => pickVenue(e.target.value)} style={sel}>
            <option value="all">All venues ({venues.length})</option>
            {venues.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        )}
        <button className="btn btn-ghost btn-sm" onClick={onClose}>Back to the assistant</button>
      </div>

      {s.error && <div style={{ ...card, borderColor: 'var(--red)', color: 'var(--red)', fontSize: 13 }}>{s.error}</div>}
      {s.loading && !d && <div style={{ padding: 24, color: 'var(--t3)', fontSize: 13 }}>Loading AI impact…</div>}
      {d?.needs_update && <div style={{ ...card, ...small }}>Action items need a database update (20270109a) before there is anything to count.</div>}

      {d && !d.needs_update && (
        <div style={{ opacity: s.loading ? 0.55 : 1, transition: 'opacity .15s' }}>
          {quiet && (
            <div style={{ ...card, display: 'flex', gap: 12, alignItems: 'flex-start' }}>
              <Icon name="sparkles" size={20} style={{ color: 'var(--acc)', marginTop: 2 }} />
              <div style={small}>
                <div style={{ ...h, marginBottom: 4 }}>Nothing to count yet for {d.period?.label?.toLowerCase() || 'this period'}</div>
                As the morning brief and the Device doctor run, this page fills in: every suggestion the AI makes, how many you said Yes or No to, what the Device doctor fixed by itself, the approval rate week by week, hours saved, tickets saved and what the AI cost. A rising approval rate shows the AI learning each venue.
              </div>
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
            <Tile icon="check" label="Actions done" value={t.done} sub={`${t.automatic} by the AI itself, ${t.yes} after a Yes`} />
            <Tile icon="chart" label="Approval rate" value={rateText(t.approval_rate)} sub={`${t.rate_yes} Yes, ${t.rate_no} No`} />
            <Tile icon="clock" label="Hours saved" value={hoursText(t.minutes_saved)} sub={`${t.briefs} morning brief${t.briefs === 1 ? '' : 's'} included`} estimate />
            <Tile icon="print" label="Tickets saved" value={t.tickets_saved} sub={`${t.tickets_reprinted} reprinted, ${t.tickets_after_fix} after a printer fix`} />
            {money && <Tile icon="coins" label="AI cost" value={usdText(t.ai_cost_usd)} sub="US dollars, from the spend meter" />}
          </div>
          {capped && <div style={{ ...card, ...small, color: 'var(--orn)' }}>{capped}</div>}

          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <div style={{ ...card, flex: '1 1 300px' }}>
              <div style={h}>Approval rate by week</div>
              <Sparkline weeks={d.weeks} />
              <div style={{ ...small, marginTop: 8 }}>A rising line means more of what the AI suggests is right for the venue.</div>
            </div>
            <div style={{ ...card, flex: '1 1 300px' }}>
              <div style={h}>Suggestions</div>
              <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                <tbody>
                  {[['Suggested', t.suggested], ['Said Yes', t.yes], ['Said No', t.no], ['Done by the AI itself', t.automatic], ['Done', t.done], ['Not done (failed)', t.failed], ['Expired unanswered or no longer needed', t.expired], ['Still waiting', t.pending]].map(([k, v]) => (
                    <tr key={k}><td style={td}>{k}</td><td style={num}>{v}</td></tr>
                  ))}
                  {t.orders_raised > 0 && <tr><td style={td}>Supplier orders raised</td><td style={num}>{t.orders_raised}{money && t.order_value.length ? `, about ${moneyListText(t.order_value)}` : ''}</td></tr>}
                </tbody>
              </table>
            </div>
          </div>

          {d.by_agent.length > 0 && (
            <div style={card}>
              <div style={h}>By agent</div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                  <thead><tr><th style={th}>Agent</th><th style={th}>Suggested</th><th style={th}>Yes</th><th style={th}>No</th><th style={th}>By itself</th><th style={th}>Done</th><th style={th}>Approval</th><th style={th}>Hours saved</th><th style={th}>Tickets saved</th></tr></thead>
                  <tbody>
                    {d.by_agent.map((a) => (
                      <tr key={a.agent}>
                        <td style={td}>{a.label}{a.briefs ? <span style={{ color: 'var(--t3)' }}> · {a.briefs} brief{a.briefs === 1 ? '' : 's'}</span> : null}</td>
                        <td style={num}>{a.suggested}</td><td style={num}>{a.yes}</td><td style={num}>{a.no}</td><td style={num}>{a.automatic}</td><td style={num}>{a.done}</td>
                        <td style={num}>{rateText(a.approval_rate)}</td><td style={num}>{hoursText(a.minutes_saved)}</td><td style={num}>{a.tickets_saved}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {d.by_kind.length > 0 && (
                <>
                  <div style={{ ...h, marginTop: 14 }}>By kind</div>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                      <thead><tr><th style={th}>What</th><th style={th}>Suggested</th><th style={th}>Yes</th><th style={th}>No</th><th style={th}>By itself</th><th style={th}>Done</th><th style={th}>Minutes each</th><th style={th}>Hours saved</th></tr></thead>
                      <tbody>
                        {d.by_kind.map((k) => (
                          <tr key={k.kind}>
                            <td style={td}>{k.label}</td><td style={num}>{k.suggested}</td><td style={num}>{k.yes}</td><td style={num}>{k.no}</td><td style={num}>{k.automatic}</td><td style={num}>{k.done}</td>
                            <td style={num}>{k.minutes_each || '0'}</td><td style={num}>{hoursText(k.minutes_saved)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {venue === 'all' && d.per_venue.length > 1 && (
            <div style={card}>
              <div style={h}>By venue</div>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                  <thead><tr><th style={th}>Venue</th><th style={th}>Suggested</th><th style={th}>Done</th><th style={th}>By itself</th><th style={th}>Approval</th><th style={th}>Hours saved</th><th style={th}>Tickets saved</th>{money && <th style={th}>AI cost</th>}</tr></thead>
                  <tbody>
                    {d.per_venue.map((v) => (
                      <tr key={v.id}>
                        <td style={td}>{v.name}</td><td style={num}>{v.suggested}</td><td style={num}>{v.done}</td><td style={num}>{v.automatic}</td>
                        <td style={num}>{rateText(v.approval_rate)}</td><td style={num}>{hoursText(v.minutes_saved)}</td><td style={num}>{v.tickets_saved}</td>
                        {money && <td style={num}>{usdText(v.ai_cost_usd)}</td>}
                      </tr>
                    ))}
                    <tr>
                      <td style={{ ...td, fontWeight: 800 }}>All venues</td><td style={{ ...num, fontWeight: 800 }}>{t.suggested}</td><td style={{ ...num, fontWeight: 800 }}>{t.done}</td><td style={{ ...num, fontWeight: 800 }}>{t.automatic}</td>
                      <td style={{ ...num, fontWeight: 800 }}>{rateText(t.approval_rate)}</td><td style={{ ...num, fontWeight: 800 }}>{hoursText(t.minutes_saved)}</td><td style={{ ...num, fontWeight: 800 }}>{t.tickets_saved}</td>
                      {money && <td style={{ ...num, fontWeight: 800 }}>{usdText(t.ai_cost_usd)}</td>}
                    </tr>
                  </tbody>
                </table>
              </div>
              {money && d.unassigned_cost_usd > 0 && <div style={{ ...small, marginTop: 8 }}>The total includes {usdText(d.unassigned_cost_usd)} of AI use not tied to one venue (company wide).</div>}
            </div>
          )}

          {money && d.cost_by_feature.length > 0 && (
            <div style={card}>
              <div style={h}>AI cost by feature</div>
              <table style={{ borderCollapse: 'collapse', width: '100%' }}>
                <tbody>
                  {d.cost_by_feature.map((f) => (
                    <tr key={f.feature}><td style={td}>{activeWordsIn(f.label, ['rota'])} <span style={{ color: 'var(--t3)' }}>· {f.calls} request{f.calls === 1 ? '' : 's'}</span></td><td style={num}>{usdText(f.usd)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <HowWeCount data={d} />
        </div>
      )}
    </div>
  );
}

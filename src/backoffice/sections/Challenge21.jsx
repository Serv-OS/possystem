// v5.5.163 — Challenge 21 (UK alcohol ID check) configuration.
//
// UK regulation: licensed venues must randomly check ID for purchases of
// alcohol when a customer LOOKS under 21 (or under 25 — most venues run
// Challenge 25). To support an evidence trail for licensing audits, this
// page lets the operator:
//   1. Enable / disable the prompt
//   2. Pick which menu categories count as "alcohol"
//   3. Set how often the prompt fires (every Nth alcohol-containing sale)
//
// When ON, the POS counter on platform.locations increments on every closed
// check that contains at least one item from a flagged category. When the
// counter hits the threshold a modal pops up asking staff to collect the
// next customer's details. Submitted entries land in ops.challenge_21_checks
// and surface in the Challenge 21 report (filterable by date range).

import { useEffect, useState } from 'react';
import { platformSupabase, supabase, isMock, getLocationId } from '../../lib/supabase';
import { saveLocation, resetChallenge21Counter } from '../../lib/locationAdmin';
import { reportSave } from '../../lib/saveHealth';
import { useStore } from '../../store';
import Challenge21Report from './Challenge21Report';
import { foodLawWords } from '../../lib/foodLaw';
import { Icon } from '../../components/ServOSIcons';
import { SV_CSS } from '../kit/svKit.js';
import { activeText, activeUsWords } from '../../lib/venueWords.js';   // 5.12.313: UK and US words
import { localeTimeString } from '../../lib/venueDates.js';   // 5.12.313: the venue's way

export default function Challenge21() {
  // v5.5.166: store key is `menuCategories` not `categories` — wrong key
  // meant the store fallback was always empty, leaving us with the
  // DB-direct path which returns 0 if the BO's ops_location_id doesn't
  // match the menu_categories rows.
  const { menuCategories: storeCats, showToast } = useStore();
  const [loading, setLoading]       = useState(true);
  const [saving, setSaving]         = useState(false);
  const [savedAt, setSavedAt]       = useState(null);
  const [error, setError]           = useState('');
  const [locationId, setLocationId] = useState(null);
  // Writes go through the location-admin edge fn, which keys off the OPS id and
  // resolves the platform row itself — so we keep both ids.
  const [opsLocId, setOpsLocId]     = useState(null);
  const [tab, setTab]               = useState('config'); // config | report

  // Form state
  const [enabled, setEnabled]       = useState(false);
  const [categoryIds, setCategoryIds] = useState([]);
  const [triggerEvery, setTriggerEvery] = useState(10);
  const [counter, setCounter]       = useState(0);

  // Categories list — fall back to store cats if BO categories are loaded there
  const [categories, setCategories] = useState([]);

  // v5.5.164: BO auth uses the OPS supabase client (not platform). Resolve
  // the working location id via getLocationId() — the same path every other
  // BO section uses — then look up the matching platform.locations row by
  // ops_location_id for the Challenge 21 config.
  useEffect(() => {
    if (isMock) { setLoading(false); return; }
    (async () => {
      try {
        const opsId = await getLocationId();
        if (!opsId || opsId === 'loc-demo') {
          setError('Not signed in: open the back office (?mode=office) and sign in first');
          setLoading(false); return;
        }
        setOpsLocId(opsId);

        // v5.5.165: categories — prefer the store (already hydrated by
        // SyncBridge from the BO's resolved location, matches what Menu
        // Manager renders). Fall back to a direct DB query if the store is
        // empty, and finally fall back to an UNFILTERED query that surfaces
        // any rows we can find so the user can see what's there. Diagnostic
        // surfaces the queried location_id so a mismatch is obvious.
        let cats = [];
        if (Array.isArray(storeCats) && storeCats.length) {
          // v5.5.167: store cats use `label` (Menu Manager terminology); DB cats use `name`.
          cats = storeCats.map(c => ({ id: c.id, name: c.label || c.name || '', parent_id: c.parentId, sort_order: c.sortOrder }));
        }
        if (!cats.length && supabase) {
          try {
            const { data } = await supabase
              .from('menu_categories').select('id, name, parent_id, sort_order')
              .eq('location_id', opsId).order('sort_order');
            cats = Array.isArray(data) ? data : [];
          } catch (e) { console.warn('[Challenge21] cats fetch threw:', e?.message); }
        }
        if (!cats.length && supabase) {
          // Last-ditch: any categories at all on the ops DB? Surfaces what
          // location_ids exist so the user can see if there's a mismatch.
          try {
            const { data: anyCats } = await supabase
              .from('menu_categories').select('id, name, location_id, sort_order')
              .order('sort_order').limit(50);
            if (anyCats?.length) {
              const otherLocs = [...new Set(anyCats.map(c => c.location_id).filter(Boolean))];
              setError(`No categories found for your location (${opsId}). The ops DB has ${anyCats.length} categor${anyCats.length === 1 ? 'y' : 'ies'} under other location_id${otherLocs.length === 1 ? '' : 's'}: ${otherLocs.join(', ')}. If one of those is yours, set rpos-bo-location in localStorage or fix user_profiles.location_id.`);
              cats = anyCats.map(c => ({ id: c.id, name: c.name + ` (${c.location_id})`, sort_order: c.sort_order }));
            }
          } catch {}
        }
        if (!cats.length) {
          setError(prev => prev || `No categories anywhere. Resolved BO location: ${opsId}. Open Menu Manager first.`);
        }
        setCategories(cats);

        // Challenge 21 config + counter from platform DB, joined by ops_location_id
        const { data: loc, error: lErr } = await platformSupabase
          .from('locations')
          .select('id, challenge_21_enabled, challenge_21_alcohol_category_ids, challenge_21_trigger_every, challenge_21_counter')
          .eq('ops_location_id', opsId).maybeSingle();
        if (lErr) {
          if (/column .* does not exist/i.test(lErr.message)) {
            setError('DB migration missing: run the Challenge 21 SQL from the v5.5.163 changelog on the PLATFORM project.');
          } else {
            setError(lErr.message);
          }
          setLoading(false); return;
        }
        if (!loc) {
          setError(`No platform row found for ops location ${opsId}. Check platform.locations.ops_location_id is populated.`);
          setLoading(false); return;
        }
        setLocationId(loc.id);
        setEnabled(!!loc.challenge_21_enabled);
        setCategoryIds(Array.isArray(loc.challenge_21_alcohol_category_ids) ? loc.challenge_21_alcohol_category_ids : []);
        setTriggerEvery(Number(loc.challenge_21_trigger_every) || 10);
        setCounter(Number(loc.challenge_21_counter) || 0);
      } catch (e) {
        setError(e?.message || 'Failed to load');
      } finally {
        setLoading(false);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleCat = (id) => {
    setCategoryIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  };

  const save = async () => {
    if (!locationId || !opsLocId) return;
    setSaving(true); setError(''); setSavedAt(null);
    try {
      const { error: uErr } = await saveLocation(opsLocId, {
        challenge_21_enabled: enabled,
        challenge_21_alcohol_category_ids: categoryIds,
        challenge_21_trigger_every: Math.max(1, Math.min(1000, Math.round(Number(triggerEvery) || 10))),
      });
      reportSave('Challenge 21 settings', uErr);
      if (uErr) {
        if (/column .* does not exist/i.test(uErr.message)) {
          setError('DB migration missing: run the Challenge 21 SQL on the platform DB.');
        } else {
          setError(uErr.message);
        }
        return;
      }
      setSavedAt(Date.now());
    } catch (e) {
      setError(e?.message || 'Save failed');
    } finally {
      setSaving(false);
    }
  };

  const resetCounter = async () => {
    if (!locationId || !opsLocId) return;
    if (!confirm('Reset the Challenge ID counter to 0? The next alcohol sale will start fresh.')) return;
    const { data, error } = await resetChallenge21Counter(opsLocId);
    const failure = error || (!data
      ? new Error(`Counter reset returned no result for location ${locationId}`)
      : null);
    reportSave('Challenge 21 counter', failure);
    if (failure) {
      // The POS reads the counter from the DB, so showing 0 here would be a lie.
      setError(`Counter NOT reset: ${failure.message}`);
      showToast('Counter NOT reset: the POS will keep counting from where it was', 'error');
      return;
    }
    setError('');
    setCounter(0);
  };

  if (loading) return <div className="sv bo-wide sv-page sv-form" style={pageStyle}><style>{SV_CSS}</style><div style={{ padding: 24 }}>Loading</div></div>;

  return (
    <div className="sv bo-wide sv-page sv-form" style={pageStyle}>
      <style>{SV_CSS}</style>
      <div>
        <header className="sv-hello">
          <div style={{ minWidth: 0 }}>
            <div className="sv-where">Menu</div>
            <h1 className="sv-h1">Challenge ID</h1>
            <p className="sv-sub">
              {foodLawWords().idCheckIntro /* 5.12.57: UK licensing at a UK venue; legal age 21 at a US venue */} When it is on, the POS asks staff to check ID on every Nth sale with alcohol and note the details. Each check goes into a report you can filter by date and export for licensing reviews.
            </p>
          </div>
        </header>

        {/* Tab switch */}
        <div className="sv-tabs" role="tablist">
          {[{ id:'config', label:'Settings' }, { id:'report', label:'Report' }].map(t => (
            <button key={t.id} role="tab" aria-selected={tab === t.id} className="sv-tab" onClick={() => setTab(t.id)}>{t.label}</button>
          ))}
        </div>

        {tab === 'config' && (
          <div style={{ marginTop: 24 }}>
            {error && (
              <div style={{
                padding: '14px 16px', borderRadius: 10, marginBottom: 18,
                background: '#fef2f2', border: '1px solid #fca5a5',
                color: '#991b1b', fontSize:16, lineHeight: 1.6,
              }}>{error}</div>
            )}

            {/* Enable toggle */}
            <Card>
              <Row>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color:'var(--t1)' }}>Enable Challenge ID</div>
                  <div style={{ fontSize:15, color: 'var(--t3)', marginTop: 3 }}>
                    Off by default. Turn on when ready to enforce ID checks.
                  </div>
                </div>
                <Switch checked={enabled} onChange={setEnabled}/>
              </Row>
            </Card>

            {/* Alcohol categories */}
            <Card disabled={!enabled}>
              <div style={{ fontSize: 15, fontWeight: 700, color:'var(--t1)' }}>Alcohol-containing categories</div>
              <div style={{ fontSize:15, color:'var(--t3)', marginTop: 3, marginBottom: 14 }}>
                Check the box for every category that contains alcohol. A sale counts toward the trigger counter if it contains at least one item from any checked category.
              </div>
              {categories.length === 0 ? (
                <div style={{ fontSize:15, color:'var(--t4)', padding: 16, background:'var(--bg2)', borderRadius: 8 }}>
                  No categories loaded. Set up your menu first in <strong>Menu Manager</strong>.
                </div>
              ) : (
                <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fill, minmax(220px, 1fr))', gap: 8 }}>
                  {categories.map(c => {
                    const checked = categoryIds.includes(c.id);
                    return (
                      <label key={c.id} style={{
                        display:'flex', alignItems:'center', gap: 10,
                        padding:'10px 12px', borderRadius: 8,
                        background: checked ? '#fef3c7' : 'var(--bg2)',
                        border: checked ? '1px solid #f59e0b' : '1px solid var(--bdr2)',
                        cursor:'pointer', fontSize:16,
                        // v5.5.168: force dark text on the cream-yellow checked
                        // background — without this, dark-theme --t1 is near-white
                        // and becomes invisible.
                        color: checked ? '#0b0c10' : 'var(--t1)',
                      }}>
                        <input type="checkbox" checked={checked} onChange={() => toggleCat(c.id)}
                          style={{ width: 16, height: 16, cursor:'pointer' }}/>
                        <span style={{ flex: 1, fontWeight: checked ? 700 : 500 }}>{c.name || '(unnamed)'}</span>
                        {checked && <Icon name="beer" size={16} />}
                      </label>
                    );
                  })}
                </div>
              )}
              {categoryIds.length > 0 && (
                <div style={{ marginTop: 12, fontSize:15, color:'var(--t3)' }}>
                  <strong>{categoryIds.length}</strong> categor{categoryIds.length === 1 ? 'y' : 'ies'} flagged as alcohol.
                </div>
              )}
            </Card>

            {/* Trigger frequency */}
            <Card disabled={!enabled}>
              <div style={{ fontSize: 15, fontWeight: 700, color:'var(--t1)' }}>How often</div>
              {/* 5.12.197: every alcohol sale, scanning the ID (stored as every 1 sale). */}
              <div style={{ display:'grid', gap: 8, marginTop: 10, marginBottom: 14 }}>
                {[
                  { id: 'scan', title: 'Every alcohol sale: scan the ID', words: activeText('The POS asks for the ID the first time an alcohol product goes on an order. Scan the barcode on the back of the driver\'s [[licence]] or ID with the 2D scanner: the name, age and expiry are read and saved to the report. No camera needed.') },
                  { id: 'every', title: 'Every few alcohol sales', words: `The POS asks after a number of alcohol sales.${foodLawWords().idCheckFrequencyHint}` },
                ].map((o) => {
                  const on = (o.id === 'scan') === (Number(triggerEvery) === 1);
                  return (
                    <label key={o.id} style={{ display:'flex', gap: 10, alignItems:'flex-start', padding: '10px 12px', borderRadius: 8, border: `1px solid ${on ? 'var(--acc, #16a34a)' : 'var(--bdr2)'}`, cursor:'pointer' }}>
                      <input type="radio" name="c21-how-often" checked={on} onChange={() => setTriggerEvery(o.id === 'scan' ? 1 : (Number(triggerEvery) > 1 ? triggerEvery : 10))} style={{ marginTop: 3 }} />
                      <span><span style={{ fontSize:17, fontWeight: 700, color:'var(--t1)' }}>{o.title}</span><span style={{ display:'block', fontSize:15, color:'var(--t3)', marginTop: 2 }}>{o.words}</span></span>
                    </label>
                  );
                })}
              </div>
              {Number(triggerEvery) !== 1 && <div style={{ display:'flex', alignItems:'center', gap: 12 }}>
                <span style={{ fontSize:16, color:'var(--t2)' }}>Every</span>
                <input type="number" min={1} max={1000}
                  value={triggerEvery}
                  onChange={e => setTriggerEvery(e.target.value)}
                  style={{
                    width: 90, padding: '10px 12px', borderRadius: 8,
                    border: '1px solid var(--bdr2)', background: 'var(--bg2)',
                    color: 'var(--t1)', fontSize: 16, fontWeight: 700, fontFamily:'inherit',
                    textAlign: 'center',
                  }}/>
                <span style={{ fontSize:16, color:'var(--t2)' }}>alcohol sales</span>
              </div>}
              {Number(triggerEvery) !== 1 && <div style={{ marginTop: 14, padding: '10px 12px', background:'var(--bg2)', borderRadius: 8,
                fontSize:15, color:'var(--t3)', display:'flex', alignItems:'center', gap: 10,
              }}>
                <span>Current counter: <strong style={{ color:'var(--t1)' }}>{counter}</strong> / {triggerEvery}</span>
                <button onClick={resetCounter} style={{
                  marginLeft:'auto', padding:'5px 10px', borderRadius: 6,
                  background:'transparent', border:'1px solid var(--bdr2)',
                  color:'var(--t2)', fontSize:15, fontWeight: 600, cursor:'pointer', fontFamily:'inherit',
                }}>Reset</button>
              </div>}
            </Card>

            {/* Save */}
            <div style={{ display:'flex', alignItems:'center', gap: 12, marginTop: 18 }}>
              <button onClick={save} disabled={saving} style={{
                padding: '12px 26px', borderRadius: 10, fontFamily:'inherit',
                background:'var(--acc)', color: '#0b0c10', border: 'none',
                fontSize:17, fontWeight: 800, cursor: saving ? 'wait' : 'pointer',
                opacity: saving ? 0.6 : 1,
              }}>{saving ? 'Saving…' : 'Save settings'}</button>
              {savedAt && <span style={{ fontSize:15, color:'var(--good)' }}>✓ Saved {activeUsWords() ? localeTimeString(new Date(savedAt), { hour: 'numeric', minute: '2-digit' }) : new Date(savedAt).toLocaleTimeString()}</span>}
            </div>
          </div>
        )}

        {tab === 'report' && <Challenge21Report locationId={locationId}/>}
      </div>
    </div>
  );
}

const pageStyle = { color: 'var(--t1)' };

function Card({ children, disabled }) {
  return (
    <div style={{
      padding: 18, borderRadius: 12, marginBottom: 14,
      background: 'var(--bg1)', border: '1px solid var(--bdr)',
      opacity: disabled ? 0.55 : 1, pointerEvents: disabled ? 'none' : 'auto',
    }}>{children}</div>
  );
}

function Row({ children }) {
  return <div style={{ display:'flex', alignItems:'center', justifyContent:'space-between', gap: 14 }}>{children}</div>;
}

function Switch({ checked, onChange }) {
  return (
    <button type="button" data-sw onClick={() => onChange(!checked)} style={{
      width: 52, height: 30, borderRadius: 30,
      background: checked ? 'var(--acc)' : '#cbd5e1',
      border: 'none', cursor: 'pointer', position: 'relative',
      transition: 'background 0.15s', fontFamily: 'inherit',
    }}>
      <span style={{
        position: 'absolute', top: 3, left: checked ? 25 : 3,
        width: 24, height: 24, borderRadius: '50%',
        background: 'white', transition: 'left 0.15s',
        boxShadow: '0 1px 3px rgba(0,0,0,0.25)',
      }}/>
    </button>
  );
}

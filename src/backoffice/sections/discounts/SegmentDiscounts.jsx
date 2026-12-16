// src/backoffice/sections/discounts/SegmentDiscounts.jsx (5.12.271)
//
// Discounts, Automatic discounts: "Discounts for a segment". Peter, 10 Dec 2026: "a way to add
// someone to a list and that then = a discount ... people that always get 100% off", tied to a
// segment, set up as a DISCOUNT RULE (not a promotion).
//
// A rule here is: everyone in a segment gets X% or an amount off, the whole order or chosen
// categories, with no code. It is saved as an offer with auto_segment_id (migration 20270117a) so
// it rides the path every channel and the online order checks already trust: the checkout asks
// promo-redeem ('auto') once it knows the customer. These rows are hidden from Promotions.

import { useEffect, useState } from 'react';
import { supabase, getActiveLocationSync } from '../../../lib/supabase';
import { svCard, svField, svLabel } from '../../kit/svKit.js';
import { money, currencySymbol } from '../../../lib/currency';
import { activeWord } from '../../../lib/venueWords.js';   // 5.12.313: UK and US words

const S = {
  card: { ...svCard, background: 'var(--bg1)', marginBottom: 14 },
  h2: { fontSize: 21, fontWeight: 700, color: 'var(--t1)', marginBottom: 6 },
  desc: { fontSize: 17, color: 'var(--t2)', marginBottom: 16, lineHeight: 1.5 },
  label: svLabel,
  input: svField,
  btn: { minHeight: 48, padding: '0 20px', borderRadius: 12, border: 'none', cursor: 'pointer', fontSize: 17, fontWeight: 700, fontFamily: 'inherit' },
  row: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14, marginBottom: 14 },
  hint: { fontSize: 15, color: 'var(--t3)', marginTop: 6, lineHeight: 1.5 },
  pill: { display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 12px', borderRadius: 99, fontSize: 15, fontWeight: 700, background: 'var(--bg3)', border: '1px solid var(--bdr)', color: 'var(--t2)' },
};
const BLANK = { name: '', auto_segment_id: '', reward_type: 'percent', reward_value: 100, include_category_ids: [], venue_ids: [], per_customer_limit: 0, active: true };

export default function SegmentDiscounts({ showToast }) {
  const [locId, setLocId] = useState(null);
  const [rows, setRows] = useState(null);
  const [segments, setSegments] = useState([]);
  const [categories, setCategories] = useState(null);
  const [venues, setVenues] = useState([]);
  const [editing, setEditing] = useState(null);
  const [catQ, setCatQ] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const invoke = (fn, action, extra = {}, id = locId) => supabase.functions.invoke(fn, { body: { action, ops_location_id: id, ...extra } })
    .then(({ data, error }) => { if (error) throw new Error(error.message); if (data?.error) throw new Error(data.error); return data; });

  const load = async (id = locId) => {
    const d = await invoke('marketing-admin', 'list_offers', {}, id);
    setRows((d.offers || []).filter((o) => o.auto_segment_id));
    setVenues(d.venues || []);
  };

  useEffect(() => {
    (async () => {
      try {
        const id = await getActiveLocationSync(); setLocId(id);
        if (!supabase || !id) { setRows([]); return; }
        await load(id);
        invoke('marketing-segments', 'list_segments', {}, id).then((d) => setSegments(d.segments || [])).catch(() => {});
        invoke('marketing-segments', 'menu_catalogue', {}, id).then((d) => setCategories(d.categories || [])).catch(() => setCategories([]));
      } catch { setRows([]); }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const segName = (id) => (segments.find((x) => x.id === id) || {}).name || 'a segment';
  // Categories by NAME: one choice covers that category at every site (each site has its own id).
  const picksOf = (ids) => {
    const set = new Set(ids || []);
    const named = (categories || []).filter((c) => (c.ids || []).some((i) => set.has(i)));
    const known = new Set(named.flatMap((c) => c.ids || []));
    return { named, unknown: [...set].filter((i) => !known.has(i)) };
  };
  const summary = (o) => {
    const what = o.reward_type === 'percent' ? `${Number(o.reward_value)}% off` : `${money(o.reward_value)} off`;
    const cats = picksOf(o.include_category_ids).named.map((c) => c.label);
    return `${what} ${cats.length ? cats.join(', ') : 'the whole order'}`;
  };

  const save = async () => {
    const o = editing;
    if (!o.name.trim()) { setErr('Give the discount a name.'); return; }
    if (!o.auto_segment_id) { setErr('Choose the segment that gets this discount.'); return; }
    const value = Number(o.reward_value) || 0;
    if (value <= 0 || (o.reward_type === 'percent' && value > 100)) { setErr(o.reward_type === 'percent' ? 'The percent must be between 1 and 100.' : 'Enter the amount off.'); return; }
    setBusy(true); setErr('');
    try {
      await invoke('marketing-admin', 'save_offer', { offer: {
        ...(o.id ? { id: o.id } : {}),
        name: o.name.trim(), reward_type: o.reward_type, reward_value: value, reward_label: o.name.trim(),
        auto_segment_id: o.auto_segment_id,
        include_category_ids: o.include_category_ids || [],
        venue_ids: Array.isArray(o.venue_ids) ? o.venue_ids : [],
        per_customer_limit: Math.max(0, Math.round(Number(o.per_customer_limit) || 0)),
        code_prefix: 'AUTO', code_length: 10, active: !!o.active,
      } });
      setEditing(null); setCatQ('');
      await load();
      showToast?.(`"${o.name.trim()}" saved`, 'success');
    } catch (e) { setErr(e.message || 'Could not save'); } finally { setBusy(false); }
  };

  const setActive = async (o, active) => {
    try { await invoke('marketing-admin', 'save_offer', { offer: { id: o.id, name: o.name, active } }); await load(); showToast?.(`"${o.name}" turned ${active ? 'on' : 'off'}`, 'info'); }
    catch (e) { showToast?.(`"${o.name}" was NOT changed: ${e.message}`, 'error'); }
  };

  if (!supabase || rows === null) return null;
  const picks = editing ? picksOf(editing.include_category_ids) : null;
  const hits = editing && catQ.trim() ? (categories || []).filter((c) => c.label.toLowerCase().includes(catQ.trim().toLowerCase()) && !picks.named.includes(c)).slice(0, 12) : [];
  const drop = (ids) => setEditing({ ...editing, include_category_ids: (editing.include_category_ids || []).filter((i) => !ids.includes(i)) });

  return (
    <div style={{ ...S.card, marginTop: 24 }}>
      <div style={S.h2}>Discounts for a segment</div>
      <div style={S.desc}>Everyone in a segment gets this discount by itself, with no code: at the POS and the kiosk once the customer is on the order, and online once they are signed in. Add people to a segment by hand in Customers, Segments (Hand picked people).</div>

      {!editing && (
        <button style={{ ...S.btn, background: 'var(--acc)', color: '#0e0f14', marginBottom: 16 }} onClick={() => { setEditing({ ...BLANK }); setErr(''); }}>+ Add discount for a segment</button>
      )}

      {!editing && rows.length === 0 && <div style={{ fontSize: 17, color: 'var(--t3)' }}>None yet.</div>}
      {!editing && rows.map((o) => (
        <div key={o.id} style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 0', borderTop: '1px solid var(--bdr)', flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 220 }}>
            <div style={{ fontSize: 17, fontWeight: 700, color: 'var(--t1)' }}>{o.name} <span style={{ ...S.pill, marginLeft: 6, color: o.active ? 'var(--grn)' : 'var(--t4)' }}>{o.active ? 'On' : 'Off'}</span></div>
            <div style={{ fontSize: 15, color: 'var(--t2)', marginTop: 2 }}>{segName(o.auto_segment_id)}: {summary(o)}</div>
            <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 2 }}>Used {o.redeemed_count || 0} {o.redeemed_count === 1 ? 'time' : 'times'}{(o.venue_ids || []).length ? ` · ${(o.venue_ids || []).length} ${(o.venue_ids || []).length === 1 ? 'site' : 'sites'}` : ' · every site'}</div>
          </div>
          <button style={{ ...S.btn, background: 'var(--bg3)', color: 'var(--t2)' }} onClick={() => setActive(o, !o.active)}>{o.active ? 'Turn off' : 'Turn on'}</button>
          <button style={{ ...S.btn, background: 'var(--bg3)', color: 'var(--t2)' }} onClick={() => { setEditing({ ...BLANK, ...o, include_category_ids: o.include_category_ids || [], venue_ids: o.venue_ids || [] }); setErr(''); }}>Edit</button>
        </div>
      ))}

      {editing && (
        <div>
          <div style={{ marginBottom: 14 }}>
            <label style={S.label}>Name (shown on the {activeWord('bill')} and the receipt)</label>
            <input style={S.input} value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} placeholder="Owners" />
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={S.label}>Segment</label>
            <select style={S.input} value={editing.auto_segment_id || ''} onChange={(e) => setEditing({ ...editing, auto_segment_id: e.target.value })}>
              <option value="">Choose a segment</option>
              {segments.map((x) => <option key={x.id} value={x.id}>{x.name}{x.member_count != null ? ` (${x.member_count})` : ''}</option>)}
            </select>
            {segments.length === 0 && <div style={S.hint}>No segments yet. Make one in Customers, Segments.</div>}
          </div>
          <div style={S.row}>
            <div>
              <label style={S.label}>Discount</label>
              <select style={S.input} value={editing.reward_type} onChange={(e) => setEditing({ ...editing, reward_type: e.target.value })}>
                <option value="percent">% off</option>
                <option value="fixed">{currencySymbol()} off</option>
              </select>
            </div>
            <div>
              <label style={S.label}>{editing.reward_type === 'percent' ? 'Percent' : `Amount (${currencySymbol()})`}</label>
              <input style={S.input} type="number" min={0} value={editing.reward_value} onChange={(e) => setEditing({ ...editing, reward_value: e.target.value })} />
            </div>
          </div>
          <div style={{ marginBottom: 14 }}>
            <label style={S.label}>Only these categories (leave empty for the whole order)</label>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 6 }}>
              {picks.named.map((c) => (
                <span key={c.label} style={S.pill}>{c.label}
                  <button type="button" aria-label={`Remove ${c.label}`} style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--t3)', padding: 0, fontSize: 17 }} onClick={() => drop(c.ids)}>✕</button>
                </span>
              ))}
              {picks.unknown.length > 0 && (
                <span style={S.pill}>{picks.unknown.length} no longer on the menu
                  <button type="button" aria-label="Remove" style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--t3)', padding: 0, fontSize: 17 }} onClick={() => drop(picks.unknown)}>✕</button>
                </span>
              )}
            </div>
            <input style={S.input} value={catQ} onChange={(e) => setCatQ(e.target.value)} placeholder={categories ? 'Type a category name' : 'Loading…'} />
            {hits.length > 0 && (
              <div style={{ border: '1px solid var(--bdr)', borderRadius: 10, marginTop: 6, background: 'var(--bg2)', maxHeight: 220, overflowY: 'auto' }}>
                {hits.map((c) => (
                  <button type="button" key={c.label} style={{ display: 'block', width: '100%', textAlign: 'left', minHeight: 48, padding: '0 14px', border: 'none', background: 'transparent', cursor: 'pointer', color: 'var(--t1)', fontSize: 17, fontFamily: 'inherit' }}
                    onClick={() => { setEditing({ ...editing, include_category_ids: [...new Set([...(editing.include_category_ids || []), ...c.ids])] }); setCatQ(''); }}>
                    {c.label}{c.venues > 1 ? <span style={{ color: 'var(--t3)' }}> · {c.venues} sites</span> : null}
                  </button>
                ))}
              </div>
            )}
          </div>
          {venues.length > 1 && (
            <div style={{ marginBottom: 14 }}>
              <label style={S.label}>Sites (none checked means every site)</label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                {venues.map((v) => {
                  const on = (editing.venue_ids || []).includes(v.id);
                  return (
                    <button type="button" key={v.id} style={{ ...S.btn, background: on ? 'var(--acc-d)' : 'var(--bg3)', color: on ? 'var(--acc)' : 'var(--t2)', border: `1.5px solid ${on ? 'var(--acc)' : 'var(--bdr)'}` }}
                      onClick={() => setEditing({ ...editing, venue_ids: on ? editing.venue_ids.filter((i) => i !== v.id) : [...(editing.venue_ids || []), v.id] })}>{v.name}</button>
                  );
                })}
              </div>
            </div>
          )}
          <div style={{ marginBottom: 14, maxWidth: 320 }}>
            <label style={S.label}>Uses per customer (0 = no limit)</label>
            <input style={S.input} type="number" min={0} value={editing.per_customer_limit} onChange={(e) => setEditing({ ...editing, per_customer_limit: e.target.value })} />
          </div>
          <div style={S.hint}>A sale this discount makes free earns no loyalty points or stamps.</div>
          {err && <div style={{ fontSize: 17, color: 'var(--red)', marginTop: 10 }}>{err}</div>}
          <div style={{ display: 'flex', gap: 12, marginTop: 16 }}>
            <button style={{ ...S.btn, background: 'var(--acc)', color: '#0e0f14' }} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
            <button style={{ ...S.btn, background: 'var(--bg3)', color: 'var(--t2)' }} disabled={busy} onClick={() => { setEditing(null); setErr(''); setCatQ(''); }}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

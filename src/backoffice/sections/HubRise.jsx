// src/backoffice/sections/HubRise.jsx
//
// Back Office → Channels → "3rd Party orders" (delivery apps). Stage 4: the UrbanPiper card
// (UrbanPiperCard.jsx) sits at the top; the HubRise card below stays as it was until HubRise goes.
// UrbanPiper round 2 (17 Dec 2026): the HubRise card is hidden at a US venue and at a site connected
// to UrbanPiper (one delivery app connection per site). A site still connected to HubRise always
// sees it, so it can be disconnected.
// Connect a venue to HubRise (OAuth only — v5.5.850 removed the personal-token path),
// publish the menu, resync stock, set the accept policy, and see sync status. The access
// token lives server-side only — this screen talks to the hubrise-* edge functions.

import { useEffect, useState, useCallback } from 'react';
import { getActiveLocationSync, supabase } from '../../lib/supabase';
import {
  hubriseStatus, hubriseOAuthStart, hubriseSetPolicy, hubriseSetMenus,
  hubriseDisconnect, hubrisePushCatalog, hubriseResyncStock,
  setHubriseConnected, setHubriseAutoReceipt,
} from '../../lib/hubrise';
import EzcaterSettings from './EzcaterSettings';
import UrbanPiperCard from './UrbanPiperCard';
import EzcaterItemMatching from './EzcaterItemMatching';
import { ezcaterStatus } from '../../lib/ezcater';
import { ezcaterVisible } from '../../lib/ezcaterVisibility';
import { Icon } from '../../components/ServOSIcons';
import { activeRegionPack } from '../../lib/regionPack';
import { isUrbanpiperConnected, URBANPIPER_STATUS_EVENT } from '../../lib/deliveryAppPush';

/**
 * Is the HubRise card shown? Never at a US venue and never at a site connected to UrbanPiper,
 * unless the site is still connected to HubRise (then it stays, so staff can disconnect it).
 */
function showHubriseCard({ usVenue, urbanpiperConnected, hubriseConnected }) {
  if (hubriseConnected) return true;
  return !usVenue && !urbanpiperConnected;
}

// How often the page reads the UrbanPiper card's connected flag again (the card sets it when it
// loads or connects, after this page has drawn).

const S = {
  wrap: { maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 16 },
  card: { background: 'var(--bg2)', border: '1px solid var(--bdr)', borderRadius: 14, padding: 18 },
  h1: { fontSize: 20, fontWeight: 800, color: 'var(--t1)', margin: 0 },
  sub: { fontSize: 13, color: 'var(--t3)', marginTop: 4, lineHeight: 1.5 },
  h2: { fontSize: 14, fontWeight: 800, color: 'var(--t1)', margin: '0 0 10px' },
  label: { fontSize: 12, fontWeight: 700, color: 'var(--t3)', marginBottom: 6 },
  input: { width: '100%', padding: '10px 12px', borderRadius: 9, border: '1px solid var(--bdr2)', background: 'var(--bg3)', color: 'var(--t1)', fontSize: 13, fontFamily: 'inherit' },
  btn: { padding: '9px 16px', borderRadius: 9, border: 'none', background: 'var(--acc)', color: '#0b0c10', fontSize: 13, fontWeight: 800, cursor: 'pointer', fontFamily: 'inherit' },
  btnGhost: { padding: '9px 16px', borderRadius: 9, border: '1px solid var(--bdr2)', background: 'transparent', color: 'var(--t1)', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' },
  btnDanger: { padding: '9px 16px', borderRadius: 9, border: '1px solid #ef444455', background: 'transparent', color: '#ef4444', fontSize: 13, fontWeight: 700, cursor: 'pointer', fontFamily: 'inherit' },
  row: { display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' },
  kv: { display: 'flex', justifyContent: 'space-between', gap: 12, padding: '7px 0', borderBottom: '1px solid var(--bdr)', fontSize: 13 },
  k: { color: 'var(--t3)' },
  v: { color: 'var(--t1)', fontWeight: 600, textAlign: 'right' },
  pill: (ok) => ({ display: 'inline-block', padding: '3px 10px', borderRadius: 99, fontSize: 11, fontWeight: 800, background: ok ? '#22c55e22' : '#88878022', color: ok ? '#22c55e' : 'var(--t3)' }),
  note: (kind) => ({ fontSize: 12.5, padding: '9px 12px', borderRadius: 9, marginTop: 4, background: kind === 'err' ? '#ef444418' : '#22c55e18', color: kind === 'err' ? '#ef4444' : '#16a34a' }),
  empty: { color: 'var(--t3)', fontSize: 14, padding: 24 },
};

const fmt = (t) => (t ? new Date(t).toLocaleString() : '—');

// A connection-resource row: name on top, the HubRise id (= our internal id) beneath in mono.
function Res({ k, name, id, fallback }) {
  return (
    <div style={S.kv}>
      <span style={S.k}>{k}</span>
      <span style={{ ...S.v, display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
        <span>{name || fallback || '—'}</span>
        {id ? <span style={{ fontSize: 11, color: 'var(--t4)', fontWeight: 500, fontFamily: 'var(--font-mono, monospace)' }}>{id}</span> : null}
      </span>
    </div>
  );
}

export default function HubRise() {
  const [locId, setLocId] = useState(null);
  const [status, setStatus] = useState(null);
  const [menus, setMenus] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState(null); // {kind, text}
  // ezCater is a US marketplace: shown for USD venues, or wherever the company
  // is already connected. UK venues never see it (lib/ezcaterVisibility).
  const [ezShow, setEzShow] = useState(false);
  // The UrbanPiper card's connected flag for this site (lib/deliveryAppRouter urbanpiperConnectedKey).
  const [upConnected, setUpConnected] = useState(false);
  useEffect(() => {
    if (!locId) return undefined;
    // The UrbanPiper card fires this event when it sets the flag (after this page draws).
    const read = () => setUpConnected(!!isUrbanpiperConnected(locId));
    read();
    window.addEventListener(URBANPIPER_STATUS_EVENT, read);
    return () => window.removeEventListener(URBANPIPER_STATUS_EVENT, read);
  }, [locId]);

  const refresh = useCallback(async (id) => {
    try {
      const r = await hubriseStatus(id);
      setStatus(r?.status || { connected: false });
      setHubriseConnected(id, !!r?.status?.connected);
      setHubriseAutoReceipt(id, r?.status?.auto_print_receipt !== false);
    } catch (e) { setMsg({ kind: 'err', text: e.message }); }
  }, []);

  // Export every catalog ref code (name → HubRise ref) as CSV. The HubRise ref of a product /
  // category / option IS its internal ServOS id (so an inbound order's sku_ref maps straight back);
  // this lets the operator find/verify any ref — the integration sheet's "view ref codes" + the
  // demo checklist's "find/export refs" requirement.
  const exportRefs = useCallback(async () => {
    if (!locId) return;
    setBusy('refs');
    try {
      const [{ data: cats }, { data: items }, { data: groups }] = await Promise.all([
        supabase.from('menu_categories').select('id,name,label').eq('location_id', locId),
        supabase.from('menu_items').select('id,name,menu_name,parent_id,archived').eq('location_id', locId),
        supabase.from('modifier_groups').select('id,name,options').eq('location_id', locId),
      ]);
      const rows = [['Type', 'Name', 'HubRise ref']];
      (cats || []).forEach((c) => rows.push(['Category', c.label || c.name || '', c.id]));
      (items || []).filter((it) => !it.archived).forEach((it) => rows.push([it.parent_id ? 'SKU / variant' : 'Product', it.menu_name || it.name || '', it.id]));
      (groups || []).forEach((g) => {
        rows.push(['Option list', g.name || '', g.id]);
        (g.options || []).forEach((o) => rows.push(['Option', o.name || '', o.itemId || o.id]));
      });
      const csv = rows.map((r) => r.map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
      const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = `hubrise-catalog-refs.csv`; a.click(); URL.revokeObjectURL(a.href);
      setMsg({ kind: 'ok', text: `Exported ${rows.length - 1} catalog ref codes.` });
    } catch (e) { setMsg({ kind: 'err', text: e.message }); }
    setBusy('');
  }, [locId]);

  useEffect(() => {
    (async () => {
      const id = await getActiveLocationSync();
      setLocId(id);
      if (!id) { setLoading(false); return; }
      try {
        const { data: ms } = await supabase.from('menus').select('id, name, is_active').eq('location_id', id).order('sort_order', { ascending: true });
        setMenus(ms || []);
      } catch { /* menus optional */ }
      // Decide whether this venue sees ezCater at all. Both reads are best
      // effort: an unknown currency reads as GBP (the platform default) and an
      // unreachable status reads as not connected, so a failure hides rather
      // than shows.
      try {
        const [{ data: loc }, ez] = await Promise.all([
          supabase.from('locations').select('currency').eq('id', id).maybeSingle(),
          ezcaterStatus(id).catch(() => null),
        ]);
        setEzShow(ezcaterVisible({ currency: loc?.currency, connected: !!ez?.status?.connected }));
      } catch { setEzShow(false); }
      // Surface the OAuth redirect result, then clean the URL.
      try {
        const q = new URLSearchParams(window.location.search);
        if (q.get('hubrise') === 'connected') setMsg({ kind: 'ok', text: 'Connected to HubRise.' });
        if (q.get('hubrise') === 'error') setMsg({ kind: 'err', text: `Connection failed: ${q.get('msg') || 'unknown error'}` });
        if (q.get('hubrise')) { q.delete('hubrise'); q.delete('msg'); window.history.replaceState({}, '', `${window.location.pathname}?${q.toString()}`.replace(/\?$/, '')); }
      } catch { /* ignore */ }
      await refresh(id);
      setLoading(false);
    })();
  }, [refresh]);

  const run = async (key, fn, okText) => {
    setBusy(key); setMsg(null);
    try { await fn(); if (okText) setMsg({ kind: 'ok', text: okText }); await refresh(locId); }
    catch (e) { setMsg({ kind: 'err', text: e.message }); }
    finally { setBusy(''); }
  };

  const toggleMenu = (id) => {
    const cur = new Set(status?.menu_ids || []);
    cur.has(id) ? cur.delete(id) : cur.add(id);
    run('menus', () => hubriseSetMenus(locId, [...cur]));
  };

  if (loading) return <div style={S.empty}>Loading…</div>;
  if (!locId) return <div style={S.empty}>Pick a location to set up delivery apps.</div>;

  const connected = !!status?.connected;
  // Decision 9.5 (4 Nov 2026): a US venue is not on Deliveroo, Uber Eats or Just Eat, so the
  // copy says "your delivery apps" there. A UK venue reads exactly as before.
  const usVenue = activeRegionPack().country === 'US';
  const showHubrise = showHubriseCard({ usVenue, urbanpiperConnected: upConnected, hubriseConnected: connected });

  return (
    <div style={S.wrap}>
      <div>
        <h1 style={{ ...S.h1, display: 'flex', alignItems: 'center', gap: 8 }}><Icon name="link" size={20} />3rd Party orders</h1>
        <div style={S.sub}>
          {/* Stage 4 (UrbanPiper): the page talks about the delivery apps, not the pipe they come through. */}
          {usVenue
            ? 'Take DoorDash, Uber Eats and Grubhub orders straight into the Orders Hub and the kitchen, send them your menu, and keep sold out items in step. Each order tells the app how it is going as staff move it on.'
            : 'Take Deliveroo, Uber Eats and Just Eat orders straight into the Orders Hub and the kitchen, send them your menu, and keep sold out items in step. Each order tells the app how it is going as staff move it on.'}
        </div>
      </div>

      {/* Stage 4: UrbanPiper sits above HubRise (HubRise stays as it is until it is removed). */}
      <UrbanPiperCard locationId={locId} country={usVenue ? 'US' : 'GB'} />

      {showHubrise && msg && <div style={S.note(msg.kind)}>{msg.text}</div>}

      {/* Connection (HubRise): hidden at a US venue and at a site on UrbanPiper (showHubriseCard). */}
      {showHubrise && (
      <div style={S.card}>
        <div style={{ ...S.row, justifyContent: 'space-between' }}>
          <div style={S.h2}>Connection</div>
          <span style={S.pill(connected)}>{connected ? 'Connected' : 'Not connected'}</span>
        </div>

        {connected ? (
          <>
            {/* All four HubRise resources shown with name + id (required by the integration sheet). */}
            <Res k="HubRise account" name={status.account_name} id={status.hubrise_account_id} />
            <Res k="Location" name={status.hubrise_location_name} id={status.hubrise_location_id} />
            <Res k="Catalog" name={status.catalog_name} id={status.catalog_id} fallback={status.catalog_id ? 'published' : 'not published'} />
            <Res k="Customer list" name={status.hubrise_customer_list_name} id={status.hubrise_customer_list_id} fallback={status.hubrise_customer_list_id ? 'linked' : 'not linked'} />
            <div style={S.kv}><span style={S.k}>Currency</span><span style={S.v}>{status.currency || '—'}</span></div>
            <div style={S.kv}><span style={S.k}>Order callbacks</span><span style={S.v}>{status.callbacks_registered_at ? `registered ${fmt(status.callbacks_registered_at)}` : 'not registered'}</span></div>
            <div style={{ ...S.row, marginTop: 14 }}>
              <a href={status.manager_url || 'https://manager.hubrise.com'} target="_blank" rel="noopener noreferrer"
                 style={{ ...S.btnGhost, textDecoration: 'none', display: 'inline-block' }}>Manage in HubRise ↗</a>
              <button style={S.btnDanger} disabled={busy === 'disc'} onClick={() => {
                if (!confirm('Disconnect this venue from HubRise? Channels will stop receiving orders and the menu will no longer update.')) return;
                run('disc', () => hubriseDisconnect(locId), 'Disconnected from HubRise.');
              }}>{busy === 'disc' ? '…' : 'Disconnect'}</button>
            </div>
          </>
        ) : (
          <>
            <div style={{ ...S.sub, marginTop: 0, marginBottom: 14 }}>
              Link your HubRise account — authorize in HubRise.
            </div>
            <div style={S.row}>
              <button style={S.btn} disabled={busy === 'oauth'} onClick={() => run('oauth', async () => {
                const r = await hubriseOAuthStart(locId);
                if (r?.url) window.location.href = r.url; else throw new Error('Could not start authorization');
              })}>{busy === 'oauth' ? '…' : 'Connect with HubRise'}</button>
            </div>
          </>
        )}
      </div>
      )}

      {/* Which menu publishes */}
      {connected && (
        <div style={S.card}>
          <div style={S.h2}>Menu to publish</div>
          <div style={{ ...S.sub, marginTop: 0, marginBottom: 10 }}>
            Choose which menu(s) go to the delivery channels. Prices use each item's <b>Delivery</b> price
            (set per item, or {usVenue ? 'a per-menu tier for one delivery app' : 'a per-menu “Deliveroo +0.50” tier'} in Menu → item → Per-menu pricing tiers).
            Leave all unchecked to publish every online-visible item at its delivery price.
          </div>
          {menus.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--t3)' }}>No menus found for this location.</div>
          ) : menus.map((m) => {
            const on = (status?.menu_ids || []).includes(m.id);
            return (
              <label key={m.id} style={{ ...S.row, cursor: 'pointer', padding: '5px 0' }}>
                <input type="checkbox" checked={on} disabled={busy === 'menus'} onChange={() => toggleMenu(m.id)} />
                <span style={{ fontSize: 13, color: 'var(--t1)' }}>{m.name}</span>
                {m.is_active === false && <span style={{ fontSize: 10, color: 'var(--t4)' }}>(inactive)</span>}
              </label>
            );
          })}
          <div style={{ ...S.sub, marginTop: 8 }}>
            {(status?.menu_ids || []).length
              ? `Publishing ${status.menu_ids.length} selected menu(s). Re-publish below after changing this.`
              : 'Publishing all online-visible items.'}
          </div>
        </div>
      )}

      {/* Menu + stock */}
      {connected && (
        <div style={S.card}>
          <div style={S.h2}>Menu &amp; stock</div>
          <div style={S.kv}><span style={S.k}>Catalog</span><span style={S.v}>{status.catalog_name || (status.catalog_id ? 'published' : 'not published')}</span></div>
          <div style={S.kv}><span style={S.k}>Menu last pushed</span><span style={S.v}>{fmt(status.catalog_pushed_at)}</span></div>
          <div style={S.kv}><span style={S.k}>Stock last synced</span><span style={S.v}>{fmt(status.inventory_synced_at)}</span></div>
          {status.catalog_push_error && <div style={S.note('err')}>Last menu push error: {status.catalog_push_error}</div>}
          <div style={{ ...S.row, marginTop: 14 }}>
            <button style={S.btn} disabled={busy === 'cat'} onClick={() => run('cat', () => hubrisePushCatalog(locId), 'Menu published to HubRise.')}>
              {busy === 'cat' ? 'Publishing…' : (status.catalog_id ? 'Re-publish menu' : 'Push menu to HubRise')}
            </button>
            <button style={S.btnGhost} disabled={busy === 'stk'} onClick={() => run('stk', () => hubriseResyncStock(locId), 'Stock resynced to HubRise.')}>
              {busy === 'stk' ? 'Syncing…' : 'Resync stock'}
            </button>
            <button style={S.btnGhost} disabled={busy === 'refs'} onClick={exportRefs}>
              {busy === 'refs' ? 'Exporting…' : 'Download catalog refs (CSV)'}
            </button>
          </div>
          <div style={{ ...S.sub, marginTop: 10 }}>
            {/* v5.11.81: the menu and sold out items follow ServOS by themselves (hubrise-reconcile). */}
            {status.catalog_pushed_at
              ? 'Your menu is kept up to date automatically: a few minutes after any menu change (Menu Manager or a multi site publish), it is pushed again. '
              : 'Push the menu once to let ServOS keep it up to date automatically after every menu change. Until then nothing is pushed by itself, so a menu kept in HubRise is never overwritten. '}
            Sold out (86) items are sent at once from the POS, and an item sold out by its daily count within 2 minutes.
          </div>
        </div>
      )}

      {/* Order handling policy */}
      {connected && (
        <div style={S.card}>
          <div style={S.h2}>Order handling</div>
          <label style={{ ...S.row, cursor: 'pointer' }}>
            <input type="checkbox" checked={!!status.auto_accept} disabled={busy === 'pol'}
              onChange={(e) => run('pol', () => hubriseSetPolicy(locId, { auto_accept: e.target.checked }))} />
            <span style={{ fontSize: 13, color: 'var(--t1)' }}>Auto-accept incoming channel orders</span>
          </label>
          <label style={{ ...S.row, cursor: 'pointer', marginTop: 8 }}>
            <input type="checkbox" checked={status.auto_print_receipt !== false} disabled={busy === 'pol'}
              onChange={(e) => run('pol', () => hubriseSetPolicy(locId, { auto_print_receipt: e.target.checked }))} />
            <span style={{ fontSize: 13, color: 'var(--t1)' }}>Always print a customer receipt for delivery orders</span>
          </label>
          <div style={{ ...S.label, marginTop: 14 }}>Default prep time (minutes) sent to the channel on accept</div>
          <div style={S.row}>
            <input type="number" min="0" style={{ ...S.input, width: 110 }} defaultValue={status.default_prep_minutes ?? 20}
              onBlur={(e) => run('pol', () => hubriseSetPolicy(locId, { default_prep_minutes: Number(e.target.value) }))} />
          </div>
          <div style={{ ...S.sub, marginTop: 10 }}>
            With auto-accept off (recommended), staff accept each order in the Orders Hub and choose a prep
            time; that confirmed time is sent back to the channel.
          </div>
        </div>
      )}

      {/* Sync status */}
      {connected && (
        <div style={S.card}>
          <div style={S.h2}>Sync status</div>
          <div style={S.kv}><span style={S.k}>Last order received</span><span style={S.v}>{fmt(status.last_event_at)}</span></div>
          <div style={S.kv}><span style={S.k}>Last reconcile</span><span style={S.v}>{fmt(status.last_reconcile_at)}</span></div>
          {status.last_error && <div style={S.note('err')}>Last error: {status.last_error}</div>}
        </div>
      )}

      {/* ezCater is the other pipe on this page. It is orders only: we have
          their Orders API but NOT their Menus API, so nobody can push our menu
          to them and their order lines arrive with no id of ours on them. Two
          cards, in the order an operator meets them: connect the account and
          say which ezCater location this venue is, then match their item names
          to ours. Both hide themselves cleanly until the tables are there. */}
      {ezShow && (
        <>
          <div style={{ marginTop: 8 }}>
            <h1 style={{ ...S.h1, display: 'flex', alignItems: 'center', gap: 8 }}><Icon name="utensils" size={20} />ezCater</h1>
            <div style={S.sub}>
              Connect your ezCater account to take their catering orders here. ezCater sends us orders
              but not their menu, so you also match their items to yours once.
            </div>
          </div>
          <EzcaterSettings locationId={locId} />
          <EzcaterItemMatching locationId={locId} />
        </>
      )}
    </div>
  );
}

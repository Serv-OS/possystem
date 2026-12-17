// src/backoffice/sections/DeliveryApps.jsx
//
// Back Office → Channels → "3rd Party orders" (delivery apps). The UrbanPiper card
// (UrbanPiperCard.jsx) connects the site to Deliveroo, Uber Eats, Just Eat (UK) or DoorDash,
// Uber Eats, Grubhub (US); the ezCater cards sit below it for US venues.
// The Back Office section key stays 'hubrise' (BackOfficeApp, boSections): saved section access
// settings may hold it. HubRise itself was removed once the first UrbanPiper site was live; its
// old orders still show in reports and history.

import { useEffect, useState } from 'react';
import { getActiveLocationSync, supabase } from '../../lib/supabase';
import EzcaterSettings from './EzcaterSettings';
import UrbanPiperCard from './UrbanPiperCard';
import EzcaterItemMatching from './EzcaterItemMatching';
import { ezcaterStatus } from '../../lib/ezcater';
import { ezcaterVisible } from '../../lib/ezcaterVisibility';
import { Icon } from '../../components/ServOSIcons';
import { activeRegionPack } from '../../lib/regionPack';

const S = {
  wrap: { maxWidth: 760, display: 'flex', flexDirection: 'column', gap: 16 },
  h1: { fontSize: 20, fontWeight: 800, color: 'var(--t1)', margin: 0 },
  sub: { fontSize: 13, color: 'var(--t3)', marginTop: 4, lineHeight: 1.5 },
  empty: { color: 'var(--t3)', fontSize: 14, padding: 24 },
};

export default function DeliveryApps() {
  const [locId, setLocId] = useState(null);
  const [loading, setLoading] = useState(true);
  // ezCater is a US marketplace: shown for USD venues, or wherever the company
  // is already connected. UK venues never see it (lib/ezcaterVisibility).
  const [ezShow, setEzShow] = useState(false);

  useEffect(() => {
    (async () => {
      const id = await getActiveLocationSync();
      setLocId(id);
      if (!id) { setLoading(false); return; }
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
      setLoading(false);
    })();
  }, []);

  if (loading) return <div style={S.empty}>Loading…</div>;
  if (!locId) return <div style={S.empty}>Pick a location to set up delivery apps.</div>;
  // Decision 9.5 (4 Nov 2026): a US venue is not on Deliveroo or Just Eat, so the copy names the
  // US delivery apps there.
  const usVenue = activeRegionPack().country === 'US';
  return (
    <div style={S.wrap}>
      <div>
        <h1 style={{ ...S.h1, display: 'flex', alignItems: 'center', gap: 8 }}><Icon name="link" size={20} />3rd Party orders</h1>
        <div style={S.sub}>
          {usVenue
            ? 'Take DoorDash, Uber Eats and Grubhub orders straight into the Orders Hub and the kitchen, send them your menu, and keep sold out items in step. Each order tells the app how it is going as staff move it on.'
            : 'Take Deliveroo, Uber Eats and Just Eat orders straight into the Orders Hub and the kitchen, send them your menu, and keep sold out items in step. Each order tells the app how it is going as staff move it on.'}
        </div>
      </div>
      <UrbanPiperCard locationId={locId} country={usVenue ? 'US' : 'GB'} />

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

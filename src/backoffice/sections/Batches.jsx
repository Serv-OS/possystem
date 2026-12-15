/**
 * Batches (Produce > Batches, 'Batch and prep' for a multi site company): the router (multi site
 * stock Drop 2, v5.11.93, contract 3.1).
 *
 *   scope not loaded yet  the Loading line
 *   one site company      BatchesSite through BatchesSiteHow, under a strip with the Prep list button
 *                         (v5.12.299: the forecast prep plan is for every company, one site or many).
 *                         Gap C: it reads How too, says when an item is made to order here and offers
 *                         Set to Made here, the one screen where a one site company can change it.
 *   All sites or a group  BatchHowGrid: batch and prep recipes by site, one choice per site
 *                         (Bought in, Made in batches here, Made to order here)
 *   one site picked       BatchesSite for that site inside BatchSiteTools (Prep list, Print labels),
 *                         keyed on the site so its mount loads run again on a picker change. It goes
 *                         through BatchesSiteHow too, which lets New batch refuse a made to order item.
 *
 * No StockSiteGate: on All sites the router shows the company view.
 */

import { useStockScope } from '../StockScope';
import BatchesSiteHow from './produce/BatchesSiteHow';
import BatchHowGrid from './produce/BatchHowGrid';
import BatchSiteTools from './produce/BatchSiteTools';

export default function Batches({ orgCtx = null, siteId = null } = {}) {
  const sc = useStockScope();
  if (!sc.ready) return <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>;
  if (!sc.multi) return <BatchSiteTools siteId={siteId || sc.oneSite?.id || null} orgCtx={orgCtx}><BatchesSiteHow siteId={siteId} /></BatchSiteTools>;
  if (!sc.oneSite) return <BatchHowGrid orgCtx={orgCtx} />;
  return <BatchSiteTools siteId={sc.oneSite.id} orgCtx={orgCtx}><BatchesSiteHow key={sc.oneSite.id} siteId={sc.oneSite.id} /></BatchSiteTools>;
}

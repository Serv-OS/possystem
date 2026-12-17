/**
 * Batches (Produce > Batches, 'Batch and prep' for a multi site company): the router (multi site
 * stock Drop 2, v5.11.93, contract 3.1).
 *
 *   scope not loaded yet  the Loading line
 *   All sites or a group  BatchHowGrid: batch and prep recipes by site, one choice per site
 *                         (Bought in, Made in batches here, Made to order here)
 *   one site              the only one, or the one picked (5.12.318: the same screen for both):
 *                         BatchesSite inside BatchSiteTools (Prep list, Print labels, How each is made),
 *                         keyed on the site so its mount loads run again on a picker change. It goes
 *                         through BatchesSiteHow, which lets New batch refuse a made to order item and
 *                         offers Set to Made here.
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
  if (sc.multi && !sc.oneSite) return <BatchHowGrid orgCtx={orgCtx} />;
  const id = sc.multi ? sc.oneSite.id : siteId || sc.oneSite?.id || null;
  return <BatchSiteTools siteId={id} orgCtx={orgCtx}><BatchesSiteHow key={id} siteId={id} /></BatchSiteTools>;
}

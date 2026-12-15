/**
 * BatchesSiteHow: the one site Batches screen of a site in a MULTI SITE company, with the How guard.
 * It hands BatchesSite a reader of how this site gets each made item (Bought in, Made here, Made to
 * order), so New batch can refuse a made to order item. The rules are in lib/stock/batchHowRules.js.
 * A one site company never comes here (Batches.jsx): its screen is the one it always had.
 */

import BatchesSite from './BatchesSite';
import { supabase } from '../../../lib/supabase';
import { readSupplyModes } from '../../../lib/stock/batchHowRules';

const loadHow = (siteId, itemIds) => readSupplyModes(supabase, siteId, itemIds);

export default function BatchesSiteHow({ siteId = null }) {
  return <BatchesSite siteId={siteId} loadHow={loadHow} />;
}

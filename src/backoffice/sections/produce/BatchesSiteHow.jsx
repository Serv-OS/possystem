/**
 * BatchesSiteHow: the one site Batches screen of a site in a MULTI SITE company, with the How line.
 * It hands BatchesSite a reader of how this site gets each made item (Bought in, Made here, Made to
 * order), so New batch and the queue say a made to order item cannot be batched here before anything
 * is pressed, and who can change that (only a company editor; everyone else is told who to ask).
 * The rules are in lib/stock/batchHowRules.js. The batch itself is refused in lib/stock/production.js
 * for every company and every path (gap C); this screen only says so first.
 * A one site company never comes here (Batches.jsx): its screen is the one it always had.
 */

import { useMemo } from 'react';
import BatchesSite from './BatchesSite';
import { supabase } from '../../../lib/supabase';
import { readSupplyModes } from '../../../lib/stock/batchHowRules';
import { useStockScope } from '../../StockScope';

const loadHow = (siteId, itemIds) => readSupplyModes(supabase, siteId, itemIds);

export default function BatchesSiteHow({ siteId = null }) {
  const sc = useStockScope();
  const canChange = !!sc.canEditCompany?.('produce');
  const editors = sc.editorsText || '';
  const howWho = useMemo(() => ({ canChange, editors }), [canChange, editors]);
  return <BatchesSite siteId={siteId} loadHow={loadHow} howWho={howWho} />;
}

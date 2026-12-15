/**
 * BatchesSiteHow: the one site Batches screen, for a company with ONE site and for one site of a
 * company with MANY, with the How line. It hands BatchesSite a reader of how this site gets each made
 * item (Bought in, Made here, Made to order), so New batch and the queue say a made to order item
 * cannot be batched here before anything is pressed, and who can change that. Those who can (the right
 * the Batch and prep grid asks for: change company recipes, which a one site company's kitchen manager
 * has through the Produce section) get Set to Made here, so a kitchen is never stuck: a one site company
 * gets Made to order only from a recipe import's How column and has no other screen for How.
 * The rules are in lib/stock/batchHowRules.js. The batch itself is refused in lib/stock/production.js
 * for every company and every path (gap C); this screen only says so first.
 */

import { useMemo } from 'react';
import BatchesSite from './BatchesSite';
import { supabase } from '../../../lib/supabase';
import { stockApi } from '../../../lib/stock/stockApi';
import { readSupplyModes, setMadeHere } from '../../../lib/stock/batchHowRules';
import { useStockScope } from '../../StockScope';

const loadHow = (siteId, itemIds) => readSupplyModes(supabase, siteId, itemIds);
const onSetMadeHere = (siteId, recipe) => setMadeHere(stockApi, { siteId, recipe });

export default function BatchesSiteHow({ siteId = null }) {
  const sc = useStockScope();
  const canChange = !!sc.canEditCompany?.('produce');
  const editors = sc.editorsText || '';
  const howWho = useMemo(() => ({ canChange, editors }), [canChange, editors]);
  return <BatchesSite siteId={siteId} loadHow={loadHow} howWho={howWho} onSetMadeHere={onSetMadeHere} />;
}

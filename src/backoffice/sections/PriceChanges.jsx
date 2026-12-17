/**
 * PriceChanges: the Purchasing > Price changes router (multi site stock Drop 3, v5.11.96, contract
 * 3.2).
 *
 * 5.12.318: every company gets Supplier prices and Cost per unit (purchasing/PriceChangesCompany.jsx). Only a
 * scope that could not be read gets Cost per unit on its own (purchasing/PriceChangesSite.jsx). Loading while
 * the scope loads.
 */

import { useStockScope } from '../StockScope';
import PriceChangesSite from './purchasing/PriceChangesSite';
import PriceChangesCompany from './purchasing/PriceChangesCompany';

export default function PriceChanges({ orgCtx = null, siteId = null } = {}) {
  const sc = useStockScope();
  if (!sc.ready) return <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>;
  // 5.12.318: one set of screens for every company, one site or many. The older screen is only for a scope
  // that could not be read (siteScope.js companyScreens).
  if (!sc.company) return <PriceChangesSite siteId={siteId} />;
  return <PriceChangesCompany orgCtx={orgCtx} />;
}

/**
 * PurchaseOrders: the Purchasing > Orders router (multi site stock Drop 3, v5.11.96, contract 3.2).
 *
 * 5.12.318: every company gets the Orders list with the approvals waiting on top (purchasing/OrdersCompany.jsx;
 * with 2 or more sites it has a Site column). Only a scope that could not be read gets the older one site
 * screen (purchasing/PurchaseOrdersSite.jsx, whose order form the company list opens too). Loading while the
 * scope loads.
 */

import { useStockScope } from '../StockScope';
import PurchaseOrdersSite from './purchasing/PurchaseOrdersSite';
import OrdersCompany from './purchasing/OrdersCompany';

export default function PurchaseOrders({ orgCtx = null, siteId = null } = {}) {
  const sc = useStockScope();
  if (!sc.ready) return <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>;
  // 5.12.318: one set of screens for every company, one site or many. The older screen is only for a scope
  // that could not be read (siteScope.js companyScreens).
  if (!sc.company) return <PurchaseOrdersSite siteId={siteId} />;
  return <OrdersCompany orgCtx={orgCtx} />;
}

/**
 * Inventory > Stock items: one set of screens for every company, one site or many (5.12.318).
 *
 *  - Every company whose scope was read: the list (stock/items/CompanyItemList.jsx: all sites, a group
 *    or one site; a one site company is always on its one site) and, once an item is opened, its page
 *    (stock/items/ItemPage.jsx).
 *  - Only a scope that could NOT be read (no company to ask about): the older screen, in
 *    stock/items/OneSiteStockItems.jsx (the list on the left, the tabbed editor on the right).
 *
 * While the site scope is still loading the screen says Loading… (the scope answers within 6 s).
 */

import { useEffect, useState } from 'react';
import CompanyNotRead from '../components/CompanyNotRead';
import { useStockScope } from '../StockScope';
import OneSiteStockItems from './stock/items/OneSiteStockItems';
import CompanyItemList from './stock/items/CompanyItemList';
import ItemPage from './stock/items/ItemPage';

/**
 * Another screen asked for one item (a supplier's Items tab, through go('stock-items', { open })):
 * it is taken once and opened, so a later visit starts on the list.
 */
function OpenOnArrival({ take, onOpen }) {
  useEffect(() => { const o = take?.('stock-items'); if (o?.itemId) onOpen(o); }, [take, onOpen]);
  return <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>;
}

export default function StockItems({ orgCtx = null, siteId = null }) {
  const sc = useStockScope();
  const [open, setOpen] = useState(null); // { itemId, tab, siteId }
  if (!sc.ready) return <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>;
  // 5.12.318: one set of screens for every company, one site or many. A company that could not be read says so;
  // the older screen is left only for demo mode, which has no company.
  if (sc.failed) return <CompanyNotRead />;
  if (!sc.company) return <OneSiteStockItems orgCtx={orgCtx} siteId={siteId} />;
  if (!open && sc.peekOpen?.('stock-items')?.itemId) return <OpenOnArrival take={sc.takeOpen} onOpen={setOpen} />;
  if (open) return <ItemPage itemId={open.itemId} startTab={open.tab || 'sites'} focusSiteId={open.siteId || null} orgCtx={orgCtx} onBack={() => setOpen(null)} onOpenItem={(itemId, opts = {}) => setOpen({ itemId, ...opts })} />;
  return <CompanyItemList orgCtx={orgCtx} onOpen={(itemId, opts = {}) => setOpen({ itemId, ...opts })} />;
}

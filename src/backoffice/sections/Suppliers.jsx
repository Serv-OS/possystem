/**
 * Suppliers (Purchasing > Suppliers): the router (multi site stock Drop 1, contract 3.4; 5.12.318: one set of
 * screens for every company, one site or many).
 *
 *   scope not loaded yet  the Loading line
 *   scope not read        SuppliersSplit: the older one site screen, so suppliers still open
 *   a supplier open       SupplierPage (with one site: Details, Delivery days, Items, Changes)
 *   otherwise             SupplierList
 */

import { useEffect, useState } from 'react';
import CompanyNotRead from '../components/CompanyNotRead';
import { useStockScope } from '../StockScope';
import SuppliersSplit from './stock/suppliers/SuppliersSplit';
import SupplierList from './stock/suppliers/SupplierList';
import SupplierPage from './stock/suppliers/SupplierPage';

/**
 * Another screen asked for one supplier (an item's Suppliers tab, through go('suppliers', { open })):
 * it is taken once and opened, so a later visit starts on the list.
 */
function OpenOnArrival({ take, onOpen }) {
  useEffect(() => { const o = take?.('suppliers'); if (o?.id) onOpen(o); }, [take, onOpen]);
  return <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>;
}

export default function Suppliers({ siteId = null } = {}) {
  const sc = useStockScope();
  const [open, setOpen] = useState(null); // { id, tab }
  if (!sc.ready) return <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>;
  // 5.12.318: one set of screens for every company, one site or many. A company that could not be read says so;
  // the older screen is left only for demo mode, which has no company.
  if (sc.failed) return <CompanyNotRead />;
  if (!sc.company) return <SuppliersSplit siteId={siteId} />;
  if (!open && sc.peekOpen?.('suppliers')?.id) return <OpenOnArrival take={sc.takeOpen} onOpen={setOpen} />;
  if (open) return <SupplierPage supplierId={open.id} startTab={open.tab || 'sites'} onBack={() => setOpen(null)} />;
  return <SupplierList onOpen={(id, opts = {}) => setOpen({ id, ...opts })} />;
}

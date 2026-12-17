/**
 * Invoices: the Purchasing > Invoices router (multi site stock Drop 3, v5.11.96, contract 3.2).
 *
 * 5.12.318: every company gets its invoices with match status, missing invoices, the inbox and Scan or upload
 * (purchasing/InvoicesCompany.jsx). Only a scope that could not be read gets Scan or upload on its own
 * (purchasing/InvoicesSite.jsx). Loading while the scope loads.
 */

import { useStockScope } from '../StockScope';
import InvoicesSite from './purchasing/InvoicesSite';
import InvoicesCompany from './purchasing/InvoicesCompany';

export default function Invoices({ orgCtx = null, siteId = null } = {}) {
  const sc = useStockScope();
  if (!sc.ready) return <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div>;
  // 5.12.318: one set of screens for every company, one site or many. The older screen is only for a scope
  // that could not be read (siteScope.js companyScreens).
  if (!sc.company) return <InvoicesSite siteId={siteId} />;
  return <InvoicesCompany orgCtx={orgCtx} />;
}

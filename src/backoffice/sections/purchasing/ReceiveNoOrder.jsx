// purchasing/ReceiveNoOrder.jsx (14 Dec 2026, the one way to receive): goods that came with no order.
// "Receive with no order" (a delivery nobody ordered in ServOS) and "Shop buy" (bought at a shop or cash
// and carry) both post an invoice with a local supplier: Invoices, Scan or upload. Purchasing > Deliveries
// and Purchasing > Orders both show these two, so receiving offers the same choices whichever screen a
// person starts from (lib/stock/receiveRules.js, rule no_order).

import { useStockScope } from '../../StockScope';
import { Btn } from '../stock/stockUi';

export default function ReceiveNoOrder() {
  const sc = useStockScope();
  const toScan = () => sc.go?.('invoices', { open: { tab: 'scan' } });
  return (
    <>
      <Btn onClick={toScan}>Receive with no order</Btn>
      <Btn onClick={toScan}>Shop buy</Btn>
    </>
  );
}

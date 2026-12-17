/**
 * The strip over the one site Batches screen (multi site stock Drop 2, v5.11.93, contract 3.3), the same for a
 * one site company and for one site picked in a many sites company (5.12.318: one layout):
 *   Prep list          Produce > Prep, the one page that plans and records each day's prep (5.12.308)
 *   Print labels       the batch label and the food label
 *   How each is made   every batch and prep recipe with how it is got here: bought in, made here, made to order
 *                      (BatchHowGrid for this site; a one site company had no screen that listed them)
 * The children (produce/BatchesSite.jsx) render under it unchanged.
 */

import { useEffect, useState } from 'react';
import { useStockScope } from '../../StockScope';
import { Btn } from '../stock/stockUi';
import BatchLabels from './BatchLabels';
import BatchHowGrid from './BatchHowGrid';

const strip = { display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', padding: '16px 32px 0', background: 'var(--bg0)' };
const inner = { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', padding: '10px 14px', borderRadius: 12, background: 'var(--bg2)', color: 'var(--t3)', fontSize:16, width: '100%', boxSizing: 'border-box' };

export default function BatchSiteTools({ siteId, orgCtx, children }) {
  const sc = useStockScope();
  const [labelsOpen, setLabelsOpen] = useState(false);
  const [how, setHow] = useState(false);
  const take = sc.takeOpen;
  useEffect(() => { take?.('batches'); }, [take, siteId]);

  const siteName = sc.siteName(siteId) || 'this site';
  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column', background: 'var(--bg0)' }}>
      <div style={strip}>
        <div style={inner} data-testid="batch-site-tools">
          <span style={{ flex: '1 1 200px', minWidth: 0 }}>{sc.multi ? <>Batches at <b style={{ color: 'var(--t1)' }}>{siteName}</b>. Every batch made here is logged on this screen.</> : 'What to make today and over the next 7 days is on the Prep list.'}</span>
          <Btn small kind="soft" onClick={() => sc.go('prep')}>Prep list</Btn>
          {siteId && <Btn small kind="soft" onClick={() => setLabelsOpen(true)}>Print labels</Btn>}
          {sc.company && <Btn small kind="soft" onClick={() => setHow((v) => !v)}>{how ? 'Back to batches' : 'How each is made'}</Btn>}
        </div>
      </div>
      {/* the batches stay there under it: what is typed in New batch is kept */}
      <div style={{ flex: 1, minHeight: 0, display: how ? 'none' : undefined }}>{children}</div>
      {how && <div style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}><BatchHowGrid orgCtx={orgCtx} oneSite /></div>}
      {labelsOpen && siteId && <BatchLabels siteId={siteId} madeBy={orgCtx?.userName || null} onClose={() => setLabelsOpen(false)} />}
    </div>
  );
}

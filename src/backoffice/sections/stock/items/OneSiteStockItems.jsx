/**
 * OneSiteStockItems (14 Dec 2026, owner's rule: no feature only for many sites).
 *
 * The Stock items screen of a ONE SITE company: today's StockItemsSplit, with Import on top.
 * It is the same Import a many site company has (CompanyItemList): Import CSV, Import from Nory
 * or MarketMan, the same check step (ImportModal) and the same running strip (ImportRunningStrip).
 *
 *  - Who sees it: a login that may change stock items (the Inventory section rule, which is
 *    sc.canEditCompany('inventory') for a one site company), once the scope has said which
 *    company this is (sc.orgId). A login that may not, or a scope that failed to load, gets
 *    StockItemsSplit alone, exactly as before.
 *  - The Sites choice in the modal is hidden: the one site is the only site, so every row of the file
 *    is for it, whatever site name the file carries (hideSites; ImportModal says how it reads the file).
 *  - A file holds what other screens change too: suppliers and prices (Purchasing) and recipes
 *    (Produce). This login imports only the kinds its sections allow (allowKinds, importOneSite.js); the
 *    rest of the file is left out, in words. The Import button itself needs Inventory.
 *  - When an import finishes the list is read again (refreshTick on StockItemsSplit).
 *  - The import running in the background is kept while Back Office is open (useKeptImport('items'), the
 *    same as the many sites list), with its job id and the number of rows that carry agreed price terms.
 *    So the strip comes back after the manager opens another section, reads every refused row from the
 *    job (not only the first 50 the queue keeps), says whether the agreed terms were saved, and the
 *    finished toast says "with notes" when rows were refused (importFinishedToast), once.
 *
 * The database checks the same things for this company as for any other (stock_import_stage and
 * stock_import_commit call stock_co__guard with need 'company', which holds a login back only in a multi
 * site company: two or more open sites now, or ever (multi_since)). A company that once had two sites and
 * now has one open site is multi site on the screens too (siteScope.isMultiCompany): it gets the many
 * sites Stock items list, never this screen, so the screen never offers what the guard would refuse.
 */
import { useCallback, useMemo, useState } from 'react';
import { useStore } from '../../../../store';
import { useStockScope } from '../../../StockScope';
import { siteList, importFinishedToast } from '../../../../lib/stock/itemListRules';
import { importKindsFor } from '../../../../lib/stock/importOneSite';
import { MenuButton } from '../stockUi';
import StockItemsSplit from './StockItemsSplit';
import ImportModal from './ImportModal';
import ImportRunningStrip from './ImportRunningStrip';
import { useKeptImport } from './useKeptImport';

const IMPORT_ITEMS = (open) => [
  { label: 'Import CSV', hint: 'Items, suppliers, prices or pars from a spreadsheet.', onClick: () => open('csv') },
  { label: 'Import from Nory or MarketMan', hint: 'The export file from either system.', onClick: () => open('nory_marketman') },
];

export default function OneSiteStockItems({ orgCtx = null, siteId = null }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const [source, setSource] = useState(null);       // 'csv' | 'nory_marketman' | null (modal closed)
  // the import running in the background, kept while Back Office is open: { queueId, jobId, fileName, agreedRows }
  const { bgImport, startBgImport, endBgImport, firstFinish } = useKeptImport('items');
  const [tick, setTick] = useState(0);              // bumped when an import ends: the list reads again

  const orgId = sc.orgId || null;
  const editor = !!sc.canEditCompany?.('inventory');
  // the kinds of row this login may import: items, pars and unit bridges (Inventory), suppliers and prices
  // (Purchasing), recipes (Produce), as each kind's own screen asks
  const allowKinds = useMemo(() => importKindsFor((section) => !!sc.canEditCompany?.(section)), [sc]);
  const sites = useMemo(() => siteList(sc.scopeSites, sc.siteName), [sc.scopeSites, sc.siteName]);
  const toast = useCallback((words, type = 'success') => { try { showToast?.(words, type); } catch { /* a toast never breaks a save */ } }, [showToast]);
  const openImport = useCallback((s) => setSource(s), []);

  const canImport = editor && !!orgId && sites.length > 0;
  if (!canImport) return <StockItemsSplit orgCtx={orgCtx} siteId={siteId} />;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', minHeight: 0 }}>
      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, padding: '10px 16px', borderBottom: '1px solid var(--bdr)', background: 'var(--bg1)' }}>
        <MenuButton label="Import" items={IMPORT_ITEMS(openImport)} small={false} />
      </div>
      {bgImport && (
        <div style={{ padding: '10px 16px 0' }}>
          <ImportRunningStrip key={bgImport.queueId} queueId={bgImport.queueId} jobId={bgImport.jobId} fileName={bgImport.fileName} agreedRows={bgImport.agreedRows}
            onFinished={(job) => { if (!firstFinish(bgImport.queueId)) return; setTick((t) => t + 1); if (job?.status === 'done') { const t = importFinishedToast(job); toast(t.words, t.tone); } }}
            onDismiss={endBgImport} />
        </div>
      )}
      <div style={{ flex: 1, minHeight: 0 }}>
        <StockItemsSplit orgCtx={orgCtx} siteId={siteId} refreshTick={tick} />
      </div>
      {source && <ImportModal orgId={orgId} sites={sites} source={source} hideSites allowKinds={allowKinds} onStarted={startBgImport} onClose={() => { setSource(null); setTick((t) => t + 1); }} />}
    </div>
  );
}

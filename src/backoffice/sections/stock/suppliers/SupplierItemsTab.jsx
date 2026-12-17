/**
 * SupplierItemsTab: everything this supplier sells (mockup scrSupplier Items, Drop 1 contract 3.4
 * and 4.3), 100 a page through stock_prices_page (keyset, Show more).
 *
 *   Show prices for   Company, or one site (the price column then shows that site's price, or
 *                     "Off here").
 *   Change prices     ChangePricesModal: the ticked rows, or every item of this supplier.
 *   Import price list ImportModal for supplier items (an import is a company change in Inventory).
 *                     Once started, the strip above the list follows it, as on Stock items: finished,
 *                     how many rows went in, and every note (ImportRunningStrip, See all notes).
 *   Pause at sites    PauseModal for the items of the ticked rows (section Purchasing).
 *   Set agreed terms  a supplier with agreed prices: Agreed until and Allowed difference % for the
 *                     ticked rows in one go (SetAgreedTermsModal). The Agreed price column says until
 *                     when, how far over, and when an agreement has ended.
 *   Export            the rows, up to 1,000, as a CSV file.
 *
 * VAT is shown by its rate, so "VAT 20%" at one site and "Standard Rate 20%" at another are the same.
 *
 * 5.12.318 (one set of screens): with one site the list is always that site's: one Price, the one it pays
 * (oneSiteItem.sitePrice: invoices, imports and Change prices write the price at the site, so the company's
 * copy can be old and never shows), changed in the list as the price at the site, with On and Paused beside it
 * in place of the Sites cell.
 * Nothing asks which site: Change prices, Import, Pause and the agreed terms are for the one site.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../../store';
import { useStockScope } from '../../../StockScope';
import { stockApi } from '../../../../lib/stock/stockApi';
import { getActiveCurrencyCode } from '../../../../lib/currency';
import { packPrice, countPackOf } from '../../../../lib/stock/packPrice';
import {
  moneyText, nextPriceText, spreadText, vatText, unitPriceAt, siteRows, exportPriceRows, fileName, parseMoneyInput,
} from '../../../../lib/stock/supplierListRules';
import { sitePrice } from '../../../../lib/stock/oneSiteItem';
import { hasAgreedPrices, agreedWords, agreedEnded } from '../../../../lib/stock/agreedPriceRules';
import SetAgreedTermsModal from './SetAgreedTermsModal';
import { useVenueToday } from '../useVenueToday';
import { toCsv, downloadCsv } from '../../reports/_csv';
import { Btn, Pill, uiSv as ui, TableWrap, Th, Td, CellInput, ShowMore, ErrorLine, EmptyLine } from '../stockUi';
import ChangePricesModal from '../items/ChangePricesModal';
import { useSiteTaxWords } from '../useSiteRegion';
import ImportModal from '../items/ImportModal';
import ImportRunningStrip from '../items/ImportRunningStrip';
import { useKeptImport } from '../items/useKeptImport';
import { importFinishedToast } from '../../../../lib/stock/itemListRules';
import PauseModal from '../items/PauseModal';
import SupplierItemSitesPopover from './SupplierItemSitesPopover';

const EXPORT_MAX = 1000;
const linkBtn = { background: 'none', border: 'none', padding: 0, color: 'var(--t1)', fontWeight: 700, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', fontSize:17 };

export default function SupplierItemsTab({ detail, reload }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const s = detail?.supplier || {};
  const one = !sc.multi;
  const [priceFor, setPriceFor] = useState('company');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [more, setMore] = useState(false);
  const [again, setAgain] = useState(0); // read the first page again (after a change)
  const [ticked, setTicked] = useState(() => new Set());
  const [modal, setModal] = useState(null); // 'prices' | 'import' | 'pause' | 'agreed'
  const [exporting, setExporting] = useState(false);
  // the price list import running behind the tab (the strip): { queueId, jobId, fileName, agreedRows }.
  // Kept while Back Office is open, for this supplier (useKeptImport): another tab, an item or another
  // section and back shows the strip and every note again, until OK.
  const { bgImport, startBgImport, endBgImport, firstFinish } = useKeptImport(s.id ? `supplier:${s.id}` : '');

  const editor = sc.canEditCompany('purchasing');
  const canImport = editor && sc.canEditCompany('inventory');
  // the sites of the login's list that can order from this supplier: the price choices and the Sites cell
  const orderSites = useMemo(() => siteRows(sc.sites || [], detail?.sites || []).filter((r) => r.on).map((r) => r.site), [sc.sites, detail]);
  const canPause = editor || orderSites.some((x) => sc.canEditSite(x.id, 'site_price'));
  // a supplier with agreed prices (Accept price changes unticked): each row says until when and how far over
  const agreed = hasAgreedPrices(s);
  // the company home's day, so an agreement whose day has passed says it has ended
  const today = useVenueToday(sc.homeSite || orderSites[0]?.id || null);
  const site = one ? sc.oneSite || null : priceFor === 'company' ? null : orderSites.find((x) => x.id === priceFor) || null;
  // 5.12.57: the tax words of the site shown (the company list: the signed in venue's company home)
  const tw = useSiteTaxWords(site ? site.id : (sc.homeSite || null));

  useEffect(() => {
    const t = setTimeout(() => setQuery(search.trim()), 300);
    return () => clearTimeout(t);
  }, [search]);

  const pageKey = `${s.id}|${site ? site.id : 'company'}|${query}`;
  const [page, setPage] = useState({ key: null, rows: [], next: null, error: null });
  const loading = page.key !== pageKey;
  const fetchPage = useCallback((after) => stockApi.pricesPage({ supplierId: s.id, siteId: site ? site.id : null, search: query || null, after }), [s.id, site, query]);

  useEffect(() => {
    let on = true;
    fetchPage(null).then((r) => {
      if (!on) return;
      setPage({ key: pageKey, rows: r.error ? [] : r.data?.rows || [], next: r.error ? null : r.data?.next || null, error: r.error || null });
    });
    return () => { on = false; };
  }, [fetchPage, pageKey, again]);

  const showMore = async () => {
    if (!page.next || more) return;
    const key = page.key;
    setMore(true);
    const r = await fetchPage(page.next);
    setMore(false);
    setPage((p) => (p.key !== key ? p : r.error ? { ...p, error: r.error } : { ...p, rows: [...p.rows, ...(r.data?.rows || [])], next: r.data?.next || null }));
  };
  // a changed price or tick reads the first page again; the rows on screen stay until it answers
  const refresh = useCallback(() => setAgain((n) => n + 1), []);
  const rows = loading ? [] : page.rows;
  const next = loading ? null : page.next;
  const error = loading ? null : page.error;

  const flip = (id) => setTicked((t) => { const n = new Set(t); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const tickedRows = rows.filter((r) => ticked.has(r.supplier_item_id));
  const allTicked = rows.length > 0 && tickedRows.length === rows.length;

  const exportCsv = async () => {
    setExporting(true);
    let list = rows.slice();
    let after = next;
    while (after && list.length < EXPORT_MAX) {
      const r = await fetchPage(after);
      if (r.error) { setExporting(false); showToast?.(r.error.message, 'error'); return; }
      list = list.concat(r.data?.rows || []);
      after = r.data?.next || null;
    }
    setExporting(false);
    const out = exportPriceRows(list.slice(0, EXPORT_MAX), { priceFor: one ? site?.id : priceFor, siteName: sc.siteName, taxLabel: tw.Tax, one });
    downloadCsv(fileName(s.name), toCsv(out.rows, out.headers));
    if (after) showToast?.(`Exported the first ${EXPORT_MAX} items.`, 'info');
  };

  const emptyWords = query ? 'No item matches that search.'
    : 'No items from this supplier yet. Add one from a stock item\'s Suppliers tab, or import a price list.';

  const done = () => { setModal(null); setTicked(new Set()); refresh(); reload?.(); };
  // one site: a changed price, On and Paused are saved from the row
  const [busyRow, setBusyRow] = useState(null);
  const savePrice = async (row, here, v) => {
    const m = parseMoneyInput(v, 'The price');
    if (!m.ok) return { error: m.error };
    if (m.value === null) return { error: 'Type a price. To stop ordering it, uncheck On.' };
    const r = await stockApi.saveSupplierItemSite(row.supplier_item_id, site.id, { price_here: m.value }, here?.row_version ?? null, 'purchasing');
    refresh();
    return r.error ? { error: r.error.message } : true;
  };
  const saveHere = async (row, here, patch, words) => {
    setBusyRow(row.supplier_item_id);
    const r = await stockApi.saveSupplierItemSite(row.supplier_item_id, site.id, patch, here?.row_version ?? null, 'purchasing');
    setBusyRow(null);
    showToast?.(r.error ? r.error.message : words, r.error ? 'error' : 'success');
    refresh();
  };
  // a pack paused for the whole company (an import, or before this screen) is unpaused with the site's own pause
  const pauseHere = async (row, here, on) => {
    if (!on && row.paused) {
      setBusyRow(row.supplier_item_id);
      const r = await stockApi.saveSupplierItem({ id: row.supplier_item_id, location_id: site.id, paused: false }, row.row_version ?? null, 'purchasing');
      setBusyRow(null);
      if (r.error || !here?.paused) { showToast?.(r.error ? r.error.message : `${row.item_name} unpaused.`, r.error ? 'error' : 'success'); refresh(); return; }
    }
    await saveHere(row, here, { paused: on }, on ? `${row.item_name} paused.` : `${row.item_name} unpaused.`);
  };
  // 5.12.57: no currency known is the active venue's currency, never GBP.
  const currencyOf = (row) => (site?.currency || row.currency || getActiveCurrencyCode());

  return (
    <div>
      <div style={{ ...ui.row, flexWrap: 'wrap', marginBottom: 12 }}>
        {!one && <label htmlFor={`spf-${s.id}`} style={{ ...ui.sub }}>Show prices for</label>}
        {!one && <select id={`spf-${s.id}`} value={priceFor} onChange={(e) => setPriceFor(e.target.value)} style={{ ...ui.input, width: 200 }}>
          <option value="company">Company</option>
          {orderSites.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </select>}
        <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search items…" aria-label="Search items" style={{ ...ui.input, width: 220 }} />
        <span style={{ flex: 1 }} />
        {editor && <Btn small onClick={() => setModal('prices')}>{tickedRows.length ? `Change prices (${tickedRows.length})` : 'Change prices'}</Btn>}
        {canImport && <Btn small onClick={() => setModal('import')}>Import price list</Btn>}
        {canPause && <Btn small onClick={() => setModal('pause')} disabled={!tickedRows.length} title={tickedRows.length ? undefined : 'Check at least one item first'}>{one ? 'Pause' : 'Pause at sites'}</Btn>}
        {editor && agreed && <Btn small onClick={() => setModal('agreed')} disabled={!tickedRows.length} title={tickedRows.length ? undefined : 'Check at least one item first'}>{tickedRows.length ? `Set agreed terms (${tickedRows.length})` : 'Set agreed terms'}</Btn>}
        <Btn small onClick={exportCsv} disabled={exporting || !rows.length}>{exporting ? 'Exporting…' : 'Export'}</Btn>
      </div>

      {bgImport && (
        <ImportRunningStrip key={bgImport.queueId} queueId={bgImport.queueId} jobId={bgImport.jobId} fileName={bgImport.fileName} agreedRows={bgImport.agreedRows}
          onFinished={(job) => { if (!firstFinish(bgImport.queueId)) return; refresh(); reload?.(); if (job?.status === 'done') { const t = importFinishedToast(job, 'above the items'); showToast?.(t.words, t.tone); } }}
          onDismiss={endBgImport} />
      )}

      {error && !rows.length ? <div style={ui.card}><ErrorLine error={error} /></div>
      : loading ? <div style={ui.card}><EmptyLine>Loading…</EmptyLine></div>
      : !rows.length ? <div style={ui.card}><EmptyLine>{emptyWords}</EmptyLine></div>
      : (
        <>
          <TableWrap minWidth={one ? 860 : 1040}>
            <thead>
              <tr>
                {(editor || canPause) && (
                  <Th>
                    <input type="checkbox" checked={allTicked} aria-label="Check every row shown"
                      onChange={() => setTicked(allTicked ? new Set() : new Set(rows.map((r) => r.supplier_item_id)))} />
                  </Th>
                )}
                <Th>Item</Th>
                <Th>Their name</Th>
                <Th>SKU</Th>
                <Th>Pack</Th>
                <Th right>{one ? 'Price' : site ? `Price at ${site.name}` : 'Company price'}</Th>
                <Th>Next price</Th>
                {agreed && <Th>Agreed price</Th>}
                <Th>{tw.Tax}</Th>
                {one ? <Th>On</Th> : <Th>Sites</Th>}
                {one ? <Th>Paused</Th> : <Th>Price spread</Th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const cur = currencyOf(row);
                const pays = one && site ? sitePrice({ ...row, pack_price: row.company_price }, site.id) : null; // what the one site pays
                const price = pays ? pays.price : site ? row.site_price : row.company_price;
                const off = site && (row.site_price === null || row.site_price === undefined);
                const unit = off && !one ? null : unitPriceAt(row, price);
                const perPack = row.count_pack && unit !== null ? packPrice(unit, countPackOf(row), cur) : '';
                const here = one && site ? (row.sites || []).find((x) => x.location_id === site.id) || null : null;
                const can = editor && !row.archived_at;
                const siteNext = pays ? pays.next : site ? (row.sites || []).find((x) => x.location_id === site.id)?.next_price : null;
                return (
                  <tr key={row.supplier_item_id}>
                    {(editor || canPause) && (
                      <Td><input type="checkbox" checked={ticked.has(row.supplier_item_id)} aria-label={`Check ${row.item_name}`} onChange={() => flip(row.supplier_item_id)} /></Td>
                    )}
                    <Td strong>
                      {sc.canOpen?.('stock-items') && row.item_id
                        ? <button type="button" style={linkBtn} title={`Open ${row.item_name} in Stock items`} onClick={() => sc.go('stock-items', { open: { itemId: row.item_id, tab: 'suppliers' } })}>{row.item_name}</button>
                        : row.item_name}
                      {row.paused && !one && <Pill tone="warn" style={{ marginLeft: 6 }}>Paused</Pill>}
                    </Td>
                    <Td>{row.supplier_product_name || ''}</Td>
                    <Td>{row.sku || ''}</Td>
                    <Td>{row.pack_description || ''}</Td>
                    <Td right num grey={off}>
                      {one && can && here ? (
                        <span style={{ display: 'inline-block', textAlign: 'right' }}>
                          <CellInput value={pays.price} width={110} places={2} ariaLabel={`Price of ${row.item_name}`} onCommit={(v) => savePrice(row, here, v)} />
                          {perPack && <span style={{ display: 'block', fontSize:15, color: 'var(--t4)' }}>{perPack}</span>}
                        </span>
                      ) : off ? (one ? 'Off' : 'Off here') : (
                        <span style={{ display: 'inline-block', textAlign: 'right' }}>
                          <span>{moneyText(price, cur)}</span>
                          {perPack && <span style={{ display: 'block', fontSize:15, color: 'var(--t4)' }}>{perPack}</span>}
                        </span>
                      )}
                    </Td>
                    <Td grey={!(siteNext || (!one && row.next_price))}>{nextPriceText(siteNext || (one ? null : row.next_price), cur)}</Td>
                    {agreed && <Td><span style={agreedEnded(row, today) ? { color: 'var(--amb,#e8a020)' } : undefined}>{agreedWords(row, { venue: cur, today })}</span></Td>}
                    <Td>{vatText(row.purchase_vat_rate)}</Td>
                    {one ? (
                      <Td><input type="checkbox" checked={!!here?.on} disabled={!can || !here || !!busyRow} aria-label={`${row.item_name} can be ordered from ${s.name}`}
                        onChange={(e) => saveHere(row, here, { off_here: !e.target.checked }, e.target.checked ? `${row.item_name} can be ordered again.` : `${row.item_name} is off: it cannot be ordered from ${s.name}.`)} /></Td>
                    ) : (
                      <Td><SupplierItemSitesPopover row={row} sites={orderSites} onChanged={refresh} /></Td>
                    )}
                    {one ? (
                      <Td><input type="checkbox" checked={!!here?.paused || !!row.paused} disabled={!can || !here || !!busyRow} aria-label={`${row.item_name} paused`}
                        onChange={(e) => pauseHere(row, here, e.target.checked)} /></Td>
                    ) : <Td num>{spreadText(row.spread, row.currency || getActiveCurrencyCode())}</Td>}
                  </tr>
                );
              })}
            </tbody>
          </TableWrap>
          {error && <ErrorLine error={error} />}
          <ShowMore next={next} busy={more} onMore={showMore} />
        </>
      )}
      {(!one || tw.us) && <div style={{ ...ui.sub, marginTop: 10 }}>{one ? 'The sales tax you pay stays in the cost.' : tw.us ? 'At a US site the sales tax paid stays in the cost.' : 'VAT is matched by its rate, so "VAT 20%" at one site and "Standard Rate 20%" at another are the same.'}</div>}

      {modal === 'prices' && (
        <ChangePricesModal
          target={tickedRows.length ? { supplierItemIds: tickedRows.map((r) => r.supplier_item_id) } : { supplierId: s.id }}
          sites={orderSites} orgId={sc.orgId} section="purchasing" onDone={done} onClose={() => setModal(null)} />
      )}
      {modal === 'import' && (
        <ImportModal orgId={sc.orgId} sites={orderSites} kind="supplier_item" supplier={{ id: s.id, name: s.name }} hideSites={one} onStarted={startBgImport} onClose={() => { setModal(null); refresh(); }} />
      )}
      {modal === 'agreed' && (
        <SetAgreedTermsModal rows={tickedRows} supplierName={s.name} siteIds={orderSites.map((x) => x.id)} today={today} venue={currencyOf({})}
          onDone={(t) => { try { showToast?.(t.words, t.tone); } catch { /* no toast, no harm */ } done(); }} onClose={() => setModal(null)} />
      )}
      {modal === 'pause' && (
        <PauseModal
          items={tickedRows.map((r) => ({ id: r.item_id, name: r.item_name }))}
          sites={orderSites.filter((x) => editor || sc.canEditSite(x.id, 'site_price'))}
          groups={(sc.groups || []).map((g) => ({ id: g.id, name: g.name, location_ids: g.locationIds || g.location_ids || [] }))}
          section="purchasing" onDone={done} onClose={() => setModal(null)} />
      )}
    </div>
  );
}

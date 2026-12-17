/**
 * SupplierPage: one supplier of a multi site company (mockup scrSupplier, Drop 1 contract 3.4 and
 * 4.3). One stock_supplier_detail read, reloaded after every save; tabs Details, Sites, Order rules,
 * Items, Changes. A local supplier shows "Local to <site>" and, for company editors, Make it a
 * company supplier (stock_make_company_record).
 *
 * 5.12.318 (one set of screens): the supplier page of every company. With one site the tabs are Details (with
 * the site's account number, emails, minimum, fee and approval limit on it), Delivery days, Items and Changes.
 * The site's own comments are read beside the supplier (the older one site form kept them on the site's row).
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from '../../../../store';
import { useStockScope } from '../../../StockScope';
import { stockApi } from '../../../../lib/stock/stockApi';
import { fetchSupplierNotes } from '../../../../lib/stock/purchasing';
import { supplierTabs, tabOrDefault, supplierSubText } from '../../../../lib/stock/supplierListRules';
import { Btn, Pill, Notice, PageHead, TabBar, ErrorLine, useConfirm, uiSv as ui } from '../stockUi';
import SupplierDetailsTab from './SupplierDetailsTab';
import SupplierSitesTab from './SupplierSitesTab';
import SupplierOrderRulesTab from './SupplierOrderRulesTab';
import SupplierDeliveryDaysTab from './SupplierDeliveryDaysTab';
import SupplierItemsTab from './SupplierItemsTab';
import SupplierChangesTab from './SupplierChangesTab';

/**
 * stock_supplier_detail; with one site (siteId), the comments on the site's own row are put on its link
 * (link.notes). Not read: the link has no notes and the company's copy shows.
 */
async function readSupplier(supplierId, siteId) {
  const r = await stockApi.supplierDetail(supplierId);
  const link = siteId ? (r.data?.sites || []).find((d) => d?.location_id === siteId) : null;
  if (r.error || !link?.site_supplier_id) return r;
  const n = await fetchSupplierNotes(link.site_supplier_id, siteId);
  return n.read ? { ...r, data: { ...r.data, sites: r.data.sites.map((d) => (d === link ? { ...d, notes: n.notes } : d)) } } : r;
}

export default function SupplierPage({ supplierId, startTab = 'sites', onBack }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const one = !sc.multi;
  const siteId = one ? sc.oneSite?.id || null : null;
  const [tab, setTab] = useState(() => tabOrDefault(startTab, !one));
  const [detail, setDetail] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [confirm, confirmDialog] = useConfirm();
  const ask = useRef(0);

  // Read the supplier again (after every save); an older answer never replaces a newer one.
  const reload = useCallback(async () => {
    const mine = ++ask.current;
    const r = await readSupplier(supplierId, siteId);
    if (mine !== ask.current) return null;
    if (r.error) { setError(r.error); return null; }
    setError(null);
    setDetail(r.data || null);
    return r.data || null;
  }, [supplierId, siteId]);

  useEffect(() => {
    const mine = ++ask.current;
    readSupplier(supplierId, siteId).then((r) => {
      if (mine !== ask.current) return;
      if (r.error) { setError(r.error); return; }
      setError(null);
      setDetail(r.data || null);
    });
  }, [supplierId, siteId]);

  const s = detail?.supplier || null;
  const localId = s?.local_location_id || null;
  const local = !one && !!(detail?.local || localId); // with one site every supplier is simply yours
  const editor = sc.canEditCompany('purchasing');

  const makeCompany = async () => {
    const yes = await confirm({
      title: `Make ${s.name} a company supplier?`,
      words: `It stays at ${sc.siteName(localId) || 'its site'}. Head office can then switch on other sites on the Sites tab.`,
      yes: 'Make it a company supplier', no: 'Go back',
    });
    if (!yes) return;
    setBusy(true);
    const r = await stockApi.makeCompanyRecord('supplier', supplierId, detail?.row_version ?? null);
    setBusy(false);
    if (r.error) { showToast?.(r.error.message, 'error'); await reload(); return; }
    showToast?.(`${s.name} is now a company supplier.`, 'success');
    await reload();
  };

  // With one site a supplier is either ordered from or archived. One that is neither (it was switched off when
  // the company had other screens) says so, with the one press that puts it right.
  const here = one ? (detail?.sites || []).find((d) => d?.location_id === siteId) || null : null;
  const orderAgain = async () => {
    setBusy(true);
    const r = await stockApi.saveSupplier({ supplier: { id: s.id }, sites: [{ location_id: siteId, on: true }], version: detail?.row_version ?? null, section: 'purchasing' });
    setBusy(false);
    showToast?.(r.error ? r.error.message : `You can order from ${s.name} again.`, r.error ? 'error' : 'success');
    await reload();
  };

  const back = (
    <Btn kind="link" small onClick={onBack} style={{ paddingLeft: 0 }}>‹ Suppliers</Btn>
  );

  if (error && !detail) {
    return (
      <div style={ui.page}>
        {back}
        <div style={{ marginTop: 16 }}><ErrorLine error={error} /></div>
      </div>
    );
  }
  if (!detail || !s) {
    return (
      <div style={ui.page}>
        {back}
        <div style={{ padding: '16px 0', color: 'var(--t3)', fontSize:16 }}>Loading…</div>
      </div>
    );
  }

  return (
    <div style={ui.page}>
      {confirmDialog}
      <PageHead
        back="‹ Suppliers" onBack={onBack}
        title={<span>{s.name}{local && <Pill tone="blue" style={{ marginLeft: 10, verticalAlign: 'middle' }}>{`Local to ${sc.siteName(localId) || 'one site'}`}</Pill>}{s.archived_at && <Pill style={{ marginLeft: 8, verticalAlign: 'middle' }}>Archived</Pill>}</span>}
        sub={supplierSubText(s)}>
        {local && editor && <Btn onClick={makeCompany} disabled={busy}>Make it a company supplier</Btn>}
      </PageHead>
      {error && <div style={{ margin: '8px 0' }}><ErrorLine error={error} /></div>}

      {one && !s.archived_at && !here?.can_order && (
        <div style={{ margin: '12px 0' }}>
          <Notice tone="warn" actions={editor ? [{ label: 'Order from it again', onClick: orderAgain, disabled: busy }] : null}>You cannot order from {s.name} now: it is switched off.</Notice>
        </div>
      )}

      <TabBar tabs={supplierTabs(!one).map((t) => ({ id: t.id, label: t.label }))} value={tab} onChange={(t) => setTab(tabOrDefault(t, !one))} />

      {tab === 'details' && <SupplierDetailsTab key={`${s.id}:${detail.row_version ?? ''}:${s.row_version ?? ''}`} detail={detail} editable={editor || (local && sc.canEditSite(localId, 'site_facts'))} read={() => readSupplier(supplierId, siteId)} reload={reload} onArchived={onBack} />}
      {tab === 'sites' && <SupplierSitesTab detail={detail} reload={reload} />}
      {tab === 'rules' && !one && <SupplierOrderRulesTab detail={detail} reload={reload} />}
      {tab === 'rules' && one && <SupplierDeliveryDaysTab key={`${s.id}:${(detail.sites || []).find((d) => d.location_id === siteId)?.link_row_version ?? ''}`} detail={detail} siteId={siteId} reload={reload} />}
      {tab === 'items' && <SupplierItemsTab detail={detail} reload={reload} />}
      {tab === 'changes' && <SupplierChangesTab supplierId={s.id || supplierId} />}
    </div>
  );
}

// src/backoffice/sections/stock/items/ItemSuppliersTab.jsx
//
// MULTI SITE STOCK Drop 1 (mockup scrItem 'suppliers'): one row per company supplier item of this
// stock item. Supplier, Their name, SKU, Pack, Company price (in the pack people use, with the
// supplier's own pack price under it), Next price (the earliest waiting dated price), Main, Status
// (Available or Paused).
//   + Add another supplier  a side panel: a supplier from the company list or a new one, their name,
//                           SKU, pack, packs per case, price, VAT; stock_save_supplier_item in the
//                           company form (a new supplier first through stock_save_supplier).
//   Main                    sets main_supplier_item_id through stock_save_item.
//   What is in it           (Drop 2, contract 3.4) an expander under each row: the 14 allergens, May
//                           contain, Diets, the ingredient list and nutrition per 100 g on THAT
//                           supplier item (items/WhatIsInIt.jsx), because each site's allergens come
//                           from what it buys.
//   The allergen rule       (Drop 2) every supplier item on one stock item must declare the same
//                           allergens. When two differ (stock_item_detail facts.differ) a Notice
//                           says which has what, with 'Make it a new item' (items/MakeNewItemModal.jsx).
// 5.12.318
//   How you buy it         every company can buy in one of the item's own packs ('1 Keg for 152'), and the
//                          sheet says what the price works out at as it is typed (oneSiteItem.worksOut), as
//                          the older one site screen did.
//   ONE SITE COMPANY       one price (what the site pays, sitePrice) and one main supplier: the pack it
//                          orders from, which sets the cost (orderFromPack). No word names a site or a company.
// A login that cannot change company records sees the table and no buttons (LockLine on ItemPage).

import { Fragment, useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../../store';
import { useStockScope } from '../../../StockScope';
import { stockApi } from '../../../../lib/stock/stockApi';
import { countPackOf, packAmount, packPrice, moneyText } from '../../../../lib/stock/packPrice';
import { nextPriceWords, packsOf, purchaseTaxChoices, sameRate, queuedNote } from '../../../../lib/stock/itemPageRules';
import { buyInPack, buyPackOf, buyWords, differWordsOne, orderFromPack, sitePrice, usedPackId, worksOut } from '../../../../lib/stock/oneSiteItem';
import { regionOf } from '../../../../lib/regionPack';
import { useSiteTaxWords } from '../useSiteRegion';
import { useSiteCurrency } from '../useSiteCurrency';
import UnitOptions from '../UnitOptions';
import { allergenWords, differRule, factsOf } from '../../../../lib/stock/factsRules';
import { agreedDraft, agreedPatch, agreedWords, agreedEnded, agreedFromRead } from '../../../../lib/stock/agreedPriceRules';
import { ymdInZone } from '../../../../lib/venueDate';
import AgreedTermsFields from './AgreedTermsFields';
import { Btn, Pill, Sheet, Field, Notice, TableWrap, Th, Td, EmptyLine, useConfirm, uiSv as ui } from '../stockUi';
import WhatIsInIt from './WhatIsInIt';
import MakeNewItemModal from './MakeNewItemModal';

const small = { fontSize:15, color: 'var(--t4)', marginTop: 3, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' };
const linkBtn = { background: 'none', border: 'none', padding: 0, color: 'var(--t1)', fontWeight: 700, cursor: 'pointer', textAlign: 'left', fontFamily: 'inherit', fontSize:17 };
const num = (v) => (v == null || v === '' ? null : (Number.isFinite(Number(v)) ? Number(v) : null));

const packWords = (si) => si?.pack_description || `${Number(si?.pack_qty) || 1} x ${Number(si?.inner_qty) || 1} ${si?.inner_unit || ''}`.trim();

const ANOTHER_SIZE = 'size';

const blankRow = (baseUnit, main = false) => ({
  id: null, main, supplier_id: '', newSupplier: '', supplier_product_name: '', supplier_sku: '', inner_qty: '1', inner_unit: baseUnit || 'each',
  pack_qty: '1', pack_description: '', pack_price: '', purchase_vat_rate: null, price_includes_tax: false, paused: false, rowVersion: null,
  agreed_until: '', allowed_diff_pct: '',
});

export default function ItemSuppliersTab({ detail, editable = false, reload, homeSiteId = null, tz = null }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const storeRates = useStore((s) => s.taxRates);
  // 5.12.57: the words and purchase tax of the item's own site. The signed in venue's tax rows are
  // offered only when that site is in the same country (a UK site never gets a US rate).
  const tw = useSiteTaxWords(homeSiteId);
  const activeCode = useSiteCurrency(null);
  const ratesHere = regionOf(tw.code) === regionOf(activeCode) ? (storeRates || []) : [];
  const item = detail?.item || {};
  const countPack = countPackOf(detail);
  const one = !sc.multi;
  const oneId = one ? sc.oneSite?.id || null : null;
  const mainId = one ? usedPackId(detail, oneId) : item.main_supplier_item_id;
  // what a row shows as its price: the company's, or with one site what that site pays
  const priced = (si) => (one ? (() => { const p = sitePrice(si, oneId); return { pack: p.price, unit: p.unitPrice, next: p.next }; })() : { pack: si.pack_price, unit: si.unit_price, next: si.next_price });
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [openFacts, setOpenFacts] = useState(() => new Set());
  const [makeNew, setMakeNew] = useState(null);
  const [confirm, confirmDialog] = useConfirm();
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };
  const rows = (detail?.supplier_items || []).filter((s) => s && !s.archived_at);
  const currencyHere = (sc.siteById && typeof sc.siteById.get === 'function' ? sc.siteById.get(homeSiteId)?.currency : null) || null;
  // the allergen rule: two live supplier items with different allergen sets (the database's facts.differ)
  const rule = differRule(detail?.facts, item.name);
  const ruleSi = rule ? (rows.find((s) => s.id === rule.supplierItemId) || rows.find((s) => s.supplier_name === rule.supplierB) || null) : null;
  const toggleFacts = (id) => setOpenFacts((set) => { const next = new Set(set); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  // which of this item's suppliers have agreed prices (the box on the supplier is unticked): the detail
  // of an item does not carry it, so each supplier is read once. Three answers: true (agreed), false
  // (accepts price changes) and null (not known: a supplier linked only at sites this login cannot
  // reach, or a failed read). Not known shows nothing, never "Accepts price changes".
  const supplierKey = [...new Set(rows.map((s) => s.supplier_id).filter(Boolean))].sort().join(',');
  const [agreedBy, setAgreedBy] = useState({});
  useEffect(() => {
    let live = true;
    const ids = supplierKey ? supplierKey.split(',') : [];
    Promise.all(ids.map((id) => stockApi.supplierDetail(id).then((r) => [id, agreedFromRead(r)]).catch(() => [id, null])))
      .then((pairs) => { if (live) setAgreedBy(Object.fromEntries(pairs)); });
    return () => { live = false; };
  }, [supplierKey]);
  const anyAgreed = rows.some((s) => agreedBy[s.supplier_id] === true);
  // the venue's day, so an agreement whose day has passed says it has ended
  const today = ymdInZone(new Date(), tz);
  const cols = (one ? 4 : 9) + (editable ? 1 : 0) + (anyAgreed ? 1 : 0);

  const makeMain = async (si) => {
    setBusy(true);
    const r = one
      ? await orderFromPack(stockApi, { si, siteId: oneId })
      : await stockApi.saveItem({ item: { id: item.id, location_id: homeSiteId || undefined, main_supplier_item_id: si.id }, version: detail?.row_version ?? item.row_version ?? null });
    setBusy(false);
    if (r.error) { say(r.error.message, 'error'); reload?.(); return; }
    const note = queuedNote(r.queued, { one });
    say(`Main supplier: ${si.supplier_name}.${one ? ' Its price sets the cost.' : ''}${note ? ` ${note}` : ''}`);
    reload?.();
  };
  const remove = async (si) => {
    const ok = await confirm({ title: `Take ${si.supplier_name} off ${item.name}?`, words: one ? 'You cannot order it from this supplier after this. Its price history is kept.' : 'No site can order it from this supplier after this. Its price history is kept.', yes: 'Take it off', no: 'Go back', danger: true });
    if (!ok) return;
    setBusy(true);
    const r = await stockApi.archiveSupplierItem(si.id, si.row_version ?? null, true, 'inventory');
    setBusy(false);
    if (r.error) { say(r.error.message, 'error'); reload?.(); return; }
    say(`${si.supplier_name} is off ${item.name}. Its history is kept.`);
    reload?.();
  };

  const factorOf = (si) => {
    const p = priced(si);
    const shown = packAmount(p.unit, countPack);
    return num(p.pack) > 0 && shown > 0 ? num(p.pack) / shown : null;
  };

  return (
    <div>
      {rule && (
        <div style={{ marginBottom: 12 }}>
          <Notice tone="warn" actions={editable && ruleSi ? [{ label: 'Make it a new item', kind: 'primary', onClick: () => setMakeNew(ruleSi), disabled: busy }] : null}>
            {one ? differWordsOne(rule.words) : rule.words}
          </Notice>
        </div>
      )}
      {rows.length === 0 ? (
        <div style={ui.card}><EmptyLine>No supplier yet. {editable ? (one ? 'Press + Add a supplier to say who you buy it from and what it costs.' : 'Press + Add another supplier to add one.') : ''}</EmptyLine></div>
      ) : (
        <TableWrap minWidth={one ? 700 : 1100}>
          <thead>
            <tr>
              <Th>Supplier</Th>
              {/* one site: their name, the SKU and Paused sit under the supplier, the pack and the next price under the price, so Edit is always in view */}
              {!one && <Th>Their name</Th>}
              {!one && <Th>SKU</Th>}
              {!one && <Th>Pack</Th>}
              <Th right>{one ? 'Price' : 'Company price'}</Th>
              {!one && <Th>Next price</Th>}
              {anyAgreed && <Th>Agreed price</Th>}
              <Th>Main</Th>
              <Th>What is in it</Th>
              {!one && <Th>Status</Th>}
              {editable && <Th />}
            </tr>
          </thead>
          <tbody>
            {rows.map((si) => {
              const main = !!mainId && mainId === si.id;
              const p = priced(si);
              const each = packPrice(p.unit, countPack, si.currency);
              const facts = factsOf(si);
              const open = openFacts.has(si.id);
              return (
                <Fragment key={si.id}>
                  <tr>
                    <Td strong>
                      {sc.canOpen?.('suppliers') && si.supplier_id
                        ? <button type="button" style={linkBtn} title={`Open ${si.supplier_name} in Suppliers`} onClick={() => sc.go('suppliers', { open: { id: si.supplier_id, tab: 'items' } })}>{si.supplier_name}</button>
                        : si.supplier_name}
                      {one && si.paused && <Pill tone="warn" style={{ marginLeft: 6 }}>Paused</Pill>}
                      {one && (si.supplier_product_name || si.sku) && <div style={{ ...small, fontWeight: 400, whiteSpace: 'normal' }}>{[si.supplier_product_name, si.sku].filter(Boolean).join(', ')}</div>}
                    </Td>
                    {!one && <Td>{si.supplier_product_name || <span style={{ color: 'var(--t4)' }}>None</span>}</Td>}
                    {!one && <Td>{si.sku || ''}</Td>}
                    {!one && <Td>{packWords(si)}</Td>}
                    <Td right num>
                      {each ? <span style={one ? { whiteSpace: 'nowrap' } : undefined}>{each}</span> : moneyText(p.pack, si.currency)}
                      {each && <div style={small}>{moneyText(p.pack, si.currency)} for {packWords(si)}{si.price_includes_tax ? ` ${tw.taxIn}` : ''}</div>}
                      {one && p.next && <div style={small}>{nextPriceWords(p.next, si.currency, countPack, factorOf(si))}</div>}
                    </Td>
                    {!one && <Td grey={!p.next}>{nextPriceWords(p.next, si.currency, countPack, factorOf(si))}</Td>}
                    {anyAgreed && (
                      <Td grey={agreedBy[si.supplier_id] !== true}>
                        {agreedBy[si.supplier_id] === true
                          ? <span style={agreedEnded(si, today) ? { color: 'var(--amb,#e8a020)' } : undefined}>{agreedWords(si, { today })}</span>
                          : agreedBy[si.supplier_id] === false ? 'Accepts price changes' : ''}
                      </Td>
                    )}
                    <Td>
                      {main ? <span aria-label="Main supplier" style={{ color: 'var(--acc)', fontWeight: 800 }}>✓</span>
                        : (editable ? <Btn small kind="link" disabled={busy} onClick={() => makeMain(si)}>Make main</Btn> : null)}
                    </Td>
                    <Td>
                      <button type="button" style={linkBtn} aria-expanded={open} onClick={() => toggleFacts(si.id)}>{open ? 'Hide' : 'What is in it'}</button>
                      <div style={{ ...small, whiteSpace: 'normal', maxWidth: 220 }}>
                        {facts.allergens.length ? allergenWords(facts.allergens) : 'No allergens yet'}
                        {facts.checked_at ? '' : ' · Not checked yet'}
                      </div>
                    </Td>
                    {!one && <Td>{si.paused ? <Pill tone="warn">Paused</Pill> : <Pill tone="good">Available</Pill>}</Td>}
                    {editable && (
                      <Td>
                        <div style={{ ...ui.row, gap: 4, justifyContent: 'flex-end' }}>
                          <Btn small kind="ghost" disabled={busy} onClick={() => setEditing({ ...rowOf(si, p.pack), main })}>Edit</Btn>
                          <Btn small kind="ghost" disabled={busy} onClick={() => remove(si)}>Take off</Btn>
                        </div>
                      </Td>
                    )}
                  </tr>
                  {open && (
                    <tr>
                      <td colSpan={cols} style={{ padding: 0, borderBottom: '1px solid var(--bdr)', background: 'var(--bg1)' }}>
                        <WhatIsInIt key={`${si.id}:${si.row_version ?? 0}`} detail={detail} supplierItem={si} editable={editable} reload={reload} tz={tz}
                          onMakeNewItem={editable && rows.length > 1 ? (s) => setMakeNew(s) : null} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </TableWrap>
      )}
      {editable && (
        <div style={{ marginTop: 12 }}>
          <Btn small kind="soft" disabled={busy || !!item.archived_at} onClick={() => setEditing(blankRow(item.base_unit, one && !mainId))}>{one && !rows.length ? '+ Add a supplier' : '+ Add another supplier'}</Btn>
        </div>
      )}
      {editing && (
        <SupplierPackSheet detail={detail} start={editing} homeSiteId={homeSiteId} currency={currencyHere} agreedBy={agreedBy} today={today}
          rates={ratesHere} onClose={() => setEditing(null)}
          onSaved={(words, tone) => { setEditing(null); say(words, tone); reload?.(); }} />
      )}
      {makeNew && (
        <MakeNewItemModal detail={detail} supplierItem={makeNew} onClose={() => setMakeNew(null)}
          onDone={() => { setMakeNew(null); reload?.(); }} />
      )}
      {confirmDialog}
    </div>
  );
}

function rowOf(si, price = si.pack_price) {
  return {
    id: si.id, supplier_id: si.supplier_id, supplierName: si.supplier_name, newSupplier: '', supplier_product_name: si.supplier_product_name || '',
    supplier_sku: si.sku || '', inner_qty: String(si.inner_qty ?? 1), inner_unit: si.inner_unit || 'each', pack_qty: String(si.pack_qty ?? 1),
    pack_description: si.pack_description || '', pack_price: price == null ? '' : String(price), purchase_vat_rate: num(si.purchase_vat_rate),
    price_includes_tax: si.price_includes_tax === true, paused: si.paused === true, rowVersion: si.row_version ?? null,
    ...agreedDraft(si),
  };
}

/** The supplier pack editor: a supplier from the company list (or a new one), the pack and its price. */
function SupplierPackSheet({ detail, start, homeSiteId, currency, rates, agreedBy = {}, today = null, onClose, onSaved }) {
  const sc = useStockScope();
  const item = detail?.item || {};
  const companyEditor = !!sc.canEditCompany('inventory');
  const one = !sc.multi;
  // the item's own packs: buying in one of them ('1 Keg') fills the sizes; "Another size" types them
  const packs = useMemo(() => packsOf(detail), [detail]);
  const [row, setRow] = useState(start);
  const [buy, setBuy] = useState(() => {
    if (start.id) return buyPackOf(start, packs, item.base_unit || 'each') || { id: ANOTHER_SIZE, qty: '1' };
    const usual = packs.find((p) => p.isPurchaseDefault) || packs[0] || null;
    return { id: usual?.id || ANOTHER_SIZE, qty: '1' };
  });
  const inPack = buy.id === ANOTHER_SIZE ? null : packs.find((p) => p.id === buy.id) || null;
  const sized = inPack ? { ...row, ...(buyInPack(packs, buy.id, buy.qty, item.base_unit || 'each') || { pack_qty: '0' }), pack_description: row.pack_description } : row;
  const [search, setSearch] = useState('');
  const [list, setList] = useState({ rows: [], busy: true, error: null });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const upd = (k, v) => setRow((r) => ({ ...r, [k]: v }));
  const isNew = !row.id;
  const orgId = item.org_id || sc.orgId || null;
  const tw = useSiteTaxWords(homeSiteId);
  const vatList = purchaseTaxChoices(rates, row.purchase_vat_rate ?? item.purchase_vat_rate, tw.code);
  const [buyStart] = useState(buy);
  const dirty = JSON.stringify([row, buy]) !== JSON.stringify([start, buyStart]);
  const out = worksOut(sized, detail, { us: tw.us });
  const countPack = countPackOf(detail);
  // agreed prices: the boxes show only for a supplier whose Accept price changes box is unticked. An
  // existing pack whose supplier was not known on the list is read once more here; if it still cannot
  // be read the sheet says so (the boxes stay hidden and nothing stored is touched).
  const pickedSupplier = isNew ? list.rows.find((x) => x.id === row.supplier_id) : null;
  const listed = isNew ? null : agreedBy[row.supplier_id];
  const [again, setAgain] = useState({ id: null, agreed: null });
  useEffect(() => {
    if (isNew || listed === true || listed === false || !row.supplier_id) return undefined;
    let live = true;
    stockApi.supplierDetail(row.supplier_id).then((r) => agreedFromRead(r)).catch(() => null)
      .then((agreed) => { if (live) setAgain({ id: row.supplier_id, agreed }); });
    return () => { live = false; };
  }, [isNew, listed, row.supplier_id]);
  const agreedHere = isNew ? pickedSupplier?.accepts_price_changes === false : (listed === true || (again.id === row.supplier_id && again.agreed === true));

  useEffect(() => {
    if (!isNew || !orgId) return undefined;
    let live = true;
    const t = setTimeout(() => {
      stockApi.suppliersPage({ orgId, sites: null, search: search.trim() || null, filters: null, after: null }).then((r) => {
        if (live) setList({ rows: r.data?.rows || [], busy: false, error: r.error || null });
      });
    }, search ? 250 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [isNew, orgId, search]);

  const onSiteIds = useMemo(() => (detail?.sites || []).filter((s) => s.on_here).map((s) => s.location_id), [detail]);

  const save = async () => {
    setProblem(null);
    const agreed = agreedPatch(row, agreedHere);
    if (agreed.problem) { setProblem(agreed.problem); return; }
    const packQty = Number(sized.pack_qty);
    const innerQty = Number(sized.inner_qty);
    const price = Number(row.pack_price);
    if (isNew && !row.supplier_id && !row.newSupplier.trim()) { setProblem('Pick a supplier, or type the name of a new one.'); return; }
    if (!(innerQty > 0) || !(packQty > 0)) { setProblem(inPack ? `Type how many you buy, such as 1 ${inPack.name}.` : 'Give the pack a size and how many come in a case.'); return; }
    if (String(row.pack_price).trim() === '' || !Number.isFinite(price) || price < 0) { setProblem(inPack ? 'Type the price you pay for it, such as 8.70.' : 'Type the price of one case, such as 8.70.'); return; }
    // the pack's words: typed, else the item's own pack ('2 Case'), else the sizes. Words that only said the
    // old pack or the old sizes follow the new ones.
    const oldWords = start.id ? [buyWords(buyStart.qty, packs.find((p) => p.id === buyStart.id)?.name), `${start.pack_qty} x ${start.inner_qty} ${start.inner_unit}`] : [];
    const typedWords = oldWords.includes(row.pack_description.trim()) ? '' : row.pack_description.trim();
    const packWordsNow = typedWords || (inPack ? buyWords(buy.qty, inPack.name) : `${packQty} x ${innerQty} ${sized.inner_unit}`);
    setBusy(true);
    let supplierId = row.supplier_id;
    let madeSupplier = false;
    if (isNew && !supplierId) {
      // a new supplier: a company supplier at the sites the item is on, or a local supplier of a
      // local item (a site manager finishing their own local item)
      const local = !companyEditor && item.local_location_id ? item.local_location_id : null;
      const sites = local ? null : (onSiteIds.length ? onSiteIds : [homeSiteId]).filter(Boolean).map((id) => ({ location_id: id, on: true }));
      const r = await stockApi.saveSupplier({ supplier: { name: row.newSupplier.trim(), location_id: local || homeSiteId }, sites, section: 'inventory' });
      if (r.error) { setBusy(false); setProblem(r.error.message); return; }
      supplierId = r.data?.id || null;
      madeSupplier = true;
      if (!supplierId) { setBusy(false); setProblem('The supplier did not save. Try again.'); return; }
    }
    const si = {
      ...(row.id ? { id: row.id } : { item_id: item.id, supplier_id: supplierId }),
      location_id: homeSiteId || undefined,
      supplier_product_name: row.supplier_product_name.trim() || null,
      supplier_sku: row.supplier_sku.trim() || null,
      pack_qty: packQty, inner_qty: innerQty, inner_unit: sized.inner_unit,
      pack_description: packWordsNow,
      pack_price: Math.round(price * 10000) / 10000,
      purchase_vat_rate: row.purchase_vat_rate ?? null,
      price_includes_tax: row.price_includes_tax === true,
      ...(row.id ? { paused: row.paused === true } : {}),
      ...agreed.patch,
      ...(isNew && currency ? { currency } : {}),
      // one site: the main supplier is the pack it orders from, set in the same save
      ...(one && row.main && (isNew || !start.main) ? { site: { is_preferred: true } } : {}),
    };
    const r = await stockApi.saveSupplierItem(si, row.id ? row.rowVersion : null, 'inventory');
    setBusy(false);
    if (r.error) {
      if (madeSupplier) { onSaved(`Supplier saved. The supplier pack did not save: ${r.error.message}`, 'error'); return; }
      setProblem(r.error.message);
      return;
    }
    const partial = r.data?.partial || null;
    const note = queuedNote(r.queued, { one });
    onSaved((!one && partial) || `${one ? 'Saved.' : 'Saved. Changed at every site straight away.'}${note ? ` ${note}` : ''}`, !one && partial ? 'warning' : 'success');
  };

  return (
    <Sheet title={isNew ? (one ? 'Add a supplier' : '+ Add another supplier') : `Edit ${start.supplierName || 'supplier'}`} sub={item.name} onClose={busy ? () => {} : onClose} width={560} dirty={dirty && !busy}
      footer={<><span style={{ flex: 1 }} /><Btn onClick={onClose} disabled={busy}>Cancel</Btn><Btn kind="primary" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn></>}>
      {isNew ? (
        <>
          <Field label="Supplier" hint={list.error ? list.error.message : null}>
            <input placeholder="Search suppliers" value={search} onChange={(e) => setSearch(e.target.value)} style={{ ...ui.input, marginBottom: 6 }} />
            <select value={row.supplier_id} onChange={(e) => upd('supplier_id', e.target.value)} style={ui.input} disabled={!!row.newSupplier.trim()}>
              <option value="">{list.busy ? 'Loading…' : 'Pick a supplier'}</option>
              {list.rows.filter((s) => !s.archived_at).map((s) => <option key={s.id} value={s.id}>{s.name}{!one && s.local_location_id ? ' (local)' : ''}</option>)}
            </select>
          </Field>
          <Field label="Or a new supplier" hint={one ? 'Add its account number and order days later, on the supplier page.' : companyEditor ? 'It can order at every site this item is on. Add its account number later on the supplier page.' : 'A local supplier of your site.'}>
            <input value={row.newSupplier} onChange={(e) => upd('newSupplier', e.target.value)} placeholder="Name of the new supplier" style={ui.input} />
          </Field>
        </>
      ) : null}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 12px' }}>
        <Field label="Their name"><input value={row.supplier_product_name} onChange={(e) => upd('supplier_product_name', e.target.value)} style={ui.input} /></Field>
        <Field label="SKU"><input value={row.supplier_sku} onChange={(e) => upd('supplier_sku', e.target.value)} style={ui.input} /></Field>
      </div>
      {packs.length > 0 && (
        <Field label="You buy it in">
          <div style={{ ...ui.row, gap: 6 }}>
            {inPack && <input type="number" min="0" step="any" value={buy.qty} onChange={(e) => setBuy((b) => ({ ...b, qty: e.target.value }))} aria-label="How many you buy" style={{ ...ui.input, width: 90 }} />}
            <select value={buy.id} onChange={(e) => setBuy((b) => ({ ...b, id: e.target.value }))} aria-label="You buy it in" style={ui.input}>
              {packs.map((p) => <option key={p.id} value={p.id}>{p.name} ({p.qtyInBase} {item.base_unit})</option>)}
              <option value={ANOTHER_SIZE}>Another size</option>
            </select>
          </div>
        </Field>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0 12px' }}>
        {!inPack && <>
        <Field label="Pack size">
          <div style={{ ...ui.row, gap: 6 }}>
            <input type="number" min="0" step="any" value={row.inner_qty} onChange={(e) => upd('inner_qty', e.target.value)} style={{ ...ui.input, width: 90 }} />
            <select value={row.inner_unit} onChange={(e) => upd('inner_unit', e.target.value)} style={{ ...ui.input, width: 'auto' }}>
              <UnitOptions siteId={homeSiteId} show="code" />
            </select>
          </div>
        </Field>
        <Field label="Packs per case"><input type="number" min="1" step="any" value={row.pack_qty} onChange={(e) => upd('pack_qty', e.target.value)} style={ui.input} /></Field>
        </>}
        <Field label="Pack words" hint="What the invoice calls it, for example 6 x 2 L. Empty: worked out for you.">
          <input value={row.pack_description} onChange={(e) => upd('pack_description', e.target.value)} placeholder={inPack ? buyWords(buy.qty, inPack.name) : `${row.pack_qty || 1} x ${row.inner_qty || 1} ${row.inner_unit}`} style={ui.input} />
        </Field>
        <Field label={inPack ? `Price for ${num(buy.qty) === 1 || !num(buy.qty) ? `one ${inPack.name}` : buyWords(buy.qty, inPack.name)}` : 'Price of one case'}>
          <input type="number" min="0" step="any" value={row.pack_price} onChange={(e) => upd('pack_price', e.target.value)} placeholder="8.70" style={ui.input} />
        </Field>
        <Field label={tw.us ? tw.purchaseTax : 'VAT'} hint={tw.us ? 'It stays in the cost. Enter the price you pay, tax included.' : null}>
          <select value={vatList.find((v) => sameRate(v.value, row.purchase_vat_rate))?.label || 'None set'} style={ui.input}
            onChange={(e) => upd('purchase_vat_rate', vatList.find((v) => v.label === e.target.value)?.value ?? null)}>
            {vatList.map((v) => <option key={v.label} value={v.label}>{v.label}</option>)}
          </select>
        </Field>
        {!tw.us && (
        <Field label=" ">
          <label style={{ ...ui.row, fontSize:16, color: 'var(--t2)', marginTop: 8 }}>
            <input type="checkbox" checked={row.price_includes_tax} onChange={(e) => upd('price_includes_tax', e.target.checked)} /> The price includes VAT
          </label>
        </Field>
        )}
      </div>
      {num(row.pack_price) != null && (out.unit != null || out.badUnit) && (
        <div style={{ marginBottom: 12 }}>
          <Notice tone={out.badUnit ? 'warn' : 'info'}>
            {out.badUnit
              ? `This item cannot turn ${sized.inner_unit} into ${item.base_unit} yet, so this price cannot set its cost. Add a unit bridge on the Packs tab.`
              : <>Works out at <b>{[...new Set([packPrice(out.unit, countPack, currency), packPrice(out.unit, { name: item.base_unit || 'each', qty_in_base: 1 }, currency)])].filter(Boolean).join(', ')}</b> {tw.us ? 'tax in' : tw.exTax}.
                {out.rate > 0 && (row.price_includes_tax
                  ? ` ${moneyText(num(row.pack_price), currency)} ${tw.incTax} is ${moneyText(out.net, currency)} without it.`
                  : ` You pay ${moneyText(num(row.pack_price) * (1 + out.rate), currency)} ${tw.incTax}.`)}</>}
          </Notice>
        </div>
      )}
      {one && (
        start.main && !isNew
          ? <div style={{ ...ui.sub, marginBottom: 12 }}>This is the main supplier: its price sets the cost of {item.name}.</div>
          : <label style={{ ...ui.row, fontSize: 17, color: 'var(--t1)', marginBottom: 12, minHeight: 44 }}>
              <input type="checkbox" checked={row.main === true} onChange={(e) => upd('main', e.target.checked)} /> Main supplier: you order it from here, and this price sets its cost
            </label>
      )}
      {!isNew && (
        <label style={{ ...ui.row, fontSize:16, color: 'var(--t2)', marginBottom: 12 }}>
          <input type="checkbox" checked={row.paused} onChange={(e) => upd('paused', e.target.checked)} /> {one ? 'Paused: you cannot order it from this supplier for now' : 'Paused: no site can order it from this supplier for now'}
        </label>
      )}
      {agreedHere && <AgreedTermsFields value={row} onChange={upd} today={today} />}
      {!isNew && listed !== true && listed !== false && again.id === row.supplier_id && again.agreed === null && (
        <div style={{ ...ui.sub, marginBottom: 8 }}>Could not read whether this supplier has agreed prices, so Agreed until and Allowed difference are not shown. Close this and open it again.</div>
      )}
      {!one && <div style={ui.sub}>The price here is the company price. A site with its own price keeps it (the Sites tab).</div>}
      {problem && <div style={{ marginTop: 10 }}><Notice tone="bad">{problem}</Notice></div>}
    </Sheet>
  );
}

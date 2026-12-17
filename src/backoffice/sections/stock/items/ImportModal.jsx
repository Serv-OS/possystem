/**
 * Import (multi site stock Drop 1): Import CSV, or Import from Nory or MarketMan.
 *
 *  1. Choose the file. It is read here (importMappers.js): a Nory or MarketMan export is told apart
 *     by its headings, and every kind the file holds is found (stock items, suppliers, supplier
 *     items and prices, pars and, from Drop 2, recipes: one ingredient a line, grouped into one
 *     row per recipe).
 *  2. The rows go up in chunks of 2,000 (stock_import_stage) and the database checks each one.
 *  3. The check screen: '<n> new items, <n> price changes, <n> problems' (plus '<n> new recipes,
 *     <n> changed recipes' when the file has recipes), the columns that were not used, every row
 *     with what will happen to it, and the sites new items start at. 5.12.200 (20261230a): a recipe
 *     row that names its POS product (the POS item column: the product's name, or its id at a site) is
 *     linked to it at each of its sites, so a site that has not opened yet needs no linking by hand.
 *     A row with no POS item is not linked: Recipe missing offers that with one click.
 *     5.12.206 (20270101a): a Prep or Batch recipe row may carry How (Made here, Made to order, Bought in),
 *     set at each of its sites, so a dish that uses the made item is costed with no click on each recipe.
 *  4. Import: the save queue does it (stock_import_commit); '<done> of <total> rows done'. Once it is
 *     done the line says how many rows went in, never 'Every row is imported' when the import refused
 *     some, and every note follows (ImportNotesPanel: row, part of the file, site; Copy, Download CSV).
 *     The page behind shows the same in its strip (onStarted hands it the queue row and the job).
 *     20270128a: with the job's own total of every note, the count is exact ("the first 50 of 73").
 *  20270128b: a supplier price row may carry Agreed until and Allowed difference % (the pack sheet's two
 *     boxes, for a supplier with agreed prices only: the database refuses them for any other, in words).
 *     The check screen says how many rows carry them, and its headline says '<n> changes to prices or
 *     agreed terms' (a row whose terms changed and price did not is a Change too). It never promises
 *     they are saved: before 20270128b runs the database does not read them, and only the finished job
 *     can tell. Once done, the import says they were read, or that the database needs its update first
 *     (agreedImportWords, from the job's counts).
 * Nothing is written to a site until Import, and nothing writes an on hand, a cost or the ledger
 * except through the normal cost step.
 *
 * 5.12.100: a file of unit bridges too ('30 oz of this item = 40 fl oz'): one bridge a line, checked and
 * imported like the rest; the item's cost at each site follows.
 *
 * ONE SITE (14 Dec 2026; 5.12.318: worked out here from the stock scope, so every screen that opens Import for
 * a one site company gets it, the list and a supplier's Items tab; hideSites asks for it from a screen whose
 * scope was not read): a ONE SITE company has no Sites choice to make. With its one site (sites holds
 * exactly one), the file is read for that site (importMappers oneSite):
 *  - every row goes to the one site, whatever site the file names (a Nory Location or a MarketMan Buyer
 *    name is often not the venue's ServOS name); one line says so when the file names another site;
 *  - a par or price row that names the venue by its ServOS name wins over the rows of other sites, and an
 *    item with no row for the venue takes the first site's row; a line says which (siteRowsWords). Every
 *    price row is the price at the one site, as an invoice price is;
 *  - pars need only Item and Par level (no Site column);
 *  - each dish recipe is linked to its POS product before it goes up (importOneSite.linkDishes): the one
 *    its POS item names, else the one with its own name. A dish with no single match is shown in red and
 *    Import waits, because an unlinked dish takes no stock off when it sells.
 * allowKinds (14 Dec 2026, one site): the kinds this login may import (importOneSite.importKindsFor); the
 * rest of the file is left out, in words. Not given: worked out for a one site company from the login's
 * sections, every kind for many sites (their Import is for Stock control 'all').
 *
 * Used by Stock items (Import) and a supplier's Items tab ('Import price list': kind
 * 'supplier_item', and that supplier for every row that names none).
 */

import { useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../../store';
import { stockApi } from '../../../../lib/stock/stockApi';
import { pollJobs } from '../../../../lib/stock/companyData';
import { parseCsv, detectSource, mapFile, stageFile, chunk, missingWords, unusedWords, fileRowOf, agreedRowCount } from '../../../../lib/stock/importMappers';
import { askPortionsRule } from '../../produce/usePortionsRule';
import {
  importCountWords, importDoneWords, importKey, importKindsWords, importProblems, importProgressWords, stageWithSupplier, IMPORT_WAITING,
} from '../../../../lib/stock/itemListRules';
import { importKindsFor, leftOutWords, linkDishes, blockerWords, replaceWords, otherSitesWords, siteRowsWords } from '../../../../lib/stock/importOneSite';
import { useSiteStockContext } from '../../../../lib/stock/siteContext';
import { fetchRecipes } from '../../../../lib/stock/recipes';
import { fullCounts } from '../../../../lib/stock/importNotes';
import { agreedFileWords, agreedImportWords } from '../../../../lib/stock/agreedPriceRules';
import { useImportNotes } from './useImportNotes';
import ImportNotesPanel from './ImportNotesPanel';
import { useStockScope } from '../../../StockScope';
import { useUnitPicks } from '../useSiteRegion';
import { Btn, Modal, Segmented, SiteChecklist, Field, Notice, Pill, WindowedList, ErrorLine, ui } from '../stockUi';

const STAGE_ROWS = 2000;
const ACTION = {
  new: ['New', 'good'], change: ['Change', 'blue'], same: ['Same', 'neutral'], skip: ['Skip', 'neutral'], problem: ['Problem', 'bad'],
};
const SOURCES = [{ value: 'csv', label: 'Import CSV' }, { value: 'nory_marketman', label: 'Import from Nory or MarketMan' }];
const rowName = (d) => d?.name || d?.item || d?.supplier_product_name || d?.supplier || '';
// 20270128b: a price list may carry the agreed price terms of a supplier with agreed prices.
const AGREED_HINT = 'A price list may also carry Agreed until and Allowed difference %, for a supplier with agreed prices (Accept price changes unchecked). An empty cell leaves the pack as it is.';

export default function ImportModal({ orgId, sites, kind = null, source = null, supplier = null, hideSites = false, allowKinds = null, onClose, onStarted = null }) {
  const sc = useStockScope();
  // 14 Dec 2026: a one site company's own site, else null (Sites choice shown)
  const oneSite = (hideSites || !sc.multi) && (sites || []).length === 1 ? sites[0] : null;
  const mayImport = allowKinds || (sc.multi ? null : importKindsFor((section) => !!sc.canEditCompany(section)));
  // its POS products, to link each dish recipe (the store's menu for the signed in venue: no read)
  const { menuItems: posProducts } = useSiteStockContext(oneSite?.id || null);
  // 5.12.57: the company's own venue decides how units and tax read (a US venue: US gallons, 'tax')
  const unitPicks = useUnitPicks(sc.homeSite || null);
  const showToast = useStore((s) => s.showToast);
  const [from, setFrom] = useState(source === 'csv' || source === 'nory_marketman' ? source : (source ? 'nory_marketman' : 'csv'));
  const [file, setFile] = useState(null);
  const [step, setStep] = useState('pick');
  const [error, setError] = useState(null);
  const [note, setNote] = useState('');
  const [found, setFound] = useState('');
  const [unknown, setUnknown] = useState([]);
  const [readProblems, setReadProblems] = useState([]);
  const [leftOut, setLeftOut] = useState('');        // one site: the kinds this login may not import, in words
  const [otherSites, setOtherSites] = useState('');  // one site: the file names another site, in words
  const [siteRows, setSiteRows] = useState({ lines: [], borrowed: false }); // one site: whose pars and prices were used
  const [blockers, setBlockers] = useState([]);      // one site: dish recipes with no single POS product
  const [linked, setLinked] = useState(0);           // one site: dishes linked by their own name
  const [replaces, setReplaces] = useState([]);      // one site: dishes that take a product from its recipe now
  const [fileCounts, setFileCounts] = useState({});
  const [agreedRows, setAgreedRows] = useState(0);
  const [staged, setStaged] = useState({ done: 0, total: 0 });
  const [jobId, setJobId] = useState(null);
  const [check, setCheck] = useState(null);
  const [checkRows, setCheckRows] = useState([]);
  const [checkNext, setCheckNext] = useState(null);
  const [chosen, setChosen] = useState(() => (sites || []).map((s) => s.id));
  const [queueId, setQueueId] = useState(null);
  const [job, setJob] = useState(null);
  const [busy, setBusy] = useState(false);
  const committed = useRef(false);
  const jobRef = useRef(null);
  const closed = useRef(false);
  const groups = useMemo(() => (sc.groups || []).map((g) => ({ id: g.id, name: g.name, location_ids: g.locationIds || g.location_ids || [] })), [sc.groups]);

  // Closing before Import throws the staged rows away (stock_import_cancel); after Import they run.
  // Closed while the rows are still going up: the next chunk is never sent (start() cancels then).
  // (StrictMode runs this cleanup once on mount in development, so the flag is set back here.)
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      if (jobRef.current && !committed.current) stockApi.importCancel(jobRef.current);
    };
  }, []);

  useEffect(() => {
    if (queueId == null) return undefined;
    const stop = pollJobs(stockApi, [queueId], (rows) => setJob((rows || [])[0] || null));
    return () => { if (typeof stop === 'function') stop(); };
  }, [queueId]);

  const readCheck = async (id, after = null) => {
    const r = await stockApi.importCheck(id, after);
    if (r.error) { setError(r.error); return false; }
    if (!after) setCheck(r.data?.job || null);
    setCheckRows((rows) => (after ? [...rows, ...(r.data?.rows || [])] : (r.data?.rows || [])));
    setCheckNext(r.data?.next || null);
    return true;
  };

  const fail = (words) => { setBusy(false); setStep('pick'); setError(words instanceof Error ? words : new Error(words)); };

  const start = async () => {
    if (!file) { setError(new Error('Choose the file first.')); return; }
    setBusy(true); setError(null); setNote(''); setFound(''); setLeftOut(''); setOtherSites(''); setSiteRows({ lines: [], borrowed: false }); setBlockers([]); setLinked(0); setReplaces([]);
    let text = '';
    try { text = await file.text(); } catch { fail('That file could not be read. Save it as CSV and try again.'); return; }
    const table = parseCsv(text);
    if (table.length < 2) { fail('That file has no rows under its headings.'); return; }
    let src = 'csv';
    if (from === 'nory_marketman') {
      src = detectSource(table[0]);
      if (src === 'csv') setNote('This file does not look like a Nory or MarketMan export, so it is read as a plain CSV.');
    }
    const wanted = kind ? [importKey(kind)].filter(Boolean) : null;
    const mapped = mapFile(table, { source: src, kinds: wanted, oneSite: oneSite || false });
    let order = (mapped.order || []).filter((k) => mapped.kinds?.[k]);
    // 14 Dec 2026 (one site): only the kinds this login may change; the rest of the file is left out, in words
    const dropped = mayImport ? order.filter((k) => !mayImport.includes(k)) : [];
    order = order.filter((k) => !dropped.includes(k));
    const leftOutLine = leftOutWords(dropped);
    const missing = order.flatMap((k) => mapped.kinds[k].missing || []);
    if (!order.length) { fail(leftOutLine ? `${leftOutLine} Nothing else in this file can be imported.` : 'Nothing in this file can be imported. It needs at least a Name column.'); return; }
    if (wanted && missing.length) { fail(missingWords(missing, unitPicks.code)); return; }
    setFound(importKindsWords(order));
    setUnknown(mapped.unknown || []);
    setLeftOut(leftOutLine);
    const kept = { ...mapped, order, kinds: Object.fromEntries(order.map((k) => [k, mapped.kinds[k]])) };
    // 5.12.304: a dish of 4 portions is saved as 4 portions only once the database divides a sale by them
    const portionsLive = await askPortionsRule();
    const read = stageFile(kept, { siteIdByName: sc.sites, currency: unitPicks.code, oneSite, portionsLive });
    setReadProblems(read.problems || []);
    setFileCounts(read.counts || {});
    let fileRows = read.rows;
    if (oneSite) {
      // one site: every row is for its one site (say so when the file names another), and each dish is linked
      setOtherSites(otherSitesWords(read.otherSites, oneSite.name));
      setSiteRows({ lines: siteRowsWords(read.siteRows, oneSite.name), borrowed: (Number(read.siteRows?.borrowed?.pars) || 0) + (Number(read.siteRows?.borrowed?.prices) || 0) > 0 });
      // the recipe each POS product has now, so a dish that takes a product's place is said (only when the
      // file has recipes; a failed read stops here rather than replace a recipe without saying so)
      let current = null;
      if (fileRows.some((r) => r.kind === 'recipe')) {
        const rr = await fetchRecipes(oneSite.id);
        if (rr.error) { fail('The recipes of this site could not be read, so the dishes in the file cannot be checked. Try again.'); return; }
        current = new Map((rr.data || []).filter((x) => x.menuItemId).map((x) => [String(x.menuItemId), x.name]));
      }
      const dishes = linkDishes(fileRows, posProducts, { current });
      fileRows = dishes.rows;
      setBlockers(dishes.blockers);
      setLinked(dishes.linked);
      setReplaces(dishes.replaces);
    }
    const rows = stageWithSupplier(fileRows, supplier);
    if (!rows.length) { fail('No rows to import were found in that file.'); return; }
    setAgreedRows(agreedRowCount(rows));
    setStep('staging');
    setStaged({ done: 0, total: rows.length });
    let id = null;
    const meta = { org_id: orgId, source: src, file_name: file.name || null, sites: chosen };
    for (const part of chunk(rows, STAGE_ROWS)) {
      const r = await stockApi.importStage(id, part, id ? null : meta);
      const made = r.data?.job_id || id;
      if (closed.current) { if (made) stockApi.importCancel(made); return; }
      if (r.error) { fail(r.error); return; }
      id = made;
      jobRef.current = id;
      setJobId(id);
      setStaged((s) => ({ ...s, done: s.done + part.length }));
    }
    if (closed.current) return;
    const ok = await readCheck(id);
    setBusy(false);
    setStep(ok ? 'check' : 'pick');
  };

  const commit = async () => {
    if (!jobId) return;
    setBusy(true); setError(null);
    const r = await stockApi.importCommit(jobId, chosen);
    setBusy(false);
    if (r.error) { setError(r.error); return; }
    committed.current = true;
    setQueueId(r.data?.queue_id ?? null);
    // 5.12.203: the page behind keeps showing this import after the pop up is closed
    try { if (r.data?.queue_id != null) onStarted?.({ queueId: r.data.queue_id, jobId, fileName: file?.name || '', agreedRows }); } catch { /* the page's own problem */ }
    setStep('running');
    try { showToast?.('Import started. It runs in the background.', 'info'); } catch { /* no toast, no harm */ }
  };

  const counts = check?.counts || {};
  const problems = importProblems(counts) || checkRows.filter((r) => r.action === 'problem').length;
  // The file's own count of recipes, for the line under the headline while the database counts actions.
  const recipesInFile = Number(fileCounts?.recipe) || 0;
  const title = supplier ? `Import price list for ${supplier.name}` : 'Import';
  // the agreed price hint only where a price list can be imported (any file, or a price list)
  const takesPrices = !kind || importKey(kind) === 'supplier_items';
  const done = job?.status === 'done';
  const failed = job?.status === 'failed';
  // the notes of the finished import: every refused row (read from the job when the queue row kept 50)
  const notes = useImportNotes(job, jobId, { needCounts: agreedRows > 0 });
  const doneLine = done ? importDoneWords(job, notes && !notes.loading ? fullCounts(notes) : null) : null;
  const agreedLine = done && notes && !notes.loading ? agreedImportWords(agreedRows, notes.counts) : null;

  let footer;
  if (step === 'pick') footer = <><span style={{ flex: 1 }} /><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" disabled={busy || !file} onClick={start}>{busy ? 'Reading…' : 'Check the file'}</Btn></>;
  else if (step === 'staging') footer = <><span style={ui.sub}>Checking: {staged.done.toLocaleString('en-GB')} of {staged.total.toLocaleString('en-GB')} rows</span><span style={{ flex: 1 }} /></>;
  else if (step === 'check') footer = <><span style={{ flex: 1 }} /><Btn onClick={onClose}>Cancel</Btn><Btn kind="primary" disabled={busy || problems > 0 || blockers.length > 0 || !chosen.length} onClick={commit}>{busy ? 'Starting…' : 'Import'}</Btn></>;
  else footer = <><span style={{ flex: 1 }} /><Btn kind={done ? 'primary' : 'ghost'} onClick={onClose}>Close</Btn></>;

  return (
    <Modal title={title} onClose={onClose} width={820} dirty={step === 'check' && !busy} dirtyWords="The checked rows are thrown away. Nothing was imported." footer={footer}>
      {error && <div style={{ marginBottom: 10 }}><ErrorLine error={error} /></div>}
      {note && <div style={{ marginBottom: 10 }}><Notice tone="info">{note}</Notice></div>}
      {unitPicks.usPending && <div style={{ marginBottom: 10 }}><Notice tone="info">US units need a database update. Rows in US gallons, quarts, pints, cups or fl oz will not import until then.</Notice></div>}

      {step === 'pick' && (
        <>
          {!source && <div style={{ marginBottom: 12 }}><Segmented value={from} onChange={setFrom} options={SOURCES} /></div>}
          <Field label="File" hint={from === 'csv'
            ? `A CSV file with headings in the first row: stock items, suppliers, supplier items and prices, pars, recipes (one ingredient a line), or unit bridges (Item, This much, Unit, Equals, Equal unit).${oneSite ? ' Pars need only Item and Par level.' : ''}`
            : 'The export file from Nory or MarketMan, saved as CSV.'}>
            <input type="file" accept=".csv,text/csv" onChange={(e) => { setFile(e.target.files?.[0] || null); setError(null); }} aria-label="File" />
          </Field>
          {oneSite
            ? <div style={ui.sub}>Nothing changes until you press Import on the next screen. Each dish recipe is linked to its POS product: the one in its POS item column, or else the one with the same name. A dish with no matching POS product is shown on the next screen, so you can put it right first. A Prep or Batch recipe with a How in the file (Made here, Made to order, Bought in) is set that way.</div>
            : <div style={ui.sub}>Nothing changes until you press Import on the next screen. A recipe with a POS item in the file is linked to that product. The others are not linked: Recipe missing offers that. A Prep or Batch recipe with a How in the file (Made here, Made to order, Bought in) is set that way at its sites.</div>}
          {takesPrices && <div style={{ ...ui.sub, marginTop: 6 }}>{AGREED_HINT}</div>}
        </>
      )}

      {step === 'staging' && <Notice tone="info">Checking every row of {file?.name || 'the file'}. Nothing has been imported.</Notice>}

      {(step === 'check' || step === 'running') && (
        <>
          <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 6 }}>{importCountWords(counts, { agreedTerms: agreedRows > 0 })}</div>
          {found && <div style={{ ...ui.sub, marginBottom: 4 }}>This file has: {found}.</div>}
          {recipesInFile > 0 && <div style={{ ...ui.sub, marginBottom: 4 }}>{recipesInFile === 1 ? '1 recipe' : `${recipesInFile} recipes`} in the file. Each recipe's lines are checked against your stock items by name or SKU. {oneSite ? 'Each dish is linked to its POS product.' : 'A recipe with a POS item is linked to that product at each site that has it.'}</div>}
          {linked > 0 && <div style={{ ...ui.sub, marginBottom: 4 }}>{linked === 1 ? '1 dish is' : `${linked} dishes are`} linked to the POS product with the same name.</div>}
          {replaces.length > 0 && step === 'check' && (
            <div style={{ marginBottom: 6 }}>
              <Notice tone="warn">
                <div>{replaces.length === 1 ? '1 dish takes the place of the recipe its POS product has now' : `${replaces.length} dishes take the place of the recipe their POS product has now`}. Cancel if that is not what you want.</div>
                {replaces.slice(0, 5).map((x, i) => <div key={i}>{replaceWords(x)}</div>)}
                {replaces.length > 5 && <div>And {replaces.length - 5} more.</div>}
              </Notice>
            </div>
          )}
          {leftOut && <div style={{ ...ui.sub, marginBottom: 4 }}>{leftOut}</div>}
          {otherSites && <div style={{ ...ui.sub, marginBottom: 4 }}>{otherSites}</div>}
          {siteRows.lines.length > 0 && step === 'check' && (
            <div style={{ marginBottom: 6 }}><Notice tone={siteRows.borrowed ? 'warn' : 'info'}>{siteRows.lines.map((w, i) => <div key={i}>{w}</div>)}</Notice></div>
          )}
          {unknown.length > 0 && <div style={{ ...ui.sub, marginBottom: 4 }}>{unusedWords(unknown)}</div>}
          {agreedRows > 0 && <div style={{ ...ui.sub, marginBottom: 4 }}>{agreedFileWords(agreedRows)}</div>}
          {readProblems.length > 0 && (
            <div style={{ ...ui.sub, marginBottom: 4 }}>
              {readProblems.slice(0, 5).map((p, i) => <div key={i}>{p.words}</div>)}
              {readProblems.length > 5 && <div>And {readProblems.length - 5} more values that could not be read (left empty).</div>}
            </div>
          )}
          {blockers.length > 0 && step === 'check' && (
            <div style={{ ...ui.err, marginBottom: 6 }}>
              <div>{blockers.length === 1 ? '1 dish has' : `${blockers.length} dishes have`} no POS product to link to, so {blockers.length === 1 ? 'it' : 'they'} would not take stock off when sold:</div>
              {blockers.slice(0, 5).map((b, i) => <div key={i}>{blockerWords(b)}</div>)}
              {blockers.length > 5 && <div>And {blockers.length - 5} more {blockers.length - 5 === 1 ? 'dish' : 'dishes'} like this.</div>}
            </div>
          )}
          {(problems > 0 || blockers.length > 0) && step === 'check' && <div style={{ ...ui.err, marginBottom: 6 }}>Put the problems right in the file, then choose it again.</div>}
          <div style={{ border: '1px solid var(--bdr)', borderRadius: 12, overflow: 'hidden', margin: '8px 0 10px' }}>
            <WindowedList items={checkRows} rowHeight={34} height={300}
              empty={<div style={{ padding: 12, ...ui.sub }}>No rows.</div>}
              renderRow={(r) => {
                const [label, tone] = ACTION[r.action] || ['', 'neutral'];
                return (
                  <div style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '0 12px', height: 34, borderBottom: '1px solid var(--bdr)', fontSize:16 }}>
                    <span style={{ width: 64, color: 'var(--t4)', fontVariantNumeric: 'tabular-nums' }}>Row {fileRowOf(r.row_no) ?? r.row_no}</span>
                    {label && <Pill tone={tone}>{label}</Pill>}
                    <span style={{ fontWeight: 700, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: 260 }}>{rowName(r.data)}</span>
                    {r.problem && <span style={{ color: r.action === 'problem' ? 'var(--red)' : 'var(--t3)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{r.problem}</span>}
                  </div>
                );
              }} />
          </div>
          {checkNext && step === 'check' && <Btn small onClick={() => readCheck(jobId, checkNext)}>Show more</Btn>}
          {step === 'check' && !oneSite && (
            <Field label="Sites" hint="New items start at the checked sites, on hand 0. A row that names its own sites keeps them.">
              <SiteChecklist sites={sites || []} value={chosen} onChange={setChosen} groups={groups} />
            </Field>
          )}
          {step === 'running' && (
            failed
              ? <Notice tone="bad">The import did not finish: {String(job.last_error || 'it stopped').replace(/\.\s*$/, '')}.</Notice>
              : <Notice tone={done ? doneLine.tone : 'info'}>{done ? doneLine.words : (importProgressWords(job) || IMPORT_WAITING)}</Notice>
          )}
          {step === 'running' && agreedLine && <div style={{ marginTop: 8 }}><Notice tone={agreedLine.tone}>{agreedLine.words}</Notice></div>}
          {step === 'running' && (done || failed) && <ImportNotesPanel notes={notes} fileName={file?.name || ''} />}
          {step === 'running' && !done && !failed && <div style={{ ...ui.sub, marginTop: 6 }}>Not finished yet. You can close this: the import keeps going, and the page says when it has finished.</div>}
        </>
      )}
    </Modal>
  );
}

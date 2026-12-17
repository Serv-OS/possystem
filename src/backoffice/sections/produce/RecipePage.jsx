// src/backoffice/sections/produce/RecipePage.jsx
//
// MULTI SITE STOCK Drop 2 (mockup scrRecipe, contract 3.2): one company recipe. 5.12.318: for every company,
// one site or many. A one site company reads its own words (no company, no head office, no list of sites), its
// Sites tab is Price and GP, and Clone asks for the POS product in place of the sites.
//
//   Header   ‹ Recipes, the name (Local pill on a local recipe), '<Dish> · <Food> · sold as <names>
//            · target GP <n>%', Clone, Archive, Make it a company recipe (a local recipe, company
//            editors), and '<site> catching up' while queued saves run.
//   Tabs     Details | Ingredients | Sites | Allergens and nutrition | Recipe card | Changes. It
//            opens on Sites.
//   Data     one stock_recipe_detail read, read again after every save and on "Keep theirs".
//   Create   recipeId 'new': Details first, the lines, the Sites ticks pre ticked from the picker;
//            Save calls stock_save_recipe with { recipe, lines, sites } (one transaction: the company
//            recipe, every ingredient ticked at those sites) and opens the recipe on Ingredients.
//            start { menuItem: { id, name }, kind } (5.12.318): from a POS product with no recipe the name is
//            typed and the product linked by itself, so a recipe is its ingredients and Save.
//   Not saved  details, lines or steps typed and not saved are never left without asking.
//
// Who may change what: a company editor in Produce (a batch or prep recipe with a made item:
// Produce or Inventory). Everyone else sees the tabs read only under the lock line (the mockup's
// manager line) and the database refuses their saves (stock_co__guard, need 'company').

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useStore } from '../../../store';
import { useStockScope } from '../../StockScope';
import { stockApi } from '../../../lib/stock/stockApi';
import { siteList, sortSites, checklistGroups } from '../../../lib/stock/itemListRules';
import { queuedNote } from '../../../lib/stock/itemPageRules';
import { dropStepsDraft } from '../../../lib/stepsDraft';
import {
  recipeTabs, startTabOf, subLine, archiveWords, detailsDraft, recipeFields, toCompanyLines, sitesArg,
} from '../../../lib/stock/recipeRules';
import { cloneSites, unusableCompanyLine, costNotWorkedOut } from '../../../lib/stock/oneSiteRecipeTools';
import { liveCosts } from '../../../lib/stock/recipeLiveCost';
import { headOfficeGpTarget } from '../../../lib/hq/targets';
import { Btn, Pill, PageHead, TabBar, CatchingUp, ErrorLine, EmptyLine, Field, Modal, SiteChecklist, Notice, useConfirm, uiSv as ui } from '../stock/stockUi';
import LockLine from '../stock/LockLine';
import { Icon } from '../../../components/ServOSIcons';
import RecipeDetailsTab, { RecipeDetailsFields } from './RecipeDetailsTab';
import BatchLabels from './BatchLabels';
import RecipeIngredientsTab from './RecipeIngredientsTab';
import RecipeLinesEditor from './RecipeLinesEditor';
import RecipeStepsTab from './RecipeStepsTab';
import RecipeSitesTab from './RecipeSitesTab';
import RecipeAllergensTab from './RecipeAllergensTab';
import RecipeCardTab from './RecipeCardTab';
import RecipeChangesTab from './RecipeChangesTab';
import CloneRecipeModal from './CloneRecipeModal';
import OneSiteCloneModal from './OneSiteCloneModal';
import RecipeCostStrip from './RecipeCostStrip';
import SellsAs from './SellsAs';
import useSiteRecipes, { useItemPicker } from './useSiteRecipes';
import { useHeadOfficeTargets } from './useHeadOfficeTargets';
import usePortionsRule from './usePortionsRule';

const page = { ...ui.page, background: 'var(--bg0)', minHeight: '100%', boxSizing: 'border-box' };

export default function RecipePage({ recipeId, startTab = 'sites', focusSiteId = null, start = null, orgCtx, onBack, onOpenRecipe }) {
  const sc = useStockScope();
  const single = !sc.multi;
  const showToast = useStore((s) => s.showToast);
  const tabs = useMemo(() => recipeTabs(sc.multi), [sc.multi]);
  const [tab, setTab] = useState(() => startTabOf(recipeTabs(sc.multi), startTab));
  const [state, setState] = useState({ detail: null, error: null, loading: true });
  const [costAt, setCostAt] = useState('avg');
  const [cloneOpen, setCloneOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [labelOpen, setLabelOpen] = useState(null);   // when Print label was pressed (the Made time on it)
  const [stepsOpen, setStepsOpen] = useState(startTab === 'steps');   // 5.12.317: the Steps tab stays as it was left while another tab is read
  const [stepsDirty, setStepsDirty] = useState(false);
  const [formDirty, setFormDirty] = useState(false);   // the open Details or Ingredients tab holds changes that are not saved
  const [confirm, confirmDialog] = useConfirm();
  const seq = useRef(0);
  const isNew = recipeId === 'new';
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };

  // the newest read wins: an older answer that lands late is dropped
  const take = useCallback((r, mine) => {
    if (mine !== seq.current) return;
    setState((old) => ({ detail: r.error ? old.detail : r.data, error: r.error || null, loading: false }));
  }, []);
  const load = useCallback(async () => {
    if (isNew) return;
    const mine = ++seq.current;
    take(await stockApi.recipeDetail(recipeId), mine);
  }, [recipeId, isNew, take]);
  useEffect(() => {
    if (isNew) return;
    const mine = ++seq.current;
    stockApi.recipeDetail(recipeId).then((r) => take(r, mine));
  }, [recipeId, isNew, take]);

  if (isNew) {
    return <NewRecipe orgCtx={orgCtx} focusSiteId={focusSiteId} start={start} onBack={onBack} onOpenRecipe={onOpenRecipe} />;
  }

  // a page opened on another recipe (Clone opens the copy) shows Loading until that recipe's read lands
  const detail = state.detail && state.detail.recipe?.id === recipeId ? state.detail : null;
  const recipe = detail?.recipe || null;

  if (!detail) {
    return (
      <div style={page}>
        <Btn small onClick={onBack}>‹ Recipes</Btn>
        <div style={{ marginTop: 14 }}>
          {state.loading ? <div style={{ padding: 16, color: 'var(--t3)', fontSize:16 }}>Loading…</div> : <ErrorLine error={state.error} />}
        </div>
      </div>
    );
  }

  const madeItem = recipe.kind !== 'dish' && !!recipe.output_item_id;
  const editable = !!sc.canEditCompany('produce') || (madeItem && !!sc.canEditCompany('inventory'));
  const companyEditor = editable;
  const isLocal = !!recipe.local_location_id || detail.local === true;
  const localName = recipe.local_location_id ? (sc.siteName(recipe.local_location_id) || 'its site') : '';
  const version = detail.row_version ?? recipe.row_version ?? null;
  const soldAs = (detail.sites || []).filter((s) => s.on && s.menu_item_name).map((s) => s.menu_item_name);
  const mySite = focusSiteId || sc.oneSite?.id || (sc.sites || [])[0]?.id || null;
  // the site whose card shows what the kitchen sees: the one looked at when the recipe is on there, else the first that has it
  const on = (detail.sites || []).filter((s) => s.on).map((s) => s.location_id);
  const cardSite = on.includes(mySite) ? mySite : (on[0] || null);
  const mySiteName = mySite ? (sc.siteName(mySite) || 'your site') : 'your site';

  const archive = async () => {
    const toArchive = !recipe.archived_at;
    if (toArchive) {
      const ok = await confirm({ title: archiveWords(recipe.name, single), words: 'Nothing is deleted. Sales of its POS products then show under Recipe missing.', yes: 'Archive', no: 'Go back', danger: true });
      if (!ok) return;
    }
    setBusy(true);
    const r = await stockApi.archiveRecipe(recipe.id, version, toArchive, 'produce');
    setBusy(false);
    if (r.error) { say(r.error.message, 'error'); load(); return; }
    say(toArchive ? `${recipe.name} archived. Its history is kept.` : `${recipe.name} is back in the list.`);
    load();
  };
  const makeCompany = async () => {
    const ok = await confirm({ title: `Make ${recipe.name} a company recipe?`, words: `It stays on at ${localName}. You can then switch on other sites on the Sites tab.`, yes: 'Make it a company recipe', no: 'Go back' });
    if (!ok) return;
    setBusy(true);
    const r = await stockApi.makeCompanyRecord('recipe', recipe.id, version);
    setBusy(false);
    if (r.error) { say(r.error.message, 'error'); load(); return; }
    say(`${recipe.name} is now a company recipe. It stays on at ${localName}.`);
    load();
  };

  const showLock = !editable && (tab === 'details' || tab === 'ingredients' || tab === 'steps' || tab === 'sites');
  // what is typed and not saved is never lost without asking
  const leaveForm = async () => !formDirty || confirm({ title: 'Leave without saving?', words: 'What you changed here is not saved yet.', yes: 'Leave', no: 'Stay here', danger: true });
  const leave = async () => {
    if (!(await leaveForm())) return;
    if (stepsDirty && !(await confirm({ title: 'Leave without saving the steps?', words: 'The steps you changed are not saved yet.', yes: 'Leave', no: 'Stay here', danger: true }))) return;
    if (stepsDirty) dropStepsDraft(recipe.id);
    onBack?.();
  };
  const openTab = async (t) => {
    if (t === tab || !(await leaveForm())) return;
    setTab(t);
    if (t === 'steps') setStepsOpen(true);
  };
  const unsaved = stepsDirty || formDirty;
  const labelBatch = { id: 'recipe-page', fromRecipe: true, companyRecipeId: recipe.id, outputName: recipe.output_item_name || recipe.name, actualQty: recipe.yield_qty ?? '', outputUnit: recipe.yield_unit || '', producedAt: labelOpen || null, status: 'COMPLETED' };
  const common = { detail, editable, reload: load, focusSiteId, orgCtx, onDirty: setFormDirty, onTab: openTab };
  const title = (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
      <span>{recipe.name}</span>
      {sc.multi && isLocal && <Pill tone="blue" title={localName ? `Local to ${localName}` : undefined}>Local</Pill>}
      {recipe.archived_at && <Pill tone="neutral">Archived</Pill>}
    </span>
  );

  return (
    <div style={page}>
      <PageHead title={title} sub={subLine(recipe, soldAs, single)} back="‹ Recipes" onBack={leave}>
        <CatchingUp entityIds={[recipe.id]} />
        {companyEditor && <Btn disabled={busy || unsaved} title={unsaved ? `${formDirty ? 'Save' : 'Save the steps'} first: Clone copies what is saved` : undefined} onClick={() => setCloneOpen(true)}>Clone</Btn>}
        {/* 5.12.318: a label for what this recipe makes, at the one site being looked at */}
        {(recipe.kind === 'batch' || recipe.kind === 'prep') && !recipe.archived_at && sc.oneSite?.id && <Btn onClick={() => setLabelOpen(new Date().toISOString())}>Print label</Btn>}
        {editable && <Btn disabled={busy} onClick={archive}>{recipe.archived_at ? 'Restore' : 'Archive'}</Btn>}
        {sc.multi && isLocal && companyEditor && <Btn kind="soft" disabled={busy} onClick={makeCompany}>Make it a company recipe</Btn>}
      </PageHead>

      {labelOpen && <BatchLabels siteId={sc.oneSite.id} madeBy={orgCtx?.userName || null} startBatch={labelBatch} onClose={() => setLabelOpen(null)} />}

      <div style={{ marginTop: 14 }}>
        <TabBar tabs={tabs} value={tab} onChange={openTab} />
      </div>

      <div style={{ marginTop: 14, display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 }}>
        {state.error && <ErrorLine error={state.error} />}
        {showLock && single && <div style={ui.lockline} data-testid="recipe-lock-line"><Icon name="lock" size={15} /><span>You can look at this recipe. Your sign in does not let you change it.</span></div>}
        {showLock && sc.multi && (
          <div style={{ display: 'grid', gap: 8 }}>
            <div style={ui.lockline} data-testid="recipe-lock-line"><Icon name="lock" size={15} /><span>Company recipe, set by head office. You see cost and GP for {mySiteName} and the recipe card.</span></div>
            <LockLine kind="company" entity="recipe" id={recipe.id} recordName={recipe.name} />
          </div>
        )}
        {tab === 'details' && <RecipeDetailsTab key={`details:${version ?? 0}:${detail.steps_version ?? 0}`} {...common} onSteps={detail.steps_version != null ? () => openTab('steps') : null} />}
        {tab === 'ingredients' && <RecipeIngredientsTab key={`ingredients:${version ?? 0}`} {...common} costAt={costAt} setCostAt={setCostAt} stepsWait={stepsDirty} />}
        {stepsOpen && <div hidden={tab !== 'steps'}><RecipeStepsTab key={recipe.id} detail={detail} editable={editable || detail.recipe.restricted === true && sc.canEditSite?.(detail.kitchen_location_id, 'site_facts') === true} siteId={cardSite} onSaved={load} onDirty={setStepsDirty} /></div>}
        {tab === 'sites' && <RecipeSitesTab {...common} />}
        {tab === 'allergens' && <RecipeAllergensTab detail={detail} editable={editable} />}
        {tab === 'card' && <RecipeCardTab detail={detail} focusSiteId={focusSiteId} onSteps={() => openTab('steps')} />}
        {tab === 'changes' && <RecipeChangesTab recipeId={recipe.id} />}
      </div>

      {cloneOpen && single && <CloneHere detail={detail} siteId={mySite} onClose={() => setCloneOpen(false)}
        onDone={(newId) => { setCloneOpen(false); onOpenRecipe?.(newId, { tab: recipe.kind === 'dish' ? 'sites' : 'details' }); }} />}
      {cloneOpen && sc.multi && (
        <CloneRecipeModal detail={detail} sites={sc.sites} onClose={() => setCloneOpen(false)}
          onDone={(newId) => { setCloneOpen(false); if (newId && onOpenRecipe) onOpenRecipe(newId, { tab: 'sites' }); else load(); }} />
      )}
      {confirmDialog}
    </div>
  );
}

/** Clone at a one site company: the copy, and the POS product it sells as (only one with no recipe yet). */
function CloneHere({ detail, siteId, onDone, onClose }) {
  const site = useSiteRecipes(siteId);
  if (!site.fresh) return <Modal title={`Clone ${detail.recipe.name}`} onClose={onClose} width={520}><EmptyLine>Loading…</EmptyLine></Modal>;
  return <OneSiteCloneModal detail={detail} siteId={siteId} products={site.ready && !site.error ? site.free.map((p) => ({ id: p.id, label: p.name })) : []} madeName={detail.recipe.output_item_name || ''} onDone={onDone} onClose={onClose} />;
}

/**
 * Create mode: the Details fields, the lines and the sites to start at (pre ticked from the picker).
 * One stock_save_recipe call with { recipe, lines, sites }: a company recipe, switched on at every
 * ticked site with every ingredient ticked there. Nothing is written until Save answers.
 * 5.12.318: a one site company is never asked for a site: it picks the POS product instead (already
 * picked when it came from one), sees the cost and GP as it types, and can go straight back to the list
 * for the next product. With many sites the product is linked too when the recipe came from one.
 */
function NewRecipe({ orgCtx, focusSiteId, start = null, onBack, onOpenRecipe }) {
  const sc = useStockScope();
  const single = !sc.multi;
  const showToast = useStore((s) => s.showToast);
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };
  const orgId = sc.orgId;
  const sites = useMemo(() => sortSites(siteList(sc.sites, sc.siteName)), [sc.sites, sc.siteName]);
  const groups = useMemo(() => checklistGroups(sc.groups, sites.map((s) => s.id)), [sc.groups, sites]);
  const preTicked = useMemo(() => {
    if (focusSiteId && sites.some((s) => s.id === focusSiteId)) return [focusSiteId];
    const inPicker = new Set((sc.scopeSites || []).map((s) => s.id));
    const ids = sites.filter((s) => inPicker.has(s.id)).map((s) => s.id);
    return ids.length ? ids : sites.map((s) => s.id);
  }, [sites, sc.scopeSites, focusSiteId]);
  const [draft, setDraft] = useState(() => ({ ...detailsDraft(null), ...(start?.kind ? { kind: start.kind } : {}), name: start?.menuItem?.name || '' }));
  const [lines, setLines] = useState([]);
  const [view, setView] = useState('all');
  const [ids, setIds] = useState(preTicked);
  const [sellsAs, setSellsAs] = useState(start?.menuItem || null);   // { id, name } of the POS product
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState(null);
  const [confirm, confirmDialog] = useConfirm();
  const editor = !!sc.canEditCompany('produce');
  const locked = !editor || busy;
  const isDish = draft.kind === 'dish';

  // the one site whose menu and costs this works with: the only one, or the one the POS product is on
  const here = single ? sc.oneSite?.id || null : focusSiteId || sc.oneSite?.id || null;
  const cur = sites.find((s) => s.id === here)?.currency || undefined;
  const site = useSiteRecipes(here);
  const itemPicker = useItemPicker(orgId, here ? site : null, cur);
  const yieldLive = usePortionsRule();
  const hoRows = useHeadOfficeTargets(orgId);
  const target = draft.gp_target_pct !== '' ? Number(draft.gp_target_pct) : (hoRows ? headOfficeGpTarget(hoRows, here) : null);
  const menuId = isDish ? sellsAs?.id || null : null;
  const net = site.netOf(menuId);
  const costs = useMemo(() => (here && site.ready
    ? liveCosts({ recipe: draft, lines, outputSiteItem: site.siteItemOf(draft.output_item_id), view, ctx: site.ctx, siteItemOf: site.siteItemOf, netPrice: net, target, live: yieldLive, currency: cur }) : null),
  [here, site, draft, lines, view, net, target, yieldLive, cur]);

  const back = async () => {
    if (lines.length && !(await confirm({ title: 'Leave without saving?', words: 'This recipe is not saved yet.', yes: 'Leave', no: 'Stay here', danger: true }))) return;
    onBack?.();
  };
  const save = async (toList = false) => {
    setProblem(null);
    const { fields, error } = recipeFields(draft);
    if (error) { setProblem(error); return; }
    const bad = unusableCompanyLine(lines);
    if (bad) { setProblem(`${bad.error} Check the ${bad.name} line.`); return; }
    const ticked = single ? [here].filter(Boolean) : sites.filter((s) => ids.includes(s.id)).map((s) => s.id);
    if (!ticked.length) { setProblem(single ? 'Your site could not be read. Reload the page and try again.' : 'Check at least one site.'); return; }
    const companyLines = toCompanyLines(lines);
    const at = single ? cloneSites(here, menuId) : sitesArg(ticked).map((s) => (menuId && s.location_id === here ? { ...s, menu_item_id: menuId } : s));
    setBusy(true);
    const r = await stockApi.saveRecipe({ recipe: { ...fields, location_id: ticked[0] }, lines: companyLines, sites: at, version: null, section: 'produce' });
    setBusy(false);
    if (r.error) { setProblem(r.error.message); say(r.error.message, 'error'); return; }
    const refused = (r.data?.sites || []).filter((s) => s.refused);
    const note = queuedNote(r.queued);
    const costWords = costNotWorkedOut(r.data);
    if (refused.length) say(single ? `${fields.name} saved, but not switched on: ${refused[0].refused}` : `${fields.name} saved. ${refused.length} site${refused.length === 1 ? ' was' : 's were'} not switched on: ${refused[0].refused}`, 'warning');
    else if (costWords) say(`${fields.name} saved. ${costWords}`, 'warning');
    else if (single) say(menuId ? `${fields.name} saved. Sales of ${sellsAs.name} take its ingredients from now.` : `${fields.name} saved.`);
    else say(`${fields.name} saved. On at ${ticked.length} site${ticked.length === 1 ? '' : 's'} with every ingredient switched on there.${note ? ` ${note}` : ''}`);
    const id = r.data?.id || null;
    if (!toList && id && onOpenRecipe) onOpenRecipe(id, { tab: 'ingredients' }); else onBack?.();
  };

  const details = { draft, onChange: setDraft, locked, orgId, orgCtx, sitesOn: single ? [here].filter(Boolean) : ids, site };
  return (
    <div style={page}>
      {confirmDialog}
      <PageHead title={start?.menuItem ? `Recipe for ${start.menuItem.name}` : 'New recipe'} sub={single ? 'Add what goes into it, then save. A sale then takes the ingredients off your stock.' : 'Give it a name and its ingredients, then choose the sites it starts at. Ingredients switch on at those sites by themselves.'} back="‹ Recipes" onBack={back} />
      {!editor && <div style={{ marginBottom: 12 }}>{single ? <div style={ui.lockline}>Your sign in does not let you add recipes.</div> : <LockLine kind="company" entity={null} id={null} />}</div>}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 }}>
        {isDish && (single || start?.menuItem) && (
          <div style={ui.card}>
            <SellsAs site={site} value={sellsAs} disabled={locked} currency={cur} allowClear label={single ? 'Sold as (POS product)' : `POS product at ${sc.siteName(here) || 'this site'}`}
              onPick={(p) => { setSellsAs(p ? { id: p.id, name: p.name } : null); if (p && !draft.name.trim()) setDraft((d) => ({ ...d, name: p.name })); }} />
          </div>
        )}
        <div style={ui.card}><RecipeDetailsFields {...details} part={single ? 'main' : 'all'} /></div>
        {costs && <RecipeCostStrip recipe={draft} costs={costs} view={isDish ? view : 'all'} gross={site.grossOf(menuId)} net={net} target={target} currency={cur} />}
        <div style={ui.card}>
          <RecipeLinesEditor lines={lines} onChange={setLines} disabled={locked} recipeType={isDish ? 'MENU' : draft.kind === 'batch' ? 'BATCH' : 'PREP'}
            orderTypeView={view} onOrderTypeView={setView} lineCosts={costs ? { ...costs.lines, byType: costs.byType } : {}} itemPicker={itemPicker} currency={cur} />
        </div>
        {single && (
          <div style={ui.card}>
            <Btn kind="soft" aria-expanded={more} onClick={() => setMore((m) => !m)}>{more ? 'Hide more details' : 'More details'}</Btn>
            <div hidden={!more} style={{ marginTop: 16 }}><RecipeDetailsFields {...details} part="more" /></div>
          </div>
        )}
        <div style={ui.card}>
          {sc.multi && (
            <Field label="Sites" hint="Already checked from the picker. Checking a site also switches on every ingredient it needs there.">
              <SiteChecklist sites={sites} value={ids} onChange={setIds} groups={groups} />
            </Field>
          )}
          {problem && <Notice tone="bad">{problem}</Notice>}
          {editor && (
            <div style={{ ...ui.row, marginTop: problem || sc.multi ? 10 : 0, flexWrap: 'wrap' }}>
              <Btn kind="primary" onClick={() => save(false)} disabled={busy}>{busy ? 'Saving…' : 'Save'}</Btn>
              {start && <Btn kind="soft" onClick={() => save(true)} disabled={busy}>Save and go back to the list</Btn>}
              {sc.multi && <span style={ui.sub}>Link each site's POS product on the Sites tab after this.</span>}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

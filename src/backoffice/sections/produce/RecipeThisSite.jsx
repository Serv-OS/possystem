// src/backoffice/sections/produce/RecipeThisSite.jsx
//
// 5.12.318: the recipe's Sites tab for a one site company ("This site"): the same facts and the same saves as
// the row of a many sites company (RecipeSitesTab), as a calm form with no list of sites. The POS product it
// is sold as, the price, cost and GP there, what it sold, and for a batch or prep how it is made and how much
// is held. Turning a recipe off is Archive, at the top of the page; one that is off here is switched on again
// with Use this recipe.

import { useEffect, useMemo, useState } from 'react';
import { useStore } from '../../../store';
import { useStockScope } from '../../StockScope';
import { stockApi } from '../../../lib/stock/stockApi';
import { unlinkMenuItem } from '../../../lib/stock/recipes';
import { money } from '../../../lib/currency';
import { siteRowModel, pctWords, notYetWords, HOW_CHOICES, HOW_WORDS, costWords } from '../../../lib/stock/recipeRules';
import { suggestFreeProduct } from '../../../lib/stock/recipeMatch';
import { headOfficeGpTarget } from '../../../lib/hq/targets';
import { useHeadOfficeTargets } from './useHeadOfficeTargets';
import usePortionsRule from './usePortionsRule';
import useSiteRecipes from './useSiteRecipes';
import SellsAs from './SellsAs';
import { Btn, Modal, Notice, EmptyLine, useConfirm, uiSv as ui } from '../stock/stockUi';

const HOW_HINTS = { bought: 'You buy it from a supplier.', batches: 'You log each batch you make.', to_order: 'No batch to log: a sale takes the ingredients.' };

function Figure({ label, value, sub = null, colour }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 15, color: 'var(--t2)' }}>{label}</div>
      <div style={{ fontSize: 20, fontWeight: 700, color: colour || 'var(--t1)', fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      {sub && <div style={{ fontSize: 15, color: 'var(--t3)', marginTop: 2 }}>{sub}</div>}
    </div>
  );
}

export default function RecipeThisSite({ detail, editable = false, reload, onTab = null }) {
  const sc = useStockScope();
  const showToast = useStore((s) => s.showToast);
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };
  const recipe = useMemo(() => detail?.recipe || {}, [detail]);
  const version = detail?.row_version ?? recipe.row_version ?? null;
  const siteId = sc.oneSite?.id || null;
  const site = useSiteRecipes(siteId);
  const hoRows = useHeadOfficeTargets(sc.orgId);
  const yieldLive = usePortionsRule();
  const [costs, setCosts] = useState({ key: null, map: null, error: null });
  const [busy, setBusy] = useState(null);
  const [problem, setProblem] = useState(null);
  const [notYet, setNotYet] = useState(null);
  const [confirm, confirmDialog] = useConfirm();

  const costKey = JSON.stringify([recipe.id, version]);
  useEffect(() => {
    if (!recipe.id) return undefined;
    let live = true;
    stockApi.recipeCost(recipe.id, null, null).then((r) => {
      if (live) setCosts({ key: costKey, map: r.error ? null : new Map((r.data?.rows || []).map((row) => [row.location_id, row])), error: r.error || null });
    });
    return () => { live = false; };
  }, [recipe.id, costKey]);

  const ready = costs.key === costKey;
  const m = siteRowModel({ id: siteId, name: sc.siteName(siteId), currency: sc.oneSite?.currency || (sc.sites || [])[0]?.currency }, detail, ready ? costs.map : null, hoRows ? headOfficeGpTarget(hoRows, siteId) : null, yieldLive);
  const made = (recipe.kind || 'dish') !== 'dish';
  const can = editable && !recipe.archived_at;
  const suggested = useMemo(() => suggestFreeProduct(recipe, site.free), [recipe, site.free]);

  const run = async (key, call, okWords) => {
    setBusy(key);
    setProblem(null);
    const r = await call();
    setBusy(null);
    const refused = (r.data?.refused || [])[0]?.error;
    if (r.error || refused) {
      const ny = notYetWords(r.error);
      if (ny) setNotYet(ny); else setProblem(r.error?.message || refused);
    } else say(okWords);
    site.reload();
    await reload?.();
  };
  const turnOn = () => run('on', () => stockApi.setRecipeSites(recipe.id, [{ location_id: siteId, on: true }], version, 'produce'), `${recipe.name} is in use again.`);
  const link = (p) => {
    if (!p || p.id === m.menuItemId) return;
    run('product', () => stockApi.setRecipeSites(recipe.id, [{ location_id: siteId, menu_item_id: p.id }], version, 'produce'), `Sold as ${p.name}. Its sales take stock off through ${recipe.name}.`);
  };
  const unlink = async () => {
    if (!(await confirm({ title: `Take ${recipe.name} off ${m.menuItemName || 'its POS product'}?`, words: 'The recipe is kept. Sales of that product then take no stock and show under Recipe missing.', yes: 'Take it off', no: 'Go back', danger: true }))) return;
    run('product', () => unlinkMenuItem(m.menuItemId, siteId, { section: 'produce' }), `${recipe.name} is off ${m.menuItemName || 'its POS product'}.`);
  };
  const setHow = (how) => { if (how !== (m.how || 'batches')) run('how', () => stockApi.batchSetHow(recipe.id, siteId, how, version), `${recipe.name}: ${HOW_WORDS[how]}.`); };

  if (!m.on) {
    return (
      <div style={{ ...ui.card, display: 'grid', gap: 14, justifyItems: 'start' }}>
        <div style={{ fontSize: 17, color: 'var(--t1)' }}>{recipe.archived_at ? 'This recipe is archived. Press Restore at the top to use it again.' : 'This recipe is not in use. No sale takes stock through it.'}</div>
        {can && <Btn kind="primary" disabled={!!busy} onClick={turnOn}>{busy ? 'Saving…' : 'Use this recipe'}</Btn>}
        {problem && <Notice tone="bad">{problem}</Notice>}
      </div>
    );
  }
  const unit = site.itemOf(recipe.output_item_id)?.baseUnit || '';
  const none = <span style={{ color: 'var(--t3)', fontWeight: 400 }}>None yet</span>;
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: 12 }} data-testid="recipe-this-site">
      {confirmDialog}
      {recipe.archived_at && <Notice tone="warn">This recipe is archived. Press Restore at the top to use it again.</Notice>}
      {m.needsCheck && <Notice tone="warn" actions={[{ label: 'Check them', onClick: () => onTab?.('allergens') }]}>The ingredients changed, so the allergens need a check.</Notice>}
      {problem && <Notice tone="bad">{problem}</Notice>}

      <div style={ui.card}>
        <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <div style={{ flex: '1 1 320px', minWidth: 0 }}>
            <SellsAs site={site} value={m.menuItemId ? { id: m.menuItemId, name: m.menuItemName || 'A POS product' } : null} disabled={!can || !!busy} suggestedId={suggested} currency={m.currency}
              label={made ? 'Sold as (only if a POS product sells it)' : 'Sold as (POS product)'} onPick={link} />
          </div>
          {can && m.menuItemId && <Btn style={{ marginTop: 26 }} disabled={!!busy} onClick={unlink}>Take it off</Btn>}
        </div>
        {m.wholeBatchSale && <div style={{ fontSize: 16, color: 'var(--amber, #F5A623)', marginTop: 10 }}>{m.wholeBatchSale}</div>}
      </div>

      <div style={{ ...ui.card, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '18px 20px' }}>
        {(!made || m.menuItemId) && <Figure label="Sale price" value={m.salePrice != null ? money(m.salePrice, m.currency) : none} sub="From the menu" />}
        <Figure label={made && !m.menuItemId ? 'Batch cost' : 'Cost'} value={!ready ? '…' : m.cost != null ? costWords(m.cost, m.currency) : none}
          sub={costs.error && ready ? 'The cost could not be read.' : m.missing.length ? `${m.missing.length} ingredient${m.missing.length === 1 ? ' has' : 's have'} no cost` : null} />
        {(!made || m.menuItemId) && (
          <>
            <Figure label="GP" value={m.gpPct != null ? pctWords(m.gpPct) : none} colour={m.under ? 'var(--red)' : undefined} sub={m.under && m.priceForTarget != null ? `Sell at ${money(m.priceForTarget, m.currency)} to reach the target` : null} />
            <Figure label="Target GP" value={m.target != null ? pctWords(m.target) : none} sub={m.targetFromHeadOffice ? 'The standard target. Set its own on Details.' : null} />
            <Figure label="Sold, last 7 days" value={Number(m.sold7d || 0).toLocaleString('en-GB')} sub={m.sales7dNet != null ? `${money(m.sales7dNet, m.currency)} before tax` : null} />
          </>
        )}
        {made && <Figure label="In stock now" value={`${Math.round(Number(m.holds || 0) * 1000) / 1000} ${unit}`.trim()} />}
      </div>

      {made && recipe.output_item_id && (
        <div style={ui.card}>
          <div style={ui.label} id="recipe-how">How it is made</div>
          <div role="radiogroup" aria-labelledby="recipe-how" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 10 }}>
            {HOW_CHOICES.map((h) => {
              const on = (m.how || 'batches') === h.value;
              return (
                <button key={h.value} type="button" role="radio" aria-checked={on} disabled={!can || !!busy} onClick={() => setHow(h.value)}
                  style={{ textAlign: 'left', minHeight: 48, padding: '12px 16px', borderRadius: 12, fontFamily: 'inherit', cursor: can ? 'pointer' : 'default', color: 'var(--t1)', background: on ? 'var(--bg2)' : 'var(--bg1)', border: `${on ? 2 : 1}px solid ${on ? 'var(--acc)' : 'var(--bdr2)'}` }}>
                  <div style={{ fontSize: 17, fontWeight: 700 }}>{h.label}</div>
                  <div style={{ fontSize: 16, color: 'var(--t2)', marginTop: 2 }}>{HOW_HINTS[h.value]}</div>
                </button>
              );
            })}
          </div>
        </div>
      )}
      {made && !recipe.output_item_id && <div style={ui.card}><EmptyLine>Pick the made item it produces on Details first.</EmptyLine></div>}

      {notYet && (
        <Modal title={notYet.title} onClose={() => setNotYet(null)} width={480}
          footer={<><span style={{ flex: 1 }} /><Btn kind="primary" onClick={() => setNotYet(null)}>OK</Btn></>}>
          <div style={{ fontSize: 17, color: 'var(--t1)', lineHeight: 1.5 }}>{notYet.words}</div>
          <div style={{ ...ui.sub, marginTop: 8 }}>{notYet.note}</div>
        </Modal>
      )}
    </div>
  );
}

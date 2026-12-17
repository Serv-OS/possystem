// src/backoffice/sections/produce/RecipeCostStrip.jsx
//
// 5.12.318: what a recipe costs and makes at one site, worked out as it is typed (lib/stock/recipeLiveCost.js).
// The older one site Recipes screen had this and the company recipe page did not. Plate cost, food cost and
// GP for a dish (or a batch sold as a POS product), the batch cost and the cost of 1 unit for a batch or prep.

import { money } from '../../../lib/currency';
import { costViewWords, totalLabel, perYieldLabel, pctWords } from '../../../lib/stock/recipeRules';
import { stockTaxWords } from '../../../lib/stock/stockRegion';
import { uiSv as ui } from '../stock/stockUi';

function Figure({ label, value, colour }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: 15, color: 'var(--t2)' }}>{label}</div>
      <div style={{ fontSize: 22, fontWeight: 700, color: colour || 'var(--t1)', fontVariantNumeric: 'tabular-nums' }}>{value}</div>
    </div>
  );
}

export default function RecipeCostStrip({ recipe, costs, view = 'all', gross = null, net = null, target = null, currency = null }) {
  const cur = currency || undefined;
  const dish = (recipe?.kind || 'dish') === 'dish';
  const cash = (v) => (v == null ? 'None yet' : money(v, cur));
  const under = costs.gpPct != null && target != null && costs.gpPct < target;
  if (costs.error) return <div style={{ ...ui.card, ...ui.err }} data-testid="recipe-cost-strip">{costs.error}</div>;
  return (
    <div style={{ ...ui.card, display: 'grid', gap: 10 }} data-testid="recipe-cost-strip">
      <div style={{ display: 'flex', gap: '14px 32px', flexWrap: 'wrap' }}>
        {dish ? (
          <>
            <Figure label={`Plate cost (${costViewWords(view)})`} value={cash(costs.plate)} />
            {costs.portions !== 1 && <Figure label={`Cost of all ${Math.round(costs.portions * 1000) / 1000} portions`} value={cash(costs.total)} />}
          </>
        ) : (
          <>
            <Figure label={totalLabel(recipe)} value={cash(costs.total)} />
            <Figure label={perYieldLabel(recipe)} value={cash(costs.perYield)} />
          </>
        )}
        {costs.gpPct != null && (
          <>
            <Figure label="Food cost" value={pctWords(costs.foodPct)} />
            <Figure label="GP" value={money(costs.gp, cur)} />
            <Figure label={target != null ? `GP % (target ${pctWords(target)})` : 'GP %'} value={pctWords(costs.gpPct)} colour={under ? 'var(--red)' : 'var(--grn)'} />
          </>
        )}
      </div>
      {gross != null && <div style={{ fontSize: 16, color: 'var(--t2)' }}>Sells at {money(gross, cur)}{net != null && net < gross ? ` (${money(net, cur)} ${stockTaxWords(currency).exTax})` : ''}.</div>}
      {costs.left.length > 0 && <div style={{ fontSize: 16, color: 'var(--amber, #F5A623)' }}>Not counted yet: {costs.left.join(', ')}.</div>}
    </div>
  );
}

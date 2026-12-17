// src/backoffice/sections/reports/StockAllergens.jsx
//
// MULTI SITE STOCK, Drop 4a (contract 3.4, web-reports): Allergen matrix. Per site menu: every
// product and its allergens, may contain and diet tags. This report needs Drop 2's tables
// (menu_item_stock_facts), so in 4a it makes no call and says 'Comes with the recipes update'.
// Drop 2 replaces this body.

import { StockReportFrame, LaterTile, useOneSite } from './_stockKit';
import { LATER_WORDS } from '../../../lib/stock/reportView.js';

const TITLE = 'Allergen matrix';
const SUB = 'Per site menu: every product and its allergens, may contain and diet tags, from the supplier each site buys from. Print or export.';
const SUB_ONE = 'Every product on your menu and its allergens, may contain and diet tags, from the suppliers you buy from. Print or export.';   // 5.12.318

export default function StockAllergens({ onShare }) {
  const one = useOneSite();
  return (
    <StockReportFrame title={TITLE} sub={one ? SUB_ONE : SUB} meta={null} onShare={onShare}>
      <LaterTile words={LATER_WORDS.recipes} />
      <div style={{ fontSize:16, color: 'var(--t3)', marginTop: 10 }}>{one ? 'Allergens come from the supplier items you buy, with the recipes update.' : 'Allergens per site come from the supplier item each site buys, with the recipes update.'} Nothing is read here until then.</div>
    </StockReportFrame>
  );
}

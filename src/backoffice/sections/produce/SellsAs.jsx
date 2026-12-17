// src/backoffice/sections/produce/SellsAs.jsx
//
// 5.12.318: the POS product a recipe is sold as, at one site: type a few letters and press it. Only products
// with no recipe are listed (linking one that has a recipe would take it off that recipe), the suggested one
// first. Used by a new recipe and by the This site tab.

import { useCallback } from 'react';
import { money } from '../../../lib/currency';
import { sellsAsHint } from '../../../lib/stock/oneSiteRecipeTools';
import { Field } from '../stock/stockUi';
import { SearchPick } from './RecipeLinesEditor';

export default function SellsAs({ site, value = null, onPick, disabled = false, suggestedId = null, currency = null, label = 'POS product', allowClear = false }) {
  const { free } = site;
  const usable = site.ready && site.fresh && !site.error;   // a list that is not read yet would offer a product that has a recipe
  const search = useCallback(async (text) => {
    const q = text.toLowerCase();
    const rows = free.filter((p) => !q || p.name.toLowerCase().includes(q));
    return [...rows.filter((p) => p.id === suggestedId), ...rows.filter((p) => p.id !== suggestedId)]
      .map((p) => ({ id: p.id, name: p.name, hint: [p.id === suggestedId ? 'suggested' : '', p.price != null ? money(p.price, currency || undefined) : ''].filter(Boolean).join(' · ') }));
  }, [free, suggestedId, currency]);
  return (
    <Field label={label} hint={usable ? sellsAsHint(free.length) : site.error ? 'The menu could not be read. Reload the page to try again.' : 'Reading the menu…'} style={{ marginBottom: 0 }}>
      <SearchPick label={value?.name || ''} placeholder="Search POS products" search={search} disabled={disabled || !usable} allowClear={allowClear} clearWords="Not sold yet" onPick={onPick} />
    </Field>
  );
}

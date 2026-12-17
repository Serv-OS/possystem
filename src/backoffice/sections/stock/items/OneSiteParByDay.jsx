// stock/items/OneSiteParByDay.jsx: Par by day for a ONE SITE company (v5.12.299). The same sheet a
// multi site company opens from the item's Sites tab (ParByWeekdayPopover), on the Stock and price tab of the
// item page (and the Stock tab of the older one site screen): a par for each day of the week, or days of cover, with Suggest from the
// forecast. Read through stock_item_detail and saved through stock_save_item_site, the same two the
// multi site screen uses, so the Order pad reads one value whatever the number of sites.
//
// The sheet types in the unit the Stock tab counts in (packQty is how many base units one of it
// holds); the value is stored in base units, like the par beside it.

import { useState } from 'react';
import { stockApi } from '../../../../lib/stock/stockApi';
import ParByWeekdayPopover from './ParByWeekdayPopover';
import { siteRowOf } from '../../../../lib/stock/itemPageRules';

const btn = { minHeight: 48, padding: '0 16px', borderRadius: 10, border: '1px solid var(--bdr)', background: 'var(--bg2)', color: 'var(--t1)', fontSize: 16, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' };

export default function OneSiteParByDay({ item, locId, packQty = null, unit = '', showToast = null, isSet = false, onSaved = null }) {
  const [open, setOpen] = useState(null);   // { parByWeekday, coverDays } once read
  const [busy, setBusy] = useState(false);
  if (!item?.id || !locId) return null;
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* a toast never breaks a save */ } };
  const openSheet = async () => {
    setBusy(true);
    const r = await stockApi.itemDetail(item.id);
    setBusy(false);
    if (r.error) { say(r.error.message || 'Par by day could not be read. Try again.', 'error'); return; }
    const row = siteRowOf(r.data, locId);
    setOpen({ parByWeekday: row.par_by_weekday || null, coverDays: row.cover_days ?? null });
  };
  const save = async (patch) => {
    const r = await stockApi.saveItemSite(item.id, locId, patch);
    if (r.error) return { error: r.error };
    say('Par by day saved.');
    onSaved?.();
    return true;
  };
  const q = Number(packQty);
  return (
    <>
      <button type="button" style={btn} disabled={busy} onClick={openSheet} data-testid="one-site-par-by-day">{busy ? 'Opening…' : isSet ? 'Par by day: set' : 'Par by day'}</button>
      {open && (
        <ParByWeekdayPopover item={item}
          site={{ siteId: locId, name: '', parByWeekday: open.parByWeekday, coverDays: open.coverDays, countPack: Number.isFinite(q) && q > 0 && q !== 1 ? { qty_in_base: q } : null, unit }}
          onSave={save} onSuggest={() => stockApi.parSuggest(locId, item.id)} onClose={() => setOpen(null)} />
      )}
    </>
  );
}

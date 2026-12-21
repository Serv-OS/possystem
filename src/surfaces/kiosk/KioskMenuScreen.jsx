/**
 * KioskMenuScreen: README 2 menu for the new kiosk design.
 *
 *   header : back, the mode block (eat in with the table, or take away), the allergen chip
 *            (decision 11: replaces the old full width button), Cancel
 *   rail   : top level categories only, as design tiles (decision 19; photos or the brand
 *            colour block, decisions 2 and 3)
 *   items  : the tile's own items, then each sub category under its own heading
 *   order bar while the basket has items
 *
 * Every rule is in lib/kioskMenu.js; this file only draws and calls back.
 * Sizes are design px (the canvas scales them). No vw, vh or clamp.
 */
import { useMemo, useState } from 'react';
import { t, tf, tn } from '../../lib/i18n';
import { kcalNote } from '../../lib/menuStockFacts';
import { resolveItemPrice, variantFromPrice, variantChildren } from '../../lib/menuPricing';
import { railTileMode } from '../../lib/categoryPhoto';
import { kioskModeLabels } from '../../lib/kioskFlow';
import { categoryLabel, useMenuText } from '../../lib/menuText';
import {
  kioskRailRoots, kioskActiveRoot, kioskMenuSections, kioskSectionItemCount, kioskAddMode,
  kioskAvailableSizes, kioskLowStock, kioskCardButton,
} from '../../lib/kioskMenu';
import { isUnsafe, kioskShowsAllergens } from '../../lib/kioskAllergens';
import KioskAskStaffAllergens from './KioskAskStaffAllergens';   // 5.12.337
import { KioskBackButton, KioskCancelPill } from './KioskChrome';
import { WarningIcon } from './KioskIcons';
import KioskCategoryTile from './KioskCategoryTile';
import KioskItemCard from './KioskItemCard';
import KioskOrderBar from './KioskOrderBar';
import { isSoldAs } from '../../lib/soldAs';

/**
 * The hero banner at the top of the menu (v5.8.77): the venue's Menu screen banner, the same shape
 * as the old kiosk's (5 by 2, full width of the items, rounded). An image that fails to load is
 * hidden, remembering WHICH url failed, so a new banner gets its own try.
 */
function KioskMenuBanner({ banner }) {
  const url = banner && typeof banner.imageUrl === 'string' ? banner.imageUrl.trim() : '';
  const [failedUrl, setFailedUrl] = useState(null);
  if (!url || failedUrl === url) return null;
  return (
    <div style={{ width: '100%', aspectRatio: '5 / 2', borderRadius: 26, overflow: 'hidden', marginBottom: 26, background: 'var(--k2Neutral)' }}>
      <img
        src={url}
        alt={banner.label || ''}
        draggable={false}
        onError={() => setFailedUrl(url)}
        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
      />
    </div>
  );
}

export default function KioskMenuScreen({
  engine, primary, instructionDefs, groupRules,
  onBack, onCancel, onOpenAllergens, onOpenItem, onQuickAdd, onOpenBasket, onReview,
}) {
  const {
    visibleCategories, railCategories, activeMenuId, eightySixIds, dailyCounts,
    orderType, tableNumber, selectedCategoryId, setSelectedCategoryId, allergenFilter,
    cartItemCount, subtotal, categoryPhotos, categoryPhotoOrigin, menuBanner,
  } = engine;

  // 5.12.115 (lib/soldAs.js): a product not sold on the order type the customer picked (eat in or
  // take away) is not on the kiosk for this order. `allItems` keeps every row for look ups.
  const allItems = engine.items;
  const items = useMemo(() => (allItems || []).filter(i => isSoldAs(i, orderType, allItems)), [allItems, orderType]);
  const roots = useMemo(() => kioskRailRoots(visibleCategories, items), [visibleCategories, items]);
  // Only the venue's top level categories decide photo or text tiles, so photos on sub
  // categories never switch the rail to photo tiles with every slot blank.
  const tileMode = useMemo(
    () => railTileMode(categoryPhotos, kioskRailRoots(railCategories), categoryPhotoOrigin),
    [categoryPhotos, railCategories, categoryPhotoOrigin],
  );
  const rootId = kioskActiveRoot(roots, visibleCategories, selectedCategoryId);
  const root = roots.find(r => r.id === rootId) || null;
  const sections = useMemo(
    () => kioskMenuSections({ rootId, visibleCategories, items }),
    [rootId, visibleCategories, items],
  );
  const count = kioskSectionItemCount(sections);

  useMenuText();   // venue text in the customer's language
  const labels = kioskModeLabels({ orderType, tableNumber, counterLabel: engine.counterPicked ? engine.counterCollect?.label : null });
  const marked = allergenFilter instanceof Set ? allergenFilter.size : 0;
  const addCtx = { items, eightySixIds, dailyCounts, allergenFilter, instructionDefs, groupRules };

  return (
    <div style={{ position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '26px 28px', background: '#FFFFFF', borderBottom: '1px solid rgba(0,0,0,.07)', flex: 'none' }}>
        <KioskBackButton onClick={onBack} />
        <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
          <div style={{ fontSize: 26, fontWeight: 800, color: 'var(--k2Ink)' }}>{labels.title || t(labels.titleKey)}</div>
          <div style={{ fontSize: 17, color: 'var(--k2InkSubtle)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{tf(labels.subKey, labels.vars)}</div>
        </div>
        <div style={{ flex: 1 }} />
        {kioskShowsAllergens(engine.profile) ? (
        <button
          type="button"
          onClick={onOpenAllergens}
          style={{
            display: 'flex', alignItems: 'center', gap: 10, borderRadius: 999, padding: '16px 24px', fontSize: 20, fontWeight: 700,
            border: `2px solid ${marked ? 'var(--k2PrimaryLine)' : 'var(--k2WarnBorder)'}`,
            background: marked ? 'var(--k2PrimaryTint)' : 'var(--k2WarnFill)',
            color: marked ? 'var(--k2PrimaryInk)' : 'var(--k2WarnInk)', cursor: 'pointer', flex: 'none', minHeight: 64,
          }}
        >
          <WarningIcon size={24} />
          <span>{marked ? tn('k2.menu.allergensMarked', marked) : t('k2.menu.allergens')}</span>
        </button>
        ) : (
          <KioskAskStaffAllergens style={{ fontSize: 20, color: 'var(--k2Ink)', maxWidth: 380, textAlign: 'right', flex: 'none' }} />
        )}
        <KioskCancelPill onClick={onCancel} />
      </div>
      {/* v5.11.93 (multi site stock Drop 2): the 2,000 kcal line once, where the venue shows calories. */}
      {engine.showCalories === true ? (
        <div style={{ padding: '10px 28px 0', fontSize: 17, color: 'var(--k2InkSubtle)', flex: 'none' }}>{kcalNote(t) /* 5.12.57: FDA line at a US venue */}</div>
      ) : null}

      {roots.length === 0 ? (
        <div style={{ flex: 1, display: 'grid', placeItems: 'center', padding: 56, textAlign: 'center', fontSize: 30, fontWeight: 700, color: 'var(--k2InkMuted)' }}>
          {t('k2.menu.noCategories')}
        </div>
      ) : (
        <div style={{ flex: 1, display: 'flex', minHeight: 0 }}>
          <div style={{ width: 286, flex: 'none', overflowY: 'auto', padding: '22px 18px 220px', display: 'flex', flexDirection: 'column', gap: 14, borderRight: '1px solid rgba(0,0,0,.07)' }}>
            {roots.map(c => (
              <KioskCategoryTile
                key={c.id}
                look="design"
                cat={c}
                active={c.id === rootId}
                mode={tileMode}
                brandColor={primary}
                photoOrigin={categoryPhotoOrigin}
                onSelect={() => setSelectedCategoryId(c.id)}
              />
            ))}
          </div>

          {/* keyed on the tile, so a new category starts scrolled to the top */}
          <div key={rootId || 'none'} style={{ flex: 1, minWidth: 0, overflowY: 'auto', padding: '26px 28px 220px' }}>
            <KioskMenuBanner banner={menuBanner} />
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 14, marginBottom: 22, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 40, fontWeight: 800, color: 'var(--k2Ink)', lineHeight: 1.1 }}>{root ? categoryLabel(root) : ''}</div>
              <div style={{ fontSize: 19, color: 'var(--k2InkSubtle)' }}>{tn('k2.items', count)}</div>
            </div>
            {sections.length === 0 ? (
              <div style={{ padding: '60px 0', textAlign: 'center', fontSize: 24, color: 'var(--k2InkSubtle)' }}>{t('k2.menu.empty')}</div>
            ) : sections.map((sec, si) => (
              <div key={sec.category.id}>
                {sec.heading ? (
                  <div style={{ fontSize: 30, fontWeight: 800, color: 'var(--k2Ink)', margin: si === 0 ? '0 0 16px' : '34px 0 16px' }}>{categoryLabel(sec.category)}</div>
                ) : null}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 22 }}>
                  {sec.items.map(it => {
                    const addMode = kioskAddMode(it, addCtx);
                    const button = kioskCardButton(addMode, addMode.reason === 'unsafe' ? kioskAddMode(it, { ...addCtx, allergenFilter: null }) : null);
                    const sizes = addMode.reason === 'sizes' ? kioskAvailableSizes(it, items, eightySixIds, dailyCounts) : null;
                    return (
                      <KioskItemCard
                        key={it.id}
                        item={it}
                        addMode={addMode}
                        button={button}
                        price={resolveItemPrice(it, orderType, activeMenuId)}
                        fromPrice={sizes ? variantFromPrice(it, sizes, orderType, activeMenuId) : null}
                        unsafe={isUnsafe(it, allergenFilter, variantChildren(it, items))}
                        avoid={allergenFilter}
                        lowStock={kioskLowStock(it, dailyCounts)}
                        primary={primary}
                        onOpen={() => onOpenItem(it)}
                        onQuickAdd={() => onQuickAdd(it)}
                      />
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {cartItemCount > 0 ? (
        <KioskOrderBar cartItemCount={cartItemCount} subtotal={subtotal} onOpenBasket={onOpenBasket} onReview={onReview} />
      ) : null}
    </div>
  );
}

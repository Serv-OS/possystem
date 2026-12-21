/**
 * 5.12.337 (Peter 21 Dec 2026: "Be able to turn allergens off at kiosks" ... "show the ask staff
 * line"): when a kiosk has allergens switched off (device_profiles.kiosk_show_allergens = false),
 * the allergen button's place in the menu header shows "Ask a member of staff about allergens".
 * UK and Irish food law needs allergen information on offer; a written line pointing to staff
 * meets it. A US kiosk shows nothing. Used by both kiosk designs.
 */
import { useContext } from 'react';
import { AllergenDisplayContext } from '../../components/AllergenChips.js';
import { activeCountry } from '../../lib/regionPack';
import { kioskAskStaffAboutAllergens } from '../../lib/kioskAllergens';
import { t } from '../../lib/i18n';

export default function KioskAskStaffAllergens({ style = null }) {
  const shown = useContext(AllergenDisplayContext) !== false;
  if (!kioskAskStaffAboutAllergens({ kiosk_show_allergens: shown }, activeCountry())) return null;
  return (
    <div role="note" style={{ fontWeight: 700, lineHeight: 1.3, ...(style || {}) }}>
      {t('k2.menu.askStaffAllergens')}
    </div>
  );
}

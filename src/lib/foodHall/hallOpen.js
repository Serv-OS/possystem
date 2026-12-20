// src/lib/foodHall/hallOpen.js
// FOOD HALL release 1: is a venue open now? A closed venue's menu can be looked at but not
// ordered from (OnlineSurface closedInfo, browse only), and the checkout checks again just
// before the card form opens. Uses the venue's own opening hours, as its own ordering link does.

import { isOpenNow, nextOpensAt } from '../openingHours.js';

/** null when open; else { reopenAt, canOrderAhead: false } for OnlineSurface. */
export function venueOpenInfo(row, now = new Date()) {
  const tz = row?.timezone || 'Europe/London';
  if (isOpenNow(row?.opening_hours, tz, now).open) return null;
  return { reopenAt: nextOpensAt(row?.opening_hours, tz, now), canOrderAhead: false };
}

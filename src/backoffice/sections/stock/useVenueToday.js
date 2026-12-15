/**
 * The venue's calendar day ('YYYY-MM-DD') of a site, in that site's own timezone (never the device
 * clock: the venue clock invariant). Used where a stock screen says whether a date has passed (an
 * agreed price that has ended). Until the site's timezone is read, the London day (ymdInZone's default).
 */
import { useEffect, useState } from 'react';
import { getLocationConfig } from '../../../lib/locationTime';
import { ymdInZone } from '../../../lib/venueDate';

export function useVenueToday(siteId = null) {
  const [tz, setTz] = useState(null);
  useEffect(() => {
    if (!siteId) return undefined;
    let live = true;
    getLocationConfig(siteId).then((c) => { if (live) setTz(c?.timezone || null); }).catch(() => {});
    return () => { live = false; };
  }, [siteId]);
  return ymdInZone(new Date(), tz);
}

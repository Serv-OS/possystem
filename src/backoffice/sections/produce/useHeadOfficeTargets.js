// src/backoffice/sections/produce/useHeadOfficeTargets.js
//
// 5.12.204: the company's Head office targets (Head office, Targets), read once for a Recipes screen.
// A recipe with no Target GP of its own is judged against the Head office target, the same rule the
// Multi site menu took in 5.12.203 (lib/hq/targets.js headOfficeGpTarget). Returns the rows once read
// (an empty list when nothing is set: the built in default stands), or null while reading and when
// the read failed: then a recipe with no target says None, never a made up figure.

import { useEffect, useState } from 'react';
import { fetchTargets } from '../../../lib/hq/data';

export function useHeadOfficeTargets(orgId) {
  const [state, setState] = useState({ orgId: null, rows: null });
  useEffect(() => {
    if (!orgId) return undefined;
    let live = true;
    const done = (rows) => { if (live) setState({ orgId, rows }); };
    fetchTargets(orgId).then((r) => done(r && !r.error && Array.isArray(r.data) ? r.data : null), () => done(null));
    return () => { live = false; };
  }, [orgId]);
  return state.orgId === orgId ? state.rows : null;
}

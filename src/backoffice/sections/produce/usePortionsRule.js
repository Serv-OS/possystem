// src/backoffice/sections/produce/usePortionsRule.js
//
// 5.12.304: true once this database divides a sale by the portions a recipe makes (20270129a has run).
// A screen that shows a plate cost or the "Portions this recipe makes" box reads it, so it re-renders
// when the answer comes in. The rule and the one question to the database are in
// src/lib/stock/portionsRule.js; until the answer is in, the old rule holds (a sale takes every line).
// askPortionsRule waits for the answer (the import does, before it reads a file's recipes).
// 5.12.304 (review): a screen asks when it opens and again every 5 minutes while it stays open, and an
// answer older than that is asked again (PORTIONS_ASK_AGAIN_MS), so an open tab follows a rollback of
// 20270129a in place of keeping the new rule until the page is reloaded.

import { useEffect, useSyncExternalStore } from 'react';
import { supabase } from '../../../lib/supabase';
import { portionsRuleLive, onPortionsRule, checkPortionsRule, PORTIONS_ASK_AGAIN_MS } from '../../../lib/stock/portionsRule';

/** Ask the database (once for every screen) and wait for the answer: true once it divides a sale. */
export function askPortionsRule() {
  return checkPortionsRule(supabase).catch(() => portionsRuleLive());
}

export default function usePortionsRule() {
  const live = useSyncExternalStore(onPortionsRule, portionsRuleLive, portionsRuleLive);
  useEffect(() => { checkPortionsRule(supabase); }, []);
  useEffect(() => {
    const t = setInterval(() => { checkPortionsRule(supabase); }, PORTIONS_ASK_AGAIN_MS);
    return () => clearInterval(t);
  }, []);
  return live;
}

/**
 * The import a page follows, kept while Back Office is open (lib/stock/importTracker.js), so the strip
 * and every note come back when the manager opens an item, changes tab or goes to another section and
 * returns. place: 'items' (Stock items) or 'supplier:<id>' (that supplier's Items tab). Answers
 * { bgImport, startBgImport, endBgImport, firstFinish }:
 *   bgImport       { queueId, jobId, fileName, agreedRows } or null
 *   startBgImport  ImportModal's onStarted
 *   endBgImport    OK on the strip: forget it
 *   firstFinish    (queueId) true the first time the import is said to have finished (the toast, once)
 */
import { useCallback, useSyncExternalStore } from 'react';
import { useStockScope } from '../../../StockScope';
import { importPlace, keepImport, readImport, dropImport, firstFinish as firstTime, subscribeImports } from '../../../../lib/stock/importTracker';

export function useKeptImport(place) {
  const sc = useStockScope();
  const key = importPlace(sc.userId, sc.orgId, place);
  const read = useCallback(() => readImport(key), [key]);
  const bgImport = useSyncExternalStore(subscribeImports, read, read);
  const startBgImport = useCallback((v) => keepImport(key, v), [key]);
  const endBgImport = useCallback(() => dropImport(key), [key]);
  const firstFinish = useCallback((queueId) => firstTime(key, queueId), [key]);
  return { bgImport, startBgImport, endBgImport, firstFinish };
}

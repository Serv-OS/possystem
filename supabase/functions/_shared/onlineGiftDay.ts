// supabase/functions/_shared/onlineGiftDay.ts
//
// 5.12.231 (Peter, 7 Dec 2026: "we defo need a balance for gift cards in the accountancy
// system"). The gift cards sold ONLINE on one business day at one site, read from the Platform
// database, for the daily QuickBooks entry (qbo-sales) and the daily Xero invoice (xero-sales).
// They post to the same Gift cards liability account as gift cards sold on the POS:
//   CREDIT gift cards (the full card value), DEBIT promotions (the promo discount),
//   DEBIT card clearing (the money the customer paid online).
// A read that fails THROWS: a day is never posted on gift card sales it could not read.

import { onlineGiftDay, ONLINE_GIFT_POST_FROM } from './giftPromo.js';
import { venueSite } from './accountingData.ts';

const isMissingColumn = (msg: unknown) => /does not exist|42703|PGRST204|Could not find the/i.test(String(msg ?? ''));

export async function loadOnlineGiftDay(platform: any, opsLocationId: string, date: string, day: { fromMs: number; toMs: number }, platformId: string | null = null) {
  if (!date || date < ONLINE_GIFT_POST_FROM || !day?.fromMs || !day?.toMs) return null;
  let pid = platformId;
  if (!pid) {
    try { pid = (await venueSite(platform, opsLocationId)).platformId; }
    catch (e) { throw new Error(`Could not read the gift cards sold online: ${(e as Error)?.message || String(e)}`); }
  }
  const ids = [...new Set([opsLocationId, pid].filter(Boolean))];
  const from = new Date(day.fromMs).toISOString(), to = new Date(day.toMs).toISOString();
  const read = (cols: string) => platform.from('gift_card_purchases').select(cols).in('location_id', ids)
    .eq('status', 'fulfilled').gte('fulfilled_at', from).lt('fulfilled_at', to).limit(5000);
  let { data, error } = await read('amount_minor, charge_minor, promo_code, location_id, status, fulfilled_at');
  if (error && isMissingColumn(error.message)) ({ data, error } = await read('amount_minor, location_id, status, fulfilled_at'));
  if (error) throw new Error(`Could not read the gift cards sold online: ${error.message}`);
  return onlineGiftDay(data || [], day.fromMs, day.toMs);
}

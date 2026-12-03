// 5.12.212 (Peter, 3 Dec 2026: "make sure texts come from a US number too", "only for US accounts"):
// the one place an edge function picks the number a text goes out from. A US venue sends from the
// US number (secret TWILIO_FROM_NUMBER_US), every other venue from the UK number
// (TWILIO_FROM_NUMBER) exactly as before. The rule itself is smsFromFor in regionPack.js (tested).
import { smsFromFor } from './regionPack.js';

export const SMS_FROM_UK = Deno.env.get('TWILIO_FROM_NUMBER') ?? '';
export const SMS_FROM_US = Deno.env.get('TWILIO_FROM_NUMBER_US') ?? '';

/** The venue's currency from the Ops locations row ('USD' | 'GBP' | ...), or null when unread. */
export async function opsVenueCurrency(opsAdmin: any, locationId: string | null | undefined): Promise<string | null> {
  if (!opsAdmin || !locationId) return null;
  try {
    const { data } = await opsAdmin.from('locations').select('currency').eq('id', locationId).maybeSingle();
    return data?.currency ? String(data.currency).toUpperCase() : null;
  } catch { return null; }
}

/** The From number for a text from this venue to this number. venue: a currency, or a row. */
export function smsFrom(venue: unknown, to: string): string {
  return smsFromFor({ venue: (venue as any) ?? null, to, ukFrom: SMS_FROM_UK, usFrom: SMS_FROM_US });
}

/** Read the venue's currency, then pick its From number. */
export async function smsFromForLocation(opsAdmin: any, locationId: string | null | undefined, to: string): Promise<string> {
  return smsFrom(await opsVenueCurrency(opsAdmin, locationId), to);
}

/** A company's currency when all its venues share one (Ops locations.org_id), else null. */
export async function opsOrgCurrency(opsAdmin: any, orgId: string | null | undefined): Promise<string | null> {
  if (!opsAdmin || !orgId) return null;
  try {
    const { data } = await opsAdmin.from('locations').select('currency').eq('org_id', orgId);
    const set = new Set((data ?? []).map((r: any) => String(r.currency || '').toUpperCase()).filter(Boolean));
    return set.size === 1 ? [...set][0] as string : null;
  } catch { return null; }
}

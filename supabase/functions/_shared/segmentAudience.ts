// supabase/functions/_shared/segmentAudience.ts (6 Nov 2026, marketing v3)
//
// ONE way to turn a segment definition into customer ids, shared by marketing-segments (count,
// preview, resolve), the campaign engine, the workflow engine and manual enrolment. Two steps:
//   1. Loyalty rules (points_balance, stamps_to_go, tier, loyalty_member ...) live on the Platform
//      database, which the Ops resolver cannot see. Each one is decided here per member from the
//      same rows the loyalty portal reads, and replaced in the definition by a customer_id list.
//      A definition with no loyalty rule is passed through untouched (no Platform read).
//   2. marketing_resolve_segment on Ops does the rest (groups to three levels, item rules, RFM),
//      paged in a fixed order past the API's 1,000 row cap.
import { collectLoyaltyRules, expandLoyaltyRules, loyaltyRuleMatches } from './loyaltyMerge.js';
import { loyaltyValuesFor } from './loyaltyMergeRead.ts';
import { collectHandPicked, expandHandPicked, onlyHandPicked, narrowToCustomer, depthOf, offerSegmentProblem } from './segmentMembers.js';

/** A segment's hand picked customer ids (segment_members, migration 20270117a), this org's only. */
export async function handPickedIds(sb: any, orgId: string, segmentId: string): Promise<string[]> {
  const out: string[] = [];
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.from('segment_members').select('customer_id')
      .eq('org_id', orgId).eq('segment_id', segmentId).order('customer_id', { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw new Error(`hand picked list: ${error.message}`);
    const rows = data ?? [];
    for (const r of rows as any[]) out.push(r.customer_id);
    if (rows.length < PAGE) break;
  }
  return out;
}

/** The definition with its hand picked and loyalty rules decided (customer id lists). Safe on a definition without any. */
export async function expandAudience(sb: any, orgId: string, def0: any): Promise<any> {
  if (!def0 || typeof def0 !== 'object') return def0;
  // 5.12.271: "is on this segment's hand picked list" first (no Platform read needed).
  let def = def0;
  const picked = collectHandPicked(def0);
  if (picked.length) {
    const lists = new Map<string, string[]>();
    for (const seg of picked) lists.set(seg, await handPickedIds(sb, orgId, seg));
    def = expandHandPicked(def0, (seg: string) => lists.get(seg) || []);
  }
  const loyaltyRules = collectLoyaltyRules(def);
  if (!loyaltyRules.length) return def;
  const { values, members } = await loyaltyValuesFor(sb, orgId, null);
  return expandLoyaltyRules(def, (rule: any) => {
    if (String(rule.field) === 'loyalty_member') {
      const ids = [...members];
      return String(rule.op || '').toLowerCase() === 'is_false' ? { ids, negate: true } : { ids };
    }
    const ids: string[] = [];
    for (const [id, v] of values) if (loyaltyRuleMatches(rule, v, true)) ids.push(id);
    return { ids };
  });
}

/** Every customer id the definition matches, in customer_id order. */
export async function resolveAudience(sb: any, orgId: string, def: any, limit?: number | null): Promise<string[]> {
  if (!def) return [];
  const expanded = await expandAudience(sb, orgId, def);
  const PAGE = 1000;
  const out: string[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb.rpc('marketing_resolve_segment', { p_org: orgId, p_def: expanded, p_limit: limit ?? null })
      .order('customer_id', { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw new Error(`resolve: ${error.message}`);
    const rows = data ?? [];
    for (const r of rows as any[]) out.push(r.customer_id);
    if (rows.length < PAGE) break;
    if (limit && out.length >= limit) break;
  }
  return limit ? out.slice(0, limit) : out;
}

/**
 * 5.12.271: is this ONE customer in the segment right now? Used at checkout by an offer that is
 * given automatically to a segment (promo-redeem), so it must never say yes by mistake:
 *   - the segment must be this org's and active, the customer this org's and not deleted;
 *   - a segment that is only its hand picked list is one row read;
 *   - any other is the same resolver the campaigns use, narrowed to the one customer. A definition
 *     too deep to narrow (the resolver ignores a fourth level, which would then match everyone)
 *     is resolved in full and the customer looked for in the answer.
 * Any error is a "no".
 */
export async function customerInSegment(sb: any, orgId: string, segmentId: string, customerId: string): Promise<boolean> {
  try {
    if (!orgId || !segmentId || !customerId) return false;
    // 5.12.275: the segment and the customer are read at the same time (was one after the other).
    const [{ data: seg }, { data: cust }] = await Promise.all([
      sb.from('segments').select('id, org_id, active, definition').eq('id', segmentId).eq('org_id', orgId).maybeSingle(),
      sb.from('customers').select('id').eq('id', customerId).eq('org_id', orgId).is('deleted_at', null).maybeSingle(),
    ]);
    if (!seg || seg.active === false) return false;
    if (!cust) return false;
    const def = seg.definition || { match: 'all', rules: [] };
    // An empty segment, or one with a rule the resolver would ignore, is nobody here, never everybody.
    if (offerSegmentProblem(def)) return false;
    if (onlyHandPicked(def, segmentId)) {
      const { data: row } = await sb.from('segment_members').select('customer_id').eq('org_id', orgId).eq('segment_id', segmentId).eq('customer_id', customerId).maybeSingle();
      return !!row;
    }
    const want = String(customerId).toLowerCase();
    if ((def.match || 'all') === 'any' && depthOf(def) >= 3) {
      return (await resolveAudience(sb, orgId, def, null)).some((id) => String(id).toLowerCase() === want);
    }
    const ids = await resolveAudience(sb, orgId, narrowToCustomer(def, customerId), 5);
    return ids.some((id) => String(id).toLowerCase() === want);
  } catch (e) {
    console.error('[segment] customerInSegment failed:', (e as Error)?.message || e);
    return false;
  }
}

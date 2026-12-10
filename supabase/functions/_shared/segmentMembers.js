// supabase/functions/_shared/segmentMembers.js (5.12.271)
//
// HAND PICKED PEOPLE in a segment (Peter, 10 Dec 2026: "a way to add someone to a list and that
// then = a discount ... use segments"). A segment rule can say "is on this segment's hand picked
// list". The list lives in segment_members (migration 20270117a); the rule on the wire is
//   { field: 'hand_picked', op: 'is_true' | 'is_false', value: { segment: '<segment id>' } }
// The Ops resolver does not know that field, so (like the loyalty rules) it is replaced by a
// customer_id list before the resolver runs. PURE: no imports; tests in src/lib/segmentMembers.test.js.

export const HAND_PICKED = 'hand_picked';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isHandPickedRule(rule) {
  return !!rule && typeof rule === 'object' && !Array.isArray(rule.rules) && String(rule.field || '') === HAND_PICKED;
}

/** The segment id a hand picked rule points at, or null when it is not a real id. */
export function handPickedSegment(rule) {
  const id = String(rule?.value?.segment ?? rule?.value ?? '').trim();
  return UUID.test(id) ? id.toLowerCase() : null;
}

/** Every segment id named by a hand picked rule in the definition (groups to any depth), once each. */
export function collectHandPicked(def, out = new Set()) {
  if (!def || typeof def !== 'object') return [...out];
  for (const r of Array.isArray(def.rules) ? def.rules : []) {
    if (r && Array.isArray(r.rules)) collectHandPicked(r, out);
    else if (isHandPickedRule(r)) { const id = handPickedSegment(r); if (id) out.add(id); }
  }
  return [...out];
}

/**
 * The same definition with every hand picked rule replaced by a customer_id list.
 * `idsFor(segmentId)` returns that segment's hand picked customer ids. A rule with no real
 * segment id matches nobody ('is on the list') or everybody ('is not on the list').
 */
export function expandHandPicked(def, idsFor) {
  if (!def || typeof def !== 'object') return def;
  const rules = (Array.isArray(def.rules) ? def.rules : []).map((r) => {
    if (r && Array.isArray(r.rules)) return expandHandPicked(r, idsFor);
    if (!isHandPickedRule(r)) return r;
    const seg = handPickedSegment(r);
    const ids = seg ? (idsFor(seg) || []) : [];
    return { field: 'customer_id', op: String(r.op || '').toLowerCase() === 'is_false' ? 'not_in' : 'in', value: ids };
  });
  return { ...def, rules };
}

/** True when the definition is nothing but "on this segment's hand picked list" (the fast path). */
export function onlyHandPicked(def, segmentId) {
  const rules = Array.isArray(def?.rules) ? def.rules : [];
  if (rules.length !== 1 || !isHandPickedRule(rules[0])) return false;
  if (String(rules[0].op || '').toLowerCase() === 'is_false') return false;
  return handPickedSegment(rules[0]) === String(segmentId || '').toLowerCase();
}

/**
 * The definition narrowed to ONE customer, for "is this person in the segment?". A match all
 * definition takes one more rule (no extra level: the resolver reads three levels at most); a
 * match any definition is wrapped.
 */
export function narrowToCustomer(def, customerId) {
  const one = { field: 'customer_id', op: 'eq', value: String(customerId) };
  const rules = Array.isArray(def?.rules) ? def.rules : [];
  if ((def?.match || 'all') !== 'any') return { match: 'all', rules: [...rules, one] };
  return { match: 'all', rules: [{ match: 'any', rules }, one] };
}

/** How deep the definition's groups go (a flat definition is 1). */
export function depthOf(def) {
  const rules = Array.isArray(def?.rules) ? def.rules : [];
  return 1 + Math.max(0, ...rules.map((r) => (r && Array.isArray(r.rules) ? depthOf(r) : 0)));
}

// The resolver IGNORES a rule it does not know (a group of nothing but ignored rules matches
// everyone). That is harmless for a mailing; for an automatic discount it would hand the offer to
// every customer. So a segment may drive an offer only when every rule in it is one of these, with
// an operator the resolver knows, no more than three levels deep. Anything else: the offer is not
// given (never "given to all"). Fields: _mkt_segment_clause (20261127a) plus the loyalty rules
// (loyaltyMerge.js) plus hand picked.
export const OFFER_SAFE_FIELDS = Object.freeze([
  'visit_count', 'lifetime_revenue', 'days_since_visit', 'signed_up_days', 'birthday_in_days', 'marketing_opt_in',
  'has_email', 'has_phone', 'is_local', 'source', 'never_visited', 'has_birthday', 'customer_id',
  'ordered_item', 'ordered_category', 'venue', 'home_venue',
  'points_balance', 'points_to_next_reward', 'stamps_earned', 'stamps_to_go', 'rewards_ready', 'loyalty_member', 'tier',
  HAND_PICKED,
]);
const SAFE_OPS = ['eq', 'neq', 'gt', 'gte', 'lt', 'lte', 'contains', 'is_true', 'is_false', 'is_null', 'not_null', 'in', 'not_in'];

/** Why this definition may NOT drive an automatic offer, in plain words; null when it may. */
export function offerSegmentProblem(def) {
  const rules = Array.isArray(def?.rules) ? def.rules : null;
  if (!rules || !rules.length) return 'The segment has no conditions, so it would be everybody.';
  if (depthOf(def) > 3) return 'The segment has groups more than three levels deep.';
  const walk = (g) => {
    for (const r of g.rules || []) {
      if (r && Array.isArray(r.rules)) {
        if (!r.rules.length) return 'The segment has an empty group.';
        const p = walk(r); if (p) return p;
        continue;
      }
      if (!r || typeof r !== 'object') return 'The segment has a condition that cannot be read.';
      if (!OFFER_SAFE_FIELDS.includes(String(r.field || ''))) return `The segment has a condition offers cannot check (${String(r.field || 'unknown')}).`;
      if (!SAFE_OPS.includes(String(r.op || 'eq').toLowerCase())) return 'The segment has a condition that cannot be read.';
      if (isHandPickedRule(r) && !handPickedSegment(r)) return 'The hand picked list in the segment is not set up.';
    }
    return null;
  };
  return walk(def);
}

// src/lib/segmentMembers.test.js (5.12.270): hand picked people in a segment, and the rule that a
// segment may drive an automatic offer only when it can never turn into "everybody".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isHandPickedRule, handPickedSegment, collectHandPicked, expandHandPicked, onlyHandPicked,
  narrowToCustomer, depthOf, offerSegmentProblem,
} from '../../supabase/functions/_shared/segmentMembers.js';

const SEG = '11111111-2222-3333-4444-555555555555';
const OTHER = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const CUST = '99999999-8888-7777-6666-555555555555';
const picked = (seg = SEG, op = 'is_true') => ({ field: 'hand_picked', op, value: { segment: seg } });

test('a hand picked rule is recognised and names its segment', () => {
  assert.equal(isHandPickedRule(picked()), true);
  assert.equal(isHandPickedRule({ field: 'visit_count', op: 'gte', value: 3 }), false);
  assert.equal(isHandPickedRule({ match: 'all', rules: [picked()] }), false);
  assert.equal(handPickedSegment(picked()), SEG);
  assert.equal(handPickedSegment(picked(SEG.toUpperCase())), SEG);
  assert.equal(handPickedSegment({ field: 'hand_picked', op: 'is_true', value: { segment: 'not an id' } }), null);
  assert.equal(handPickedSegment({ field: 'hand_picked', op: 'is_true' }), null);
});

test('every hand picked segment in a definition is collected once, at any depth', () => {
  const def = { match: 'any', rules: [picked(), { match: 'all', rules: [picked(OTHER), picked()] }, { field: 'visit_count', op: 'gte', value: 5 }] };
  assert.deepEqual(collectHandPicked(def).sort(), [SEG, OTHER].sort());
  assert.deepEqual(collectHandPicked({ match: 'all', rules: [] }), []);
  assert.deepEqual(collectHandPicked(null), []);
});

test('a hand picked rule becomes a customer id list; the other rules are left alone', () => {
  const def = { match: 'any', rules: [picked(), { field: 'visit_count', op: 'gte', value: 5 }, { match: 'all', rules: [picked(OTHER, 'is_false')] }] };
  const out = expandHandPicked(def, (seg) => (seg === SEG ? ['a', 'b'] : ['c']));
  assert.deepEqual(out.rules[0], { field: 'customer_id', op: 'in', value: ['a', 'b'] });
  assert.deepEqual(out.rules[1], { field: 'visit_count', op: 'gte', value: 5 });
  assert.deepEqual(out.rules[2].rules[0], { field: 'customer_id', op: 'not_in', value: ['c'] });
  assert.equal(def.rules[0].field, 'hand_picked');   // the saved definition is not changed
});

test('an empty list, or a rule with no real segment, matches nobody', () => {
  assert.deepEqual(expandHandPicked({ match: 'all', rules: [picked()] }, () => []).rules[0], { field: 'customer_id', op: 'in', value: [] });
  const bad = { match: 'all', rules: [{ field: 'hand_picked', op: 'is_true', value: { segment: null } }] };
  let asked = 0;
  assert.deepEqual(expandHandPicked(bad, () => { asked += 1; return ['x']; }).rules[0], { field: 'customer_id', op: 'in', value: [] });
  assert.equal(asked, 0);
});

test('the fast path is only a segment that is nothing but its own list', () => {
  assert.equal(onlyHandPicked({ match: 'all', rules: [picked()] }, SEG), true);
  assert.equal(onlyHandPicked({ match: 'any', rules: [picked()] }, SEG.toUpperCase()), true);
  assert.equal(onlyHandPicked({ match: 'all', rules: [picked(OTHER)] }, SEG), false);
  assert.equal(onlyHandPicked({ match: 'all', rules: [picked(SEG, 'is_false')] }, SEG), false);
  assert.equal(onlyHandPicked({ match: 'all', rules: [picked(), { field: 'visit_count', op: 'gte', value: 1 }] }, SEG), false);
  assert.equal(onlyHandPicked({ match: 'all', rules: [] }, SEG), false);
});

test('narrowing to one customer never adds a level to a match all segment', () => {
  const all = { match: 'all', rules: [{ field: 'visit_count', op: 'gte', value: 5 }] };
  const n = narrowToCustomer(all, CUST);
  assert.equal(n.match, 'all');
  assert.equal(n.rules.length, 2);
  assert.deepEqual(n.rules[1], { field: 'customer_id', op: 'eq', value: CUST });
  assert.equal(depthOf(n), depthOf(all));
});

test('narrowing a match any segment wraps it, so the customer rule is ANDed, never ORed', () => {
  const any = { match: 'any', rules: [{ field: 'visit_count', op: 'gte', value: 5 }, { field: 'has_email', op: 'is_true' }] };
  const n = narrowToCustomer(any, CUST);
  assert.equal(n.match, 'all');
  assert.deepEqual(n.rules[0], { match: 'any', rules: any.rules });
  assert.deepEqual(n.rules[1], { field: 'customer_id', op: 'eq', value: CUST });
  assert.equal(depthOf(n), depthOf(any) + 1);
});

test('depth counts groups', () => {
  assert.equal(depthOf({ match: 'all', rules: [{ field: 'visit_count', op: 'gte', value: 1 }] }), 1);
  assert.equal(depthOf({ match: 'all', rules: [{ match: 'any', rules: [{ match: 'all', rules: [] }] }] }), 3);
});

test('a segment an offer can check has no problem', () => {
  assert.equal(offerSegmentProblem({ match: 'all', rules: [picked()] }), null);
  assert.equal(offerSegmentProblem({ match: 'any', rules: [picked(), { field: 'tier', op: 'eq', value: 'Gold' }, { match: 'all', rules: [{ field: 'visit_count', op: 'gte', value: 10 }] }] }), null);
});

test('a segment that could become "everybody" is refused for offers', () => {
  // no conditions at all
  assert.match(offerSegmentProblem({ match: 'all', rules: [] }), /everybody/);
  assert.match(offerSegmentProblem(null), /everybody/);
  // a field the resolver does not know is IGNORED by it, which would leave no condition
  assert.match(offerSegmentProblem({ match: 'all', rules: [{ field: 'made_up', op: 'eq', value: 1 }] }), /made_up/);
  // an operator the resolver does not know
  assert.ok(offerSegmentProblem({ match: 'all', rules: [{ field: 'visit_count', op: 'between', value: 1 }] }));
  // an empty group resolves to true
  assert.match(offerSegmentProblem({ match: 'all', rules: [{ match: 'any', rules: [] }] }), /empty group/);
  // a fourth level is ignored by the resolver
  const deep = { match: 'all', rules: [{ match: 'any', rules: [{ match: 'all', rules: [{ match: 'any', rules: [picked()] }] }] }] };
  assert.match(offerSegmentProblem(deep), /three levels/);
  // a hand picked rule with no list behind it
  assert.match(offerSegmentProblem({ match: 'all', rules: [{ field: 'hand_picked', op: 'is_true', value: {} }] }), /hand picked list/);
});

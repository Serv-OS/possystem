// 5.12.311: an AI note about pay is hidden from anyone who may not see pay. The last review ran the rule as
// a supervisor and plurals got through ("Staff costs ran at 34%"), so the words are pinned here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { itemForLevel, itemsForLevel, briefForLevel, validateProposals, parseBriefReply } from '../../supabase/functions/_shared/aiActions.js';

const note = (title, why = '', payload = {}) => ({ id: 'x', kind: 'note', title, why, payload });

test('notes about pay are left out for a person who may not see pay, and kept for one who may', () => {
  for (const t of ['Staff costs ran at 34% of sales', 'Staff cost ran high', 'Staffing costs are up', 'Salaries were 34%', 'A salary looks wrong', 'Margins fell',
    'Profits were down', 'The day was not profitable', 'Pay was 34%', 'Cost of staff was 412', 'Cost of the team went up', 'GP fell to 61%', 'Labor ran at 34%',
    'Labour ran at 34%', 'Wages are up', 'Hourly pay looks high', 'Check the pay rate for Sam', 'Overtime is building']) {
    assert.equal(itemForLevel(note(t), 'view'), null, t);
    assert.equal(itemForLevel(note('Look at yesterday', t), 'view'), null, `why: ${t}`);
    assert.ok(itemForLevel(note(t), 'full'), t);
  }
});

test('ordinary notes still reach a supervisor', () => {
  for (const t of ['Three refunds in one hour', 'Two guests could not pay at the table', 'Pay at table was down for 20 minutes', 'Card payments failed twice',
    'Mozzarella is below par', 'A long shift: 13 hours', 'Staff are late on Fridays', 'Costa coffee beans are low', 'A group of 12 is booked']) {
    assert.ok(itemForLevel(note(t), 'view'), t);
  }
});

test('a note the model marked as about pay is hidden whatever its words, and the mark is kept', () => {
  const [a, b] = validateProposals([{ kind: 'note', title: 'The team cost more than planned', why: 'It ran over', labor: true }, { kind: 'note', title: 'Many voids', why: 'Nine' }], {});
  assert.deepEqual([a.payload, b.payload], [{ pay: true }, {}]);
  assert.deepEqual(itemsForLevel([a, b], 'view').map((i) => i.title), ['Many voids']);
  assert.equal(itemsForLevel([a, b], 'full').length, 2);
});

test('the brief uses the same words', () => {
  const body = { bullets: parseBriefReply('{"bullets":[{"text":"Staff costs ran at 34%"},{"text":"Sales were up 4%"}],"actions":[]}').bullets };
  assert.deepEqual(briefForLevel(body, 'view').bullets.map((b) => b.text), ['Sales were up 4%']);
  assert.equal(briefForLevel(body, 'full').bullets.length, 2);
});

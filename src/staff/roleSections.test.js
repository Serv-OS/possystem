// 5.12.342: positions use the site's Sections; the US tip rule reads the Manager or supervisor box.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withSections, staffBySection, roleColor, NO_SECTION_COLOR } from './roleSections.js';
import { tipPoolExclusion } from '../../supabase/functions/_shared/usTipPool.js';

const sections = [
  { id: 's-kitchen', name: 'Kitchen', color: '#f59e0b', sortOrder: 2 },
  { id: 's-front', name: 'Front', color: '#3b82f6', sortOrder: 1 },
];
const roles = { list: [
  { key: 'foh-team-member', lbl: 'FOH Team Member', sectionId: 's-front', isManager: false },
  { key: 'boh-team-member', lbl: 'BOH Team Member', sectionId: 's-kitchen', isManager: false },
  { key: 'store-leader', lbl: 'Store Leader', sectionId: null, isManager: true },
  { key: 'ghost', lbl: 'Ghost', sectionId: 's-deleted' },
] };

test('withSections gives each position its section name, colour and order', () => {
  const v = withSections(roles, sections);
  assert.equal(v.map['foh-team-member'].sectionName, 'Front');
  assert.equal(v.map['boh-team-member'].sectionColor, '#f59e0b');
  assert.equal(v.map['store-leader'].sectionName, null);
  assert.equal(v.map.ghost.sectionName, null, 'a deleted section reads as no section');
  assert.equal(roleColor(v.map['store-leader']), NO_SECTION_COLOR);
  assert.equal(v.list.length, 4);
});

test('the schedule groups people by section, in the site order, no section last', () => {
  const v = withSections(roles, sections);
  const staff = [
    { id: 1, role: 'boh-team-member' }, { id: 2, role: 'store-leader' },
    { id: 3, role: 'foh-team-member' }, { id: 4, role: 'boh-team-member' }, { id: 5, role: 'gone' },
  ];
  const g = staffBySection(staff, v.map);
  assert.deepEqual(g.map(x => x.label), ['Front', 'Kitchen', 'No section']);
  assert.deepEqual(g[1].rows.map(r => r.id), [1, 4]);
  assert.deepEqual(g[2].rows.map(r => r.id).sort(), [2, 5]);
  assert.equal(g.reduce((n, x) => n + x.rows.length, 0), staff.length, 'nobody is dropped');
});

test('US tip rule: the manager box decides; the old group only when the box is unknown', () => {
  assert.equal(tipPoolExclusion({ country: 'US', isManager: true, grp: 'floor' }), 'manager');
  assert.equal(tipPoolExclusion({ country: 'US', isManager: false, grp: 'mgmt' }), null);
  assert.equal(tipPoolExclusion({ country: 'US', isManager: null, grp: 'mgmt' }), 'manager');
  assert.equal(tipPoolExclusion({ country: 'US', grp: 'kitchen' }), null);
  assert.equal(tipPoolExclusion({ country: 'UK', isManager: true }), null, 'UK tronc is unchanged');
});

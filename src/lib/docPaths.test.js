// 5.12.349: server functions only open the kind of file they are for (supabase/functions/_shared/docPaths.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { contractPathFor, trainingPathFor, isIdentityDocPath, IDENTITY_DOC_RE } from '../../supabase/functions/_shared/docPaths.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const L = '789e6d8b-0ed2-4e56-a7f3-6debd0c3e4ec', S = '0eb2c4e7-d05b-4b4e-b81f-856d60fbb90a', S2 = '37e6d5f4-b55e-40db-93bd-6d281ea3af85';

test('the identity rule matches the database rule, W-4 included', () => {
  const sql = read('supabase/migrations/20270213a_OPS_w4_private.sql');
  assert.equal(new RegExp(sql.match(/~ '([^']+)'/)[1]).source, IDENTITY_DOC_RE.source);
  for (const n of ['W4-1.pdf', 'w4-1.pdf', 'I9-2.jpg', 'RTW-3.jpeg', 'passport-4.png']) assert.ok(isIdentityDocPath(`${L}/${S}/${n}`), n);
  for (const n of ['W40-1.pdf', 'W4-.pdf', 'W4-1.', 'foodHandler-1.pdf', 'contract-1.pdf']) assert.ok(!isIdentityDocPath(`${L}/${S}/${n}`), n);
});

test('the signing page and the BambooHR copy open only this case\'s own uploaded contract', () => {
  const own = `${L}/${S}/contract-1795531118617.pdf`;
  assert.equal(contractPathFor(own, L, S), own);
  assert.equal(contractPathFor(`${L}/${S}/contract-1795531241318.docx`, L, S), `${L}/${S}/contract-1795531241318.docx`);
  assert.equal(contractPathFor(`${L}/${S}/W4-1795531118617.pdf`, L, S), null, 'a W-4 of the same person');
  assert.equal(contractPathFor(`${L}/${S}/I9-1795531118617.jpg`, L, S), null, 'an I-9');
  assert.equal(contractPathFor(`${L}/${S2}/contract-1795531118617.pdf`, L, S), null, 'another person\'s contract');
  assert.equal(contractPathFor(`${L}/${S}/../${S2}/contract-1.pdf`, L, S), null);
  assert.equal(contractPathFor(own, L, null), null);
  assert.equal(contractPathFor(own, 'x/y', S), null);
  assert.equal(contractPathFor(null, L, S), null);
});

test('the staff app opens only training material of the module\'s own site', () => {
  assert.equal(trainingPathFor(`${L}/training/1795531118617-Allergens.pdf`, L), `${L}/training/1795531118617-Allergens.pdf`);
  assert.equal(trainingPathFor(`${L}/${S}/W4-1795531118617.pdf`, L), null, 'a staff paper');
  assert.equal(trainingPathFor(`${L}/training/../${S}/W4-1.pdf`, L), null);
  assert.equal(trainingPathFor(`${L}/training/sub/W4-1.pdf`, L), null);
  assert.equal(trainingPathFor(`${L}/training/W4-1.pdf`, L), null, 'an identity name is never served as training');
  assert.equal(trainingPathFor(`other/training/1-a.pdf`, L), null, 'another site');
  assert.equal(trainingPathFor(`${L}/training/1-a.pdf`, null), null);
});

test('each function that signs a file with the service role uses the rule', () => {
  const onb = read('supabase/functions/workforce-onboarding/index.ts');
  assert.ok(onb.includes('contractPathFor(meta.contractPath, onb.location_id, onb.staff_id)'));
  assert.ok(!onb.includes('createSignedUrl(meta.contractPath'));
  const portal = read('supabase/functions/staff-portal/index.ts');
  assert.ok(portal.includes('trainingPathFor(file?.path, a.wf_training_modules?.location_id)'));
  assert.ok(portal.includes('wf_training_modules(attachments, location_id)'));
  assert.ok(!portal.includes('createSignedUrl(file.path'));
  // 5.12.350: the BambooHR copy and the kept copy share one builder, which reads only this case's own contract.
  const builder = read('supabase/functions/_shared/signedCopy.ts');
  assert.ok(builder.includes('contractPathFor(meta.contractPath, onb.location_id, onb.staff_id)'));
  assert.ok(read('supabase/functions/bamboohr/index.ts').includes('buildSignedPdf(sb, onb, kind'));
});

test('Compliance clears a picked file when the person or type changes; uploads never end in a bare dot', () => {
  const c = read('src/backoffice/sections/workforce/WfCompliance.jsx');
  assert.ok(c.includes("onChange={e => pickBefore('staffId', e.target.value)}"));
  assert.ok(c.includes("onChange={e => pickBefore('type', e.target.value)}"));
  assert.ok(c.includes('fileUrl: null, fileName: null'));
  assert.ok(c.includes('wf.removeWfDocument(form.fileUrl);'), 'the misnamed copy is removed');
  assert.ok(c.includes("value={form.type} disabled={uploading}"), 'no type change while a file uploads');
  assert.ok(c.includes('disabled={!valid || uploading || mustRepick}'), 'no save until the file is picked again');
  const d = read('src/staff/wfData.js');
  assert.ok(d.includes(".replace(/[^a-z0-9]/g, '').slice(0, 5) || 'pdf';"));
});

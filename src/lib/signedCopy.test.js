// 5.12.350: a signed offer letter or contract is kept as a PDF on the person's file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { signedCopyPath, SIGNED_COPY_TYPE, isIdentityDocPath, contractPathFor } from '../../supabase/functions/_shared/docPaths.js';
import { DOC_INFO, regionPack, docLabel } from '../../supabase/functions/_shared/regionPack.js';
import { signatureLines } from '../../supabase/functions/_shared/bamboohrPlan.js';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const L = '789e6d8b-0ed2-4e56-a7f3-6debd0c3e4ec', S = '0eb2c4e7-d05b-4b4e-b81f-856d60fbb90a';
const at = '2027-01-05T10:05:00.000Z', ms = Date.parse(at);

test('the kept copy has one fixed place per signing, so it is made once', () => {
  assert.equal(signedCopyPath('offer', { offerHtml: '<p>Hi</p>', offerAccepted: { acceptedAt: at } }, L, S), `${L}/${S}/signedOffer-${ms}.pdf`);
  assert.equal(signedCopyPath('contract', { contractHtml: '<p>T</p>', signature: { name: 'A B', signedAt: at } }, L, S), `${L}/${S}/signedContract-${ms}.pdf`);
  assert.equal(signedCopyPath('contract', { contractPath: `${L}/${S}/contract-1.pdf`, signature: { signedAt: at } }, L, S), `${L}/${S}/signedContract-${ms}.pdf`);
});

test('nothing to keep until it is accepted or signed, or when there is no letter', () => {
  assert.equal(signedCopyPath('offer', { offerHtml: '<p>Hi</p>' }, L, S), null);
  assert.equal(signedCopyPath('offer', { offerAccepted: { acceptedAt: at, via: 'manual' } }, L, S), null, 'marked accepted, no letter sent');
  assert.equal(signedCopyPath('contract', { contractHtml: '<p>T</p>' }, L, S), null);
  assert.equal(signedCopyPath('contract', { signature: { signedAt: at } }, L, S), null);
  assert.equal(signedCopyPath('contract', { contractPath: `${L}/${S}/contract-1.docx`, signature: { signedAt: at } }, L, S), null, 'a Word file cannot be copied into a PDF');
  assert.equal(signedCopyPath('offer', { offerHtml: 'x', offerAccepted: { acceptedAt: 'not a date' } }, L, S), null);
  assert.equal(signedCopyPath('offer', { offerHtml: 'x', offerAccepted: { acceptedAt: at } }, 'a/b', S), null);
  assert.equal(signedCopyPath('handbook', { offerHtml: 'x', offerAccepted: { acceptedAt: at } }, L, S), null);
  assert.equal(signedCopyPath('offer', null, L, S), null);
});

test('a kept copy is never mistaken for an uploaded contract or a private identity file', () => {
  const p = signedCopyPath('contract', { contractHtml: 'x', signature: { signedAt: at } }, L, S);
  assert.equal(contractPathFor(p, L, S), null);
  assert.equal(isIdentityDocPath(p), false);
});

test('Signed offer letter and Signed contract have labels in every region and are never picked by hand', () => {
  assert.equal(docLabel(SIGNED_COPY_TYPE.offer), 'Signed offer letter');
  assert.equal(docLabel(SIGNED_COPY_TYPE.contract), 'Signed contract');
  for (const t of Object.values(SIGNED_COPY_TYPE)) assert.equal(DOC_INFO[t].group, 'signed');
  for (const cur of ['GBP', 'USD', 'EUR']) {
    const types = regionPack({ currency: cur }).documentTypes;
    for (const t of Object.values(SIGNED_COPY_TYPE)) assert.ok(!types.includes(t), `${cur} ${t}`);
  }
});

test('an offer a manager marked as accepted says so on the copy', () => {
  const lines = signatureLines('offer', { offerAccepted: { acceptedAt: at, via: 'manual' } }, { name: 'Jordan Lee' }, 'Sandy');
  assert.equal(lines[0], 'Offer marked as accepted by a manager in ServOS');
  assert.ok(!lines.some((l) => l.startsWith('From IP')));
  assert.equal(signatureLines('offer', { offerAccepted: { acceptedAt: at, ip: '1.2.3.4' } }, { name: 'J' })[0], 'Offer accepted online through ServOS');
});

test('the signing function keeps the copy when they sign, and Back Office can ask for it with its own login', () => {
  const fn = read('supabase/functions/workforce-onboarding/index.ts');
  assert.ok(fn.includes("keepCopy({ ...onb, meta: { ...meta, offerAccepted } }, 'offer');"));
  assert.ok(fn.includes("keepCopy({ ...onb, meta: { ...meta, signature } }, 'contract');"));
  assert.ok(!fn.includes('await keepCopy('), 'the copy is made after the answer, never holding up the signing page');
  assert.ok(fn.includes('rt.waitUntil(p)'));
  assert.ok(fn.includes('const secondStepBlock = await secondStepRefusal(req)'));
  const portal = read('supabase/functions/staff-portal/index.ts');
  assert.equal((portal.match(/\/\^signed\(Offer\|Contract\)\$\//g) || []).length, 2, 'never asked for again or replaced from the phone');
  assert.ok(fn.includes("if (action === 'copy.save')"));
  assert.ok(fn.includes("asUser.from('wf_onboarding').select('id')"), 'the case is found with the caller\'s own login');
  assert.ok(fn.indexOf("if (action === 'copy.save')") < fn.indexOf('const onb = await findByToken'), 'before the signing link check');
  const shared = read('supabase/functions/_shared/signedCopy.ts');
  assert.ok(shared.includes(".eq('file_url', path)"), 'a second call adds no second row');
  assert.ok(shared.includes("if (extra.length) await sb.from('wf_documents').delete().in('id', extra);"), 'two at once: the extra row is removed');
});

test('Back Office: a Signed copy button on the steps; view only under Signed documents; the signing page tells the truth', () => {
  const onb = read('src/backoffice/sections/workforce/WfOnboarding.jsx');
  assert.ok(onb.includes('<SignedCopyButton c={c} kind="offer"'));
  assert.ok(onb.includes('<SignedCopyButton c={c} kind="contract"'));
  assert.ok(onb.includes("window.open('', '_blank');"), 'opened on the click for Safari');
  const comp = read('src/backoffice/sections/workforce/WfCompliance.jsx');
  assert.ok(comp.includes("signed: 'Signed documents'"));
  assert.ok(comp.includes("DOC_GROUP[d.type] === 'signed' ? <span"));
  const sign = read('src/surfaces/OnboardingSignSurface.jsx');
  assert.ok(!sign.includes('has been notified'));
});

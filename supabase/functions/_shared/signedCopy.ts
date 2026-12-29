// 5.12.350: a signed offer letter or contract as a PDF, and a copy kept on the person's file in ServOS.
// Built from what the person actually saw and signed (the letter or contract stored on the onboarding
// case, or the uploaded contract file), then the signature record: name, time and IP address.
// Used by workforce-onboarding (the copy saved when they sign) and bamboohr (the copy sent to BambooHR).
import { PDFDocument, StandardFonts } from 'https://esm.sh/pdf-lib@1.17.1';
import { htmlToParagraphs, pdfSafe, wrapText, signatureLines } from './bamboohrPlan.js';
import { contractPathFor, signedCopyPath, SIGNED_COPY_TYPE } from './docPaths.js';

type Kind = 'offer' | 'contract';

/** The PDF bytes. Throws if an uploaded contract cannot be read. */
export async function buildSignedPdf(sb: any, onb: any, kind: Kind, personName: string, siteName: string) {
  if (!onb) throw new Error('The onboarding record is gone');
  const meta = onb.meta || {};
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 54, SIZE = 10.5, LINE = 15;
  let page: any = null, y = 0;
  const newPage = () => { page = doc.addPage([W, H]); y = H - M; };
  const write = (text: string, f = font, size = SIZE) => {
    for (const line of wrapText(pdfSafe(text), W - 2 * M, (s: string) => f.widthOfTextAtSize(s, size))) {
      if (!page || y < M + LINE) newPage();
      page.drawText(line, { x: M, y, size, font: f });
      y -= LINE;
    }
  };
  let usedUpload = false;
  if (kind === 'contract' && meta.contractPath && !meta.contractHtml) {
    // Only this case's own uploaded contract (5.12.349), never another file the path was pointed at.
    const path = contractPathFor(meta.contractPath, onb.location_id, onb.staff_id);
    if (!path) throw new Error('The uploaded contract is not this person\'s contract');
    const { data: blob } = await sb.storage.from('wf-documents').download(path);
    if (blob) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const head = new TextDecoder().decode(bytes.slice(0, 5));
      if (head.startsWith('%PDF')) {
        const src = await PDFDocument.load(bytes, { ignoreEncryption: true });
        const pages = await doc.copyPages(src, src.getPageIndices());
        pages.forEach((p: any) => doc.addPage(p));
        usedUpload = true;
      } else if (bytes[0] === 0x89 || (bytes[0] === 0xff && bytes[1] === 0xd8)) {
        const img = bytes[0] === 0x89 ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
        const scale = Math.min((W - 2 * M) / img.width, (H - 2 * M) / img.height, 1);
        const p = doc.addPage([W, H]);
        p.drawImage(img, { x: M, y: H - M - img.height * scale, width: img.width * scale, height: img.height * scale });
        usedUpload = true;
      }
    }
    if (!usedUpload) throw new Error('The uploaded contract could not be read as a PDF or picture');
  }
  if (!usedUpload) {
    const html = kind === 'offer' ? meta.offerHtml : meta.contractHtml;
    newPage();
    write(kind === 'offer' ? 'Offer letter' : 'Contract', bold, 14); y -= 6;
    for (const para of htmlToParagraphs(html)) { write(para); y -= 6; }
  }
  newPage();
  write('Signature record', bold, 14); y -= 6;
  for (const line of signatureLines(kind, meta, { name: personName }, siteName)) write(line);
  return await doc.save();
}

/**
 * Keep the signed copy on the person's file: the PDF in wf-documents and a Signed offer letter / Signed
 * contract row in their documents (status valid). Safe to call again: the file name comes from the
 * signing time, so a second call finds the same file and row and adds nothing.
 * Returns { path } or { path: null } when there is nothing signed to keep.
 */
export async function saveSignedCopy(sb: any, onb: any, kind: Kind) {
  const meta = onb?.meta || {};
  const path = signedCopyPath(kind, meta, onb?.location_id, onb?.staff_id);
  if (!path) return { path: null };
  const type = SIGNED_COPY_TYPE[kind];
  const found = await sb.from('wf_documents').select('id').eq('staff_id', onb.staff_id).eq('location_id', onb.location_id).eq('file_url', path).limit(1);
  if (found.error) throw new Error(`Could not check the person's documents: ${found.error.message}`);
  if ((found.data || []).length) return { path, existed: true };
  const [{ data: staff }, { data: loc }] = await Promise.all([
    sb.from('wf_staff').select('name').eq('id', onb.staff_id).maybeSingle(),
    sb.from('locations').select('name').eq('id', onb.location_id).maybeSingle(),
  ]);
  const bytes = await buildSignedPdf(sb, onb, kind, staff?.name || '', loc?.name || '');
  const up = await sb.storage.from('wf-documents').upload(path, new Blob([bytes], { type: 'application/pdf' }), { upsert: true, contentType: 'application/pdf' });
  if (up.error) throw new Error(`Could not store the signed copy: ${up.error.message}`);
  const at = kind === 'offer' ? meta.offerAccepted?.acceptedAt : meta.signature?.signedAt;
  const row = { location_id: onb.location_id, org_id: onb.org_id, staff_id: onb.staff_id, type, file_url: path, status: 'valid', issued_on: String(at || new Date().toISOString()).slice(0, 10) };
  const ins = await sb.from('wf_documents').insert(row);
  if (ins.error) throw new Error(`Stored the signed copy, but could not add it to their documents: ${ins.error.message}`);
  // Two calls at the same moment (signing and the Back Office button) can both add a row for the one file.
  // Keep the first and remove the rest, so the person's documents show it once.
  const same = await sb.from('wf_documents').select('id, created_at').eq('staff_id', onb.staff_id).eq('location_id', onb.location_id).eq('file_url', path).order('created_at', { ascending: true }).order('id', { ascending: true });
  const extra = (same.data || []).slice(1).map((r: any) => r.id);
  if (extra.length) await sb.from('wf_documents').delete().in('id', extra);
  return { path };
}

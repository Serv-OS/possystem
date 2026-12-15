// Offer letter and contract templates: read an uploaded file, put a merge field at the cursor (5.12.307).

/** Read an uploaded Word (.docx) or text file into plain text for a template body (Peter, 16 Dec 2026:
 *  "uploading a complex document for contracts would be impossible"). The Word reader loads only when
 *  a Word file is picked. Bold, tables and pictures become plain text: the body is plain text. */
export async function readTemplateFile(file) {
  const name = String(file?.name || '').toLowerCase();
  if (name.endsWith('.txt') || name.endsWith('.md')) return { text: await file.text() };
  if (name.endsWith('.docx')) {
    const mod = await import('mammoth/mammoth.browser.min.js');
    const mammoth = mod.default || mod;
    const res = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return { text: String(res?.value || '').replace(/\n{3,}/g, '\n\n').trim() };
  }
  if (name.endsWith('.doc')) return { error: 'This is an old Word file (.doc). In Word, use Save As > Word Document (.docx), then upload that.' };
  if (name.endsWith('.pdf')) return { error: 'A PDF cannot be read here. Open it, copy the text and paste it into the box, or upload the Word (.docx) version.' };
  return { error: 'Upload a Word (.docx) or text (.txt) file.' };
}

/** Put a merge field where the cursor is (it went on the end, useless in a long contract). */
export function insertAt(body, token, start, end) {
  const b = String(body || '');
  const a = Number.isInteger(start) ? Math.max(0, Math.min(start, b.length)) : b.length;
  const z = Number.isInteger(end) ? Math.max(a, Math.min(end, b.length)) : a;
  const t = `{{${token}}}`;
  return { body: b.slice(0, a) + t + b.slice(z), caret: a + t.length };
}

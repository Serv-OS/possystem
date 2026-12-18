// supabase/functions/_shared/giftEmailQr.js (5.12.321)
//
// THE E-GIFT CARD EMAIL CARRIES A QR CODE OF THE CARD.
//
// Peter, 18 Dec 2026: "Add qr code to the emailed gift card". The customer shows the email at the
// counter and the POS hand scanner reads the card (the POS reads the 16 characters, lib/scanText.js).
//
// Drawn as a table of small black and white squares, not a picture: email apps block pictures
// until the reader allows them, Gmail strips data images, and SVG does not show in most of them.
// A table shows in every email app with nothing to load. Used by gift-fulfill and gift-resend.
//
// PURE: no imports. The functions make the squares with the qrcode package's create() and pass
// them in. Tests: src/lib/giftBalanceAndEmailQr.test.js.

/**
 * The QR code as email safe HTML, or '' when there is nothing to draw.
 * @param {{ size: number, data: ArrayLike<number|boolean> }} modules  qrcode create(...).modules
 * @param {number} [cell]  the side of one square in pixels
 */
export function qrTableHtml(modules, cell = 4) {
  const n = Number(modules?.size) || 0;
  const data = modules?.data;
  if (!n || !data || data.length < n * n) return '';
  const quiet = 2;
  const side = n + quiet * 2;
  const px = side * cell;
  // Squares of the same colour next to each other are one cell, and each row is its own small
  // table, so the email stays small (Gmail cuts off an email over about 100 KB).
  const run = (on, k) => `<td width="${k * cell}" height="${cell}" bgcolor="${on ? '#000000' : '#ffffff'}" style="padding:0;font-size:0;line-height:0;mso-line-height-rule:exactly;"></td>`;
  const rows = [];
  for (let y = -quiet; y < n + quiet; y++) {
    let r = '';
    let cur = null;
    let k = 0;
    for (let x = -quiet; x < n + quiet; x++) {
      const on = x >= 0 && y >= 0 && x < n && y < n && !!data[y * n + x];
      if (on === cur) { k++; continue; }
      if (cur !== null) r += run(cur, k);
      cur = on; k = 1;
    }
    r += run(cur, k);
    rows.push(`<tr><td style="padding:0;font-size:0;line-height:0;"><table cellpadding="0" cellspacing="0" border="0" width="${px}" style="border-collapse:collapse;"><tr>${r}</tr></table></td></tr>`);
  }
  return `<table role="img" aria-label="Gift card QR code" cellpadding="0" cellspacing="0" border="0" width="${px}" style="border-collapse:collapse;margin:0 auto;background:#ffffff;">${rows.join('')}</table>`;
}

/** The card code as the QR holds it: the 16 letters and digits, upper case. '' if it is not one. */
export function giftQrText(code) {
  const s = String(code ?? '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return s.length === 16 ? s : '';
}

/** The block that goes under the code in the email: the QR and one line of words. '' when none. */
export function giftEmailQrBlock(modules) {
  const table = qrTableHtml(modules, 5);
  if (!table) return '';
  return `<div style="margin-top:16px;">${table}<div style="font-size:12px;color:#888;margin-top:8px;">Show this at the counter to be scanned</div></div>`;
}

/**
 * The QR block for a card code, made with the qrcode package's create(), loaded here and not at the
 * top of the function: if the package ever fails to load, the email still goes, without the QR.
 * A gift card email must never fail because of its picture. '' on any problem.
 */
let createQr = null;
export async function giftEmailQrFor(code) {
  try {
    const text = giftQrText(code);
    if (!text) return '';
    if (!createQr) {
      const m = await import('npm:qrcode@1.5.4/lib/core/qrcode.js');
      createQr = m.create || m.default?.create || null;
    }
    if (!createQr) return '';
    return giftEmailQrBlock(createQr(text, { errorCorrectionLevel: 'M' }).modules);
  } catch (e) {
    console.warn('[gift email] no QR code:', e?.message || e);
    return '';
  }
}

// src/lib/qrSvg.js (5.12.321)
//
// A QR code as an SVG string, made at once (no waiting), so a page that opens a print window from a
// button press can put one in before the window opens. Used for the gift card voucher and the
// customer portal's gift card, so the POS scanner can read the card. Tests: scanText.test.js.
import QRCode from 'qrcode';

/** An SVG of `text` as a QR code, `px` wide, black on white with a quiet border. '' when empty. */
export function qrSvg(text, px = 160) {
  const s = String(text ?? '');
  if (!s) return '';
  const q = QRCode.create(s, { errorCorrectionLevel: 'M' });
  const n = q.modules.size;
  const quiet = 2;
  const size = n + quiet * 2;
  let d = '';
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) if (q.modules.get(x, y)) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${px}" height="${px}" shape-rendering="crispEdges"><rect width="${size}" height="${size}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

/** The same QR code as a data address an <img> can show. */
export function qrSvgDataUrl(text, px = 160) {
  const svg = qrSvg(text, px);
  return svg ? `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}` : '';
}

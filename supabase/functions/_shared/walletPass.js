// supabase/functions/_shared/walletPass.js (24 Dec 2026)
//
// WHAT GOES ON A CUSTOMER'S WALLET PASS. Peter: "can we make it so the coffee boy app qr code can
// be saved to apple wallet".
//
// The pass is the customer's loyalty card: the brand's logo and colours, the member's name and the
// SAME QR code the customer app's Card tab shows (the bare member code, e.g. SRV-22A8HG), which the
// POS scanner already reads (src/lib/customerScan.js). It carries no points or stamp counts: a pass
// is not updated after it is added (no pass web service yet), so a count would go out of date
// after the next visit. The back of the card says what the code is for.
//
// PURE: no imports. Used by supabase/functions/wallet-pass; tests: src/lib/walletPass.test.js.

const HEX = /^#?([0-9a-f]{6})$/i;

/** '#1A2B3C' -> [26, 43, 60]; anything else -> null. */
export function hexToRgb(hex) {
  const m = HEX.exec(String(hex ?? '').trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbString(rgb) {
  return `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

/** a mixed toward b by t (0..1). */
export function mix(a, b, t) {
  return a.map((v, i) => Math.round(v + (b[i] - v) * t));
}

const DEFAULT_BG = [14, 14, 16];
const WHITE = [255, 255, 255];

/**
 * The pass colours from the brand's app theme: background = accent, text = onAccent, labels =
 * the text colour faded 35% toward the background. A brand with no app theme gets near black.
 */
export function passColours(theme) {
  const bg = hexToRgb(theme?.color?.accent) || DEFAULT_BG;
  const fg = hexToRgb(theme?.color?.onAccent) || WHITE;
  return {
    background: bg,
    foreground: fg,
    label: mix(fg, bg, 0.35),
  };
}

/** The text the QR code holds: the member code when there is one, else loyalty:<customer id>. */
export function passBarcodeMessage(memberCode, customerId) {
  const code = String(memberCode ?? '').trim();
  return code || `loyalty:${customerId}`;
}

/** What the back of the card says the code does, by what the company runs. */
export function passAboutText(brandName, flags) {
  const points = flags?.points_enabled === true;
  const stamps = flags?.stamps_enabled === true;
  const what = points && stamps ? 'collect points and stamps'
    : points ? 'collect points'
    : stamps ? 'collect your stamps'
    : 'be recognised';
  return `Show this code at the counter to ${what} at ${brandName}. Rewards are added to your account automatically.`;
}

/**
 * pass.json for an Apple Wallet store card.
 * brand: { name, theme, hasLogo }, customer: { id, name }, memberCode, flags, ids: { passTypeId,
 * teamId, companyId }.
 */
export function buildApplePassJson({ brand, customer, memberCode, flags, ids }) {
  const name = String(brand?.name || '').trim() || 'Loyalty card';
  const colours = passColours(brand?.theme);
  const message = passBarcodeMessage(memberCode, customer.id);
  const code = String(memberCode ?? '').trim();
  const barcode = {
    format: 'PKBarcodeFormatQR',
    message,
    messageEncoding: 'iso-8859-1',
    ...(code ? { altText: code } : {}),
  };
  const memberName = String(customer?.name || '').trim();
  return {
    formatVersion: 1,
    passTypeIdentifier: ids.passTypeId,
    teamIdentifier: ids.teamId,
    // One pass per member per company: the same person can belong to two brands.
    serialNumber: `loyalty-${ids.companyId}-${customer.id}`,
    organizationName: name,
    description: `${name} loyalty card`,
    // The logo already carries the brand name; with no logo the name is written instead.
    ...(brand?.hasLogo ? {} : { logoText: name }),
    foregroundColor: rgbString(colours.foreground),
    backgroundColor: rgbString(colours.background),
    labelColor: rgbString(colours.label),
    sharingProhibited: true,
    storeCard: {
      secondaryFields: [
        { key: 'member', label: 'MEMBER', value: memberName || 'Loyalty member' },
      ],
      auxiliaryFields: code ? [{ key: 'code', label: 'MEMBER CODE', value: code }] : [],
      backFields: [
        { key: 'about', label: 'About this card', value: passAboutText(name, flags) },
      ],
    },
    barcodes: [barcode],
    // iOS 8 and older read only the single barcode key.
    barcode,
  };
}

/** A file name safe for Content-Disposition. */
export function passFileName(brandName) {
  const safe = String(brandName || '').replace(/[^a-zA-Z0-9 ]/g, '').trim().replace(/ +/g, '_');
  return `${safe || 'Loyalty'}_card.pkpass`;
}

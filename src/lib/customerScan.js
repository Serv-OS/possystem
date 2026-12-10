// src/lib/customerScan.js (5.12.275)
//
// A CUSTOMER'S QR CODE, READ BY A SCANNER AT THE POS.
//
// Peter, 10 Dec 2026, with a hand scanner plugged into the Mozz Sandy POS: "I just tested and it did
// not check me in. Let's build it so when it detects the customer QR code it knows what to do."
// Nothing on the POS read a customer code before this: the scanner "types" the code and Enter, the
// POS took it for a staff card it did not know, and ignored it.
//
// The codes a customer can show (all three are read):
//   SRV-22A8HG                      the member code, as the customer app's card shows it
//   loyalty:SRV-22A8HG              the Apple and Google Wallet pass (supabase/functions/wallet-pass)
//   loyalty:<customer id>           the same pass for a customer who has no member code yet
//
// PURE: no imports. Tests: src/lib/customerScan.test.js.

const MEMBER = /^SRV-?([0-9A-Z]{6})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * What a scanned (or typed) text is, as a customer code: { memberCode } or { customerId }, or
 * null when it is not one (a staff card, a product barcode, ordinary typing).
 * A scanner set to the wrong keyboard layout can send ';' for ':' and '_' for '-': both are read.
 */
export function parseCustomerScan(raw) {
  let s = String(raw ?? '').trim();
  if (!s || s.length > 60) return null;
  const pre = /^loyalty\s*[:;]\s*/i.exec(s);
  if (pre) s = s.slice(pre[0].length).trim();
  s = s.replace(/_/g, '-');
  const m = MEMBER.exec(s.toUpperCase());
  if (m) return { memberCode: `SRV-${m[1]}` };
  // A customer id is only taken with the loyalty: prefix, so a long card number is never mistaken for one.
  if (pre && UUID.test(s.toLowerCase())) return { customerId: s.toLowerCase() };
  return null;
}

/** The words the POS says once the customer is on the order. */
export function scanWelcome(member) {
  const name = String(member?.name || '').trim() || 'Customer';
  const pts = Number(member?.points_balance);
  const points = member?.points_enabled && Number.isFinite(pts) && pts > 0 ? `. ${pts} points` : '';
  return `${name} added to this order${points}`;
}

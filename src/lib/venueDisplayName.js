// The name a customer sees for a venue (12 Dec 2026).
//
// Peter: "its been updated in appearance but hasnt changed on the online ordering again why".
// Appearance > Brand basics > Display name says "The trading name customers see everywhere", but
// only the preview, the website builder and gift cards read it. Online ordering, the closed page,
// QR, catering, bookings, the waitlist, reviews and guest WiFi all printed the venue's record name.
// One rule, used by every customer page: the Display name when one is typed, else the venue name.
export function venueDisplayName(location, fallback = '') {
  const branding = location && typeof location === 'object' ? location.online_branding : null;
  const typed = branding && typeof branding === 'object' && typeof branding.display_name === 'string'
    ? branding.display_name.trim() : '';
  if (typed) return typed;
  const name = location && typeof location.name === 'string' ? location.name.trim() : '';
  return name || fallback;
}

// A typed name, tidied: trimmed, single spaces, at most 120 characters. '' when nothing is left.
export function cleanName(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
}

// True when a venue's two stored names are both present and are not the same name.
// Spacing and capitals are ignored, so "Coffee Boy  Preston" and "Coffee Boy Preston" do not warn.
export function namesDiffer(a, b) {
  const x = cleanName(a).toLowerCase(), y = cleanName(b).toLowerCase();
  return !!x && !!y && x !== y;
}

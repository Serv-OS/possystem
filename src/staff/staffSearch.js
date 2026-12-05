// 5.12.219 (HR feedback, 5 Dec 2026: "a search bar combined with an A to Z sorting toggle" on every staff
// page: Staff, Leavers, Onboarding In progress / Completed / Archived, Compliance). One rule for them all.

const norm = (v) => String(v || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').trim();
const digits = (v) => String(v || '').replace(/\D/g, '');

/** Does this person match what was typed? Name (any part, any order), email, or mobile digits. Empty matches all. */
export function staffMatches(person, query) {
  const q = norm(query);
  if (!q) return true;
  const name = norm(person?.name);
  const words = q.split(/\s+/).filter(Boolean);
  if (words.every((w) => name.includes(w))) return true;
  if (norm(person?.email).includes(q)) return true;
  const d = digits(q);
  return d.length >= 3 && digits(person?.mobile).includes(d);
}

/** A to Z by name, ignoring case and accents. */
export function byName(a, b) {
  return String(a?.name || '').localeCompare(String(b?.name || ''), undefined, { sensitivity: 'base' });
}

/**
 * Filter (and, when aToZ, sort) a list. personOf maps an item to the person it belongs to (an onboarding
 * case to its staff member); by default the item is the person. Never changes the list it was given.
 */
export function searchAndSort(list, { query = '', aToZ = false, personOf = (x) => x } = {}) {
  const out = (list || []).filter((x) => staffMatches(personOf(x), query));
  return aToZ ? out.sort((a, b) => byName(personOf(a), personOf(b))) : out;
}

/** The words for a search that found nobody. */
export function noMatchWords(query) {
  return `No one matches "${String(query || '').trim()}". Check the spelling or clear the search.`;
}

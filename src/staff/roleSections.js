// src/staff/roleSections.js (5.12.342)
//
// A position sits in one of the site's own Sections (wf_sections), not a fixed group
// (Peter, 22 Dec 2026: "drop groups"). withSections adds each position's section name, colour
// and order, so a chip, the schedule headings and the positions list all read the same thing.
// A position with no section gets one plain colour.

export const NO_SECTION_COLOR = 'oklch(var(--cat-l) var(--cat-c) 250)';
export const SECTION_COLOURS = ['#3b82f6', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6', '#64748b'];

export const roleColor = (r) => (r && r.sectionColor) || NO_SECTION_COLOR;

export function withSections(roles, sections = []) {
  const byId = {};
  (sections || []).forEach((x, i) => { byId[x.id] = { ...x, order: x.sortOrder ?? i }; });
  const list = ((roles && roles.list) || []).map((r) => {
    const sec = r.sectionId ? byId[r.sectionId] : null;
    return { ...r, sectionName: sec ? sec.name : null, sectionColor: sec ? (sec.color || null) : null, sectionOrder: sec ? sec.order : null };
  });
  const map = {};
  list.forEach((r) => { map[r.key] = r; });
  return { list, map };
}

/** Staff grouped by their position's section, in the site's section order; no section last. */
export function staffBySection(staff = [], rolesMap = {}) {
  const by = new Map();
  for (const s of staff || []) {
    const r = rolesMap[s.role];
    const id = (r && r.sectionId && r.sectionName != null) ? r.sectionId : '__none__';
    if (!by.has(id)) {
      by.set(id, {
        grp: id,
        label: id === '__none__' ? 'No section' : r.sectionName,
        color: id === '__none__' ? NO_SECTION_COLOR : (r.sectionColor || NO_SECTION_COLOR),
        order: id === '__none__' ? Infinity : (r.sectionOrder ?? 0),
        rows: [],
      });
    }
    by.get(id).rows.push(s);
  }
  return [...by.values()].sort((a, b) => a.order - b.order || String(a.label).localeCompare(String(b.label)));
}

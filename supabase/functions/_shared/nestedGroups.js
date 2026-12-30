// One level of nested option groups, never two (Peter, 30 Dec 2026).
//
// An option can open another option group ("Nested group" in Back Office, "Then ask" in the
// Multi site menu). Every ordering screen (POS, handheld, kiosk, online, QR) shows that ONE
// level only: a group nested inside a nested group never appears, so the customer is never
// asked. Rather than let a menu be built that silently loses a question, it cannot be built:
//
//   1. A group that already opens a group cannot be picked as a nested group.
//   2. A group that is opened by another group cannot open one itself.
//
// Menus set up two levels deep before this rule show a warning instead (deepChains), and are
// left as they are. Plain JavaScript, no imports: the Back Office (src/lib) and the edge
// functions both use this one file.

const listOf = (v) => (Array.isArray(v) ? v : []);
/** The group an option opens: a Back Office option (subGroupId) or a Multi site menu row (sub_group_id). */
export const opensGroupId = (o) => (o && (o.subGroupId || o.sub_group_id)) || null;

export const NESTED_WORDS = Object.freeze({
  cantOpen: "This group opens inside another group, so it can't open one too.",
  hidden: "Customers can't see this nested group. Use variants instead.",
  refused: 'A group can only open one level down. Customers never see a group nested inside a nested group. Use variants instead.',
});

/** groups: [{ id, name, options: [option] }]. The ids of groups whose options open another group that exists. */
export function groupsThatOpen(groups) {
  const ids = new Set(listOf(groups).map((g) => g && g.id));
  const out = new Set();
  for (const g of listOf(groups)) {
    if (!g) continue;
    if (listOf(g.options).some((o) => { const s = opensGroupId(o); return s && s !== g.id && ids.has(s); })) out.add(g.id);
  }
  return out;
}

/** The ids of groups that another group's option opens. */
export function groupsOpened(groups) {
  const ids = new Set(listOf(groups).map((g) => g && g.id));
  const out = new Set();
  for (const g of listOf(groups)) {
    if (!g) continue;
    for (const o of listOf(g.options)) { const s = opensGroupId(o); if (s && s !== g.id && ids.has(s)) out.add(s); }
  }
  return out;
}

/**
 * What an option of group `editingId` may open.
 * Returns { blocked, choices }: blocked = this group is itself opened by another group (rule 2),
 * so it may open nothing; choices = the groups it may open (never itself, never one that opens a
 * group, rule 1).
 */
export function nestedChoices(groups, editingId) {
  const opened = groupsOpened(groups);
  const opens = groupsThatOpen(groups);
  const blocked = opened.has(editingId);
  const choices = blocked ? [] : listOf(groups).filter((g) => g && g.id !== editingId && !opens.has(g.id));
  return { blocked, choices };
}

/**
 * Every chain two levels deep: an option of `parent` opens `child`, and an option of `child`
 * opens `grand`. Returns [{ parentId, childId, grandId, parentName, childName, grandName }].
 */
export function deepChains(groups) {
  const byId = new Map(listOf(groups).filter(Boolean).map((g) => [g.id, g]));
  const out = [];
  const seen = new Set();
  for (const p of byId.values()) {
    for (const o of listOf(p.options)) {
      const cId = opensGroupId(o);
      const c = cId && cId !== p.id ? byId.get(cId) : null;
      if (!c) continue;
      for (const o2 of listOf(c.options)) {
        const gId = opensGroupId(o2);
        const gr = gId && gId !== c.id ? byId.get(gId) : null;
        if (!gr) continue;
        const k = `${p.id}|${c.id}|${gr.id}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push({ parentId: p.id, childId: c.id, grandId: gr.id, parentName: p.name || 'Options', childName: c.name || 'Options', grandName: gr.name || 'Options' });
      }
    }
  }
  return out;
}

/** True when the groups have NO chain two deep. */
export const nestingOk = (groups) => deepChains(groups).length === 0;

/**
 * Would setting option `optionId` of group `groupId` to open `toId` make a chain two deep that
 * was not there before? Existing chains (set up before the rule) never block an unrelated edit.
 */
export function wouldNestTooDeep(groups, groupId, optionId, toId) {
  if (!toId) return false;
  const before = new Set(deepChains(groups).map((c) => `${c.parentId}|${c.childId}|${c.grandId}`));
  const after = listOf(groups).map((g) => (g && g.id === groupId
    ? { ...g, options: listOf(g.options).map((o) => (o && o.id === optionId ? { ...o, subGroupId: toId, sub_group_id: toId } : o)) }
    : g));
  return deepChains(after).some((c) => !before.has(`${c.parentId}|${c.childId}|${c.grandId}`));
}

/** The Multi site menu keeps options apart from groups: put them back together for the checks above.
 *  A removed option or group (archived) asks nothing at any site, so it never counts. */
export function centralGroups(central) {
  const byGroup = new Map();
  for (const o of listOf(central && central.options)) {
    if (!o || o.archived) continue;
    if (!byGroup.has(o.group_id)) byGroup.set(o.group_id, []);
    byGroup.get(o.group_id).push(o);
  }
  return listOf(central && central.groups).filter((g) => g && !g.archived).map((g) => ({ id: g.id, name: g.name, options: byGroup.get(g.id) || [] }));
}

/**
 * The chains two deep a change ADDS, judged on a site's own groups (Back Office shape) before and
 * after: what customers at that site would really be asked. Returns the new chains.
 */
export function newChains(beforeGroups, afterGroups) {
  const key = (c) => `${c.parentId}|${c.childId}|${c.grandId}`;
  const before = new Set(deepChains(beforeGroups).map(key));
  return deepChains(afterGroups).filter((c) => !before.has(key(c)));
}

/** Words for each chain, for a refusal or a warning list. */
export const chainWords = (c) => `"${c.grandName}" opens inside "${c.childName}", which already opens inside "${c.parentName}".`;

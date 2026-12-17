// src/lib/stepsDraft.js
//
// 5.12.317: steps typed and not saved are kept in this browser tab (sessionStorage) as they are typed, so a
// press on another page, a reload or a dropped connection never loses them. The Steps page puts them back and
// says so; saving them, undoing them or choosing to leave without them clears them.

const KEY = 'servos-steps-draft:';
const box = () => { try { return globalThis.sessionStorage || null; } catch { return null; } };

export function keepStepsDraft(recipeId, steps, version) {
  if (!recipeId) return;
  try { box()?.setItem(KEY + recipeId, JSON.stringify({ steps, version })); } catch { /* a full or private browser: as before */ }
}
export function readStepsDraft(recipeId) {
  try {
    const d = JSON.parse(box()?.getItem(KEY + recipeId) || 'null');
    return d && Array.isArray(d.steps) && d.version != null ? d : null;
  } catch { return null; }
}
export function dropStepsDraft(recipeId) {
  try { box()?.removeItem(KEY + recipeId); } catch { /* nothing to drop */ }
}

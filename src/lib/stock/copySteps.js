// src/lib/stock/copySteps.js
//
// 5.12.317: a Clone carries the photos and videos of the steps too. The copy is made from the words of the
// method (the save every version of the app knows), so the steps are there already; this puts the pictures on.
// The files are shared by the two recipes: nothing is uploaded again, and nothing is taken from the first.

import { stepsOf } from '../recipeSteps.js';

export const PICTURES_NOT_COPIED = 'The photos and videos on its steps were not copied. Add them on its Steps.';

/** Put the steps of the recipe read in `detail` on the copy `newId`. '' when done (or nothing to do), else words. */
export async function copySteps(api, detail, newId) {
  const steps = stepsOf(detail?.recipe);
  if (!newId || detail?.steps_version == null || !steps.some((s) => s.media)) return '';
  const r = await api.recipeDetail(newId);
  if (r.error || r.data?.steps_version == null) return PICTURES_NOT_COPIED;
  const saved = await api.saveRecipeSteps(newId, steps, r.data.steps_version);
  return saved.error ? PICTURES_NOT_COPIED : '';
}

// src/components/StepsButton.jsx
//
// The Steps button of any line a kitchen makes (5.12.317): the Prep list, Batches, the central kitchen's
// plan, and the same lists on the Manager app. It opens the recipe one step at a time (FollowRecipe) with the
// amounts for what that line makes:
//   making, times   worked out already (a Prep line: followingOf), or
//   make            { qty, unit }, worked out against what the recipe makes when its card is read
// The look comes from the list it sits in (style).

import { useState } from 'react';
import FollowRecipe from './FollowRecipe';
import { Icon } from './ServOSIcons';

const base = { display: 'inline-flex', gap: 8, alignItems: 'center', justifyContent: 'center', minHeight: 44, padding: '0 14px', borderRadius: 12, border: '1px solid var(--bdr2)', background: 'transparent', color: 'var(--t1)', cursor: 'pointer', fontFamily: 'inherit', fontSize: 16, fontWeight: 600, whiteSpace: 'nowrap', flexShrink: 0 };

export default function StepsButton({ client, locationId, recipeId, title, making = '', times, make = null, style }) {
  const [open, setOpen] = useState(false);
  if (!recipeId || !locationId) return null;
  return (
    <>
      <button type="button" style={{ ...base, ...style }} aria-label={`${title}: the steps`} onClick={(e) => { e.stopPropagation(); setOpen(true); }}><Icon name="steps" size={20} />Steps</button>
      {open && <FollowRecipe client={client} locationId={locationId} recipeId={recipeId} title={title} making={making} times={times} make={make} onClose={() => setOpen(false)} />}
    </>
  );
}

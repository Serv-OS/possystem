// src/components/RecipeStepsList.jsx
//
// A recipe's steps as a list on a recipe card (5.12.317): section headings, the numbered steps, and a mark
// on a step that has a photo or a video. Every card shows it the same way (Back Office, the POS item info,
// the Manager app, the kitchen screen); the size and colours come from the card it sits on. The photos open
// in FollowRecipe, one step at a time.

import { stepRows } from '../lib/recipeSteps';
import { Icon } from './ServOSIcons';

export default function RecipeStepsList({ steps, size = 16, color = 'var(--t1)', quiet = 'var(--t2)', gap = 10, font }) {
  return (
    <div style={{ display: 'grid', gap, fontSize: size, color, lineHeight: 1.5, ...(font ? { fontFamily: font } : {}) }}>
      {stepRows(steps).map((r) => (r.kind === 'heading'
        ? <div key={r.id} role="heading" aria-level={4} style={{ fontWeight: 800, marginTop: gap / 2 }}>{r.text}</div>
        : (
          <div key={r.id} style={{ display: 'grid', gridTemplateColumns: `${size * 1.8}px minmax(0, 1fr) auto`, gap: 8, alignItems: 'start' }}>
            <span style={{ fontWeight: 700, color: quiet, fontVariantNumeric: 'tabular-nums' }}>{r.n}</span>
            <span style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>{r.text || 'See the picture'}</span>
            {r.media ? <span title={r.media.type === 'video' ? 'Has a video' : 'Has a photo'} style={{ color: quiet, paddingTop: size / 6 }}><Icon name={r.media.type === 'video' ? 'play' : 'image'} size={size * 1.2} /></span> : <span />}
          </div>
        )))}
    </div>
  );
}

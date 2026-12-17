// src/backoffice/sections/produce/OneSiteRecipeTools.jsx
//
// 5.12.304 (owner's rule, 14 Dec 2026: no feature only for many sites): the tools a saved recipe has on
// the company recipe page, for a one site company, under the recipe on the Recipes screen:
//   Steps (5.12.317: photos and videos), Options (a dish: oat milk replaces whole milk), Make sizes, Clone,
//   Recipe card, Changes.
// Each is the company component, fed by the company read of this recipe (stock_recipe_detail), so a
// one site recipe and a many site recipe are edited by the same code. Make sizes and Clone copy the
// SAVED lines, so they wait while the screen holds changes that are not saved.
// After a change: Options refreshes only the company read (onDetailChanged), so the recipe on screen and
// any change to it that is not saved stay as they are; Make sizes reloads the screen keeping the open
// recipe (onChanged); Clone opens the copy (onOpenRecipe, one reload, so two never race).

import { useCallback, useState } from 'react';
import { useStore } from '../../../store';
import { toolsFor, sizesDoneWords, toolsWaitWords } from '../../../lib/stock/oneSiteRecipeTools';
import { Btn, uiSv as ui } from '../stock/stockUi';
import RecipeOptionsEditor from './RecipeOptionsEditor';
import MakeSizesModal from './MakeSizesModal';
import OneSiteCloneModal from './OneSiteCloneModal';
import RecipeStepsTab from './RecipeStepsTab';
import RecipeCardTab from './RecipeCardTab';
import RecipeChangesTab from './RecipeChangesTab';

// state: 'loading' | 'error' | 'ready' (RecipesSite's company read); why: what stopped it ('update' when the
// database has no join yet, the database's words when the join refused, null when the read failed).
// madeName: the name of the made item a prep or batch produces (the Clone box says the copy makes it too).
export default function OneSiteRecipeTools({ draft, detail, state = 'ready', why = null, siteId, locked = false, isSaved = true, products = [], madeName = '', onChanged, onDetailChanged, onOpenRecipe, onStepsDirty, onStepsSaving }) {
  const showToast = useStore((s) => s.showToast);
  const [panel, setPanel] = useState(null);   // 'steps' | 'options' | 'card' | 'changes' | null
  const [stepsFor, setStepsFor] = useState(null);   // the recipe whose steps were opened: they stay as they were left while another tool is read
  const [stepsDirty, setStepsDirty] = useState(false);
  const dirtySteps = useCallback((v) => { setStepsDirty(v); onStepsDirty?.(v); }, [onStepsDirty]);
  const [modal, setModal] = useState(null);   // 'sizes' | 'clone' | null
  const say = (words, tone = 'success') => { try { showToast?.(words, tone); } catch { /* no toast, no harm */ } };
  const tools = toolsFor(draft, detail);
  if (!draft?.id) return null;
  if (!tools.saved) {
    return <div style={{ ...ui.sub, marginTop: 16 }} data-testid="onesite-recipe-tools-wait">{toolsWaitWords(state === 'loading' ? 'loading' : 'error', why)}</div>;
  }
  const waits = !isSaved;
  const stepsWait = stepsDirty && stepsFor === detail.recipe.id;   // a copy is made from what is saved
  const toggle = (p) => { setPanel((cur) => (cur === p ? null : p)); if (p === 'steps') setStepsFor(detail.recipe.id); };
  return (
    <div style={{ marginTop: 22, paddingTop: 16, borderTop: '1px solid var(--bdr)' }} data-testid="onesite-recipe-tools">
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <Btn kind={panel === 'steps' ? 'primary' : 'soft'} onClick={() => toggle('steps')}>Steps</Btn>
        {tools.options && <Btn kind={panel === 'options' ? 'primary' : 'soft'} onClick={() => toggle('options')}>Options</Btn>}
        <Btn kind={panel === 'card' ? 'primary' : 'soft'} onClick={() => toggle('card')}>Recipe card</Btn>
        <Btn kind={panel === 'changes' ? 'primary' : 'soft'} onClick={() => toggle('changes')}>Changes</Btn>
        <span style={{ flex: 1 }} />
        {!locked && <Btn kind="soft" disabled={waits || stepsWait || !(detail?.lines || []).length} onClick={() => setModal('sizes')}>Make sizes</Btn>}
        {!locked && <Btn kind="soft" disabled={waits || stepsWait} onClick={() => setModal('clone')}>Clone</Btn>}
      </div>
      {!waits && stepsWait && !locked && <div style={{ ...ui.sub, marginTop: 6 }}>Save the steps first. Make sizes and Clone copy what is saved.</div>}
      {waits && !locked && <div style={{ ...ui.sub, marginTop: 6 }}>Save the recipe first. Make sizes and Clone copy what is saved.</div>}
      <div style={{ marginTop: 12 }}>
        {stepsFor === detail.recipe.id && (
          <div hidden={panel !== 'steps'}>
            <RecipeStepsTab key={detail.recipe.id} detail={detail} editable={!locked} waits={waits} siteId={siteId} onSaved={onChanged} onDirty={dirtySteps} onSaving={onStepsSaving} />
          </div>
        )}
        {panel === 'options' && tools.options && <RecipeOptionsEditor detail={detail} editable={!locked} reload={onDetailChanged} oneSite />}
        {panel === 'card' && <RecipeCardTab detail={detail} focusSiteId={siteId} onSteps={() => toggle('steps')} />}
        {panel === 'changes' && <RecipeChangesTab recipeId={detail.recipe.id} />}
      </div>
      {modal === 'sizes' && (
        <MakeSizesModal detail={detail} oneSite onClose={() => setModal(null)}
          onDone={(res) => { setModal(null); const kind = detail.recipe.kind || 'dish'; say(sizesDoneWords((res?.recipes || []).length, kind), kind === 'dish' ? 'success' : 'warning'); onChanged?.(); }} />
      )}
      {modal === 'clone' && (
        <OneSiteCloneModal detail={detail} siteId={siteId} products={products} madeName={madeName} onClose={() => setModal(null)}
          onDone={(companyRef) => { setModal(null); onOpenRecipe?.(companyRef); }} />
      )}
    </div>
  );
}

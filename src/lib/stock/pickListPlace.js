// 5.12.264: where the list under a product search box is drawn (see RecipeLinesEditor SearchPick).
// At least 520px wide, as tall as the room allows, opening upwards near the bottom of the screen.
export const PICK_ROWS = 50;
export const PICK_MIN_WIDTH = 520;
export const PICK_MAX_HEIGHT = 520;

/** Where the list goes for a box at `rect` in a window `vw` by `vh`. Pure, so it is tested. */
export function pickListPlace(rect, vw, vh) {
  const gap = 6, edge = 12;
  const width = Math.min(Math.max(rect.width, PICK_MIN_WIDTH), vw - edge * 2);
  const left = Math.max(edge, Math.min(rect.left, vw - width - edge));
  const below = vh - rect.bottom - gap - edge;
  const above = rect.top - gap - edge;
  const up = below < 280 && above > below;
  const maxHeight = Math.max(160, Math.min(PICK_MAX_HEIGHT, up ? above : below));
  return up
    ? { left, width, maxHeight, bottom: vh - rect.top + gap }
    : { left, width, maxHeight, top: rect.bottom + gap };
}

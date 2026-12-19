// 19 Dec 2026: the Back Office fits the screen it is on.
// Peter: "people on smaller or older screens everything is just super zoomed in" and "it should
// auto adjust based on the screen size rather than fixed, like a rule for element font size based
// on screen resolution".
//
// The rule: the Back Office is drawn at full size on a window of 1600 by 1000 or bigger (the size
// it was designed and checked on). On a smaller window everything (text, buttons, gaps) shrinks in
// step with the window, never below 72%. Width and height both count, so a short wide laptop
// shrinks too. It follows the window as it is resized. Only the Back Office: the POS, kiosk,
// kitchen screens and customer pages never call this.
//
// It works by zooming the whole page. Browsers then report positions (getBoundingClientRect,
// clientX) on the screen's scale while a style value is on the page's scale, and Safari and
// Chrome differ in places. So nothing is assumed: applyBoFit measures how this browser reports a
// 100px box and the window, and code that places a pop up at a measured spot converts with
// boToPage(). Off the Back Office the scale stays 1 and boToPage changes nothing.

export const BO_FIT = Object.freeze({ refWidth: 1600, refHeight: 1000, min: 0.72, max: 1 });

/** The scale for a window `w` by `h` (CSS pixels), in steps of 0.01. Pure, so it is tested. */
export function boFitScale(w, h, rule = BO_FIT) {
  if (!(w > 0) || !(h > 0)) return 1;
  const s = Math.min(w / rule.refWidth, h / rule.refHeight);
  return Math.round(Math.min(rule.max, Math.max(rule.min, s)) * 100) / 100;
}

// How this browser reports positions while the page is zoomed: rect pixels per page pixel, and
// the window in rect pixels. Measured each time the scale is applied.
let state = { scale: 1, rectPerPx: 1, vw: null, vh: null };

export function boFitState() { return state; }

/** A measured rect (or point) on the page's own scale, plus the window size on that scale. */
export function boToPage(rect) {
  const k = state.rectPerPx || 1;
  const vw = (state.vw != null ? state.vw : (typeof window !== 'undefined' ? window.innerWidth : 1024)) / k;
  const vh = (state.vh != null ? state.vh : (typeof window !== 'undefined' ? window.innerHeight : 768)) / k;
  if (!rect) return { vw, vh, k };
  const out = { vw, vh, k };
  for (const key of ['left', 'top', 'right', 'bottom', 'width', 'height', 'x', 'y']) {
    if (typeof rect[key] === 'number') out[key] = rect[key] / k;
  }
  return out;
}

/** A measured distance (clientX minus a rect edge, say) on the page's own scale. */
export function boPx(n) { return n / (state.rectPerPx || 1); }

function measure(doc, win) {
  const body = doc.body;
  if (!body) return { rectPerPx: 1, vw: win.innerWidth, vh: win.innerHeight };
  const box = doc.createElement('div');
  box.style.cssText = 'position:absolute;left:0;top:0;width:100px;height:10px;visibility:hidden;pointer-events:none';
  const screen = doc.createElement('div');
  screen.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;visibility:hidden;pointer-events:none';
  body.appendChild(box); body.appendChild(screen);
  const b = box.getBoundingClientRect();
  const s = screen.getBoundingClientRect();
  body.removeChild(box); body.removeChild(screen);
  return { rectPerPx: b.width > 0 ? b.width / 100 : 1, vw: s.width || win.innerWidth, vh: s.height || win.innerHeight };
}

/** Zooms the page to fit this window. Returns the scale used. */
export function applyBoFit(doc = document, win = window) {
  const scale = boFitScale(win.innerWidth, win.innerHeight);
  const root = doc.documentElement;
  root.style.zoom = scale === 1 ? '' : String(scale);
  root.style.setProperty('--bo-zoom', String(scale));
  const m = measure(doc, win);
  state = { scale, rectPerPx: m.rectPerPx, vw: m.vw, vh: m.vh };
  // One percent of the window's height and width on the page's own scale, for full height layouts
  // (a plain 100vh would be drawn shorter than the window while the page is zoomed).
  root.style.setProperty('--bo-vh', `${(m.vh / (m.rectPerPx || 1)) / 100}px`);
  root.style.setProperty('--bo-vw', `${(m.vw / (m.rectPerPx || 1)) / 100}px`);
  root.setAttribute('data-bo-fit', String(scale));
  return scale;
}

/** Puts the page back to full size (leaving the Back Office). */
export function clearBoFit(doc = document) {
  const root = doc.documentElement;
  root.style.zoom = '';
  root.style.removeProperty('--bo-zoom');
  root.style.removeProperty('--bo-vh');
  root.style.removeProperty('--bo-vw');
  root.removeAttribute('data-bo-fit');
  state = { scale: 1, rectPerPx: 1, vw: null, vh: null };
}

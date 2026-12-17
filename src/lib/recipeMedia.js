// src/lib/recipeMedia.js
//
// The photos and videos on a recipe's steps (5.12.317), through the recipe-media function: the bucket is
// private, so a file is shown by a link the function signs after the database has said yes to the caller.
// The Supabase client is passed in (Back Office's, the kitchen screen's, the Manager app's), and no call
// here throws: each answers { ..., error } with words a screen can show.

import { asItIsProblem, isHevc, mediaCheck, videoProblem } from './recipeSteps.js';
import { needsShrink, shrinkVideo } from './shrinkVideo.js';

const BUCKET = 'recipe-media';
const LONG_SIDE = 1600;       // a photo is made this size at most: sharp on a tablet, quick on kitchen WiFi
const TRY_AGAIN = 'The photo or video did not upload. Check the connection and try again.';

async function call(client, body) {
  if (!client?.functions?.invoke) return { error: 'Photos and videos need a connection.' };
  try {
    const { data, error } = await client.functions.invoke('recipe-media', { body });
    if (data?.ok) return data;
    let words = data?.error || '';
    if (!words && typeof error?.context?.json === 'function') words = (await error.context.json().catch(() => null))?.error || '';
    return { error: words || 'The photos and videos are not available right now.' };
  } catch {
    return { error: 'The photos and videos are not available right now.' };
  }
}

/** Links for every file on one recipe: { urls: { path: link }, error }. */
export async function mediaLinks(client, { locationId = null, menuItemId = null, recipeId = null } = {}) {
  const r = await call(client, { action: 'links', location_id: locationId, menu_item_id: menuItemId, recipe_id: recipeId });
  return { urls: r.urls || {}, error: r.error || '' };
}

async function smallerPhoto(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();   // the browser turns a phone's photo the right way up here
    const k = Math.min(1, LONG_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((done) => { c.toBlob(done, 'image/jpeg', 0.85); });
  } catch { return null; } finally { URL.revokeObjectURL(url); }
}

/** A video's length and whether it has a picture this browser can show. */
function readVideo(file) {
  return new Promise((done) => {
    const url = URL.createObjectURL(file);
    const v = document.createElement('video');
    const end = (r) => { clearTimeout(t); URL.revokeObjectURL(url); v.removeAttribute('src'); done(r); };
    const t = setTimeout(() => end({}), 8000);   // says nothing: the upload goes on
    v.preload = 'metadata'; v.muted = true; v.playsInline = true;
    v.onloadedmetadata = () => end({ seconds: Number.isFinite(v.duration) ? v.duration : null, hasPicture: v.videoWidth > 0 });
    v.onerror = () => end({ hasPicture: false });
    v.src = url;
  });
}

async function hevcFile(file) {
  // the format's name sits in the index, at the start or the end of the file
  const part = 2 * 1024 * 1024;
  for (const b of [file.slice(0, part), file.size > part ? file.slice(-part) : null]) {
    if (b && isHevc(new Uint8Array(await b.arrayBuffer()))) return true;
  }
  return false;
}

/**
 * One photo or video for a step: checked, made smaller, uploaded. { media: { path, type }, preview, error }.
 * onProgress(0 to 1) while a video is made smaller (it takes as long as the video).
 * Nothing is on the recipe until its steps are saved.
 */
export async function uploadMedia(client, recipeId, file, onProgress) {
  const kind = mediaCheck(file);
  if (kind.error) return { error: kind.error };
  try {
    let body = file; let ext = kind.ext; let mime = kind.mime;
    if (kind.type === 'image') {
      body = await smallerPhoto(file);
      if (!body) return { error: 'This photo does not open here. Save it as a JPEG and try again.' };
      ext = 'jpg'; mime = 'image/jpeg';
    } else {
      const seen = await readVideo(file);
      const hevc = await hevcFile(file);
      // a browser that cannot open the iPhone's format says nothing about the file, only about itself
      const words = hevc && seen.hasPicture === false ? asItIsProblem({ hevc }) : videoProblem(seen);
      if (words) return { error: words };
      if (needsShrink({ size: file.size, seconds: seen.seconds, hevc })) {
        const small = await shrinkVideo(file, onProgress);
        if (small && (hevc || small.size < file.size)) { body = small; ext = 'mp4'; mime = 'video/mp4'; }
      }
      if (body === file) { const no = asItIsProblem({ size: file.size, hevc }); if (no) return { error: no }; }
    }
    const place = await call(client, { action: 'upload', recipe_id: recipeId, ext });
    if (place.error) return { error: place.error };
    const { error } = await client.storage.from(BUCKET).uploadToSignedUrl(place.path, place.token, new File([body], `step.${ext}`, { type: mime }), { contentType: mime });
    if (error) return { error: /size|large/i.test(error.message || '') ? 'This file is too big.' : TRY_AGAIN };
    return { media: { path: place.path, type: kind.type }, preview: URL.createObjectURL(body), error: '' };
  } catch {
    return { error: TRY_AGAIN };
  }
}

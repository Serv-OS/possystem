// src/lib/shrinkVideo.js
//
// A phone's video made small enough for a kitchen (5.12.317). An iPhone films about 60 to 130 MB a minute,
// often in a format many Android tablets cannot play (HEVC). This plays the file once, unseen and unheard, and
// records it again at 720p as an H.264 MP4: about 20 MB a minute, and it plays everywhere. It takes as long as
// the video. Null when this browser cannot do it: the caller then sends the file as it is, or says why not.

const SIDE = 1280;
const VIDEO_BITS = 2_500_000;
const AUDIO_BITS = 96_000;
const TYPES = ['video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/mp4;codecs=avc1,mp4a.40.2', 'video/mp4;codecs=h264,aac', 'video/mp4'];

/** The MP4 recording this browser can make, or ''. */
export function recordType(R = globalThis.MediaRecorder) {
  if (typeof R?.isTypeSupported !== 'function') return '';
  return TYPES.find((t) => R.isTypeSupported(t)) || '';
}

/** The size to record: at most 1280 on the long side, even numbers (H.264 needs them). */
export function shrinkSize(w, h) {
  const k = Math.min(1, SIDE / Math.max(w, h));
  const even = (n) => Math.max(2, Math.round((n * k) / 2) * 2);
  return { w: even(w), h: even(h) };
}

/** True when a video is worth making smaller: HEVC, or more than 3 MB for every 10 seconds. */
export const needsShrink = ({ size, seconds, hevc }) => !!hevc || size > Math.max(8 * 1024 * 1024, ((seconds || 60) / 10) * 3 * 1024 * 1024);

/** A smaller MP4 of the file, or null. onProgress(0 to 1) as it plays. */
export async function shrinkVideo(file, onProgress = () => {}) {
  const type = recordType();
  if (!type || typeof HTMLCanvasElement === 'undefined' || !HTMLCanvasElement.prototype.captureStream) return null;
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  let audio = null; let timer = null; let rec = null; let tracks = [];
  try {
    v.playsInline = true; v.preload = 'auto'; v.src = url;
    await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = no; setTimeout(no, 15000); });
    const { w, h } = shrinkSize(v.videoWidth, v.videoHeight);
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d', { alpha: false });
    ctx.drawImage(v, 0, 0, w, h);
    const stream = c.captureStream(30);
    try {
      // the sound goes into the recording, not out of the speakers
      audio = new (window.AudioContext || window.webkitAudioContext)();
      await Promise.race([audio.resume(), new Promise((r) => { setTimeout(r, 1000); })]);
      const out = audio.createMediaStreamDestination();
      audio.createMediaElementSource(v).connect(out);
      for (const t of out.stream.getAudioTracks()) stream.addTrack(t);
    } catch { v.muted = true; }
    tracks = stream.getTracks();
    rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: VIDEO_BITS, audioBitsPerSecond: AUDIO_BITS });
    const parts = [];
    rec.ondataavailable = (e) => { if (e.data?.size) parts.push(e.data); };
    const stopped = new Promise((ok, no) => { rec.onstop = ok; rec.onerror = no; });
    rec.start(1000);
    const started = v.play();
    if (started?.catch) await started.catch(() => { v.muted = true; return v.play(); });
    await new Promise((ok, no) => {
      // a timer, not the screen's own clock: it goes on when the tab is behind another
      let was = -1; let still = 0;
      timer = setInterval(() => {
        ctx.drawImage(v, 0, 0, w, h);
        if (v.duration > 0) onProgress(Math.min(1, v.currentTime / v.duration));
        still = v.currentTime === was ? still + 1 : 0; was = v.currentTime;
        if (still > 450) no(new Error('stuck'));   // 15 seconds with no picture
      }, 33);
      v.onended = ok; v.onerror = no;
    });
    rec.stop();
    await stopped;
    const blob = new Blob(parts, { type: 'video/mp4' });
    return blob.size > 1000 ? blob : null;
  } catch {
    return null;
  } finally {
    clearInterval(timer);
    try { if (rec && rec.state !== 'inactive') rec.stop(); } catch { /* it had stopped */ }
    for (const t of tracks) t.stop();
    audio?.close?.().catch(() => {});
    v.removeAttribute('src'); URL.revokeObjectURL(url);
  }
}

import { captionAt, captionState, drawCaption, layout, toCaptions } from './captions.js';

const post = async (url, body, signal) => {
  const r = await fetch(url, { method: 'POST', body, signal });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Export failed');
  return data;
};

/** Draws every caption frame and streams them to ffmpeg. Returns the download URL. */
export async function exportVideo(project, style, onProgress, signal) {
  const { width: W, height: H, fps, duration, id } = project;
  const caps = toCaptions(project.words);
  const probe = new OffscreenCanvas(8, 8).getContext('2d');
  const lays = caps.map((c) => layout(probe, c, style, W, H));
  const pad = 50 * (Math.min(W, H) / 1080);
  let top = Math.max(0, Math.floor(Math.min(...lays.map((l) => l.box.y)) - pad));
  let bottom = Math.min(H, Math.ceil(Math.max(...lays.map((l) => l.box.y + l.box.h)) + pad));
  if (bottom - top < 2) { top = 0; bottom = H; }
  top -= top % 2;
  const band = bottom - top;

  const canvas = new OffscreenCanvas(W, band);
  const ctx = canvas.getContext('2d');
  const base = `/api/projects/${id}/export`;
  const { id: job } = await post(base, JSON.stringify({ top, height: band }), signal);
  const total = Math.ceil(duration * fps) + 1;
  try {
    let parts = [], bytes = 0, last = null, repeat = 0, png = null;
    const flushImage = () => {
      if (!repeat) return;
      const head = new Uint32Array([repeat, png.byteLength]);
      parts.push(head, png);
      bytes += 8 + png.byteLength;
      repeat = 0;
    };
    for (let n = 0; n < total; n++) {
      signal?.throwIfAborted();
      const t = n / fps;
      const i = captionAt(caps, t);
      const key = i < 0 ? 'blank' : i + ':' + captionState(caps[i], style, t).join();
      if (key !== last) {
        flushImage();
        ctx.clearRect(0, 0, W, band);
        if (i >= 0) {
          ctx.save();
          ctx.translate(0, -top);
          drawCaption(ctx, caps[i], style, t, W, H, lays[i]);
          ctx.restore();
        }
        png = await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer();
        last = key;
      }
      repeat++;
      if (bytes > 4e6 || repeat >= 150) {
        flushImage();
        last = null;
        await post(`${base}/${job}/frames`, new Blob(parts), signal);
        parts = []; bytes = 0;
        onProgress(n / total);
      }
    }
    flushImage();
    if (parts.length) await post(`${base}/${job}/frames`, new Blob(parts), signal);
    onProgress(0.99);
    const { file } = await post(`${base}/${job}/finish`, null, signal);
    return `${base}/${file}`;
  } catch (e) {
    fetch(`${base}/${job}`, { method: 'DELETE' }).catch(() => {});
    throw e;
  }
}

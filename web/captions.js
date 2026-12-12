// Caption model and the three templates. The preview and the export both draw
// through drawCaption(), so the exported video always matches the editor.

export const TEMPLATES = {
  irfan: {
    name: 'Irfan Junejo',
    hint: 'Cream caps, two justified lines, words blur in',
    sample: 'Hello jee main hoon Irfan Junejo',
    defaults: { color: '#FBEEC9', accent: '#FBEEC9', size: 100, x: 50, y: 70, perCaption: 5 },
    colors: [['color', 'Text'], ['accent', 'Bottom line']],
  },
  gfx: {
    name: 'GFX Mentor',
    hint: 'One giant orange word, small serif around it',
    sample: 'Aaj hum seekhenge Photoshop bilkul free',
    defaults: { color: '#FFFFFF', accent: '#FF9D0A', size: 100, x: 50, y: 68, perCaption: 5 },
    colors: [['color', 'Small words'], ['accent', 'Big word']],
  },
  ali: {
    name: 'Ali Abdaal',
    hint: 'White box, words darken as they are spoken',
    sample: 'Productivity ka asli matlab',
    defaults: { color: '#141414', accent: '#FFFFFF', size: 100, x: 50, y: 74, perCaption: 4 },
    colors: [['color', 'Text'], ['accent', 'Box']],
  },
};

export const defaultStyle = (id = 'irfan') => ({ template: id, ...TEMPLATES[id].defaults });

const FONTS = {
  irfanTop: (s) => `500 ${s}px "Boli Inter Tight"`,
  irfanBottom: (s) => `700 ${s}px "Boli Inter Tight"`,
  gfxBig: (s) => `400 ${s}px "Boli Anton"`,
  gfxSmall: (s) => `700 ${s}px "Boli Bodoni"`,
  ali: (s) => `600 ${s}px "Boli Poppins"`,
};

export async function loadFonts() {
  await Promise.all(Object.values(FONTS).map((f) => document.fonts.load(f(40), 'Aa')));
}

// ---------- captions from words ----------
// A word is {t, s, e, brk?, key?}. `brk` marks the first word of a caption.

/** Break at sentences and pauses, then split long stretches evenly so no word is left alone. */
export function autoBreak(words, perCaption) {
  let from = 0;
  words.forEach((w, i) => {
    const next = words[i + 1];
    if (next && !/[.?!।]["')]?$/.test(w.t) && next.s - w.e <= 0.6) return;
    const n = i + 1 - from, groups = Math.ceil(n / perCaption);
    const starts = new Set(Array.from({ length: groups }, (_, g) => from + Math.round((g * n) / groups)));
    for (let k = from; k <= i; k++) words[k].brk = starts.has(k);
    from = i + 1;
  });
  return words;
}

export function toCaptions(words) {
  const caps = [];
  words.forEach((w, i) => {
    if (i === 0 || w.brk) caps.push({ from: i, words: [] });
    caps[caps.length - 1].words.push(w);
  });
  caps.forEach((c, i) => {
    c.to = c.from + c.words.length;
    c.start = c.words[0].s;
    const last = Math.max(...c.words.map((w) => w.e));
    const next = caps[i + 1] ? caps[i + 1].words[0].s : Infinity;
    c.end = Math.max(c.start + 0.05, Math.min(last + 0.35, next));
  });
  return caps;
}

export function captionAt(caps, t) {
  let lo = 0, hi = caps.length - 1, hit = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (caps[mid].start <= t) { hit = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return hit >= 0 && t < caps[hit].end ? hit : -1;
}

/** Replace a caption's text. Unchanged words keep their timing; changed ones share the gap. */
export function retime(oldWords, text) {
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === oldWords.length) return oldWords.map((w, i) => ({ ...w, t: tokens[i] }));
  let a = 0;
  while (a < tokens.length && a < oldWords.length && tokens[a] === oldWords[a].t) a++;
  let b = 0;
  while (b < tokens.length - a && b < oldWords.length - a
    && tokens[tokens.length - 1 - b] === oldWords[oldWords.length - 1 - b].t) b++;
  let keepA = a, keepB = b;
  // Pure insertion has no gap of its own, so borrow the neighbouring word's time.
  if (oldWords.length - a - b === 0 && tokens.length > a + b) { if (a) keepA--; else if (b) keepB--; }
  const mid = oldWords.slice(keepA, oldWords.length - keepB);
  const fresh = tokens.slice(keepA, tokens.length - keepB);
  const spread = mid.length && fresh.length ? spreadWords(fresh, mid[0].s, mid[mid.length - 1].e) : [];
  const out = [...oldWords.slice(0, keepA), ...spread, ...oldWords.slice(oldWords.length - keepB)]
    .map((w) => ({ ...w }));
  if (out.length) out[0].brk = oldWords[0].brk;
  return out;
}

export function spreadWords(tokens, start, end) {
  const weight = tokens.map((t) => t.length + 2);
  const total = weight.reduce((x, y) => x + y, 0);
  let at = start;
  return tokens.map((t, i) => {
    const s = at;
    at += ((end - start) * weight[i]) / total;
    return { t, s: +s.toFixed(3), e: +at.toFixed(3) };
  });
}

// ---------- layout ----------

const unit = (W, H) => Math.min(W, H) / 1080;
const measure = (ctx, font, text, spacing = 0) => {
  ctx.font = font;
  ctx.letterSpacing = spacing + 'px';
  return ctx.measureText(text).width;
};

function layoutIrfan(ctx, cap, st, W, H) {
  const u = unit(W, H);
  const words = cap.words.map((w) => w.t.toUpperCase());
  const maxW = Math.min(W * 0.86, 1000 * u);
  let big = 92 * u * (st.size / 100);
  const build = (size) => {
    const row = (from, to, bottom, grow = 1) => {
      const s = bottom ? size * grow : size * 0.78;
      const font = (bottom ? FONTS.irfanBottom : FONTS.irfanTop)(s);
      const sp = -0.02 * s;
      const widths = words.slice(from, to).map((t) => measure(ctx, font, t, sp));
      const gap = s * 0.26;
      return { from, font, s, sp, widths, gap, bottom, w: widths.reduce((x, y) => x + y, 0) + gap * (widths.length - 1) };
    };
    if (words.length <= 2) return [row(0, words.length, true)];
    let best = null;
    for (let k = 1; k < words.length; k++) {
      const rows = [row(0, k, false), row(k, words.length, true)];
      // A short bottom line grows to fill the width instead of spacing out.
      if (rows[1].w < rows[0].w) rows[1] = row(k, words.length, true, Math.min(1.7, rows[0].w / rows[1].w));
      const wide = Math.max(rows[0].w, rows[1].w);
      const loose = rows.map((r) => (wide - r.w) * (r.widths.length === 1 ? 2.2 : 1));
      const score = wide + loose[0] + loose[1] * 1.3;
      if (!best || score < best.score) best = { rows, score };
    }
    return best.rows;
  };
  let rows = build(big);
  const wide = Math.max(...rows.map((r) => r.w));
  if (wide > maxW) { big *= maxW / wide; rows = build(big); }
  const block = Math.max(...rows.map((r) => r.w));
  const heights = rows.map((r) => r.s * 0.98);
  const total = heights.reduce((x, y) => x + y, 0);
  const cx = (W * st.x) / 100;
  let y = (H * st.y) / 100 - total / 2;
  const items = [];
  rows.forEach((r, ri) => {
    const n = r.widths.length;
    const gap = n > 1 ? r.gap + (block - r.w) / (n - 1) : 0;
    let x = cx - (n > 1 ? block : r.w) / 2;
    r.widths.forEach((w, i) => {
      items.push({ i: r.from + i, text: words[r.from + i], x, y: y + heights[ri] / 2, w, font: r.font, sp: r.sp, s: r.s, bottom: r.bottom });
      x += w + gap;
    });
    y += heights[ri];
  });
  return { u, items, box: { x: cx - block / 2, y: (H * st.y) / 100 - total / 2, w: block, h: total } };
}

export function keyIndex(words) {
  const marked = words.findIndex((w) => w.key);
  if (marked >= 0) return marked;
  let best = 0;
  const len = (w) => w.t.replace(/[^\p{L}\p{N}]/gu, '').length;
  words.forEach((w, i) => { if (len(w) >= len(words[best])) best = i; });
  return best;
}

function layoutGfx(ctx, cap, st, W, H) {
  const u = unit(W, H);
  const k = keyIndex(cap.words);
  const maxW = Math.min(W * 0.9, 1020 * u);
  const text = cap.words[k].t.toUpperCase().replace(/[.,;:।]+$/, '');
  let big = 250 * u * (st.size / 100);
  let sp = -0.01 * big;
  let w = measure(ctx, FONTS.gfxBig(big), text, sp);
  if (w > maxW) { big *= maxW / w; sp = -0.01 * big; w = measure(ctx, FONTS.gfxBig(big), text, sp); }
  const cap0 = big * 0.86; // Anton cap height
  const cx = (W * st.x) / 100, cy = (H * st.y) / 100;
  const items = [{ i: k, big: true, text, x: cx - w / 2, y: cy, w, font: FONTS.gfxBig(big), sp, s: big, cap: cap0 }];
  let left = cx - w / 2, right = cx + w / 2, top = cy - cap0 / 2, bottom = cy + cap0 / 2;
  const small = (from, to, above) => {
    if (from >= to) return;
    let s = 70 * u * (st.size / 100);
    const list = cap.words.slice(from, to);
    const row = (size) => {
      const font = FONTS.gfxSmall(size), spc = -0.035 * size, gap = size * 0.24;
      const ws = list.map((x) => measure(ctx, font, x.t, spc));
      return { font, spc, gap, ws, w: ws.reduce((a, b) => a + b, 0) + gap * (ws.length - 1) };
    };
    let r = row(s);
    if (r.w > maxW) { s *= maxW / r.w; r = row(s); }
    // Sits across the edge of the big word, like a lower third tucked into it.
    const y = above ? cy - cap0 / 2 - s * 0.16 : cy + cap0 / 2 + s * 0.2;
    let x = cx - r.w / 2;
    r.ws.forEach((ww, j) => {
      items.push({ i: from + j, text: list[j].t, x, y, w: ww, font: r.font, sp: r.spc, s });
      x += ww + r.gap;
    });
    left = Math.min(left, cx - r.w / 2); right = Math.max(right, cx + r.w / 2);
    top = Math.min(top, y - s * 0.6); bottom = Math.max(bottom, y + s * 0.6);
  };
  small(0, k, true);
  small(k + 1, cap.words.length, false);
  return { u, items, box: { x: left, y: top, w: right - left, h: bottom - top } };
}

function layoutAli(ctx, cap, st, W, H) {
  const u = unit(W, H);
  const s = 50 * u * (st.size / 100);
  const font = FONTS.ali(s), sp = -0.01 * s, gap = s * 0.27;
  const maxW = Math.min(W * 0.82, 900 * u);
  const rows = [];
  cap.words.forEach((word, i) => {
    const w = measure(ctx, font, word.t, sp);
    const row = rows[rows.length - 1];
    if (!row || row.w + gap + w > maxW) rows.push({ w, items: [{ i, text: word.t, w, off: 0 }] });
    else { row.items.push({ i, text: word.t, w, off: row.w + gap }); row.w += gap + w; }
  });
  const lh = s * 1.3, padX = s * 0.5, padY = s * 0.25;
  const w = Math.max(...rows.map((r) => r.w)) + padX * 2;
  const h = rows.length * lh + padY * 2;
  const cx = (W * st.x) / 100, top = (H * st.y) / 100 - h / 2;
  const items = rows.flatMap((r, ri) => r.items.map((it) => ({
    ...it, x: cx - r.w / 2 + it.off, y: top + padY + lh * (ri + 0.5), font, sp, s,
  })));
  return { u, items, box: { x: cx - w / 2, y: top, w, h }, radius: s * 0.22 };
}

export function layout(ctx, cap, st, W, H) {
  ctx.save();
  const out = { irfan: layoutIrfan, gfx: layoutGfx, ali: layoutAli }[st.template](ctx, cap, st, W, H);
  ctx.restore();
  return out;
}

// ---------- drawing ----------

const clamp = (x) => Math.min(1, Math.max(0, x));
const ease = (x) => 1 - (1 - x) ** 3;
const RAMP = { irfan: 0.26, gfx: 0.24, ali: 0.12 };
const LEAD = 0.04; // words land a touch before they are heard

/** How far each word has appeared, 0..1. Equal states draw identical images. */
export function captionState(cap, st, t) {
  return cap.words.map((w) => Math.round(clamp((t + LEAD - w.s) / RAMP[st.template]) * 40) / 40);
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, p) => {
  const x = rgb(a), y = rgb(b);
  return `rgb(${x.map((v, i) => Math.round(v + (y[i] - v) * p)).join(',')})`;
};

/** `scale` is the canvas transform scale: blur and shadow sizes ignore transforms. */
export function drawCaption(ctx, cap, st, t, W, H, lay = layout(ctx, cap, st, W, H), scale = 1) {
  const fx = lay.u * scale;
  const state = captionState(cap, st, t);
  ctx.save();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  if (st.template === 'ali') {
    const b = lay.box;
    ctx.globalAlpha = 0.94;
    ctx.fillStyle = st.accent;
    ctx.shadowColor = 'rgba(0,0,0,.22)';
    ctx.shadowBlur = 18 * fx;
    ctx.shadowOffsetY = 4 * fx;
    ctx.beginPath();
    ctx.roundRect(b.x, b.y, b.w, b.h, lay.radius);
    ctx.fill();
    ctx.globalAlpha = 1;
    ctx.shadowColor = 'transparent';
  }
  // Small GFX words sit on top of the big one, whatever order they are spoken in.
  for (const it of [...lay.items].sort((a, b) => !!b.big - !!a.big)) {
    const raw = state[it.i];
    if (st.template !== 'ali' && raw === 0) continue;
    const p = ease(raw);
    ctx.save();
    ctx.font = it.font;
    ctx.letterSpacing = it.sp + 'px';
    if (st.template === 'ali') {
      ctx.fillStyle = mix(st.color, st.accent, 0.72 * (1 - p));
      ctx.fillText(it.text, it.x, it.y + it.s * 0.35);
    } else if (st.template === 'irfan') {
      ctx.globalAlpha = p;
      if (p < 1) ctx.filter = `blur(${((1 - p) * 14 * fx).toFixed(2)}px)`;
      ctx.shadowColor = 'rgba(0,0,0,.35)';
      ctx.shadowBlur = 16 * fx;
      ctx.fillStyle = it.bottom ? st.accent : st.color;
      ctx.fillText(it.text, it.x, it.y + it.s * 0.36);
    } else if (it.big) {
      const grad = ctx.createLinearGradient(0, -it.cap / 2, 0, it.cap / 2);
      grad.addColorStop(0, mix(st.accent, '#FFFFFF', 0.12));
      grad.addColorStop(0.45, st.accent);
      grad.addColorStop(1, mix(st.accent, '#C22B00', 0.62));
      ctx.translate(it.x + it.w / 2, it.y + (1 - p) * it.cap * 0.18);
      ctx.scale(0.86 + 0.14 * p, 0.86 + 0.14 * p);
      ctx.globalAlpha = p;
      if (p < 1) ctx.filter = `blur(${((1 - p) * 10 * fx).toFixed(2)}px)`;
      ctx.shadowColor = 'rgba(0,0,0,.4)';
      ctx.shadowBlur = 24 * fx;
      ctx.fillStyle = grad;
      ctx.fillText(it.text, -it.w / 2, it.cap / 2);
    } else {
      ctx.globalAlpha = p;
      ctx.translate(0, (1 - p) * it.s * 0.25);
      ctx.fillStyle = st.color;
      const y = it.y + it.s * 0.24;
      ctx.shadowColor = 'rgba(0,0,0,.75)';
      ctx.shadowBlur = 12 * fx;
      ctx.shadowOffsetY = 2 * fx;
      ctx.fillText(it.text, it.x, y);
      ctx.shadowOffsetY = 0;
      ctx.shadowColor = st.color;
      ctx.shadowBlur = 9 * fx;
      ctx.fillText(it.text, it.x, y);
    }
    ctx.restore();
  }
  ctx.restore();
  return lay;
}

// ---------- SRT ----------

const stamp = (t) => {
  const ms = Math.round(t * 1000);
  const p = (n, l = 2) => String(n).padStart(l, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
export const toSrt = (caps) => caps
  .map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.words.map((w) => w.t).join(' ')}\n`)
  .join('\n');

import {
  TEMPLATES, defaultStyle, loadFonts, autoBreak, toCaptions, captionAt, retime, spreadWords,
  keyIndex, layout, drawCaption, toSrt,
} from './captions.js';
import { exportVideo } from './export.js';

const $ = (id) => document.getElementById(id);
const el = (tag, props = {}, ...kids) => {
  const { dataset, ...rest } = props;
  const n = Object.assign(document.createElement(tag), rest);
  Object.assign(n.dataset, dataset);
  n.append(...kids);
  return n;
};
const api = async (path, opts) => {
  const r = await fetch('/api/' + path, opts);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'The server did not respond.');
  return data;
};
const clock = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const fontsReady = loadFonts();

// ---------- home ----------

async function showHome() {
  closeProject();
  $('editor').hidden = true;
  $('home').hidden = false;
  document.title = 'Boli: Hinglish captions';
  const list = await api('projects');
  $('recent').hidden = !list.length;
  $('projects').replaceChildren(...list.map((p) => {
    const state = { preparing: 'Preparing', transcribing: 'Transcribing', error: 'Could not read' }[p.status];
    const thumb = el('img', { alt: '', loading: 'lazy', src: `/api/projects/${p.id}/thumb` });
    thumb.onerror = () => thumb.removeAttribute('src');
    const del = el('button', { textContent: 'Delete', ariaLabel: `Delete ${p.title}` });
    del.onclick = async () => {
      if (del.dataset.sure) { // second click confirms
        await api('projects/' + p.id, { method: 'DELETE' }).catch(homeError);
        showHome();
        return;
      }
      del.dataset.sure = 1;
      del.textContent = 'Delete for good?';
      setTimeout(() => { delete del.dataset.sure; del.textContent = 'Delete'; }, 3000);
    };
    return el('li', {}, el('a', { href: '#' + p.id }, thumb, el('b', { textContent: p.title }),
      el('small', { textContent: state || clock(p.duration || 0) })), del);
  }));
}

function homeError(e) {
  $('homeError').hidden = !e;
  $('homeError').textContent = e?.message || '';
}

let uploading = false;
function upload(file) {
  if (!file || uploading) return;
  homeError();
  if (!/\.(mp4|mov|m4v|webm|mkv)$/i.test(file.name)) return homeError(new Error('Use an MP4, MOV, WebM or MKV video.'));
  if (file.size > 2 * 1024 ** 3) return homeError(new Error('Videos can be up to 2 GB.'));
  uploading = true;
  const x = new XMLHttpRequest(); // fetch has no upload progress
  x.open('POST', '/api/projects?name=' + encodeURIComponent(file.name));
  $('upload').hidden = false;
  $('dropTitle').textContent = 'Adding ' + file.name;
  x.upload.onprogress = (e) => { $('upload').value = e.loaded / e.total; };
  x.onloadend = () => {
    uploading = false;
    $('upload').hidden = true;
    $('dropTitle').textContent = 'Choose a video or drop it here';
    let data = {};
    try { data = JSON.parse(x.responseText); } catch { /* handled below */ }
    if (x.status === 200) location.hash = data.id;
    else homeError(new Error(data.error || 'The upload was interrupted. Try again.'));
  };
  x.send(file);
}
$('file').onchange = (e) => { upload(e.target.files[0]); e.target.value = ''; };
$('drop').onkeydown = (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); }
};
addEventListener('dragover', (e) => { e.preventDefault(); $('drop').classList.add('over'); });
addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('over'); });
addEventListener('drop', (e) => {
  e.preventDefault();
  $('drop').classList.remove('over');
  if (!$('home').hidden) upload(e.dataTransfer.files[0]);
});

// ---------- editor state ----------

const video = $('video'), overlay = $('overlay'), octx = overlay.getContext('2d');
let P = null;            // open project
let caps = [];
let active = -1;         // highlighted caption
let showWhole = false;   // paused on a chosen caption: draw all of its words
let history = [];
let saveTimer = 0, pollTimer = 0, zoom = 110;
const layCache = new Map();

const commitTyping = () => { if (document.activeElement?.matches('#list textarea')) document.activeElement.blur(); };

function closeProject() {
  clearTimeout(pollTimer);
  if (P) commitTyping();
  if (saveTimer) saveNow();
  P = null;
  video.pause();
  video.removeAttribute('src');
  video.load();
}

async function openProject(id) {
  closeProject();
  let p;
  try {
    [p] = await Promise.all([api('projects/' + id), fontsReady]);
  } catch {
    if (location.hash.slice(1) === id) location.hash = '';
    return;
  }
  if (location.hash.slice(1) !== id) return;
  P = p;
  P.style ||= defaultStyle();
  history = [];
  showWhole = false;
  $('undo').disabled = true;
  $('saved').textContent = '';
  $('home').hidden = true;
  $('editor').hidden = false;
  $('title').value = P.title;
  document.title = P.title + ' · Boli';
  video.dataset.ready = '';
  refreshStatus();
}

/** Follows the project while the server prepares or transcribes it. */
function refreshStatus() {
  const busy = P.status === 'preparing' || P.status === 'transcribing';
  if (P.width && P.status !== 'preparing' && P.status !== 'error' && !video.dataset.ready) {
    video.dataset.ready = 1;
    video.src = `/api/projects/${P.id}/video`;
    fitStage();
  }
  if (P.words.length && !P.words.some((w) => w.brk)) {
    autoBreak(P.words, P.style.perCaption);
    if (!busy) save();
  }
  rebuild();
  renderTemplates();
  renderControls();
  renderNotice();
  if (busy) {
    const id = P.id;
    pollTimer = setTimeout(async () => {
      try {
        const next = await api('projects/' + id);
        if (P?.id !== id) return;
        P = { ...next, style: P.style, title: P.title };
      } catch { /* server restarting; try again */ }
      if (P?.id === id) refreshStatus();
    }, 700);
  }
}

function renderNotice() {
  const parts = [];
  if (P.status === 'preparing') {
    parts.push(el('p', { textContent: 'Getting your video ready…' }));
  } else if (P.status === 'transcribing') {
    parts.push(el('p', { textContent: 'Listening and writing Hinglish captions…' }),
      el('progress', { max: 1, value: P.progress || 0 }));
  } else if (P.status === 'error') {
    parts.push(el('p', { className: 'error', textContent: P.error }));
  } else if (!P.words.length) {
    if (P.error) parts.push(el('p', { className: 'error', textContent: P.error }));
    const why = P.note === 'engine'
      ? 'The Hinglish speech engine is not installed yet, so captions cannot be generated automatically. You can paste what is said in the video for now.'
      : (P.note || 'There are no captions yet.') + ' You can paste the script here.';
    const text = el('textarea', { placeholder: 'Assalam o alaikum dosto, aaj hum baat karenge…', ariaLabel: 'Script' });
    const go = el('button', { className: 'primary', textContent: 'Make captions' });
    go.onclick = () => {
      const tokens = text.value.trim().split(/\s+/).filter(Boolean);
      if (!tokens.length) { text.focus(); return; }
      edit(() => { P.words = autoBreak(placeScript(tokens), P.style.perCaption); });
      renderNotice();
    };
    const row = el('div', { className: 'row' });
    if (P.hasAudio) {
      const retry = el('button', { className: 'ghost', textContent: 'Transcribe' });
      retry.onclick = async () => {
        try {
          await api(`projects/${P.id}/transcribe`, { method: 'POST' });
          P.status = 'transcribing';
          P.error = null;
          refreshStatus();
        } catch (e) { P.error = e.message; renderNotice(); }
      };
      row.append(retry);
    }
    row.append(go);
    parts.push(el('p', { textContent: why }), text, row);
  }
  $('notice').hidden = !parts.length;
  $('notice').replaceChildren(...parts);
}

/** Spread a pasted script over the parts of the audio that have sound. */
function placeScript(tokens) {
  const loud = [];
  (P.peaks || []).forEach((v, i) => {
    if (v < 0.08) return;
    const t = i / 50, last = loud[loud.length - 1];
    if (last && t - last[1] < 0.35) last[1] = t + 0.02; else loud.push([t, t + 0.02]);
  });
  const spans = loud.filter(([a, b]) => b - a > 0.15);
  if (!spans.length) spans.push([0, P.duration]);
  const total = spans.reduce((x, [a, b]) => x + b - a, 0);
  const real = (x) => { // position in speech time -> position in the video
    for (const [a, b] of spans) {
      if (x <= b - a) return a + x;
      x -= b - a;
    }
    return spans[spans.length - 1][1];
  };
  return spreadWords(tokens, 0, total).map((w) => {
    const s = real(w.s + 1e-4);
    return { t: w.t, s: +s.toFixed(3), e: +Math.max(s + 0.05, Math.min(real(w.e), s + 1.2)).toFixed(3) };
  });
}

// ---------- saving and undo ----------

function save() {
  $('saved').textContent = 'Saving…';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 500);
}
async function saveNow() {
  clearTimeout(saveTimer);
  saveTimer = 0;
  const { id, title, words, style, status } = P;
  // Until the project is ready the server owns the words; do not write over them.
  const body = JSON.stringify(status === 'ready' ? { title, words, style } : { title, style });
  try {
    await api('projects/' + id, { method: 'PUT', body });
    if (P?.id === id && !saveTimer) $('saved').textContent = 'Saved';
  } catch {
    $('saved').textContent = 'Not saved. Is the server running?';
  }
}
addEventListener('beforeunload', (e) => {
  if (P) commitTyping();
  if (P && saveTimer) { saveNow(); e.preventDefault(); }
});

const snapshot = () => JSON.stringify({ words: P.words, style: P.style });
function remember(snap = snapshot()) {
  history.push(snap);
  if (history.length > 100) history.shift();
  $('undo').disabled = false;
}
function edit(fn, keepList = false) {
  remember();
  fn();
  rebuild(keepList);
  save();
}
$('undo').onclick = () => {
  if (!history.length) return;
  Object.assign(P, JSON.parse(history.pop()));
  $('undo').disabled = !history.length;
  rebuild();
  renderTemplates();
  renderControls();
  renderNotice();
  save();
};

/** Recompute captions. keepList leaves the rows alone, for edits made inside one. */
function rebuild(keepList = false) {
  caps = toCaptions(P.words);
  layCache.clear();
  if (keepList) refreshKeys();
  else { active = -1; renderList(); }
  renderTimeline();
  $('srt').disabled = $('export').disabled = !caps.length || P.status !== 'ready';
  $('count').textContent = caps.length ? `${caps.length} captions` : '';
  tick();
}

// ---------- caption list ----------

const textOf = (words) => words.map((w) => w.t).join(' ');

function renderList() {
  const locked = P.status !== 'ready';
  $('list').replaceChildren(...caps.map((c, i) => {
    const area = el('textarea', {
      value: textOf(c.words), rows: 1, spellcheck: false, readOnly: locked, ariaLabel: `Caption ${i + 1}`,
    });
    // caps[i] holds a live preview while typing; P.words keeps the committed version.
    const committed = () => P.words.slice(caps[i].from, caps[i].to);
    const put = (words) => P.words.splice(caps[i].from, caps[i].to - caps[i].from, ...words);
    const remove = () => {
      area.onblur = null;
      edit(() => put([]));
      if (!P.words.length) renderNotice();
    };
    area.onfocus = () => choose(i);
    area.oninput = () => {
      const words = retime(committed(), area.value);
      if (!words.length) return;
      caps[i] = { ...caps[i], words };
      layCache.delete(i);
      showWhole = true;
      draw();
    };
    area.onblur = () => {
      const old = committed();
      if (area.value.trim().split(/\s+/).join(' ') === textOf(old)) return;
      if (!area.value.trim()) remove();
      else edit(() => put(retime(old, area.value)), true);
    };
    area.onkeydown = (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const left = area.value.slice(0, area.selectionStart).trim().split(/\s+/).filter(Boolean).length;
        const words = retime(committed(), area.value);
        if (left <= 0 || left >= words.length) return;
        words[left].brk = true;
        area.onblur = null;
        edit(() => put(words));
        focusCaption(i + 1, 0);
      } else if (e.key === 'Backspace' && i > 0 && area.selectionStart === 0 && area.selectionEnd === 0) {
        e.preventDefault();
        const at = textOf(P.words.slice(caps[i - 1].from, caps[i - 1].to)).length;
        const words = retime(committed(), area.value);
        if (words.length) words[0].brk = false;
        area.onblur = null;
        edit(() => put(words));
        focusCaption(i - 1, at);
      } else if (e.key === 'Escape') area.blur();
    };
    const del = el('button', { className: 'del', textContent: 'Remove', ariaLabel: `Remove caption ${i + 1}`, hidden: locked });
    del.onclick = (e) => { e.stopPropagation(); remove(); };
    const li = el('li', {}, el('time', { textContent: clock(c.start) }), area, del);
    li.onclick = (e) => { if (e.target !== area) choose(i); };
    return li;
  }));
}
function focusCaption(i, at) {
  const area = $('list').children[i]?.querySelector('textarea');
  if (area) { area.focus(); area.setSelectionRange(at, at); }
}
function choose(i) {
  if (!caps[i]) return;
  video.pause();
  showWhole = true;
  video.currentTime = caps[i].start + 0.001;
  highlight(i);
  draw();
}
function highlight(i) {
  if (i === active) return;
  const rows = $('list').children;
  rows[active]?.classList.remove('on');
  rows[active]?.querySelector('.keys')?.remove();
  active = i;
  const row = rows[i];
  if (!row) return;
  row.classList.add('on');
  refreshKeys();
  if (!row.contains(document.activeElement)) {
    const list = $('list'), top = row.offsetTop - list.offsetTop;
    if (top < list.scrollTop || top + row.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top - 60;
  }
}

/** GFX template: pick which word of the active caption is the giant one. */
function refreshKeys() {
  const row = $('list').children[active], c = caps[active], i = active;
  row?.querySelector('.keys')?.remove();
  if (!row || !c || P.style.template !== 'gfx' || c.words.length < 2 || P.status !== 'ready') return;
  const k = keyIndex(c.words);
  row.append(el('div', { className: 'keys' }, 'Big word:', ...c.words.map((w, j) => {
    const b = el('button', { textContent: w.t, ariaPressed: String(j === k) });
    b.onmousedown = (e) => e.preventDefault(); // keep any typing until the click lands
    b.onclick = (e) => {
      e.stopPropagation();
      commitTyping();
      edit(() => caps[i].words.forEach((x, n) => { if (n === j) x.key = true; else delete x.key; }), true);
      choose(i);
    };
    return b;
  })));
}

// ---------- preview ----------

function fitStage() {
  if (!P?.width) return;
  const box = $('frame').getBoundingClientRect();
  const k = Math.min(box.width / P.width, box.height / P.height);
  if (!(k > 0)) return;
  for (const n of [video, overlay]) {
    n.style.width = P.width * k + 'px';
    n.style.height = P.height * k + 'px';
  }
  const dpr = Math.min(devicePixelRatio || 1, 2);
  overlay.width = Math.round(P.width * k * dpr);
  overlay.height = Math.round(P.height * k * dpr);
  draw();
}
new ResizeObserver(fitStage).observe($('frame'));

const layOf = (i) => {
  if (!layCache.has(i)) layCache.set(i, layout(octx, caps[i], P.style, P.width, P.height));
  return layCache.get(i);
};
function draw() {
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  if (!P?.width || !caps.length) return;
  const whole = showWhole && video.paused && caps[active];
  const i = whole ? active : captionAt(caps, video.currentTime);
  if (i < 0) return;
  const k = overlay.width / P.width;
  octx.setTransform(k, 0, 0, k, 0, 0); // layout always happens at the real video size
  drawCaption(octx, caps[i], P.style, whole ? Infinity : video.currentTime, P.width, P.height, layOf(i), k);
}

function tick() {
  if (!P) return;
  const t = video.currentTime || 0;
  $('clock').textContent = `${clock(t)} / ${clock(P.duration || 0)}`;
  $('head').style.transform = `translateX(${t * zoom}px)`;
  const track = $('track');
  track.setAttribute('aria-valuenow', t.toFixed(1));
  track.setAttribute('aria-valuemax', (P.duration || 0).toFixed(1));
  if (!(showWhole && video.paused)) {
    const i = captionAt(caps, t);
    if (i >= 0 || !video.paused) highlight(i);
  }
  const x = t * zoom;
  if ((!video.paused || showWhole) && (x < track.scrollLeft || x > track.scrollLeft + track.clientWidth - 80)) {
    track.scrollLeft = x - 80;
  }
  draw();
}
let raf = 0;
const loop = () => { tick(); raf = video.paused ? 0 : requestAnimationFrame(loop); };
video.onplay = () => {
  showWhole = false;
  $('play').classList.add('playing');
  $('play').ariaLabel = 'Pause';
  if (!raf) loop();
};
video.onpause = () => { $('play').classList.remove('playing'); $('play').ariaLabel = 'Play'; };
video.onseeked = tick;
video.onloadeddata = () => { fitStage(); tick(); };
const toggle = () => {
  if (!P || !video.src) return;
  commitTyping();
  if (video.paused) video.play().catch(() => {}); else video.pause();
};
$('play').onclick = toggle;
const seek = (t) => { showWhole = false; video.currentTime = Math.min(Math.max(0, t), P.duration || 0); };

overlay.onpointerdown = (e) => {
  if (!caps.length) return;
  commitTyping();
  const from = { x: e.clientX, y: e.clientY, sx: P.style.x, sy: P.style.y, snap: snapshot() };
  let moved = false;
  overlay.setPointerCapture(e.pointerId);
  overlay.onpointermove = (m) => {
    if (!moved) {
      if (Math.hypot(m.clientX - from.x, m.clientY - from.y) < 4) return;
      remember(from.snap);
      moved = true;
    }
    const r = overlay.getBoundingClientRect();
    const x = from.sx + ((m.clientX - from.x) / r.width) * 100;
    P.style.x = Math.abs(x - 50) < 2 ? 50 : Math.round(Math.min(90, Math.max(10, x)));
    P.style.y = Math.round(Math.min(95, Math.max(5, from.sy + ((m.clientY - from.y) / r.height) * 100)));
    layCache.clear();
    renderControls();
    draw();
  };
  overlay.onpointerup = overlay.onpointercancel = () => {
    overlay.onpointermove = overlay.onpointerup = overlay.onpointercancel = null;
    if (moved) save(); else toggle();
  };
};

// ---------- template and style ----------

const reduced = matchMedia('(prefers-reduced-motion: reduce)');
function renderTemplates() {
  $('templates').replaceChildren(...Object.entries(TEMPLATES).map(([id, tpl]) => {
    const on = P.style.template === id;
    const cv = el('canvas', { width: 540, height: 224 });
    const b = el('button', { ariaChecked: String(on) }, cv,
      el('b', { textContent: tpl.name }), el('small', { textContent: tpl.hint }));
    b.setAttribute('role', 'radio');
    const step = 0.32;
    const cap = { words: tpl.sample.split(' ').map((t, i) => ({ t, s: i * step + 0.1, e: i * step + 0.4 })) };
    const st = { ...defaultStyle(id), x: 50, y: 50, ...(on ? { color: P.style.color, accent: P.style.accent } : {}) };
    const ctx = cv.getContext('2d');
    const paint = (t) => { // the card shows the middle strip of a 1080 x 1080 frame
      ctx.clearRect(0, 0, 540, 224);
      ctx.save();
      ctx.translate(0, 112 - 270);
      ctx.scale(0.5, 0.5);
      drawCaption(ctx, cap, st, t, 1080, 1080, undefined, 0.5);
      ctx.restore();
    };
    paint(Infinity);
    let start = 0, live = 0;
    const play = (now) => {
      if (!b.isConnected) return;
      start ||= now;
      paint(((now - start) / 1000) % (cap.words.length * step + 1.3));
      live = requestAnimationFrame(play);
    };
    b.onpointerenter = () => { if (!reduced.matches && !live) { start = 0; live = requestAnimationFrame(play); } };
    b.onpointerleave = () => { cancelAnimationFrame(live); live = 0; paint(Infinity); };
    b.onclick = () => {
      if (P.style.template === id) return;
      commitTyping();
      const at = caps[active]?.start ?? video.currentTime;
      edit(() => {
        const per = P.style.perCaption;
        P.style = defaultStyle(id);
        if (per !== P.style.perCaption) autoBreak(P.words, P.style.perCaption);
      });
      renderTemplates();
      renderControls();
      if (video.paused) choose(Math.max(0, captionAt(caps, at + 0.01)));
    };
    return b;
  }));
}

function renderControls() {
  const st = P.style;
  const showOne = () => { if (video.paused && active < 0) choose(0); };
  const slider = (label, key, min, max, unit, onCommit) => {
    const out = el('output', { textContent: st[key] + unit });
    const input = el('input', { type: 'range', min, max, value: st[key] });
    let snap = null;
    input.oninput = () => {
      snap ||= snapshot();
      st[key] = +input.value;
      out.textContent = st[key] + unit;
      if (onCommit) return;
      layCache.clear();
      showOne();
      draw();
    };
    input.onchange = () => {
      if (snap) remember(snap);
      snap = null;
      onCommit?.();
      save();
    };
    return el('label', {}, label, out, input);
  };
  const color = (key, label) => {
    const input = el('input', { type: 'color', value: st[key] });
    let snap = null;
    input.oninput = () => { snap ||= snapshot(); st[key] = input.value.toUpperCase(); showOne(); draw(); };
    input.onchange = () => { if (snap) remember(snap); snap = null; save(); renderTemplates(); };
    return el('label', {}, label, input);
  };
  $('controls').replaceChildren(
    ...TEMPLATES[st.template].colors.map(([k, label]) => color(k, label)),
    slider('Size', 'size', 50, 180, '%'),
    slider('Vertical position', 'y', 5, 95, '%'),
    slider('Words per caption', 'perCaption', 1, 8, '', () => { autoBreak(P.words, st.perCaption); rebuild(); }),
  );
}

// ---------- timeline ----------

const placeBlock = (b, w) => {
  b.style.left = w.s * zoom + 'px';
  b.style.width = Math.max(8, (w.e - w.s) * zoom) + 'px';
};
function renderTimeline() {
  const width = Math.max(1, (P.duration || 0) * zoom);
  $('lane').style.width = width + 'px';
  const wave = $('wave'), peaks = P.peaks || [];
  wave.width = Math.min(16000, Math.ceil(width));
  wave.height = 50;
  wave.style.width = width + 'px';
  const g = wave.getContext('2d');
  g.fillStyle = '#6d5f7c';
  for (let x = 0; x < wave.width; x += 3) {
    const v = peaks[Math.floor((x / wave.width) * (P.duration || 0) * 50)] || 0;
    g.fillRect(x, 25 - v * 23, 2, Math.max(1, v * 46));
  }
  const starts = new Set(caps.map((c) => c.from));
  $('blocks').replaceChildren(...P.words.map((w, i) => {
    const b = el('div', { className: 'word' + (starts.has(i) ? ' first' : ''), textContent: w.t, title: w.t, dataset: { i } });
    placeBlock(b, w);
    return b;
  }));
}

$('track').onpointerdown = (e) => {
  const track = $('track');
  if (e.target === track && e.offsetY > track.clientHeight) return; // scrollbar
  commitTyping();
  const at = (m) => (m.clientX - $('lane').getBoundingClientRect().left) / zoom;
  const block = e.target.closest('.word');
  if (!block || !block.isConnected) {
    seek(at(e));
    track.setPointerCapture(e.pointerId);
    track.onpointermove = (m) => seek(at(m));
    track.onpointerup = track.onpointercancel = () => { track.onpointermove = null; };
    return;
  }
  const i = +block.dataset.i, w = P.words[i], r = block.getBoundingClientRect();
  const side = P.status !== 'ready' ? null : e.clientX - r.left < 7 ? 's' : r.right - e.clientX < 7 ? 'e' : null;
  if (!side) { choose(caps.findIndex((c) => i >= c.from && i < c.to)); return; }
  e.preventDefault();
  const snap = snapshot();
  const prev = P.words[i - 1], next = P.words[i + 1];
  block.setPointerCapture(e.pointerId);
  block.onpointermove = (m) => {
    if (side === 's') w.s = +Math.min(Math.max(at(m), prev ? prev.e : 0), w.e - 0.05).toFixed(3);
    else w.e = +Math.max(Math.min(at(m), next ? next.s : P.duration), w.s + 0.05).toFixed(3);
    placeBlock(block, w);
  };
  block.onpointerup = block.onpointercancel = () => {
    block.onpointermove = null;
    if (snapshot() !== snap) { remember(snap); rebuild(); save(); }
  };
};
$('track').addEventListener('wheel', (e) => {
  if (!e.ctrlKey || !P) return;
  e.preventDefault();
  const track = $('track'), x = e.clientX - track.getBoundingClientRect().left;
  const t = (track.scrollLeft + x) / zoom;
  zoom = Math.min(400, Math.max(30, zoom * (e.deltaY < 0 ? 1.15 : 0.87)));
  renderTimeline();
  tick();
  track.scrollLeft = t * zoom - x;
}, { passive: false });

// ---------- header, export, keys ----------

$('title').onchange = () => {
  P.title = $('title').value.trim() || 'Untitled';
  $('title').value = P.title;
  document.title = P.title + ' · Boli';
  save();
};
$('srt').onclick = () => {
  const url = URL.createObjectURL(new Blob(['﻿' + toSrt(caps)], { type: 'application/x-subrip' }));
  el('a', { href: url, download: P.title + '.srt' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
};

let exporting = null;
$('export').onclick = async () => {
  commitTyping();
  video.pause();
  if (saveTimer) await saveNow();
  const run = exporting = new AbortController();
  $('exportTitle').textContent = 'Exporting your video';
  $('exportText').className = '';
  $('exportText').textContent = 'Keep this tab open.';
  $('exportBar').hidden = false;
  $('exportBar').value = 0;
  $('exportLink').hidden = true;
  $('exportCancel').textContent = 'Cancel';
  $('exportBox').showModal();
  try {
    const url = await exportVideo(P, structuredClone(P.style), (v) => {
      $('exportBar').value = v;
      $('exportText').textContent = v >= 0.99 ? 'Finishing the file…' : `${Math.round(v * 100)}% done. Keep this tab open.`;
    }, run.signal);
    $('exportTitle').textContent = 'Your video is ready';
    $('exportText').textContent = `${P.width} × ${P.height}${P.hasAudio ? ', with the original audio' : ''}.`;
    $('exportLink').href = url;
    $('exportLink').hidden = false;
  } catch (e) {
    if (run.signal.aborted) return;
    $('exportTitle').textContent = 'The export stopped';
    $('exportText').className = 'error';
    $('exportText').textContent = e.message;
  }
  $('exportBar').hidden = true;
  $('exportCancel').textContent = 'Close';
  exporting = null;
};
$('exportCancel').onclick = () => $('exportBox').close();
$('exportBox').onclose = () => { exporting?.abort(); exporting = null; };

addEventListener('keydown', (e) => {
  if (!P || $('exportBox').open) return;
  const typing = e.target.matches('textarea, #title');
  if ((e.ctrlKey || e.metaKey) && e.key === 'z' && !typing) {
    e.preventDefault();
    $('undo').click();
  } else if (e.key === ' ' && !typing && !e.target.matches('button, a, input')) {
    e.preventDefault();
    toggle();
  } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !e.target.matches('textarea, input')) {
    e.preventDefault();
    seek(video.currentTime + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 0.1));
  }
});

const route = () => {
  if ($('exportBox').open) $('exportBox').close();
  const id = location.hash.slice(1);
  if (id) openProject(id); else showHome().catch(homeError);
};
addEventListener('hashchange', route);
route();

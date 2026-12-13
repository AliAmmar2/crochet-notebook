// Page scanner: drag 4 corners onto the paper, then the page is straightened and cleaned up
// (white paper, dark ink, shadows evened out). Everything runs on the phone; nothing is sent.
import { h, icon, iconButton, loadImage } from './ui.js';

const MAX_SOURCE = 3000; // longest side of the photo we work on (iPhone canvases are limited)
const MAX_OUTPUT = 2800; // longest side of a finished page
const MODES = [['clean', 'Clean'], ['bw', 'Black & white'], ['original', 'Original']];

/**
 * Opens the scanner on a picture and resolves with the finished pages as JPEG blobs
 * ([] when cancelled).
 * camera: offer Retake and Next page, which open the camera again.
 * fullFrame: start the corners at the picture's edges (screenshots, saved pages).
 */
export function scanPages(file, { camera = false, fullFrame = false } = {}) {
  return new Promise((resolve) => {
    const pages = [];
    let src = null;        // { canvas, w, h } the photo, at most MAX_SOURCE
    let corners = null;    // [[x, y] × 4] top-left, top-right, bottom-right, bottom-left, in photo pixels
    let warped = null;     // the straightened page, before cleaning and turning
    let rotation = 0;      // quarter turns
    let mode = 'clean';
    let autoFound = false; // corners were placed by findPage
    const filtered = new Map(); // mode → canvas, for the current page

    const root = h('div.scanner', { role: 'dialog', 'aria-label': 'Scan a page' });
    const head = h('div.scanner-head');
    const stage = h('div.scanner-stage');
    const foot = h('div.scanner-foot');
    root.append(head, stage, foot);
    document.body.append(root);
    document.body.classList.add('no-scroll');

    const finish = (result) => {
      root.remove();
      document.body.classList.remove('no-scroll');
      resolve(result);
    };

    const busy = (text) => stage.replaceChildren(h('div.scanner-busy', text));
    // Lets the "working" text appear before the heavy work. (A plain timer: animation frames
    // pause when the page is in the background.)
    const nextFrame = () => new Promise((r) => setTimeout(r, 60));

    /** A camera button: a real <label> around the file input, so iPhone opens the camera on tap. */
    function cameraButton(label, cls, onFile) {
      const input = h('input', {
        type: 'file', accept: 'image/*', capture: 'environment', hidden: true,
        onchange: () => { const f = input.files[0]; input.value = ''; if (f) onFile(f); },
      });
      return h(`label.${cls}`, input, label);
    }

    async function load(f) {
      busy('Opening the photo…');
      await nextFrame();
      try {
        const bitmap = await loadImage(f);
        const scale = Math.min(1, MAX_SOURCE / Math.max(bitmap.width, bitmap.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(bitmap.width * scale);
        canvas.height = Math.round(bitmap.height * scale);
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        src = { canvas, w: canvas.width, h: canvas.height };
      } catch {
        busy("Couldn't open that picture.");
        fill(head, iconButton('close', 'Close', () => finish(pages)), h('div.scanner-title', 'Scan'), h('span'));
        foot.replaceChildren();
        return;
      }
      const found = fullFrame ? null : findPage(src.canvas);
      autoFound = !!found;
      if (found) corners = found;
      else {
        const inset = fullFrame ? 0 : 0.06;
        const ix = src.w * inset; const iy = src.h * inset;
        corners = [[ix, iy], [src.w - ix, iy], [src.w - ix, src.h - iy], [ix, src.h - iy]];
      }
      rotation = 0;
      filtered.clear();
      showCorners();
    }

    // ---------- Step 1: corners ----------

    function showCorners() {
      const n = pages.length + 1;
      fill(head,
        iconButton('close', 'Cancel', () => finish(pages)),
        h('div.scanner-title', pages.length ? `Page ${n}` : 'Fit the corners'),
        h('button.scanner-next', { type: 'button', onclick: toResult }, 'Next'));
      foot.replaceChildren(
        h('div.scanner-hint', autoFound
          ? 'Page found. Drag a handle if a corner is off.'
          : 'Drag the round handles onto the corners of the page.'),
        h('div.scanner-actions',
          camera ? cameraButton('Retake', 'scanner-btn', load) : null,
          h('button.scanner-btn', { type: 'button', onclick: () => { corners = [[0, 0], [src.w, 0], [src.w, src.h], [0, src.h]]; draw(); } }, 'Whole picture')));

      // Fit the photo into the stage.
      const box = stage.getBoundingClientRect();
      const pad = 22;
      const scale = Math.min((box.width - pad * 2) / src.w, (box.height - pad * 2) / src.h);
      const dw = Math.round(src.w * scale); const dh = Math.round(src.h * scale);
      const view = h('canvas.scanner-photo', { width: dw, height: dh });
      view.getContext('2d').drawImage(src.canvas, 0, 0, dw, dh);
      const svgNS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(svgNS, 'svg');
      svg.setAttribute('class', 'scanner-overlay');
      svg.setAttribute('width', dw); svg.setAttribute('height', dh);
      const shade = document.createElementNS(svgNS, 'path');
      shade.setAttribute('class', 'scanner-shade');
      shade.setAttribute('fill-rule', 'evenodd');
      const poly = document.createElementNS(svgNS, 'polygon');
      poly.setAttribute('class', 'scanner-edge');
      svg.append(shade, poly);
      const handles = corners.map(() => {
        const c = document.createElementNS(svgNS, 'circle');
        c.setAttribute('class', 'scanner-handle');
        c.setAttribute('r', 13);
        svg.append(c);
        return c;
      });
      const loupe = h('canvas.scanner-loupe', { width: 120, height: 120, hidden: true });
      const wrap = h('div.scanner-frame', { style: { width: `${dw}px`, height: `${dh}px` } }, view, svg, loupe);
      stage.replaceChildren(wrap);

      const draw = () => {
        const pts = corners.map(([x, y]) => [x * scale, y * scale]);
        poly.setAttribute('points', pts.map((p) => p.join(',')).join(' '));
        shade.setAttribute('d', `M0 0H${dw}V${dh}H0Z M${pts.map((p) => p.join(' ')).join(' L')}Z`);
        handles.forEach((c, i) => { c.setAttribute('cx', pts[i][0]); c.setAttribute('cy', pts[i][1]); });
      };
      draw();
      showCorners.redraw = draw;

      // Dragging: grab the nearest handle (within reach), move it; a magnifier shows the spot.
      let active = -1;
      const toPhoto = (e) => {
        const r = view.getBoundingClientRect();
        return [Math.max(0, Math.min(src.w, (e.clientX - r.left) / scale)), Math.max(0, Math.min(src.h, (e.clientY - r.top) / scale))];
      };
      const showLoupe = ([x, y]) => {
        const ctx = loupe.getContext('2d');
        const zoomSrc = 120 / 2.5 / scale; // 2.5× the screen size
        ctx.fillStyle = '#000'; ctx.fillRect(0, 0, 120, 120);
        ctx.drawImage(src.canvas, x - zoomSrc / 2, y - zoomSrc / 2, zoomSrc, zoomSrc, 0, 0, 120, 120);
        ctx.strokeStyle = '#ff7a2f'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(60, 48); ctx.lineTo(60, 72); ctx.moveTo(48, 60); ctx.lineTo(72, 60); ctx.stroke();
        // Keep the magnifier away from the finger: opposite top corner.
        const left = x * scale < dw / 2;
        loupe.style.left = left ? '' : '6px';
        loupe.style.right = left ? '6px' : '';
        loupe.hidden = false;
      };
      wrap.addEventListener('pointerdown', (e) => {
        const p = toPhoto(e);
        let best = -1; let bestD = Infinity;
        corners.forEach(([x, y], i) => { const d = Math.hypot((x - p[0]) * scale, (y - p[1]) * scale); if (d < bestD) { bestD = d; best = i; } });
        if (bestD > 48) return;
        active = best;
        wrap.setPointerCapture(e.pointerId);
        e.preventDefault();
        showLoupe(corners[active]);
      });
      wrap.addEventListener('pointermove', (e) => {
        if (active < 0) return;
        corners[active] = toPhoto(e);
        draw();
        showLoupe(corners[active]);
      });
      const end = () => { active = -1; loupe.hidden = true; };
      wrap.addEventListener('pointerup', end);
      wrap.addEventListener('pointercancel', end);
    }

    // ---------- Step 2: result ----------

    async function toResult() {
      busy('Straightening the page…');
      await nextFrame();
      warped = warp(src.canvas, corners);
      filtered.clear();
      showResult();
    }

    async function current() {
      if (!filtered.has(mode)) {
        busy('Cleaning up…');
        await nextFrame();
        filtered.set(mode, mode === 'original' ? warped : enhance(warped, mode === 'bw'));
      }
      return rotate(filtered.get(mode), rotation);
    }

    async function showResult() {
      fill(head,
        iconButton('back', 'Back to the corners', showCorners),
        h('div.scanner-title', `Page ${pages.length + 1}`),
        h('button.scanner-next', { type: 'button', onclick: async () => { await keep(); finish(pages); } }, 'Done'));
      const modeBar = h('div.scanner-modes', MODES.map(([k, label]) => h('button', {
        type: 'button', class: k === mode ? 'on' : '',
        onclick: () => { mode = k; showResult(); },
      }, label)));
      foot.replaceChildren(modeBar,
        h('div.scanner-actions',
          h('button.scanner-btn', { type: 'button', onclick: () => { rotation = (rotation + 1) % 4; showResult(); } }, icon('rotate', 'small'), ' Turn'),
          camera ? cameraButton(h('span', icon('camera', 'small'), ' Next page'), 'scanner-btn.primary', async (f) => { await keep(); load(f); }) : null));
      const canvas = await current();
      const box = stage.getBoundingClientRect();
      const scale = Math.min((box.width - 24) / canvas.width, (box.height - 24) / canvas.height, 1);
      canvas.className = 'scanner-result';
      canvas.style.width = `${Math.round(canvas.width * scale)}px`;
      canvas.style.height = `${Math.round(canvas.height * scale)}px`;
      stage.replaceChildren(canvas);
    }

    async function keep() {
      const canvas = await current();
      busy('Saving…');
      pages.push(await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9)));
    }

    load(file);
  });
}

function fill(el, ...children) { el.replaceChildren(...children.filter(Boolean)); }

// ---------- Image work ----------

/**
 * Looks for a sheet of paper in the photo: the largest bright area that stands out from a darker
 * background. Returns its 4 corners (top-left, top-right, bottom-right, bottom-left, in the
 * canvas's pixels), or null when no clear page is found.
 */
export function findPage(source) {
  const S = 320;
  const k = Math.min(1, S / Math.max(source.width, source.height));
  const w = Math.max(16, Math.round(source.width * k)); const hgt = Math.max(16, Math.round(source.height * k));
  const c = document.createElement('canvas');
  c.width = w; c.height = hgt;
  const ctx = c.getContext('2d');
  ctx.filter = 'blur(2px)';
  ctx.drawImage(source, 0, 0, w, hgt);
  const d = ctx.getImageData(0, 0, w, hgt).data;
  const lum = new Uint8Array(w * hgt);
  for (let i = 0; i < lum.length; i++) lum[i] = (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) | 0;

  // Split bright from dark with Otsu's threshold.
  const hist = new Array(256).fill(0);
  for (const v of lum) hist[v]++;
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0; let wB = 0; let best = 0; let thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue;
    const wF = lum.length - wB; if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB; const mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  // Too little contrast between paper and background: don't guess.
  let bright = 0; let brightN = 0; let dark = 0; let darkN = 0;
  for (const v of lum) { if (v > thr) { bright += v; brightN++; } else { dark += v; darkN++; } }
  if (!brightN || !darkN || bright / brightN - dark / darkN < 35) return null;

  // Largest connected bright area.
  const label = new Int32Array(w * hgt).fill(-1);
  let bestId = -1; let bestSize = 0; let id = 0;
  const stack = [];
  for (let start = 0; start < lum.length; start++) {
    if (lum[start] <= thr || label[start] !== -1) continue;
    let size = 0; stack.push(start); label[start] = id;
    while (stack.length) {
      const p = stack.pop(); size++;
      const x = p % w; const y = (p - x) / w;
      if (x > 0 && label[p - 1] === -1 && lum[p - 1] > thr) { label[p - 1] = id; stack.push(p - 1); }
      if (x < w - 1 && label[p + 1] === -1 && lum[p + 1] > thr) { label[p + 1] = id; stack.push(p + 1); }
      if (y > 0 && label[p - w] === -1 && lum[p - w] > thr) { label[p - w] = id; stack.push(p - w); }
      if (y < hgt - 1 && label[p + w] === -1 && lum[p + w] > thr) { label[p + w] = id; stack.push(p + w); }
    }
    if (size > bestSize) { bestSize = size; bestId = id; }
    id++;
  }
  const share = bestSize / lum.length;
  if (share < 0.12 || share > 0.97) return null;

  // Outline of that area: the leftmost and rightmost pixel of each row, then its convex hull.
  const pts = [];
  for (let y = 0; y < hgt; y++) {
    let l = -1; let r = -1;
    for (let x = 0; x < w; x++) if (label[y * w + x] === bestId) { if (l < 0) l = x; r = x; }
    if (l >= 0) { pts.push([l, y]); if (r !== l) pts.push([r, y]); }
  }
  let hull = convexHull(pts);
  if (hull.length < 4) return null;
  // Keep the search small: at most 48 evenly spread hull points.
  if (hull.length > 48) { const step = hull.length / 48; hull = Array.from({ length: 48 }, (_, i) => hull[Math.floor(i * step)]); }

  // The 4 hull points enclosing the most area are the page's corners.
  const area = (a, b, c2, d2) => Math.abs((a[0] * b[1] - b[0] * a[1]) + (b[0] * c2[1] - c2[0] * b[1]) + (c2[0] * d2[1] - d2[0] * c2[1]) + (d2[0] * a[1] - a[0] * d2[1])) / 2;
  const n = hull.length;
  let bestQuad = null; let bestArea = 0;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c2 = b + 1; c2 < n; c2++) for (let d2 = c2 + 1; d2 < n; d2++) {
    const ar = area(hull[a], hull[b], hull[c2], hull[d2]);
    if (ar > bestArea) { bestArea = ar; bestQuad = [hull[a], hull[b], hull[c2], hull[d2]]; }
  }
  // The area must really be four-sided (a page), not a blob.
  if (!bestQuad || bestArea < bestSize * 0.85) return null;

  // Order: top-left, top-right, bottom-right, bottom-left; back to full size.
  const cx = bestQuad.reduce((t, p) => t + p[0], 0) / 4; const cy = bestQuad.reduce((t, p) => t + p[1], 0) / 4;
  bestQuad.sort((p, q) => Math.atan2(p[1] - cy, p[0] - cx) - Math.atan2(q[1] - cy, q[0] - cx));
  // atan2 order starts at the left going up (top-left first when the page is roughly upright).
  let first = 0; let minS = Infinity;
  bestQuad.forEach((p, i) => { const sm = p[0] + p[1]; if (sm < minS) { minS = sm; first = i; } });
  const ordered = [0, 1, 2, 3].map((i) => bestQuad[(first + i) % 4]);
  const sx = source.width / w; const sy = source.height / hgt;
  return ordered.map(([x, y]) => [Math.min(source.width, Math.max(0, (x + 0.5) * sx)), Math.min(source.height, Math.max(0, (y + 0.5) * sy))]);
}

function convexHull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = []; const upper = [];
  for (const q of p) { while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop(); lower.push(q); }
  for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop(); upper.push(q); }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

/** Straightens the 4-cornered area of the canvas into a flat rectangle. */
export function warp(source, quad) {
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let w = Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]));
  let hgt = Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]));
  const s = Math.min(1, MAX_OUTPUT / Math.max(w, hgt));
  w = Math.max(1, Math.round(w * s)); hgt = Math.max(1, Math.round(hgt * s));

  const sw = source.width; const sh = source.height;
  const sdata = source.getContext('2d').getImageData(0, 0, sw, sh).data;
  const out = document.createElement('canvas');
  out.width = w; out.height = hgt;
  const octx = out.getContext('2d');
  const img = octx.createImageData(w, hgt);
  const d = img.data;
  const m = homography([[0, 0], [w, 0], [w, hgt], [0, hgt]], quad);

  for (let y = 0; y < hgt; y++) {
    for (let x = 0; x < w; x++) {
      const px = x + 0.5; const py = y + 0.5;
      const z = m[6] * px + m[7] * py + 1;
      let sx = (m[0] * px + m[1] * py + m[2]) / z - 0.5;
      let sy = (m[3] * px + m[4] * py + m[5]) / z - 0.5;
      if (sx < 0) sx = 0; else if (sx > sw - 1) sx = sw - 1;
      if (sy < 0) sy = 0; else if (sy > sh - 1) sy = sh - 1;
      // Bilinear sampling keeps thin pen lines smooth.
      const x0 = sx | 0; const y0 = sy | 0;
      const x1 = x0 + 1 < sw ? x0 + 1 : x0; const y1 = y0 + 1 < sh ? y0 + 1 : y0;
      const fx = sx - x0; const fy = sy - y0;
      const i00 = (y0 * sw + x0) * 4; const i10 = (y0 * sw + x1) * 4;
      const i01 = (y1 * sw + x0) * 4; const i11 = (y1 * sw + x1) * 4;
      const o = (y * w + x) * 4;
      for (let c = 0; c < 3; c++) {
        const top = sdata[i00 + c] + (sdata[i10 + c] - sdata[i00 + c]) * fx;
        const bot = sdata[i01 + c] + (sdata[i11 + c] - sdata[i01 + c]) * fx;
        d[o + c] = top + (bot - top) * fy;
      }
      d[o + 3] = 255;
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

/** The 3×3 matrix (as 8 numbers) that maps points of `from` onto `to`. */
function homography(from, to) {
  const a = []; const b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i]; const [u, v] = to[i];
    a.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    a.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  // Gaussian elimination with partial pivoting.
  for (let col = 0; col < 8; col++) {
    let piv = col;
    for (let r = col + 1; r < 8; r++) if (Math.abs(a[r][col]) > Math.abs(a[piv][col])) piv = r;
    [a[col], a[piv]] = [a[piv], a[col]]; [b[col], b[piv]] = [b[piv], b[col]];
    const p = a[col][col] || 1e-12;
    for (let r = 0; r < 8; r++) {
      if (r === col) continue;
      const f = a[r][col] / p;
      if (!f) continue;
      for (let k = col; k < 8; k++) a[r][k] -= f * a[col][k];
      b[r] -= f * b[col];
    }
  }
  return b.map((v, i) => v / (a[i][i] || 1e-12));
}

/**
 * Evens out the lighting (divides by an estimate of the bare paper), so the paper turns white
 * and shadows disappear, then deepens the ink. Coloured ink keeps its colour unless bw is set.
 */
export function enhance(source, bw) {
  const w = source.width; const hgt = source.height;
  // Paper estimate: shrink a lot (averages), take the brightest nearby (drops the ink), smooth, enlarge.
  const sw = Math.max(8, Math.round(w / 20)); const sh = Math.max(8, Math.round(hgt / 20));
  const small = document.createElement('canvas');
  small.width = sw; small.height = sh;
  const sctx = small.getContext('2d');
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(source, 0, 0, sw, sh);
  const sd = sctx.getImageData(0, 0, sw, sh);
  const maxed = maxFilter(sd.data, sw, sh, 2);
  sd.data.set(boxBlur(maxed, sw, sh, 2));
  sctx.putImageData(sd, 0, 0);
  const bgCanvas = document.createElement('canvas');
  bgCanvas.width = w; bgCanvas.height = hgt;
  const bctx = bgCanvas.getContext('2d');
  bctx.imageSmoothingQuality = 'high';
  bctx.drawImage(small, 0, 0, w, hgt);
  const bg = bctx.getImageData(0, 0, w, hgt).data;

  const out = document.createElement('canvas');
  out.width = w; out.height = hgt;
  const octx = out.getContext('2d');
  const img = source.getContext('2d').getImageData(0, 0, w, hgt);
  const d = img.data;
  // Lookup table: paper-relative brightness (0..1, in 1/1024 steps) → final value.
  const curve = new Uint8ClampedArray(1025);
  for (let i = 0; i <= 1024; i++) {
    const v = Math.min(1, (i / 1024) / 0.88); // near-paper becomes pure white
    curve[i] = 255 * Math.pow(v, bw ? 2.4 : 1.7);
  }
  for (let i = 0; i < d.length; i += 4) {
    const r = Math.min(1024, (d[i] / Math.max(bg[i], 24)) * 1024) | 0;
    const g = Math.min(1024, (d[i + 1] / Math.max(bg[i + 1], 24)) * 1024) | 0;
    const b = Math.min(1024, (d[i + 2] / Math.max(bg[i + 2], 24)) * 1024) | 0;
    if (bw) {
      const l = (r * 0.3 + g * 0.59 + b * 0.11) | 0;
      // Soft threshold: pale marks fade out, pen stays solid.
      const t = curve[l];
      const v = t > 200 ? 255 : t < 110 ? 0 : (t - 110) * (255 / 90);
      d[i] = d[i + 1] = d[i + 2] = v;
    } else {
      d[i] = curve[r]; d[i + 1] = curve[g]; d[i + 2] = curve[b];
    }
  }
  octx.putImageData(img, 0, 0);
  return out;
}

function maxFilter(data, w, hgt, r) {
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < hgt; y++) {
    for (let x = 0; x < w; x++) {
      let mr = 0; let mg = 0; let mb = 0;
      for (let dy = -r; dy <= r; dy++) {
        const yy = Math.min(hgt - 1, Math.max(0, y + dy));
        for (let dx = -r; dx <= r; dx++) {
          const xx = Math.min(w - 1, Math.max(0, x + dx));
          const i = (yy * w + xx) * 4;
          if (data[i] > mr) mr = data[i];
          if (data[i + 1] > mg) mg = data[i + 1];
          if (data[i + 2] > mb) mb = data[i + 2];
        }
      }
      const o = (y * w + x) * 4;
      out[o] = mr; out[o + 1] = mg; out[o + 2] = mb; out[o + 3] = 255;
    }
  }
  return out;
}

function boxBlur(data, w, hgt, r) {
  const out = new Uint8ClampedArray(data.length);
  for (let y = 0; y < hgt; y++) {
    for (let x = 0; x < w; x++) {
      let sr = 0; let sg = 0; let sb = 0; let n = 0;
      for (let dy = -r; dy <= r; dy++) {
        const yy = y + dy; if (yy < 0 || yy >= hgt) continue;
        for (let dx = -r; dx <= r; dx++) {
          const xx = x + dx; if (xx < 0 || xx >= w) continue;
          const i = (yy * w + xx) * 4;
          sr += data[i]; sg += data[i + 1]; sb += data[i + 2]; n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = sr / n; out[o + 1] = sg / n; out[o + 2] = sb / n; out[o + 3] = 255;
    }
  }
  return out;
}

/** A turned copy of the canvas (quarter turns clockwise); the same canvas when not turned. */
function rotate(source, quarters) {
  if (!quarters) {
    const copy = document.createElement('canvas');
    copy.width = source.width; copy.height = source.height;
    copy.getContext('2d').drawImage(source, 0, 0);
    return copy;
  }
  const out = document.createElement('canvas');
  const swap = quarters % 2 === 1;
  out.width = swap ? source.height : source.width;
  out.height = swap ? source.width : source.height;
  const ctx = out.getContext('2d');
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((quarters * Math.PI) / 2);
  ctx.drawImage(source, -source.width / 2, -source.height / 2);
  return out;
}

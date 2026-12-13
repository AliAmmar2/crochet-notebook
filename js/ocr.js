// Reads the English text in screenshots, on the device, with Tesseract. Arabic isn't read here:
// handwritten and Arabic patterns are written up separately and restored from a backup.
// Nothing is uploaded. The reader (~7 MB) is fetched the first time it's used and
// then kept by the service worker, so later imports work offline.

const BASE = new URL('../vendor/tesseract/', import.meta.url).href;
let current = null; // the running worker, so a reading can be cancelled

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src;
    s.onload = resolve;
    s.onerror = () => reject(new Error("Couldn't load the text reader. Check your internet connection and try again."));
    document.head.append(s);
  });
}

/**
 * Prepares a picture for reading: dark-mode screenshots (light text on a dark background) are
 * turned into dark text on white, and small pictures are enlarged, both of which read better.
 */
async function prepare(file) {
  let img;
  try {
    img = await createImageBitmap(file);
  } catch {
    const url = URL.createObjectURL(file);
    img = new Image();
    img.src = url;
    await img.decode();
    URL.revokeObjectURL(url);
  }
  const w = img.width; const hgt = img.height;
  const scale = Math.max(w, hgt) < 1200 ? 2 : 1;
  const canvas = document.createElement('canvas');
  canvas.width = w * scale;
  canvas.height = hgt * scale;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const px = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = px.data;
  let sum = 0;
  for (let i = 0; i < d.length; i += 16) sum += 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
  const dark = sum / (d.length / 16) < 110;
  for (let i = 0; i < d.length; i += 4) {
    let g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    if (dark) g = 255 - g;
    d[i] = d[i + 1] = d[i + 2] = g;
  }
  ctx.putImageData(px, 0, 0);
  return canvas;
}

/** Tidies what the reader found: trims lines, drops stray marks and repeated blank lines. */
function tidy(text) {
  const out = [];
  for (const raw of text.split('\n')) {
    const line = raw
      .replace(/[‎‏‪-‮⁦-⁩]/g, '') // invisible direction marks
      .replace(/\)\s*([\d٠-٩]+)\s*\(/g, '($1)') // Arabic lines come back with ")6(" for "(6)"
      .replace(/\s+/g, ' ')
      .trim();
    if (!line) continue; // the reader adds blank lines between paragraphs
    const meaningful = (line.match(/[\p{L}\p{N}]/gu) || []).length;
    if (meaningful < 2 && !/^\d+$/.test(line)) continue; // "|", "—", a lone letter
    out.push(line);
  }
  return out.join('\n');
}

/**
 * Reads every picture in order and returns their text, one picture after another.
 * onStatus(text, fraction) reports progress for the screen.
 */
export async function readScreenshots(files, onStatus = () => {}) {
  onStatus('Getting the text reader ready…', 0);
  if (!window.Tesseract) await loadScript(`${BASE}tesseract.min.js`);
  let index = 0;
  const worker = await window.Tesseract.createWorker('eng', 1, {
    workerPath: `${BASE}worker.min.js`,
    corePath: `${BASE}core`,
    langPath: `${BASE}lang`,
    workerBlobURL: false,
    logger: (m) => {
      if (m.status === 'recognizing text') {
        const n = files.length;
        onStatus(n > 1 ? `Reading picture ${index + 1} of ${n}…` : 'Reading the picture…', (index + m.progress) / n);
      } else if (/loading/.test(m.status)) {
        onStatus('Getting the text reader ready… (the first time takes a little longer)', 0);
      }
    },
    errorHandler: () => {},
  });
  current = worker;
  try {
    const texts = [];
    for (index = 0; index < files.length; index++) {
      const canvas = await prepare(files[index]);
      const { data } = await worker.recognize(canvas);
      const t = tidy(data.text || '');
      if (t) texts.push(t);
    }
    onStatus('Done', 1);
    return texts.join('\n\n');
  } finally {
    current = null;
    worker.terminate();
  }
}

/** Stops a reading in progress. */
export function cancelReading() {
  current?.terminate();
  current = null;
}

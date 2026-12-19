// Sharing one pattern with someone: as a single PDF, or as pictures. The written parts of the
// pattern are drawn onto page images (so Arabic shows correctly everywhere), and the photos and
// pattern pages follow. Everything is made on the phone.
import * as db from './db.js';
import { h, dialog, snackbar, loadImage } from './ui.js';
import { isRtlText } from './search.js';
import { displayLines, TITLE, BOLD } from './patternText.js';
import { coverPhoto, pagesOf, picturesOf, formatHook, weightLabel, sectionById } from './model.js';

const PAGE_W = 1240; // A4 at 150 dpi
const PAGE_H = 1754;
const MARGIN = 100;
const MAX_PICTURE = 2400;
const FONT = '-apple-system, "SF Arabic", "Geeza Pro", "Segoe UI", "Noto Naskh Arabic", Arial, sans-serif';

export async function sharePattern(doc, categoryName) {
  const how = await dialog({
    title: 'Share this pattern',
    body: (finish) => h('div.kind-options',
      h('button.kind-option', { type: 'button', onclick: () => finish('pdf') },
        h('div.kind-title', 'As a PDF'), h('div.kind-text', 'One file with everything, easy to open on any phone or computer.')),
      h('button.kind-option', { type: 'button', onclick: () => finish('images') },
        h('div.kind-title', 'As pictures'), h('div.kind-text', 'Separate pictures, good for WhatsApp or Instagram.'))),
    buttons: [{ label: 'Cancel', value: null }],
  });
  if (!how) return;

  snackbar('Preparing…');
  let files;
  try {
    const pages = await buildPages(doc, categoryName);
    const name = fileName(doc.pattern.title);
    files = how === 'pdf'
      ? [new File([makePdf(pages)], `${name}.pdf`, { type: 'application/pdf' })]
      : pages.map((p, i) => new File([p.bytes], pages.length > 1 ? `${name} ${i + 1}.jpg` : `${name}.jpg`, { type: 'image/jpeg' }));
  } catch {
    snackbar("Couldn't prepare the pattern for sharing.");
    return;
  }
  document.querySelector('.snackbar')?.remove();

  const canShare = navigator.canShare && navigator.canShare({ files });
  const what = how === 'pdf' ? 'The PDF' : (files.length === 1 ? 'The picture' : `The ${files.length} pictures`);
  // The share sheet must open straight from a tap, so it is opened by this dialog's button.
  await dialog({
    title: 'Ready to share',
    body: h('p', canShare ? `${what} ${files.length > 1 ? 'are' : 'is'} ready.` : `${what} will be downloaded.`),
    buttons: [
      { label: 'Cancel', value: false },
      {
        label: canShare ? 'Share' : 'Download',
        primary: true,
        value: () => {
          if (canShare) navigator.share({ files, title: doc.pattern.title || 'Pattern' }).catch(() => {});
          else download(files);
          return true;
        },
      },
    ],
  });
}

function download(files) {
  for (const f of files) {
    const url = URL.createObjectURL(f);
    const a = h('a', { href: url, download: f.name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}

const fileName = (title) => (title || 'Pattern').replace(/[\\/:*?"<>|\n\r]+/g, ' ').trim().slice(0, 80) || 'Pattern';

/** All pages as JPEG: the cover photo, the written pattern, the pattern pages, the other photos. */
async function buildPages(doc, categoryName) {
  const out = [];
  const cover = coverPhoto(doc);
  if (cover) out.push(await photoPage(cover.fileName));
  for (const canvas of textPages(doc, categoryName)) out.push(await toJpeg(canvas));
  for (const ph of pagesOf(doc)) out.push(await photoPage(ph.fileName));
  for (const ph of picturesOf(doc)) if (ph !== cover) out.push(await photoPage(ph.fileName));
  const pages = out.filter(Boolean);
  // Nothing at all to show (only a title): one page with the title.
  if (!pages.length) for (const canvas of textPages(doc, categoryName, true)) pages.push(await toJpeg(canvas));
  return pages;
}

async function photoPage(name) {
  const blob = await db.getPhoto(name);
  if (!blob) return null;
  const bitmap = await loadImage(blob);
  const k = Math.min(1, MAX_PICTURE / Math.max(bitmap.width, bitmap.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bitmap.width * k); c.height = Math.round(bitmap.height * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height); // PNG transparency → white
  ctx.drawImage(bitmap, 0, 0, c.width, c.height);
  return toJpeg(c);
}

async function toJpeg(canvas) {
  const blob = await new Promise((r) => canvas.toBlob(r, 'image/jpeg', 0.9));
  return { bytes: new Uint8Array(await blob.arrayBuffer()), w: canvas.width, h: canvas.height };
}

// ---------- The written pattern, drawn as pages ----------

/** Lines to draw: { text, size, bold, color, gap } */
function textLines(doc, categoryName) {
  const p = doc.pattern;
  const lines = [];
  const add = (text, size = 30, opts = {}) => lines.push({ text, size, bold: false, color: '#222', gap: 0, ...opts });
  const meta = [categoryName, doc.hooks.length ? `Hook ${doc.hooks.map(formatHook).join(', ')}` : null].filter(Boolean).join('  ·  ');
  if (meta) add(meta, 28, { color: '#3c5856' });
  for (const y of doc.yarns) {
    const t = [y.brand, y.weight ? weightLabel(y.weight) : '', y.color, y.amount].filter((x) => x && x.trim()).join(' · ');
    if (t) add(`Yarn: ${t}`, 28, { color: '#3c5856' });
  }
  p.source.split('\n').map((l) => l.trim()).filter(Boolean).forEach((l, i) => add(i ? l : `Source: ${l}`, 28, { color: '#3c5856' }));
  if (p.notes.trim()) {
    add('Notes', 34, { bold: true, gap: 24 });
    for (const l of p.notes.trimEnd().split('\n')) add(l);
  }
  if (p.isFreeText) {
    if (p.body.trim()) {
      lines.push({ text: '', size: 30, gap: 10 });
      for (const l of displayLines(p.body)) {
        // Right to left, whatever the language. #Title# lines are drawn bold; other #words#
        // just lose their # marks.
        const text = l.replace(BOLD, '$1');
        if (TITLE.test(l)) add(text, 32, { bold: true, gap: 14, rtl: true }); else add(text, 30, { rtl: true });
      }
    }
  } else {
    for (const s of doc.sections) {
      const sec = s.section;
      const source = sectionById(doc, sec.linkedSectionId);
      if (!s.steps.length && !source && !sec.notes.trim()) continue;
      const name = sec.name.trim();
      if (name || sec.quantity > 1) add([name || 'Part', sec.quantity > 1 ? `(make ${sec.quantity})` : ''].filter(Boolean).join('  '), 34, { bold: true, gap: 28 });
      if (source) add(`Same as ${source.section.name.trim() || 'another part'}${sec.linkNote.trim() ? ` — ${sec.linkNote.trim()}` : ''}`, 28, { color: '#3c5856' });
      if (sec.notes.trim()) for (const l of sec.notes.trimEnd().split('\n')) add(l, 28, { color: '#3c5856' });
      for (const st of s.steps) {
        add([st.label, st.text, st.stitchCount != null ? `(${st.stitchCount})` : ''].filter((x) => x && String(x).trim()).join('  '));
        if (st.note?.trim()) add(st.note.trim(), 26, { color: '#3c5856' });
      }
    }
  }
  return lines;
}

function textPages(doc, categoryName, force = false) {
  const lines = textLines(doc, categoryName);
  const title = doc.pattern.title.trim() || 'Untitled pattern';
  // A pattern that is only pages or photos needs no text page: the file name carries the title.
  const hasText = lines.some((l) => l.bold || (l.text && l.color === '#222'));
  if (!hasText && !force) return [];

  const pages = [];
  let ctx; let y;
  const newPage = () => {
    const c = document.createElement('canvas');
    c.width = PAGE_W; c.height = PAGE_H;
    ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, PAGE_W, PAGE_H);
    ctx.textBaseline = 'alphabetic';
    pages.push(c);
    y = MARGIN;
  };
  const draw = (text, size, bold, color, forceRtl = false) => {
    const rtl = forceRtl || isRtlText(text);
    const style = () => {
      ctx.font = `${bold ? '700 ' : ''}${size}px ${FONT}`;
      ctx.direction = rtl ? 'rtl' : 'ltr';
      ctx.textAlign = 'start';
      ctx.fillStyle = color;
    };
    style();
    const lineH = Math.round(size * 1.5);
    for (const row of wrap(ctx, text, PAGE_W - MARGIN * 2)) {
      if (y + lineH > PAGE_H - MARGIN) { newPage(); style(); }
      y += lineH;
      ctx.fillText(row, rtl ? PAGE_W - MARGIN : MARGIN, y - Math.round(size * 0.4));
    }
  };
  newPage();
  draw(title, 54, true, '#00807e');
  y += 8;
  for (const l of lines) {
    y += l.gap || 0;
    if (!l.text.trim()) { y += Math.round(l.size * 0.8); continue; }
    draw(l.text, l.size, l.bold, l.color, l.rtl);
  }
  return pages;
}

function wrap(ctx, text, width) {
  const words = text.split(/(\s+)/);
  const rows = [];
  let row = '';
  for (const w of words) {
    const next = row + w;
    if (row.trim() && ctx.measureText(next.trimEnd()).width > width) {
      rows.push(row.trimEnd());
      row = w.trimStart();
    } else row = next;
  }
  if (row.trim()) rows.push(row.trimEnd());
  return rows.length ? rows : [''];
}

// ---------- A small PDF writer: one JPEG per page ----------

export function makePdf(images) {
  const enc = new TextEncoder();
  const parts = [];
  let length = 0;
  const offsets = [];
  const push = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); length += b.length; };
  const begin = (num) => { offsets[num] = length; push(`${num} 0 obj\n`); };
  const end = () => push('\nendobj\n');

  push(new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])); // %PDF-1.4 + binary marker
  const n = images.length;
  const kids = images.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  begin(1); push('<< /Type /Catalog /Pages 2 0 R >>'); end();
  begin(2); push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`); end();
  images.forEach((img, i) => {
    const pageNum = 3 + i * 3; const contentNum = pageNum + 1; const imageNum = pageNum + 2;
    // Pages are A4 wide; their height follows the picture.
    const pw = 595.28; const ph = +(pw * img.h / img.w).toFixed(2);
    begin(pageNum);
    push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 ${imageNum} 0 R >> >> /Contents ${contentNum} 0 R >>`);
    end();
    const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
    begin(contentNum); push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`); end();
    begin(imageNum);
    push(`<< /Type /XObject /Subtype /Image /Width ${img.w} /Height ${img.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${img.bytes.length} >>\nstream\n`);
    push(img.bytes);
    push('\nendstream');
    end();
  });
  const count = 2 + n * 3;
  const xrefAt = length;
  let xref = `xref\n0 ${count + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= count; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  push(xref);
  push(`trailer\n<< /Size ${count + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

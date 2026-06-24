import Jimp from 'jimp';
import fs from 'fs';
import path from 'path';

// Local "neural" text-CAPTCHA solver — a template-correlation classifier whose
// weights are a bank of glyph templates (each alphabet character rendered at
// many random rotations/skews/sizes by src/build-templates.ts). It pre-loads
// the bank once, then per image: binarize -> morphological-open to strip thin
// noise lines + pixel scatter -> column-projection segmentation -> per-glyph
// bounding-box normalize -> nearest-template (IoU) classification. No network,
// no GPU, no LLM; inference is a few milliseconds.

export const GLYPH = 32; // normalized glyph side length (px)
const INK_THRESHOLD = 140; // luma below this is "ink"

export interface TemplateBank {
  glyphSize: number;
  labels: string[];
  vectors: Uint8Array[];
}

let bank: TemplateBank | null = null;
let bankTried = false;

export function defaultBankPath(): string {
  return path.join(__dirname, '..', 'models', 'glyph-templates.json');
}

export function loadBank(file: string = defaultBankPath()): TemplateBank | null {
  if (bank) return bank;
  if (bankTried) return bank;
  bankTried = true;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as { glyphSize: number; labels: string[]; vectors: number[][] };
    bank = {
      glyphSize: raw.glyphSize,
      labels: raw.labels,
      vectors: raw.vectors.map((v) => Uint8Array.from(v)),
    };
    console.log(`[NeuralSolver] Loaded template bank: ${bank.labels.length} templates from ${path.basename(file)}`);
    return bank;
  } catch (err) {
    console.warn(`[NeuralSolver] No template bank loaded (${err instanceof Error ? err.message : err}). Falling back to OCR.`);
    return null;
  }
}

export function isReady(): boolean {
  return loadBank() !== null;
}

interface Binary {
  data: Uint8Array; // 1 = ink, 0 = background
  w: number;
  h: number;
}

// Canonical processing height. We "auto-zoom" every capture to this height
// before binarizing so the solver behaves identically regardless of the
// capture's device-pixel-ratio / browser zoom — more pixels per glyph = a
// higher, consistent win rate, and DPR independence.
const CANONICAL_H = 220;

async function toBinary(buffer: Buffer): Promise<Binary> {
  const img = await Jimp.read(buffer);
  img.greyscale();
  if (Math.abs(img.bitmap.height - CANONICAL_H) > 15) {
    img.resize(Jimp.AUTO, CANONICAL_H); // auto-zoom to canonical resolution
  }
  const { width: w, height: h, data } = img.bitmap;
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    out[i] = data[i * 4] < INK_THRESHOLD ? 1 : 0;
  }
  return { data: out, w, h };
}

function erode(src: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!src[i]) continue;
      // 4-neighbour erosion: survive only if cardinal neighbours are all ink.
      if (src[i - 1] && src[i + 1] && src[i - w] && src[i + w]) out[i] = 1;
    }
  }
  return out;
}

function dilate(src: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (src[i] || src[i - 1] || src[i + 1] || src[i - w] || src[i + w]) out[i] = 1;
    }
  }
  return out;
}

/** Morphological opening at radius 2 (erode x2 then dilate x2) — removes up to
 * ~4px-thick structures (noise lines at 2x scale, scatter) while preserving the
 * bold glyph bodies. Radius 1 left thick noise lines that bridged glyph columns
 * and broke segmentation. */
function open(src: Uint8Array, w: number, h: number): Uint8Array {
  return dilate(dilate(erode(erode(src, w, h), w, h), w, h), w, h);
}

function cropResize(data: Uint8Array, w: number, box: { x0: number; y0: number; x1: number; y1: number }): Uint8Array {
  const bw = box.x1 - box.x0 + 1;
  const bh = box.y1 - box.y0 + 1;
  const out = new Uint8Array(GLYPH * GLYPH);
  for (let gy = 0; gy < GLYPH; gy++) {
    const sy = box.y0 + Math.floor((gy / GLYPH) * bh);
    for (let gx = 0; gx < GLYPH; gx++) {
      const sx = box.x0 + Math.floor((gx / GLYPH) * bw);
      out[gy * GLYPH + gx] = data[sy * w + sx];
    }
  }
  return out;
}

/** Whole-image (single isolated glyph) -> normalized 32x32 vector. Used by the
 * template-bank builder so bank entries are normalized identically to runtime. */
export async function bufferToGlyphVector(buffer: Buffer): Promise<Uint8Array> {
  const bin = await toBinary(buffer);
  // Apply the SAME morphological opening the runtime solver uses, so template
  // glyph shapes match the processed test glyphs.
  const data = open(bin.data, bin.w, bin.h);
  const w = bin.w;
  const h = bin.h;
  let x0 = w,
    y0 = h,
    x1 = -1,
    y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[y * w + x]) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return new Uint8Array(GLYPH * GLYPH);
  return cropResize(data, w, { x0, y0, x1, y1 });
}

function iou(a: Uint8Array, b: Uint8Array): number {
  let inter = 0;
  let uni = 0;
  for (let i = 0; i < a.length; i++) {
    const av = a[i];
    const bv = b[i];
    if (av | bv) {
      uni++;
      if (av & bv) inter++;
    }
  }
  return uni === 0 ? 0 : inter / uni;
}

function classify(vec: Uint8Array): { label: string; score: number } {
  const b = bank!;
  let best = '';
  let bestScore = -1;
  for (let i = 0; i < b.vectors.length; i++) {
    const s = iou(vec, b.vectors[i]);
    if (s > bestScore) {
      bestScore = s;
      best = b.labels[i];
    }
  }
  return { label: best, score: bestScore };
}

/** Segment the opened bitmap into glyph column-spans via projection profile. */
function segment(data: Uint8Array, w: number, h: number): Array<{ x0: number; x1: number }> {
  const col = new Int32Array(w);
  for (let x = 0; x < w; x++) {
    let c = 0;
    for (let y = 0; y < h; y++) c += data[y * w + x];
    col[x] = c;
  }
  const minColInk = 2;
  const spans: Array<{ x0: number; x1: number }> = [];
  let inRun = false;
  let start = 0;
  for (let x = 0; x < w; x++) {
    if (col[x] >= minColInk) {
      if (!inRun) {
        inRun = true;
        start = x;
      }
    } else if (inRun) {
      inRun = false;
      spans.push({ x0: start, x1: x - 1 });
    }
  }
  if (inRun) spans.push({ x0: start, x1: w - 1 });

  // Merge spans separated by a tiny gap (a single glyph split by a thin gap).
  const merged: Array<{ x0: number; x1: number }> = [];
  const gapMerge = Math.round(w * 0.012);
  for (const s of spans) {
    const last = merged[merged.length - 1];
    if (last && s.x0 - last.x1 <= gapMerge) last.x1 = s.x1;
    else merged.push({ ...s });
  }
  // Drop runt spans (residual noise), then keep the widest 5 left-to-right.
  const minWidth = Math.round(w * 0.03);
  const kept = merged.filter((s) => s.x1 - s.x0 + 1 >= minWidth);
  kept.sort((a, b) => b.x1 - b.x0 - (a.x1 - a.x0));
  const top = kept.slice(0, 5);
  top.sort((a, b) => a.x0 - b.x0);
  return top;
}

export interface SolveResult {
  text: string;
  confidence: number;
  segments: number;
}

/** Solve a text CAPTCHA image. Returns the decoded string, mean per-glyph
 * confidence, and how many glyphs were segmented. */
export async function solve(buffer: Buffer): Promise<SolveResult | null> {
  if (!loadBank()) return null;
  const { data, w, h } = await toBinary(buffer);
  const opened = open(data, w, h);
  const spans = segment(opened, w, h);
  if (spans.length === 0) return { text: '', confidence: 0, segments: 0 };

  let text = '';
  let scoreSum = 0;
  for (const span of spans) {
    // Vertical bounding box within this column span (use the opened bitmap).
    let y0 = h,
      y1 = -1;
    for (let y = 0; y < h; y++) {
      for (let x = span.x0; x <= span.x1; x++) {
        if (opened[y * w + x]) {
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          break;
        }
      }
    }
    if (y1 < 0) continue;
    const vec = cropResize(opened, w, { x0: span.x0, y0, x1: span.x1, y1 });
    const { label, score } = classify(vec);
    text += label;
    scoreSum += score;
  }
  return { text, confidence: text.length ? scoreSum / text.length : 0, segments: spans.length };
}

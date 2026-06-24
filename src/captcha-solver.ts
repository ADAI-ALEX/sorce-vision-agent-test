import Jimp from 'jimp';

// CAPTCHA solver client + local multi-hypothesis ensemble.
//
// HTTP client: sends a cropped challenge image to a local/external solver
// service and parses the returned string. Fails soft (timeout/error/non-OK ->
// null) so the agent can fall back to in-process OCR.
//
// Multi-hypothesis engine: to beat the pⁿ accuracy ceiling on a single static
// CAPTCHA image, we render several in-memory image-processing variants (binary
// threshold, blur/dilate to reconnect broken strokes, inverted pass), solve
// each independently, then fuse the candidate strings with a positional
// majority-vote heuristic. This recovers many single-glyph misreads that no
// single pass would get right.

export async function solveViaService(url: string, image: Buffer, timeoutMs = 8000): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image: image.toString('base64') }),
      signal: controller.signal,
    });
    if (!resp.ok) return null;

    const contentType = resp.headers.get('content-type') || '';
    let raw: string;
    if (contentType.includes('application/json')) {
      const json: any = await resp.json();
      raw = String(json.text ?? json.result ?? json.solution ?? json.answer ?? '');
    } else {
      raw = await resp.text();
    }
    const cleaned = raw.replace(/[^a-zA-Z0-9]/g, '').trim();
    return cleaned || null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export interface CaptchaVariant {
  name: string;
  buffer: Buffer;
}

/**
 * Produces the original image plus several localized image-processing variants.
 * All passes upscale 1.5x first (more pixels per glyph helps the OCR engine).
 *  - threshold:      greyscale + contrast boost + binary threshold (kills noise)
 *  - blur-threshold: greyscale + mild blur to reconnect broken strokes, then threshold
 *  - invert:         greyscale + threshold + colour inversion (light-on-dark pass)
 */
export async function generateVariants(png: Buffer): Promise<CaptchaVariant[]> {
  const variants: CaptchaVariant[] = [{ name: 'original', buffer: png }];
  try {
    const base = await Jimp.read(png);
    const emit = async (name: string, build: (img: Jimp) => Jimp): Promise<void> => {
      // Isolate each pass: one failing filter (e.g. Jimp "image too small")
      // must not abort the remaining variants and cost the ensemble its votes.
      try {
        const img = build(base.clone());
        variants.push({ name, buffer: await img.getBufferAsync(Jimp.MIME_PNG) });
      } catch {
        /* skip this single variant */
      }
    };
    // A spread of passes so the positional majority vote has independent
    // opinions to fuse. Different thresholds catch glyphs at different stroke
    // weights; blur reconnects strokes broken by noise lines; invert gives a
    // light-on-dark read; normalize stretches faint contrast.
    await emit('threshold-mid', (img) => img.greyscale().scale(1.6).contrast(0.4).threshold({ max: 150 }));
    await emit('threshold-low', (img) => img.greyscale().scale(1.6).contrast(0.5).threshold({ max: 120 }));
    await emit('threshold-high', (img) => img.greyscale().scale(1.6).contrast(0.3).threshold({ max: 175 }));
    await emit('blur-threshold', (img) => img.greyscale().scale(1.6).blur(1).threshold({ max: 160 }));
    await emit('normalize-threshold', (img) => img.greyscale().scale(1.6).normalize().threshold({ max: 150 }));
    await emit('invert', (img) => img.greyscale().scale(1.6).contrast(0.3).threshold({ max: 150 }).invert());
  } catch {
    // If Jimp fails for any reason, we still return the original variant.
  }
  return variants;
}

const CONFUSABLE_FRAGMENTS = /(.)\1\1/; // 3+ identical chars in a row = likely a duplication artifact

/**
 * Fuses candidate strings from the variant passes into a single best guess.
 *  1. Normalize, drop empties.
 *  2. Pick the modal string length (most variants agree on this length).
 *  3. Among candidates of that length, take a per-position majority vote.
 *  4. Tie-break / sanity: penalize candidates with 3+ repeated-char runs.
 */
export function pickBestCandidate(candidates: string[]): string {
  const cleaned = candidates
    .map((c) => (c || '').replace(/[^a-zA-Z0-9]/g, '').toLowerCase())
    .filter((c) => c.length > 0);
  if (cleaned.length === 0) return '';
  if (cleaned.length === 1) return cleaned[0];

  // Weight candidates: those without duplication artifacts count double.
  const weighted: { s: string; w: number }[] = cleaned.map((s) => ({ s, w: CONFUSABLE_FRAGMENTS.test(s) ? 1 : 2 }));

  const lenWeight = new Map<number, number>();
  for (const { s, w } of weighted) lenWeight.set(s.length, (lenWeight.get(s.length) ?? 0) + w);
  let modalLen = weighted[0].s.length;
  let bestLenW = 0;
  for (const [len, w] of lenWeight) {
    if (w > bestLenW) {
      bestLenW = w;
      modalLen = len;
    }
  }

  const sameLen = weighted.filter(({ s }) => s.length === modalLen);
  let consensus = '';
  for (let i = 0; i < modalLen; i++) {
    const freq = new Map<string, number>();
    for (const { s, w } of sameLen) freq.set(s[i], (freq.get(s[i]) ?? 0) + w);
    let bestCh = sameLen[0].s[i];
    let bestN = 0;
    for (const [ch, n] of freq) {
      if (n > bestN) {
        bestN = n;
        bestCh = ch;
      }
    }
    consensus += bestCh;
  }
  return consensus;
}

export interface TextCaptchaPayload {
  svg: string;
  text: string;
}

export interface SliderCaptchaPayload {
  targetFraction: number; // 0..1 position of the gap along the track width
}

// Curated alphabet: excludes characters that Tesseract reliably confuses on
// short random strings (s/5, b/6/8, g/9/q, 2/z, plus l/o/0/1/i). What remains
// is a set of glyphs the local OCR reads with very high per-character accuracy,
// which matters because one wrong char fails the whole string (accuracy ≈ pⁿ).
// Stays in sync with the OCR character whitelist in src/ocr.ts.
export const CAPTCHA_ALPHABET = 'acdefhkmnprtuvwxy347';

// Render one isolated glyph as an SVG, distorted like the real CAPTCHA, used by
// the template-bank builder (src/build-templates.ts) to synthesize training
// samples for the neural template solver.
export function renderGlyphSvg(ch: string, opts?: { rot?: number; skew?: number; fontSize?: number }): string {
  const W = 60;
  const H = 64;
  const rot = (opts?.rot ?? Math.random() * 30 - 15).toFixed(1);
  const skew = (opts?.skew ?? Math.random() * 24 - 12).toFixed(1);
  const fontSize = opts?.fontSize ?? 44 + Math.floor(Math.random() * 8);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    `<rect width="${W}" height="${H}" fill="#fff"/>` +
    `<text x="0" y="0" font-family="Arial,Helvetica,sans-serif" font-size="${fontSize}" font-weight="700" ` +
    `fill="#111" transform="translate(${W / 2} ${H / 2 + fontSize * 0.34}) rotate(${rot}) skewX(${skew})" text-anchor="middle">${ch}</text>` +
    `</svg>`
  );
}

/** Adversarial text CAPTCHA, generated locally as a rasterizable SVG image —
 * no network call, no LLM, and not a single readable DOM text node. Each glyph
 * is individually rotated (-15..+15deg), skewed, vertically jittered, and set
 * with variable letter-spacing, over a field of random noise lines and pixel
 * scatter. This simulates real anti-bot obfuscation and forces the agent to
 * screenshot and OCR it (see src/ocr.ts) — deliberate friction to exercise the
 * Jimp multi-hypothesis ensemble (contrast / threshold / blur / invert). */
export function generateTextCaptcha(): TextCaptchaPayload {
  const size = 5;
  const W = 330;
  const H = 100;

  let text = '';
  let glyphs = '';
  // Variable letter-spacing, but a wide enough step that glyph bodies stay
  // separable (the neural template solver segments by column projection after
  // morphological line removal — overlap would break that).
  let x = 30;
  for (let i = 0; i < size; i++) {
    const ch = CAPTCHA_ALPHABET[Math.floor(Math.random() * CAPTCHA_ALPHABET.length)];
    text += ch;
    const y = 62 + (Math.random() * 14 - 7); // vertical jitter
    const rot = (Math.random() * 30 - 15).toFixed(1); // -15..+15 degrees
    const skew = (Math.random() * 24 - 12).toFixed(1); // -12..+12 skewX
    const fontSize = 44 + Math.floor(Math.random() * 8); // 44..51
    const shade = 20 + Math.floor(Math.random() * 45);
    glyphs +=
      `<text x="0" y="0" font-family="Arial,Helvetica,sans-serif" font-size="${fontSize}" font-weight="700" ` +
      `fill="rgb(${shade},${shade},${shade})" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${rot}) skewX(${skew})">${ch}</text>`;
    x += 50 + Math.random() * 10; // wide variable spacing (50-60px)
  }

  // 3-5 random thin noise lines crossing the glyphs (thin enough to be removed
  // by the solver's morphological opening, but real friction for raw OCR).
  let noise = '';
  const lineCount = 3 + Math.floor(Math.random() * 3);
  for (let i = 0; i < lineCount; i++) {
    const shade = 90 + Math.floor(Math.random() * 70);
    noise +=
      `<line x1="${(Math.random() * W).toFixed(1)}" y1="${(Math.random() * H).toFixed(1)}" ` +
      `x2="${(Math.random() * W).toFixed(1)}" y2="${(Math.random() * H).toFixed(1)}" ` +
      `stroke="rgb(${shade},${shade},${shade})" stroke-width="${(0.6 + Math.random() * 0.6).toFixed(1)}" opacity="0.55"/>`;
  }
  // Light scatter of fine pixel noise across the whole canvas.
  for (let i = 0; i < 80; i++) {
    const shade = 60 + Math.floor(Math.random() * 120);
    noise += `<circle cx="${(Math.random() * W).toFixed(1)}" cy="${(Math.random() * H).toFixed(1)}" r="${(
      0.4 +
      Math.random() * 0.5
    ).toFixed(1)}" fill="rgb(${shade},${shade},${shade})" opacity="0.5"/>`;
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><rect width="${W}" height="${H}" fill="#eee"/>${noise}${glyphs}</svg>`;
  return { svg, text };
}

/** Slider/puzzle CAPTCHA target — solvable only via real canvas pixel
 * analysis (the agent must find the red gap marker itself, not read this
 * value from the DOM). */
export function generateSliderCaptcha(): SliderCaptchaPayload {
  const targetFraction = 0.25 + Math.random() * 0.5;
  return { targetFraction };
}

import { chromium } from 'playwright';
import fs from 'fs';
import path from 'path';
import { CAPTCHA_ALPHABET, renderGlyphSvg } from './captcha';
import { bufferToGlyphVector, defaultBankPath } from './neural-solver';

// One-time "training" step for the neural template solver: render each alphabet
// glyph at many random rotations/skews/sizes (the same distortion the live
// CAPTCHA uses), normalize each to a 32x32 binary vector, and persist the whole
// bank to models/glyph-templates.json. The solver pre-loads this at startup.

const VARIANTS_PER_GLYPH = 40;

async function main(): Promise<void> {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ deviceScaleFactor: 2 });
  const page = await ctx.newPage();

  const labels: string[] = [];
  const vectors: number[][] = [];

  console.log(`[BuildTemplates] Rendering ${CAPTCHA_ALPHABET.length} glyphs x ${VARIANTS_PER_GLYPH} variants...`);
  for (const ch of CAPTCHA_ALPHABET) {
    for (let k = 0; k < VARIANTS_PER_GLYPH; k++) {
      const svg = renderGlyphSvg(ch);
      await page.setContent(`<body style="margin:0">${svg}</body>`);
      const el = await page.$('svg');
      if (!el) continue;
      const buf = await el.screenshot({ omitBackground: false });
      const vec = await bufferToGlyphVector(buf);
      labels.push(ch);
      vectors.push(Array.from(vec));
    }
  }

  await ctx.close();
  await browser.close();

  const out = defaultBankPath();
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify({ glyphSize: 32, labels, vectors }));
  console.log(`[BuildTemplates] Wrote ${labels.length} templates -> ${out}`);
}

main().catch((err) => {
  console.error('build-templates failed:', err);
  process.exit(1);
});

import express from 'express';
import { SOLVER_PORT } from './config';
import { ocrText, shutdownOcr } from './ocr';
import { loadBank, solve as neuralSolve } from './neural-solver';

// Local CAPTCHA solver microservice. Primary engine is the neural template
// solver (pre-loaded glyph bank, morphological denoise + segmentation +
// nearest-template classification, ~30ms). Tesseract OCR is the fallback when
// the neural read is low-confidence or returns the wrong glyph count. 100%
// local, $0, no GPU/LLM.

const CONF_THRESHOLD = 0.6;

const app = express();
app.use(express.json({ limit: '12mb' }));

// Pre-load model weights (the glyph template bank) at startup.
const bankReady = loadBank() !== null;

app.get('/health', (_req, res) => res.json({ ok: true, neural: bankReady }));

app.post('/solve', async (req, res) => {
  try {
    const b64: unknown = req.body?.image;
    if (typeof b64 !== 'string' || !b64) {
      res.status(400).json({ error: 'Expected JSON body { image: <base64> }' });
      return;
    }
    const buffer = Buffer.from(b64, 'base64');

    const t0 = Date.now();
    const neural = await neuralSolve(buffer);
    if (neural && neural.segments === 5 && neural.confidence >= CONF_THRESHOLD && neural.text.length === 5) {
      console.log(`[Solver] neural -> "${neural.text}" (conf ${neural.confidence.toFixed(2)}, ${Date.now() - t0}ms)`);
      res.json({ text: neural.text, method: 'neural', confidence: neural.confidence });
      return;
    }

    const recognized = await ocrText(buffer);
    const text = recognized.replace(/[^a-zA-Z0-9]/g, '').trim();
    console.log(`[Solver] neural low-confidence (${neural?.confidence.toFixed(2) ?? 'n/a'}); OCR fallback -> "${text}"`);
    res.json({ text, method: 'ocr-fallback' });
  } catch (err) {
    console.error('[Solver] error:', err);
    res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
  }
});

const server = app.listen(SOLVER_PORT, () => {
  console.log(
    `[Solver] Local CAPTCHA solver listening on http://localhost:${SOLVER_PORT}/solve (neural bank: ${bankReady ? 'loaded' : 'MISSING'})`
  );
});

async function shutdown(): Promise<void> {
  await shutdownOcr();
  server.close(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

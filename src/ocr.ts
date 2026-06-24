import path from 'path';
import { createWorker, Worker } from 'tesseract.js';

// Local, offline OCR — no LLM, no network calls after the one-time English
// language data download (cached under .tessdata/, analogous to the
// Playwright browser binary download). A single worker is reused across
// every text CAPTCHA solve in a run, since spinning one up per page is slow.
let workerPromise: Promise<Worker> | null = null;

function getWorker(): Promise<Worker> {
  if (!workerPromise) {
    workerPromise = createWorker('eng', 1, {
      cachePath: path.join(__dirname, '..', '.tessdata'),
    }).then(async (worker) => {
      // CAPTCHA-tuned recognition: restrict the alphabet to the characters
      // svg-captcha can emit and treat the image as a single line of text.
      // Both dramatically cut misreads on short distorted strings vs. the
      // default document-mode recognizer.
      await worker.setParameters({
        tessedit_char_whitelist: 'acdefhkmnprtuvwxyACDEFHKMNPRTUVWXY347',
        tessedit_pageseg_mode: '7' as any,
      });
      return worker;
    });
  }
  return workerPromise;
}

export async function ocrText(image: Buffer): Promise<string> {
  const worker = await getWorker();
  const {
    data: { text },
  } = await worker.recognize(image);
  return text ?? '';
}

export async function shutdownOcr(): Promise<void> {
  if (workerPromise) {
    const worker = await workerPromise;
    await worker.terminate();
    workerPromise = null;
  }
}

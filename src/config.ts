export const PORT = 5050;
export const BASE_URL = `http://localhost:${PORT}`;
export const TOTAL_PAGES = 10;

// Local CAPTCHA solver microservice (src/solver-service.ts).
export const SOLVER_PORT = 5005;

// Optional external/local CAPTCHA solver endpoint. When set, text CAPTCHAs are
// routed here (POST {image: base64} -> {text}). When empty, the agent uses its
// own in-process Tesseract OCR. Repoint at your own service via the env var:
//   set CAPTCHA_SOLVER_URL=http://localhost:5000/solve
export const CAPTCHA_SOLVER_URL = process.env.CAPTCHA_SOLVER_URL ?? '';

// Execution cadence (milliseconds). Burst-and-pause keystroke rhythm: characters
// inside a word cluster fire at blazing speed, then a longer "cognitive" pause
// lands at word boundaries / punctuation / field transitions — mirroring a fast
// touch-typist. Other constants trimmed hard for the <5s-per-page budget.
export const TIMING = {
  // intra-cluster keystrokes (blazing)
  typeBurstMinMs: 10,
  typeBurstMaxMs: 20,
  // cognitive pauses at boundaries
  pauseMinMs: 110,
  pauseMaxMs: 210,
  spacePauseChance: 0.25, // only a fraction of spaces get a full pause (keeps short identifiers snappy)
  fieldTransitionMinMs: 60,
  fieldTransitionMaxMs: 120,
  // interaction settle / waits — trimmed to the minimum that stays reliable
  clickSettleMinMs: 8,
  clickSettleMaxMs: 18,
  postModalMs: 35,
  postStepperMs: 70,
  postSubmitMs: 130,
  postCaptchaMs: 50,
  mouseStepMinMs: 0,
  mouseStepMaxMs: 1,
  mouseMaxSteps: 12,
};

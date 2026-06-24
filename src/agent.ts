import { Browser, BrowserContext, Page, chromium } from 'playwright';
import { BASE_URL, CAPTCHA_SOLVER_URL, TIMING, TOTAL_PAGES } from './config';
import { generateVariants, pickBestCandidate, solveViaService } from './captcha-solver';
import { ocrText, shutdownOcr } from './ocr';
import { solve as neuralSolve } from './neural-solver';
import { DEMO_PAYLOAD } from './payload';
import { DynamicControl, FieldRect, FieldRole, PageMetrics } from './types';
import { drawOverlay, drawTargetHighlight, hasBlockingModal, pointIsObstructed, scanLayout } from './vision';

const MAX_ITERATIONS = 70;
const MAX_CAPTCHA_ATTEMPTS = 5;
const MAX_DYNAMIC_ATTEMPTS = 20;
const MAX_AUDIT_ATTEMPTS = 25;
const MAX_VALIDATION_ATTEMPTS = 12;
const FIELD_ROLES: FieldRole[] = ['name', 'email', 'phone', 'question'];
const REVEAL_INTENT = /additional|more|other|provide|specify|details?|comment|feedback|expand|extra/i;
// Marketing / promotional opt-ins the agent declines by default (privacy-first),
// unless ticking is a hard requirement to advance the form.
const MARKETING_OPTIN = /newsletter|subscribe|promo|marketing|offers?|updates?|deals?|mailing|opt.?in|special|partners?/i;

const rng = (min: number, max: number) => min + Math.random() * (max - min);

/** Node-side semantic inference for a dynamic text field's value, derived from
 * its label/placeholder — no LLM, just a deterministic keyword map with a
 * format-mimicking fallback for pattern-y placeholders. */
function inferDynamicValue(label: string, placeholder: string): string {
  const l = `${label} ${placeholder}`.toLowerCase();
  // Free-text / notes / feedback fields (incl. conditionally-revealed ones).
  if (/feedback|describe|explain|detail|remark|note|comment|message|provide/.test(l))
    return 'Additional details provided for verification purposes.';
  // Ambiguous identifier-style labels (Verification ID vs Tax Number, etc.).
  if (/tax|vat/.test(l)) return '123456789';
  if (/verification|verify/.test(l)) return 'VERIFY-7788';
  if (/registration|registr/.test(l)) return 'REG-2024-001';
  // Company before name so "Company Name" doesn't resolve to the person name.
  if (/company|organi|employer|business/.test(l)) return 'Acme Corporation';
  if (/\bid\b|identifier|reference|account/.test(l)) return 'ID-44719';
  // Core payload fields — so the audit fills a missed core box correctly too.
  if (/e-?mail/.test(l)) return DEMO_PAYLOAD.email;
  if (/phone|mobile|telephone|\btel\b/.test(l)) return DEMO_PAYLOAD.phone;
  if (/post.?code|zip/.test(l)) return 'SW1A 1AA';
  if (/address|street/.test(l)) return '10 Downing Street';
  if (/city|town/.test(l)) return 'London';
  if (/country/.test(l)) return 'United Kingdom';
  if (/county|state|region/.test(l)) return 'Greater London';
  if (/age/.test(l)) return '30';
  if (/date|dob|birth/.test(l)) return '1990-01-01';
  if (/website|url/.test(l)) return 'https://example.com';
  if (/job|title|role|occupation|position/.test(l)) return 'Automation Engineer';
  if (/department|industry/.test(l)) return 'Engineering';
  if (/question|inquiry/.test(l)) return DEMO_PAYLOAD.question;
  if (/full.?name|first.?name|last.?name|\bname\b|your name|contact name|customer name/.test(l)) return DEMO_PAYLOAD.name;
  if (/code|number/.test(l)) return 'REF-12345';
  // Format-mimicking fallback: keep the shape of a pattern-y placeholder.
  if (placeholder && /\d/.test(placeholder) && /[a-z]/i.test(placeholder)) {
    return placeholder.replace(/[a-z]/g, 'a').replace(/[A-Z]/g, 'A').replace(/\d/g, '1');
  }
  return 'N/A';
}

interface Point {
  x: number;
  y: number;
}

function cubicBezier(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const mt = 1 - t;
  return {
    x: mt * mt * mt * p0.x + 3 * mt * mt * t * p1.x + 3 * mt * t * t * p2.x + t * t * t * p3.x,
    y: mt * mt * mt * p0.y + 3 * mt * mt * t * p1.y + 3 * mt * t * t * p2.y + t * t * t * p3.y,
  };
}

/**
 * Self-Adjusting Vision-Heuristic Browser Agent.
 *
 * Runs an iterative perception loop instead of a hardcoded script: on every
 * tick it re-scans the live DOM (scanLayout), evaluates a priority-ordered
 * set of candidate actions (a lightweight Tree-of-Thought branch selection —
 * modal interception > error recovery > field filling > step advancement >
 * submission), commits to the highest-priority branch, then re-observes.
 * 100% local DOM introspection, $0 cost, no LLM calls.
 */
export class CoordinateAgent {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  private mousePos: Point = { x: 0, y: 0 };
  private captchaUsedService = false;
  private viewportHeight = 768;

  async launch(): Promise<void> {
    // Open MAXIMIZED to the real screen (viewport:null) instead of forcing an
    // oversized 2200px viewport. The oversized window used to spill past laptop
    // screens, prompting a manual browser zoom — and zoom desynchronizes CSS
    // pixels from rendered pixels, which corrupted the CAPTCHA screenshot clip.
    // Tall pages are now handled by scroll-into-view, not a giant viewport.
    this.browser = await chromium.launch({ headless: false, args: ['--start-maximized'] });
    this.context = await this.browser.newContext({ viewport: null });
    this.page = await this.context.newPage();
    this.viewportHeight = (await this.page.evaluate(() => window.innerHeight).catch(() => 768)) || 768;
  }

  async close(): Promise<void> {
    await this.context?.close();
    await this.browser?.close();
    await shutdownOcr();
  }

  async processPage(pageNumber: number): Promise<PageMetrics> {
    if (!this.page) throw new Error('Agent not launched. Call launch() first.');
    const page = this.page;
    const url = `${BASE_URL}/page-${pageNumber}`;

    const pageStart = Date.now();
    let layoutExtractionMs = 0;
    let interstitialResolutionMs = 0;
    let executionMs = 0;
    let errorRecoveryAttempts = 0;
    let modalsEncountered = 0;
    let stepsNavigated = 0;
    let scanIterations = 0;
    let captchaEncountered = false;
    let captchaType: PageMetrics['captchaType'];
    let captchaSolved = false;
    let captchaResolutionMs = 0;
    let captchaAttempts = 0;
    let captchaViaService = false;
    let captchaTextFirstShot = false;
    let captchaTextVariantSolved = false;
    let dynamicFieldsHandled = 0;
    let dynamicAttempts = 0;
    let auditFieldsFilled = 0;
    let auditAttempts = 0;
    let auditExhausted = false;
    let visionPayloadBytes = 0;
    let stuckSubmits = 0;
    let success = true;
    let error: string | undefined;

    const filled = new Set<FieldRole>();

    try {
      console.log(`\n[Page ${pageNumber}] Navigating to ${url}`);
      await page.goto(url, { waitUntil: 'load' });
      this.mousePos = { x: 0, y: 0 };
      const executionStart = Date.now();

      let done = false;
      for (let iter = 0; iter < MAX_ITERATIONS && !done; iter++) {
        scanIterations++;
        const scanStart = Date.now();
        const snapshot = await page.evaluate(scanLayout);
        layoutExtractionMs += Date.now() - scanStart;
        // Vision context overhead: bytes of perception state crossing the
        // CDP boundary this tick (this loop makes zero LLM calls, so this is
        // the real efficiency signal in place of model token cost).
        visionPayloadBytes += Buffer.byteLength(JSON.stringify(snapshot), 'utf8');
        await page.evaluate(drawOverlay, snapshot).catch(() => undefined);

        // Branch 1 (highest priority): modal/interstitial interception.
        if (snapshot.modalActive) {
          modalsEncountered++;
          const interstitialStart = Date.now();
          if (snapshot.modalDismissRect) {
            console.log(
              `[Page ${pageNumber}] Modal intercepted. Dismissing at X:${Math.round(snapshot.modalDismissRect.x)}, Y:${Math.round(snapshot.modalDismissRect.y)}`
            );
            await page.evaluate(drawTargetHighlight, { rect: snapshot.modalDismissRect, label: 'dismiss' }).catch(() => undefined);
            await this.humanClick(page, snapshot.modalDismissRect);
          } else {
            console.warn(`[Page ${pageNumber}] Modal detected but no dismiss control located.`);
            await page.waitForTimeout(200);
          }
          interstitialResolutionMs += Date.now() - interstitialStart;
          await page.waitForTimeout(TIMING.postModalMs);
          continue;
        }

        // Branch 2: CAPTCHA gate. Solved with local, deterministic methods
        // only — OCR for distorted text, canvas pixel analysis for the
        // slider puzzle, DOM text parsing for arithmetic. No LLM calls.
        if (snapshot.captcha) {
          captchaEncountered = true;
          captchaType = snapshot.captcha.type;
          const captchaStart = Date.now();
          let solved = false;
          let interrupted = false;
          try {
            if (snapshot.captcha.type === 'text' && snapshot.captcha.imageRect && snapshot.captcha.inputRect && snapshot.captcha.verifyRect) {
              const textResult = await this.solveTextCaptcha(
                page,
                snapshot.captcha.imageRect,
                snapshot.captcha.inputRect,
                snapshot.captcha.verifyRect,
                snapshot.captcha.refreshRect,
                pageNumber
              );
              interrupted = textResult.interrupted;
              if (!interrupted) {
                solved = textResult.solved;
                if (textResult.solved) {
                  captchaTextFirstShot = textResult.firstShot;
                  captchaTextVariantSolved = textResult.usedVariant;
                }
              }
            } else if (
              snapshot.captcha.type === 'slider' &&
              snapshot.captcha.canvasRect &&
              snapshot.captcha.trackRect &&
              snapshot.captcha.handleRect
            ) {
              const sliderResult = await this.solveSliderCaptcha(
                page,
                snapshot.captcha.canvasRect,
                snapshot.captcha.trackRect,
                snapshot.captcha.handleRect,
                pageNumber
              );
              interrupted = sliderResult.interrupted;
              if (!interrupted) solved = sliderResult.solved;
            }
          } catch (captchaErr) {
            console.warn(
              `[Page ${pageNumber}] CAPTCHA solve attempt threw: ${captchaErr instanceof Error ? captchaErr.message : captchaErr}`
            );
          }
          captchaResolutionMs += Date.now() - captchaStart;

          // A popup appeared mid-solve: yield immediately so the next scan's
          // modal branch (priority 1) can dismiss it, then the CAPTCHA resumes.
          // Crucially this does NOT consume a solve attempt.
          if (interrupted) {
            console.log(`[Page ${pageNumber}] CAPTCHA solve interrupted by a popup — yielding to dismiss it, then will resume.`);
            continue;
          }

          captchaAttempts++;
          if (captchaAttempts > MAX_CAPTCHA_ATTEMPTS) {
            throw new Error(
              `CAPTCHA (${snapshot.captcha.type}) could not be solved locally after ${MAX_CAPTCHA_ATTEMPTS} attempts.`
            );
          }
          if (solved) captchaSolved = true;
          if (snapshot.captcha.type === 'text' && this.captchaUsedService) captchaViaService = true;
          console.log(
            `[Page ${pageNumber}] CAPTCHA solve attempt ${captchaAttempts}/${MAX_CAPTCHA_ATTEMPTS} ${solved ? 'succeeded' : 'did not verify yet'}.`
          );
          await page.waitForTimeout(TIMING.postCaptchaMs);
          continue;
        }

        // Branch 3: self-healing recovery from inline validation errors.
        // Fixes exactly ONE field per iteration, then re-scans, instead of
        // batch-retyping every field off a single stale snapshot — a batch
        // approach let a layout shift mid-batch send later clicks to the
        // wrong coordinates.
        if (snapshot.validationErrors.length > 0) {
          errorRecoveryAttempts++;
          if (errorRecoveryAttempts > MAX_VALIDATION_ATTEMPTS) {
            throw new Error(`Validation recovery exceeded ${MAX_VALIDATION_ATTEMPTS} attempts (error: "${snapshot.validationErrors[0].message}").`);
          }
          // Refill the ACTUAL offending field by its own rect (prefer the
          // aria-invalid entry, whose rect is the field itself), inferring the
          // value from a live label lookup at that point. This fixes whatever
          // field is broken regardless of how the role classifier saw it —
          // the previous role-mapping fell back to "name" and looped forever.
          const err =
            snapshot.validationErrors.find((e) => e.message === 'aria-invalid' && e.rect) ??
            snapshot.validationErrors.find((e) => e.rect) ??
            snapshot.validationErrors[0];
          if (err.rect) {
            const center = this.center(err.rect);
            const label = await page.evaluate((pt) => {
              const el = document.elementFromPoint(pt.x, pt.y) as HTMLElement | null;
              if (!el) return '';
              const parts: string[] = [];
              const id = el.getAttribute('id');
              if (id) {
                const l = document.querySelector(`label[for="${CSS.escape(id)}"]`);
                if (l) parts.push(l.textContent || '');
              }
              const wl = el.closest('label');
              if (wl) parts.push(wl.textContent || '');
              parts.push(el.getAttribute('aria-label') || '', el.getAttribute('placeholder') || '', el.getAttribute('name') || '');
              return parts.join(' ').toLowerCase();
            }, center);
            const value = inferDynamicValue(label, '');
            console.log(`[Page ${pageNumber}] Validation error: "${snapshot.validationErrors[0].message}". Refilling offending field ("${label.trim().slice(0, 30)}") -> "${value}".`);
            await page.evaluate(drawTargetHighlight, { rect: err.rect, label: 'fix' }).catch(() => undefined);
            await this.humanFill(page, err.rect, value);
          } else {
            await page.waitForTimeout(80);
          }
          continue;
        }

        // Branch 4: fill exactly ONE missing field per iteration, then
        // re-scan before the next one — guarantees every click uses
        // coordinates from the freshest possible layout snapshot.
        const nextRole = FIELD_ROLES.find((role) => snapshot.elements[role] && !filled.has(role));
        if (nextRole) {
          const rect = snapshot.elements[nextRole] as FieldRect;
          console.log(
            `[Page ${pageNumber}] Scoring engine bound "${nextRole}" -> X:${Math.round(rect.x)}, Y:${Math.round(rect.y)}. Filling...`
          );
          await page.evaluate(drawTargetHighlight, { rect, label: nextRole }).catch(() => undefined);
          const ok = await this.humanFill(page, rect, DEMO_PAYLOAD[nextRole]);
          if (ok) filled.add(nextRole);
          continue;
        }

        // Branch 4c: dynamic / site-specific controls. Satisfy required
        // checkboxes, dropdowns, and extra text fields the agent inferred from
        // their semantic labels — one per iteration, re-scanning between each.
        // Optional controls (e.g. newsletter opt-in, optional surveys) are
        // intentionally left untouched.
        // Required controls first; then "reveal-intent" checkboxes (whose
        // label implies they expose more fields); then, only once a submit
        // has been blocked, any remaining unticked checkbox — this is how the
        // agent discovers conditionally-visible required fields live.
        // Required controls first (these MUST be satisfied to advance, even a
        // required marketing opt-in). Then reveal-intent checkboxes that expose
        // hidden fields — but never a marketing opt-in. Then, only when a submit
        // has been blocked, any remaining NON-marketing checkbox to surface a
        // conditional dependency. Optional marketing/newsletter boxes are left
        // unticked by design (privacy-first opt-out bias).
        const dyn =
          snapshot.dynamicControls.find((d) => d.required && !d.satisfied) ??
          snapshot.dynamicControls.find(
            (d) => d.kind === 'checkbox' && !d.satisfied && REVEAL_INTENT.test(d.label) && !MARKETING_OPTIN.test(d.label)
          ) ??
          (stuckSubmits > 0
            ? snapshot.dynamicControls.find(
                (d) => d.kind === 'checkbox' && !d.satisfied && !MARKETING_OPTIN.test(d.label)
              )
            : undefined);
        if (dyn) {
          dynamicAttempts++;
          if (dynamicAttempts > MAX_DYNAMIC_ATTEMPTS) {
            throw new Error(`Could not satisfy required dynamic control "${dyn.label}" after ${MAX_DYNAMIC_ATTEMPTS} attempts.`);
          }
          const handled = await this.handleDynamicControl(page, dyn, pageNumber);
          if (handled && dyn.required) dynamicFieldsHandled++;
          await page.waitForTimeout(TIMING.postModalMs);
          continue;
        }

        // Branch 4d: pre-submission MISSING-FIELD AUDIT. Independent of the
        // initial top-down parse — before committing to any Submit/Continue,
        // scan for ANY visible editable box still empty (optional dynamic
        // fields, fields the classifier missed, contenteditable widgets) and
        // fill it with an inferred value. This runs ahead of both the stepper
        // and submit branches so nothing advances with an unfilled box.
        if (!auditExhausted && snapshot.emptyEditableFields.length > 0) {
          const field = snapshot.emptyEditableFields[0];
          auditAttempts++;
          if (auditAttempts > MAX_AUDIT_ATTEMPTS) {
            auditExhausted = true;
            console.warn(`[Page ${pageNumber}] Audit attempt cap reached — proceeding without further audit fills.`);
          } else {
            const value = inferDynamicValue(field.label, field.placeholder);
            console.log(
              `[Page ${pageNumber}] Audit: empty ${field.isContentEditable ? 'contenteditable' : 'field'} "${field.label || '(unlabelled)'}" -> inferred "${value}". Filling...`
            );
            await page.evaluate(drawTargetHighlight, { rect: field.rect, label: 'audit' }).catch(() => undefined);
            const ok = await this.humanFill(page, field.rect, value);
            if (ok) auditFieldsFilled++;
            await page.waitForTimeout(TIMING.postModalMs);
            continue;
          }
        }

        // Branch 5: advance a multi-step wizard.
        if (snapshot.elements.next) {
          const rect = snapshot.elements.next as FieldRect;
          console.log(`[Page ${pageNumber}] Advancing stepper via Next/Continue control.`);
          await page.evaluate(drawTargetHighlight, { rect, label: 'next' }).catch(() => undefined);
          const ok = await this.humanClick(page, rect);
          if (ok) {
            stepsNavigated++;
            filled.clear();
            await page.waitForTimeout(TIMING.postStepperMs);
          }
          continue;
        }

        // Branch 6: submit.
        if (snapshot.elements.submit) {
          const rect = snapshot.elements.submit as FieldRect;
          const beforeUrl = page.url();
          console.log(`[Page ${pageNumber}] All required fields filled. Submitting.`);
          await page.evaluate(drawTargetHighlight, { rect, label: 'submit' }).catch(() => undefined);
          const ok = await this.humanClick(page, rect);
          if (ok) {
            await page.waitForTimeout(TIMING.postSubmitMs);
            if (page.url() !== beforeUrl) {
              done = true;
              break;
            }
          }
          // Submit didn't advance (didn't navigate, or the click was blocked):
          // likely a hidden required field gated behind a checkbox. Flag it so
          // the dynamic branch starts ticking checkboxes to reveal it.
          stuckSubmits++;
          continue; // a validation error may have just appeared — caught next tick
        }

        throw new Error('Perception loop found no actionable element in the current viewport state.');
      }

      if (!done) {
        throw new Error(`Exceeded max perception-loop iterations (${MAX_ITERATIONS}) without completing submission.`);
      }

      executionMs = Date.now() - executionStart;
      console.log(`[Page ${pageNumber}] Complete. Transitioned to ${page.url()}`);
    } catch (err) {
      success = false;
      error = err instanceof Error ? err.message : String(err);
      console.error(`[Page ${pageNumber}] ERROR: ${error}`);
    }

    const totalMs = Date.now() - pageStart;
    const errorRecoverySuccess = errorRecoveryAttempts === 0 ? true : success;

    return {
      page: pageNumber,
      url,
      layoutExtractionMs,
      interstitialResolutionMs,
      executionMs,
      totalMs,
      errorRecoveryAttempts,
      errorRecoverySuccess,
      modalsEncountered,
      stepsNavigated,
      scanIterations,
      captchaEncountered,
      captchaType,
      captchaSolved,
      captchaResolutionMs,
      captchaViaService,
      captchaTextFirstShot,
      captchaTextVariantSolved,
      dynamicFieldsHandled,
      auditFieldsFilled,
      visionPayloadBytes,
      costUsd: 0,
      success,
      error,
    };
  }

  /** Satisfies one dynamic control by inferred strategy: check a checkbox,
   * choose a dropdown option, or type an inferred value into a text field.
   * Selects are set via a coordinate-anchored DOM write (robust across the
   * many native dropdown rendering quirks) after a humanized focus click. */
  private async handleDynamicControl(page: Page, control: DynamicControl, pageNumber: number): Promise<boolean> {
    if (control.kind === 'checkbox') {
      console.log(`[Page ${pageNumber}] Dynamic checkbox "${control.label}" — checking.`);
      await page.evaluate(drawTargetHighlight, { rect: control.rect, label: 'check' }).catch(() => undefined);
      return this.humanClick(page, control.rect);
    }

    if (control.kind === 'select') {
      console.log(`[Page ${pageNumber}] Dynamic dropdown "${control.label}" — selecting an option.`);
      await page.evaluate(drawTargetHighlight, { rect: control.rect, label: 'select' }).catch(() => undefined);
      const center = this.center(control.rect);
      await this.humanClick(page, control.rect);
      return page.evaluate((pt) => {
        const el = document.elementFromPoint(pt.x, pt.y);
        const sel = (el && (el.tagName === 'SELECT' ? el : el.closest('select'))) as HTMLSelectElement | null;
        if (!sel) return false;
        let idx = -1;
        for (let i = 0; i < sel.options.length; i++) {
          if (sel.options[i].value) {
            idx = i;
            break;
          }
        }
        if (idx < 0) idx = sel.options.length > 1 ? 1 : 0;
        sel.selectedIndex = idx;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
        return true;
      }, center);
    }

    // text
    const value = inferDynamicValue(control.label, control.placeholder);
    console.log(`[Page ${pageNumber}] Dynamic text field "${control.label}" — inferred value "${value}".`);
    await page.evaluate(drawTargetHighlight, { rect: control.rect, label: 'dyn-text' }).catch(() => undefined);
    return this.humanFill(page, control.rect, value);
  }

  private center(rect: FieldRect): Point {
    return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
  }

  /** Humanized Input Physics: randomized cubic-Bezier path with ease-in-out
   * velocity and a small overshoot-then-correct settle, instead of a
   * straight-line teleport to the target. */
  private async moveMouseHumanized(page: Page, to: Point): Promise<void> {
    const from = this.mousePos;
    const dist = Math.hypot(to.x - from.x, to.y - from.y);
    const steps = Math.max(8, Math.min(TIMING.mouseMaxSteps, Math.round(dist / 18)));
    const angle = Math.atan2(to.y - from.y, to.x - from.x) + Math.PI / 2;
    const bow = (Math.random() - 0.5) * Math.min(90, dist * 0.35);
    const c1: Point = {
      x: from.x + (to.x - from.x) * 0.3 + Math.cos(angle) * bow * 0.5,
      y: from.y + (to.y - from.y) * 0.3 + Math.sin(angle) * bow * 0.5,
    };
    const c2: Point = {
      x: from.x + (to.x - from.x) * 0.7 + Math.cos(angle) * bow,
      y: from.y + (to.y - from.y) * 0.7 + Math.sin(angle) * bow,
    };
    const overshoot: Point =
      dist > 25 ? { x: to.x + (Math.random() - 0.5) * 8, y: to.y + (Math.random() - 0.5) * 8 } : to;

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const pt = cubicBezier(from, c1, c2, overshoot, eased);
      await page.mouse.move(pt.x, pt.y);
      await page.waitForTimeout(rng(TIMING.mouseStepMinMs, TIMING.mouseStepMaxMs));
    }
    await page.mouse.move(to.x, to.y);
    this.mousePos = to;
  }

  /** Scrolls the page so `rect` sits comfortably within the viewport, returning
   * the applied scroll delta (px). No-op (0) when already visible. Lets the
   * agent work on pages taller than the window WITHOUT a giant viewport. */
  private async scrollIntoView(page: Page, rect: FieldRect): Promise<number> {
    const vh = this.viewportHeight;
    const centerY = rect.y + rect.height / 2;
    const margin = 60;
    if (centerY >= margin && centerY <= vh - margin) return 0;
    const desired = rect.y - (vh / 2 - rect.height / 2);
    return page
      .evaluate((d) => {
        const before = window.scrollY;
        window.scrollBy(0, d);
        return window.scrollY - before;
      }, desired)
      .catch(() => 0);
  }

  /** Returns false (and aborts) if the target point is currently covered by
   * an overlay that appeared since the last scan, rather than blindly
   * clicking through to whatever's underneath. */
  private async humanClick(page: Page, rect0: FieldRect): Promise<boolean> {
    const delta = await this.scrollIntoView(page, rect0);
    const rect = delta ? { ...rect0, y: rect0.y - delta } : rect0;
    const c = this.center(rect);
    const obstructed = await page.evaluate(pointIsObstructed, c).catch(() => false);
    if (obstructed) {
      console.warn('[Agent] Target point is now obstructed by an overlay that appeared mid-action — aborting click, will re-scan.');
      return false;
    }
    await this.moveMouseHumanized(page, c);
    await page.waitForTimeout(rng(TIMING.clickSettleMinMs, TIMING.clickSettleMaxMs));
    await page.mouse.down();
    await page.waitForTimeout(rng(TIMING.clickSettleMinMs, TIMING.clickSettleMaxMs));
    await page.mouse.up();
    return true;
  }

  /** Returns false if the click failed to land in/focus an actual input or
   * textarea. Critically, Ctrl+A/Delete only ever runs once focus has been
   * verified — previously a missed click (stale coordinates, a layout shift,
   * or a freshly-appeared overlay) would leave focus on the page body, and
   * Ctrl+A would select the entire page instead of just the field text. */
  private async humanFill(page: Page, rect: FieldRect, value: string): Promise<boolean> {
    const clicked = await this.humanClick(page, rect);
    if (!clicked) return false;

    await page.waitForTimeout(rng(TIMING.clickSettleMinMs, TIMING.clickSettleMaxMs));
    // Accept native inputs/textareas AND custom contenteditable widgets; reject
    // anything else so Ctrl+A doesn't select the whole page on a missed click.
    const focus = await page.evaluate(() => {
      const a = document.activeElement as HTMLElement | null;
      return a ? { tag: a.tagName, editable: a.isContentEditable } : null;
    });
    if (!focus || (focus.tag !== 'INPUT' && focus.tag !== 'TEXTAREA' && !focus.editable)) {
      console.warn(
        `[Agent] Click did not focus an editable element (focused: ${focus?.tag ?? 'none'}) — skipping this fill to avoid a page-wide selection.`
      );
      return false;
    }

    await page.keyboard.press('Control+A');
    await page.keyboard.press('Delete');
    // Hybrid interaction: long prose (questions / notes / feedback) is "pasted"
    // in one shot, exactly as a real user leans on autofill/copy-paste for bulk
    // text — a huge speed win. Short, high-scrutiny fields (names, IDs, codes,
    // CAPTCHA answers) keep the hyper-realistic burst-and-pause cadence.
    if (value.length > 40) {
      await page.keyboard.insertText(value);
    } else {
      await this.typeBurstAndPause(page, value);
    }
    // A brief cognitive pause as attention leaves the field.
    await page.waitForTimeout(rng(TIMING.fieldTransitionMinMs, TIMING.fieldTransitionMaxMs));
    return true;
  }

  /** Burst-and-pause keystroke rhythm: characters within a word cluster fire at
   * 10-20ms, then a longer cognitive pause (120-240ms) lands at punctuation and
   * a fraction of word boundaries — mirroring a fast human touch-typist rather
   * than a fixed metronome interval. */
  private async typeBurstAndPause(page: Page, value: string): Promise<void> {
    for (let i = 0; i < value.length; i++) {
      const ch = value[i];
      await page.keyboard.type(ch, { delay: 0 });
      await page.waitForTimeout(rng(TIMING.typeBurstMinMs, TIMING.typeBurstMaxMs));
      const isPunct = /[.,;:!?]/.test(ch);
      const isSpace = ch === ' ';
      if (isPunct || (isSpace && Math.random() < TIMING.spacePauseChance)) {
        await page.waitForTimeout(rng(TIMING.pauseMinMs, TIMING.pauseMaxMs));
      }
    }
  }

  private async isCaptchaSolved(page: Page): Promise<boolean> {
    return page.evaluate(() => {
      const el = document.querySelector('.va-captcha');
      return el ? el.getAttribute('data-captcha-solved') === 'true' : true;
    });
  }

  /** Solves a single image buffer. Preference order: configured solver service
   * (neural-primary) -> in-process neural template solver -> Tesseract OCR. */
  private async readImage(buffer: Buffer): Promise<string> {
    if (CAPTCHA_SOLVER_URL) {
      const viaService = await solveViaService(CAPTCHA_SOLVER_URL, buffer);
      if (viaService) {
        this.captchaUsedService = true;
        return viaService;
      }
    }
    // In-process neural template solver (used when no service is configured or
    // it's unreachable) before falling back to OCR.
    const neural = await neuralSolve(buffer).catch(() => null);
    if (neural && neural.segments === 5 && neural.confidence >= 0.6 && neural.text.length === 5) {
      return neural.text;
    }
    const recognized = await ocrText(buffer);
    return recognized.replace(/[^a-zA-Z0-9]/g, '').trim();
  }

  /** Types a candidate into the CAPTCHA input and clicks Verify; returns true
   * if the page accepted it (the verify script flips data-captcha-solved). */
  private async tryCaptchaAnswer(page: Page, answer: string, inputRect: FieldRect, verifyRect: FieldRect): Promise<boolean> {
    if (!answer) return false;
    await page.evaluate(drawTargetHighlight, { rect: inputRect, label: 'captcha-text' }).catch(() => undefined);
    if (!(await this.humanFill(page, inputRect, answer))) return false;
    await page.evaluate(drawTargetHighlight, { rect: verifyRect, label: 'verify' }).catch(() => undefined);
    if (!(await this.humanClick(page, verifyRect))) return false;
    await page.waitForTimeout(TIMING.postCaptchaMs);
    return this.isCaptchaSolved(page);
  }

  /** Captures the current CAPTCHA render: re-query the live image rect (so the
   * clip is always exact even after a refresh or layout shift), scroll it into
   * view, strip the agent's own overlays (so green boxes don't corrupt the
   * glyphs), then screenshot the clip. */
  private async captureCaptcha(page: Page, imageRect: FieldRect): Promise<Buffer> {
    const live = await page
      .evaluate(() => {
        const el = document.querySelector('.va-captcha[data-captcha-solved="false"] .va-captcha-image');
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x, y: r.y, width: r.width, height: r.height };
      })
      .catch(() => null);
    const rect = live && live.width > 1 && live.height > 1 ? live : imageRect;
    const delta = await this.scrollIntoView(page, rect);
    const clip = {
      x: Math.max(0, rect.x),
      y: Math.max(0, rect.y - delta),
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height),
    };
    await page
      .evaluate(() => {
        document.getElementById('__vision_agent_overlay_root__')?.remove();
        document.getElementById('__vision_agent_target_highlight__')?.remove();
      })
      .catch(() => undefined);
    return page.screenshot({ clip });
  }

  /** Distorted-text CAPTCHA solver. Primary path: neural template solve of the
   * current render; if a render is unreadable, click "New challenge" to fetch a
   * fresh render and try again — exactly how a human handles an unreadable
   * CAPTCHA. Each fresh render is independently ~near-100%, so a few refreshes
   * drive the failure probability to effectively zero, eliminating the tail
   * without the slow OCR-ensemble grind. The Jimp/OCR multi-hypothesis is kept
   * only as an absolute last resort (e.g. no refresh control present). */
  private async solveTextCaptcha(
    page: Page,
    imageRect: FieldRect,
    inputRect: FieldRect,
    verifyRect: FieldRect,
    refreshRect: FieldRect | undefined,
    pageNumber: number
  ): Promise<{ solved: boolean; firstShot: boolean; usedVariant: boolean; interrupted: boolean }> {
    const MAX_RENDERS = refreshRect ? 5 : 1;
    let lastBuffer: Buffer | null = null;

    for (let render = 0; render < MAX_RENDERS; render++) {
      // If a popup appeared mid-solve, stop immediately and let the main loop
      // dismiss it (don't keep screenshotting a now-covered challenge).
      if (await page.evaluate(hasBlockingModal).catch(() => false)) {
        return { solved: false, firstShot: false, usedVariant: false, interrupted: true };
      }
      this.captchaUsedService = false;
      const buffer = await this.captureCaptcha(page, imageRect);
      lastBuffer = buffer;
      const answer = await this.readImage(buffer);
      console.log(
        `[Page ${pageNumber}] CAPTCHA render ${render + 1}/${MAX_RENDERS} read "${answer}"${this.captchaUsedService ? ' (neural service)' : ' (in-process)'}`
      );
      if (answer && (await this.tryCaptchaAnswer(page, answer, inputRect, verifyRect))) {
        return { solved: true, firstShot: render === 0, usedVariant: render > 0, interrupted: false };
      }
      if (refreshRect && render < MAX_RENDERS - 1) {
        console.log(`[Page ${pageNumber}] Render unreadable — requesting a new CAPTCHA challenge.`);
        // Arm the response waiter BEFORE clicking (avoids a fetch-completes-first
        // race), but keep the timeout short — the endpoint is local.
        const respPromise = page
          .waitForResponse((r) => r.url().includes('/new-captcha'), { timeout: 1200 })
          .catch(() => null);
        const clicked = await this.humanClick(page, refreshRect);
        if (!clicked) {
          // The refresh control is covered — almost always a popup that appeared
          // mid-solve. Bail out NOW so the main loop can dismiss it, instead of
          // idling for the full response timeout on a fetch that never fired.
          return { solved: false, firstShot: false, usedVariant: false, interrupted: true };
        }
        await respPromise;
        await page.waitForTimeout(140); // brief paint settle after the swap
      }
    }

    // Absolute last resort (rare): multi-hypothesis OCR ensemble on the last render.
    if (lastBuffer) {
      const variants = await generateVariants(lastBuffer);
      const candidates: string[] = [];
      for (const v of variants) {
        const recognized = await ocrText(v.buffer).catch(() => '');
        const read = recognized.replace(/[^a-zA-Z0-9]/g, '').trim();
        if (read) candidates.push(read);
      }
      const consensus = pickBestCandidate(candidates);
      for (const candidate of [consensus, ...candidates].filter(Boolean)) {
        if (await this.tryCaptchaAnswer(page, candidate, inputRect, verifyRect)) {
          return { solved: true, firstShot: false, usedVariant: true, interrupted: false };
        }
      }
    }

    return { solved: false, firstShot: false, usedVariant: false, interrupted: false };
  }

  /** Slider/puzzle CAPTCHA: reads raw canvas pixel data to find the red gap
   * marker via simple color-threshold column scanning (real pixel-level
   * vision, no ML), then performs a physically realistic eased drag. */
  private async solveSliderCaptcha(
    page: Page,
    canvasRect: FieldRect,
    trackRect: FieldRect,
    handleRect: FieldRect,
    pageNumber: number
  ): Promise<{ solved: boolean; interrupted: boolean }> {
    // Bail if a popup is already covering the challenge — let the main loop clear it.
    if (await page.evaluate(hasBlockingModal).catch(() => false)) {
      return { solved: false, interrupted: true };
    }
    const gapFraction = await page.evaluate(() => {
      const canvas = document.querySelector('.va-captcha-canvas') as HTMLCanvasElement | null;
      if (!canvas) return null;
      const ctx = canvas.getContext('2d');
      if (!ctx) return null;
      const { width, height } = canvas;
      const data = ctx.getImageData(0, 0, width, height).data;
      const colCounts = new Array(width).fill(0);
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const idx = (y * width + x) * 4;
          const r = data[idx];
          const g = data[idx + 1];
          const b = data[idx + 2];
          if (r > 200 && g < 80 && b < 80) colCounts[x]++;
        }
      }
      let bestX = -1;
      let bestCount = 0;
      for (let x = 0; x < width; x++) {
        if (colCounts[x] > bestCount) {
          bestCount = colCounts[x];
          bestX = x;
        }
      }
      return bestX >= 0 ? bestX / width : null;
    });

    if (gapFraction === null || gapFraction === undefined) {
      console.warn(`[Page ${pageNumber}] Slider captcha: pixel analysis could not locate the gap marker.`);
      return { solved: false, interrupted: false };
    }
    console.log(`[Page ${pageNumber}] Slider captcha: pixel analysis located the gap at ${(gapFraction * 100).toFixed(1)}% of track width.`);

    const targetX = trackRect.x + gapFraction * trackRect.width;
    const targetY = trackRect.y + trackRect.height / 2;
    const handleCenter = this.center(handleRect);

    await page.evaluate(drawTargetHighlight, { rect: handleRect, label: 'drag' }).catch(() => undefined);
    await this.moveMouseHumanized(page, handleCenter);
    await page.waitForTimeout(40 + Math.random() * 40);
    await page.mouse.down();

    const steps = 18;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const eased = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const x = handleCenter.x + (targetX - handleCenter.x) * eased + (Math.random() - 0.5) * 2;
      const y = handleCenter.y + (Math.random() - 0.5) * 2;
      await page.mouse.move(x, y);
      await page.waitForTimeout(10 + Math.random() * 15);
    }
    await page.mouse.move(targetX, targetY);
    await page.waitForTimeout(60 + Math.random() * 40);
    await page.mouse.up();
    this.mousePos = { x: targetX, y: targetY };

    await page.waitForTimeout(TIMING.postCaptchaMs);
    return { solved: await this.isCaptchaSolved(page), interrupted: false };
  }
}

// Standalone demo runner: `npm run agent` drives all 10 pages without the
// benchmarking/reporting layer (see src/benchmark.ts for the instrumented run).
if (require.main === module) {
  (async () => {
    const agent = new CoordinateAgent();
    await agent.launch();
    try {
      for (let i = 1; i <= TOTAL_PAGES; i++) {
        await agent.processPage(i);
      }
    } finally {
      await agent.close();
    }
  })().catch((err) => {
    console.error('Agent run failed:', err);
    process.exit(1);
  });
}

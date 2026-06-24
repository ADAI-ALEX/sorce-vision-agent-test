import type { ElementRole, FieldRect, FieldRole, LayoutSnapshot } from './types';

/**
 * Vision-Heuristic Perception Scan.
 *
 * Runs INSIDE the browser via page.evaluate() on every tick of the agent's
 * perception loop. No LLM, no OCR, no screenshots — the browser's own layout
 * engine is treated as the sensor. It:
 *  1. Detects whether a high-z-index interstitial (modal/cookie banner/popup)
 *     is currently obscuring the viewport, and locates its dismiss control.
 *  2. Detects active inline validation error messages.
 *  3. Runs a multi-variable semantic scoring pass over all visible form
 *     fields and assigns them to roles via greedy best-score matching
 *     (rather than brittle first-match classification).
 *  4. Classifies buttons into next / submit / dismiss roles by visible text.
 *
 * Must stay fully self-contained (no references to outer module scope) —
 * Playwright serializes only this function's own source via toString() and
 * executes it in the page context, so any module-level const it relied on
 * would be undefined at runtime in the browser.
 */
export function scanLayout(): LayoutSnapshot {
  const FIELD_ROLES: FieldRole[] = ['name', 'email', 'phone', 'question'];

  const KEYWORDS: Record<FieldRole, string[]> = {
    name: ['name', 'full name', 'your name', 'contact name', 'customer name'],
    email: ['email', 'e-mail'],
    phone: ['phone', 'mobile', 'tel', 'contact number', 'telephone'],
    question: ['question', 'message', 'inquiry', 'comment', 'feedback'],
  };

  const NEXT_WORDS = /next|continue|proceed/i;
  const SUBMIT_WORDS = /submit|finish|complete|done|send/i;
  const DISMISS_WORDS = /close|dismiss|no thanks|got it|accept|×|x/i;
  const ERROR_WORDS = /invalid|required|incorrect|error|please (check|enter|provide)/i;
  const DYNAMIC_LABEL =
    /company|organi|employer|address|street|city|town|post.?code|zip|country|county|state|date|dob|birth|age|reference|account|website|url|job|title|role|occupation|survey|hear about|how did|department|industry/i;

  function isVisible(el: Element): boolean {
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 1 && rect.height > 1;
  }

  function rectOf(el: Element) {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }

  // ---- 1. Modal / interstitial interception -----------------------------
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const viewportArea = vw * vh;

  let modalRoot: HTMLElement | null = null;
  const overlayCandidates = Array.from(document.querySelectorAll('body *')).filter(
    (el): el is HTMLElement => el instanceof HTMLElement
  );

  for (const el of overlayCandidates) {
    if (!isVisible(el)) continue;
    const style = window.getComputedStyle(el);
    const zIndex = parseInt(style.zIndex || '0', 10) || 0;
    if (style.position !== 'fixed' && style.position !== 'absolute') continue;
    if (zIndex < 100) continue;
    const rect = el.getBoundingClientRect();
    const coverage = (rect.width * rect.height) / viewportArea;
    if (coverage > 0.25) {
      modalRoot = el;
      break;
    }
  }

  let modalDismissRect: { x: number; y: number; width: number; height: number } | undefined;
  if (modalRoot) {
    const clickable = Array.from(modalRoot.querySelectorAll('button, a, [role="button"], input[type="button"]')).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && isVisible(el)
    );
    let dismissEl = clickable.find((el) => DISMISS_WORDS.test(el.textContent || el.getAttribute('aria-label') || ''));
    if (!dismissEl && clickable.length > 0) dismissEl = clickable[clickable.length - 1];
    if (dismissEl) modalDismissRect = rectOf(dismissEl);
  }

  // ---- 2. Inline validation error detection ------------------------------
  const validationErrors: { message: string; rect?: { x: number; y: number; width: number; height: number } }[] = [];
  if (!modalRoot) {
    const errorCandidates = Array.from(document.querySelectorAll('[role="alert"], .error, .field-error, [aria-invalid="true"]'));
    for (const el of errorCandidates) {
      if (!(el instanceof HTMLElement) || !isVisible(el)) continue;
      const text = (el.textContent || el.getAttribute('aria-label') || '').trim();
      if (el.getAttribute('aria-invalid') === 'true') {
        validationErrors.push({ message: 'aria-invalid', rect: rectOf(el) });
      } else if (text && ERROR_WORDS.test(text)) {
        validationErrors.push({ message: text, rect: rectOf(el) });
      }
    }
  }

  // ---- 3. Semantic scoring engine for input/textarea fields --------------
  const elements: Partial<Record<ElementRole, { x: number; y: number; width: number; height: number }>> = {};
  const dynamicControls: Array<{
    kind: 'checkbox' | 'select' | 'text';
    rect: { x: number; y: number; width: number; height: number };
    label: string;
    placeholder: string;
    required: boolean;
    satisfied: boolean;
    options?: string[];
  }> = [];
  const emptyEditableFields: Array<{
    rect: { x: number; y: number; width: number; height: number };
    label: string;
    placeholder: string;
    isContentEditable: boolean;
  }> = [];

  if (!modalRoot) {
    function collectLabelText(el: Element): string {
      const parts: string[] = [];
      const id = el.getAttribute('id');
      if (id) {
        const lbl = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (lbl && lbl.textContent) parts.push(lbl.textContent);
      }
      const wrappingLabel = el.closest('label');
      if (wrappingLabel && wrappingLabel.textContent) parts.push(wrappingLabel.textContent);
      parts.push(el.getAttribute('aria-label') || '');
      parts.push(el.getAttribute('placeholder') || '');
      parts.push(el.getAttribute('name') || '');
      const prev = el.previousElementSibling;
      if (prev && prev.textContent) parts.push(prev.textContent);
      const parent = el.parentElement;
      if (parent) {
        parent.childNodes.forEach((node) => {
          if (node.nodeType === Node.TEXT_NODE && node.textContent) parts.push(node.textContent);
        });
      }
      const td = el.closest('td');
      if (td) {
        const tr = td.closest('tr');
        const firstCell = tr ? tr.querySelector('td,th') : null;
        if (firstCell && firstCell !== td && firstCell.textContent) parts.push(firstCell.textContent);
      }
      return parts.join(' ').toLowerCase();
    }

    const fieldCandidates = Array.from(document.querySelectorAll('input, textarea')).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && isVisible(el)
    );

    type Triple = { el: HTMLElement; role: FieldRole; score: number };
    const matrix: Triple[] = [];

    for (const el of fieldCandidates) {
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (tag === 'input' && ['submit', 'button', 'hidden', 'checkbox', 'radio'].includes(type)) continue;

      const label = collectLabelText(el);

      for (const role of FIELD_ROLES) {
        let score = 0;
        // A bare textarea leans "question" but only weakly, so a keyword-tagged
        // field (even a plain input labelled "Question") still wins the role —
        // otherwise a second textarea (e.g. a conditional "details" field) could
        // hijack the core question slot.
        if (role === 'question' && tag === 'textarea') score += 10;
        if (role === 'email' && type === 'email') score += 50;
        if (role === 'phone' && type === 'tel') score += 50;
        if (tag === 'textarea' && role !== 'question') score -= 100;
        for (const kw of KEYWORDS[role]) {
          if (label.includes(kw)) score += 20;
        }
        if (score > 0) matrix.push({ el, role, score });
      }

      // Fallback: a plain text input with no keyword match is a weak "name"
      // guess — but NOT if its label looks like a dynamic/site-specific field
      // (company, address, postcode, etc.), which must stay out of the core
      // schema and be handled by the dynamic-control branch instead.
      if (tag === 'input' && type === 'text' && !KEYWORDS.name.some((k) => label.includes(k))) {
        const hasAnyMatch = FIELD_ROLES.some((r) => KEYWORDS[r].some((k) => label.includes(k)));
        if (!hasAnyMatch && !DYNAMIC_LABEL.test(label)) matrix.push({ el, role: 'name', score: 5 });
      }
    }

    matrix.sort((a, b) => b.score - a.score);
    const assignedRoles = new Set<FieldRole>();
    const assignedEls = new Set<HTMLElement>();
    for (const candidate of matrix) {
      if (assignedRoles.has(candidate.role) || assignedEls.has(candidate.el)) continue;
      elements[candidate.role] = rectOf(candidate.el);
      assignedRoles.add(candidate.role);
      assignedEls.add(candidate.el);
    }

    // ---- 4. Button classification: next / submit / dismiss ----------------
    // (skips disabled buttons — e.g. a submit gated behind an unsolved CAPTCHA)
    const buttonCandidates = Array.from(document.querySelectorAll('button, input[type="submit"], input[type="button"]')).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && isVisible(el)
    );
    for (const el of buttonCandidates) {
      if ((el as HTMLButtonElement).disabled) continue;
      const text = (el.textContent || (el as HTMLInputElement).value || '').trim();
      const type = (el.getAttribute('type') || '').toLowerCase();
      if (NEXT_WORDS.test(text)) {
        elements.next = rectOf(el);
      } else if (type === 'submit' || SUBMIT_WORDS.test(text)) {
        elements.submit = rectOf(el);
      }
    }

    // ---- 4b. Dynamic / site-specific control detection ------------------
    // Anything interactive that is NOT part of the fixed 4-field core schema:
    // compliance checkboxes, survey dropdowns, and extra labeled text fields.
    // The agent infers how to satisfy each from its semantic label.
    const checkboxEls = Array.from(document.querySelectorAll('input[type="checkbox"]')).filter(
      (el): el is HTMLInputElement => el instanceof HTMLInputElement && isVisible(el)
    );
    for (const el of checkboxEls) {
      const label = collectLabelText(el);
      const required = el.required || /agree|consent|terms|accept|confirm|gdpr|privacy|policy|certify/.test(label);
      dynamicControls.push({
        kind: 'checkbox',
        rect: rectOf(el),
        label: label.replace(/\s+/g, ' ').trim().slice(0, 80),
        placeholder: '',
        required,
        satisfied: el.checked,
      });
    }

    const selectEls = Array.from(document.querySelectorAll('select')).filter(
      (el): el is HTMLSelectElement => el instanceof HTMLSelectElement && isVisible(el)
    );
    for (const el of selectEls) {
      const label = collectLabelText(el);
      const options = Array.from(el.options).map((o) => o.value);
      dynamicControls.push({
        kind: 'select',
        rect: rectOf(el),
        label: label.replace(/\s+/g, ' ').trim().slice(0, 80),
        placeholder: '',
        required: el.required,
        satisfied: el.value !== '' && el.selectedIndex > 0,
        options,
      });
    }

    for (const el of fieldCandidates) {
      if (assignedEls.has(el)) continue;
      const tag = el.tagName.toLowerCase();
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (tag === 'input' && ['submit', 'button', 'hidden', 'checkbox', 'radio', 'file'].includes(type)) continue;
      // Any visible input/textarea not already bound to a core role is a
      // genuine extra/dynamic field (revealed conditionals, ambiguous labels,
      // nested fields). We deliberately do NOT keyword-filter here — that was
      // hiding fields like a "Provide Additional Details" textarea whose
      // placeholder happened to contain a core keyword fragment ("tel").
      const label = collectLabelText(el);
      dynamicControls.push({
        kind: 'text',
        rect: rectOf(el),
        label: label.replace(/\s+/g, ' ').trim().slice(0, 80),
        placeholder: el.getAttribute('placeholder') || '',
        required: (el as HTMLInputElement).required,
        satisfied: Boolean((el as HTMLInputElement).value),
      });
    }

    // ---- 4c. Missing-field audit substrate ------------------------------
    // Independent of the role-classification pass above: every visible,
    // editable, currently-EMPTY text box anywhere in the viewport — plain
    // inputs, textareas, and custom contenteditable elements. The agent's
    // pre-submission audit fills whatever this surfaces.
    const editableEls = Array.from(
      document.querySelectorAll('input, textarea, [contenteditable=""], [contenteditable="true"]')
    ).filter((el): el is HTMLElement => el instanceof HTMLElement && isVisible(el));
    for (const el of editableEls) {
      const tag = el.tagName.toLowerCase();
      let empty: boolean;
      let contentEditable = false;
      if (tag === 'input') {
        const type = (el.getAttribute('type') || 'text').toLowerCase();
        if (['submit', 'button', 'hidden', 'checkbox', 'radio', 'file', 'image', 'range', 'color'].includes(type)) continue;
        empty = (el as HTMLInputElement).value.trim() === '';
      } else if (tag === 'textarea') {
        empty = (el as HTMLTextAreaElement).value.trim() === '';
      } else {
        contentEditable = true;
        empty = (el.textContent || '').trim() === '';
      }
      if (!empty) continue;
      emptyEditableFields.push({
        rect: rectOf(el),
        label: collectLabelText(el).replace(/\s+/g, ' ').trim().slice(0, 80),
        placeholder: el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '',
        isContentEditable: contentEditable,
      });
    }
  }

  // ---- 5. CAPTCHA detection ------------------------------------------------
  let captcha:
    | {
        type: string;
        imageRect?: { x: number; y: number; width: number; height: number };
        canvasRect?: { x: number; y: number; width: number; height: number };
        trackRect?: { x: number; y: number; width: number; height: number };
        handleRect?: { x: number; y: number; width: number; height: number };
        inputRect?: { x: number; y: number; width: number; height: number };
        verifyRect?: { x: number; y: number; width: number; height: number };
        refreshRect?: { x: number; y: number; width: number; height: number };
        questionText?: string;
      }
    | undefined;

  if (!modalRoot) {
    const captchaRoot = document.querySelector('.va-captcha[data-captcha-solved="false"]');
    if (captchaRoot instanceof HTMLElement && isVisible(captchaRoot)) {
      const type = captchaRoot.getAttribute('data-captcha-type') || 'text';
      const imageEl = captchaRoot.querySelector('.va-captcha-image');
      const canvasEl = captchaRoot.querySelector('.va-captcha-canvas');
      const trackEl = captchaRoot.querySelector('.va-captcha-track');
      const handleEl = captchaRoot.querySelector('.va-captcha-handle');
      const inputEl = captchaRoot.querySelector('.va-captcha-input');
      const verifyEl = captchaRoot.querySelector('.va-captcha-verify');
      const refreshEl = captchaRoot.querySelector('.va-captcha-refresh');
      const questionEl = captchaRoot.querySelector('.va-captcha-question');
      captcha = {
        type,
        imageRect: imageEl ? rectOf(imageEl) : undefined,
        canvasRect: canvasEl ? rectOf(canvasEl) : undefined,
        trackRect: trackEl ? rectOf(trackEl) : undefined,
        handleRect: handleEl ? rectOf(handleEl) : undefined,
        inputRect: inputEl ? rectOf(inputEl) : undefined,
        verifyRect: verifyEl ? rectOf(verifyEl) : undefined,
        refreshRect: refreshEl ? rectOf(refreshEl) : undefined,
        questionText: questionEl ? (questionEl.textContent || '').trim() : undefined,
      };
    }
  }

  return {
    elements,
    modalActive: Boolean(modalRoot),
    modalDismissRect,
    validationErrors,
    captcha: captcha as LayoutSnapshot['captcha'],
    dynamicControls: dynamicControls as LayoutSnapshot['dynamicControls'],
    emptyEditableFields: emptyEditableFields as LayoutSnapshot['emptyEditableFields'],
  };
}

/**
 * Pre-click safety check. Returns true if the topmost element at this exact
 * viewport point is currently covered by a high-z-index fixed/absolute
 * overlay (e.g. a modal that appeared between the last scan and this click).
 * Used to abort a stale click before it lands on a backdrop instead of the
 * intended field — which previously caused Ctrl+A to select the whole page
 * instead of just the field text.
 */
export function pointIsObstructed(point: { x: number; y: number }): boolean {
  const el = document.elementFromPoint(point.x, point.y);
  if (!el) return true;
  const style = window.getComputedStyle(el);
  const zIndex = parseInt(style.zIndex || '0', 10) || 0;
  if ((style.position === 'fixed' || style.position === 'absolute') && zIndex >= 100) {
    return true;
  }
  return false;
}

/**
 * Standalone "is a blocking interstitial currently on screen?" check — same
 * heuristic as the main scan's modal detection (a visible high-z-index
 * fixed/absolute element covering a large fraction of the viewport). Used by
 * the CAPTCHA-solving routines to detect a popup that appeared MID-solve and
 * bail out, so the main loop can dismiss it instead of grinding for ~20s.
 */
export function hasBlockingModal(): boolean {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const area = vw * vh;
  if (area <= 0) return false;
  const els = Array.from(document.querySelectorAll('body *'));
  for (const el of els) {
    if (!(el instanceof HTMLElement)) continue;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity || '1') === 0) continue;
    if (style.position !== 'fixed' && style.position !== 'absolute') continue;
    const zIndex = parseInt(style.zIndex || '0', 10) || 0;
    if (zIndex < 100) continue;
    // Ignore the agent's own overlay/highlight layers.
    if (el.id === '__vision_agent_overlay_root__' || el.id === '__vision_agent_target_highlight__') continue;
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    if ((r.width * r.height) / area > 0.25) return true;
  }
  return false;
}

/** Draws a bright, high-contrast bounding box around the single element the
 * agent is about to act on right now — distinct from the general field
 * overlay — so a human watching can see exactly what's targeted next. */
export function drawTargetHighlight(args: { rect: FieldRect; label: string }): void {
  const existing = document.getElementById('__vision_agent_target_highlight__');
  if (existing) existing.remove();

  const { rect, label } = args;
  const box = document.createElement('div');
  box.id = '__vision_agent_target_highlight__';
  box.style.position = 'fixed';
  box.style.left = `${rect.x - 3}px`;
  box.style.top = `${rect.y - 3}px`;
  box.style.width = `${rect.width + 6}px`;
  box.style.height = `${rect.height + 6}px`;
  box.style.border = '3px solid #ff1744';
  box.style.borderRadius = '4px';
  box.style.boxShadow = '0 0 0 3px rgba(255,23,68,0.35), 0 0 12px rgba(255,23,68,0.85)';
  box.style.zIndex = '2147483647';
  box.style.pointerEvents = 'none';
  box.style.boxSizing = 'border-box';

  const tag = document.createElement('span');
  tag.textContent = `▶ ${label}`;
  tag.style.position = 'absolute';
  tag.style.top = '-20px';
  tag.style.left = '0';
  tag.style.fontSize = '11px';
  tag.style.fontWeight = 'bold';
  tag.style.fontFamily = 'monospace';
  tag.style.background = '#ff1744';
  tag.style.color = '#fff';
  tag.style.padding = '2px 6px';
  tag.style.borderRadius = '3px';
  tag.style.whiteSpace = 'nowrap';
  box.appendChild(tag);

  document.body.appendChild(box);
}

/** Visual Outlining: draws a live overlay so a human watching the headed
 * browser can see exactly what the perception loop locked onto this tick. */
export function drawOverlay(snapshot: LayoutSnapshot): void {
  const existing = document.getElementById('__vision_agent_overlay_root__');
  if (existing) existing.remove();

  const root = document.createElement('div');
  root.id = '__vision_agent_overlay_root__';
  root.style.position = 'fixed';
  root.style.top = '0';
  root.style.left = '0';
  root.style.width = '0';
  root.style.height = '0';
  root.style.zIndex = '2147483647';
  root.style.pointerEvents = 'none';

  const colorFor = (role: string): string => {
    if (role === 'dismiss') return '#ff9900';
    if (role === 'next') return '#3b82f6';
    if (role === 'submit') return '#a855f7';
    return '#00ff66';
  };

  const drawBox = (rect: { x: number; y: number; width: number; height: number }, label: string, color: string) => {
    const box = document.createElement('div');
    box.style.position = 'fixed';
    box.style.left = `${rect.x}px`;
    box.style.top = `${rect.y}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
    box.style.border = `2px solid ${color}`;
    box.style.boxShadow = `0 0 4px ${color}`;
    box.style.boxSizing = 'border-box';
    box.style.pointerEvents = 'none';

    const tag = document.createElement('span');
    tag.textContent = label;
    tag.style.position = 'absolute';
    tag.style.top = '-16px';
    tag.style.left = '0';
    tag.style.fontSize = '10px';
    tag.style.fontFamily = 'monospace';
    tag.style.background = color;
    tag.style.color = '#000';
    tag.style.padding = '1px 3px';

    box.appendChild(tag);
    root.appendChild(box);
  };

  Object.entries(snapshot.elements).forEach(([role, rect]) => {
    if (!rect) return;
    drawBox(rect, role, colorFor(role));
  });

  if (snapshot.modalDismissRect) {
    drawBox(snapshot.modalDismissRect, 'dismiss', colorFor('dismiss'));
  }

  document.body.appendChild(root);
}

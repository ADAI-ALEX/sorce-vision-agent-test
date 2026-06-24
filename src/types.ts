export type FieldRole = 'name' | 'email' | 'phone' | 'question';
export type ActionRole = 'submit' | 'next' | 'dismiss';
export type ElementRole = FieldRole | ActionRole;

export interface FieldRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ScoredCandidate {
  role: FieldRole;
  rect: FieldRect;
  score: number;
}

export interface ValidationErrorInfo {
  message: string;
  rect?: FieldRect;
}

export type CaptchaType = 'text' | 'slider';

export interface CaptchaSnapshot {
  type: CaptchaType;
  imageRect?: FieldRect;
  canvasRect?: FieldRect;
  trackRect?: FieldRect;
  handleRect?: FieldRect;
  inputRect?: FieldRect;
  verifyRect?: FieldRect;
  refreshRect?: FieldRect;
  questionText?: string;
}

/** One frame of the agent's perception loop: everything the vision-heuristic
 * scan engine extracted from the live DOM on a single tick. */
export type DynamicKind = 'checkbox' | 'select' | 'text';

/** A randomized, site-specific control that is NOT part of the fixed 4-field
 * core schema (compliance checkbox, survey dropdown, extra labeled text field).
 * The agent infers how to satisfy it from its semantic label/placeholder. */
export interface DynamicControl {
  kind: DynamicKind;
  rect: FieldRect;
  label: string;
  placeholder: string;
  required: boolean;
  satisfied: boolean;
  options?: string[];
}

/** Any visible, editable, currently-empty text box found anywhere in the
 * viewport — the substrate for the pre-submission missing-field audit. */
export interface EmptyEditableField {
  rect: FieldRect;
  label: string;
  placeholder: string;
  isContentEditable: boolean;
}

export interface LayoutSnapshot {
  elements: Partial<Record<ElementRole, FieldRect>>;
  modalActive: boolean;
  modalDismissRect?: FieldRect;
  validationErrors: ValidationErrorInfo[];
  captcha?: CaptchaSnapshot;
  dynamicControls: DynamicControl[];
  emptyEditableFields: EmptyEditableField[];
}

export interface DemoPayload {
  name: string;
  email: string;
  phone: string;
  question: string;
}

export interface PageMetrics {
  page: number;
  url: string;
  layoutExtractionMs: number;
  interstitialResolutionMs: number;
  executionMs: number;
  totalMs: number;
  errorRecoveryAttempts: number;
  errorRecoverySuccess: boolean;
  modalsEncountered: number;
  stepsNavigated: number;
  scanIterations: number;
  captchaEncountered: boolean;
  captchaType?: CaptchaType;
  captchaSolved: boolean;
  captchaResolutionMs: number;
  captchaViaService: boolean;
  captchaTextFirstShot: boolean;
  captchaTextVariantSolved: boolean;
  dynamicFieldsHandled: number;
  auditFieldsFilled: number;
  visionPayloadBytes: number;
  costUsd: number;
  success: boolean;
  error?: string;
}

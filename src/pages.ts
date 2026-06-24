import { FieldRole } from './types';
import { chance, pick, randInt, randomAttr, shuffle } from './rand';
import { generateSliderCaptcha, generateTextCaptcha } from './captcha';

interface FieldSpec {
  role: FieldRole;
  label: string;
  placeholder: string;
  tag: 'input' | 'textarea';
  type: string;
  name: string;
  id: string;
}

type Structure = 'stacked' | 'grid' | 'table' | 'floating' | 'absolute';

interface Palette {
  vars: string;
  fontFamily: string;
}

const NAME_LABELS = ['Full Name', 'Your Name', 'Name', 'Contact Name', 'Customer Name'];
const EMAIL_LABELS = ['Email', 'Email Address', 'E-mail', 'Your Email', 'Contact Email'];
const PHONE_LABELS = ['Phone', 'Phone Number', 'Mobile', 'Contact Number', 'Telephone'];
const QUESTION_LABELS = ['Question', 'Your Question', 'Message', 'Comments', 'Inquiry'];
const SUBMIT_LABELS = ['Submit', 'Send', 'Submit Form', 'Send Message', 'Finish'];
const NEXT_LABELS = ['Next', 'Continue', 'Proceed', 'Next Step'];
const DISMISS_LABELS = ['Close', 'Dismiss', 'No Thanks', 'Got It', 'Accept & Close'];
const MODAL_MESSAGES = [
  'We use cookies to improve your experience. Is that okay?',
  'Get 10% off your first order — sign up for updates!',
  'Please confirm you are over 18 to continue.',
  'This site collects anonymous usage analytics.',
];
const ERROR_MESSAGES = ['Invalid input format.', 'This field is required.', 'Please check this field.', 'Format not accepted.'];

function buildFieldSpecs(pageNumber: number): FieldSpec[] {
  const roles: FieldRole[] = shuffle(['name', 'email', 'phone', 'question']);
  return roles.map((role) => {
    const id = randomAttr(`f${pageNumber}`);
    switch (role) {
      case 'name':
        return { role, label: pick(NAME_LABELS), placeholder: 'Jane Smith', tag: 'input', type: 'text', name: 'fullName', id };
      case 'email': {
        // Sometimes drop the semantic input type so the scoring engine must rely on label text alone.
        const type = chance(0.7) ? 'email' : 'text';
        return { role, label: pick(EMAIL_LABELS), placeholder: 'you@example.com', tag: 'input', type, name: 'email', id };
      }
      case 'phone': {
        const type = chance(0.7) ? 'tel' : 'text';
        return { role, label: pick(PHONE_LABELS), placeholder: '07000 000000', tag: 'input', type, name: 'phone', id };
      }
      case 'question':
      default: {
        const tag = chance(0.7) ? 'textarea' : 'input';
        return { role, label: pick(QUESTION_LABELS), placeholder: 'Ask us anything...', tag, type: 'text', name: 'question', id };
      }
    }
  });
}

function fieldHtml(f: FieldSpec, wrapClass: string): string {
  const el =
    f.tag === 'textarea'
      ? `<textarea class="va-input" id="${f.id}" name="${f.name}" placeholder="${f.placeholder}"></textarea>`
      : `<input class="va-input" id="${f.id}" type="${f.type}" name="${f.name}" placeholder="${f.placeholder}">`;
  return `<div class="${wrapClass}"><label class="va-label" for="${f.id}">${f.label}</label>${el}</div>`;
}

function renderStacked(fields: FieldSpec[], stepper: boolean): string {
  const [s1, s2] = splitForStepper(fields, stepper);
  const submitLabel = pick(SUBMIT_LABELS);
  const nextLabel = pick(NEXT_LABELS);
  return `
   <div class="va-step" data-step="1">
    ${s1.map((f) => fieldHtml(f, 'va-field')).join('')}
    ${stepper ? `<button type="button" class="va-btn va-btn-secondary va-next">${nextLabel}</button>` : `<button type="submit" class="va-btn va-btn-primary">${submitLabel}</button>`}
   </div>
   ${stepper ? `<div class="va-step va-hidden" data-step="2">${s2.map((f) => fieldHtml(f, 'va-field')).join('')}<button type="submit" class="va-btn va-btn-primary">${submitLabel}</button></div>` : ''}`;
}

function renderGrid(fields: FieldSpec[], stepper: boolean): string {
  const [s1, s2] = splitForStepper(fields, stepper);
  const submitLabel = pick(SUBMIT_LABELS);
  const nextLabel = pick(NEXT_LABELS);
  return `
   <div class="va-step va-grid" data-step="1">
    ${s1.map((f) => fieldHtml(f, 'va-field va-grid-cell')).join('')}
    <div class="va-grid-actions">${stepper ? `<button type="button" class="va-btn va-btn-secondary va-next">${nextLabel}</button>` : `<button type="submit" class="va-btn va-btn-primary">${submitLabel}</button>`}</div>
   </div>
   ${stepper ? `<div class="va-step va-grid va-hidden" data-step="2">${s2.map((f) => fieldHtml(f, 'va-field va-grid-cell')).join('')}<div class="va-grid-actions"><button type="submit" class="va-btn va-btn-primary">${submitLabel}</button></div></div>` : ''}`;
}

function renderTable(fields: FieldSpec[], stepper: boolean): string {
  const [s1, s2] = splitForStepper(fields, stepper);
  const submitLabel = pick(SUBMIT_LABELS);
  const nextLabel = pick(NEXT_LABELS);
  const row = (f: FieldSpec) => {
    const el =
      f.tag === 'textarea'
        ? `<textarea class="va-input" id="${f.id}" name="${f.name}" placeholder="${f.placeholder}"></textarea>`
        : `<input class="va-input" id="${f.id}" type="${f.type}" name="${f.name}" placeholder="${f.placeholder}">`;
    return `<tr><td class="va-label">${f.label}</td><td>${el}</td></tr>`;
  };
  return `
   <table class="va-table va-step" data-step="1">
    ${s1.map(row).join('')}
    <tr><td colspan="2" style="text-align:right;">${stepper ? `<button type="button" class="va-btn va-btn-secondary va-next">${nextLabel}</button>` : `<button type="submit" class="va-btn va-btn-primary">${submitLabel}</button>`}</td></tr>
   </table>
   ${stepper ? `<table class="va-table va-step va-hidden" data-step="2">${s2.map(row).join('')}<tr><td colspan="2" style="text-align:right;"><button type="submit" class="va-btn va-btn-primary">${submitLabel}</button></td></tr></table>` : ''}`;
}

function renderFloating(fields: FieldSpec[], stepper: boolean): string {
  const [s1, s2] = splitForStepper(fields, stepper);
  const submitLabel = pick(SUBMIT_LABELS);
  const nextLabel = pick(NEXT_LABELS);
  const float = (f: FieldSpec) => {
    const el =
      f.tag === 'textarea'
        ? `<textarea class="va-input va-floating-input" id="${f.id}" name="${f.name}" placeholder="${f.placeholder}"></textarea>`
        : `<input class="va-input va-floating-input" id="${f.id}" type="${f.type}" name="${f.name}" placeholder="${f.placeholder}">`;
    return `<div class="va-field va-floating"><label class="va-label va-floating-label" for="${f.id}">${f.label}</label>${el}</div>`;
  };
  return `
   <div class="va-step" data-step="1">
    ${s1.map(float).join('')}
    ${stepper ? `<button type="button" class="va-btn va-btn-secondary va-next">${nextLabel}</button>` : `<button type="submit" class="va-btn va-btn-primary">${submitLabel}</button>`}
   </div>
   ${stepper ? `<div class="va-step va-hidden" data-step="2">${s2.map(float).join('')}<button type="submit" class="va-btn va-btn-primary">${submitLabel}</button></div>` : ''}`;
}

function renderAbsolute(fields: FieldSpec[], stepper: boolean): string {
  const [s1, s2] = splitForStepper(fields, stepper);
  const submitLabel = pick(SUBMIT_LABELS);
  const nextLabel = pick(NEXT_LABELS);
  const slots = shuffle([
    { top: 50, left: 40 },
    { top: 40, left: 420 },
    { top: 190, left: 110 },
    { top: 300, left: 380 },
  ]);
  const place = (f: FieldSpec, i: number) =>
    `<div class="va-field" style="position:absolute;top:${slots[i].top}px;left:${slots[i].left}px;width:220px;">${`<label class="va-label" for="${f.id}">${f.label}</label>` + (f.tag === 'textarea' ? `<textarea class="va-input" id="${f.id}" name="${f.name}" placeholder="${f.placeholder}"></textarea>` : `<input class="va-input" id="${f.id}" type="${f.type}" name="${f.name}" placeholder="${f.placeholder}">`)}</div>`;
  return `
   <div class="va-step va-stage" data-step="1">
    ${s1.map((f, i) => place(f, i)).join('')}
    <div style="position:absolute;top:410px;left:250px;">${stepper ? `<button type="button" class="va-btn va-btn-secondary va-next">${nextLabel}</button>` : `<button type="submit" class="va-btn va-btn-primary">${submitLabel}</button>`}</div>
   </div>
   ${stepper ? `<div class="va-step va-stage va-hidden" data-step="2">${s2.map((f, i) => place(f, i)).join('')}<div style="position:absolute;top:410px;left:250px;"><button type="submit" class="va-btn va-btn-primary">${submitLabel}</button></div></div>` : ''}`;
}

function splitForStepper(fields: FieldSpec[], stepper: boolean): [FieldSpec[], FieldSpec[]] {
  if (!stepper) return [fields, []];
  const mid = Math.ceil(fields.length / 2);
  return [fields.slice(0, mid), fields.slice(mid)];
}

const STRUCTURES: Structure[] = ['stacked', 'grid', 'table', 'floating', 'absolute'];

const PALETTES: Palette[] = [
  { vars: '--va-bg:#f4f6f9;--va-accent:#0d6efd;--va-accent-fg:#fff;--va-card-bg:#fff;--va-title-color:#111;', fontFamily: '-apple-system,Segoe UI,Arial,sans-serif' },
  { vars: '--va-bg:#eef2f7;--va-accent:#1f2937;--va-accent-fg:#fff;--va-card-bg:#fff;--va-title-color:#1f2937;--va-input-border:#c3cad3;', fontFamily: '"Segoe UI",sans-serif' },
  { vars: '--va-bg:#ffde59;--va-accent:#ff3ea5;--va-accent-fg:#000;--va-card-bg:#fff7e6;--va-title-color:#000;--va-input-border:#000;--va-radius:0px;--va-input-radius:0px;--va-shadow:8px 8px 0 #000;--va-border:3px solid #000;', fontFamily: "'Courier New',monospace" },
  { vars: '--va-bg:#1a1a1a;--va-accent:#2a2a2a;--va-accent-fg:#3a3a3a;--va-card-bg:#202020;--va-title-color:#3d3d3d;--va-label-color:#383838;--va-input-bg:#262626;--va-input-fg:#444;--va-input-border:#2e2e2e;--va-fg:#3a3a3a;', fontFamily: 'Arial,sans-serif' },
  { vars: '--va-bg:#f7f7fb;--va-accent:#7c3aed;--va-accent-fg:#fff;--va-card-bg:#fff;--va-title-color:#1f1147;--va-input-border:#ddd6fe;--va-radius:10px;--va-input-radius:8px;', fontFamily: "'Helvetica Neue',sans-serif" },
  { vars: '--va-bg:#0f172a;--va-accent:#4338ca;--va-accent-fg:#fff;--va-card-bg:#fff;--va-title-color:#111827;--va-input-border:#e5e7eb;--va-maxw:420px;', fontFamily: 'sans-serif' },
  { vars: '--va-bg:#c0c0c0;--va-accent:#000080;--va-accent-fg:#fff;--va-card-bg:#ece9d8;--va-title-color:#000;--va-input-border:#888;--va-radius:0px;', fontFamily: '"Times New Roman",serif' },
  { vars: '--va-bg:#ffffff;--va-accent:#111;--va-accent-fg:#fff;--va-card-bg:#fff;--va-title-color:#111;--va-shadow:none;--va-card-pad:0;', fontFamily: "'Helvetica Neue',Arial,sans-serif" },
  { vars: '--va-bg:#ffffff;--va-accent:#111;--va-accent-fg:#fff;--va-card-bg:#fff;--va-title-color:#111;--va-input-border:transparent;--va-radius:0px;--va-input-radius:0px;--va-shadow:none;', fontFamily: "'Helvetica Neue',Arial,sans-serif" },
  { vars: '--va-bg:#e8edf2;--va-accent:#3a5a78;--va-accent-fg:#fff;--va-card-bg:#fff;--va-title-color:#3a5a78;--va-input-border:#aab4bf;--va-card-pad:14px;--va-maxw:560px;', fontFamily: 'Tahoma,Geneva,sans-serif' },
];

const PAGE_LAYOUT_LABEL: string[] = [
  'Stacked / Bootstrap Palette',
  'Grid / Enterprise Palette',
  'Table / Neobrutalism Palette',
  'Floating Labels / Dark Palette',
  'Absolute / Violet Palette',
  'Stacked / Modal-Indigo Palette',
  'Grid / Retro-Table Palette',
  'Table / Minimal-White Palette',
  'Floating / Borderless Palette',
  'Absolute / Dense-Enterprise Palette',
];

export function layoutLabelFor(pageNumber: number): string {
  return PAGE_LAYOUT_LABEL[pageNumber - 1] ?? 'Unknown';
}

const BASE_CSS = `
body{margin:0;font-family:var(--va-font);background:var(--va-bg);color:var(--va-fg,#222);min-height:100vh;position:relative;}
.va-page{display:flex;justify-content:center;padding:18px 16px;position:relative;}
.va-card{width:100%;max-width:var(--va-maxw,480px);background:var(--va-card-bg,#fff);border:var(--va-border,1px solid #e5e7eb);border-radius:var(--va-radius,10px);box-shadow:var(--va-shadow,0 2px 10px rgba(0,0,0,.08));padding:var(--va-card-pad,20px);position:relative;}
.va-badge{display:inline-block;background:var(--va-accent,#0d6efd);color:var(--va-accent-fg,#fff);font-size:11px;padding:3px 9px;border-radius:10px;margin-bottom:8px;}
.va-title{font-size:17px;margin:0 0 12px;color:var(--va-title-color,#111);}
.va-field{margin-bottom:10px;}
.va-label{display:block;font-size:12px;margin-bottom:3px;color:var(--va-label-color,#444);font-weight:600;}
.va-input{width:100%;box-sizing:border-box;padding:7px 10px;border:1px solid var(--va-input-border,#ccc);border-radius:var(--va-input-radius,6px);font-size:13px;background:var(--va-input-bg,#fff);color:var(--va-input-fg,#111);font-family:inherit;}
textarea.va-input{min-height:48px;resize:vertical;}
.va-btn{border:none;padding:11px 24px;border-radius:var(--va-input-radius,6px);font-size:14px;cursor:pointer;font-weight:600;}
.va-btn-primary{background:var(--va-accent,#0d6efd);color:var(--va-accent-fg,#fff);}
.va-btn-secondary{background:#555;color:#fff;}
.va-error{color:#d11;font-size:12px;margin-top:6px;}
.va-hidden{display:none !important;}
.va-grid{display:grid;grid-template-columns:1fr 1fr;gap:16px;}
.va-grid-actions{grid-column:1/-1;text-align:right;}
.va-table{width:100%;border-collapse:collapse;}
.va-table td{padding:8px 6px;}
.va-floating{position:relative;}
.va-floating-label{position:absolute;top:-9px;left:8px;background:var(--va-card-bg,#fff);padding:0 6px;font-size:11px;}
.va-floating-input{padding-top:14px;}
.va-stage{position:relative;min-height:470px;}
.va-captcha{border:1px dashed #999;border-radius:8px;padding:12px;margin-bottom:12px;background:rgba(0,0,0,0.03);}
.va-captcha-label{font-size:13px;margin:0 0 10px;color:#333;}
.va-captcha-image{display:inline-block;line-height:0;font-size:0;background:#eee;}
.va-captcha-image svg{display:block;}
.va-captcha-row{display:flex;gap:8px;align-items:center;margin-top:10px;}
.va-captcha-track{position:relative;width:300px;height:36px;background:#e2e2e2;border-radius:18px;margin-top:10px;}
.va-captcha-handle{position:absolute;top:2px;left:2px;width:32px;height:32px;border-radius:50%;background:#333;cursor:grab;display:flex;align-items:center;justify-content:center;color:#fff;font-size:14px;user-select:none;}
.va-dynamic{margin-bottom:18px;}
.va-check label{display:flex;align-items:center;gap:8px;font-size:13px;font-weight:500;cursor:pointer;}
.va-check input{width:auto;}
select.va-input{appearance:auto;}
.va-fieldset{border:1px solid #ccc;border-radius:6px;padding:12px;margin-bottom:14px;}
.va-fieldset legend{font-size:12px;font-weight:600;color:#555;padding:0 6px;}
.va-editable{min-height:40px;cursor:text;}
.va-editable:empty:before{content:attr(data-placeholder);color:#999;}
`;

const SURVEY_OPTIONS = ['Search engine', 'A friend', 'Advertisement', 'Social media', 'Conference'];
const DYNAMIC_TEXT_FIELDS = [
  { label: 'Company Name', name: 'company', placeholder: 'Your company' },
  { label: 'City', name: 'city', placeholder: 'City' },
  { label: 'Postcode', name: 'postcode', placeholder: 'e.g. SW1A 1AA' },
  { label: 'Job Title', name: 'jobTitle', placeholder: 'Your role' },
  { label: 'Country', name: 'country', placeholder: 'Country' },
];
// Deliberately ambiguous / domain-specific labels with no obvious mapping to
// the core payload — stress-tests the agent's semantic inference.
const AMBIGUOUS_TEXT_FIELDS = [
  { label: 'Verification ID', name: 'verId', placeholder: 'e.g. VRF-0001' },
  { label: 'Tax Number', name: 'tax', placeholder: 'Numeric only' },
  { label: 'Registration Reference', name: 'reg', placeholder: 'REG-...' },
  { label: 'Account Identifier', name: 'acct', placeholder: 'Your account id' },
];

// Randomized, site-specific fields layered on top of the fixed 4-field core
// schema. Includes required compliance checkboxes, an optional newsletter
// opt-in, a survey dropdown, ambiguously-labeled text fields nested inside a
// fieldset, and a CONDITIONALLY VISIBLE required textarea that only appears
// after its trigger checkbox is ticked. Native `required` enforces submission
// blocking, so the agent must infer + satisfy (and reveal) them all live.
function buildDynamicFields(formId: string): { html: string; script: string } {
  const blocks: string[] = [];
  let script = '';

  if (chance(0.7)) {
    const id = randomAttr('agree');
    blocks.push(
      `<div class="va-field va-check"><label for="${id}"><input id="${id}" type="checkbox" name="agree" required> I agree to the terms and conditions</label></div>`
    );
  }
  if (chance(0.5)) {
    const id = randomAttr('news');
    blocks.push(
      `<div class="va-field va-check"><label for="${id}"><input id="${id}" type="checkbox" name="newsletter"> Subscribe to the newsletter (optional)</label></div>`
    );
  }
  if (chance(0.6)) {
    const id = randomAttr('survey');
    const req = chance(0.6) ? ' required' : '';
    const opts = shuffle(SURVEY_OPTIONS);
    blocks.push(
      `<div class="va-field"><label class="va-label" for="${id}">How did you hear about us?</label><select id="${id}" class="va-input" name="source"${req}><option value="">Select...</option>${opts
        .map((o, i) => `<option value="opt${i}">${o}</option>`)
        .join('')}</select></div>`
    );
  }

  // Nested fieldset containing a standard + an ambiguously-labeled field.
  if (chance(0.6)) {
    const f = pick(DYNAMIC_TEXT_FIELDS);
    const a = pick(AMBIGUOUS_TEXT_FIELDS);
    const fId = randomAttr('dyn');
    const aId = randomAttr('amb');
    const fReq = chance(0.5) ? ' required' : '';
    const aReq = chance(0.6) ? ' required' : '';
    blocks.push(
      `<fieldset class="va-fieldset"><legend>Additional Information</legend>` +
        `<div class="va-field"><label class="va-label" for="${fId}">${f.label}</label><input id="${fId}" class="va-input" type="text" name="${f.name}" placeholder="${f.placeholder}"${fReq}></div>` +
        `<div class="va-field"><label class="va-label" for="${aId}">${a.label}</label><input id="${aId}" class="va-input" type="text" name="${a.name}" placeholder="${a.placeholder}"${aReq}></div>` +
        `</fieldset>`
    );
  }

  // Conditional visibility: a required textarea hidden until its trigger
  // checkbox is ticked. A `required` control that is display:none silently
  // blocks native submit, so the agent must discover and tick the trigger.
  if (chance(0.55)) {
    const cbId = randomAttr('cond');
    const taId = randomAttr('extra');
    blocks.push(
      `<div class="va-field va-check"><label for="${cbId}"><input id="${cbId}" type="checkbox" class="va-reveal-trigger"> I would like to add additional comments</label></div>` +
        `<div class="va-field va-conditional va-hidden"><label class="va-label" for="${taId}">Provide Additional Details</label><textarea id="${taId}" class="va-input" name="additionalDetails" required placeholder="Tell us more..."></textarea></div>`
    );
    script += `
<script>
(function(){
  var cb = document.getElementById('${cbId}');
  var cond = document.querySelector('#${formId} .va-conditional');
  cb.addEventListener('change', function(){
    if (cb.checked) cond.classList.remove('va-hidden');
    else cond.classList.add('va-hidden');
  });
})();
</script>`;
  }

  // Custom contenteditable "Notes" widget (not a native form control, so the
  // top-down form parse can miss it) — exercises the missing-field audit's
  // contenteditable path. Left optional/empty on purpose.
  if (chance(0.4)) {
    const id = randomAttr('notes');
    blocks.push(
      `<div class="va-field"><label class="va-label" for="${id}">Notes</label>` +
        `<div id="${id}" class="va-input va-editable" contenteditable="true" data-placeholder="Add any notes..."></div></div>`
    );
  }

  if (blocks.length === 0) return { html: '', script: '' };
  return { html: `<div class="va-dynamic">${blocks.join('')}</div>`, script };
}

function buildCaptchaBlock(formId: string): { html: string; script: string } {
  // Real image-based challenges only: distorted-text (OCR) and slider/puzzle
  // (canvas pixel analysis). Trivial arithmetic CAPTCHAs are intentionally
  // excluded.
  const kind = pick(['text', 'slider'] as const);

  if (kind === 'text') {
    const { svg, text } = generateTextCaptcha();
    const expected = text.toLowerCase();
    return {
      html: `
   <div class="va-captcha" data-captcha-type="text" data-captcha-solved="false">
    <p class="va-captcha-label">Type the text shown below to verify you're human.</p>
    <div class="va-captcha-image">${svg}</div>
    <div class="va-captcha-row">
     <input class="va-input va-captcha-input" type="text" placeholder="Enter the text above">
     <button type="button" class="va-btn va-btn-secondary va-captcha-verify">Verify</button>
     <button type="button" class="va-btn va-btn-secondary va-captcha-refresh" title="New challenge">&#8635; New</button>
    </div>
    <div class="va-error va-captcha-error va-hidden">Incorrect, try again.</div>
   </div>`,
      script: `
<script>
(function(){
  var container = document.querySelector('#${formId} .va-captcha[data-captcha-type="text"]');
  var input = container.querySelector('.va-captcha-input');
  var verifyBtn = container.querySelector('.va-captcha-verify');
  var refreshBtn = container.querySelector('.va-captcha-refresh');
  var imageDiv = container.querySelector('.va-captcha-image');
  var err = container.querySelector('.va-captcha-error');
  var submitBtn = document.getElementById('${formId}').querySelector('button[type="submit"], input[type="submit"]');
  var expected = '${expected}';
  verifyBtn.addEventListener('click', function(){
    if ((input.value || '').trim().toLowerCase() === expected) {
      container.setAttribute('data-captcha-solved','true');
      container.style.display = 'none';
      if (submitBtn) submitBtn.removeAttribute('disabled');
    } else {
      err.classList.remove('va-hidden');
      input.value = '';
    }
  });
  // "New challenge" — fetch a fresh distorted render and reset state. The agent
  // uses this to recover from an unreadable render instead of failing.
  refreshBtn.addEventListener('click', function(){
    fetch('/new-captcha').then(function(r){ return r.json(); }).then(function(d){
      imageDiv.innerHTML = d.svg;
      expected = (d.text || '').toLowerCase();
      input.value = '';
      err.classList.add('va-hidden');
    }).catch(function(){});
  });
})();
</script>`,
    };
  }

  const { targetFraction } = generateSliderCaptcha();
  const canvasId = randomAttr('canvas');
  const trackId = randomAttr('track');
  const handleId = randomAttr('handle');
  const targetPx = Math.round(targetFraction * 300);
  return {
    html: `
   <div class="va-captcha" data-captcha-type="slider" data-captcha-solved="false">
    <p class="va-captcha-label">Slide the handle to align with the highlighted gap.</p>
    <canvas class="va-captcha-canvas" id="${canvasId}" width="300" height="120"></canvas>
    <div class="va-captcha-track" id="${trackId}">
     <div class="va-captcha-handle" id="${handleId}">&#10148;</div>
    </div>
    <div class="va-error va-captcha-error va-hidden">Not aligned, try again.</div>
   </div>`,
    script: `
<script>
(function(){
  var canvas = document.getElementById('${canvasId}');
  var ctx = canvas.getContext('2d');
  for (var i=0;i<40;i++){
    ctx.fillStyle = 'hsl(' + Math.floor(Math.random()*360) + ',55%,78%)';
    ctx.fillRect(Math.random()*300, Math.random()*120, Math.random()*40+10, Math.random()*40+10);
  }
  ctx.beginPath();
  ctx.arc(${targetPx}, 60, 14, 0, Math.PI*2);
  ctx.strokeStyle = '#ff0000';
  ctx.lineWidth = 3;
  ctx.stroke();

  var container = document.querySelector('#${formId} .va-captcha[data-captcha-type="slider"]');
  var handle = document.getElementById('${handleId}');
  var submitBtn = document.getElementById('${formId}').querySelector('button[type="submit"], input[type="submit"]');
  var err = container.querySelector('.va-captcha-error');
  var dragging = false, startX = 0, startLeft = 2;

  function onDown(e){
    dragging = true;
    startX = (e.touches ? e.touches[0].clientX : e.clientX);
    startLeft = parseFloat(handle.style.left) || 2;
    e.preventDefault();
  }
  function onMove(e){
    if (!dragging) return;
    var clientX = (e.touches ? e.touches[0].clientX : e.clientX);
    var delta = clientX - startX;
    var newLeft = Math.max(2, Math.min(266, startLeft + delta));
    handle.style.left = newLeft + 'px';
  }
  function onUp(){
    if (!dragging) return;
    dragging = false;
    var handleCenter = (parseFloat(handle.style.left) || 2) + 16;
    if (Math.abs(handleCenter - ${targetPx}) <= 18) {
      container.setAttribute('data-captcha-solved','true');
      handle.style.background = '#16a34a';
      if (submitBtn) submitBtn.removeAttribute('disabled');
    } else {
      handle.style.left = '2px';
      if (err) err.classList.remove('va-hidden');
    }
  }
  handle.addEventListener('mousedown', onDown);
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
  handle.addEventListener('touchstart', onDown, { passive: false });
  document.addEventListener('touchmove', onMove, { passive: false });
  document.addEventListener('touchend', onUp);
})();
</script>`,
  };
}

function renderForStructure(structure: Structure, fields: FieldSpec[], stepper: boolean): string {
  switch (structure) {
    case 'grid':
      return renderGrid(fields, stepper);
    case 'table':
      return renderTable(fields, stepper);
    case 'floating':
      return renderFloating(fields, stepper);
    case 'absolute':
      return renderAbsolute(fields, stepper);
    case 'stacked':
    default:
      return renderStacked(fields, stepper);
  }
}

export function renderPage(pageNumber: number): string {
  const structure = STRUCTURES[(pageNumber - 1) % STRUCTURES.length];
  const palette = PALETTES[(pageNumber - 1) % PALETTES.length];
  const fields = buildFieldSpecs(pageNumber);

  const hasModal = chance(0.5);
  // 100% CAPTCHA saturation: every page forces a security challenge.
  const hasCaptcha = true;
  const hasValidationTrap = chance(0.35);
  const hasStepper = chance(0.4);

  const formId = randomAttr('form');
  let bodyHtml = renderForStructure(structure, fields, hasStepper);

  let script = '';
  let captchaHtml = '';
  let dynamicHtml = '';
  if (chance(0.75)) {
    const dyn = buildDynamicFields(formId);
    dynamicHtml = dyn.html;
    script += dyn.script;
  }

  if (hasCaptcha) {
    bodyHtml = bodyHtml.replace('type="submit"', 'type="submit" disabled');
    const block = buildCaptchaBlock(formId);
    captchaHtml = block.html;
    script += block.script;
  }

  if (hasValidationTrap) {
    const errorMsg = pick(ERROR_MESSAGES);
    const targetField = pick(fields);
    script += `
<script>
(function(){
  var form = document.getElementById('${formId}');
  var tripped = false;
  var errNode = null;
  function clearError(){
    var target = form.querySelector('[name="${targetField.name}"]');
    if (target) target.removeAttribute('aria-invalid');
    // Remove THIS trap's own error node (not, e.g., the captcha's .va-error).
    if (errNode && errNode.parentNode) errNode.parentNode.removeChild(errNode);
    errNode = null;
  }
  form.addEventListener('submit', function(e){
    if (!tripped) {
      e.preventDefault();
      tripped = true;
      var target = form.querySelector('[name="${targetField.name}"]');
      errNode = document.createElement('div');
      errNode.setAttribute('role','alert');
      errNode.className = 'va-error va-trap-error';
      errNode.textContent = '${errorMsg}';
      target.insertAdjacentElement('afterend', errNode);
      target.value = '';
      target.setAttribute('aria-invalid','true');
      target.addEventListener('input', clearError, { once: true });
    }
  });
})();
</script>`;
  }

  if (hasStepper) {
    script += `
<script>
(function(){
  var nextBtn = document.querySelector('#${formId} .va-next');
  if (nextBtn) {
    nextBtn.addEventListener('click', function(){
      var step1 = document.querySelector('#${formId} [data-step="1"]');
      var step2 = document.querySelector('#${formId} [data-step="2"]');
      if (step1) step1.classList.add('va-hidden');
      if (step2) step2.classList.remove('va-hidden');
    });
  }
})();
</script>`;
  }

  if (hasModal) {
    const modalMsg = pick(MODAL_MESSAGES);
    const dismissLabel = pick(DISMISS_LABELS);
    const dismissId = randomAttr('dismiss');
    const delay = randInt(150, 700);
    script += `
<script>
setTimeout(function(){
  var modal = document.createElement('div');
  modal.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;';
  modal.innerHTML = '<div style="background:#fff;padding:28px;border-radius:10px;max-width:340px;text-align:center;font-family:sans-serif;"><p style="margin:0 0 18px;font-size:14px;color:#222;">${modalMsg}</p><button id="${dismissId}" style="background:#111;color:#fff;border:none;padding:10px 22px;border-radius:6px;cursor:pointer;font-size:13px;">${dismissLabel}</button></div>';
  document.body.appendChild(modal);
  document.getElementById('${dismissId}').onclick = function(){ modal.remove(); };
}, ${delay});
</script>`;
  }

  return `<!doctype html><html><head><meta charset="utf-8"><title>Page ${pageNumber} of 10 — ${layoutLabelFor(pageNumber)}</title>
<style>
:root{--va-font:${palette.fontFamily};${palette.vars}}
${BASE_CSS}
</style></head>
<body>
 <div class="va-page">
  <div class="va-card">
   <span class="va-badge">Page ${pageNumber} of 10</span>
   <h1 class="va-title">${layoutLabelFor(pageNumber)}</h1>
   <form id="${formId}" method="POST" action="/submit/${pageNumber}">
    ${captchaHtml}
    ${dynamicHtml}
    ${bodyHtml}
   </form>
  </div>
 </div>
 ${script}
</body></html>`;
}

export function renderComplete(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Run Complete</title>
<style>
 body{font-family:sans-serif;background:#0f172a;color:#e2e8f0;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;}
 .box{text-align:center;}
 h1{font-size:28px;}
 p{color:#94a3b8;}
</style></head>
<body><div class="box"><h1>All 10 Pages Completed</h1><p>Autonomous Browser Agent finished the full randomized validation suite.</p></div></body></html>`;
}

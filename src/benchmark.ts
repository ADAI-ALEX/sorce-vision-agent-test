import { CoordinateAgent } from './agent';
import { BASE_URL, TOTAL_PAGES } from './config';
import { layoutLabelFor } from './pages';
import { PageMetrics } from './types';
import { waitForServerReady } from './waitForServer';

async function main(): Promise<void> {
  console.log('=========================================================');
  console.log(' Self-Adjusting Autonomous Browser Agent — Benchmark Rig');
  console.log('=========================================================');
  console.log(`Target server: ${BASE_URL}`);
  console.log('Waiting for local randomized test server to come online...');

  await waitForServerReady(`${BASE_URL}/page-1`);
  console.log('Server is reachable. Launching headed perception-loop agent...\n');

  const agent = new CoordinateAgent();
  await agent.launch();

  const results: PageMetrics[] = [];
  const suiteStart = Date.now();

  try {
    for (let i = 1; i <= TOTAL_PAGES; i++) {
      const metrics = await agent.processPage(i);
      results.push(metrics);
    }
  } finally {
    await agent.close();
  }

  const suiteTotalMs = Date.now() - suiteStart;
  printReport(results, suiteTotalMs);
}

function printReport(results: PageMetrics[], suiteTotalMs: number): void {
  console.log('\n## Autonomous Browser Agent — Precision Benchmark Report\n');
  console.log(
    '| Page | Layout                              | Layout Extract (ms) | Interstitial (ms) | Exec (ms) | Modals | Steps | Err Recoveries | Captcha | Dyn | Status |'
  );
  console.log(
    '|------|--------------------------------------|----------------------|---------------------|-----------|--------|-------|------------------|---------|-----|--------|'
  );

  let totalExtraction = 0;
  let totalInterstitial = 0;
  let totalExecution = 0;
  let totalModals = 0;
  let totalSteps = 0;
  let totalErrorAttempts = 0;
  let successfulRecoveries = 0;
  let successCount = 0;
  let totalCaptchas = 0;
  let solvedCaptchas = 0;
  let totalCaptchaMs = 0;
  let captchasViaService = 0;
  let totalDynamicHandled = 0;
  let totalVisionBytes = 0;
  let textCaptchasSolved = 0;
  let textCaptchasViaVariant = 0;
  let totalAuditFills = 0;
  let pagesUnder5s = 0;

  for (const r of results) {
    if (r.success && r.executionMs < 5000) pagesUnder5s++;
    totalExtraction += r.layoutExtractionMs;
    totalInterstitial += r.interstitialResolutionMs;
    totalExecution += r.executionMs;
    totalModals += r.modalsEncountered;
    totalSteps += r.stepsNavigated;
    totalErrorAttempts += r.errorRecoveryAttempts;
    if (r.errorRecoveryAttempts > 0 && r.errorRecoverySuccess) successfulRecoveries++;
    if (r.success) successCount++;
    if (r.captchaEncountered) {
      totalCaptchas++;
      totalCaptchaMs += r.captchaResolutionMs;
      if (r.captchaSolved) solvedCaptchas++;
      if (r.captchaViaService) captchasViaService++;
      if (r.captchaType === 'text' && r.captchaSolved) {
        textCaptchasSolved++;
        if (r.captchaTextVariantSolved) textCaptchasViaVariant++;
      }
    }
    totalDynamicHandled += r.dynamicFieldsHandled;
    totalAuditFills += r.auditFieldsFilled;
    totalVisionBytes += r.visionPayloadBytes;

    const layout = layoutLabelFor(r.page).padEnd(36, ' ');
    const status = r.success ? 'Pass' : `Fail: ${(r.error ?? 'unknown').slice(0, 40)}`;
    const captchaCell = r.captchaEncountered
      ? `${r.captchaType ?? '?'}${r.captchaSolved ? ' OK' : ' FAIL'}${r.captchaViaService ? '*' : ''}`
      : '-';

    console.log(
      `| ${String(r.page).padEnd(4)} | ${layout} | ${String(r.layoutExtractionMs).padEnd(20)} | ${String(
        r.interstitialResolutionMs
      ).padEnd(19)} | ${String(r.executionMs).padEnd(9)} | ${String(r.modalsEncountered).padEnd(6)} | ${String(
        r.stepsNavigated
      ).padEnd(5)} | ${String(r.errorRecoveryAttempts).padEnd(16)} | ${captchaCell.padEnd(7)} | ${String(
        r.dynamicFieldsHandled
      ).padEnd(3)} | ${status} |`
    );
  }

  const avgExtraction = totalExtraction / results.length;
  const successRate = (successCount / results.length) * 100;
  const errorRecoveryRate = totalErrorAttempts === 0 ? 100 : (successfulRecoveries / totalErrorAttempts) * 100;
  const captchaSolveRate = totalCaptchas === 0 ? 100 : (solvedCaptchas / totalCaptchas) * 100;
  const ocrVariantRetryRate = textCaptchasSolved === 0 ? 0 : (textCaptchasViaVariant / textCaptchasSolved) * 100;
  const visionKb = totalVisionBytes / 1024;
  // No LLM is in the loop, so there are no model tokens. We report the volume
  // of perception state the loop processed and a token-equivalent estimate
  // (~4 bytes/token) purely as an efficiency proxy.
  const visionTokenEquiv = Math.round(totalVisionBytes / 4);

  console.log('\n### Aggregate Summary\n');
  console.log('| Metric | Value |');
  console.log('|--------|-------|');
  console.log(`| Total Completion Timeline | ${suiteTotalMs} ms |`);
  console.log(`| Avg Layout Extraction Latency | ${avgExtraction.toFixed(1)} ms |`);
  console.log(`| Total Interstitial Resolution Time | ${totalInterstitial} ms |`);
  console.log(`| Total Execution Time | ${totalExecution} ms |`);
  console.log(`| Modals Encountered | ${totalModals} |`);
  console.log(`| Stepper Navigations | ${totalSteps} |`);
  console.log(`| Validation Error Recovery Attempts | ${totalErrorAttempts} |`);
  console.log(`| Error Recovery Success Rate | ${errorRecoveryRate.toFixed(1)}% |`);
  console.log(`| CAPTCHAs Encountered | ${totalCaptchas} |`);
  console.log(`| CAPTCHA Solve Rate | ${captchaSolveRate.toFixed(1)}% |`);
  console.log(`| CAPTCHAs Routed via Solver Service | ${captchasViaService} |`);
  console.log(`| Text CAPTCHAs Solved | ${textCaptchasSolved} |`);
  console.log(`| CAPTCHA Refresh-Retry Rate | ${ocrVariantRetryRate.toFixed(1)}% (${textCaptchasViaVariant}/${textCaptchasSolved} text solved after a "new challenge" refresh) |`);
  console.log(`| Total CAPTCHA Resolution Time | ${totalCaptchaMs} ms |`);
  console.log(`| Dynamic Fields Handled | ${totalDynamicHandled} |`);
  console.log(`| Missing-Field Audit Fills | ${totalAuditFills} |`);
  console.log(`| Vision Context Overhead | ${visionKb.toFixed(1)} KB snapshot payload (~${visionTokenEquiv.toLocaleString()} token-equiv) |`);
  console.log(`| Vision LLM Token Cost | 0 tokens (no model calls — deterministic DOM perception) |`);
  console.log(`| Avg Per-Page Execution | ${(totalExecution / results.length).toFixed(0)} ms |`);
  console.log(`| Pages Within <5s Budget | ${pagesUnder5s}/${results.length} |`);
  console.log(`| Overall Page Success Rate | ${successRate.toFixed(1)}% |`);
  console.log(`| Running Capital Cost | $0.00 |`);
  console.log(`| Pages Completed | ${successCount}/${results.length} |`);
  console.log('');
}

main().catch((err) => {
  console.error('Benchmark suite failed:', err);
  process.exit(1);
});

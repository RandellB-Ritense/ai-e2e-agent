import 'dotenv/config';
import { expect } from '@playwright/test';
import { launch } from './playwright.js';
import { extractDomElements } from './domScanner.js';
import { parseInstruction, Step } from './parser.js';
import { resolveLocatorByBestPractice } from './locator.js';

import { runWithRetry } from './helpers/retry.js';
import { sleep } from './helpers/time.js';
import { attachScreenshot } from './helpers/artifacts.js';
import { errorMessage } from './helpers/errors.js';
import { createLogger } from './helpers/logger.js';

type RunOptions = {
    planText: string;
    headless?: boolean;            // override if needed
    baseUrl?: string;              // optional default goto
    maxRetriesPerStep?: number;    // default 1 retry for click/verify
    waitAfterActionMs?: number;    // small settle wait
    artifactDir?: string;          // save screenshots on failure
};

const log = createLogger("agent");

export async function runPlan(options: RunOptions) {
    const {
        planText,
        baseUrl = process.env.BASE_URL || '',
        maxRetriesPerStep = 1,
        waitAfterActionMs = 300,
        artifactDir = './artifacts',
    } = options;

    log.info('parsing plan…');
    const tParse = log.time('parse');
    const steps: Step[] = await parseInstruction(planText);
    tParse({ steps: steps.length });
    log.info('parsed steps', { steps });

    const { browser, context, page } = await launch();
    const artifacts: string[] = [];
    const start = Date.now();

    try {
        if (!steps.some(s => s.action === 'goto')) {
            log.info('no goto step found, navigating to baseUrl', { baseUrl });
            await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
        }

        for (let i = 0; i < steps.length; i++) {
            const step = steps[i];
            const stepLog = createLogger(`agent:step:${i + 1}/${steps.length}`);
            stepLog.info(`${step.action.toUpperCase()} — ${step.target}`);

            if (step.action === 'goto') {
                const tGoto = stepLog.time('goto');
                await page.goto(step.target, { waitUntil: 'domcontentloaded' });
                await page.waitForLoadState('domcontentloaded');
                tGoto();
                await sleep(waitAfterActionMs);
                continue;
            }

            if (step.action === 'click') {
                await runWithRetry(async (attempt) => {
                    const tScan = stepLog.time('dom-scan');
                    const dom = await extractDomElements(page);
                    tScan({ nodes: dom.length });

                    const tResolve = stepLog.time('resolve-locator');
                    const locator = await resolveLocatorByBestPractice(page, step.target, dom);
                    tResolve();

                    stepLog.info('clicking via resolved locator', { attempt });
                    await locator.click(); // Playwright auto-waits for actionable
                    await sleep(waitAfterActionMs);
                }, maxRetriesPerStep, async (err, attempt) => {
                    stepLog.warn('click failed', { attempt, error: errorMessage(err) });
                    await attachScreenshot(page, artifacts, `click-failed-${i + 1}-attempt-${attempt}.png`, artifactDir);
                });
                continue;
            }

            if (step.action === 'verify') {
                await runWithRetry(async (attempt) => {
                    const tScan = stepLog.time('dom-scan');
                    const dom = await extractDomElements(page);
                    tScan({ nodes: dom.length });

                    let verified = false;

                    try {
                        const tResolve = stepLog.time('resolve-locator');
                        const locator = await resolveLocatorByBestPractice(page, step.target, dom);
                        tResolve();

                        stepLog.info('verifying visibility', { attempt });
                        await expect(locator).toBeVisible();
                        verified = true;
                    } catch {
                        stepLog.debug('locator verify failed; falling back to DOM text check');
                        const lower = step.target.toLowerCase();
                        const hasText = dom.some(n => (n.text || '').toLowerCase().includes(lower));
                        if (hasText) verified = true;
                    }

                    if (!verified) {
                        throw new Error(`Verification failed for target: ${step.target}`);
                    }

                    await sleep(waitAfterActionMs);
                }, maxRetriesPerStep, async (err, attempt) => {
                    stepLog.warn('verify failed', { attempt, error: errorMessage(err) });
                    await attachScreenshot(page, artifacts, `verify-failed-${i + 1}-attempt-${attempt}.png`, artifactDir);
                });
                continue;
            }

            if (step.action === 'fill') {
                await runWithRetry(async (attempt) => {
                    const tScan = stepLog.time('dom-scan');
                    const dom = await extractDomElements(page);
                    tScan({ nodes: dom.length });

                    const tResolve = stepLog.time('resolve-locator');
                    const locator = await resolveLocatorByBestPractice(page, step.target, dom);
                    tResolve();

                    stepLog.info('filling field', { attempt, valuePreview: step.value.slice(0, 40) });
                    await locator.fill(step.value);
                    await sleep(waitAfterActionMs);
                }, maxRetriesPerStep, async (err, attempt) => {
                    stepLog.warn('fill failed', { attempt, error: errorMessage(err) });
                    await attachScreenshot(page, artifacts, `fill-failed-${i + 1}-attempt-${attempt}.png`, artifactDir);
                });
                continue;
            }


            stepLog.warn('unknown action; skipping', { action: (step as any).action });
        }

        const dur = ((Date.now() - start) / 1000).toFixed(1);
        log.info('plan completed successfully', { seconds: Number(dur), artifacts });
    } catch (err) {
        const dur = ((Date.now() - start) / 1000).toFixed(1);
        log.error('plan failed', { seconds: Number(dur), error: errorMessage(err) });
        await attachScreenshot(page, artifacts, `fatal-failure.png`, artifactDir);
        log.info('artifacts', { artifacts });
        throw err;
    } finally {
        await context.close();
        await browser.close();
    }
}

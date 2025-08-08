import 'dotenv/config';
import {launch} from './core/playwright.js';
import {extractDomElements} from './core/domScanner.js';
import {parseInstruction} from './core/parser.js';
import {resolveLocatorByBestPractice} from './core/locator.js';
import fs from 'fs';
import path from 'path';

async function main() {
    const BASE_URL = process.env.BASE_URL || 'https://example.com';

// Resolve absolute path to the plan file
    const planPath = path.resolve('./testPlans/test-plan.txt');
    const planText = fs.readFileSync(planPath, 'utf8');

    const steps = await parseInstruction(planText);

    const {browser, context, page} = await launch();

    try {
        // Example: if no goto step, navigate base url first
        if (!steps.some(s => s.action === 'goto')) {
            await page.goto(BASE_URL, {waitUntil: 'domcontentloaded'});
        }

        for (const [i, step] of steps.entries()) {
            console.log(`\n[Step ${i + 1}/${steps.length}] ${step.action.toUpperCase()} — ${step.target}`);

            if (step.action === 'goto') {
                await page.goto(step.target, {waitUntil: 'domcontentloaded'});
                continue;
            }

            // For click/verify we want a fresh DOM snapshot
            const dom = await extractDomElements(page);

            if (step.action === 'click') {
                const locator = await resolveLocatorByBestPractice(page, step.target, dom);
                await locator.first().click(); // Playwright will auto-wait for actionable
                continue;
            }

            if (step.action === 'verify') {
                // Try best-practice locator first
                try {
                    const locator = await resolveLocatorByBestPractice(page, step.target, dom);
                    await locator.first().waitFor({state: 'visible', timeout: 5000});
                } catch {
                    // Fallback: check that some visible text contains the target
                    const lower = step.target.toLowerCase();
                    const hasText = dom.some(n => (n.text || '').toLowerCase().includes(lower));
                    if (!hasText) {
                        throw new Error(`Verification failed: "${step.target}" not found`);
                    }
                }

            }
        }

    } finally {
        // Open the Playwright Inspector and pause when DEBUG is set
        if (process.env.DEBUG) {
            // This blocks until you hit "Resume" in the Inspector
            await page.pause();
        }

        // Then clean up
        await context.close();
        await browser.close();
    }
}

main().catch(err => {
    console.error(err);
    process.exit(1);
});

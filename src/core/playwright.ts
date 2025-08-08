import {type Browser, type BrowserContext, chromium, type Page} from 'playwright';

const HEADLESS = String(process.env.HEADLESS || 'true').toLowerCase() === 'true';
const DEFAULT_TIMEOUT_MS = Number(process.env.DEFAULT_TIMEOUT_MS || 15000);

export async function launch(): Promise<{ browser: Browser; context: BrowserContext; page: Page }> {
    const browser = await chromium.launch({headless: HEADLESS});
    const context = await browser.newContext({
        // You can pick a device if you want:
        // ...devices['Desktop Chrome'],
        ignoreHTTPSErrors: true,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(DEFAULT_TIMEOUT_MS);
    context.setDefaultTimeout(DEFAULT_TIMEOUT_MS);
    return {browser, context, page};
}

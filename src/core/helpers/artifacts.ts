import fs from 'node:fs';
import path from 'node:path';
import type {Page} from 'playwright';

export async function attachScreenshot(
    page: Page,
    artifacts: string[],
    filename: string,
    dir = './artifacts'
) {
    try {
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, {recursive: true});
        const full = path.join(dir, `${Date.now()}-${filename}`);
        await page.screenshot({path: full, fullPage: true});
        artifacts.push(full);
    } catch {
        // ignore
    }
}

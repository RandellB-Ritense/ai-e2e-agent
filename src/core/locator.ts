// src/core/locator.ts
import type { Page, Locator } from "playwright";
import { askLLM, loadFileAsSystemPrompt } from "../llm/llmClient.js";
import { createLogger } from "./helpers/logger.js";
import { trimJson, trimText, redact } from "./helpers/inspect.js";
import { resolveByPack } from "./selectorPack.js";
const log = createLogger("locator");
const LOG_LLM = process.env.LOG_LLM === "1";

export type DomNode = {
    tag?: string;
    id?: string;
    class?: string;
    text?: string;
    name?: string;
    aria?: string;
    role?: string;
    placeholder?: string;
    testid?: string;
};

export type LocatorSuggestion = {
    method:
        | "getByRole"
        | "getByLabel"
        | "getByPlaceholder"
        | "getByText"
        | "testId"
        | "css"
        | "id"
        | "name"
        | "xpath";
    args: any[];
};

// Try a set of candidate locator builders in order of preference.
// Returns the first that matches at least one element.
export async function resolveLocatorByBestPractice(
    page: Page,
    instruction: string,
    dom: DomNode[]
): Promise<Locator> {
    log.info(`resolve "${instruction}"`);
    log.debug("dom size", { count: dom.length });
    log.debug("dom preview", { dom: trimJson(dom.slice(0, 30)) });

    // 0) Selector Pack first
    const packLoc = await resolveByPack(page, instruction);
    if (packLoc && await packLoc.count().catch(() => 0)) {
        log.info("locator: matched via selector pack");
        return packLoc.first();
    }

    // 1) Heuristics built from DOM and instruction
    log.debug("trying heuristics (role/label/placeholder/testid/text/id/name)…");
    const candidates: Array<{ name: string; builder: () => Locator }> = [
        { name: `getByRole('button', { name: "${instruction}" })`, builder: () => page.getByRole("button", { name: instruction }) },
        { name: `getByRole('link', { name: "${instruction}" })`,   builder: () => page.getByRole("link", { name: instruction }) },
        { name: `getByRole('textbox', { name: "${instruction}" })`, builder: () => page.getByRole("textbox", { name: instruction }) },
        { name: `getByLabel("${instruction}")`,                     builder: () => page.getByLabel(instruction) },
        { name: `getByPlaceholder("${instruction}")`,               builder: () => page.getByPlaceholder(instruction) },
        { name: `[data-testid="${cssEscape(instruction)}"]`,        builder: () => page.locator(`[data-testid="${cssEscape(instruction)}"]`) },
        { name: `getByText("${instruction}", { exact: false })`,    builder: () => page.getByText(instruction, { exact: false }) },
        { name: `#${cssEscape(instruction)}`,                       builder: () => page.locator(`#${cssEscape(instruction)}`) },
        { name: `[name="${cssEscape(instruction)}"]`,               builder: () => page.locator(`[name="${cssEscape(instruction)}"]`) },
    ];

    for (const c of candidates) {
        try {
            const loc = c.builder();
            const count = await loc.count().catch(() => 0);
            log.debug("heuristic result", { heuristic: c.name, matches: count });
            if (count > 0) {
                log.info("matched via heuristic", { heuristic: c.name });
                return loc.first();
            }
        } catch (e) {
            log.debug("heuristic threw", { heuristic: c.name, error: String(e) });
        }
    }

    // 2) Ask LLM for a structured locator suggestion, using selector rules as a system prompt
    const system = loadFileAsSystemPrompt("src/prompts/selector-rules.md");
    const prompt = buildLocatorPrompt(dom, instruction);

    log.info("heuristics failed, asking LLM for structured suggestion…");
    if (LOG_LLM) log.debug("LLM selector prompt", { prompt: trimText(redact(prompt)) });

    let raw = "";
    try {
        raw = await askLLM({
            prompt,
            system,
            stream: !!process.env.DEBUG,
            onToken: t => { if (LOG_LLM) log.debug("LLM>", { token: t }); }
        });
    } catch (e) {
        log.warn("LLM suggestion call failed", { error: String(e) });
    }

    if (LOG_LLM) log.debug("LLM selector output", { raw: trimText(redact(raw)) });

    const suggestion = parseLocatorSuggestion(raw);
    log.debug("parsed suggestion", { suggestion });

    if (suggestion) {
        try {
            const loc = materialize(page, suggestion);
            const count = await loc.count().catch(() => 0);
            log.debug("suggestion result", { method: suggestion.method, matches: count });
            if (count > 0) {
                log.info("matched via LLM suggestion", { method: suggestion.method });
                return loc.first();
            } else {
                log.warn("LLM suggestion returned no matches");
            }
        } catch (e) {
            log.warn("failed to materialize LLM suggestion", { error: String(e) });
        }
    } else {
        log.warn("no valid JSON suggestion found in LLM output");
    }

    // 3) Last resort: ask for XPath and try it (single clean line required)
    log.info("trying XPath fallback…");
    const xpath = await askForXPath(dom, instruction, system);
    log.debug("XPath candidate", { xpath: xpath ?? "(none)" });
    if (xpath) {
        const loc = page.locator(`xpath=${xpath}`);
        const count = await loc.count().catch(() => 0);
        if (count > 0) {
            log.info("matched via XPath fallback");
            return loc.first();
        } else {
            log.warn("XPath fallback returned no matches");
        }
    }

    const errMsg = `Unable to resolve locator for instruction: "${instruction}"`;
    log.error(errMsg);
    throw new Error(errMsg);
}

function buildLocatorPrompt(dom: DomNode[], instruction: string): string {
    return `
Given the following DOM nodes (simplified JSON):
${JSON.stringify(dom.slice(0, 200), null, 2)}

Instruction:
"${instruction}"

Return a single JSON object describing the best Playwright locator to target the element relevant to the instruction.

Use this schema:
{
  "method": "getByRole" | "getByLabel" | "getByPlaceholder" | "getByText" | "testId" | "css" | "id" | "name",
  "args": [ ... ] // arguments for the chosen method
}

Only return JSON. No prose.
`.trim();
}

function parseLocatorSuggestion(raw: string): LocatorSuggestion | null {
    // Extract first JSON object from the reply
    const match = raw.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try {
        const obj = JSON.parse(match[0]);
        if (obj && obj.method && Array.isArray(obj.args)) return obj as LocatorSuggestion;
    } catch {
        return null;
    }
    return null;
}

function normalizeMethod(m: string) {
    const k = m.toLowerCase();
    if (k === 'getbytestid' || k === 'bytestid' || k === 'data-testid' || k === 'testid') return 'testId';
    if (k === 'getbyrole') return 'getByRole';
    if (k === 'getbylabel') return 'getByLabel';
    if (k === 'getbyplaceholder') return 'getByPlaceholder';
    if (k === 'getbytext') return 'getByText';
    return m as LocatorSuggestion['method'];
}

function materialize(page: Page, s: LocatorSuggestion): Locator {
    const method = normalizeMethod(s.method);
    switch (method) {
        case "getByRole":        return (page as any).getByRole(...s.args);
        case "getByLabel":       return (page as any).getByLabel(...s.args);
        case "getByPlaceholder": return (page as any).getByPlaceholder(...s.args);
        case "getByText":        return (page as any).getByText(...s.args);
        case "testId":           return page.locator(`[data-testid="${cssEscape(String(s.args[0]))}"]`);
        case "css":              return page.locator(String(s.args[0]));
        case "id":               return page.locator(`#${cssEscape(String(s.args[0]))}`);
        case "name":             return page.locator(`[name="${cssEscape(String(s.args[0]))}"]`);
        case "xpath":            return page.locator(`xpath=${String(s.args[0])}`);
        default: throw new Error(`Unknown locator method: ${s.method}`);
    }
}


async function askForXPath(dom: DomNode[], instruction: string, system: string): Promise<string | null> {
    const prompt = `
Given this DOM (truncated JSON):
${JSON.stringify(dom.slice(0, 200), null, 2)}

Instruction:
"${instruction}"

Return exactly one valid XPath expression on one line. No explanation.
`.trim();

    let raw = "";
    try {
        raw = await askLLM({
            prompt,
            system,
            stream: !!process.env.DEBUG,
            onToken: t => { if (LOG_LLM) log.debug("LLM>", { token: t }); }
        });
    } catch (e) {
        log.warn("LLM XPath call failed", { error: String(e) });
        return null;
    }

    const m = raw.match(/\/\/[a-zA-Z0-9_\-@=\[\]'"\s()]+/);
    return m ? m[0].trim() : null;
}

function cssEscape(value: string): string {
    // minimal escape for quotes and backslashes
    return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

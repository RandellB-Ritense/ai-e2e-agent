import 'dotenv/config';
import { askLLM } from "../llm/llmClient.js";
import { notNull, toAction } from "./helpers/typeGuards.js";
import { createLogger } from "./helpers/logger.js";
import { trimText, redact } from "./helpers/inspect.js";

export type Step =
    | { action: "goto";  target: string }
    | { action: "click"; target: string }
    | { action: "verify"; target: string }
    | { action: "fill";  target: string; value: string };

const log = createLogger("parser");
const LOG_LLM = process.env.LOG_LLM === "1";

export async function parseInstruction(planText: string): Promise<Step[]> {
    log.info("received plan text");
    log.debug(trimText(planText));

    const tRules = log.time("rules");
    const ruleSteps = parseByRules(planText);
    tRules({ count: ruleSteps.length });
    log.debug("rule-based steps", { steps: ruleSteps });

    // If rules already yielded more than just a goto, use them
    const hasNonGoto = ruleSteps.some(s => s.action !== "goto");
    if (hasNonGoto) {
        log.info("using rule-based steps (non-goto present)");
        return ruleSteps;
    }

    // LLM fallback
    log.info("rules thin; asking LLM to enrich plan");
    const prompt = buildPlanPrompt(planText);
    if (LOG_LLM) log.debug("LLM prompt", { prompt: trimText(redact(prompt), Number(process.env.LOG_PROMPT_CHARS || 1200)) });

    let raw = "";
    try {
        const tLLM = log.time("llm");
        raw = await askLLM({
            prompt,
            system: PLAN_SYSTEM,
            stream: !!process.env.DEBUG,
            onToken: t => LOG_LLM && log.debug(`LLM> ${t}`)
        });
        tLLM();
    } catch (e) {
        log.warn(`LLM call failed: ${e instanceof Error ? e.message : String(e)}`);
        return ruleSteps;
    }

    if (LOG_LLM) log.debug("LLM raw output", { raw: trimText(redact(raw)) });

    const json = extractFirstJsonArray(raw);
    if (!json) {
        log.warn("no JSON array found in LLM output; returning rule steps");
        return ruleSteps;
    }
    log.debug("extracted JSON", { json: trimText(json, 1200) });

    let steps: any[] = [];
    try {
        steps = JSON.parse(json);
    } catch {
        log.warn("JSON.parse failed; returning rule steps");
        return ruleSteps;
    }
    if (!Array.isArray(steps)) {
        log.warn("parsed JSON is not an array; returning rule steps");
        return ruleSteps;
    }

    // Normalize to Step[]
    const normalized = steps
        .map((s: any) => {
            const rawAction = String(s.action ?? "").toLowerCase();
            const action = toAction(rawAction); // must include "fill" in your typeGuards
            const target = String(s.target ?? s.field ?? s.label ?? "").trim();
            const value  = s.value != null ? String(s.value) : undefined;

            if (!action || !target) return null;
            if (action === "fill") {
                if (!value) return null; // require value for fill
                return { action, target, value } as Step;
            }
            return { action, target } as Step;
        })
        .filter(notNull);

    log.info("final normalized steps", { steps: normalized });
    return normalized.length ? (normalized as Step[]) : ruleSteps;
}

/** Simple deterministic parser for common phrasing. */
function parseByRules(text: string): Step[] {
    const steps: Step[] = [];
    const lines = text
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean);

    log.debug(`parseByRules: ${lines.length} non-empty lines`);

    // Primary GOTO: first absolute URL wins
    const urlMatch = text.match(/https?:\/\/[^\s)]+/i);
    if (urlMatch) {
        log.debug(`parseByRules: found URL -> ${urlMatch[0]}`);
        steps.push({ action: "goto", target: urlMatch[0] });
    } else {
        const gotoLine = lines.find(l => /^(-\s*)?(go to|navigate to)\b/i.test(l));
        if (gotoLine) {
            log.debug(`parseByRules: found goto line -> "${gotoLine}"`);
            const urlLike = gotoLine.match(/(https?:\/\/[^\s)]+|[a-z0-9.-]+\.[a-z]{2,})/i)?.[0];
            if (urlLike) {
                const target = urlLike.startsWith("http") ? urlLike : `https://${urlLike}`;
                steps.push({ action: "goto", target });
            } else if (process.env.BASE_URL) {
                log.debug("parseByRules: no explicit URL; using BASE_URL");
                steps.push({ action: "goto", target: process.env.BASE_URL });
            }
        }
    }

    for (const line of lines) {
        // FILL (type/enter/fill … into/in/on …) OR (fill <field> with <value>)
        const fillMatch =
            line.match(/^(?:-\s*)?(?:type|enter|fill)\s+["'“”‘’]?(.+?)["'“”‘’]?\s+(?:into|in|on)\s+(.+)$/i) ||
            line.match(/^(?:-\s*)?fill\s+(.+?)\s+with\s+["'“”‘’]?(.+?)["'“”‘’]?$/i);
        if (fillMatch) {
            const v1 = fillMatch[1]?.trim();
            const v2 = fillMatch[2]?.trim();
            // normalize so target = field label, value = what to type
            const [value, target] = /fill\s+.+\s+with\s+/i.test(fillMatch[0])
                ? [v2, v1]
                : [v1, v2];

            if (target && value) {
                const cleanTarget = sanitizeLabel(target);
                steps.push({ action: "fill", target: cleanTarget, value });
                log.debug(`parseByRules: FILL -> "${cleanTarget}" = "${value}"`);
            }
            continue;
        }

        // CLICK
        if (/^\s*(-\s*)?(click|press|tap)\b/i.test(line)) {
            const label = extractAfter(line, /(click|press|tap)\b/i);
            if (label) {
                const target = sanitizeLabel(label);
                log.debug(`parseByRules: CLICK -> "${target}"`);
                steps.push({ action: "click", target });
            }
            continue;
        }

        // VERIFY
        if (/^\s*(-\s*)?(verify|assert|check)\b/i.test(line)) {
            const what = extractAfter(line, /(verify|assert|check)\b/i) || "page is loaded";
            const target = sanitizeLabel(what);
            log.debug(`parseByRules: VERIFY -> "${target}"`);
            steps.push({ action: "verify", target });
            continue;
        }

        // Secondary GOTO: "go to ..." without explicit scheme
        if (/^\s*(-\s*)?(go to|navigate to)\b/i.test(line) && !/https?:\/\//i.test(line)) {
            const base = process.env.BASE_URL;
            if (base) {
                log.debug("parseByRules: secondary GOTO using BASE_URL");
                steps.push({ action: "goto", target: base });
            }
        }
    }

    log.debug(`parseByRules: produced ${steps.length} steps`);
    return dedupe(steps);
}

function extractAfter(line: string, regex: RegExp): string {
    const idx = line.search(regex);
    if (idx === -1) return "";
    return line.slice(idx + line.match(regex)![0].length).replace(/^[:\s-]+/, "").trim();
}

function sanitizeLabel(s: string): string {
    return s.replace(/^(the|a|an)\s+/i, "").trim().replace(/\.$/, "");
}

function dedupe(steps: Step[]): Step[] {
    const out: Step[] = [];
    for (const s of steps) {
        const prev = out[out.length - 1];
        if (prev && prev.action === s.action && prev.target === s.target) continue;
        out.push(s);
    }
    return out;
}

// --- LLM prompt ---

const PLAN_SYSTEM = `
You convert natural language E2E instructions into a JSON array of steps.
Allowed actions: "goto", "click", "verify", "fill".
- For "fill", include both "target" (field label/placeholder) and "value" (text to type).
Every step must include a non-empty "target".
Return JSON only (no prose).
`.trim();

function buildPlanPrompt(text: string): string {
    return `
Convert the following E2E plan into a JSON array of steps.

Plan:
"""
${text}
"""

Rules:
- Allowed actions: "goto", "click", "verify", "fill"
- For "fill", include both "target" (field label/placeholder) and "value"
- Each step must include a non-empty "target"
- Use absolute URLs if provided; otherwise do not invent URLs
- Return JSON only, no prose

Example:
[
  { "action": "goto",  "target": "https://example.com" },
  { "action": "fill",  "target": "Email",    "value": "john@doe.com" },
  { "action": "fill",  "target": "Password", "value": "hunter2" },
  { "action": "click", "target": "Sign in" },
  { "action": "verify","target": "Welcome" }
]
`.trim();
}

function extractFirstJsonArray(s: string): string | null {
    const m = s.match(/\[\s*{[\s\S]*?}\s*]/);
    return m ? m[0] : null;
}

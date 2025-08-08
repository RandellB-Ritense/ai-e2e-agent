import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Page, Locator } from "playwright";
import { createLogger } from "./helpers/logger.js";

const log = createLogger("selector-pack");

/* ---------------- Types ---------------- */

export type SelectorTemplate = {
    prio: number;
    selector: string;   // role=button[name=/submit/i], css=button.primary, xpath=//...
    desc?: string;
};

export type SelectorIntent = {
    id: string;
    synonyms: string[];
    templates: SelectorTemplate[];
};

export type SelectorPack = {
    version: number;
    intents: SelectorIntent[];
};

/* --------------- Loader/cache --------------- */

let PACK_CACHE: SelectorPack | null = null;

/**
 * Loads dist/data/selector-packs/core.json at runtime (works after build).
 * Make sure the JSON is copied to dist during build (see note below).
 */
export async function loadCorePack(): Promise<SelectorPack> {
    if (PACK_CACHE) return PACK_CACHE;

    // Resolve to ../data/selector-packs/core.json relative to this file (in dist)
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    // dist/core/selectorPack.js -> dist/data/selector-packs/core.json
    const packPath = path.resolve(__dirname, "../data/selector-packs/core.json");

    const raw = fs.readFileSync(packPath, "utf8");
    const json = JSON.parse(raw) as SelectorPack;

    for (const intent of json.intents) {
        intent.templates.sort((a, b) => b.prio - a.prio);
    }

    PACK_CACHE = json;
    log.info("loaded core selector pack", { intents: json.intents.length });
    return json;
}

/* --------------- Resolver --------------- */

export async function resolveByPack(page: Page, instruction: string): Promise<Locator | null> {
    const pack = await loadCorePack();
    const norm = normalize(instruction);

    // Score intents by synonym hits (simple, fast)
    const ranked = pack.intents
        .map((intent) => ({
            intent,
            score: (intent.synonyms || []).reduce((acc, syn0) => {
                const syn = normalize(syn0);
                if (!syn) return acc;
                return norm.includes(syn) ? acc + Math.min(syn.length, 20) : acc;
            }, 0),
        }))
        .filter(e => e.score > 0)
        .sort((a, b) => b.score - a.score);

    if (!ranked.length) {
        log.debug("no intent matched", { instruction });
        return null;
    }

    for (const { intent, score } of ranked) {
        log.debug("trying intent", { intent: intent.id, score, templates: intent.templates.length });

        for (const t of intent.templates) {
            try {
                const loc = materialize(page, t.selector);
                const count = await loc.count().catch(() => 0);
                log.debug("template result", { intent: intent.id, desc: t.desc, prio: t.prio, count });
                if (count > 0) {
                    log.info("matched via selector pack", { intent: intent.id, desc: t.desc, prio: t.prio });
                    return loc.first();
                }
            } catch (e) {
                log.debug("template error", { intent: intent.id, desc: t.desc, error: String(e) });
            }
        }
    }

    return null;
}

/* --------------- Materialization --------------- */

function materialize(page: Page, selector: string): Locator {
    // Supports:
    // - role=button[name=/submit/i]
    // - css=button.primary
    // - xpath=//div[@role='dialog']
    // - label=/email/i
    // - placeholder="Search"
    // - testid=search-box
    // - id=foo
    // - name=bar
    // - text=/accept all/i
    const [prefix, restRaw] = selector.split("=", 2);
    if (!restRaw) throw new Error(`Bad template selector: ${selector}`);
    const kind = prefix.trim().toLowerCase();
    const rest = restRaw.trim();

    switch (kind) {
        case "css":
            return page.locator(rest);

        case "xpath":
            return page.locator(`xpath=${rest}`);

        case "id":
            return page.locator(`#${cssEscape(stripQuotes(rest))}`);

        case "name":
            return page.locator(`[name="${cssEscape(stripQuotes(rest))}"]`);

        case "testid":
            return page.locator(`[data-testid="${cssEscape(stripQuotes(rest))}"]`);

        case "text":
            return page.getByText(parseMaybeRegex(rest), { exact: false });

        case "label":
            return page.getByLabel(parseMaybeRegex(rest));

        case "placeholder":
            return page.getByPlaceholder(parseMaybeRegex(rest));

        case "role": {
            // role=button[name=/search/i]
            const roleMatch = rest.match(/^([a-zA-Z-]+)\s*(?:\[\s*name\s*=\s*(.+?)\s*\])?$/);
            if (!roleMatch) throw new Error(`Bad role selector: ${selector}`);
            const role = roleMatch[1] as any;
            const nameExpr = roleMatch[2] ? parseMaybeRegex(roleMatch[2]) : undefined;
            return nameExpr ? (page as any).getByRole(role, { name: nameExpr }) : (page as any).getByRole(role);
        }

        default:
            throw new Error(`Unknown selector kind: ${kind}`);
    }
}

/* --------------- Utils --------------- */

function parseMaybeRegex(v: string): string | RegExp {
    const s = stripQuotes(v);
    const m = s.match(/^\/(.+)\/([a-z]*)$/i);
    if (m) {
        try { return new RegExp(m[1], m[2]); } catch { /* fall through */ }
    }
    return s;
}

function stripQuotes(s: string): string {
    return s.replace(/^['"`]/, "").replace(/['"`]$/, "");
}

function cssEscape(value: string): string {
    return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function normalize(s: string): string {
    return s.toLowerCase().normalize("NFKC").replace(/\s+/g, " ").trim();
}

const MAX_PROMPT = Number(process.env.LOG_PROMPT_CHARS || 1200);
const MAX_DOM    = Number(process.env.LOG_DOM_CHARS || 2000);
const MAX_RAW    = Number(process.env.LOG_RAW_CHARS || 1200);

export function trimText(s: string, max = MAX_RAW): string {
    if (!s) return s;
    return s.length <= max ? s : s.slice(0, max) + ` …[+${s.length - max} chars]`;
}

export function trimJson(obj: unknown, max = MAX_DOM): string {
    let s = "";
    try { s = JSON.stringify(obj, null, 2); } catch { s = String(obj); }
    return trimText(s, max);
}

// redaction helper for obvious secrets
export function redact(s: string): string {
    if (!s) return s;
    return s
        .replace(/sk-[a-z0-9]{10,}/gi, "sk-***redacted***")
        .replace(/bearer\s+[a-z0-9._-]{10,}/gi, "Bearer ***redacted***");
}

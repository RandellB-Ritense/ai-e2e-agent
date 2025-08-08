// src/core/helpers/logger.ts
export type Level = "debug" | "info" | "warn" | "error" | "silent";
const LEVELS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

const CURRENT: Level =
    (process.env.LOG_LEVEL as Level) ||
    (process.env.DEBUG ? "debug" : "info");

const JSON_MODE = String(process.env.LOG_JSON || "").toLowerCase() === "true";

function ts() { return new Date().toISOString(); }

function line(level: Level, ns: string, msg: string, extra?: Record<string, unknown>) {
    if (LEVELS[level] < LEVELS[CURRENT]) return;
    if (JSON_MODE) {
        // structured log
        // eslint-disable-next-line no-console
        console.log(JSON.stringify({ t: ts(), level, ns, msg, ...extra }));
    } else {
        const p =
            level === "debug" ? "[DBG]" :
                level === "info"  ? "[INF]" :
                    level === "warn"  ? "[WRN]" :
                        level === "error" ? "[ERR]" : "";
        // eslint-disable-next-line no-console
        console.log(`${ts()} ${p} ${ns} ${msg}`, extra ? extra : "");
    }
}

export function createLogger(ns: string) {
    const log = {
        level: CURRENT,
        debug: (msg: string, extra?: Record<string, unknown>) => line("debug", ns, msg, extra),
        info:  (msg: string, extra?: Record<string, unknown>) => line("info",  ns, msg, extra),
        warn:  (msg: string, extra?: Record<string, unknown>) => line("warn",  ns, msg, extra),
        error: (msg: string, extra?: Record<string, unknown>) => line("error", ns, msg, extra),
        // simple timer helper
        time<T>(label: string) {
            const start = performance.now();
            return (extra?: Record<string, unknown>) => {
                const ms = +(performance.now() - start).toFixed(1);
                line("debug", ns, `${label} ${ms}ms`, extra);
                return ms;
            };
        }
    };
    return log;
}

// default/global logger (backwards compatible)
export const log = createLogger("app");

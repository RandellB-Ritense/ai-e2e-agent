export type Action = "goto" | "click" | "verify" | "fill";

export function toAction(a: string): Action | null {
    switch (a) {
        case "goto":
        case "click":
        case "verify":
        case "fill":
            return a;
        default:
            return null;
    }
}

export function notNull<T>(v: T | null | undefined): v is T {
    return v != null;
}

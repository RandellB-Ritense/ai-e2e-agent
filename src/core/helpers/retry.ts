export async function runWithRetry<T>(
    fn: (attempt: number) => Promise<T>,
    maxRetries: number,
    onError?: (err: unknown, attempt: number) => Promise<void> | void
): Promise<T> {
    let lastErr: unknown;
    const attempts = 1 + Math.max(0, maxRetries);
    for (let attempt = 1; attempt <= attempts; attempt++) {
        try {
            return await fn(attempt);
        } catch (err) {
            lastErr = err;
            if (onError) await onError(err, attempt);
            if (attempt === attempts) break; // exhausted
        }
    }
    throw lastErr;
}

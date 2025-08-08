export async function sleep(ms: number) {
    if (ms > 0) await new Promise(r => setTimeout(r, ms));
}

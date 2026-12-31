/**
 * Maps the items with at most `limit` calls in flight, results in the input order.
 * After a failure no new call starts and the error is thrown; calls already running finish unawaited.
 */
export async function mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    const results = new Array<R>(items.length);
    let next = 0;
    let failed = false;

    const worker = async () => {
        while (!failed && next < items.length) {
            const index = next++;

            try {
                results[index] = await fn(items[index]!, index);
            } catch (error) {
                failed = true;
                throw error;
            }
        }
    };

    await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, worker));

    return results;
}

/**
 * A pool of `slots` shared by every caller: `run(fn)` waits for a free slot, first come first served, and frees it
 * when fn settles. Across the jobs of a process, unlike mapWithConcurrency which limits one call.
 */
export function createLimiter(slots: number) {
    let free = Math.max(1, slots);
    const waiting: (() => void)[] = [];

    return async function run<T>(fn: () => Promise<T>): Promise<T> {
        if (free > 0) {
            free--;
        } else {
            // Handed the slot of the caller that ends: free stays the same.
            await new Promise<void>((resolve) => waiting.push(resolve));
        }

        try {
            return await fn();
        } finally {
            const next = waiting.shift();

            if (next) {
                next();
            } else {
                free++;
            }
        }
    };
}

/**
 * Runs the calls of one stage at a time (an OCR, a description, an embedding: each its own model on a shared GPU),
 * at most `parallel` at once. A stage keeps the turn while it has callers, up to `batch` calls when another stage
 * waits; then the turn goes, once its calls have ended, to the stage with the most callers. The models are then
 * loaded once per batch, not once per page.
 */
export function createStageGate(parallel: number, batch: number) {
    const queues = new Map<string, (() => void)[]>();
    let current: string | undefined;
    let running = 0;
    let served = 0;

    const waiting = (stage: string) => queues.get(stage)?.length ?? 0;
    const othersWait = () => [...queues.keys()].some((stage) => stage !== current && waiting(stage) > 0);

    function pump() {
        if (running === 0 && (current === undefined || waiting(current) === 0 || (served >= batch && othersWait()))) {
            const next = [...queues.keys()].filter((stage) => waiting(stage) > 0).sort((a, b) => waiting(b) - waiting(a))
                .find((stage) => stage !== current || !othersWait());
            if (next !== undefined && next !== current) {
                current = next;
                served = 0;
            }
        }
        while (current !== undefined && waiting(current) > 0 && running < Math.max(1, parallel) && !(served >= batch && othersWait())) {
            running++;
            served++;
            queues.get(current)!.shift()!();
        }
    }

    return async function run<T>(stage: string, fn: () => Promise<T>): Promise<T> {
        await new Promise<void>((resolve) => {
            (queues.get(stage) ?? queues.set(stage, []).get(stage)!).push(resolve);
            pump();
        });
        try {
            return await fn();
        } finally {
            running--;
            pump();
        }
    };
}

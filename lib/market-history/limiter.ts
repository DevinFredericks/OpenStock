// Request pacing and retries for history providers. The clock and sleep are injectable so tests run instantly.

import type { FetchFailure, ProviderResult } from '@/lib/market-history/types';

export type Clock = { now: () => number; sleep: (ms: number) => Promise<void> };
export const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

// Spaces requests at least `minIntervalMs` apart and allows at most `maxInWindow` per `windowMs` (a sliding
// window). Calls queue in order; each waits for its slot.
export class Pacer {
    private last = -Infinity;
    private recent: number[] = [];
    private chain: Promise<void> = Promise.resolve();
    // Set by a provider's 429: no request before this time
    private blockedUntil = 0;

    constructor(private opts: { minIntervalMs: number; maxInWindow?: number; windowMs?: number }, private clock: Clock = realClock) {}

    block(untilMs: number) {
        this.blockedUntil = Math.max(this.blockedUntil, untilMs);
    }

    slot(): Promise<void> {
        const next = this.chain.then(async () => {
            for (;;) {
                const now = this.clock.now();
                const { maxInWindow, windowMs } = this.opts;
                if (maxInWindow && windowMs) this.recent = this.recent.filter((t) => t > now - windowMs);
                const waits = [
                    this.last + this.opts.minIntervalMs - now,
                    this.blockedUntil - now,
                    maxInWindow && windowMs && this.recent.length >= maxInWindow ? this.recent[0] + windowMs - now : 0,
                ];
                const wait = Math.max(0, ...waits);
                if (wait <= 0) break;
                await this.clock.sleep(wait);
            }
            this.last = this.clock.now();
            this.recent.push(this.last);
        });
        this.chain = next.catch(() => undefined);
        return next;
    }
}

const RETRYABLE: FetchFailure['kind'][] = ['rate_limited', 'unavailable'];

// Runs `attempt` through the pacer, retrying temporary failures with exponential backoff (base, x2, x4, ...),
// honouring a provider's Retry-After. Permanent failures (not found, mismatch, bad data, unsupported) return at
// once: retrying cannot fix them.
export async function withRetry(
    attempt: () => Promise<ProviderResult>,
    pacer: Pacer,
    opts: { retries?: number; baseDelayMs?: number; maxDelayMs?: number } = {},
    clock: Clock = realClock,
): Promise<ProviderResult & { attempts: number }> {
    const retries = opts.retries ?? 3;
    const base = opts.baseDelayMs ?? 1000;
    const cap = opts.maxDelayMs ?? 30_000;
    let last: ProviderResult | null = null;
    for (let i = 0; i <= retries; i++) {
        await pacer.slot();
        last = await attempt();
        if (last.ok || !RETRYABLE.includes(last.error.kind)) return { ...last, attempts: i + 1 };
        if (i === retries) break;
        const backoff = Math.min(cap, base * 2 ** i);
        const wait = Math.max(backoff, last.error.retryAfterMs ?? 0);
        if (last.error.kind === 'rate_limited') pacer.block(clock.now() + wait);
        else await clock.sleep(wait);
    }
    return { ...last!, attempts: retries + 1 };
}

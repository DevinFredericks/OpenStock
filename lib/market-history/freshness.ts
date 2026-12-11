// When a cached daily series needs refreshing, and how fresh it is. Pure (the clock is passed in).

import { isSessionInProgress, lastCompletedSession, marketPhase, type ExchangeCalendar } from '@/lib/market-history/calendar';
import type { Bar, PriceHistory } from '@/lib/market-history/types';

export type CachedSeries = {
    provider: PriceHistory['provider'];
    providerSymbol: string;
    currency: string | null;
    exchangeTz: string | null;
    bars: Bar[];
    splits: PriceHistory['splits'];
    dividends: PriceHistory['dividends'];
    fetchedAt: Date | null;
    fullFetchedAt: Date | null;
    lastAttemptAt: Date | null;
    lastError: string | null;
    demo: boolean;
};

export type RefreshPolicy = {
    intradayTtlMs: number; // while the exchange is open: refresh this often (the latest bar moves)
    closedTtlMs: number; // when the latest completed session is already stored
    retryAfterFailureMs: number; // do not hammer a provider that just failed
    fullRefreshMs: number; // refetch the whole series this often regardless (catches silent re-adjustments)
};

export const DEFAULT_POLICY: RefreshPolicy = {
    intradayTtlMs: 15 * 60_000,
    closedTtlMs: 12 * 3600_000,
    retryAfterFailureMs: 5 * 60_000,
    fullRefreshMs: 7 * 24 * 3600_000,
};

export type RefreshDecision = { fetch: false } | { fetch: true; range: 'full' | 'recent'; reason: string };

export function planRefresh(s: CachedSeries | null, cal: ExchangeCalendar | null, now: Date, policy = DEFAULT_POLICY, force = false): RefreshDecision {
    if (!s || !s.bars.length) return { fetch: true, range: 'full', reason: 'not cached' };
    const age = s.fetchedAt ? now.getTime() - s.fetchedAt.getTime() : Infinity;
    const fullAge = s.fullFetchedAt ? now.getTime() - s.fullFetchedAt.getTime() : Infinity;
    const range = fullAge > policy.fullRefreshMs ? 'full' : 'recent';
    if (force) return { fetch: true, range, reason: 'requested' };
    if (s.lastError && s.lastAttemptAt && now.getTime() - s.lastAttemptAt.getTime() < policy.retryAfterFailureMs) return { fetch: false };
    if (fullAge > policy.fullRefreshMs) return { fetch: true, range: 'full', reason: 'weekly full refresh' };
    if (!cal) return age > policy.intradayTtlMs ? { fetch: true, range, reason: 'no exchange calendar: time-based refresh' } : { fetch: false };
    const lastStored = s.bars[s.bars.length - 1].d;
    const expected = lastCompletedSession(cal, now);
    const phase = marketPhase(cal, now).phase;
    if (lastStored < expected && age > policy.intradayTtlMs / 3) return { fetch: true, range, reason: `latest stored bar ${lastStored}, expected ${expected}` };
    if (phase === 'open' && age > policy.intradayTtlMs) return { fetch: true, range, reason: 'session open: refreshing the latest bar' };
    if (age > policy.closedTtlMs) return { fetch: true, range, reason: 'cache older than the closed-market TTL' };
    return { fetch: false };
}

// The cached series as the analysis engine sees it: completed bars, today's forming bar apart, and a status.
export function toPriceHistory(s: CachedSeries | null, cal: ExchangeCalendar | null, now: Date, error: string | null = null): PriceHistory | null {
    if (!s) return null;
    const bars = [...s.bars];
    let partial: Bar | null = null;
    if (cal && bars.length && isSessionInProgress(cal, bars[bars.length - 1].d, now)) partial = bars.pop()!;
    const lastBarDate = bars.length ? bars[bars.length - 1].d : null;
    const expectedLastDate = cal ? lastCompletedSession(cal, now) : null;
    let status: PriceHistory['status'];
    if (!bars.length) status = 'unavailable';
    else if (expectedLastDate) status = lastBarDate! >= expectedLastDate ? 'fresh' : 'stale';
    else status = s.fetchedAt && now.getTime() - s.fetchedAt.getTime() < 36 * 3600_000 ? 'fresh' : 'stale';
    return {
        provider: s.provider,
        providerSymbol: s.providerSymbol,
        currency: s.currency,
        exchangeTz: s.exchangeTz,
        adjustment: 'split',
        bars,
        partial,
        splits: s.splits,
        dividends: s.dividends,
        fetchedAt: s.fetchedAt ? s.fetchedAt.toISOString() : null,
        lastBarDate,
        expectedLastDate,
        status,
        error: error ?? s.lastError,
        demo: s.demo,
    };
}

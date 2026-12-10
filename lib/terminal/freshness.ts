// Classifies how fresh a price is. Pure: `now` is passed in so tests and the server render agree.

import type { DataStatus, PriceSource } from '@/lib/terminal/types';

// A feed is "realtime" only if its own last trade is this recent and the feed is not delayed by design.
export const REALTIME_MAX_AGE_MS = 15 * 60 * 1000;
// Market data older than this is stale: covers a weekend plus a holiday (Fri close to Tue open is ~90 h).
export const MARKET_STALE_AFTER_MS = 4 * 24 * 60 * 60 * 1000;
// A manual mark is typed in by hand, so it is trusted for a week.
export const MANUAL_STALE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

export function classifyPrice(args: {
    price: number | null | undefined;
    asOf: Date | string | number | null | undefined;
    source: PriceSource;
    now: Date;
    // True when the feed itself is delayed (hourly cache, Yahoo) even if the last trade was seconds ago.
    feedDelayed: boolean;
}): DataStatus {
    const { price, asOf, source, now, feedDelayed } = args;
    if (source === 'none' || typeof price !== 'number' || !Number.isFinite(price) || price <= 0) return 'unavailable';
    if (asOf === null || asOf === undefined) return 'stale'; // a price with no time can't be trusted as current
    const t = new Date(asOf).getTime();
    if (!Number.isFinite(t)) return 'stale';
    const age = now.getTime() - t;
    const staleAfter = source === 'manual' ? MANUAL_STALE_AFTER_MS : MARKET_STALE_AFTER_MS;
    if (age > staleAfter) return 'stale';
    if (source === 'manual' || feedDelayed) return 'delayed';
    return age <= REALTIME_MAX_AGE_MS ? 'realtime' : 'delayed';
}

export const DATA_STATUS_LABELS: Record<DataStatus, string> = {
    realtime: 'Real-time',
    delayed: 'Delayed',
    stale: 'Stale',
    unavailable: 'Unavailable',
};

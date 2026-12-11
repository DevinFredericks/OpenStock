// Cached daily history: read from MongoDB, refresh from the provider when due, never lose the last good series.
// Server only. A failed refresh keeps the stored bars and records the error; nothing is filled in or substituted.

import { connectToDatabase } from '@/database/mongoose';
import { priceSeriesModel, type IPriceSeries } from '@/database/models/price-series.model';
import type { ExchangeCalendar } from '@/lib/market-history/calendar';
import { DEFAULT_POLICY, planRefresh, toPriceHistory, type CachedSeries, type RefreshPolicy } from '@/lib/market-history/freshness';
import { fetchIbkrHistory } from '@/lib/market-history/ibkr';
import { Pacer, withRetry } from '@/lib/market-history/limiter';
import { mergeRecent, trimBars } from '@/lib/market-history/merge';
import type { HistoryTarget } from '@/lib/market-history/resolve';
import type { HistoryFetch, HistoryRange, PriceHistory, ProviderResult } from '@/lib/market-history/types';
import { checkListing, fetchYahooHistory } from '@/lib/market-history/yahoo';

// Yahoo publishes no limit; stay polite: at most ~2.5 requests a second and 60 a minute from this server.
// IBKR is paced by the service itself (about 50 per 10 minutes); this only spaces calls.
const pacers = { yahoo: new Pacer({ minIntervalMs: 400, maxInWindow: 60, windowMs: 60_000 }), ibkr: new Pacer({ minIntervalMs: 2100 }) };

// One refresh per series at a time, however many screens ask for it at once.
const inFlight = new Map<string, Promise<PriceHistory>>();

const keyOf = (t: Extract<HistoryTarget, { ok: true }>) => `${t.provider}:${t.providerSymbol}`;

const toCached = (d: IPriceSeries | null): CachedSeries | null => d && {
    provider: d.provider,
    providerSymbol: d.providerSymbol,
    currency: d.currency ?? null,
    exchangeTz: d.exchangeTz ?? null,
    bars: d.bars ?? [],
    splits: d.splits ?? [],
    dividends: d.dividends ?? [],
    fetchedAt: d.fetchedAt ?? null,
    fullFetchedAt: d.fullFetchedAt ?? null,
    lastAttemptAt: d.lastAttemptAt ?? null,
    lastError: d.lastError ?? null,
    demo: !!d.demo,
};

async function fetchFrom(t: Extract<HistoryTarget, { ok: true }>, range: HistoryRange): Promise<ProviderResult> {
    if (t.provider === 'yahoo') {
        const r = await withRetry(() => fetchYahooHistory(t.providerSymbol, range), pacers.yahoo);
        if (!r.ok) return r;
        const mismatch = checkListing(r.data, { symbol: t.providerSymbol, currency: t.expectedCurrency });
        return mismatch ? { ok: false, error: mismatch } : r;
    }
    return withRetry(() => fetchIbkrHistory(t.conid, range, t.expectedCurrency), pacers.ibkr, { retries: 1, baseDelayMs: 5000 });
}

export type HistoryOptions = { force?: boolean; policy?: RefreshPolicy; now?: Date; cacheOnly?: boolean };

// The history for a resolved target. Refreshes when the policy says so; on failure returns what is stored, with
// the error, and status 'stale' or 'unavailable'.
export async function getHistory(t: Extract<HistoryTarget, { ok: true }>, cal: ExchangeCalendar | null, opts: HistoryOptions = {}): Promise<PriceHistory> {
    const key = keyOf(t);
    const running = inFlight.get(key);
    if (running) return running;
    const p = refresh(t, cal, opts).finally(() => inFlight.delete(key));
    inFlight.set(key, p);
    return p;
}

async function refresh(t: Extract<HistoryTarget, { ok: true }>, cal: ExchangeCalendar | null, opts: HistoryOptions): Promise<PriceHistory> {
    const now = opts.now ?? new Date();
    const db = await connectToDatabase();
    const Series = priceSeriesModel(db);
    const key = keyOf(t);
    const doc = await Series.findOne({ key }).lean<IPriceSeries>();
    const cached = toCached(doc);
    const decision = opts.cacheOnly ? { fetch: false as const } : planRefresh(cached, cal, now, opts.policy ?? DEFAULT_POLICY, opts.force);
    if (!decision.fetch) return toPriceHistory(cached, cal, now) ?? emptyHistory(t, cal, now, 'Not cached yet');

    let result = await fetchFrom(t, decision.range);
    let bars: HistoryFetch['bars'] | null = null;
    let update: IPriceSeries['lastUpdate'] | undefined;
    if (result.ok && decision.range === 'recent' && cached) {
        const m = mergeRecent(cached.bars, result.data.bars, result.data.splits);
        if (m.action === 'merged') {
            bars = m.bars;
            update = { kind: 'recent', added: m.added, revised: m.revised };
        } else {
            const reason = m.reason;
            result = await fetchFrom(t, 'full');
            if (result.ok) update = { kind: 'full', added: result.data.bars.length, revised: 0, reason };
        }
    }
    if (!result.ok) {
        const message = result.error.message;
        await Series.updateOne({ key }, { $set: { lastAttemptAt: now, lastError: message }, $setOnInsert: { provider: t.provider, providerSymbol: t.providerSymbol, adjustment: 'split' } }, { upsert: true });
        const after = cached ? { ...cached, lastError: message, lastAttemptAt: now } : null;
        return toPriceHistory(after, cal, now, message) ?? emptyHistory(t, cal, now, message);
    }
    const data = result.data;
    bars = trimBars(bars ?? data.bars);
    update ??= { kind: decision.range === 'full' || !cached ? 'full' : 'recent', added: data.bars.length, revised: 0 };
    const set: Partial<IPriceSeries> = {
        provider: t.provider,
        providerSymbol: t.providerSymbol,
        currency: data.currency ?? undefined,
        exchangeName: data.exchangeName ?? undefined,
        exchangeTz: data.exchangeTz ?? undefined,
        instrumentType: data.instrumentType ?? undefined,
        adjustment: 'split',
        bars,
        splits: mergeEvents(cached?.splits ?? [], data.splits),
        dividends: mergeEvents(cached?.dividends ?? [], data.dividends),
        firstDate: bars[0]?.d,
        lastDate: bars[bars.length - 1]?.d,
        lastPrice: data.lastPrice ?? undefined,
        lastPriceAt: data.lastPriceAt ? new Date(data.lastPriceAt) : undefined,
        demo: !!data.demo,
        fetchedAt: now,
        lastAttemptAt: now,
        lastUpdate: update,
        ...(update.kind === 'full' ? { fullFetchedAt: now } : {}),
    };
    await Series.updateOne({ key }, { $set: set, $unset: { lastError: 1 } }, { upsert: true });
    return toPriceHistory({ ...(cached ?? ({} as CachedSeries)), ...toCached({ ...set, lastError: undefined } as IPriceSeries)! }, cal, now)!;
}

function mergeEvents<T extends { d: string }>(a: T[], b: T[]): T[] {
    const m = new Map<string, T>();
    for (const e of [...a, ...b]) m.set(`${e.d}:${JSON.stringify(e)}`, e);
    return [...m.values()].sort((x, y) => (x.d < y.d ? -1 : 1));
}

function emptyHistory(t: Extract<HistoryTarget, { ok: true }>, cal: ExchangeCalendar | null, now: Date, error: string): PriceHistory {
    return toPriceHistory({
        provider: t.provider, providerSymbol: t.providerSymbol, currency: null, exchangeTz: null, bars: [], splits: [], dividends: [],
        fetchedAt: null, fullFetchedAt: null, lastAttemptAt: now, lastError: error, demo: false,
    }, cal, now, error)!;
}

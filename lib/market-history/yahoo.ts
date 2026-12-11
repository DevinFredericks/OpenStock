// Yahoo Finance daily history from the v8 chart endpoint (the one OpenStock already uses for quotes and SMA alerts).
// Free and keyless, but unofficial: no published rate limit or terms for automated use, so requests are paced and
// cached (see limiter.ts, store.server.ts). Parsing is pure and tested; the fetch is a thin wrapper.

import { zoned } from '@/lib/market-history/calendar';
import type { Bar, DividendEvent, FetchFailure, HistoryFetch, HistoryRange, ProviderResult, SplitEvent } from '@/lib/market-history/types';

type ChartJson = {
    chart?: {
        error?: { code?: string; description?: string } | null;
        result?: Array<{
            meta?: {
                currency?: string; symbol?: string; exchangeName?: string; fullExchangeName?: string; instrumentType?: string;
                exchangeTimezoneName?: string; regularMarketPrice?: number; regularMarketTime?: number;
            };
            timestamp?: number[];
            events?: {
                dividends?: Record<string, { amount?: number; date?: number }>;
                splits?: Record<string, { date?: number; numerator?: number; denominator?: number }>;
            };
            indicators?: {
                quote?: Array<{ open?: (number | null)[]; high?: (number | null)[]; low?: (number | null)[]; close?: (number | null)[]; volume?: (number | null)[] }>;
                adjclose?: Array<{ adjclose?: (number | null)[] }>;
            };
        }> | null;
    };
};

const finitePos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

// Bars from a chart response. Rows with any missing or non-positive OHLC value are dropped, never filled in.
// Dates are the exchange-local calendar date of the bar's timestamp. Duplicate dates keep the last row (Yahoo
// sometimes repeats today's bar).
export function parseYahooChart(json: unknown, requestedSymbol: string): ProviderResult {
    const chart = (json as ChartJson)?.chart;
    if (chart?.error) {
        const code = chart.error.code ?? '';
        return { ok: false, error: { kind: /not found/i.test(code) || /no data/i.test(chart.error.description ?? '') ? 'not_found' : 'unavailable', message: `Yahoo: ${chart.error.description || code || 'error'}` } };
    }
    const r = chart?.result?.[0];
    if (!r?.meta) return { ok: false, error: { kind: 'not_found', message: `Yahoo has no history for ${requestedSymbol}` } };
    const tz = r.meta.exchangeTimezoneName || 'UTC';
    const ts = r.timestamp ?? [];
    const q = r.indicators?.quote?.[0] ?? {};
    const adj = r.indicators?.adjclose?.[0]?.adjclose ?? [];
    const byDate = new Map<string, Bar>();
    for (let i = 0; i < ts.length; i++) {
        const o = q.open?.[i], h = q.high?.[i], l = q.low?.[i], c = q.close?.[i];
        if (!finitePos(o) || !finitePos(h) || !finitePos(l) || !finitePos(c)) continue;
        const v = q.volume?.[i];
        const a = adj[i];
        // A row whose high or low contradicts its open/close is a bad tick: dropped, not repaired
        if (h < Math.max(o, c, l) * 0.999 || l > Math.min(o, c, h) * 1.001) continue;
        const d = zoned(new Date(ts[i] * 1000), tz).date;
        byDate.set(d, {
            d, o, h, l, c,
            v: typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null,
            ...(finitePos(a) ? { ac: a } : {}),
        });
    }
    const bars = [...byDate.values()].sort((x, y) => (x.d < y.d ? -1 : 1));
    const splits: SplitEvent[] = Object.values(r.events?.splits ?? {})
        .filter((s) => typeof s.date === 'number' && finitePos(s.numerator) && finitePos(s.denominator))
        .map((s) => ({ d: zoned(new Date(s.date! * 1000), tz).date, ratio: s.numerator! / s.denominator! }))
        .sort((x, y) => (x.d < y.d ? -1 : 1));
    const dividends: DividendEvent[] = Object.values(r.events?.dividends ?? {})
        .filter((x) => typeof x.date === 'number' && finitePos(x.amount))
        .map((x) => ({ d: zoned(new Date(x.date! * 1000), tz).date, amount: x.amount! }))
        .sort((x, y) => (x.d < y.d ? -1 : 1));
    const data: HistoryFetch = {
        provider: 'yahoo',
        providerSymbol: (r.meta.symbol || requestedSymbol).toUpperCase(),
        // Exactly as sent: Yahoo marks minor units by case (GBp = pence), so upper-casing would turn pence into pounds
        currency: r.meta.currency || null,
        exchangeName: r.meta.exchangeName ?? r.meta.fullExchangeName ?? null,
        exchangeTz: r.meta.exchangeTimezoneName ?? null,
        instrumentType: r.meta.instrumentType ?? null,
        adjustment: 'split',
        bars,
        splits,
        dividends,
        lastPrice: finitePos(r.meta.regularMarketPrice) ? r.meta.regularMarketPrice : null,
        lastPriceAt: typeof r.meta.regularMarketTime === 'number' ? new Date(r.meta.regularMarketTime * 1000).toISOString() : null,
    };
    if (!bars.length) return { ok: false, error: { kind: 'not_found', message: `Yahoo returned no daily bars for ${requestedSymbol}` } };
    return { ok: true, data };
}

// Yahoo's minor units: London prices in pence (GBp), Johannesburg in cents (ZAc), Tel Aviv in agorot (ILA).
const MINOR_UNITS: Record<string, string> = { GBP: 'GBp', ZAR: 'ZAc', ILS: 'ILA' };

// The response must be the listing asked for: same symbol and the instrument's trading currency. Anything else is
// refused, so one instrument is never silently priced as another.
export function checkListing(data: HistoryFetch, expected: { symbol: string; currency: string | null }): FetchFailure | null {
    if (data.providerSymbol !== expected.symbol.toUpperCase()) {
        return { kind: 'mismatch', message: `Yahoo answered for ${data.providerSymbol}, not ${expected.symbol}` };
    }
    if (expected.currency && data.currency && data.currency !== expected.currency) {
        if (MINOR_UNITS[expected.currency] === data.currency) {
            return { kind: 'mismatch', message: `Yahoo quotes ${expected.symbol} in ${data.currency} (minor units of ${expected.currency}); not converted automatically` };
        }
        return { kind: 'mismatch', message: `Yahoo's ${expected.symbol} trades in ${data.currency}, but the instrument is in ${expected.currency}` };
    }
    return null;
}

export const yahooRangeParam = (range: HistoryRange) => (range === 'full' ? '2y' : '1mo');

export type HttpFetch = (url: string, init: RequestInit) => Promise<Response>;

// One request. Classifies failures so the caller can retry only what retrying can fix.
export async function fetchYahooHistory(symbol: string, range: HistoryRange, http: HttpFetch = fetch): Promise<ProviderResult> {
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?interval=1d&range=${yahooRangeParam(range)}&events=div%2Csplit&includeAdjustedClose=true`;
    let res: Response;
    try {
        res = await http(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, cache: 'no-store', signal: AbortSignal.timeout(10_000) });
    } catch (e) {
        return { ok: false, error: { kind: 'unavailable', message: `Yahoo unreachable: ${e instanceof Error ? e.name : 'error'}` } };
    }
    if (res.status === 429) {
        const after = Number(res.headers.get('retry-after'));
        return { ok: false, error: { kind: 'rate_limited', message: 'Yahoo rate limit (HTTP 429)', retryAfterMs: Number.isFinite(after) && after > 0 ? after * 1000 : undefined } };
    }
    if (res.status === 404) return { ok: false, error: { kind: 'not_found', message: `Yahoo has no symbol ${symbol}` } };
    if (!res.ok) return { ok: false, error: { kind: 'unavailable', message: `Yahoo HTTP ${res.status}` } };
    let json: unknown;
    try {
        json = await res.json();
    } catch {
        return { ok: false, error: { kind: 'bad_data', message: 'Yahoo sent a response that is not JSON' } };
    }
    return parseYahooChart(json, symbol);
}

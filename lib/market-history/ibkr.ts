// Daily history from Interactive Brokers through the local read-only service (`GET /history`): TRADES bars,
// split-adjusted, dividends not adjusted, regular trading hours. Paced by the service (about 50 requests per 10
// minutes, under IBKR's limit); a 429 carries Retry-After. Parsing is pure; the call goes through callService,
// which keeps the token server-side.

import type { Bar, HistoryFetch, HistoryRange, ProviderResult } from '@/lib/market-history/types';

type IbkrHistoryJson = {
    conid?: number; symbol?: string | null; localSymbol?: string | null; secType?: string | null; currency?: string | null;
    primaryExchange?: string | null; timeZoneId?: string | null; bars?: { d?: string; o?: number; h?: number; l?: number; c?: number; v?: number | null }[];
    source?: 'ibkr' | 'mock';
};

// IBKR's time zone ids are a mix of IANA names and its own ("US/Eastern", "MET", "JST").
const IB_TZ: Record<string, string> = {
    'US/Eastern': 'America/New_York', EST: 'America/New_York', EST5EDT: 'America/New_York', 'US/Central': 'America/Chicago',
    MET: 'Europe/Berlin', CET: 'Europe/Berlin', GB: 'Europe/London', 'Europe/London': 'Europe/London', JST: 'Asia/Tokyo',
    'Japan': 'Asia/Tokyo', 'Hongkong': 'Asia/Hong_Kong', 'Australia/NSW': 'Australia/Sydney',
};
const finitePos = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;

export function parseIbkrHistory(json: unknown, conid: number, expectedCurrency: string | null): ProviderResult {
    const j = json as IbkrHistoryJson | null;
    if (!j || j.conid !== conid || !Array.isArray(j.bars)) return { ok: false, error: { kind: 'bad_data', message: 'IBKR service sent an unexpected history response' } };
    if (expectedCurrency && j.currency && j.currency.toUpperCase() !== expectedCurrency) {
        return { ok: false, error: { kind: 'mismatch', message: `IBKR contract ${conid} trades in ${j.currency}, but the instrument is in ${expectedCurrency}` } };
    }
    const byDate = new Map<string, Bar>();
    for (const b of j.bars) {
        if (!b.d || !/^\d{4}-\d{2}-\d{2}$/.test(b.d) || !finitePos(b.o) || !finitePos(b.h) || !finitePos(b.l) || !finitePos(b.c)) continue;
        byDate.set(b.d, { d: b.d, o: b.o, h: b.h, l: b.l, c: b.c, v: typeof b.v === 'number' && b.v >= 0 ? b.v : null });
    }
    const bars = [...byDate.values()].sort((x, y) => (x.d < y.d ? -1 : 1));
    if (!bars.length) return { ok: false, error: { kind: 'not_found', message: `IBKR returned no daily bars for contract ${conid}` } };
    const last = bars[bars.length - 1];
    const data: HistoryFetch = {
        provider: 'ibkr',
        providerSymbol: `conid:${conid}`,
        currency: j.currency ? j.currency.toUpperCase() : null,
        exchangeName: j.primaryExchange ?? null,
        exchangeTz: j.timeZoneId ? IB_TZ[j.timeZoneId] ?? (j.timeZoneId.includes('/') ? j.timeZoneId : null) : null,
        instrumentType: j.secType ?? null,
        adjustment: 'split',
        bars,
        splits: [], // IBKR TRADES bars are already split-adjusted; split events are not reported
        dividends: [],
        lastPrice: last.c,
        lastPriceAt: null,
        demo: j.source === 'mock',
    };
    return { ok: true, data };
}

export async function fetchIbkrHistory(conid: number, range: HistoryRange, expectedCurrency: string | null): Promise<ProviderResult> {
    const { callService } = await import('@/lib/ibkr/client.server');
    const res = await callService<IbkrHistoryJson & { retryAfter?: number }>(`/history?conid=${conid}&years=${range === 'full' ? 2 : 1}`, { timeoutMs: 75_000 });
    if (!res.ok) {
        if (res.status === 429) return { ok: false, error: { kind: 'rate_limited', message: 'IBKR historical-data pacing (HTTP 429)', retryAfterMs: 10_000 } };
        if (res.status === 404) return { ok: false, error: { kind: 'not_found', message: res.error } };
        if (res.status === 0 || res.status >= 500) return { ok: false, error: { kind: 'unavailable', message: `IBKR: ${res.error}` } };
        return { ok: false, error: { kind: 'bad_data', message: `IBKR: ${res.error}` } };
    }
    return parseIbkrHistory(res.data, conid, expectedCurrency);
}

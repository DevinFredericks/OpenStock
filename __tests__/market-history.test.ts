import { describe, expect, it } from 'vitest';
import {
    CALENDARS, addDays, calendarFor, easterSunday, isSessionInProgress, isTradingDay, lastCompletedSession, marketPhase, sessionHours, usHolidays, zonedToUtc,
} from '@/lib/market-history/calendar';
import { checkListing, parseYahooChart } from '@/lib/market-history/yahoo';
import { parseIbkrHistory } from '@/lib/market-history/ibkr';
import { Pacer, withRetry, type Clock } from '@/lib/market-history/limiter';
import { mergeRecent } from '@/lib/market-history/merge';
import { resolveHistoryTarget, yahooSymbolFor, type HistorySubject } from '@/lib/market-history/resolve';
import { planRefresh, toPriceHistory, type CachedSeries } from '@/lib/market-history/freshness';
import type { Bar, ProviderResult } from '@/lib/market-history/types';

const US = CALENDARS.US;

describe('exchange calendar', () => {
    it('NYSE 2026 holidays, including observed and Good Friday', () => {
        const h = [...usHolidays(2026).holidays.keys()].sort();
        expect(h).toEqual(['2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25']);
        expect([...usHolidays(2026).early].sort()).toEqual(['2026-11-27', '2026-12-24']); // no July 3 early close: it is the holiday
        expect(easterSunday(2025)).toBe('2025-04-20');
        expect(easterSunday(2026)).toBe('2026-04-05');
    });

    it("New Year's Day on a Saturday is not observed on the Friday before (NYSE rule)", () => {
        expect(usHolidays(2028).holidays.has('2027-12-31')).toBe(false);
        expect(isTradingDay(US, '2027-12-31')).toBe(true);
        expect(usHolidays(2027).holidays.get('2027-12-24')).toBe('Christmas Day'); // Saturday Christmas -> Friday
    });

    it('early close at 13:00', () => {
        expect(sessionHours(US, '2026-11-27')).toEqual({ open: '09:30', close: '13:00' });
        expect(marketPhase(US, new Date('2026-11-27T18:30:00Z')).phase).toBe('post'); // 13:30 EST
        expect(lastCompletedSession(US, new Date('2026-11-27T18:30:00Z'))).toBe('2026-11-27');
    });

    it('daylight saving: the open is 14:30 UTC in winter and 13:30 UTC in summer', () => {
        expect(zonedToUtc('2026-03-06', '09:30', 'America/New_York').toISOString()).toBe('2026-03-06T14:30:00.000Z');
        expect(zonedToUtc('2026-03-09', '09:30', 'America/New_York').toISOString()).toBe('2026-03-09T13:30:00.000Z');
        expect(zonedToUtc('2026-10-26', '08:00', 'Europe/London').toISOString()).toBe('2026-10-26T08:00:00.000Z'); // GMT again
        expect(zonedToUtc('2026-10-23', '08:00', 'Europe/London').toISOString()).toBe('2026-10-23T07:00:00.000Z'); // BST
    });

    it('last completed session across weekends, holidays and the open session', () => {
        expect(lastCompletedSession(US, new Date('2026-12-11T17:00:00Z'))).toBe('2026-12-10'); // Friday noon ET: Thursday
        expect(lastCompletedSession(US, new Date('2026-12-11T21:30:00Z'))).toBe('2026-12-11'); // after the close
        expect(lastCompletedSession(US, new Date('2026-12-13T12:00:00Z'))).toBe('2026-12-11'); // Sunday
        expect(lastCompletedSession(US, new Date('2026-01-19T18:00:00Z'))).toBe('2026-01-16'); // MLK Monday
        expect(isSessionInProgress(US, '2026-12-11', new Date('2026-12-11T17:00:00Z'))).toBe(true);
        expect(isSessionInProgress(US, '2026-12-11', new Date('2026-12-11T21:30:00Z'))).toBe(false);
    });

    it('Tadawul trades Sunday to Thursday', () => {
        const t = CALENDARS.TADAWUL;
        expect(isTradingDay(t, '2026-12-13')).toBe(true); // Sunday
        expect(isTradingDay(t, '2026-12-11')).toBe(false); // Friday
    });

    it('calendar lookup by exchange or suffix; unknown is null, not guessed', () => {
        expect(calendarFor('NASDAQ')?.id).toBe('US');
        expect(calendarFor('IBIS')?.id).toBe('XETRA');
        expect(calendarFor('', { dataSymbol: 'VOD.L' })?.id).toBe('LSE');
        expect(calendarFor('', { dataSymbol: 'AAPL' })?.id).toBe('US');
        expect(calendarFor('XYZ')).toBeNull();
        expect(calendarFor('XYZ', { assetType: 'crypto' })?.id).toBe('CRYPTO');
        expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
    });
});

// Two sessions of AAPL-like data: timestamps are the 09:30 ET open in UTC
const chart = (over: Record<string, unknown> = {}) => ({
    chart: {
        result: [{
            meta: { symbol: 'AAPL', currency: 'USD', exchangeName: 'NMS', instrumentType: 'EQUITY', exchangeTimezoneName: 'America/New_York', regularMarketPrice: 101, regularMarketTime: 1797000000, ...over },
            timestamp: [1796913000, 1796999400, 1797085800, 1797172200],
            events: { dividends: { '1796913000': { amount: 0.26, date: 1796913000 } }, splits: { '1796999400': { date: 1796999400, numerator: 4, denominator: 1 } } },
            indicators: {
                quote: [{ open: [99, 100, null, 102], high: [101, 102, 103, 101], low: [98, 99, 100, 101.5], close: [100, 101, 102, 101.8], volume: [1000, null, 300, 400] }],
                adjclose: [{ adjclose: [99.5, 100.6, 101.7, 101.8] }],
            },
        }],
    },
});

describe('Yahoo history parsing', () => {
    it('keeps OHLCV with exchange-local dates; drops rows with missing values and bad ticks; never fills', () => {
        const r = parseYahooChart(chart(), 'AAPL');
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        // row 3 has a null open (dropped); row 4 has high 101 < close 101.8 (bad tick, dropped)
        expect(r.data.bars.map((b) => b.d)).toEqual(['2026-12-10', '2026-12-11']);
        expect(r.data.bars[1]).toEqual({ d: '2026-12-11', o: 100, h: 102, l: 99, c: 101, v: null, ac: 100.6 }); // missing volume stays null
        expect(r.data.splits).toEqual([{ d: '2026-12-11', ratio: 4 }]);
        expect(r.data.dividends).toEqual([{ d: '2026-12-10', amount: 0.26 }]);
        expect(r.data.adjustment).toBe('split');
        expect(r.data.exchangeTz).toBe('America/New_York');
    });

    it('errors and empty results are failures, not empty histories', () => {
        expect(parseYahooChart({ chart: { error: { code: 'Not Found', description: 'No data found, symbol may be delisted' } } }, 'ZZZZ')).toMatchObject({ ok: false, error: { kind: 'not_found' } });
        expect(parseYahooChart({ chart: { result: [] } }, 'ZZZZ')).toMatchObject({ ok: false });
    });

    it('refuses another listing or currency instead of substituting it', () => {
        const r = parseYahooChart(chart({ symbol: 'VOD.L', currency: 'GBp' }), 'VOD.L');
        if (!r.ok) throw new Error('parse');
        expect(checkListing(r.data, { symbol: 'VOD.L', currency: 'GBP' })?.message).toMatch(/minor units/);
        expect(checkListing(r.data, { symbol: 'VOD', currency: null })?.kind).toBe('mismatch');
        const ok = parseYahooChart(chart(), 'AAPL');
        if (!ok.ok) throw new Error('parse');
        expect(checkListing(ok.data, { symbol: 'AAPL', currency: 'USD' })).toBeNull();
        expect(checkListing(ok.data, { symbol: 'AAPL', currency: 'EUR' })?.kind).toBe('mismatch');
    });
});

describe('IBKR history parsing', () => {
    const body = { conid: 265598, symbol: 'AAPL', currency: 'USD', secType: 'STK', primaryExchange: 'NASDAQ', timeZoneId: 'US/Eastern', source: 'ibkr', bars: [{ d: '2026-12-10', o: 1, h: 2, l: 0.5, c: 1.5, v: 10 }, { d: '2026-12-09', o: 1, h: 2, l: 0.5, c: 1.4, v: null }, { d: 'bad', o: 1, h: 1, l: 1, c: 1 }] };
    it('sorts, validates and maps the time zone; mock responses are flagged as demo', () => {
        const r = parseIbkrHistory(body, 265598, 'USD');
        if (!r.ok) throw new Error(r.error.message);
        expect(r.data.bars.map((b) => b.d)).toEqual(['2026-12-09', '2026-12-10']);
        expect(r.data.exchangeTz).toBe('America/New_York');
        expect(r.data.demo).toBe(false);
        const mock = parseIbkrHistory({ ...body, source: 'mock' }, 265598, 'USD');
        expect(mock.ok && mock.data.demo).toBe(true);
    });
    it('a different currency or contract is refused', () => {
        expect(parseIbkrHistory(body, 265598, 'EUR')).toMatchObject({ ok: false, error: { kind: 'mismatch' } });
        expect(parseIbkrHistory(body, 1, 'USD')).toMatchObject({ ok: false, error: { kind: 'bad_data' } });
    });
});

// A clock where sleeping advances time instantly
const fakeClock = () => {
    let t = 0;
    const slept: number[] = [];
    const clock: Clock = { now: () => t, sleep: async (ms) => { slept.push(ms); t += ms; } };
    return { clock, slept, advance: (ms: number) => { t += ms; } };
};

describe('pacing and retries', () => {
    it('spaces requests and caps them per window', async () => {
        const { clock } = fakeClock();
        const p = new Pacer({ minIntervalMs: 100, maxInWindow: 3, windowMs: 1000 }, clock);
        const times: number[] = [];
        for (let i = 0; i < 5; i++) { await p.slot(); times.push(clock.now()); }
        expect(times).toEqual([0, 100, 200, 1000, 1100]);
    });

    it('retries temporary failures with backoff, honours Retry-After, and stops on permanent ones', async () => {
        const { clock, slept } = fakeClock();
        const p = new Pacer({ minIntervalMs: 0 }, clock);
        const seq: ProviderResult[] = [
            { ok: false, error: { kind: 'unavailable', message: '503' } },
            { ok: false, error: { kind: 'rate_limited', message: '429', retryAfterMs: 5000 } },
            { ok: true, data: { provider: 'yahoo', providerSymbol: 'X', currency: 'USD', exchangeName: null, exchangeTz: null, instrumentType: null, adjustment: 'split', bars: [], splits: [], dividends: [], lastPrice: null, lastPriceAt: null } },
        ];
        let i = 0;
        const r = await withRetry(async () => seq[i++], p, { retries: 3, baseDelayMs: 1000 }, clock);
        expect(r.ok).toBe(true);
        expect(r.attempts).toBe(3);
        expect(slept).toEqual([1000, 5000]); // backoff 1 s, then the 5 s Retry-After (longer than the 2 s backoff)

        let calls = 0;
        const nf = await withRetry(async () => { calls++; return { ok: false, error: { kind: 'not_found', message: 'nope' } }; }, p, {}, clock);
        expect(nf.ok).toBe(false);
        expect(calls).toBe(1);

        let n = 0;
        const down = await withRetry(async () => { n++; return { ok: false, error: { kind: 'unavailable', message: 'down' } }; }, p, { retries: 2, baseDelayMs: 10 }, clock);
        expect(down).toMatchObject({ ok: false, attempts: 3 });
        expect(n).toBe(3);
    });
});

const bar = (d: string, c: number): Bar => ({ d, o: c, h: c, l: c, c, v: 1 });

describe('incremental merge', () => {
    const stored = [bar('2026-12-01', 10), bar('2026-12-02', 11), bar('2026-12-03', 12), bar('2026-12-04', 13)];
    it('appends new days and accepts revisions of the newest bars', () => {
        const m = mergeRecent(stored, [bar('2026-12-03', 12.1), bar('2026-12-04', 13.5), bar('2026-12-07', 14)], []);
        expect(m).toMatchObject({ action: 'merged', added: 1, revised: 2 });
        if (m.action === 'merged') expect(m.bars.map((b) => b.c)).toEqual([10, 11, 12.1, 13.5, 14]);
    });
    it('a re-adjusted history (old close changed) or a split inside the range forces a full refetch', () => {
        expect(mergeRecent(stored, [bar('2026-12-01', 2.5), bar('2026-12-07', 14)], []).action).toBe('refetch_full');
        expect(mergeRecent(stored, [bar('2026-12-07', 14)], [{ d: '2026-12-02', ratio: 4 }]).action).toBe('refetch_full');
    });
    it('a window that does not overlap the stored series forces a full refetch (no silent gap)', () => {
        expect(mergeRecent(stored, [bar('2027-01-10', 20)], []).action).toBe('refetch_full');
    });
});

const subject = (o: Partial<HistorySubject>): HistorySubject => ({ assetType: 'stock', symbol: 'AAPL', exchange: 'NASDAQ', currency: 'USD', dataSymbol: 'AAPL', ibkrConid: null, ...o });

describe('history symbol resolution', () => {
    it('maps listings one-to-one', () => {
        expect(yahooSymbolFor(subject({}))).toEqual({ symbol: 'AAPL' });
        expect(yahooSymbolFor(subject({ symbol: 'BRK.B', dataSymbol: 'BRK.B', exchange: 'NYSE' }))).toEqual({ symbol: 'BRK-B' });
        expect(yahooSymbolFor(subject({ symbol: 'SAP', dataSymbol: 'SAP.DE', exchange: 'IBIS', currency: 'EUR' }))).toEqual({ symbol: 'SAP.DE' });
        expect(yahooSymbolFor(subject({ symbol: 'VOD', dataSymbol: 'VOD.L', exchange: 'LSE', currency: 'GBP' }))).toEqual({ symbol: 'VOD.L' });
        expect(yahooSymbolFor(subject({ symbol: '7203', dataSymbol: '7203.T', exchange: 'TSEJ', currency: 'JPY' }))).toEqual({ symbol: '7203.T' });
        expect(yahooSymbolFor(subject({ symbol: '2222', dataSymbol: '2222.SR', exchange: 'TADAWUL', currency: 'SAR' }))).toEqual({ symbol: '2222.SR' });
        expect(yahooSymbolFor(subject({ assetType: 'crypto', symbol: 'BTC', dataSymbol: '', exchange: 'PAXOS', currency: 'USD' }))).toEqual({ symbol: 'BTC-USD' });
    });
    it('refuses lookalikes and unsupported types instead of substituting', () => {
        expect(yahooSymbolFor(subject({ assetType: 'crypto', symbol: 'BTCUSDT', dataSymbol: 'BINANCE:BTCUSDT' }))).toHaveProperty('reason');
        expect(resolveHistoryTarget(subject({ assetType: 'option' }))).toMatchObject({ ok: false });
        expect(resolveHistoryTarget(subject({ symbol: 'XYZ', dataSymbol: 'XYZ', exchange: 'WEIRD', currency: 'EUR' }))).toMatchObject({ ok: false });
    });
    it('respects the provider preference and falls back to IBKR only in auto mode', () => {
        expect(resolveHistoryTarget(subject({ ibkrConid: 265598 }), 'ibkr')).toMatchObject({ ok: true, provider: 'ibkr', conid: 265598 });
        expect(resolveHistoryTarget(subject({ ibkrConid: 265598 }), 'auto')).toMatchObject({ ok: true, provider: 'yahoo' });
        expect(resolveHistoryTarget(subject({ ibkrConid: null }), 'ibkr')).toMatchObject({ ok: false });
        expect(resolveHistoryTarget(subject({ symbol: 'XYZ', dataSymbol: 'XYZ', exchange: 'WEIRD', currency: 'EUR', ibkrConid: 5 }), 'auto')).toMatchObject({ ok: true, provider: 'ibkr' });
    });
});

const cached = (bars: Bar[], over: Partial<CachedSeries> = {}): CachedSeries => ({
    provider: 'yahoo', providerSymbol: 'AAPL', currency: 'USD', exchangeTz: 'America/New_York', bars, splits: [], dividends: [],
    fetchedAt: new Date('2026-12-11T15:00:00Z'), fullFetchedAt: new Date('2026-12-10T15:00:00Z'), lastAttemptAt: null, lastError: null, demo: false, ...over,
});

describe('cache freshness', () => {
    const now = new Date('2026-12-11T17:00:00Z'); // Friday, market open
    const bars = [bar('2026-12-09', 1), bar('2026-12-10', 2), bar('2026-12-11', 3)];
    it('separates the forming bar from completed sessions and reports fresh', () => {
        const h = toPriceHistory(cached(bars), US, now)!;
        expect(h.partial?.d).toBe('2026-12-11');
        expect(h.bars.map((b) => b.d)).toEqual(['2026-12-09', '2026-12-10']);
        expect(h.status).toBe('fresh');
        expect(h.expectedLastDate).toBe('2026-12-10');
    });
    it('a series missing the last completed session is stale, with the error kept', () => {
        const h = toPriceHistory(cached(bars.slice(0, 1), { lastError: 'Yahoo HTTP 503' }), US, now)!;
        expect(h.status).toBe('stale');
        expect(h.error).toBe('Yahoo HTTP 503');
    });
    it('refresh decisions', () => {
        expect(planRefresh(null, US, now)).toMatchObject({ fetch: true, range: 'full' });
        // market open: refreshed every 15 minutes
        expect(planRefresh(cached(bars, { fetchedAt: new Date('2026-12-11T16:50:00Z') }), US, now)).toEqual({ fetch: false });
        expect(planRefresh(cached(bars, { fetchedAt: new Date('2026-12-11T16:30:00Z') }), US, now)).toMatchObject({ fetch: true, range: 'recent' });
        // weekend, latest session stored: 12 h TTL
        const sat = new Date('2026-12-12T15:00:00Z');
        expect(planRefresh(cached(bars, { fetchedAt: new Date('2026-12-12T10:00:00Z') }), US, sat)).toEqual({ fetch: false });
        // a failure 2 minutes ago: back off instead of hammering the provider
        expect(planRefresh(cached(bars.slice(0, 1), { lastError: 'x', lastAttemptAt: new Date('2026-12-11T16:58:00Z') }), US, now)).toEqual({ fetch: false });
        expect(planRefresh(cached(bars, { fullFetchedAt: new Date('2026-11-01T00:00:00Z') }), US, now)).toMatchObject({ fetch: true, range: 'full' });
        expect(planRefresh(cached(bars), US, now, undefined, true)).toMatchObject({ fetch: true });
    });
});

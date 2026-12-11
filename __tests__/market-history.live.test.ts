import { afterAll, describe, expect, it } from 'vitest';
import 'dotenv/config';

/**
 * Live checks of the history cache against real providers and the configured MongoDB.
 * Skipped by default. Run with:
 *   LIVE_MARKET_DATA=1 npx vitest run __tests__/market-history.live.test.ts
 * Add LIVE_IBKR=1 with the IBKR service running (and TWS / IB Gateway connected) to include IBKR.
 */
const live = !!process.env.LIVE_MARKET_DATA;

describe.skipIf(!live)('history cache (live)', () => {
    afterAll(async () => {
        const mongoose = (await import('mongoose')).default;
        await mongoose.disconnect();
    });

    it('fetches two years from Yahoo, caches them, and serves the cache on the next call', async () => {
        const { getHistory } = await import('@/lib/market-history/store.server');
        const { CALENDARS } = await import('@/lib/market-history/calendar');
        const t = { ok: true as const, provider: 'yahoo' as const, providerSymbol: 'AAPL', expectedCurrency: 'USD' };
        const first = await getHistory(t, CALENDARS.US, { force: true });
        expect(first.error).toBeNull();
        expect(first.bars.length).toBeGreaterThan(450);
        expect(first.currency).toBe('USD');
        expect(first.exchangeTz).toBe('America/New_York');
        expect(['fresh', 'stale']).toContain(first.status);
        const second = await getHistory(t, CALENDARS.US);
        expect(second.fetchedAt).toBe(first.fetchedAt); // served from the cache
        expect(second.bars.length).toBe(first.bars.length);
    }, 60_000);

    it('an incremental update merges without changing stored history', async () => {
        const { getHistory } = await import('@/lib/market-history/store.server');
        const { CALENDARS } = await import('@/lib/market-history/calendar');
        const t = { ok: true as const, provider: 'yahoo' as const, providerSymbol: 'MSFT', expectedCurrency: 'USD' };
        const full = await getHistory(t, CALENDARS.US, { force: true });
        const again = await getHistory(t, CALENDARS.US, { force: true }); // within a week of the full fetch: 'recent'
        expect(again.bars.length).toBeGreaterThanOrEqual(full.bars.length);
        expect(again.bars[0]).toEqual(full.bars[0]);
    }, 60_000);

    it('refuses a listing quoted in minor units instead of treating pence as pounds', async () => {
        const { getHistory } = await import('@/lib/market-history/store.server');
        const { CALENDARS } = await import('@/lib/market-history/calendar');
        const h = await getHistory({ ok: true, provider: 'yahoo', providerSymbol: 'VOD.L', expectedCurrency: 'GBP' }, CALENDARS.LSE, { force: true });
        expect(h.error).toMatch(/minor units/);
        expect(h.bars.length).toBe(0);
    }, 60_000);

    it.skipIf(!process.env.LIVE_IBKR)('IBKR daily bars through the local service', async () => {
        const { getHistory } = await import('@/lib/market-history/store.server');
        const { CALENDARS } = await import('@/lib/market-history/calendar');
        const h = await getHistory({ ok: true, provider: 'ibkr', providerSymbol: 'conid:265598', conid: 265598, expectedCurrency: 'USD' }, CALENDARS.US, { force: true });
        expect(h.error).toBeNull();
        expect(h.bars.length).toBeGreaterThan(200);
    }, 120_000);
});

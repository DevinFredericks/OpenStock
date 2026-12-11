import 'dotenv/config';
import { afterAll, describe, expect, it } from 'vitest';
import mongoose from 'mongoose';

/**
 * Real research sources (network and the configured database). Opt-in:
 *   LIVE_MARKET_DATA=1 npx vitest run __tests__/research.live.test.ts
 */
const live = !!process.env.LIVE_MARKET_DATA;

describe.skipIf(!live)('research sources (live)', () => {
    afterAll(async () => { await mongoose.disconnect().catch(() => undefined); });

    it('SEC: filings and XBRL fundamentals for a bundled ticker', async () => {
        const { secEvidence } = await import('@/lib/research/connectors/sec');
        const r = await secEvidence('MSFT', { force: true });
        expect(r.fundamentals?.entityName).toMatch(/MICROSOFT/i);
        expect(r.fundamentals?.annual[0].revenue?.value).toBeGreaterThan(1e11);
        expect(r.items.some((e) => e.kind === 'filing' && e.url?.startsWith('https://www.sec.gov/Archives/'))).toBe(true);
        const again = await secEvidence('MSFT');
        expect(again.items.every((e) => e.cache === 'cached')).toBe(true);
    }, 90_000);

    it('macro: FRED, Treasury and market series give a classified regime with provenance', async () => {
        const { gatherMacro } = await import('@/lib/research/macro.server');
        const m = await gatherMacro();
        console.log('regime', m.regime.label, m.regime.coverage, m.regime.rulesFired, 'gaps', m.gaps.map((g) => `${g.topic}: ${g.reason}`));
        expect(m.regime.coverage.available).toBeGreaterThanOrEqual(8);
        expect(m.items.find((e) => e.title.startsWith('10-year Treasury'))?.url).toBe('https://fred.stlouisfed.org/series/DGS10');
        expect(m.items.some((e) => e.title === 'Treasury General Account closing balance')).toBe(true);
    }, 180_000);

    it('Finnhub: company news and earnings dates', async () => {
        const { companyNews, earningsCalendar } = await import('@/lib/research/connectors/finnhub');
        const n = await companyNews('AAPL');
        console.log('news', n.items.length, n.gaps);
        expect(n.items.length + n.gaps.length).toBeGreaterThan(0);
        const e = await earningsCalendar(['AAPL']);
        expect(e.items.length + e.gaps.length).toBeGreaterThan(0);
    }, 60_000);
});

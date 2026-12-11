import { describe, expect, it } from 'vitest';
import { atr, ema, historicalVolatility, lastNum, macd, relativeVolume, rsi, slope, sma, trueRange } from '@/lib/analysis/indicators';
import { clusterLevels, supportResistance, swingPoints } from '@/lib/analysis/levels';
import { classifyTrend, evaluate, lastCrossAbove } from '@/lib/analysis/evaluate';
import type { Bar, PriceHistory } from '@/lib/market-history/types';
import aapl from './fixtures/aapl-daily.json';
import reference from './fixtures/aapl-reference.json';

const close = (xs: (number | null)[], ys: (number | null)[], tol: number) => {
    expect(xs.length).toBe(ys.length);
    xs.forEach((x, i) => {
        expect(x).not.toBeNull();
        expect(Math.abs(x! - ys[i]!)).toBeLessThanOrEqual(tol);
    });
};

// Published worked examples (StockCharts ChartSchool spreadsheets: cs-rsi and cs-movavg), with their 4-decimal
// closes. Published results are rounded to 2 decimals, so ours must round to the same: within 0.005.
describe('reference: published worked examples', () => {
    it("RSI(14), Wilder's method (StockCharts RSI example)", () => {
        const closes = [44.3389, 44.0902, 44.1497, 43.6124, 44.3278, 44.8264, 45.0955, 45.4245, 45.8433, 46.0826, 45.8931, 46.0328, 45.614, 46.282, 46.282, 46.0028, 46.0328, 46.4116, 46.2222, 45.6439, 46.2122, 46.2521, 45.7137, 46.4515, 45.7835, 45.3548, 44.0288, 44.1783, 44.2181, 44.5672, 43.4205, 42.6628, 43.1314];
        const published = [70.53, 66.32, 66.55, 69.41, 66.36, 57.97, 62.93, 63.26, 56.06, 62.38, 54.71, 50.42, 39.99, 41.46, 41.87, 45.46, 37.30, 33.08, 37.77];
        const r = rsi(closes, 14);
        expect(r.slice(0, 14).every((v) => v === null)).toBe(true);
        close(r.slice(14), published, 0.0051);
    });

    it('SMA(10) and EMA(10) seeded with the SMA (StockCharts moving-average example)', () => {
        const closes = [22.2734, 22.194, 22.0847, 22.1741, 22.184, 22.1344, 22.2337, 22.4323, 22.2436, 22.2933, 22.1542, 22.3926, 22.3816, 22.6109, 23.3558, 24.0519, 23.753, 23.8324, 23.9516, 23.6338, 23.8225, 23.8722, 23.6537, 23.187, 23.0976, 23.326, 22.6805, 23.0976, 22.4025, 22.1725];
        const sma10 = [22.22, 22.21, 22.23, 22.26, 22.31, 22.42, 22.61, 22.77, 22.91, 23.08, 23.21, 23.38, 23.53, 23.65, 23.71, 23.69, 23.61, 23.51, 23.43, 23.28, 23.13];
        const ema10 = [22.22, 22.21, 22.24, 22.27, 22.33, 22.52, 22.80, 22.97, 23.13, 23.28, 23.34, 23.43, 23.51, 23.54, 23.47, 23.40, 23.39, 23.26, 23.23, 23.08, 22.92];
        close(sma(closes, 10).slice(9), sma10, 0.0051);
        close(ema(closes, 10).slice(9), ema10, 0.0051);
    });
});

// Real AAPL daily bars against an independent Python implementation (scripts/indicator_reference.py)
describe('reference: AAPL fixture vs independent Python implementation', () => {
    const bars = aapl.bars as Bar[];
    const closes = bars.map((b) => b.c);
    const t = (xs: (number | null)[]) => xs.slice(-5);
    const tol = 1e-9;
    it('fixture is what the reference was computed from', () => {
        expect(bars.length).toBe(reference.bars);
        expect(bars[bars.length - 1].d).toBe(reference.lastDate);
    });
    it('SMA 20 / 50 / 200', () => {
        close(t(sma(closes, 20)), reference.sma20, tol);
        close(t(sma(closes, 50)), reference.sma50, tol);
        close(t(sma(closes, 200)), reference.sma200, tol);
    });
    it('EMA 12 / 26 / 50', () => {
        close(t(ema(closes, 12)), reference.ema12, tol);
        close(t(ema(closes, 26)), reference.ema26, tol);
        close(t(ema(closes, 50)), reference.ema50, tol);
    });
    it('RSI 14 (first value and latest five)', () => {
        const r = rsi(closes, 14);
        expect(Math.abs(r[14]! - reference.rsi14_first)).toBeLessThan(tol);
        close(t(r), reference.rsi14, tol);
    });
    it('MACD 12/26/9', () => {
        const m = macd(closes);
        close(t(m.macd), reference.macd, tol);
        close(t(m.signal), reference.signal, tol);
        close(t(m.histogram), reference.histogram, tol);
    });
    it('ATR 14 and historical volatility', () => {
        close(t(atr(bars, 14)), reference.atr14, tol);
        expect(Math.abs(historicalVolatility(closes, 20)! - reference.hv20)).toBeLessThan(tol);
        expect(Math.abs(historicalVolatility(closes, 60)! - reference.hv60)).toBeLessThan(tol);
    });
});

describe('hand-worked cases', () => {
    const b = (h: number, l: number, c: number) => ({ h, l, c });
    it('true range uses gaps from the previous close; ATR is Wilder-smoothed', () => {
        const bars = [b(10, 8, 9), b(11, 9, 10.5), b(12, 10, 10), b(10.5, 7, 8), b(13, 12, 12.5)];
        expect(trueRange(bars)).toEqual([2, 2, 2, 3.5, 5]);
        const a = atr(bars, 3);
        expect(a.slice(0, 2)).toEqual([null, null]);
        expect(a[2]).toBe(2);
        expect(a[3]).toBe(2.5);
        expect(a[4]).toBeCloseTo(10 / 3, 12);
    });
    it('RSI is 100 with no losses and 50 when flat', () => {
        expect(lastNum(rsi([1, 2, 3, 4, 5, 6], 3))).toBe(100);
        expect(lastNum(rsi([5, 5, 5, 5, 5], 3))).toBe(50);
    });
    it('volatility of a constant 1% daily rise is zero; alternating moves are not', () => {
        const up = Array.from({ length: 30 }, (_, i) => 100 * 1.01 ** i);
        expect(historicalVolatility(up, 20)).toBeCloseTo(0, 10);
        const zig = Array.from({ length: 30 }, (_, i) => (i % 2 ? 101 : 100));
        expect(historicalVolatility(zig, 20)!).toBeGreaterThan(0.1);
    });
    it('relative volume needs every prior volume; missing ones give null, never a guess', () => {
        const v = Array.from({ length: 21 }, () => 100 as number | null);
        v[20] = 300;
        expect(relativeVolume(v, 20)).toBe(3);
        v[5] = null;
        expect(relativeVolume(v, 20)).toBeNull();
        expect(relativeVolume([1, 2], 20)).toBeNull();
    });
    it('slope and EMA refuse gaps instead of bridging them', () => {
        expect(slope([1, 2, 3, 4], 2)).toBe(4 / 2 - 1);
        expect(slope([1, null, 3], 1)).toBe(null);
        expect(ema([1, 2, null, 4, 5], 2).filter((x) => x !== null).length).toBe(1);
    });
    it('crosses report when and after how long below', () => {
        const a = [1, 1, 1, 3, 3];
        const m = [2, 2, 2, 2, 2];
        expect(lastCrossAbove(a, m, ['a', 'b', 'c', 'd', 'e'], 10)).toEqual({ barsAgo: 1, date: 'd', barsBelowBefore: 3 });
        expect(lastCrossAbove(a, m, ['a', 'b', 'c', 'd', 'e'], 1)).toBeNull(); // outside the window
    });
});

describe('support and resistance', () => {
    const mk = (hs: number[]): Bar[] => hs.map((h, i) => ({ d: `2026-01-${String(i + 1).padStart(2, '0')}`, o: h - 1, h, l: h - 2, c: h - 1, v: 1 }));
    it('swing highs need k lower bars on both sides; equal highs keep the first', () => {
        const bars = mk([1, 2, 5, 2, 1, 2, 5, 2, 1, 3]);
        const { highs } = swingPoints(bars, 2);
        expect(highs.map((h) => h.price)).toEqual([5, 5]);
    });
    it('swings within the tolerance merge into one level with touch counts', () => {
        const c = clusterLevels([{ price: 100, d: 'a' }, { price: 100.5, d: 'c' }, { price: 110, d: 'b' }], 1);
        expect(c).toEqual([{ price: 100.25, touches: 2, lastTouch: 'c' }, { price: 110, touches: 1, lastTouch: 'b' }]);
    });
    it('on AAPL, supports are below and resistances above the close, nearest first', () => {
        const bars = aapl.bars as Bar[];
        const lv = supportResistance(bars, lastNum(atr(bars, 14)));
        const c = bars[bars.length - 1].c;
        expect(lv.supports.length).toBeGreaterThan(0);
        expect(lv.supports.every((l) => l.price < c)).toBe(true);
        expect(lv.resistances.every((l) => l.price >= c)).toBe(true);
        const ps = lv.supports.map((l) => l.price);
        expect([...ps].sort((x, y) => y - x)).toEqual(ps);
        expect(supportResistance(bars.slice(0, 5), null).reason).toMatch(/needs/);
    });
});

describe('trend classification', () => {
    it('rules', () => {
        expect(classifyTrend(110, 105, 100, 0.01, 0.01).label).toBe('strong_uptrend');
        expect(classifyTrend(110, 105, 100, -0.01, 0.01).label).toBe('uptrend');
        expect(classifyTrend(90, 95, 100, -0.01, -0.01).label).toBe('strong_downtrend');
        expect(classifyTrend(90, 95, 100, 0.01, -0.01).label).toBe('downtrend');
        expect(classifyTrend(101, 99, 100, 0, 0).label).toBe('sideways');
        expect(classifyTrend(101, 99, null, 0, 0).label).toBe('insufficient_data');
    });
});

const history = (bars: Bar[], over: Partial<PriceHistory> = {}): PriceHistory => ({
    provider: 'yahoo', providerSymbol: 'AAPL', currency: 'USD', exchangeTz: 'America/New_York', adjustment: 'split', bars, partial: null,
    splits: [], dividends: [], fetchedAt: '2026-12-11T00:00:00Z', lastBarDate: bars.length ? bars[bars.length - 1].d : null, expectedLastDate: '2026-12-10',
    status: 'fresh', error: null, demo: false, ...over,
});

describe('evaluation', () => {
    const bars = aapl.bars as Bar[];
    const now = new Date('2026-12-11T15:00:00Z');
    it('full evaluation on two years of AAPL with a plan and a broker stop', () => {
        const e = evaluate({
            history: history(bars, { partial: { d: '2026-12-11', o: 341, h: 342, l: 338, c: 340, v: 1 } }),
            benchmark: { symbol: 'SELF', bars }, // the asset against itself: relative strength exactly 0
            plan: { entryLow: 300, entryHigh: 320, stop: 280, target: 400 },
            brokerStops: [290, 250],
            now,
        });
        expect(e.barsUsed).toBe(501);
        expect(e.price).toEqual({ value: 340, date: '2026-12-11', intraday: true });
        expect(e.close).toBe(341.43);
        expect(e.sma[200]).toBeCloseTo(reference.sma200[4], 9);
        expect(e.range52w.complete).toBe(true);
        expect(e.range52w.high).toBeGreaterThanOrEqual(e.close!);
        expect(e.relativeStrength).toMatchObject({ r63: 0, r126: 0, r252: 0, lineChange21: 0 });
        expect(e.trend.label).not.toBe('insufficient_data');
        expect(e.plan.distanceToEntry).toBeCloseTo((340 - 320) / 340, 12);
        expect(e.plan.inEntryRange).toBe(false);
        expect(e.plan.plannedRewardRisk).toBeCloseTo((400 - 310) / (310 - 280), 12); // entry = midpoint 310
        expect(e.plan.nearestBrokerStop).toBe(290);
        expect(e.plan.distanceToBrokerStop).toBeCloseTo((340 - 290) / 340, 12);
        expect(e.warnings.some((w) => w.includes('still forming'))).toBe(true);
        expect(e.insufficient).toEqual([]);
    });

    it('insufficient history: values are null and each one says what it needed', () => {
        const e = evaluate({ history: history(bars.slice(-30)), now });
        expect(e.sma[200]).toBeNull();
        expect(e.sma[20]).not.toBeNull();
        expect(e.trend.label).toBe('insufficient_data');
        expect(e.range52w).toMatchObject({ high: null, complete: false });
        const fields = e.insufficient.map((x) => x.field);
        expect(fields).toEqual(expect.arrayContaining(['SMA 200', 'SMA 50', '52-week range', 'Relative strength', 'MACD signal']));
        expect(e.insufficient.find((x) => x.field === 'SMA 200')?.reason).toBe('needs 200 completed sessions, has 30');
    });

    it('stale, failed and demo histories are flagged', () => {
        const e = evaluate({ history: history(bars, { status: 'stale', error: 'Yahoo HTTP 503', demo: true, lastBarDate: '2026-12-01' }), now });
        expect(e.warnings.join(' ')).toMatch(/DEMO/);
        expect(e.warnings.join(' ')).toMatch(/stale/);
        expect(e.warnings.join(' ')).toMatch(/503/);
    });

    it('an empty history evaluates to nulls, not zeros', () => {
        const e = evaluate({ history: history([], { status: 'unavailable', lastBarDate: null }), now });
        expect(e.close).toBeNull();
        expect(e.price.value).toBeNull();
        expect(e.rsi14).toBeNull();
        expect(e.trend.label).toBe('insufficient_data');
    });
});

import { describe, expect, it } from 'vitest';
import {
    allocation,
    attentionReasons,
    convert,
    costBasis,
    distanceToEntry,
    distanceToStop,
    exposure,
    marketValue,
    plannedEntry,
    plannedStopRisk,
    positionSizeForRisk,
    realizedPnl,
    returnFraction,
    rewardToRisk,
    summarizePortfolio,
    unrealizedPnl,
} from '@/lib/terminal/calc';
import { classifyPrice } from '@/lib/terminal/freshness';

describe('position maths', () => {
    it('cost basis includes fees and the contract multiplier', () => {
        expect(costBasis(10, 100)).toBe(1000);
        expect(costBasis(10, 100, 1, 5)).toBe(1005);
        expect(costBasis(2, 3.5, 100, 1.3)).toBeCloseTo(701.3);
    });

    it('market value is null without a price, never zero', () => {
        expect(marketValue(10, null)).toBeNull();
        expect(marketValue(10, 12.5)).toBe(125);
        expect(marketValue(-10, 12.5)).toBe(-125);
    });

    it('unrealized P&L handles longs, shorts, fees and missing prices', () => {
        expect(unrealizedPnl(10, 100, 110)).toBe(100);
        expect(unrealizedPnl(10, 100, 110, 1, 5)).toBe(95);
        expect(unrealizedPnl(-10, 100, 110)).toBe(-100); // short loses when price rises
        expect(unrealizedPnl(-10, 100, 90)).toBe(100);
        expect(unrealizedPnl(1, 2, 3, 100)).toBe(100); // option contract
        expect(unrealizedPnl(10, 100, null)).toBeNull();
    });

    it('realized P&L', () => {
        expect(realizedPnl(10, 100, 120, 1, 2)).toBe(198);
        expect(realizedPnl(-5, 50, 40)).toBe(50);
    });

    it('return fraction uses the absolute basis', () => {
        expect(returnFraction(100, 1000)).toBeCloseTo(0.1);
        expect(returnFraction(100, -1000)).toBeCloseTo(0.1);
        expect(returnFraction(null, 1000)).toBeNull();
        expect(returnFraction(5, 0)).toBeNull();
    });
});

describe('plan maths', () => {
    it('reward-to-risk for longs and shorts', () => {
        expect(rewardToRisk(100, 90, 130)).toBeCloseTo(3);
        expect(rewardToRisk(100, 110, 70)).toBeCloseTo(3); // short: stop above entry
    });

    it('reward-to-risk is null for missing or contradictory levels', () => {
        expect(rewardToRisk(100, 100, 130)).toBeNull();
        expect(rewardToRisk(100, 90, 95 - 10)).toBeNull(); // target below entry on a long
        expect(rewardToRisk(null, 90, 130)).toBeNull();
        expect(rewardToRisk(100, undefined, 130)).toBeNull();
    });

    it('planned entry uses the midpoint of a range', () => {
        expect(plannedEntry(90, 110)).toBe(100);
        expect(plannedEntry(110, 90)).toBe(100);
        expect(plannedEntry(95, null)).toBe(95);
        expect(plannedEntry(null, 105)).toBe(105);
        expect(plannedEntry(null, null)).toBeNull();
    });

    it('distance to entry is 0 inside the range and signed outside', () => {
        expect(distanceToEntry(100, 95, 105)).toBe(0);
        expect(distanceToEntry(110, 95, 105)).toBeCloseTo(5 / 110); // above: must fall
        expect(distanceToEntry(90, 95, 105)).toBeCloseTo(-5 / 90);  // below: must rise
        expect(distanceToEntry(100, 95, null)).toBeCloseTo(0.05);   // single level
        expect(distanceToEntry(null, 95, 105)).toBeNull();
        expect(distanceToEntry(100, null, null)).toBeNull();
    });

    it('position size for a risk budget rounds down to lots', () => {
        expect(positionSizeForRisk(1000, 50, 45)).toBe(200);
        expect(positionSizeForRisk(1000, 50, 47)).toBe(333);
        expect(positionSizeForRisk(1000, 50, 47, 1, 100)).toBe(300);
        expect(positionSizeForRisk(1000, 2, 1, 100)).toBe(10); // options: $100 risk per contract
        expect(positionSizeForRisk(1000, 50, 50)).toBeNull();
        expect(positionSizeForRisk(0, 50, 45)).toBeNull();
    });
});

describe('stop risk', () => {
    it('long: risk from price and from cost', () => {
        const r = plannedStopRisk(100, 50, 45, 60);
        expect(r).toEqual({ riskFromPrice: 1500, riskFromCost: 500, breached: false });
    });

    it('a stop above cost locks in profit (negative risk from cost)', () => {
        const r = plannedStopRisk(100, 50, 55, 60)!;
        expect(r.riskFromCost).toBe(-500);
        expect(r.riskFromPrice).toBe(500);
    });

    it('short positions risk the move up to the stop', () => {
        const r = plannedStopRisk(-100, 50, 55, 48)!;
        expect(r.riskFromPrice).toBe(700);
        expect(r.riskFromCost).toBe(500);
        expect(r.breached).toBe(false);
    });

    it('flags a breached stop and never reports negative risk from price', () => {
        expect(plannedStopRisk(100, 50, 45, 44)).toEqual({ riskFromPrice: 0, riskFromCost: 500, breached: true });
        expect(plannedStopRisk(-100, 50, 55, 56)!.breached).toBe(true);
    });

    it('falls back to cost when there is no price, and returns null without a stop', () => {
        expect(plannedStopRisk(10, 50, 45, null)).toEqual({ riskFromPrice: 50, riskFromCost: 50, breached: false });
        expect(plannedStopRisk(10, 50, null, 60)).toBeNull();
        expect(plannedStopRisk(0, 50, 45, 60)).toBeNull();
    });

    it('applies the multiplier', () => {
        expect(plannedStopRisk(2, 5, 3, 5, 100)!.riskFromPrice).toBe(400);
    });

    it('distance to stop', () => {
        expect(distanceToStop(100, 90, 'long')).toBeCloseTo(0.1);
        expect(distanceToStop(100, 110, 'short')).toBeCloseTo(0.1);
        expect(distanceToStop(85, 90, 'long')!).toBeLessThan(0);
        expect(distanceToStop(null, 90, 'long')).toBeNull();
    });
});

describe('FX, allocation and exposure', () => {
    it('convert refuses missing or invalid rates', () => {
        expect(convert(100, 1.1)).toBeCloseTo(110);
        expect(convert(100, null)).toBeNull();
        expect(convert(100, 0)).toBeNull();
        expect(convert(null, 1.1)).toBeNull();
    });

    it('allocation groups by key and weights by absolute value', () => {
        const a = allocation([
            { key: 'stock', value: 600 },
            { key: 'etf', value: 300 },
            { key: 'stock', value: -100 },
        ]);
        expect(a.map((s) => s.key)).toEqual(['stock', 'etf']);
        expect(a[0].value).toBe(500);
        expect(a[0].weight).toBeCloseTo(500 / 800);
        expect(a[1].weight).toBeCloseTo(300 / 800);
        expect(allocation([])).toEqual([]);
    });

    it('exposure splits long and short and divides by equity', () => {
        const e = exposure([1000, 500, -300], 2000);
        expect(e).toMatchObject({ long: 1500, short: 300, gross: 1800, net: 1200 });
        expect(e.netOfEquity).toBeCloseTo(0.6);
        expect(e.grossOfEquity).toBeCloseTo(0.9);
        expect(exposure([100], 0).netOfEquity).toBeNull();
    });
});

describe('portfolio summary', () => {
    it('totals only what it can price and convert, and lists the rest', () => {
        const s = summarizePortfolio(
            [
                { id: 'a', costBasisBase: 1000, marketValueBase: 1200, unrealizedPnlBase: 200, stopRiskBase: 100 },
                { id: 'b', costBasisBase: 500, marketValueBase: null, unrealizedPnlBase: null, stopRiskBase: null },
                { id: 'c', costBasisBase: null, marketValueBase: null, unrealizedPnlBase: null, stopRiskBase: null },
                { id: 'd', costBasisBase: -400, marketValueBase: -350, unrealizedPnlBase: 50, stopRiskBase: 60 },
            ],
            [{ amount: 3000, currency: 'USD' }, { amount: null, currency: 'JPY' }],
            [150, null, -50],
        );
        expect(s.cashBase).toBe(3000);
        expect(s.investedBase).toBe(1900); // 1000 + 500 + |-400|
        expect(s.marketValueBase).toBe(850);
        expect(s.totalValueBase).toBe(3850);
        expect(s.unrealizedPnlBase).toBe(250);
        expect(s.realizedPnlBase).toBe(100);
        expect(s.plannedRiskBase).toBe(160);
        expect(s.unpriced).toEqual(['b']);
        expect(s.unconverted).toEqual(['c']);
        expect(s.withoutStop).toEqual(['b', 'c']);
        expect(s.unconvertedCash).toEqual(['JPY']);
    });
});

describe('attention rules', () => {
    const base = { quantity: 10, price: 100, priceStatus: 'realtime' as const };

    it('nothing to flag', () => {
        expect(attentionReasons({ ...base, plannedStop: 80, plannedTarget: 150 })).toEqual([]);
    });

    it('breached, near stop and target reached', () => {
        expect(attentionReasons({ ...base, plannedStop: 100 })[0]).toBe('stop_breached');
        expect(attentionReasons({ ...base, plannedStop: 98 })[0]).toBe('near_stop');
        expect(attentionReasons({ ...base, plannedStop: 80, plannedTarget: 100 })).toEqual(['target_reached']);
        expect(attentionReasons({ ...base, quantity: -10, plannedStop: 101 })[0]).toBe('near_stop');
        expect(attentionReasons({ ...base, quantity: -10, plannedStop: 120, plannedTarget: 100 })).toEqual(['target_reached']);
    });

    it('missing stop and bad prices', () => {
        expect(attentionReasons(base)).toEqual(['no_stop']);
        expect(attentionReasons({ ...base, price: null, priceStatus: 'unavailable', plannedStop: 90 })).toEqual(['price_unavailable']);
        expect(attentionReasons({ ...base, priceStatus: 'stale', plannedStop: 90 })).toEqual(['price_stale']);
    });
});

describe('price freshness', () => {
    const now = new Date('2026-12-10T15:00:00Z');
    const ago = (ms: number) => new Date(now.getTime() - ms);

    it('unavailable without a usable price', () => {
        expect(classifyPrice({ price: null, asOf: now, source: 'finnhub', now, feedDelayed: false })).toBe('unavailable');
        expect(classifyPrice({ price: 0, asOf: now, source: 'finnhub', now, feedDelayed: false })).toBe('unavailable');
        expect(classifyPrice({ price: 10, asOf: now, source: 'none', now, feedDelayed: false })).toBe('unavailable');
    });

    it('realtime only for a recent trade on a live feed', () => {
        expect(classifyPrice({ price: 10, asOf: ago(60_000), source: 'finnhub', now, feedDelayed: false })).toBe('realtime');
        expect(classifyPrice({ price: 10, asOf: ago(60_000), source: 'finnhub', now, feedDelayed: true })).toBe('delayed');
        expect(classifyPrice({ price: 10, asOf: ago(3 * 3600_000), source: 'finnhub', now, feedDelayed: false })).toBe('delayed');
    });

    it('stale after four days for market data and seven for manual marks', () => {
        expect(classifyPrice({ price: 10, asOf: ago(5 * 86400_000), source: 'yahoo', now, feedDelayed: true })).toBe('stale');
        expect(classifyPrice({ price: 10, asOf: ago(5 * 86400_000), source: 'manual', now, feedDelayed: true })).toBe('delayed');
        expect(classifyPrice({ price: 10, asOf: ago(8 * 86400_000), source: 'manual', now, feedDelayed: true })).toBe('stale');
    });

    it('a price with no timestamp is stale, not current', () => {
        expect(classifyPrice({ price: 10, asOf: null, source: 'finnhub', now, feedDelayed: false })).toBe('stale');
    });
});
